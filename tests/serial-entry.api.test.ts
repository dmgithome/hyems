import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { ApiClient } from './helpers/client';

// WP4 序列号录入与整单出入库：设备查询（各场景判断）、入库重复提示、整单入库 / 出库、设备选择筛选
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
let cabinet = 0;
let board = 0;
let screws = 0;
let hq = 0;
let mobileSeq = 0;

const sn = (p = 'SN-WP4') => `${p}-${randomUUID().slice(0, 8)}`;
const lines = (type: 'purchase' | 'sales', id: number) => rawDb.prepare(`SELECT * FROM ${type}_contract_lines WHERE contract_id = ? ORDER BY id`).all(id) as any[];
const device = (serial: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(serial) as any;
const balance = (productId: number, warehouseId: number) =>
  Number((rawDb.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ?').get(productId, warehouseId) as any).q);
const whId = (code: string) => (rawDb.prepare('SELECT id FROM warehouses WHERE code = ?').get(code) as any).id as number;
const autoTask = (type: 'PURCHASE' | 'SALES', id: number, name: string) =>
  rawDb.prepare('SELECT status FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ? AND step_name = ? ORDER BY id DESC LIMIT 1').get(type, id, name) as any;
const docsOf = (contractId: number, businessType: string) =>
  rawDb.prepare('SELECT * FROM stock_documents WHERE contract_id = ? AND business_type = ? ORDER BY id').all(contractId, businessType) as any[];
const docLines = (docId: number) => rawDb.prepare('SELECT * FROM stock_document_lines WHERE document_id = ? ORDER BY id').all(docId) as any[];

async function createUser(key: string, roles: string[]) {
  const mobile = `136${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

const step = (over: Record<string, unknown>) => ({ handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over });

async function purchase(items: Array<[number, number]>, price = 100) {
  const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: {
      contract_no: `PO-WP4-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: items.reduce((s, [, q]) => s + q * price, 0), created_at: today,
      delivery_deadline: nextYear, warranty_end_date: nextYear, lines: items.map(([product_model_id, quantity]) => ({ product_model_id, quantity, unit_price: price })),
    },
  });
  await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
  return c.id;
}

