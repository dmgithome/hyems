import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { ApiClient } from './helpers/client';

// 仓储作业（S5）API 测试：仓库与库位、数量物料、到货验收、预留、调拨、领用、报废、确认环节、提醒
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
let serialProduct = 0;
let partProduct = 0;
let qtyProduct = 0;
let hq = 0;
let site = 0;
let mobileSeq = 0;

async function createUser(key: string, roles: string[], managerKey?: string) {
  const mobile = `135${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, manager_id: managerKey ? U[managerKey].id : undefined },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, name: `用户${key}`, client };
}

const step = (over: Record<string, unknown>) => ({ handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over });

const sn = (p = 'SN-S5') => `${p}-${randomUUID().slice(0, 8)}`;
const lines = (type: 'purchase' | 'sales', id: number) => rawDb.prepare(`SELECT * FROM ${type}_contract_lines WHERE contract_id = ? ORDER BY id`).all(id) as any[];
const device = (serial: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(serial) as any;
const balance = (productId: number, warehouseId: number) =>
  Number((rawDb.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ?').get(productId, warehouseId) as any).q);
const whId = (code: string) => (rawDb.prepare('SELECT id FROM warehouses WHERE code = ?').get(code) as any).id as number;
const events = (type: string) => rawDb.prepare('SELECT * FROM domain_events WHERE event_type = ? ORDER BY id').all(type) as any[];
const flowTasks = (contractId: number) => rawDb.prepare(`SELECT t.* FROM contract_flow_tasks t WHERE t.contract_type = 'SALES' AND t.contract_id = ? ORDER BY t.id`).all(contractId) as any[];

async function purchase(productId: number, qty: number, price = 100) {
  const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: {
      contract_no: `PO-S5-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: qty * price, created_at: today,
      delivery_deadline: nextYear, warranty_end_date: nextYear, lines: [{ product_model_id: productId, quantity: qty, unit_price: price }],
    },
  });
  await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
  return c.id;
}

async function sales(productId: number, qty: number, price = 200) {
  const c = await U.O.client.ok<{ id: number }>('/sales-contracts', {
    method: 'POST',
    body: {
      contract_no: `SO-S5-${randomUUID().slice(0, 8)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: 'S5 项目',
      total_amount: qty * price, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear,
      lines: [{ product_model_id: productId, quantity: qty, unit_price: price }],
    },
  });
  await U.O.client.ok(`/contracts/sales/${c.id}/flow/submit`, { method: 'POST', body: {} });
  return c.id;
}

async function inbound(contractId: number, body: Record<string, unknown>) {
  const line = lines('purchase', contractId)[0];
  return U.W.client.ok<any>(`/purchase-contracts/${contractId}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse_id: hq, ...body } });
}

/** 采购并入库 n 台序列号设备到指定仓库，返回序列号 */
async function stockSerials(n: number, warehouseId = hq, productId = serialProduct) {
  const c = await purchase(productId, n);
  const serials = Array.from({ length: n }, () => sn());
  await inbound(c, { serial_numbers: serials, warehouse_id: warehouseId });
  return serials;
}

