import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { DEFAULT_CONFIRM_STEPS } from '../shared/domain/confirmFlow';
import { ApiClient } from './helpers/client';

// 盘点（S5）API 测试：多人扫码、离线补传去重、盘点期间业务不产生假差异、退回重盘、补录单据自动消除、
// 确认环节、调整单与冲红、报告、周期生成、年度资产核对
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const nextYear = localDate(Date.now() + 365 * 86_400_000);
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let customerId = 0;
let terminalId = 0;
let cab = 0;
let screws = 0;
let hq = 0;
let binA = 0;
let binB = 0;
let seq = 0;

async function createUser(key: string, roles: string[], managerKey?: string) {
  const mobile = `134${String(++seq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST', body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, manager_id: managerKey ? U[managerKey].id : undefined },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

const sn = () => `SN-ST-${randomUUID().slice(0, 8)}`;
const device = (serial: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(serial) as any;
const lines = (type: 'purchase' | 'sales', id: number) => rawDb.prepare(`SELECT * FROM ${type}_contract_lines WHERE contract_id = ? ORDER BY id`).all(id) as any[];
const balance = (productId: number, warehouseId: number, bin = 0) =>
  Number((rawDb.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ? AND bin_id = ?').get(productId, warehouseId, bin) as any).q);
const step = { name: '审批', kind: 'APPROVE', handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true };
let scanSeq = 0;
const scan = (fields: Record<string, unknown>) => ({ client_scan_id: `c-${++scanSeq}-${randomUUID().slice(0, 4)}`, scanned_at: new Date().toISOString(), warehouse_id: hq, ...fields });

async function purchaseIn(productId: number, body: Record<string, unknown>, qty: number) {
  const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: { contract_no: `PO-ST-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: qty * 10, created_at: today, delivery_deadline: nextYear, warranty_end_date: nextYear, lines: [{ product_model_id: productId, quantity: qty, unit_price: 10 }] },
  });
  await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
  await U.W.client.ok(`/purchase-contracts/${c.id}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', c.id)[0].id, warehouse_id: hq, ...body } });
}

async function sellOut(serial: string) {
  const c = await U.O.client.ok<{ id: number }>('/sales-contracts', {
    method: 'POST',
    body: { contract_no: `SO-ST-${randomUUID().slice(0, 8)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: '盘点', total_amount: 10, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear, lines: [{ product_model_id: cab, quantity: 1, unit_price: 10 }] },
  });
  await U.O.client.ok(`/contracts/sales/${c.id}/flow/submit`, { method: 'POST', body: {} });
  const r = await U.W.client.ok<any>(`/sales-contracts/${c.id}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', c.id)[0].id, serial_numbers: [serial] } });
  return rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(r.doc_no) as any;
}

describe('盘点（S5）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-st-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-st-uploads-${randomUUID()}`);
    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-ST', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-ST', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '终端医院-ST' } })).id;
    cab = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `ST-CAB-${randomUUID().slice(0, 4)}`, model_name: '智能柜', bom: [], standard_price: 2000 } })).id;
    screws = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `ST-SCR-${randomUUID().slice(0, 4)}`, model_name: '标签纸', material_attribute: 'PART', track_mode: 'QUANTITY', bom: [], standard_price: 3 } })).id;
    await createUser('H', ['DEPT_HEAD']);
    await createUser('O', ['CONTRACT_OWNER'], 'H');
    await createUser('W', ['WAREHOUSE'], 'H');
    await createUser('W2', ['WAREHOUSE'], 'H');
    await createUser('R', ['WAREHOUSE'], 'H');
    await createUser('E', ['ENGINEER'], 'H');
    for (const type of ['PURCHASE', 'SALES']) await admin.ok(`/contract-flows/config/${type}`, { method: 'PUT', body: { steps: [step], settings: { change_step_seqs: 'ALL' } } });
    hq = (rawDb.prepare(`SELECT id FROM warehouses WHERE code = 'WH-001'`).get() as any).id;
    const w = await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'A' } });
    binA = w.bins.find((b: any) => b.code === 'A').id;
    binB = (await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'B' } })).bins.find((b: any) => b.code === 'B').id;
    // 下面多数用例按库位盘点：开启库位管理（默认不启用，最后一个用例关闭后验证只分仓库）
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } });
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

  it('盘点全流程：多人扫码与离线补传去重、期间出库不算差异、退回重盘、补录单据自动消除、确认生成调整单、调整单冲红', async () => {
    // 账面：A 库位 6 台柜子、30 卷标签纸；另有 1 台已售出的柜子（实际还在仓库）
    const s = Array.from({ length: 6 }, sn);
    await purchaseIn(cab, { serial_numbers: s, bin_id: binA }, 6);
    await purchaseIn(screws, { quantity: 30, bin_id: binA }, 30);
    const soldSn = sn();
    await purchaseIn(cab, { serial_numbers: [soldSn], bin_id: binA }, 1);
    const soldDoc = await sellOut(soldSn);
    const unknown = `UNKNOWN-${randomUUID().slice(0, 6)}`;

    expect((await U.W.client.call('/stocktakes', { method: 'POST', body: { kind: 'CYCLE', scope: { warehouse_ids: [hq] }, planned_date: today, reviewer_id: U.R.id, assignments: [] } })).data.error).toBe('请至少指定一名盘点人');
    const st = await U.W.client.ok<any>('/stocktakes', {
      method: 'POST',
      body: { kind: 'CYCLE', scope: { warehouse_ids: [hq], product_ids: [cab, screws] }, planned_date: today, reviewer_id: U.R.id, assignments: [{ user_id: U.W.id }, { user_id: U.W2.id }] },
    });
    expect(st.stocktake_no).toMatch(/^PD-\d{6}-\d{2}$/);
    expect((await U.E.client.call(`/stocktakes/${st.id}/start`, { method: 'POST', body: {} })).status).toBe(403);
    await U.W.client.ok(`/stocktakes/${st.id}/start`, { method: 'POST', body: {} });

    // 盘点人 W：s0、s1 在 A；s2 被错扫到 B（稍后重盘）；s5 实际在 B（位置不符）；未知序列号；已售出的柜子；标签纸实盘 28
    const batch = [
      scan({ bin_id: binA, raw_text: s[0] }),
      scan({ bin_id: binA, serial_number: s[1] }),
      scan({ bin_id: binB, serial_number: s[2] }),
      scan({ bin_id: binB, serial_number: s[5] }),
      scan({ bin_id: binA, serial_number: unknown }),
      scan({ bin_id: binA, serial_number: soldSn }),
      scan({ bin_id: binA, product_id: screws, quantity: 28 }),
    ];
    const up = await U.W.client.ok<any>(`/stocktakes/${st.id}/scans`, { method: 'POST', body: batch });
    const fb = Object.fromEntries(up.results.map((r: any) => [r.serial_number ?? 'QTY', r.feedback]));
    expect(fb[s[0]]).toBe('OK');
    expect(fb[s[2]]).toBe('LOCATION_MISMATCH');
    expect(fb[unknown]).toBe('UNKNOWN');
    expect(fb[soldSn]).toBe('STATUS_MISMATCH');
    expect(up.results.every((r: any) => Number(r.scan_id) > 0)).toBe(true);
    // 离线补传：同一批再传一次不重复计数
    const again = await U.W.client.ok<any>(`/stocktakes/${st.id}/scans`, { method: 'POST', body: batch });
    expect(again.results.every((r: any) => r.feedback === 'ALREADY_UPLOADED')).toBe(true);
    // 另一人扫到同一台：已盘过
    const dup = await U.W2.client.ok<any>(`/stocktakes/${st.id}/scans`, { method: 'POST', body: [scan({ bin_id: binA, serial_number: s[0] }), scan({ bin_id: binA, serial_number: s[3] })] });
    expect(dup.results[0].feedback).toBe('DUPLICATE');
    expect(dup.progress.counted).toBe(8);

    // 盘点期间 s4 正常出库：没扫到也不算差异
    await sellOut(s[4]);

    // W2 提交：还有未盘（只有 s4 已出库不算；未扫 → 无）；W 提交时没有未盘的确认
    const progress = await U.W.client.ok<any>(`/stocktakes/${st.id}/progress`);
    expect(progress.uncounted_list.map((u: any) => u.serial_number)).toEqual([]);
    await U.W2.client.ok(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
    const sub = await U.W.client.ok<any>(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
    expect(sub.stocktake.status).toBe('REVIEWING');

    let diffs = (await U.R.client.ok<any>(`/stocktakes/${st.id}/diffs`)).diffs;
    const open = (list: any[]) => list.filter((d) => !d.auto_resolved);
    const typeOf = (list: any[]) => Object.fromEntries(open(list).map((d) => [d.serial_number ?? 'QTY', d.diff_type]));
    expect(typeOf(diffs)).toEqual({ [s[2]]: 'LOCATION', [s[5]]: 'LOCATION', [unknown]: 'GAIN', [soldSn]: 'STATUS', QTY: 'QTY' });
    expect(diffs.find((d: any) => d.serial_number === s[4])).toMatchObject({ diff_type: 'LOSS', auto_resolved: true });
    expect(open(diffs).find((d: any) => d.diff_type === 'QTY')).toMatchObject({ book_quantity: 30, count_quantity: 28 });

    // 只有复核人能处理；s2 是错扫：退回 B 库位重盘
    expect((await U.W.client.call(`/stocktakes/${st.id}/recount`, { method: 'POST', body: { bin_ids: [binB] } })).status).toBe(403);
    await U.R.client.ok(`/stocktakes/${st.id}/recount`, { method: 'POST', body: { bin_ids: [binB], reason: 'B 库位重盘' } });
    await U.W.client.ok(`/stocktakes/${st.id}/scans`, { method: 'POST', body: [scan({ bin_id: binA, serial_number: s[2] }), scan({ bin_id: binB, serial_number: s[5] })] });
    await U.W.client.ok(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
    await U.W2.client.ok(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
    diffs = (await U.R.client.ok<any>(`/stocktakes/${st.id}/diffs`)).diffs;
    expect(typeOf(diffs)).toEqual({ [s[5]]: 'LOCATION', [unknown]: 'GAIN', [soldSn]: 'STATUS', QTY: 'QTY' });

    // 处理方式：已售出的不能直接改状态，须补录单据
    const d = (key: string) => open(diffs).find((x: any) => (x.serial_number ?? 'QTY') === key);
    expect((await U.R.client.call(`/stocktakes/${st.id}/diffs/${d(soldSn).id}`, { method: 'PUT', body: { action: 'FIX_LOCATION' } })).data.error).toContain('请补录单据');
    await U.R.client.ok(`/stocktakes/${st.id}/diffs/${d(soldSn).id}`, { method: 'PUT', body: { reason_code: 'TEMPORARY', action: 'ADD_DOC', note: '实际未发货，冲红出库单' } });
    await U.R.client.ok(`/stocktakes/${st.id}/diffs/${d(s[5]).id}`, { method: 'PUT', body: { reason_code: 'INPUT_ERROR', action: 'FIX_LOCATION' } });
    await U.R.client.ok(`/stocktakes/${st.id}/diffs/${d('QTY').id}`, { method: 'PUT', body: { reason_code: 'PERMANENT', action: 'ADJUST' } });
    await U.R.client.ok(`/stocktakes/${st.id}/diffs/${d(unknown).id}`, { method: 'PUT', body: { reason_code: 'PERMANENT', action: 'ADJUST' } });
    // 未知序列号没选型号、补录单据未完成时不能确认
    expect((await U.R.client.call(`/stocktakes/${st.id}/review-confirm`, { method: 'POST', body: {} })).data.error).toContain('补录单据');
    await U.W.client.ok(`/stock-documents/${soldDoc.id}/reverse`, { method: 'POST', body: { serial_numbers: [soldSn], reason: '实际未发货' } });
    expect((await U.R.client.call(`/stocktakes/${st.id}/review-confirm`, { method: 'POST', body: {} })).data.error).toContain('没有选择型号');
    await U.R.client.ok(`/stocktakes/${st.id}/diffs/${d(unknown).id}`, { method: 'PUT', body: { product_id: cab } });
    const confirming = await U.R.client.ok<any>(`/stocktakes/${st.id}/review-confirm`, { method: 'POST', body: {} });
    expect(confirming.status).toBe('CONFIRMING');
    diffs = (await U.R.client.ok<any>(`/stocktakes/${st.id}/diffs`)).diffs;
    expect(diffs.find((x: any) => x.serial_number === soldSn)).toMatchObject({ auto_resolved: true });

    // 确认环节：复核人的上级（部门负责人）同意 → 生成调整单
    const task = (await U.H.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'STOCKTAKE' && t.biz_id === st.id);
    await U.H.client.ok(`/confirm-tasks/${task.id}/approve`, { method: 'POST', body: {} });
    const done = await U.R.client.ok<any>(`/stocktakes/${st.id}`);
    expect(done.status).toBe('DONE');
    expect(device(unknown)).toMatchObject({ status_id: 'STOCK', warehouse_id: hq, bin_id: binA, source: 'STOCKTAKE_GAIN', product_model_id: cab });
    expect(device(s[5])).toMatchObject({ bin_id: binB });
    expect(balance(screws, hq, binA)).toBe(28);
    expect(done.adjust_docs.map((x: any) => x.business_type).sort()).toEqual(['LOCATION_ADJUST', 'STOCKTAKE_GAIN', 'STOCKTAKE_LOSS']);

    // 调整单冲红：恢复到调整前（Property 7）
    const loss = done.adjust_docs.find((x: any) => x.business_type === 'STOCKTAKE_LOSS');
    await U.W.client.ok(`/stock-documents/${loss.id}/reverse`, { method: 'POST', body: { reason: '找到 2 卷' } });
    expect(balance(screws, hq, binA)).toBe(30);
    const move = done.adjust_docs.find((x: any) => x.business_type === 'LOCATION_ADJUST');
    await U.W.client.ok(`/stock-documents/${move.id}/reverse`, { method: 'POST', body: { reason: '更正错了' } });
    expect(device(s[5])).toMatchObject({ bin_id: binA, status_id: 'STOCK' });
    const gain = done.adjust_docs.find((x: any) => x.business_type === 'STOCKTAKE_GAIN');
    await U.W.client.ok(`/stock-documents/${gain.id}/reverse`, { method: 'POST', body: { reason: '是别家的设备' } });
    expect(device(unknown).status_id).toBe('REVERSED');
    expect((await U.R.client.ok<any>(`/stocktakes/${st.id}`)).partially_reversed).toBe(true);

    expect((await U.W.client.call(`/stocktakes/${st.id}/void`, { method: 'POST', body: { reason: '重来' } })).data.error).toBe('盘点已确认，请对调整单冲红');
    const report = await fetch(`${baseUrl}/stocktakes/${st.id}/report`, { headers: { cookie: U.R.client.cookie } });
    const text = await report.text();
    expect(text).toContain(st.stocktake_no);
    expect(text).toContain('调整已部分冲红');
  });

  it('没有调整的差异：复核确认直接完成；作废不产生调整；提交时提示未盘', async () => {
    const s = [sn(), sn()];
    await purchaseIn(cab, { serial_numbers: s, bin_id: binB }, 2);
    const st = await U.W.client.ok<any>('/stocktakes', { method: 'POST', body: { kind: 'SPOT', scope: { warehouse_ids: [hq], bin_ids: [binB], product_ids: [cab] }, planned_date: today, reviewer_id: U.R.id, assignments: [{ user_id: U.W.id }] } });
    await U.W.client.ok(`/stocktakes/${st.id}/start`, { method: 'POST', body: {} });
    await U.W.client.ok(`/stocktakes/${st.id}/scans`, { method: 'POST', body: [scan({ bin_id: binB, serial_number: s[0] })] });
    const first = await U.W.client.ok<any>(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
    expect(first.need_confirm).toBe(true);
    expect(first.uncounted_list.map((u: any) => u.serial_number)).toContain(s[1]);
    await U.W.client.ok(`/stocktakes/${st.id}/submit`, { method: 'POST', body: { confirm: true } });
    const diffs = (await U.R.client.ok<any>(`/stocktakes/${st.id}/diffs`)).diffs.filter((d: any) => !d.auto_resolved);
    expect(diffs.map((d: any) => [d.serial_number, d.diff_type])).toEqual([[s[1], 'LOSS']]);
    // 调整前作废：不产生任何调整
    await U.W.client.ok(`/stocktakes/${st.id}/void`, { method: 'POST', body: { reason: '盘点范围设错' } });
    expect(device(s[1]).status_id).toBe('STOCK');

    const st2 = await U.W.client.ok<any>('/stocktakes', { method: 'POST', body: { kind: 'SPOT', scope: { warehouse_ids: [hq], bin_ids: [binB], product_ids: [cab] }, planned_date: today, reviewer_id: U.R.id, assignments: [{ user_id: U.W.id }] } });
    await U.W.client.ok(`/stocktakes/${st2.id}/start`, { method: 'POST', body: {} });
    await U.W.client.ok(`/stocktakes/${st2.id}/scans`, { method: 'POST', body: [scan({ bin_id: binB, serial_number: s[0] })] });
    // 库管负责人代提交（盘点人迟迟不提交）
    await U.R.client.ok(`/stocktakes/${st2.id}/submit`, { method: 'POST', body: { user_id: U.W.id, confirm: true } });
    const d2 = (await U.R.client.ok<any>(`/stocktakes/${st2.id}/diffs`)).diffs.find((d: any) => d.serial_number === s[1]);
    expect((await U.R.client.call(`/stocktakes/${st2.id}/diffs/${d2.id}`, { method: 'PUT', body: { action: 'FIX_LOCATION' } })).status).toBe(400);
    // 盘亏转报损：经确认环节后直接生成报废单并出库
    await U.R.client.ok(`/stocktakes/${st2.id}/diffs/${d2.id}`, { method: 'PUT', body: { reason_code: 'PERMANENT', action: 'SCRAP', note: '确认丢失' } });
    const c = await U.R.client.ok<any>(`/stocktakes/${st2.id}/review-confirm`, { method: 'POST', body: {} });
    expect(c.status).toBe('CONFIRMING');
    const task = (await U.H.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'STOCKTAKE' && t.biz_id === st2.id);
    await U.H.client.ok(`/confirm-tasks/${task.id}/approve`, { method: 'POST', body: {} });
    expect(device(s[1]).status_id).toBe('SCRAP');
    const scrap = rawDb.prepare(`SELECT * FROM scrap_orders WHERE source = 'STOCKTAKE' AND source_ref = ?`).get(st2.stocktake_no) as any;
    expect(scrap).toMatchObject({ status: 'DONE', reason_code: 'STOCKTAKE_LOSS' });
  });

  it('一人盘点：不设复核人由创建人复核、盘点人兼复核人；电脑端录入（扫码枪网址、粘贴、数量）；全部按建议处理；确认环节全部关闭时直接生效', async () => {
    const binC = (await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'C' } })).bins.find((b: any) => b.code === 'C').id;
    const [a, b, c] = [sn(), sn(), sn()];
    await purchaseIn(cab, { serial_numbers: [a, b, c], bin_id: binC }, 3);
    await purchaseIn(screws, { quantity: 10, bin_id: binC }, 10);
    const stray = sn();
    await purchaseIn(cab, { serial_numbers: [stray], bin_id: binA }, 1);

    // 复核人可以是盘点人
    const both = await U.W.client.ok<any>('/stocktakes', { method: 'POST', body: { kind: 'SPOT', scope: { warehouse_ids: [hq], bin_ids: [binC] }, planned_date: today, reviewer_id: U.W.id, assignments: [{ user_id: U.W.id }] } });
    expect(both.reviewer_id).toBe(U.W.id);
    await U.W.client.ok(`/stocktakes/${both.id}/void`, { method: 'POST', body: { reason: '重复建单' } });
    // 计划不填复核人：由建计划的人复核
    const sched = await U.W.client.ok<any>('/stocktake-schedules', { method: 'POST', body: { name: '一人月盘', kind: 'CYCLE', scope: { warehouse_ids: [hq], bin_ids: [binC] }, period: 'MONTHLY', day_of_period: 5, counter_ids: [U.W.id], enabled: false } });
    expect(sched.reviewer_id).toBe(U.W.id);

    // 盘点差异的确认环节全部关闭
    await admin.ok('/confirm-configs/STOCKTAKE', { method: 'PUT', body: { steps: [] } });
    try {
      // 不填复核人：创建人复核
      const st = await U.W.client.ok<any>('/stocktakes', { method: 'POST', body: { kind: 'SPOT', scope: { warehouse_ids: [hq], bin_ids: [binC], product_ids: [cab, screws] }, planned_date: today, assignments: [{ user_id: U.W.id }] } });
      expect(st.reviewer_id).toBe(U.W.id);
      expect(st.me).toMatchObject({ is_counter: true, is_reviewer: true });
      await U.W.client.ok(`/stocktakes/${st.id}/start`, { method: 'POST', body: {} });

      // 电脑端录入：粘贴的序列号、扫码枪扫进来的设备码网址（服务端也会取出序列号）、错放在 C 库位的柜子、数量物料
      const qr = `https://ems.example.com/mobile.html#/d/${encodeURIComponent(b)}?k=ABCDEFGH`;
      const up = await U.W.client.ok<any>(`/stocktakes/${st.id}/scans`, {
        method: 'POST',
        body: [
          scan({ bin_id: binC, serial_number: a, raw_text: a }),
          scan({ bin_id: binC, raw_text: qr }),
          scan({ bin_id: binC, serial_number: stray }),
          scan({ bin_id: binC, product_id: screws, quantity: 7 }),
        ],
      });
      expect(up.results.map((r: any) => r.feedback)).toEqual(['OK', 'OK', 'LOCATION_MISMATCH', 'OK']);
      expect(up.results[1].serial_number).toBe(b);
      expect(up.progress.uncounted_list.map((u: any) => u.serial_number)).toEqual([c]);
      expect(up.progress.uncounted_list[0]).toMatchObject({ warehouse_id: hq, bin_id: binC });
      const first = await U.W.client.ok<any>(`/stocktakes/${st.id}/submit`, { method: 'POST', body: {} });
      expect(first.need_confirm).toBe(true);
      expect((await U.W.client.ok<any>(`/stocktakes/${st.id}/submit`, { method: 'POST', body: { confirm: true } })).stocktake.status).toBe('REVIEWING');

      // 全部按建议处理：只有复核人可以
      expect((await U.W2.client.call(`/stocktakes/${st.id}/diffs/apply-suggestions`, { method: 'POST', body: {} })).status).toBe(403);
      const sug = await U.W.client.ok<any>(`/stocktakes/${st.id}/diffs/apply-suggestions`, { method: 'POST', body: {} });
      expect(sug.applied).toBe(3);
      const handled = Object.fromEntries(sug.diffs.filter((d: any) => !d.auto_resolved).map((d: any) => [d.serial_number ?? 'QTY', [d.diff_type, d.reason_code, d.action]]));
      expect(handled).toEqual({ [c]: ['LOSS', 'PERMANENT', 'ADJUST'], QTY: ['QTY', 'PERMANENT', 'ADJUST'], [stray]: ['LOCATION', 'INPUT_ERROR', 'FIX_LOCATION'] });
      expect(sug.diffs.find((d: any) => d.serial_number === c).note).toBe('按实盘调整');
      expect((await U.W.client.ok<any>(`/stocktakes/${st.id}/diffs/apply-suggestions`, { method: 'POST', body: {} })).applied).toBe(0);

      // 复核确认：没有确认环节，直接生成调整单、盘点完成
      const done = await U.W.client.ok<any>(`/stocktakes/${st.id}/review-confirm`, { method: 'POST', body: {} });
      expect(done.status).toBe('DONE');
      expect(done.confirm.status).toBe('APPROVED');
      expect(done.confirm.logs.some((l: any) => l.action === 'DIRECT' && l.comment === '未配置确认环节，直接生效')).toBe(true);
      expect(device(c).status_id).toBe('LOST');
      expect(device(stray)).toMatchObject({ status_id: 'STOCK', bin_id: binC });
      expect(balance(screws, hq, binC)).toBe(7);
      expect(done.adjust_docs.map((x: any) => x.business_type).sort()).toEqual(['LOCATION_ADJUST', 'STOCKTAKE_LOSS', 'STOCKTAKE_LOSS']);
    } finally {
      await admin.ok('/confirm-configs/STOCKTAKE', { method: 'PUT', body: { steps: DEFAULT_CONFIRM_STEPS.STOCKTAKE } });
    }
  });

  it('周期生成盘点单；计划提醒；年度在用设备核对', async () => {
    await U.W.client.ok('/stocktake-schedules', { method: 'POST', body: { name: '每月关键备件', kind: 'CYCLE', scope: { warehouse_ids: [hq], product_ids: [screws] }, period: 'MONTHLY', day_of_period: 1, counter_ids: [U.W.id], reviewer_id: U.R.id } });
    const firstOfNext = (() => {
      const [y, m] = today.split('-').map(Number);
      return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
    })();
    const before = (await U.W.client.ok<any[]>('/stocktakes')).length;
    backend.runWarehouseJobsAt(new Date(`${firstOfNext}T00:30:00.000Z`));
    const list = await U.W.client.ok<any[]>('/stocktakes');
    expect(list.length).toBe(before + 1);
    expect(list[0]).toMatchObject({ planned_date: firstOfNext, kind: 'CYCLE', status: 'DRAFT' });
    // 同一周期不重复生成
    backend.runWarehouseJobsAt(new Date(`${firstOfNext}T03:30:00.000Z`));
    expect((await U.W.client.ok<any[]>('/stocktakes')).length).toBe(before + 1);

    // 年度核对：12 月 1 日列出全年未扫到的在用设备
    const s = sn();
    await purchaseIn(cab, { serial_numbers: [s] }, 1);
    await sellOut(s);
    const year = Number(today.slice(0, 4));
    rawDb.prepare('UPDATE devices SET last_seen_at = ? WHERE serial_number = ?').run(`${year - 1}-06-01T00:00:00.000Z`, s);
    backend.runWarehouseJobsAt(new Date(`${year}-12-01T00:30:00.000Z`));
    const checks = await U.E.client.ok<any[]>(`/asset-checks?year=${year}`);
    const mine = checks.find((c) => c.serial_number === s);
    expect(mine).toMatchObject({ status: 'PENDING', reason: 'NOT_SEEN' });
    expect((await U.E.client.call(`/asset-checks/${mine.id}/result`, { method: 'POST', body: { status: 'LOST' } })).data.error).toBe('请填写说明');
    await U.E.client.ok(`/asset-checks/${mine.id}/result`, { method: 'POST', body: { status: 'FOUND', note: '在 3 楼手术室' } });
    expect(device(s).last_seen_at > `${year}-01-01`).toBe(true);
  });

  it('未启用库位管理：盘点只分仓库（范围、分工不限库位，扫码不记库位，位置不符只比仓库，数量按仓库合计）', async () => {
    const cab2 = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `ST-CB2-${randomUUID().slice(0, 4)}`, model_name: '药品柜', bom: [], standard_price: 1000 } })).id;
    const tape = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `ST-TP-${randomUUID().slice(0, 4)}`, model_name: '胶带', material_attribute: 'PART', track_mode: 'QUANTITY', bom: [], standard_price: 2 } })).id;
    // 启用期间放在 A、B 库位的库存
    const s = [sn(), sn(), sn()];
    await purchaseIn(cab2, { serial_numbers: [s[0], s[1]], bin_id: binA }, 2);
    await purchaseIn(cab2, { serial_numbers: [s[2]], bin_id: binB }, 1);
    await purchaseIn(tape, { quantity: 4, bin_id: binA }, 4);
    await purchaseIn(tape, { quantity: 6, bin_id: binB }, 6);
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
    await admin.ok('/confirm-configs/STOCKTAKE', { method: 'PUT', body: { steps: [] } });
    try {
      // 范围、分工里的库位忽略
      const st = await U.W.client.ok<any>('/stocktakes', {
        method: 'POST',
        body: { kind: 'SPOT', scope: { warehouse_ids: [hq], bin_ids: [binA], product_ids: [cab2, tape] }, planned_date: today, reviewer_id: U.W.id, assignments: [{ user_id: U.W.id, bin_ids: [binA] }] },
      });
      expect(st.scope.bin_ids).toBeNull();
      expect(st.assignments[0].bin_ids).toEqual([]);
      await U.W.client.ok(`/stocktakes/${st.id}/start`, { method: 'POST', body: {} });
      const p0 = await U.W.client.ok<any>(`/stocktakes/${st.id}/progress`);
      // 未盘：3 台柜子 + 胶带按仓库合计 10
      expect(p0.uncounted).toBe(4);
      expect(p0.uncounted_list.find((u: any) => !u.serial_number)).toMatchObject({ warehouse_id: hq, bin_id: 0, bin_code: null, book_quantity: 10 });

      // B 库位上扫到账面在 A 的柜子：只比仓库，不算位置不符；库位记 0
      const up = await U.W.client.ok<any>(`/stocktakes/${st.id}/scans`, {
        method: 'POST',
        body: [scan({ bin_id: binB, serial_number: s[0] }), scan({ serial_number: s[1] }), scan({ bin_id: binA, product_id: tape, quantity: 9 })],
      });
      expect(up.results.map((r: any) => r.feedback)).toEqual(['OK', 'OK', 'OK']);
      expect(rawDb.prepare('SELECT DISTINCT bin_id FROM stocktake_scans WHERE stocktake_id = ?').all(st.id)).toEqual([{ bin_id: 0 }]);
      expect(up.progress.uncounted_list.map((u: any) => u.serial_number)).toEqual([s[2]]);
      expect((await U.W.client.ok<any>(`/stocktakes/${st.id}/submit`, { method: 'POST', body: { confirm: true } })).stocktake.status).toBe('REVIEWING');

      // 差异：没扫到的那台盘亏；胶带账面 10（两个库位合计）、实盘 9
      const d = await U.W.client.ok<any>(`/stocktakes/${st.id}/diffs`);
      const open = d.diffs.filter((x: any) => !x.auto_resolved);
      expect(open.map((x: any) => [x.diff_type, x.serial_number ?? x.product_id, Number(x.book_quantity), Number(x.count_quantity)]).sort()).toEqual([['LOSS', s[2], 1, 0], ['QTY', tape, 10, 9]].sort());
      expect(open.every((x: any) => x.book_bin_code === null && x.found_bin_code === null)).toBe(true);
      await U.W.client.ok(`/stocktakes/${st.id}/diffs/apply-suggestions`, { method: 'POST', body: {} });
      expect((await U.W.client.ok<any>(`/stocktakes/${st.id}/review-confirm`, { method: 'POST', body: {} })).status).toBe('DONE');
      // 盘亏 1 卷按仓库扣（A 库位 4 → 3），设备位置不动
      expect(device(s[2]).status_id).toBe('LOST');
      expect(device(s[0])).toMatchObject({ status_id: 'STOCK', warehouse_id: hq, bin_id: binA });
      expect(balance(tape, hq, binA) + balance(tape, hq, binB) + balance(tape, hq, 0)).toBe(9);
      expect(balance(tape, hq, binA)).toBe(3);
    } finally {
      await admin.ok('/confirm-configs/STOCKTAKE', { method: 'PUT', body: { steps: DEFAULT_CONFIRM_STEPS.STOCKTAKE } });
    }
  });
});