async function sales(items: Array<[number, number]>, price = 200) {
  const c = await U.O.client.ok<{ id: number }>('/sales-contracts', {
    method: 'POST',
    body: {
      contract_no: `SO-WP4-${randomUUID().slice(0, 8)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: 'WP4 项目',
      total_amount: items.reduce((s, [, q]) => s + q * price, 0), signed_date: today, warranty_start_date: today, warranty_end_date: nextYear,
      lines: items.map(([product_model_id, quantity]) => ({ product_model_id, quantity, unit_price: price })),
    },
  });
  await U.O.client.ok(`/contracts/sales/${c.id}/flow/submit`, { method: 'POST', body: {} });
  return c.id;
}

/** 采购并（单行接口）入库 n 台到指定仓库 */
async function stockSerials(n: number, warehouseId = hq, productId = cabinet) {
  const c = await purchase([[productId, n]]);
  const serials = Array.from({ length: n }, () => sn());
  await U.W.client.ok(`/purchase-contracts/${c}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', c)[0].id, warehouse_id: warehouseId, serial_numbers: serials } });
  return serials;
}

const lookup = (serial_numbers: string[], context: Record<string, unknown>, client = U.W.client) =>
  client.ok<{ results: any[] }>('/devices/lookup', { method: 'POST', body: { serial_numbers, context } }).then((r) => r.results);

describe('WP4 序列号录入与整单出入库', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp4-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-wp4-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-WP4', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-WP4', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '终端医院-WP4' } })).id;
    cabinet = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP4-CAB-${randomUUID().slice(0, 4)}`, model_name: '高值智能柜', bom: [], standard_price: 1000 } })).id;
    board = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP4-BRD-${randomUUID().slice(0, 4)}`, model_name: '主控板', material_attribute: 'PART', bom: [], standard_price: 300 } })).id;
    screws = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP4-SCR-${randomUUID().slice(0, 4)}`, model_name: '螺丝包', material_attribute: 'PART', track_mode: 'QUANTITY', unit: '包', bom: [], standard_price: 5 } })).id;

    await createUser('O', ['CONTRACT_OWNER']);
    await createUser('W', ['WAREHOUSE']);
    await createUser('F', ['FINANCE']);
    hq = whId('WH-001');
    await admin.ok(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'A-01' } });

    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '全部入库', kind: 'AUTO', auto_condition: 'INBOUND_ALL' })], settings: { change_step_seqs: 'ALL' } } });
    await admin.ok('/contract-flows/config/SALES', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '全部出库', kind: 'AUTO', auto_condition: 'OUTBOUND_ALL' })], settings: { change_step_seqs: 'ALL' } } });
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

  it('设备查询：入库 / 出库 / 调拨 / 退货各场景的判断；物料、状态、位置；无权限 403', async () => {
    const [a, b] = await stockSerials(2);
    // 一台进待检区（到货需验收）
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
    const [c] = await stockSerials(1);
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });
    const fresh = sn('NEW');

    const asIn = await lookup([a, fresh, a], { mode: 'in' });
    expect(asIn).toHaveLength(2);
    expect(asIn[0]).toMatchObject({ serial_number: a, found: true, product_id: cabinet, product_name: '高值智能柜', status_id: 'STOCK', warehouse_id: hq, usable: true });
    expect(asIn[0].verdict).toMatchObject({ ok: false, reason: '已存在：高值智能柜，在库，主仓' });
    expect(asIn[1]).toMatchObject({ serial_number: fresh, found: false, verdict: { ok: true, note: '新设备' } });

    const asOut = await lookup([a, c, fresh], { mode: 'out', product_id: cabinet });
    expect(asOut.map((r) => r.verdict.ok)).toEqual([true, false, false]);
    expect(asOut[1]).toMatchObject({ usable: false, warehouse_name: '待检区' });
    expect(asOut[1].verdict.reason).toContain('待检区');
    expect(asOut[2].verdict.reason).toBe('系统中没有这个序列号');
    expect((await lookup([a], { mode: 'out', product_id: board, product_name: '主控板' }))[0].verdict.reason).toBe('物料为“高值智能柜”，不是“主控板”');

    // 预留给合同 s1：其他合同不能用，本合同可以
    const s1 = await sales([[cabinet, 1]]);
    await U.W.client.ok(`/sales-contracts/${s1}/reservations`, { method: 'POST', body: { line_id: lines('sales', s1)[0].id, serial_numbers: [b] } });
    const s1No = (rawDb.prepare('SELECT contract_no FROM sales_contracts WHERE id = ?').get(s1) as any).contract_no;
    expect((await lookup([b], { mode: 'out' }))[0]).toMatchObject({ reserved_for: s1, reserved_contract_no: s1No, usable: false });
    expect((await lookup([b], { mode: 'out', contract_id: s1 }))[0].verdict).toMatchObject({ ok: true, note: '本合同预留' });
    // 调拨：不要求仓库计入可用，但须在所选仓库、未预留
    const asStock = await lookup([a, b, c], { mode: 'stock', warehouse_id: hq });
    expect(asStock.map((r) => r.verdict.ok)).toEqual([true, false, false]);
    expect(asStock[1].verdict.reason).toContain('已预留给合同');
    expect(asStock[2].verdict.reason).toBe('不在所选仓库（在待检区）');
    expect((await lookup([c], { mode: 'stock' }))[0].verdict.ok).toBe(true);
    expect((await lookup([b], { mode: 'stock', allow_reserved: true }))[0].verdict.ok).toBe(true);

    // 出库后：退货场景可用，并带出销售合同、客户、医院
    await U.W.client.ok(`/sales-contracts/${s1}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s1)[0].id, serial_numbers: [b] } });
    const sold = (await lookup([b, a], { mode: 'returned' }));
    expect(sold[0]).toMatchObject({ status_id: 'SOLD', sales_contract_id: s1, customer_id: customerId, terminal_customer_id: terminalId, terminal_customer_name: '终端医院-WP4', verdict: { ok: true } });
    expect(sold[1].verdict.reason).toBe('当前为“在库”，只有已售出的设备可以退货');
    expect((await lookup([b], { mode: 'in' }))[0].verdict.reason).toBe(`已存在：高值智能柜，已售出，终端医院-WP4 · 合同 ${s1No}`);

    expect((await U.F.client.call('/devices/lookup', { method: 'POST', body: { serial_numbers: [a], context: { mode: 'in' } } })).status).toBe(403);
    expect((await U.W.client.call('/devices/lookup', { method: 'POST', body: { serial_numbers: 'x' } })).status).toBe(400);
  });

  it('入库 SN 重复：说明已被哪个物料、什么状态、在哪占用（E4）', async () => {
    // 启用库位管理时说明到库位；未启用（默认）只说仓库
    await admin.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } });
    const a = sn();
    const pc = await purchase([[cabinet, 1]]);
    const binId = (rawDb.prepare(`SELECT id FROM warehouse_bins WHERE warehouse_id = ? AND code = 'A-01'`).get(hq) as any).id;
    await U.W.client.ok(`/purchase-contracts/${pc}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', pc)[0].id, warehouse_id: hq, bin_id: binId, serial_numbers: [a] } });
    const c = await purchase([[board, 2]]);
    const res = await U.W.client.call(`/purchase-contracts/${c}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', c)[0].id, warehouse_id: hq, serial_numbers: [a, sn()] } });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe(`以下 SN 已存在，无法重复入库：${a}（高值智能柜，在库，主仓 / A-01）`);
    expect(lines('purchase', c)[0].delivered_quantity).toBe(0);
    await admin.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
    const again = await U.W.client.call(`/purchase-contracts/${c}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', c)[0].id, warehouse_id: hq, serial_numbers: [a] } });
    expect(again.data.error).toBe(`以下 SN 已存在，无法重复入库：${a}（高值智能柜，在库，主仓）`);
  });

  it('整单入库：多行一张单据；空行跳过；任一行不通过整单不写；超量、跨行重复 SN；全部入库自动环节', async () => {
    const c = await purchase([[cabinet, 2], [board, 1], [screws, 50]]);
    const [l1, l2, l3] = lines('purchase', c);
    const existing = (await stockSerials(1))[0];
    const s1 = sn();
    const s2 = sn();

    // 第 2 行 SN 已存在 → 整单 409，第 1 行也不写
    const bad = await U.W.client.call(`/purchase-contracts/${c}/inbound-batch`, {
      method: 'POST',
      body: { lines: [{ contract_line_id: l1.id, serial_numbers: [s1, s2], warehouse_id: hq }, { contract_line_id: l2.id, serial_numbers: [existing], warehouse_id: hq }] },
    });
    expect(bad.status).toBe(409);
    expect(bad.data.error).toContain('第 2 行 主控板：以下 SN 已存在');
    expect(device(s1)).toBeUndefined();
    expect(lines('purchase', c)[0].delivered_quantity).toBe(0);

    // 超量、跨行重复 SN、全部为空
    const over = await U.W.client.call(`/purchase-contracts/${c}/inbound-batch`, { method: 'POST', body: { lines: [{ contract_line_id: l3.id, quantity: 51, warehouse_id: hq }] } });
    expect(over.status).toBe(409);
    expect(over.data.error).toContain('剩余 50');
    const dup = await U.W.client.call(`/purchase-contracts/${c}/inbound-batch`, {
      method: 'POST', body: { lines: [{ contract_line_id: l1.id, serial_numbers: [s1], warehouse_id: hq }, { contract_line_id: l2.id, serial_numbers: [s1], warehouse_id: hq }] },
    });
    expect(dup.status).toBe(400);
    expect(dup.data.error).toContain('在多行中重复填写');
    const empty = await U.W.client.call(`/purchase-contracts/${c}/inbound-batch`, { method: 'POST', body: { lines: [{ contract_line_id: l1.id, serial_numbers: [] }, { contract_line_id: l3.id, quantity: 0 }] } });
    expect(empty.status).toBe(400);
    expect(empty.data.error).toBe('请至少填写一行的序列号或数量');
    expect((await U.F.client.call(`/purchase-contracts/${c}/inbound-batch`, { method: 'POST', body: { lines: [{ contract_line_id: l3.id, quantity: 1 }] } })).status).toBe(403);

    // 第一次：两行（第 2 行空着跳过）
    const r1 = await U.W.client.ok<any>(`/purchase-contracts/${c}/inbound-batch`, {
      method: 'POST',
      body: { remarks: '第一批到货', lines: [{ contract_line_id: l1.id, serial_numbers: [s1, s2], warehouse_id: hq }, { contract_line_id: l2.id, serial_numbers: [] }, { contract_line_id: l3.id, quantity: 30, warehouse_id: hq }] },
    });
    expect(r1).toMatchObject({ success: true, count: 32, inspection: false });
    expect(r1.lines).toHaveLength(2);
    const docs1 = docsOf(c, 'PURCHASE_IN');
    expect(docs1).toHaveLength(1);
    expect(docs1[0]).toMatchObject({ doc_no: r1.doc_no, total_quantity: 32, remarks: '第一批到货' });
    expect(docLines(docs1[0].id).map((l) => [l.contract_line_id, l.quantity])).toEqual([[l1.id, 2], [l3.id, 30]]);
    expect(device(s1)).toMatchObject({ status_id: 'STOCK', warehouse_id: hq, purchase_contract_id: c });
    expect(balance(screws, hq)).toBe(30);
    expect(lines('purchase', c).map((l) => l.delivered_quantity)).toEqual([2, 0, 30]);
    expect(autoTask('PURCHASE', c, '全部入库')?.status).not.toBe('DONE');

    // 第二次补齐剩余 → 全部入库自动环节完成（提交后重判一次）
    await U.W.client.ok(`/purchase-contracts/${c}/inbound-batch`, {
      method: 'POST', body: { lines: [{ contract_line_id: l2.id, serial_numbers: [sn()], warehouse_id: hq }, { contract_line_id: l3.id, quantity: 20, warehouse_id: hq }] },
    });
    expect(lines('purchase', c).map((l) => l.delivered_quantity)).toEqual([2, 1, 50]);
    expect(autoTask('PURCHASE', c, '全部入库').status).toBe('DONE');
  });

  it('整单入库开启到货验收：各行进待检区并生成待检记录', async () => {
    const c = await purchase([[cabinet, 1], [screws, 5]]);
    const [l1, l2] = lines('purchase', c);
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
    try {
      const s = sn();
      const r = await U.W.client.ok<any>(`/purchase-contracts/${c}/inbound-batch`, { method: 'POST', body: { lines: [{ contract_line_id: l1.id, serial_numbers: [s], warehouse_id: hq }, { contract_line_id: l2.id, quantity: 5, warehouse_id: hq }] } });
      expect(r.inspection).toBe(true);
      expect(device(s).warehouse_id).toBe(whId('WH-INSPECT'));
      expect(balance(screws, whId('WH-INSPECT'))).toBeGreaterThanOrEqual(5);
      const pending = rawDb.prepare('SELECT * FROM inspection_lines WHERE contract_id = ? ORDER BY id').all(c) as any[];
      expect(pending.map((p) => [p.contract_line_id, p.serial_number, p.quantity, p.intended_warehouse_id])).toEqual([[l1.id, s, 1, hq], [l2.id, null, 5, hq]]);
    } finally {
      await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });
    }
  });

  it('整单出库：多行一张单据；消耗本合同预留；数量物料按仓库可用；任一行不通过整单不写；全部出库自动环节', async () => {
    const cabs = await stockSerials(3);
    const boards = await stockSerials(1, hq, board);
    const pc = await purchase([[screws, 40]]);
    await U.W.client.ok(`/purchase-contracts/${pc}/inbound`, { method: 'POST', body: { contract_line_id: lines('purchase', pc)[0].id, quantity: 40, warehouse_id: hq } });
    // 一台主控板进待检区（不可出库）
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
    const [inspecting] = await stockSerials(1, hq, board);
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });

    const s = await sales([[cabinet, 2], [board, 1], [screws, 10]]);
    const [l1, l2, l3] = lines('sales', s);
    const reserved = await U.W.client.ok<any>(`/sales-contracts/${s}/reservations`, { method: 'POST', body: { line_id: l1.id, quantity: 2 } });
    const reservedSns = reserved.reservations.filter((r: any) => r.status === 'ACTIVE').map((r: any) => r.serial_number);
    expect(reservedSns).toHaveLength(2);
    const screwsBefore = balance(screws, hq);

    // 第 2 行用待检区的设备 → 整单 409，第 1、3 行也不出
    const bad = await U.W.client.call(`/sales-contracts/${s}/outbound-batch`, {
      method: 'POST',
      body: { lines: [{ contract_line_id: l1.id, serial_numbers: reservedSns }, { contract_line_id: l2.id, serial_numbers: [inspecting] }, { contract_line_id: l3.id, quantity: 10, warehouse_id: hq }] },
    });
    expect(bad.status).toBe(409);
    expect(bad.data.error).toContain('第 2 行 主控板');
    expect(bad.data.error).toContain('待检区');
    expect(device(reservedSns[0]).status_id).toBe('STOCK');
    expect(balance(screws, hq)).toBe(screwsBefore);
    expect(lines('sales', s).map((l) => l.shipped_quantity || 0)).toEqual([0, 0, 0]);

    // 超量
    const over = await U.W.client.call(`/sales-contracts/${s}/outbound-batch`, { method: 'POST', body: { lines: [{ contract_line_id: l3.id, quantity: 11, warehouse_id: hq }] } });
    expect(over.status).toBe(409);
    expect(over.data.error).toContain('剩余 10');

    const r = await U.W.client.ok<any>(`/sales-contracts/${s}/outbound-batch`, {
      method: 'POST',
      body: { lines: [{ contract_line_id: l1.id, serial_numbers: reservedSns }, { contract_line_id: l2.id, serial_numbers: [boards[0]] }, { contract_line_id: l3.id, quantity: 10, warehouse_id: hq }] },
    });
    expect(r).toMatchObject({ success: true, count: 13 });
    const docs = docsOf(s, 'SALES_OUT');
    expect(docs).toHaveLength(1);
    // 同一明细跨库位的设备按位置分行
    expect(Array.from(new Set(docLines(docs[0].id).map((l) => l.contract_line_id)))).toEqual([l1.id, l2.id, l3.id]);
    expect(lines('sales', s).map((l) => l.shipped_quantity)).toEqual([2, 1, 10]);
    expect(balance(screws, hq)).toBe(screwsBefore - 10);
    for (const x of [...reservedSns, boards[0]]) expect(device(x)).toMatchObject({ status_id: 'SOLD', sales_contract_id: s });
    // 出库带入销售合同维保截止日（安装验收时再按投用日重算）
    for (const x of [...reservedSns, boards[0]]) expect(device(x).warranty_end_date).toBe(nextYear);
    // 预留记为已出库（不是释放）
    const res = rawDb.prepare('SELECT status, consumed_doc_no FROM stock_reservations WHERE contract_id = ? ORDER BY id').all(s) as any[];
    expect(res.every((x) => x.status === 'CONSUMED' && x.consumed_doc_no === r.doc_no)).toBe(true);
    expect(autoTask('SALES', s, '全部出库').status).toBe('DONE');
    // 没用到的那台柜子仍在库
    expect(cabs.filter((x) => !reservedSns.includes(x)).every((x) => device(x).status_id === 'STOCK')).toBe(true);
  });

  it('设备选择筛选：只列可用（在库、计入可用仓库、未被其他合同预留），按入库先后；带仓库、库位、预留', async () => {
    const product = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP4-PK-${randomUUID().slice(0, 4)}`, model_name: '选择测试柜', bom: [], standard_price: 10 } })).id;
    const [x, y] = await stockSerials(2, hq, product);
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
    const [z] = await stockSerials(1, hq, product);
    await admin.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });
    const s = await sales([[product, 1]]);
    await U.W.client.ok(`/sales-contracts/${s}/reservations`, { method: 'POST', body: { line_id: lines('sales', s)[0].id, serial_numbers: [y] } });

    const all = await U.W.client.ok<any>(`/devices?status=STOCK&product_model_id=${product}&limit=50&order=fifo`);
    expect(all.data.map((d: any) => d.serial_number).sort()).toEqual([x, y, z].sort());
    expect(all.data.find((d: any) => d.serial_number === z)).toMatchObject({ warehouse_name: '待检区', warehouse_counts_available: false });
    expect(all.data.find((d: any) => d.serial_number === y)).toMatchObject({ reserved_for: s, warehouse_name: '主仓' });

    // 借出、领用等：只列可用的（C6）
    const usable = await U.W.client.ok<any>(`/devices?status=STOCK&product_model_id=${product}&available=1&unreserved=1&order=fifo`);
    expect(usable.data.map((d: any) => d.serial_number)).toEqual([x]);
    expect(usable.total).toBe(1);
    // 本合同出库：本合同预留的也列出
    const forS = await U.W.client.ok<any>(`/devices?status=STOCK&product_model_id=${product}&available=1&unreserved=1&for_contract_id=${s}&order=fifo`);
    expect(forS.data.map((d: any) => d.serial_number).sort()).toEqual([x, y].sort());
    // 仓库、文字筛选
    expect((await U.W.client.ok<any>(`/devices?status=STOCK&product_model_id=${product}&warehouse_id=${whId('WH-INSPECT')}`)).data.map((d: any) => d.serial_number)).toEqual([z]);
    expect((await U.W.client.ok<any>(`/devices?status=STOCK&q=${encodeURIComponent('待检')}&product_model_id=${product}`)).data.map((d: any) => d.serial_number)).toEqual([z]);
  });
});