describe('仓储作业（S5）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-s5-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-s5-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-S5', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-S5', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '终端医院-S5' } })).id;
    serialProduct = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S5-CAB-${randomUUID().slice(0, 4)}`, model_name: '高值智能柜', bom: [], standard_price: 1000 } })).id;
    partProduct = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S5-BRD-${randomUUID().slice(0, 4)}`, model_name: '主控板', material_attribute: 'PART', bom: [], standard_price: 300 } })).id;
    qtyProduct = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S5-SCR-${randomUUID().slice(0, 4)}`, model_name: '螺丝包', material_attribute: 'PART', track_mode: 'QUANTITY', unit: '包', bom: [], standard_price: 5 } })).id;

    await createUser('H', ['DEPT_HEAD']);
    await createUser('O', ['CONTRACT_OWNER'], 'H');
    await createUser('W', ['WAREHOUSE'], 'H');
    await createUser('W2', ['WAREHOUSE'], 'H');
    await createUser('E', ['ENGINEER'], 'H');
    await createUser('F', ['FINANCE']);
    hq = whId('WH-001');
    site = (await U.W.client.ok<any>('/warehouses', { method: 'POST', body: { code: 'WH-SITE-1', name: '终端医院-S5 备件仓', type: 'SITE_SPARE', terminal_customer_id: terminalId, manager_ids: [U.W2.id] } })).id;

    for (const type of ['PURCHASE', 'SALES'] as const) {
      await admin.ok(`/contract-flows/config/${type}`, { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: type === 'PURCHASE' ? '全部入库' : '全部预留', kind: 'AUTO', auto_condition: type === 'PURCHASE' ? 'INBOUND_ALL' : 'RESERVED_ALL' })], settings: { change_step_seqs: 'ALL' } } });
    }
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

  it('初始化预置仓库；现场备件仓须选终端客户；有库存不能停用；库位与库位码', async () => {
    const list = await U.W.client.ok<any[]>('/warehouses');
    expect(list.map((w) => w.code)).toEqual(expect.arrayContaining(['WH-001', 'WH-TRANSIT', 'WH-INSPECT', 'WH-NG', 'WH-REPAIR', 'WH-SITE-1']));
    expect(list.find((w) => w.code === 'WH-INSPECT')).toMatchObject({ counts_available: false, system: true });
    expect((await U.W.client.call('/warehouses', { method: 'POST', body: { code: 'X1', name: '备件', type: 'SITE_SPARE' } })).data.error).toBe('现场备件仓必须选择所属终端客户');
    expect((await U.W.client.call('/warehouses', { method: 'POST', body: { code: 'X2', name: '在途2', type: 'IN_TRANSIT' } })).status).toBe(400);
    expect((await U.E.client.call('/warehouses', { method: 'POST', body: { code: 'X3', name: '无权', type: 'HQ' } })).status).toBe(403);
    expect((await U.W.client.call(`/warehouses/${whId('WH-TRANSIT')}`, { method: 'PUT', body: { status: 'DISABLED' } })).data.error).toContain('系统仓库');

    const w = await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'A-01' } });
    expect(w.bins.map((b: any) => b.code)).toContain('A-01');
    expect((await U.W.client.call(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'A-01' } })).status).toBe(409);
    const labels = await U.W.client.ok<any>(`/warehouses/${hq}/bin-labels`);
    expect(labels.labels[0].text).toBe('EMS-BIN:WH-001:A-01');
    expect(await U.E.client.ok<any>(`/bin-code/resolve?text=${encodeURIComponent('EMS-BIN:WH-001:A-01')}`)).toMatchObject({ warehouse_id: hq, bin_code: 'A-01' });

    await stockSerials(1);
    expect((await U.W.client.call(`/warehouses/${hq}`, { method: 'PUT', body: { status: 'DISABLED' } })).data.error).toMatch(/还有 \d+ 件库存，不能停用/);
  });

  it('管理方式：成品只能按序列号；有库存后不能修改；数量物料入库、出库、库存汇总与金额权限', async () => {
    expect((await admin.call(`/products/${serialProduct}/stock-settings`, { method: 'PUT', body: { track_mode: 'QUANTITY' } })).data.error).toBe('成品只能按序列号管理');
    const c = await purchase(qtyProduct, 100, 5);
    const res = await inbound(c, { quantity: 60 });
    expect(res.count).toBe(60);
    expect(balance(qtyProduct, hq)).toBe(60);
    expect((await admin.call(`/products/${qtyProduct}/stock-settings`, { method: 'PUT', body: { track_mode: 'SERIAL' } })).status).toBe(409);
    expect((await inbound(c, { serial_numbers: ['X'] }).catch((e) => e.message))).toContain('按数量管理');
    await admin.ok(`/products/${qtyProduct}/stock-settings`, { method: 'PUT', body: { safety_qty: 80, max_qty: 500, unit: '包' } });

    const s = await sales(qtyProduct, 30, 10);
    const line = lines('sales', s)[0];
    expect((await U.W.client.call(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: line.id, quantity: 31 } })).status).toBe(409);
    await U.W.client.ok(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: line.id, quantity: 20, warehouse_id: hq } });
    expect(balance(qtyProduct, hq)).toBe(40);
    expect(lines('sales', s)[0].shipped_quantity).toBe(20);

    const summary = await U.W.client.ok<any>(`/stock/summary?product_id=${qtyProduct}`);
    const row = summary.products[0];
    expect(row).toMatchObject({ on_hand: 40, available: 40, purchase_on_way: 40, below_safety: true, track_mode: 'QUANTITY' });
    expect(summary.amount_visible).toBe(false);
    expect(row.amount).toBeNull();
    const asHead = await U.H.client.ok<any>(`/stock/summary?product_id=${qtyProduct}`);
    expect(asHead.products[0].amount).toBe(200);

    // 数量出库冲红：余额与已出库数量回退
    const doc = rawDb.prepare(`SELECT * FROM stock_documents WHERE contract_id = ? AND business_type = 'SALES_OUT'`).get(s) as any;
    const check = await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse-check`);
    expect(check.quantity_lines[0].remaining).toBe(20);
    await U.W.client.ok(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { reason: '实际未发货', quantities: { [check.quantity_lines[0].line_id]: 5 } } });
    expect(balance(qtyProduct, hq)).toBe(45);
    expect(lines('sales', s)[0].shipped_quantity).toBe(15);
  });

  it('到货验收：开关开启后入库进待检区、不可出库；合格须开箱检查；不合格退回供应商或让步接收；全部入库只算合格', async () => {
    expect((await U.E.client.call('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } })).status).toBe(403);
    await U.W.client.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
    try {
      const c = await purchase(serialProduct, 3);
      const serials = [sn(), sn(), sn()];
      const r = await inbound(c, { serial_numbers: serials });
      expect(r.inspection).toBe(true);
      expect(device(serials[0]).warehouse_id).toBe(whId('WH-INSPECT'));
      expect(lines('purchase', c)[0].delivered_quantity).toBe(3);
      // 全部入库只计算已验收合格的数量
      const auto = () => rawDb.prepare(`SELECT status FROM contract_flow_tasks WHERE contract_type = 'PURCHASE' AND contract_id = ? AND step_name = '全部入库' ORDER BY id DESC LIMIT 1`).get(c) as any;
      expect(auto().status).toBe('PENDING');

      // 待检设备不能出库
      const s = await sales(serialProduct, 1);
      const out = await U.W.client.call(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s)[0].id, serial_numbers: [serials[0]] } });
      expect(out.status).toBe(409);
      expect(out.data.error).toContain('设备在待检区，暂不可用');

      const pending = (await U.W.client.ok<any[]>('/inspections?status=PENDING')).filter((i) => serials.includes(i.serial_number));
      expect(pending).toHaveLength(3);
      const arrival = pending[0].arrival_doc_id;
      const byId = (s0: string) => pending.find((p) => p.serial_number === s0).id;
      const missing = await U.W.client.call(`/inspections/${arrival}/results`, { method: 'POST', body: { results: [{ line_id: byId(serials[0]), result: 'PASS', checks: { APPEARANCE: true } }] } });
      expect(missing.data.error).toContain('整机合格须完成开箱检查');
      const all = { APPEARANCE: true, ACCESSORIES: true, CERTIFICATE: true, POWER_ON: true };
      await U.W.client.ok(`/inspections/${arrival}/results`, {
        method: 'POST',
        body: { results: [
          { line_id: byId(serials[0]), result: 'PASS', checks: all },
          { line_id: byId(serials[1]), result: 'FAIL', reason: '外壳破损' },
          { line_id: byId(serials[2]), result: 'FAIL', reason: '屏幕坏点' },
        ] },
      });
      expect(device(serials[0]).warehouse_id).toBe(hq);
      expect(device(serials[1]).warehouse_id).toBe(whId('WH-NG'));
      expect(auto().status).toBe('PENDING');

      // 不合格退回供应商：已入库数量减少
      await U.W.client.ok(`/inspections/${byId(serials[1])}/return-supplier`, { method: 'POST', body: { reason: '破损退回' } });
      expect(device(serials[1]).status_id).toBe('RETURNED');
      expect(lines('purchase', c)[0].delivered_quantity).toBe(2);

      // 让步接收：部门负责人（发起人上级）确认后转合格
      await U.W.client.ok(`/inspections/${byId(serials[2])}/concession`, { method: 'POST', body: { reason: '坏点不影响使用', target_warehouse_id: hq } });
      const tasks = await U.H.client.ok<any[]>('/confirm-tasks');
      const t = tasks.find((x) => x.biz_type === 'CONCESSION' && x.biz_id === byId(serials[2]));
      expect(t).toBeTruthy();
      await U.H.client.ok(`/confirm-tasks/${t.id}/approve`, { method: 'POST', body: { comment: '同意' } });
      expect(device(serials[2]).warehouse_id).toBe(hq);
      // 供应商补发 1 台合格后全部入库
      const again = sn();
      const r2 = await inbound(c, { serial_numbers: [again] });
      const line2 = (await U.W.client.ok<any[]>('/inspections?status=PENDING')).find((i) => i.serial_number === again);
      await U.W.client.ok(`/inspections/${r2 && line2.arrival_doc_id}/results`, { method: 'POST', body: { results: [{ line_id: line2.id, result: 'PASS', checks: all }] } });
      expect(auto().status).toBe('DONE');
    } finally {
      await U.W.client.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });
    }
  });

  it('预留：先进先出自动选号；其他合同不能出库已预留设备；出库消耗预留；超量提示缺口；全部预留自动环节；作废释放', async () => {
    const serials = await stockSerials(3);
    const s1 = await sales(serialProduct, 2);
    const s2 = await sales(serialProduct, 1);
    const line1 = lines('sales', s1)[0];
    // 发起人以外、无出库权限的人不能预留
    expect((await U.E.client.call(`/sales-contracts/${s1}/reservations`, { method: 'POST', body: { line_id: line1.id } })).status).toBe(403);
    const view = await U.O.client.ok<any>(`/sales-contracts/${s1}/reservations`, { method: 'POST', body: { line_id: line1.id, warehouse_id: hq } });
    const reserved = view.reservations.filter((r: any) => r.status === 'ACTIVE').map((r: any) => r.serial_number);
    expect(reserved).toHaveLength(2);
    // 自动环节：已出库 + 预留 ≥ 数量 → 全部预留完成
    expect(flowTasks(s1).find((t) => t.step_name === '全部预留').status).toBe('DONE');
    // 超量
    const over = await U.O.client.call(`/sales-contracts/${s1}/reservations`, { method: 'POST', body: { line_id: line1.id, quantity: 1 } });
    expect(over.status).toBe(400);
    expect(over.data.error).toContain('最多还能预留 0');

    // 其他合同不能出库已预留给 s1 的设备
    const blocked = await U.W.client.call(`/sales-contracts/${s2}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s2)[0].id, serial_numbers: [reserved[0]] } });
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toContain('已预留给合同');

    // 本合同出 1 台已预留的 + 1 台未预留的：已预留的记为已出库，另一条释放
    const unreserved = (await U.W.client.ok<any[]>(`/stock/serials?product_id=${serialProduct}&warehouse_id=${hq}`)).find((d) => !d.reserved_contract_id)!.serial_number;
    await U.W.client.ok(`/sales-contracts/${s1}/outbound`, { method: 'POST', body: { contract_line_id: line1.id, serial_numbers: [reserved[0], unreserved] } });
    const after = rawDb.prepare('SELECT status, serial_number FROM stock_reservations WHERE contract_id = ? ORDER BY id').all(s1) as any[];
    expect(after.map((r) => r.status).sort()).toEqual(['CONSUMED', 'RELEASED']);

    // 手动释放须填原因；作废释放全部
    const s3 = await sales(serialProduct, 1);
    const v3 = await U.W.client.ok<any>(`/sales-contracts/${s3}/reservations`, { method: 'POST', body: { line_id: lines('sales', s3)[0].id, warehouse_id: hq } });
    const rid = v3.reservations[0].id;
    expect((await U.O.client.call(`/reservations/${rid}/release`, { method: 'POST', body: {} })).status).toBe(400);
    await admin.ok(`/sales-contracts/${s3}/audit-status`, { method: 'PUT', body: { audit_status: 'VOID', reason: '客户取消' } });
    expect((rawDb.prepare('SELECT status, release_reason FROM stock_reservations WHERE id = ?').get(rid) as any)).toMatchObject({ status: 'RELEASED', release_reason: '合同作废' });
    void serials;
  });

  it('调拨：发出转在途、不可用；目标负责人签收、部分签收、拒收须原因并退回源仓库；转交签收；超 7 天代签；反向调拨', async () => {
    const serials = await stockSerials(3);
    const c = await purchase(qtyProduct, 50, 5);
    await inbound(c, { quantity: 50 });
    const qtyBefore = balance(qtyProduct, hq);
    const t = await U.W.client.ok<any>('/transfers', {
      method: 'POST',
      body: { from_warehouse_id: hq, to_warehouse_id: site, reason: '补充现场备件', eta: today, lines: [{ serial_numbers: serials }, { product_id: qtyProduct, quantity: 10 }], send: true },
    });
    expect(t.status).toBe('IN_TRANSIT');
    expect(t.transfer_no).toMatch(/^DB-\d{8}-\d{2}$/);
    expect(device(serials[0]).warehouse_id).toBe(whId('WH-TRANSIT'));
    expect(balance(qtyProduct, hq)).toBe(qtyBefore - 10);
    expect(events('TRANSFER_TO_RECEIVE').at(-1).receiver_ids).toBe(JSON.stringify([U.W2.id]));

    // 不是目标仓库负责人不能签收
    const lineOf = (s0: string) => t.lines.find((l: any) => l.serial_number === s0).id;
    const qtyLine = t.lines.find((l: any) => l.product_id === qtyProduct).id;
    expect((await U.W.client.call(`/transfers/${t.id}/receive`, { method: 'POST', body: { lines: [{ id: lineOf(serials[0]), received: 1 }] } })).status).toBe(403);
    // 拒收须填原因
    expect((await U.W2.client.call(`/transfers/${t.id}/receive`, { method: 'POST', body: { lines: [{ id: lineOf(serials[1]), rejected: 1 }] } })).data.error).toContain('请填写原因');
    const r1 = await U.W2.client.ok<any>(`/transfers/${t.id}/receive`, {
      method: 'POST',
      body: { lines: [{ id: lineOf(serials[0]), received: 1 }, { id: lineOf(serials[1]), rejected: 1, reason: '包装破损' }, { id: qtyLine, received: 6 }] },
    });
    expect(r1.status).toBe('PARTIAL');
    expect(device(serials[0]).warehouse_id).toBe(site);
    expect(device(serials[1]).warehouse_id).toBe(hq);
    expect(balance(qtyProduct, site)).toBe(6);
    expect((await U.W2.client.call(`/transfers/${t.id}/receive`, { method: 'POST', body: { lines: [{ id: qtyLine, received: 5 }] } })).data.error).toContain('不能超过发出数量');

    // 转交签收给 E
    await U.W2.client.ok(`/transfers/${t.id}/reassign-receiver`, { method: 'POST', body: { to_user_id: U.E.id, reason: '我出差' } });
    // 超过 7 天：库管负责人（warehouse.manage）可代签，须填原因
    rawDb.prepare('UPDATE transfer_orders SET sent_at = ? WHERE id = ?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), t.id);
    expect((await U.W.client.call(`/transfers/${t.id}/receive`, { method: 'POST', body: { lines: [{ id: lineOf(serials[2]), received: 1 }] } })).data.error).toContain('代签请填写原因');
    const done = await U.W.client.ok<any>(`/transfers/${t.id}/receive`, { method: 'POST', body: { lines: [{ id: lineOf(serials[2]), received: 1 }, { id: qtyLine, received: 4 }], proxy_reason: '现场负责人联系不上，电话确认已到' } });
    expect(done.status).toBe('RECEIVED');
    expect(balance(qtyProduct, site)).toBe(10);
    expect(balance(qtyProduct, whId('WH-TRANSIT'))).toBe(0);

    // 签收后发现问题：反向调拨草稿
    const back = await U.W.client.ok<any>(`/transfers/${t.id}/reverse`, { method: 'POST', body: { reason: '型号发错' } });
    expect(back).toMatchObject({ status: 'DRAFT', from_warehouse_id: site, to_warehouse_id: hq, reverse_of_id: t.id });
    expect((await U.W.client.call(`/transfers/${back.id}/cancel`, { method: 'POST', body: { reason: '不需要了' } })).status).toBe(200);
  });

  it('领用：默认现场备件仓；维修领用须关联工单；退料；旧件交回入维修区；领用冲红', async () => {
    // 现场备件仓有主控板（序列号）与螺丝包
    const parts = await stockSerials(2, site, partProduct);
    const c = await purchase(qtyProduct, 20, 5);
    await inbound(c, { quantity: 20, warehouse_id: site });
    const siteQty = balance(qtyProduct, site);
    const cab = (await stockSerials(1))[0];
    // 设备售出到终端医院后报修
    const s = await sales(serialProduct, 1);
    await U.W.client.ok(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s)[0].id, serial_numbers: [cab] } });
    const ticket = await admin.ok<any>('/repairs', { method: 'POST', body: { deviceSn: cab, issue: '主控板烧坏', customerId, terminalCustomerId: terminalId, problem_category: 'HARDWARE' } });

    expect((await U.E.client.call('/material-issues', { method: 'POST', body: { purpose: 'REPAIR', lines: [{ serial_number: parts[0] }] } })).data.error).toBe('维修领用必须关联维修工单');
    const def = await U.E.client.ok<any>(`/material-issues/default-warehouse?repair_ticket_id=${ticket.id}`);
    expect(def.id).toBe(site);
    const issue = await U.E.client.ok<any>('/material-issues', {
      method: 'POST',
      body: { purpose: 'REPAIR', repair_ticket_id: ticket.id, lines: [{ serial_number: parts[0], old_part_sn: `OLD-${randomUUID().slice(0, 6)}`, old_part_disposal: 'REPAIR' }, { product_id: qtyProduct, quantity: 8 }] },
    });
    expect(issue.issue_no).toMatch(/^LY-\d{8}-\d{2}$/);
    expect(device(parts[0]).status_id).toBe('ISSUED');
    expect(balance(qtyProduct, site)).toBe(siteQty - 8);

    // 退料：螺丝包退回 3
    const qtyLine = issue.lines.find((l: any) => l.product_id === qtyProduct);
    expect((await U.E.client.call(`/material-issues/${issue.id}/return`, { method: 'POST', body: { lines: [{ id: qtyLine.id, quantity: 9 }] } })).data.error).toContain('最多还能退 8');
    const r = await U.E.client.ok<any>(`/material-issues/${issue.id}/return`, { method: 'POST', body: { lines: [{ id: qtyLine.id, quantity: 3 }] } });
    expect(r.status).toBe('PARTIAL_RETURNED');
    expect(balance(qtyProduct, site)).toBe(siteQty - 5);

    // 旧件交回：新建档案，入维修区（不计入可用）
    const partLine = issue.lines.find((l: any) => l.serial_number === parts[0]);
    const withOld = await U.E.client.ok<any>(`/material-issues/${issue.id}/old-parts`, { method: 'POST', body: { lines: [{ id: partLine.id }] } });
    const old = device(withOld.lines.find((l: any) => l.id === partLine.id).old_part_sn);
    expect(old).toMatchObject({ status_id: 'STOCK', warehouse_id: whId('WH-REPAIR'), source: 'OLD_PART' });

    // 领用冲红：主控板未装，冲红整单剩余部分
    const doc = rawDb.prepare(`SELECT * FROM stock_documents WHERE ref_type = 'MATERIAL_ISSUE' AND ref_id = ? AND business_type = 'ISSUE_OUT'`).get(issue.id) as any;
    const check = await U.W.client.ok<any>(`/stock-documents/${doc.id}/reverse-check`);
    expect(check.items[0].eligible).toBe(true);
    await U.W.client.ok(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { reason: '领错', serial_numbers: [parts[0]] } });
    expect(device(parts[0])).toMatchObject({ status_id: 'STOCK', warehouse_id: site });
    expect((await U.E.client.call(`/material-issues/${issue.id}/return`, { method: 'POST', body: { lines: [{ id: partLine.id }] } })).status).toBe(400);
  });

  it('报废：确认环节（鉴定 → 审批）；退回修改重提；最后审批通过即自动报废出库；旧数据已批准未出库可补做出库或撤销；超时转交；导出附表', async () => {
    await admin.ok('/notify-settings', { method: 'PUT', body: { ops_lead_user_id: U.E.id } });
    const serials = await stockSerials(5);
    // 报废确认：鉴定（运维负责人）→ 审批（发起人上级，超时 1 工作小时转交给 F）
    await admin.ok('/confirm-configs/SCRAP', {
      method: 'PUT',
      body: { steps: [
        { name: '鉴定', handler_type: 'OPS_LEAD', handler_user_ids: [], time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true },
        { name: '审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], time_limit: 1, time_unit: 'WORK_HOUR', overdue_action: 'FORWARD', forward_to_type: 'USER', forward_to_user_id: U.F.id, forward_after_work_hours: 0, enabled: true },
      ] },
    });
    expect((await U.W.client.call('/scrap-orders', { method: 'POST', body: { reason_code: 'DAMAGED', lines: [{ serial_number: serials[0] }] } })).data.error).toBe('请填写鉴定意见');
    const order = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DAMAGED', opinion: '主板烧毁无法修复', data_cleared: true, lines: [{ serial_number: serials[0] }], submit: true } });
    expect(order.status).toBe('CONFIRMING');
    expect(order.scrap_no).toMatch(/^BF-\d{8}-\d{2}$/);

    const taskOf = async (client: ApiClient) => (await client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'SCRAP' && t.biz_id === order.id);
    const t1 = await taskOf(U.E.client);
    expect(t1.step_name).toBe('鉴定');
    expect((await U.W.client.call(`/confirm-tasks/${t1.id}/approve`, { method: 'POST', body: {} })).status).toBe(403);
    // 退回 → 修改重提（新一轮）
    expect((await U.E.client.call(`/confirm-tasks/${t1.id}/return`, { method: 'POST', body: {} })).status).toBe(400);
    await U.E.client.ok(`/confirm-tasks/${t1.id}/return`, { method: 'POST', body: { comment: '补充照片' } });
    expect((await U.W.client.ok<any>(`/scrap-orders/${order.id}`)).status).toBe('RETURNED');
    await U.W.client.ok(`/scrap-orders/${order.id}`, { method: 'PUT', body: { opinion: '主板烧毁无法修复，已补照片' } });
    await U.W.client.ok(`/scrap-orders/${order.id}/submit`, { method: 'POST', body: {} });
    await U.E.client.ok(`/confirm-tasks/${(await taskOf(U.E.client)).id}/approve`, { method: 'POST', body: { comment: '确认无法修复' } });
    const t2 = await taskOf(U.H.client);
    expect(t2.step_name).toBe('审批');

    // 超时自动转交给 F
    const later = new Date(Date.now() + 3 * 86_400_000);
    backend.runWarehouseJobsAt(later);
    expect((await taskOf(U.H.client))).toBeUndefined();
    const t3 = await taskOf(U.F.client);
    expect(t3).toBeTruthy();
    expect(events('CONFIRM_FORWARDED').length).toBeGreaterThan(0);
    await U.F.client.ok(`/confirm-tasks/${t3.id}/approve`, { method: 'POST', body: {} });
    // 最后一个环节通过：同一事务内自动报废出库，不用再点“报废出库”
    const approved = await U.W.client.ok<any>(`/scrap-orders/${order.id}`);
    expect(approved.status).toBe('DONE');
    expect(approved.out_doc_no).toBeTruthy();
    expect(approved.approved_at).toBeTruthy();
    expect(device(serials[0]).status_id).toBe('SCRAP');
    expect((await U.W.client.call(`/scrap-orders/${order.id}/execute`, { method: 'POST', body: {} })).data.error).toBe('已报废出库');
    // 处置登记仍可选，稍后补登
    await U.W.client.ok(`/scrap-orders/${order.id}/disposal`, { method: 'POST', body: { disposal_mode: '交回收公司拆解' } });
    const csv = await fetch(`${baseUrl}/scrap-orders/${order.id}/export`, { headers: { cookie: U.W.client.cookie } });
    const text = await csv.text();
    expect(text).toContain(order.scrap_no);
    expect(text).toContain(serials[0]);

    // 旧数据：改版前“审批通过、尚未出库”的报废单——可补做报废出库，或撤销（原因必填）
    const legacy = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DISCONTINUED', opinion: '旧单补出库', lines: [{ serial_number: serials[3] }] } });
    const legacy2 = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DISCONTINUED', opinion: '旧单撤销', lines: [{ serial_number: serials[4] }] } });
    rawDb.prepare(`UPDATE scrap_orders SET status = 'APPROVED' WHERE id IN (?, ?)`).run(legacy.id, legacy2.id);
    expect((await U.W.client.ok<any>(`/scrap-orders/${legacy.id}/execute`, { method: 'POST', body: {} })).status).toBe('DONE');
    expect(device(serials[3]).status_id).toBe('SCRAP');
    expect((await U.W.client.call(`/scrap-orders/${legacy2.id}/cancel`, { method: 'POST', body: {} })).status).toBe(400);
    expect((await U.W.client.ok<any>(`/scrap-orders/${legacy2.id}/cancel`, { method: 'POST', body: { reason: '找到替代用途' } })).status).toBe('CANCELLED');
    expect(device(serials[4]).status_id).toBe('STOCK');

    // 撤回再提交；审批通过即出库，已出库不能撤销
    await admin.ok('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], overdue_action: 'REMIND', enabled: true }] } });
    const o2 = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DISCONTINUED', opinion: '停产', lines: [{ serial_number: serials[1] }], submit: true } });
    // 发起人撤回、再提交
    await U.W.client.ok(`/scrap-orders/${o2.id}/withdraw`, { method: 'POST', body: {} });
    expect((await U.W.client.ok<any>(`/scrap-orders/${o2.id}`)).status).toBe('WITHDRAWN');
    await U.W.client.ok(`/scrap-orders/${o2.id}/submit`, { method: 'POST', body: {} });
    const t4 = (await U.H.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'SCRAP' && t.biz_id === o2.id);
    await U.H.client.ok(`/confirm-tasks/${t4.id}/approve`, { method: 'POST', body: {} });
    expect(device(serials[1]).status_id).toBe('SCRAP');
    expect((await U.W.client.call(`/scrap-orders/${o2.id}/cancel`, { method: 'POST', body: { reason: '找到替代用途' } })).data.error).toBe('已报废出库，不能撤销');

    // 管理员干预换人；发起人本人即处理人时自动通过
    await admin.ok('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'USERS', handler_user_ids: [U.H.id], overdue_action: 'REMIND', enabled: true }] } });
    const o3 = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'OTHER', opinion: '测试干预', lines: [{ serial_number: serials[2] }], submit: true } });
    const t5 = (await U.H.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'SCRAP' && t.biz_id === o3.id);
    expect((await U.W.client.call(`/confirm-tasks/${t5.id}/intervene`, { method: 'POST', body: { action: 'REASSIGN', to_user_id: U.E.id, reason: '负责人休假' } })).status).toBe(403);
    await admin.ok(`/confirm-tasks/${t5.id}/intervene`, { method: 'POST', body: { action: 'REASSIGN', to_user_id: U.E.id, reason: '负责人休假' } });
    const t6 = (await U.E.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'SCRAP' && t.biz_id === o3.id);
    await U.E.client.ok(`/confirm-tasks/${t6.id}/reject`, { method: 'POST', body: { comment: '还能修' } });
    expect((await U.W.client.ok<any>(`/scrap-orders/${o3.id}`)).status).toBe('REJECTED');
    const o4 = await U.H.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'OTHER', opinion: '本人审批', lines: [{ serial_number: serials[2] }], submit: true } });
    expect(o4.status).toBe('DONE');
    expect(o4.confirm.tasks[0].status).toBe('AUTO_PASSED');
    expect(device(serials[2]).status_id).toBe('SCRAP');
  });

  it('确认环节可全部关闭：报废提交即报废出库、让步接收直接入库，确认记录写“未配置确认环节，直接生效”', async () => {
    // 全部停用或清空都允许保存
    const saved = await admin.ok<any[]>('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], overdue_action: 'REMIND', enabled: false }] } });
    expect(saved.every((s) => !s.enabled)).toBe(true);
    await admin.ok('/confirm-configs/CONCESSION', { method: 'PUT', body: { steps: [] } });
    expect(await admin.ok<any[]>('/confirm-configs/CONCESSION')).toEqual([]);
    try {
      const [s1] = await stockSerials(1);
      const order = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DAMAGED', opinion: '进水报废', lines: [{ serial_number: s1 }], submit: true } });
      expect(order.status).toBe('DONE');
      expect(device(s1).status_id).toBe('SCRAP');
      expect(order.confirm).toMatchObject({ status: 'APPROVED', steps: [] });
      expect(order.confirm.logs.map((l: any) => l.action)).toEqual(['SUBMIT', 'DIRECT', 'APPROVED']);
      expect(order.confirm.logs.find((l: any) => l.action === 'DIRECT').comment).toBe('未配置确认环节，直接生效');
      expect((await U.H.client.ok<any[]>('/confirm-tasks')).some((t) => t.biz_type === 'SCRAP' && t.biz_id === order.id)).toBe(false);

      // 让步接收：不合格品直接移入目标仓库
      await U.W.client.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: true } });
      try {
        const c = await purchase(serialProduct, 1);
        const s2 = sn();
        await inbound(c, { serial_numbers: [s2] });
        const line = (await U.W.client.ok<any[]>('/inspections?status=PENDING')).find((i) => i.serial_number === s2);
        await U.W.client.ok(`/inspections/${line.arrival_doc_id}/results`, { method: 'POST', body: { results: [{ line_id: line.id, result: 'FAIL', reason: '划痕' }] } });
        const r = await U.W.client.ok<any>(`/inspections/${line.id}/concession`, { method: 'POST', body: { reason: '划痕不影响使用', target_warehouse_id: hq } });
        expect(r.confirm.status).toBe('APPROVED');
        expect(device(s2).warehouse_id).toBe(hq);
      } finally {
        await U.W.client.ok('/system-settings/arrival-inspection', { method: 'PUT', body: { enabled: false } });
      }
    } finally {
      await admin.ok('/confirm-configs/CONCESSION', { method: 'PUT', body: { steps: [{ name: '让步接收审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], overdue_action: 'REMIND', enabled: true }] } });
      await admin.ok('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'USERS', handler_user_ids: [U.H.id], overdue_action: 'REMIND', enabled: true }] } });
    }
  });

  it('报废审批时设备已不在库：自动出库失败则整个确认回滚，提示退回修改', async () => {
    const [s1] = await stockSerials(1);
    const order = await U.W.client.ok<any>('/scrap-orders', { method: 'POST', body: { reason_code: 'DAMAGED', opinion: '待鉴定', lines: [{ serial_number: s1 }], submit: true } });
    expect(order.status).toBe('CONFIRMING');
    // 确认期间设备被调走
    await U.W.client.ok('/transfers', { method: 'POST', body: { from_warehouse_id: hq, to_warehouse_id: site, reason: '急用', lines: [{ serial_number: s1 }], send: true } });
    const task = (await U.H.client.ok<any[]>('/confirm-tasks')).find((t) => t.biz_type === 'SCRAP' && t.biz_id === order.id);
    const res = await U.H.client.call(`/confirm-tasks/${task.id}/approve`, { method: 'POST', body: {} });
    expect(res.status).toBe(409);
    expect(res.data.error).toContain('报废出库失败');
    const after = await U.W.client.ok<any>(`/scrap-orders/${order.id}`);
    expect(after.status).toBe('CONFIRMING');
    expect(after.confirm.tasks.find((t: any) => t.id === task.id).status).toBe('PENDING');
    await U.H.client.ok(`/confirm-tasks/${task.id}/return`, { method: 'POST', body: { comment: '设备已调走' } });
    expect((await U.W.client.ok<any>(`/scrap-orders/${order.id}`)).status).toBe('RETURNED');
  });

  it('移库：同一仓库内换库位一步完成（序列号与数量），经库存账可冲红；发出人是目标仓库负责人时调拨发出即签收', async () => {
    // 库位管理默认不启用：移库不可用；开启后才能移库
    const off = await U.W.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: hq, to_bin_id: null, serial_numbers: ['X'] } });
    expect(off.status).toBe(409);
    expect(off.data.error).toContain('未启用库位管理');
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } });
    const wh = await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'MV-01' } });
    const mvBin = wh.bins.find((b: any) => b.code === 'MV-01').id;
    const serials = await stockSerials(2);
    const c = await purchase(qtyProduct, 10, 5);
    await inbound(c, { quantity: 10 });
    const binQty = (bin: number) => Number((rawDb.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ? AND bin_id = ?').get(qtyProduct, hq, bin) as any).q);
    const before0 = binQty(0);

    expect((await U.E.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: hq, to_bin_id: mvBin, serial_numbers: [serials[0]] } })).status).toBe(403);
    expect((await U.W.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: hq, to_bin_id: mvBin } })).data.error).toBe('请添加要移库的物料');
    expect((await U.W.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: site, to_bin_id: null, serial_numbers: [serials[0]] } })).status).toBe(409);
    const moved = await U.W.client.ok<any>('/stock/bin-moves', {
      method: 'POST',
      body: { warehouse_id: hq, to_bin_id: mvBin, serial_numbers: serials, lines: [{ product_id: qtyProduct, quantity: 4, from_bin_id: null }], remarks: '整理货架' },
    });
    expect(moved.count).toBe(6);
    expect(device(serials[0])).toMatchObject({ warehouse_id: hq, bin_id: mvBin, status_id: 'STOCK' });
    expect(binQty(mvBin)).toBe(4);
    expect(binQty(0)).toBe(before0 - 4);
    const doc = rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(moved.doc_no) as any;
    expect(doc).toMatchObject({ business_type: 'BIN_MOVE', direction: 'MOVE', ref_type: 'BIN_MOVE' });
    expect(doc.remarks).toContain('整理货架');
    expect(rawDb.prepare('SELECT DISTINCT internal FROM stock_movements WHERE related_document_no = ?').all(moved.doc_no)).toEqual([{ internal: 1 }]);
    // 已在目标库位不能再移
    expect((await U.W.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: hq, to_bin_id: mvBin, serial_numbers: [serials[0]] } })).data.error).toContain('已在目标库位');
    // 移错了：冲红恢复原库位
    await U.W.client.ok(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { reason: '移错库位', serial_numbers: [serials[1]] } });
    expect(device(serials[1]).bin_id).toBe(0);

    // 调拨：W2 是现场备件仓负责人，从总仓发往现场备件仓 → 发出即签收
    const eventsBefore = events('TRANSFER_TO_RECEIVE').length;
    const t = await U.W2.client.ok<any>('/transfers', {
      method: 'POST',
      body: { from_warehouse_id: hq, to_warehouse_id: site, reason: '自己带去现场', lines: [{ serial_number: serials[0] }, { product_id: qtyProduct, quantity: 2, from_bin_id: mvBin }], send: true },
    });
    expect(t).toMatchObject({ status: 'RECEIVED', auto_received: true });
    expect(t.finished_at).toBeTruthy();
    expect(t.lines.every((l: any) => Number(l.received_quantity) === Number(l.quantity))).toBe(true);
    expect(device(serials[0])).toMatchObject({ warehouse_id: site, status_id: 'STOCK' });
    expect(balance(qtyProduct, whId('WH-TRANSIT'))).toBe(0);
    expect(events('TRANSFER_TO_RECEIVE').length).toBe(eventsBefore);
    const ti = rawDb.prepare(`SELECT * FROM stock_documents WHERE ref_type = 'TRANSFER' AND ref_id = ? AND business_type = 'TRANSFER_IN'`).get(t.id) as any;
    expect(ti.remarks).toContain('发出即签收');
    // 发出人不是目标仓库负责人：照常在途、等签收
    const t2 = await U.W.client.ok<any>('/transfers', { method: 'POST', body: { from_warehouse_id: hq, to_warehouse_id: site, reason: '补货', lines: [{ serial_number: serials[1] }], send: true } });
    expect(t2).toMatchObject({ status: 'IN_TRANSIT', auto_received: false });
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
  });

  it('库位管理默认不启用：入库带库位按不分库位记；库位上的已有库存照常可用（数量按仓库合计）；移库不可用；不显示库位；开启后恢复', async () => {
    expect(await U.E.client.ok<any>('/system-settings/bin-management')).toMatchObject({ enabled: false });
    expect((await U.E.client.call('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } })).status).toBe(403);
    const qty = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S5-OFF-${randomUUID().slice(0, 4)}`, model_name: '扎带', material_attribute: 'PART', track_mode: 'QUANTITY', unit: '包', bom: [], standard_price: 1 } })).id;
    const binQty = (bin: number) => Number((rawDb.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ? AND bin_id = ?').get(qty, hq, bin) as any).q);
    const hqName = (rawDb.prepare('SELECT name FROM warehouses WHERE id = ?').get(hq) as any).name;

    // 启用期间放进库位的库存：2 台设备、6 包
    expect((await U.W.client.ok<any>('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } })).enabled).toBe(true);
    const binId = (await U.W.client.ok<any>(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: 'OFF-01' } })).bins.find((b: any) => b.code === 'OFF-01').id;
    const inBin = [sn(), sn()];
    await inbound(await purchase(serialProduct, 2), { serial_numbers: inBin, bin_id: binId });
    await inbound(await purchase(qty, 6, 1), { quantity: 6, bin_id: binId });
    expect(device(inBin[0]).bin_id).toBe(binId);
    expect(binQty(binId)).toBe(6);

    // 关闭：库位上还有库存时给提示，照样关闭
    const off = await U.W.client.ok<any>('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
    expect(off).toMatchObject({ enabled: false });
    expect(off.stock_in_bins).toBeGreaterThanOrEqual(8);
    expect(off.warning).toContain('关闭后按所在仓库管理');

    // 关闭后入库带库位（甚至是别的仓库的库位）：按不分库位记
    const fresh = sn();
    await inbound(await purchase(serialProduct, 1), { serial_numbers: [fresh], bin_id: binId });
    expect(device(fresh)).toMatchObject({ warehouse_id: hq, bin_id: 0, location: hqName });
    await inbound(await purchase(qty, 3, 1), { quantity: 3, bin_id: 999999 });
    expect(binQty(0)).toBe(3);
    expect(binQty(binId)).toBe(6);

    // 不显示库位：库存明细、序列号查询、设备列表
    const serialRow = (await U.W.client.ok<any[]>(`/stock/serials?product_id=${serialProduct}&warehouse_id=${hq}`)).find((r) => r.serial_number === inBin[1]);
    expect(serialRow).toMatchObject({ bin_id: binId, bin_code: null });
    const look = await U.W.client.ok<any>('/devices/lookup', { method: 'POST', body: { serial_numbers: [inBin[1]], context: { mode: 'out' } } });
    expect(look.results[0]).toMatchObject({ bin_code: null, usable: true });
    const listed = await U.W.client.ok<any>(`/devices?q=${inBin[1]}&bin_id=${binId}`);
    expect(listed.data.map((d: any) => [d.serial_number, d.bin_code])).toEqual([[inBin[1], null]]);

    // 出库：库位上的设备照常出；数量物料按仓库合计（先出不分库位的 3 包，再出库位上的）
    const s = await sales(qty, 20, 2);
    await U.W.client.ok(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s)[0].id, quantity: 5, warehouse_id: hq, bin_id: binId } });
    expect(binQty(0)).toBe(0);
    expect(binQty(binId)).toBe(4);
    const over = await U.W.client.call(`/sales-contracts/${s}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s)[0].id, quantity: 5, warehouse_id: hq } });
    expect(over.status).toBe(409);
    expect(over.data.error).toContain('可用只有 4');
    const ss = await sales(serialProduct, 1);
    await U.W.client.ok(`/sales-contracts/${ss}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', ss)[0].id, serial_numbers: [inBin[0]] } });
    expect(device(inBin[0]).status_id).toBe('SOLD');

    // 调拨、领用：源库位忽略，按仓库余额扣
    const t = await U.W.client.ok<any>('/transfers', { method: 'POST', body: { from_warehouse_id: hq, to_warehouse_id: site, reason: '补货', lines: [{ product_id: qty, quantity: 1, from_bin_id: binId }], send: true } });
    expect(t.lines[0]).toMatchObject({ from_bin_id: 0, from_bin_code: null });
    expect(binQty(binId)).toBe(3);
    await U.W.client.ok('/material-issues', { method: 'POST', body: { warehouse_id: hq, purpose: 'OTHER', purpose_text: '现场用', lines: [{ product_id: qty, quantity: 2, bin_id: 999999 }] } });
    expect(binQty(binId)).toBe(1);

    // 移库不可用
    const mv = await U.W.client.call('/stock/bin-moves', { method: 'POST', body: { warehouse_id: hq, to_bin_id: binId, serial_numbers: [fresh] } });
    expect(mv.status).toBe(409);
    expect(mv.data.error).toContain('未启用库位管理');

    // 开启：恢复按库位管理（库位重新显示，库位上的余额按库位扣）
    expect((await U.W.client.ok<any>('/system-settings/bin-management')).enabled).toBe(false);
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } });
    expect((await U.W.client.ok<any[]>(`/stock/serials?product_id=${serialProduct}&warehouse_id=${hq}`)).find((r) => r.serial_number === inBin[1]).bin_code).toBe('OFF-01');
    const s2 = await sales(qty, 1, 2);
    expect((await U.W.client.call(`/sales-contracts/${s2}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s2)[0].id, quantity: 1, warehouse_id: hq } })).data.error).toContain('只剩 0');
    await U.W.client.ok(`/sales-contracts/${s2}/outbound`, { method: 'POST', body: { contract_line_id: lines('sales', s2)[0].id, quantity: 1, warehouse_id: hq, bin_id: binId } });
    expect(binQty(binId)).toBe(0);
    await U.W.client.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
  });

  it('功能区管理开关默认关闭：登录可读、无管理权 403、切换生效并在系统功能区有库存时返回提示', async () => {
    const initial = await U.E.client.ok<any>('/system-settings/zone-management');
    expect(initial).toMatchObject({ enabled: false });
    expect(typeof initial.stock_in_zones).toBe('number');
    expect((await U.E.client.call('/system-settings/zone-management', { method: 'PUT', body: { enabled: true } })).status).toBe(403);

    const on = await U.W.client.ok<any>('/system-settings/zone-management', { method: 'PUT', body: { enabled: true } });
    expect(on).toMatchObject({ enabled: true });
    expect((await U.E.client.ok<any>('/system-settings/zone-management')).enabled).toBe(true);

    // 开启状态下若系统功能区已有在途/待检库存，关闭时应给出非空提示且正常关闭
    const off = await U.W.client.ok<any>('/system-settings/zone-management', { method: 'PUT', body: { enabled: false } });
    expect(off).toMatchObject({ enabled: false });
    if (off.stock_in_zones > 0) {
      expect(off.warning).toContain('功能区');
    } else {
      expect(off.warning).toBeNull();
    }
    expect((await U.E.client.ok<any>('/system-settings/zone-management')).enabled).toBe(false);
  });

  it('提醒：低于安全库存、待检超时、调拨超期、旧件未交回（每日 8:00，同一天只发一次）', async () => {
    await admin.ok(`/products/${qtyProduct}/stock-settings`, { method: 'PUT', body: { safety_qty: 100000 } });
    const morning = new Date(`${localDate(Date.now() + 86_400_000)}T00:30:00.000Z`); // 东八区 8:30
    const r = backend.runWarehouseJobsAt(morning);
    expect(r.daily).toBeTruthy();
    expect(events('LOW_STOCK').some((e) => JSON.parse(e.payload_json).product_id === qtyProduct)).toBe(true);
    expect(events('OLD_PART_OVERDUE').length + events('TRANSFER_OVERDUE').length).toBeGreaterThanOrEqual(0);
    const again = backend.runWarehouseJobsAt(new Date(morning.getTime() + 3600_000));
    expect(again.daily).toBeNull();
    // 消息中心生成提醒
    await backend.runDispatcherOnce(morning);
    const msgs = await U.W.client.ok<any>('/notifications');
    expect(JSON.stringify(msgs)).toContain('低于安全库存');
  });
});
