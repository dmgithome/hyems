import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { approveContractViaFlow } from './helpers/flow';

// 退货（RMA）经库存账：建单只登记 → 收货（退货入库进待检区）→ 按检验结果处理（合格入库 / 损坏走报废确认）→ 换货出库；
// 收错可冲红收货单；旧逻辑建的退货单（设备已是“退货待检”）照常收货处理；退款抵扣照旧
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const today = localDate(Date.now());
const nextYear = localDate(Date.now() + 365 * 86_400_000);
let customerId = 0;
let terminalId = 0;
let productId = 0;
let salesId = 0;
let salesLineId = 0;
let hq = 0;
let spare = 0;
const shipped: string[] = [];
const inStock: string[] = [];

async function call(apiPath: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method: init.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    // 非 JSON
  }
  return { status: res.status, data };
}

async function ok<T = any>(apiPath: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { status, data } = await call(apiPath, init);
  if (status >= 400) throw new Error(`${init.method || 'GET'} ${apiPath} → ${status}: ${data?.error ?? data}`);
  return data as T;
}

const apiFetch = async <T = any>(p: string, init?: RequestInit): Promise<T> =>
  ok<T>(p, { method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

const device = (sn: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
const order = (id: number) => rawDb.prepare('SELECT * FROM return_orders WHERE id = ?').get(id) as any;
const whId = (code: string) => (rawDb.prepare('SELECT id FROM warehouses WHERE code = ?').get(code) as any).id as number;
const docsOf = (rmaId: number) => rawDb.prepare(`SELECT * FROM stock_documents WHERE ref_type = 'RETURN' AND ref_id = ? ORDER BY id`).all(rmaId) as any[];
const docBySn = (sn: string, businessType: string) => rawDb.prepare(`
  SELECT s.* FROM stock_documents s JOIN stock_document_lines l ON l.document_id = s.id JOIN stock_document_line_items i ON i.document_line_id = l.id
  WHERE i.serial_number = ? AND s.business_type = ? ORDER BY s.id DESC LIMIT 1
`).get(sn, businessType) as any;
const serialMoves = (sn: string) => rawDb.prepare('SELECT * FROM stock_serial_moves WHERE serial_number = ? ORDER BY id').all(sn) as any[];
const salesLine = () => rawDb.prepare('SELECT * FROM sales_contract_lines WHERE id = ?').get(salesLineId) as any;

const createReturn = (sn: string, over: Record<string, unknown> = {}) =>
  ok<{ id: number; suggested_deduction: number | null }>('/returns', {
    method: 'POST',
    body: {
      rma_no: `TH-${randomUUID().slice(0, 8)}`, customerId, terminalCustomerId: terminalId, deviceSn: sn, type: 'REFUND', reason: '客户退货',
      sales_contract_id: salesId, contract_line_id: salesLineId, return_quantity: 1, ...over,
    },
  });

describe('退货经库存账', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-returns-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    const supplierId = (await ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-退货', type_code: 'SUPPLIER' } })).id;
    customerId = (await ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-退货', type_code: 'CUSTOMER' } })).id;
    terminalId = (await ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '医院-退货' } })).id;
    productId = (await ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `RMA-${randomUUID().slice(0, 6)}`, model_name: '退货测试柜', bom: [], standard_price: 1000 } })).id;
    hq = whId('WH-001');
    spare = (await ok<any>('/warehouses', { method: 'POST', body: { code: 'WH-RMA-SITE', name: '医院-退货 备件仓', type: 'SITE_SPARE', terminal_customer_id: terminalId } })).id;

    // 采购 14 台入主仓；销售合同 8 台，出库 8 台（有医院 → 待安装）
    const purchase = await ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-RMA-${randomUUID().slice(0, 6)}`, supplier_id: supplierId, total_amount: 14 * 500, created_at: today, lines: [{ product_model_id: productId, quantity: 14, unit_price: 500 }] },
    });
    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);
    const pLine = rawDb.prepare('SELECT id FROM purchase_contract_lines WHERE contract_id = ?').get(purchase.id) as any;
    const all = Array.from({ length: 14 }, (_, i) => `SN-RMA-${i}-${randomUUID().slice(0, 6)}`);
    await ok(`/purchase-contracts/${purchase.id}/inbound`, { method: 'POST', body: { contract_line_id: pLine.id, warehouse_id: hq, serial_numbers: all } });

    salesId = (await ok<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: {
        contract_no: `SO-RMA-${randomUUID().slice(0, 6)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: '退货项目',
        total_amount: 8 * 1000, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear, lines: [{ product_model_id: productId, quantity: 8, unit_price: 1000 }],
      },
    })).id;
    await approveContractViaFlow(apiFetch, 'sales', salesId);
    salesLineId = (rawDb.prepare('SELECT id FROM sales_contract_lines WHERE contract_id = ?').get(salesId) as any).id;
    shipped.push(...all.slice(0, 8));
    inStock.push(...all.slice(8));
    await ok(`/sales-contracts/${salesId}/outbound`, { method: 'POST', body: { contract_line_id: salesLineId, serial_numbers: shipped } });
    // 收款 5000，供退款抵扣
    await ok(`/sales-contracts/${salesId}/receipts`, { method: 'POST', body: { amount: 5000, receipt_date: today, receipt_method: '银行转账' } });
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

  it('建单只登记：设备仍是已售出、不写库存；同一设备不能重复建单；在库设备不能退货', async () => {
    const sn = shipped[0];
    expect(device(sn)).toMatchObject({ status_id: 'SOLD', sales_contract_id: salesId, operation_status: 'PENDING_INSTALL' });
    const movesBefore = serialMoves(sn).length;
    const legacyMovements = (rawDb.prepare(`SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type_id = 'RETURN_IN'`).get() as any).c;

    const created = await createReturn(sn);
    expect(created.suggested_deduction).toBe(1000);
    expect(order(created.id)).toMatchObject({ status: 'PENDING', receive_doc_id: null });
    expect(device(sn)).toMatchObject({ status_id: 'SOLD', sales_contract_id: salesId, operation_status: 'PENDING_INSTALL' });
    expect(serialMoves(sn).length).toBe(movesBefore);
    expect(docsOf(created.id)).toEqual([]);
    expect((rawDb.prepare(`SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type_id = 'RETURN_IN'`).get() as any).c).toBe(legacyMovements);

    const dup = await call('/returns', { method: 'POST', body: { rma_no: `TH-${randomUUID().slice(0, 8)}`, customerId, terminalCustomerId: terminalId, deviceSn: sn, type: 'REFUND', reason: '重复' } });
    expect(dup.status).toBe(409);
    expect(dup.data.error).toContain(order(created.id).rma_no);
    const stock = await call('/returns', { method: 'POST', body: { rma_no: `TH-${randomUUID().slice(0, 8)}`, customerId, terminalCustomerId: terminalId, deviceSn: inStock[0], type: 'REFUND', reason: '在库' } });
    expect(stock.status).toBe(409);
    expect(stock.data.error).toContain('只有已售出的设备可以退货');

    // 列表与手机设备卡：待收货
    const list = await ok<any[]>(`/returns?sales_contract_id=${salesId}`);
    expect(list.find((r) => r.id === created.id)).toMatchObject({ status: 'PENDING', device_status_id: 'SOLD', device_warehouse_name: null });
    const card = await ok<any>(`/devices/by-sn/${encodeURIComponent(sn)}/card`);
    expect(card.pending_return).toMatchObject({ id: created.id, status: 'PENDING' });
    expect(card.actions).toContain('RETURN_RECEIVE');
  });

  it('收货：退货入库单进待检区（不可用），解除销售合同，现场运维撤出；不能重复收货；目标仓库须计入可用', async () => {
    const sn = shipped[1];
    const { id } = await createReturn(sn);
    const bad = await call(`/returns/${id}/receive`, { method: 'POST', body: { warehouse_id: whId('WH-NG') } });
    expect(bad.status).toBe(400);
    expect(order(id).status).toBe('PENDING');

    const view = await ok<any>(`/returns/${id}/receive`, { method: 'POST', body: { warehouse_id: spare } });
    expect(view).toMatchObject({ status: 'RECEIVED', target_warehouse_id: spare, target_warehouse_name: '医院-退货 备件仓', device_status_id: 'STOCK', device_warehouse_name: '待检区' });
    expect(view.receive_doc_no).toMatch(/^RI-/);
    const doc = docBySn(sn, 'RETURN_IN');
    expect(doc).toMatchObject({ doc_no: view.receive_doc_no, direction: 'IN', ref_type: 'RETURN', ref_id: id, contract_id: salesId, company_id: customerId, terminal_customer_id: terminalId });
    expect(device(sn)).toMatchObject({ status_id: 'STOCK', warehouse_id: whId('WH-INSPECT'), sales_contract_id: null, current_company_name: null, operation_status: 'WITHDRAWN', last_doc_no: doc.doc_no });
    expect(serialMoves(sn).at(-1)).toMatchObject({ doc_no: doc.doc_no, from_status: 'SOLD', to_status: 'STOCK', to_warehouse_id: whId('WH-INSPECT') });
    expect(order(id)).toMatchObject({ inbound_date: today, received_prev_sales_contract_id: salesId });
    // 待检区不计入可用：不能用作换货、借出、出库
    const usable = await ok<any>('/devices/lookup', { method: 'POST', body: { serial_numbers: [sn], context: { mode: 'out' } } });
    expect(usable.results[0].usable).toBe(false);

    expect((await call(`/returns/${id}/receive`, { method: 'POST', body: {} })).status).toBe(409);
    expect((await call(`/returns/${id}/cancel`, { method: 'POST', body: { reason: '不退了' } })).status).toBe(409);
    // 退货不改合同明细已出库数量
    expect(salesLine().shipped_quantity).toBe(8);
  });

  it('检验合格：从待检区移入收货时选的仓库；退款抵扣照旧（负数收款、已收减少）', async () => {
    const sn = shipped[1];
    const id = (rawDb.prepare(`SELECT id FROM return_orders WHERE device_sn = ? AND status = 'RECEIVED'`).get(sn) as any).id;
    const receivedBefore = Number((rawDb.prepare('SELECT received_amount FROM sales_contracts WHERE id = ?').get(salesId) as any).received_amount);

    const r = await ok<any>(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK', actual_deduction: 800, deduction_reason: '折旧' } });
    expect(r).toMatchObject({ success: true, actual_deduction: 800, receive_doc_no: order(id).receive_doc_no, scrap: null, replacement_doc_no: null });
    expect(r.process_doc_no).toMatch(/^RK-/);
    expect(docBySn(sn, 'RETURN_PASS')).toMatchObject({ doc_no: r.process_doc_no, direction: 'MOVE', ref_type: 'RETURN', ref_id: id });
    expect(device(sn)).toMatchObject({ status_id: 'STOCK', warehouse_id: spare, last_doc_no: r.process_doc_no });
    expect(order(id)).toMatchObject({ status: 'COMPLETED', inspection_result: 'OK', actual_deduction: 800, deduction_reason: '折旧', process_doc_no: r.process_doc_no });
    expect(r.return_order).toMatchObject({ status: 'COMPLETED', device_warehouse_name: '医院-退货 备件仓' });

    const deduction = rawDb.prepare(`SELECT * FROM receipt_records WHERE contract_id = ? AND record_kind = 'RETURN_DEDUCTION'`).all(salesId) as any[];
    expect(deduction).toHaveLength(1);
    expect(deduction[0]).toMatchObject({ amount: -800, receipt_method: '退货抵扣', receipt_date: today });
    expect(Number((rawDb.prepare('SELECT received_amount FROM sales_contracts WHERE id = ?').get(salesId) as any).received_amount)).toBe(receivedBefore - 800);
    // 已收款由收款记录累加（不是直接扣减），与记录合计一致
    const sum = Number((rawDb.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM receipt_records WHERE contract_id = ? AND COALESCE(confirm_status, 'CONFIRMED') = 'CONFIRMED'`).get(salesId) as any).s);
    expect(Number((rawDb.prepare('SELECT received_amount FROM sales_contracts WHERE id = ?').get(salesId) as any).received_amount)).toBe(sum);
    expect((await call(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK' } })).status).toBe(409);
    // 已处理的收货单不能冲红（设备之后已有检验单）
    const check = await ok<any>(`/stock-documents/${order(id).receive_doc_id}/reverse-check`);
    expect(check.can_reverse).toBe(false);
  });

  it('检验损坏：移入不合格区并提交报废单，按报废确认环节；未配置环节时直接报废出库', async () => {
    const root = (await ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    const handler = (await ok<{ user: any }>('/users', { method: 'POST', body: { display_name: '报废审批人', mobile: '13700000901', department_id: root, roles: ['WAREHOUSE'] } })).user.id;
    await ok('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'USERS', handler_user_ids: [handler], overdue_action: 'REMIND', enabled: true }] } });

    // 已收货的：损坏 → 不合格区 + 报废单确认中
    const sn = shipped[2];
    const { id } = await createReturn(sn);
    await ok(`/returns/${id}/receive`, { method: 'POST', body: {} });
    const r = await ok<any>(`/returns/${id}/process`, { method: 'PUT', body: { result: 'DAMAGED', actual_deduction: 0, inspection_note: '外壳碎裂、主板进水' } });
    expect(r.scrap).toMatchObject({ status: 'CONFIRMING' });
    expect(r.scrap.scrap_no).toMatch(/^BF-/);
    expect(docBySn(sn, 'RETURN_FAIL')).toMatchObject({ doc_no: r.process_doc_no, direction: 'MOVE' });
    expect(device(sn)).toMatchObject({ status_id: 'STOCK', warehouse_id: whId('WH-NG') });
    const scrap = rawDb.prepare('SELECT * FROM scrap_orders WHERE id = ?').get(r.scrap.id) as any;
    expect(scrap).toMatchObject({ status: 'CONFIRMING', source: 'RMA', source_ref: order(id).rma_no, reason_code: 'DAMAGED' });
    expect(scrap.opinion).toContain('外壳碎裂');
    expect(rawDb.prepare(`SELECT * FROM confirm_tasks WHERE biz_type = 'SCRAP' AND biz_id = ? AND status = 'PENDING'`).get(r.scrap.id)).toMatchObject({ handler_id: handler });
    expect(order(id)).toMatchObject({ status: 'COMPLETED', inspection_result: 'DAMAGED', scrap_order_id: r.scrap.id });
    expect((await ok<any[]>('/returns')).find((x) => x.id === id)).toMatchObject({ scrap_no: r.scrap.scrap_no, scrap_status: 'CONFIRMING', device_warehouse_name: '不合格区' });

    // 关闭确认环节：未收货的直接处理（同一事务内收货）→ 报废出库
    await ok('/confirm-configs/SCRAP', { method: 'PUT', body: { steps: [{ name: '审批', handler_type: 'USERS', handler_user_ids: [handler], overdue_action: 'REMIND', enabled: false }] } });
    const sn2 = shipped[3];
    const second = await createReturn(sn2, { contract_line_id: undefined, return_quantity: undefined });
    const r2 = await ok<any>(`/returns/${second.id}/process`, { method: 'PUT', body: { result: 'DAMAGED' } });
    expect(r2.receive_doc_no).toMatch(/^RI-/);
    expect(r2.scrap).toMatchObject({ status: 'DONE' });
    expect(device(sn2)).toMatchObject({ status_id: 'SCRAP', operation_status: 'WITHDRAWN' });
    expect(docsOf(second.id).map((d) => d.business_type)).toEqual(['RETURN_IN', 'RETURN_FAIL']);
    expect(docBySn(sn2, 'SCRAP_OUT')).toMatchObject({ ref_type: 'SCRAP', ref_id: r2.scrap.id });
  });

  it('换货：原设备收货检验，换货设备经换货出库为已售出、关联原合同与医院（待安装）；不计入合同已出库、无财务记录', async () => {
    const sn = shipped[4];
    const replacement = inStock[0];
    const { id } = await createReturn(sn, { type: 'REPLACEMENT' });
    const receipts = (rawDb.prepare('SELECT COUNT(*) AS c FROM receipt_records WHERE contract_id = ?').get(salesId) as any).c;

    const wrong = await call(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK', replacementDeviceSn: shipped[5] } });
    expect(wrong.status).toBe(409);
    expect(order(id).status).toBe('PENDING');

    const r = await ok<any>(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK', replacementDeviceSn: replacement, target_warehouse_id: hq } });
    expect(r.replacement_doc_no).toMatch(/^HH-/);
    expect(docsOf(id).map((d) => d.business_type)).toEqual(['RETURN_IN', 'RETURN_PASS', 'REPLACE_OUT']);
    expect(docBySn(replacement, 'REPLACE_OUT')).toMatchObject({ direction: 'OUT', contract_id: salesId, company_id: customerId, terminal_customer_id: terminalId });
    expect(device(replacement)).toMatchObject({ status_id: 'SOLD', sales_contract_id: salesId, current_company_name: '客户-退货', operation_status: 'PENDING_INSTALL', warranty_end_date: nextYear });
    expect(device(sn)).toMatchObject({ status_id: 'STOCK', warehouse_id: hq, sales_contract_id: null });
    expect(order(id)).toMatchObject({ status: 'COMPLETED', replacement_sn: replacement, replacement_doc_no: r.replacement_doc_no, actual_deduction: null });
    expect(salesLine().shipped_quantity).toBe(8);
    expect((rawDb.prepare('SELECT COUNT(*) AS c FROM receipt_records WHERE contract_id = ?').get(salesId) as any).c).toBe(receipts);
  });

  it('收错可冲红收货单：设备回到已售出并恢复销售合同，退货单回到待收货，可取消', async () => {
    const sn = shipped[5];
    const { id } = await createReturn(sn);
    await ok(`/returns/${id}/receive`, { method: 'POST', body: {} });
    const docId = order(id).receive_doc_id;
    const check = await ok<any>(`/stock-documents/${docId}/reverse-check`);
    expect(check).toMatchObject({ generic: true, can_reverse: true });
    const rev = await ok<any>(`/stock-documents/${docId}/reverse`, { method: 'POST', body: { reason: '扫错设备' } });
    expect(rev.reversal_doc_no).toMatch(/^RV-/);
    expect(device(sn)).toMatchObject({ status_id: 'SOLD', sales_contract_id: salesId, current_company_name: '客户-退货' });
    expect(order(id)).toMatchObject({ status: 'PENDING', receive_doc_id: null, target_warehouse_id: null });

    expect((await call(`/returns/${id}/cancel`, { method: 'POST', body: {} })).status).toBe(400);
    const cancelled = await ok<any>(`/returns/${id}/cancel`, { method: 'POST', body: { reason: '客户不退了' } });
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancel_reason: '客户不退了' });
    expect((await call(`/returns/${id}/receive`, { method: 'POST', body: {} })).status).toBe(409);
    expect((await call(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK' } })).status).toBe(409);
    // 取消后可以重新建单
    const again = await createReturn(sn);
    expect(order(again.id).status).toBe('PENDING');
  });

  it('旧数据：旧逻辑建的待处理退货单（设备已是退货待检、已记退货入库流水）照常收货处理，补登单据不带客户 / 医院；不能取消', async () => {
    const sn = shipped[6];
    const rmaNo = `TH-OLD-${randomUUID().slice(0, 6)}`;
    // 模拟旧逻辑：建单即把设备改为 RMA 并写一条退货入库流水
    const id = Number(rawDb.prepare(`
      INSERT INTO return_orders (rma_no, customer_id, customer_name, terminal_customer_id, terminal_customer_name, device_sn, product_model_name, reason, type, status, created_at, custom_fields, sales_contract_id)
      VALUES (?, ?, '客户-退货', ?, '医院-退货', ?, '退货测试柜', '旧单', 'REFUND', 'PENDING', ?, '{}', ?)
    `).run(rmaNo, customerId, terminalId, sn, today, salesId).lastInsertRowid);
    rawDb.prepare(`UPDATE devices SET status_id = 'RMA', status_name = '退货待检' WHERE serial_number = ?`).run(sn);
    rawDb.prepare(`INSERT INTO stock_movements (product_model_id, model_name, warehouse, movement_date, movement_type_id, movement_type_name, quantity, company_id, company_name, terminal_customer_id, terminal_customer_name, related_document_no)
      VALUES (?, '退货测试柜', '', ?, 'RETURN_IN', '退货入库', 1, ?, '客户-退货', ?, '医院-退货', ?)`).run(productId, today, customerId, terminalId, rmaNo);

    expect((await call(`/returns/${id}/cancel`, { method: 'POST', body: { reason: '旧单' } })).status).toBe(409);
    const dup = await call('/returns', { method: 'POST', body: { rma_no: `TH-${randomUUID().slice(0, 8)}`, customerId, terminalCustomerId: terminalId, deviceSn: sn, type: 'REFUND', reason: '重复' } });
    expect(dup.status).toBe(409);

    const r = await ok<any>(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK' } });
    const receive = docBySn(sn, 'RETURN_IN');
    expect(receive).toMatchObject({ doc_no: r.receive_doc_no, company_id: null, terminal_customer_id: null, contract_id: salesId });
    expect(receive.remarks).toContain('旧退货单补登入账');
    expect(serialMoves(sn).find((m) => m.doc_no === receive.doc_no)).toMatchObject({ from_status: 'RMA', to_status: 'STOCK' });
    // 合格放回原出库仓库（主仓）
    expect(device(sn)).toMatchObject({ status_id: 'STOCK', warehouse_id: hq, sales_contract_id: null });
    expect(order(id)).toMatchObject({ status: 'COMPLETED', inspection_result: 'OK' });
    // 医院持有量：销售出库 −1、旧退货入库 +1，补登单据不再计入
    const held = (rawDb.prepare(`SELECT COALESCE(SUM(-quantity), 0) AS q FROM stock_movements WHERE terminal_customer_id = ? AND related_document_no IN (?, ?)`).get(terminalId, rmaNo, receive.doc_no) as any).q;
    expect(held).toBe(-1);
  });

  it('已收货的设备被移出库存后不能再按检验结果处理', async () => {
    const sn = shipped[7];
    const { id } = await createReturn(sn);
    await ok(`/returns/${id}/receive`, { method: 'POST', body: {} });
    rawDb.prepare(`UPDATE devices SET status_id = 'LOST', status_name = '盘亏' WHERE serial_number = ?`).run(sn);
    const r = await call(`/returns/${id}/process`, { method: 'PUT', body: { result: 'OK' } });
    expect(r.status).toBe(409);
    expect(r.data.error).toContain('不在库');
    expect(order(id).status).toBe('RECEIVED');
  });
});
