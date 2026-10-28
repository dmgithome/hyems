import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { ApiClient, TINY_PNG_BASE64 } from './helpers/client';

// 款项、附件、冲销红冲、收款确认、出入库冲红（S3）API 测试：登录模式，按角色操作
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const nextYear = localDate(Date.now() + 365 * 86_400_000);
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; name: string; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let customerId = 0;
let terminalId = 0;
let productId = 0;
let mobileSeq = 0;

async function createUser(key: string, roles: string[]) {
  const mobile = `136${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, name: `用户${key}`, client };
}

const step = (over: Record<string, unknown>) => ({
  handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over,
});

/** 采购：审批（负责人本人发起即自动通过）→ 付清；销售：审批 → 预付款结清 */
async function configureFlows() {
  await admin.ok('/contract-flows/config/PURCHASE', {
    method: 'PUT',
    body: {
      steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '付清', kind: 'AUTO', auto_condition: 'PAID_RATIO', auto_condition_param: '100' })],
      settings: { change_step_seqs: 'ALL' },
    },
  });
  await admin.ok('/contract-flows/config/SALES', {
    method: 'PUT',
    body: {
      steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '预付款到账', kind: 'AUTO', auto_condition: 'TERM_SETTLED', auto_condition_param: 'PREPAY' })],
      settings: { change_step_seqs: 'ALL' },
    },
  });
}

const sn = () => `SN-S3-${randomUUID().slice(0, 8)}`;

async function newPurchase(client: ApiClient, qty = 2, price = 500) {
  return client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: {
      contract_no: `PO-S3-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: qty * price,
      created_at: today, delivery_deadline: nextYear, warranty_end_date: nextYear,
      lines: [{ product_model_id: productId, quantity: qty, unit_price: price }],
    },
  });
}

async function newSales(client: ApiClient, qty = 2, price = 800) {
  return client.ok<{ id: number }>('/sales-contracts', {
    method: 'POST',
    body: {
      contract_no: `SO-S3-${randomUUID().slice(0, 8)}`, customer_id: customerId, terminal_customer_id: terminalId,
      project_name: 'S3 测试项目', total_amount: qty * price, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear,
      lines: [{ product_model_id: productId, quantity: qty, unit_price: price }],
    },
  });
}

const submit = (client: ApiClient, type: 'purchase' | 'sales', id: number) =>
  client.ok<any>(`/contracts/${type}/${id}/flow/submit`, { method: 'POST', body: {} });

const termBody = (total: number, prepayRatio = 30) => {
  const prepay = Math.round(total * prepayRatio) / 100;
  return [
    { name_code: 'PREPAY', name: '预付款', ratio: prepayRatio, amount: prepay, trigger_event: 'SIGNED', offset_days: 3, invoice_rule: 'INVOICE_FIRST' },
    { name_code: 'ARRIVAL', name: '到货款', ratio: 100 - prepayRatio, amount: Math.round((total - prepay) * 100) / 100, trigger_event: 'FULL_EXECUTION', offset_days: 30, invoice_rule: 'INVOICE_FIRST' },
  ];
};

const contractRow = (type: 'purchase' | 'sales', id: number) => rawDb.prepare(`SELECT * FROM ${type}_contracts WHERE id = ?`).get(id) as any;
const contractLines = (type: 'purchase' | 'sales', id: number) => rawDb.prepare(`SELECT * FROM ${type}_contract_lines WHERE contract_id = ?`).all(id) as any[];
const events = (type: string, bizId?: number) =>
  rawDb.prepare(`SELECT * FROM domain_events WHERE event_type = ? ${bizId ? 'AND biz_id = ?' : ''} ORDER BY id`).all(...(bizId ? [type, bizId] : [type])) as any[];
const device = (serial: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(serial) as any;
const stockOf = (warehouse: string) =>
  Number((rawDb.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_movements WHERE product_model_id = ? AND warehouse = ?`).get(productId, warehouse) as any).q);
const docByNo = (docNo: string) => rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(docNo) as any;
const latestDoc = (contractId: number, businessType: string) =>
  rawDb.prepare('SELECT * FROM stock_documents WHERE contract_id = ? AND business_type = ? ORDER BY id DESC LIMIT 1').get(contractId, businessType) as any;

async function inbound(contractId: number, serials: string[], warehouse = '主仓') {
  const line = contractLines('purchase', contractId)[0];
  await U.W.client.ok(`/purchase-contracts/${contractId}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse, serial_numbers: serials } });
  return latestDoc(contractId, 'PURCHASE_IN');
}

async function outbound(contractId: number, serials: string[]) {
  const line = contractLines('sales', contractId)[0];
  await U.W.client.ok(`/sales-contracts/${contractId}/outbound`, { method: 'POST', body: { contract_line_id: line.id, serial_numbers: serials } });
  return latestDoc(contractId, 'SALES_OUT');
}

/** multipart 上传（带会话 Cookie） */
async function uploadFile(client: ApiClient, fields: Record<string, string>, bytes: Buffer, fileName: string) {
  const form = new FormData();
  Object.entries(fields).forEach(([k, v]) => form.append(k, v));
  form.append('file', new Blob([bytes]), fileName);
  const res = await fetch(`${baseUrl}/attachments`, { method: 'POST', headers: client.cookie ? { cookie: client.cookie } : {}, body: form });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const PNG = Buffer.from(TINY_PNG_BASE64, 'base64');

describe('款项、附件、冲销红冲、出入库冲红（S3）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-s3-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-s3-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-S3', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-S3', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '终端医院-S3' } })).id;
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S3-${randomUUID().slice(0, 6)}`, model_name: 'S3 测试型号', bom: [], standard_price: 500 } })).id;
    // S5 起仓库为主数据：按名称入库的仓库需先建好
    for (const name of ['冲红仓', '出库仓']) {
      await admin.ok('/warehouses', { method: 'POST', body: { code: `WH-${name}`, name, type: 'HQ' } });
    }

    await createUser('O', ['CONTRACT_OWNER']);
    await createUser('O2', ['CONTRACT_OWNER']);
    await createUser('F', ['FINANCE']);
    await createUser('C', ['CASHIER']);
    await createUser('W', ['WAREHOUSE']);
    await createUser('E', ['ENGINEER']);
    await configureFlows();
  });

  afterAll(() => {
    try {
      rawDb?.close();
      backend.stopServer();
      backend.closeDb();
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
      }
    }
  });

  it('附件：multipart 上传、类型与大小校验、他人不可见、只能删自己的、提交审批后只能新增', async () => {
    const c = await newPurchase(U.O.client);
    const fields = { entity_type: 'PURCHASE_CONTRACT', entity_id: String(c.id), kind: 'CONTRACT_DRAFT' };
    const up = await uploadFile(U.O.client, fields, PNG, '合同扫描.png');
    expect(up.status).toBe(200);
    expect(up.data).toMatchObject({ mime: 'image/png', kind: 'CONTRACT_DRAFT', file_name: '合同扫描.png' });
    expect(up.data.kind_label).toBeTruthy();

    expect((await uploadFile(U.O.client, fields, Buffer.from('MZ\x90\x00 not a document'), 'tool.exe')).status).toBe(415);
    expect((await uploadFile(U.O.client, fields, Buffer.alloc(20 * 1024 * 1024 + 1, 1), 'big.pdf')).status).toBe(413);

    // 其他发起人看不到这份合同，也就看不到附件
    expect((await U.O2.client.call(`/attachments?entity_type=PURCHASE_CONTRACT&entity_id=${c.id}`)).status).toBe(404);
    const list = await U.F.client.ok<any[]>(`/attachments?entity_type=PURCHASE_CONTRACT&entity_id=${c.id}`);
    expect(list.map((a) => a.id)).toEqual([up.data.id]);
    const download = await fetch(`${baseUrl}/attachments/${up.data.id}/download`, { headers: { cookie: U.F.client.cookie } });
    expect(Buffer.from(await download.arrayBuffer()).equals(PNG)).toBe(true);

    // 财务能看但不是上传人：不能删
    expect((await U.F.client.call(`/attachments/${up.data.id}`, { method: 'DELETE' })).status).toBe(403);
    await U.O.client.ok(`/attachments/${up.data.id}`, { method: 'DELETE' });
    expect(await U.O.client.ok<any[]>(`/attachments?entity_type=PURCHASE_CONTRACT&entity_id=${c.id}`)).toEqual([]);

    const second = await uploadFile(U.O.client, fields, PNG, '合同扫描2.png');
    await submit(U.O.client, 'purchase', c.id);
    const blocked = await U.O.client.call(`/attachments/${second.data.id}`, { method: 'DELETE' });
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toBe('合同已提交审批，附件只能新增');
    // 审批后仍可新增
    expect((await uploadFile(U.O.client, { ...fields, kind: 'SIGNED_COPY' }, PNG, '盖章版.png')).status).toBe(200);
  });

  it('款项：常用组合、保存与计划日期、合计不符时禁止提交、审核后冻结、变更单调整', async () => {
    const presets = await U.O.client.ok<any>('/payment-term-presets/PURCHASE');
    expect(presets.presets).toHaveLength(3);
    expect(presets.presets[0].terms.map((t: any) => t.ratio)).toEqual([30, 60, 10]);

    const c = await newPurchase(U.O.client, 2, 500);
    const mismatch = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/payment-terms`, { method: 'PUT', body: { terms: termBody(900) } });
    expect(mismatch.total_matches).toBe(false);
    expect(mismatch.warnings[0]).toContain('不一致');
    const rejected = await U.O.client.call(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(rejected.status).toBe(400);
    expect(rejected.data.error).toBe('款项合计 ¥900.00 与合同总额 ¥1,000.00 不一致');

    const saved = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/payment-terms`, { method: 'PUT', body: { terms: termBody(1000) } });
    expect(saved.total_matches).toBe(true);
    expect(saved.terms.map((t: any) => [t.name, t.amount, t.plan_date])).toEqual([
      ['预付款', 300, addDays(today, 3)],
      ['到货款', 700, null],
    ]);
    expect(saved.terms[0].status).toBe('DUE_SOON');
    expect(saved.terms[1].status).toBe('PENDING_TRIGGER');

    await submit(U.O.client, 'purchase', c.id);
    expect(contractRow('purchase', c.id).audit_status).toBe('APPROVED');
    const frozen = await U.O.client.call(`/contracts/purchase/${c.id}/payment-terms`, { method: 'PUT', body: { terms: termBody(1000, 50) } });
    expect(frozen.status).toBe(409);
    expect(frozen.data.error).toBe('合同已冻结，请通过变更单修改款项');

    // 变更单：合计不符被预校验拒绝；相符则审批通过后生效，版本差异里有款项变化
    const ids = saved.terms.map((t: any) => t.id);
    const badChange = await U.O.client.call(`/purchase-contracts/${c.id}/change`, {
      method: 'POST', body: { reason: '调整付款比例', terms: termBody(800).map((t, i) => ({ ...t, id: ids[i] })) },
    });
    expect(badChange.status).toBe(400);
    expect(badChange.data.error).toContain('不一致');

    const change = await U.O.client.ok<any>(`/purchase-contracts/${c.id}/change`, {
      method: 'POST', body: { reason: '调整付款比例', terms: termBody(1000, 50).map((t, i) => ({ ...t, id: ids[i] })) },
    });
    expect(change.change_request.status).toBe('APPROVED');
    const after = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/payment-terms`);
    expect(after.terms.map((t: any) => [t.id, t.amount])).toEqual([[ids[0], 500], [ids[1], 500]]);
    const diff = JSON.parse((rawDb.prepare('SELECT diff_json FROM contract_change_requests WHERE id = ?').get(change.change_request.id) as any).diff_json);
    expect(diff.term_changes.updated).toHaveLength(2);
    expect(diff.summary).toContain('款项');
  });

  it('收付款分摊：指定款项超额拒绝；未指定按顺序分摊；入库全部到货后到货款有计划日期', async () => {
    const c = await newPurchase(U.O.client, 2, 500);
    const terms = (await U.O.client.ok<any>(`/contracts/purchase/${c.id}/payment-terms`, { method: 'PUT', body: { terms: termBody(1000) } })).terms;
    await submit(U.O.client, 'purchase', c.id);

    const over = await U.C.client.call(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 300.01, payment_date: today, term_id: terms[0].id } });
    expect(over.status).toBe(400);
    expect(over.data.error).toBe('超出“预付款”未结金额 ¥300.00');

    const paid = await U.C.client.ok<any>(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 200, payment_date: today, term_id: terms[0].id } });
    expect(paid.terms.terms[0].settled_amount).toBe(200);
    expect(paid.current_steps[0].step_name).toBe('付清');

    // 未指定款项：先补满预付款，余下进到货款
    const fifo = await U.C.client.ok<any>(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 400, payment_date: today } });
    expect(fifo.terms.terms.map((t: any) => t.settled_amount)).toEqual([300, 300]);
    expect(fifo.terms.terms[0].status).toBe('SETTLED');

    await inbound(c.id, [sn(), sn()]);
    const view = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/payment-terms`);
    expect(view.terms[1].plan_date).toBe(addDays(today, 30));
    expect(view.terms[1].status).toBe('PARTIAL');

    // 发票同样按款项校验未开票金额
    const overInvoice = await U.F.client.call(`/contracts/${c.id}/invoices`, {
      method: 'POST', body: { contract_type: 'PURCHASE', invoice_no: `INV-${randomUUID().slice(0, 6)}`, amount: 301, invoice_date: today, term_id: terms[0].id },
    });
    expect(overInvoice.status).toBe(400);
    expect(overInvoice.data.error).toBe('超出“预付款”未开票金额 ¥300.00');
  });

  it('冲销：负数记录追加、聚合值重算、已完成的付清环节重开；重复冲销 409、冲销记录不能再冲 400、无权限 403', async () => {
    const c = await newPurchase(U.O.client, 1, 1000);
    await submit(U.O.client, 'purchase', c.id);
    const pay = await U.C.client.ok<any>(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 1000, payment_date: today } });
    expect(contractRow('purchase', c.id).paid_amount).toBe(1000);
    expect((rawDb.prepare(`SELECT status FROM contract_flows WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(c.id) as any).status).toBe('COMPLETED');

    expect((await U.C.client.call(`/finance/payments/${pay.id}/reverse`, { method: 'POST', body: { reason: '重复登记' } })).status).toBe(403);
    expect((await U.F.client.call(`/finance/payments/${pay.id}/reverse`, { method: 'POST', body: {} })).status).toBe(400);

    const reversed = await U.F.client.ok<any>(`/finance/payments/${pay.id}/reverse`, { method: 'POST', body: { reason: '银行退回' } });
    const negative = rawDb.prepare('SELECT * FROM payment_records WHERE id = ?').get(reversed.reversal_id) as any;
    expect(negative).toMatchObject({ amount: -1000, record_kind: 'REVERSAL', reversal_of_id: pay.id, reversal_reason: '银行退回' });
    expect((rawDb.prepare('SELECT reversed_by_id FROM payment_records WHERE id = ?').get(pay.id) as any).reversed_by_id).toBe(reversed.reversal_id);
    expect(contractRow('purchase', c.id).paid_amount).toBe(0);
    expect(events('FINANCE_REVERSED', c.id)).toHaveLength(1);
    expect(events('REOPENED', c.id)).toHaveLength(1);
    expect(reversed.current_steps[0].step_name).toBe('付清');

    const again = await U.F.client.call(`/finance/payments/${pay.id}/reverse`, { method: 'POST', body: { reason: '再冲' } });
    expect(again.status).toBe(409);
    expect(again.data.error).toContain('冲销');
    const ofReversal = await U.F.client.call(`/finance/payments/${reversed.reversal_id}/reverse`, { method: 'POST', body: { reason: '再冲' } });
    expect(ofReversal.status).toBe(400);
    expect(ofReversal.data.error).toBe('冲销记录不能再冲销');

    // 原记录、冲销记录都在列表里，不改不删
    const records = await U.F.client.ok<any[]>(`/purchase-contracts/${c.id}/payments`);
    expect(records.map((r) => Number(r.amount)).sort((a, b) => a - b)).toEqual([-1000, 1000]);
  });

  it('发票红冲：需红字发票号，已开票金额回退', async () => {
    const c = await newSales(U.O.client, 1, 1000);
    await submit(U.O.client, 'sales', c.id);
    const inv = await U.F.client.ok<any>(`/contracts/${c.id}/invoices`, {
      method: 'POST', body: { contract_type: 'SALES', invoice_no: `INV-${randomUUID().slice(0, 6)}`, amount: 1000, invoice_date: today },
    });
    expect(contractRow('sales', c.id).invoiced_amount).toBe(1000);
    const missing = await U.F.client.call(`/finance/invoices/${inv.id}/reverse`, { method: 'POST', body: { reason: '抬头错误' } });
    expect(missing.status).toBe(400);
    expect(missing.data.error).toBe('请填写红字发票号');
    await U.F.client.ok(`/finance/invoices/${inv.id}/reverse`, { method: 'POST', body: { reason: '抬头错误', red_invoice_no: 'RED-001' } });
    expect(contractRow('sales', c.id).invoiced_amount).toBe(0);
    const red = rawDb.prepare(`SELECT * FROM invoice_records WHERE reversal_of_id = ?`).get(inv.id) as any;
    expect(red).toMatchObject({ amount: -1000, red_invoice_no: 'RED-001', record_kind: 'REVERSAL' });
    expect(events('INVOICE_RED', c.id)).toHaveLength(1);
  });

  it('收款确认开关：发起人登记为待确认、不计入已收；财务确认后计入并推动“预付款结清”；退回需原因', async () => {
    expect((await U.O.client.call('/system-settings/receipt-requires-confirm', { method: 'PUT', body: { value: true } })).status).toBe(403);
    await admin.ok('/system-settings/receipt-requires-confirm', { method: 'PUT', body: { value: true } });
    try {
      const c = await newSales(U.O.client, 1, 1000);
      const terms = (await U.O.client.ok<any>(`/contracts/sales/${c.id}/payment-terms`, { method: 'PUT', body: { terms: termBody(1000) } })).terms;
      await submit(U.O.client, 'sales', c.id);

      const pending = await U.O.client.ok<any>(`/sales-contracts/${c.id}/receipts`, { method: 'POST', body: { amount: 300, receipt_date: today, term_id: terms[0].id } });
      expect(pending.confirm_status).toBe('PENDING');
      expect(contractRow('sales', c.id).received_amount).toBe(0);
      expect(pending.terms.terms[0].settled_amount).toBe(0);
      const notice = events('RECEIPT_PENDING_CONFIRM', c.id);
      expect(notice).toHaveLength(1);
      expect(JSON.parse(notice[0].receiver_ids ?? '[]')).toContain(U.F.id);
      // 待确认金额占用剩余额度
      expect((await U.O.client.call(`/sales-contracts/${c.id}/receipts`, { method: 'POST', body: { amount: 701, receipt_date: today } })).status).toBe(400);
      // 未确认的不能冲销
      expect((await U.F.client.call(`/finance/receipts/${pending.id}/reverse`, { method: 'POST', body: { reason: 'x' } })).status).toBe(409);

      expect((await U.O.client.call(`/finance/receipts/${pending.id}/confirm`, { method: 'POST', body: { action: 'CONFIRM' } })).status).toBe(403);
      const confirmed = await U.F.client.ok<any>(`/finance/receipts/${pending.id}/confirm`, { method: 'POST', body: { action: 'CONFIRM' } });
      expect(contractRow('sales', c.id).received_amount).toBe(300);
      expect(confirmed.terms.terms[0].status).toBe('SETTLED');
      expect((rawDb.prepare(`SELECT status FROM contract_flows WHERE contract_type = 'SALES' AND contract_id = ?`).get(c.id) as any).status).toBe('COMPLETED');
      expect((await U.F.client.call(`/finance/receipts/${pending.id}/confirm`, { method: 'POST', body: { action: 'CONFIRM' } })).status).toBe(409);

      const second = await U.O.client.ok<any>(`/sales-contracts/${c.id}/receipts`, { method: 'POST', body: { amount: 200, receipt_date: today } });
      expect((await U.F.client.call(`/finance/receipts/${second.id}/confirm`, { method: 'POST', body: { action: 'RETURN' } })).status).toBe(400);
      await U.F.client.ok(`/finance/receipts/${second.id}/confirm`, { method: 'POST', body: { action: 'RETURN', comment: '银行流水查无此笔' } });
      expect(contractRow('sales', c.id).received_amount).toBe(300);
      expect(events('RECEIPT_RETURNED', c.id)).toHaveLength(1);

      // 有确认权限的人登记直接为已确认
      const byFinance = await U.F.client.ok<any>(`/sales-contracts/${c.id}/receipts`, { method: 'POST', body: { amount: 100, receipt_date: today } });
      expect(byFinance.confirm_status).toBe('CONFIRMED');
      expect(contractRow('sales', c.id).received_amount).toBe(400);
    } finally {
      await admin.ok('/system-settings/receipt-requires-confirm', { method: 'PUT', body: { value: false } });
    }
  });

  it('入库冲红：部分冲红后执行数量、库存、设备状态与时间线；已出库的拒绝；同序列号重新入库复用档案', async () => {
    const c = await newPurchase(U.O.client, 3, 300);
    await submit(U.O.client, 'purchase', c.id);
    const serials = [sn(), sn(), sn()];
    const stockBefore = stockOf('冲红仓');
    const doc = await inbound(c.id, serials, '冲红仓');
    expect(stockOf('冲红仓')).toBe(stockBefore + 3);

    const check = await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse-check`);
    expect(check.items.every((i: any) => i.eligible)).toBe(true);
    expect((await U.E.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[0]], reason: '扫错' } })).status).toBe(403);
    expect((await U.W.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[0]] } })).status).toBe(400);

    const originalDeviceId = device(serials[0]).id;
    const res = await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[0]], reason: '扫错序列号' } });
    expect(res.reversal_doc_no).toMatch(/^PIR-/);
    expect(docByNo(res.reversal_doc_no)).toMatchObject({ business_type: 'PURCHASE_IN_REVERSAL', reversal_of_doc_id: doc.id, total_quantity: 1 });
    expect(contractLines('purchase', c.id)[0].delivered_quantity).toBe(2);
    expect(stockOf('冲红仓')).toBe(stockBefore + 2);
    expect(device(serials[0])).toMatchObject({ status_id: 'REVERSED', purchase_contract_id: null });
    expect(events('STOCK_IN_REVERSED', c.id)).toHaveLength(1);
    const again = await U.W.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[0]], reason: '再冲' } });
    expect(again.status).toBe(409);
    expect(again.data.error).toContain('已冲红过');

    // 已出库的设备不能入库冲红
    const s = await newSales(U.O.client, 1, 800);
    await submit(U.O.client, 'sales', s.id);
    await outbound(s.id, [serials[1]]);
    const shipped = await U.W.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[1]], reason: '扫错' } });
    expect(shipped.status).toBe(409);
    expect(shipped.data.error).toContain(serials[1]);
    expect((await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse-check`)).items.find((i: any) => i.serial_number === serials[1]).eligible).toBe(false);

    // 冲红的序列号重新入库：沿用原档案，时间线完整
    await inbound(c.id, [serials[0]], '冲红仓');
    expect(device(serials[0])).toMatchObject({ id: originalDeviceId, status_id: 'STOCK', purchase_contract_id: c.id });
    expect(contractLines('purchase', c.id)[0].delivered_quantity).toBe(3);
    const history = await U.W.client.ok<any[]>(`/device-history/${serials[0]}`);
    expect(history.filter((e) => ['采购入库', '入库冲红'].includes(e.title)).map((e) => e.title)).toEqual(['采购入库', '入库冲红', '采购入库']);
  });

  it('出库冲红：设备回库、出库数量回退；有维修单的拒绝', async () => {
    const p = await newPurchase(U.O.client, 2, 300);
    await submit(U.O.client, 'purchase', p.id);
    const serials = [sn(), sn()];
    await inbound(p.id, serials, '出库仓');
    const s = await newSales(U.O.client, 2, 800);
    await submit(U.O.client, 'sales', s.id);
    const doc = await outbound(s.id, serials);
    const stockBefore = stockOf('出库仓');

    const res = await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[0]], reason: '实际未发货' } });
    expect(res.reversal_doc_no).toMatch(/^SOR-/);
    expect(device(serials[0])).toMatchObject({ status_id: 'STOCK', sales_contract_id: null });
    expect(contractLines('sales', s.id)[0].shipped_quantity).toBe(1);
    expect(stockOf('出库仓')).toBe(stockBefore + 1);
    expect(events('STOCK_OUT_REVERSED', s.id)).toHaveLength(1);

    await admin.ok('/repairs', {
      method: 'POST',
      body: { ticket_no: `RP-${randomUUID().slice(0, 6)}`, deviceSn: serials[1], issue: '无法开机', problem_category: 'HARDWARE', customerId, terminalCustomerId: terminalId },
    });
    const blocked = await U.W.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [serials[1]], reason: '实际未发货' } });
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toContain('请走退货流程');
  });

  it('款项到期提醒：7 天内、当日各提醒一次，同一天不重复', async () => {
    const c = await newPurchase(U.O.client, 1, 1000);
    const terms = [
      { name_code: 'PREPAY', name: '预付款', ratio: 50, amount: 500, trigger_event: 'SIGNED', offset_days: 0, invoice_rule: 'INVOICE_FIRST' },
      { name_code: 'ARRIVAL', name: '到货款', ratio: 50, amount: 500, trigger_event: 'FIXED_DATE', offset_days: 0, fixed_date: addDays(today, 5), invoice_rule: 'INVOICE_FIRST' },
    ];
    await U.O.client.ok(`/contracts/purchase/${c.id}/payment-terms`, { method: 'PUT', body: { terms } });
    await submit(U.O.client, 'purchase', c.id);
    backend.runFinanceScheduler(new Date());
    backend.runFinanceScheduler(new Date());
    expect(events('TERM_DUE_TODAY', c.id)).toHaveLength(1);
    expect(events('TERM_DUE_SOON', c.id)).toHaveLength(1);
  });

  // Property 5：冲红守恒——任意冲红子集后，执行数量 = 原值 − 冲红数；库存流水汇总同步回退；同一序列号不能冲两次
  it('Property 5：入库冲红守恒', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), async (qty, picks) => {
        const warehouse = `守恒仓-${randomUUID().slice(0, 4)}`;
        await admin.ok('/warehouses', { method: 'POST', body: { code: `WH-${warehouse}`, name: warehouse, type: 'HQ' } });
        const c = await newPurchase(U.O.client, qty, 100);
        await submit(U.O.client, 'purchase', c.id);
        const serials = Array.from({ length: qty }, sn);
        const doc = await inbound(c.id, serials, warehouse);
        const chosen = serials.filter((_, i) => picks[i]);
        if (chosen.length > 0) {
          await U.W.client.ok(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: chosen, reason: '守恒' } });
          const twice = await U.W.client.call(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { serial_numbers: [chosen[0]], reason: '再冲' } });
          expect(twice.status).toBe(409);
        }
        expect(contractLines('purchase', c.id)[0].delivered_quantity).toBe(qty - chosen.length);
        expect(stockOf(warehouse)).toBe(qty - chosen.length);
        expect(rawDb.prepare(`SELECT COUNT(*) AS n FROM devices WHERE location = ? AND status_id = 'STOCK'`).get(warehouse)).toEqual({ n: qty - chosen.length });
      }),
      { numRuns: 8 }
    );
  });
});
