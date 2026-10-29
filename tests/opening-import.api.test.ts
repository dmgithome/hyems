import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { localDate } from '../shared/domain/workCalendar';
import { normalizeDate, parseDelimited, rowsFromMatrix, importKindDef, groupContractRows, normalizeImportRow } from '../shared/domain/openingImport';
import { ApiClient } from './helpers/client';

// 期初数据导入（WP3）API 测试：模板、读取文件、各类数据的预览与导入、整批回滚、导入后与正常业务衔接
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; mobile: string; name: string; client: ApiClient }> = {};
let rootDeptId = 0;
let mobileSeq = 0;
const tag = randomUUID().slice(0, 6);

async function createUser(key: string, roles: string[], extra: Record<string, unknown> = {}) {
  const mobile = `137${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `导入${key}`, mobile, department_id: rootDeptId, roles, ...extra },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, mobile, name: `导入${key}`, client };
}

type Row = Record<string, string | number>;
const rows = (list: Row[]) => list.map((values, i) => ({ row_no: i + 2, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])) }));
const preview = (kind: string, list: Row[]) => admin.ok<any>(`/import/${kind}/preview`, { method: 'POST', body: { rows: rows(list) } });
const commit = (kind: string, list: Row[], fileName = `${kind}.xlsx`) => admin.call(`/import/${kind}/commit`, { method: 'POST', body: { rows: rows(list), file_name: fileName } });
const errorsOf = (r: any) => (r.results as any[]).map((x) => x.errors.join('；'));
const device = (sn: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
const count = (sql: string, ...params: unknown[]) => Number((rawDb.prepare(sql).get(...params) as any).n);

const P_CAB = `GZ-${tag}`;
const P_PART = `PJ-${tag}`;
const P_QTY = `HC-${tag}`;
const SUPPLIER = `供应商-${tag}`;
const CUSTOMER = `客户-${tag}`;
const HOSPITAL = `医院-${tag}`;

async function upload(kind: string, fileName: string, data: Buffer, type: string) {
  const form = new FormData();
  form.append('file', new Blob([data], { type }), fileName);
  const res = await fetch(`${baseUrl}/import/${kind}/parse`, { method: 'POST', body: form, headers: { cookie: admin.cookie } });
  return { status: res.status, data: (await res.json()) as any };
}

describe('期初数据导入（WP3）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-import-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    await createUser('O', ['CONTRACT_OWNER']);
    await createUser('E', ['ENGINEER']);
    const hq = (rawDb.prepare(`SELECT id FROM warehouses WHERE code = 'WH-001'`).get() as any).id;
    await admin.ok(`/warehouses/${hq}/bins`, { method: 'POST', body: { code: `A-${tag}` } });
    // 库位管理默认关闭；前面的在库设备、数量库存用例按库位导入，先开启（关闭时的用例在后面）
    await admin.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: true } });
  });

  afterAll(() => {
    rawDb?.close();
    backend?.stopServer();
    backend?.closeDb();
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        fs.unlinkSync(f);
      } catch {
        // 文件可能不存在
      }
    }
  });

  it('规则：日期、表头对列、粘贴文本、合同分组', () => {
    expect(normalizeDate('2024/3/5')).toBe('2024-03-05');
    expect(normalizeDate('2024年3月5日')).toBe('2024-03-05');
    expect(normalizeDate('45366')).toBe('2024-03-15');
    expect(normalizeDate('2024-02-30')).toBeNull();
    const def = importKindDef('stock_qty')!;
    // 列顺序不同、带 *、有未知列、有空行
    const parsed = rowsFromMatrix(def, parseDelimited('数量*\t无关列\t型号编码\t仓库\n5\tx\tHC-1\t主仓\n\t\t\t\n"1,200"\t\tHC-2\t主仓\n', '\t'));
    expect(parsed.header_found).toBe(true);
    expect(parsed.unknown_headers).toEqual(['无关列']);
    expect(parsed.rows.map((r) => [r.row_no, r.values.model_code, r.values.quantity])).toEqual([[2, 'HC-1', '5'], [4, 'HC-2', '1,200']]);
    // 没有表头：按模板列顺序
    const noHeader = rowsFromMatrix(def, [['HC-3', '主仓', '', '7']]);
    expect(noHeader.header_found).toBe(false);
    expect(noHeader.rows[0].values).toMatchObject({ model_code: 'HC-3', warehouse: '主仓', quantity: '7' });
    const cdef = importKindDef('contracts')!;
    const data = [
      { contract_no: 'C1', contract_type: '采购', partner: 'A', signed_date: '2024-01-01', model_code: 'X', quantity: '1', unit_price: '1' },
      { contract_no: 'C1', partner: 'B', model_code: 'Y', quantity: '1', unit_price: '1' },
    ].map((v) => normalizeImportRow(cdef, v as any).data);
    const g = groupContractRows(cdef, data);
    expect(g.groups).toHaveLength(1);
    expect(g.groups[0].header.contract_type).toBe('PURCHASE');
    expect(g.rowErrors[1][0]).toContain('签约对象');
  });

  it('权限：只有具备“期初数据导入”权限的用户可用', async () => {
    expect((await U.O.client.call('/import/kinds')).status).toBe(403);
    const kinds = await admin.ok<any[]>('/import/kinds');
    expect(kinds.map((k) => k.kind)).toEqual(['products', 'partners', 'stock_serial', 'stock_qty', 'contracts', 'installed']);
    const partners = kinds.find((k) => k.kind === 'partners');
    expect(partners.columns.find((c: any) => c.key === 'type_code').options.map((o: any) => o.label)).toContain('终端客户');
  });

  it('模板是可读的 xlsx：表头、文本格式、下拉、说明工作表', async () => {
    const res = await fetch(`${baseUrl}/import/stock_serial/template`, { headers: { cookie: admin.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as any);
    const ws = wb.getWorksheet('在库设备')!;
    expect(ws.getRow(1).getCell(1).value).toBe('SN*');
    expect(ws.getRow(1).getCell(3).value).toBe('仓库*');
    expect(ws.rowCount).toBe(1); // 不放示例行
    expect(ws.getColumn(1).numFmt).toBe('@');
    expect(wb.getWorksheet('说明')).toBeTruthy();

    const p = await fetch(`${baseUrl}/import/products/template`, { headers: { cookie: admin.cookie } });
    const pwb = new ExcelJS.Workbook();
    await pwb.xlsx.load(Buffer.from(await p.arrayBuffer()) as any);
    const dv = (pwb.getWorksheet('物料') as any).dataValidations.model;
    const list = Object.values(dv) as any[];
    expect(list.some((v) => v.type === 'list' && String(v.formulae[0]).includes('序列号'))).toBe(true);
  });

  it('读取上传的 xlsx 与 csv（按表头对列、忽略空行）', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('物料');
    ws.addRow(['型号编码*', '物料名称*', '标准单价', '备注列不存在']);
    ws.addRow([`X-${tag}`, '测试物料', 1200]);
    ws.addRow([]);
    ws.addRow([12345678901234, '长编码物料', '']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const x = await upload('products', '物料.xlsx', buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(x.status).toBe(200);
    expect(x.data.header_found).toBe(true);
    expect(x.data.rows).toHaveLength(2);
    expect(x.data.rows[0].values).toMatchObject({ model_code: `X-${tag}`, model_name: '测试物料', standard_price: '1200' });
    expect(x.data.rows[1].values.model_code).toBe('12345678901234');
    expect(x.data.rows[1].row_no).toBe(4);

    const csv = Buffer.from(`\uFEFF物料名称,型号编码,规格\n"带,逗号的名称",C-${tag},"10×20"\n`, 'utf8');
    const c = await upload('products', '物料.csv', csv, 'text/csv');
    expect(c.status).toBe(200);
    expect(c.data.rows[0].values).toMatchObject({ model_name: '带,逗号的名称', model_code: `C-${tag}`, specs: '10×20' });

    expect((await upload('products', '物料.txt', csv, 'text/plain')).status).toBe(400);
  });

  it('物料：逐行标错，有错整批不写；无误后导入，再次导入为更新或跳过', async () => {
    const bad = [
      { model_name: '智能柜', model_code: P_CAB, material_attribute: '成品', track_mode: '数量' },
      { model_name: '', model_code: P_PART },
      { model_name: '重复', model_code: P_CAB },
      { model_name: '价格错', model_code: `${P_PART}-2`, standard_price: 'abc' },
      { model_name: '好的', model_code: `${P_PART}-3` },
    ];
    const pv = await preview('products', bad);
    const e = errorsOf(pv);
    expect(e[0]).toContain('成品只能按序列号管理');
    expect(e[1]).toContain('物料名称必填');
    expect(e[2]).toContain('与第 2 行重复');
    expect(e[3]).toContain('不是数字');
    expect(e[4]).toBe('');
    expect(pv.summary).toMatchObject({ total: 5, error_rows: 4 });
    const r = await commit('products', bad);
    expect(r.status).toBe(400);
    expect(r.data.details.results).toHaveLength(5);
    expect(count('SELECT COUNT(*) AS n FROM products WHERE model_code = ?', `${P_PART}-3`)).toBe(0);

    const good = [
      { model_name: '高值智能柜', model_code: P_CAB, material_attribute: '成品', track_mode: '序列号', unit: '台', device_category: '高值智能柜', standard_price: '120,000' },
      { model_name: '主板', model_code: P_PART, material_attribute: '零部件', track_mode: '序列号' },
      { model_name: '耗材', model_code: P_QTY, material_attribute: '零部件', track_mode: '数量', unit: '盒' },
    ];
    const ok = await commit('products', good);
    expect(ok.status).toBe(200);
    expect(ok.data.summary).toMatchObject({ create: 3, update: 0 });
    const cab = rawDb.prepare('SELECT * FROM products WHERE model_code = ?').get(P_CAB) as any;
    expect(cab).toMatchObject({ track_mode: 'SERIAL', device_category: 'GZ', standard_price: 120000, unit: '台' });
    expect((rawDb.prepare('SELECT track_mode FROM products WHERE model_code = ?').get(P_QTY) as any).track_mode).toBe('QUANTITY');

    const again = await preview('products', [{ model_name: '高值智能柜', model_code: P_CAB }, { model_name: '主板 V2', model_code: P_PART, specs: 'V2' }]);
    expect(again.results.map((x: any) => x.action)).toEqual(['SKIP', 'UPDATE']);
    expect(again.results[1].info).toContain('物料名称');
    expect((await commit('products', [{ model_name: '主板 V2', model_code: P_PART, specs: 'V2' }])).status).toBe(200);
    expect(rawDb.prepare('SELECT model_name, specs FROM products WHERE model_code = ?').get(P_PART)).toMatchObject({ model_name: '主板 V2', specs: 'V2' });
  });

  it('合作伙伴与医院：同一文件先建客户再建医院，写关联与运维档案', async () => {
    const bad = await preview('partners', [
      { name: `${HOSPITAL}-X`, type_code: '终端客户' },
      { name: `${HOSPITAL}-Y`, type_code: '医院', customers: '不存在的客户' },
      { name: `${HOSPITAL}-Z`, type_code: '终端客户', customers: CUSTOMER, hospital_owner_phone: '123', engineer: '查无此人' },
    ]);
    const e = errorsOf(bad);
    expect(e[0]).toContain('新建医院须填写所属客户');
    expect(e[1]).toContain('所属客户“不存在的客户”不存在');
    expect(e[2]).toContain('责任人手机须为 11 位手机号');
    expect(e[2]).toContain('默认工程师');

    const list = [
      { name: HOSPITAL, type_code: '终端客户', customers: `${CUSTOMER}、${CUSTOMER}-2`, hospital_owner_name: '李主任', hospital_owner_phone: '13912345678', engineer: U.E.mobile },
      { name: SUPPLIER, type_code: '供应商', contact_name: '王五', contact_phone: '021-12345678' },
      { name: CUSTOMER, type_code: '客户' },
      { name: `${CUSTOMER}-2`, type_code: '客户' },
    ];
    const r = await commit('partners', list);
    expect(r.status).toBe(200);
    expect(r.data.summary.create).toBe(4);
    const h = rawDb.prepare(`SELECT * FROM companies WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER'`).get(HOSPITAL) as any;
    const links = rawDb.prepare('SELECT c.name, l.is_primary FROM terminal_customer_links l JOIN companies c ON c.id = l.customer_id WHERE l.terminal_customer_id = ? ORDER BY l.is_primary DESC').all(h.id) as any[];
    expect(links).toEqual([{ name: CUSTOMER, is_primary: 1 }, { name: `${CUSTOMER}-2`, is_primary: 0 }]);
    const profile = rawDb.prepare('SELECT * FROM site_profiles WHERE terminal_customer_id = ?').get(h.id) as any;
    expect(profile).toMatchObject({ hospital_owner_name: '李主任', hospital_owner_phone: '13912345678', engineer_id: U.E.id });

    // 再导入：已有的更新；医院追加关联
    const again = await preview('partners', [{ name: SUPPLIER, type_code: '供应商', contact_name: '赵六' }]);
    expect(again.results[0]).toMatchObject({ action: 'UPDATE' });
  });

  it('在库设备：SN 文件内重复、库内已存在、物料与仓库不对时标错；导入经库存账（期初）', async () => {
    const existing = `SN-EX-${tag}`;
    // 先导入一台，再测试“库内已存在”
    expect((await commit('stock_serial', [{ serial_number: existing, model_code: P_CAB, warehouse: '主仓' }])).status).toBe(200);
    const bad = await preview('stock_serial', [
      { serial_number: `SN-A-${tag}`, model_code: P_CAB, warehouse: '主仓' },
      { serial_number: `SN-A-${tag}`, model_code: P_CAB, warehouse: '主仓' },
      { serial_number: existing, model_code: P_CAB, warehouse: '主仓' },
      { serial_number: `SN-B-${tag}`, model_code: P_QTY, warehouse: '主仓' },
      { serial_number: `SN-C-${tag}`, model_code: P_CAB, warehouse: '不存在的仓库' },
      { serial_number: `SN-D-${tag}`, model_code: P_CAB, warehouse: 'WH-001', bin: 'NOPE' },
      { serial_number: `SN-E-${tag}`, model_code: P_CAB, warehouse: '待检区' },
    ]);
    const e = errorsOf(bad);
    expect(e[0]).toBe('');
    expect(e[1]).toContain('与第 2 行重复');
    expect(e[2]).toContain('SN 已存在');
    expect(e[3]).toContain('按数量管理');
    expect(e[4]).toContain('不存在');
    expect(e[5]).toContain('库位“NOPE”');
    expect(e[6]).toContain('不能直接放期初库存');
    expect((await commit('stock_serial', [{ serial_number: `SN-A-${tag}`, model_code: P_CAB, warehouse: '主仓' }, { serial_number: existing, model_code: P_CAB, warehouse: '主仓' }])).status).toBe(400);
    expect(device(`SN-A-${tag}`)).toBeUndefined();

    const r = await commit('stock_serial', [
      { serial_number: `SN-A-${tag}`, model_code: P_CAB, warehouse: '主仓', bin: `A-${tag}`, inbound_date: '2024/3/15', remarks: '老库存' },
      { serial_number: `SN-F-${tag}`, model_code: P_PART, warehouse: 'WH-001' },
    ]);
    expect(r.status).toBe(200);
    expect(r.data.doc_nos).toHaveLength(1);
    const d = device(`SN-A-${tag}`);
    expect(d).toMatchObject({ status_id: 'STOCK', source: 'OPENING', inbound_at: '2024-03-15' });
    expect(d.bin_id).toBeGreaterThan(0);
    const doc = rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(r.data.doc_nos[0]) as any;
    expect(doc).toMatchObject({ business_type: 'OPENING', direction: 'IN', ref_type: 'IMPORT_BATCH', ref_id: r.data.batch_id, total_quantity: 2 });
    expect(count(`SELECT COUNT(*) AS n FROM stock_movements WHERE related_document_no = ? AND movement_type_name = '期初入库'`, doc.doc_no)).toBe(2);
    expect(count(`SELECT COUNT(*) AS n FROM operation_logs WHERE entity_type = 'DEVICE' AND entity_id = ? AND description LIKE '%老库存%'`, d.id)).toBe(1);
  });

  it('数量库存：须为数量物料；导入后余额增加', async () => {
    const bad = await preview('stock_qty', [
      { model_code: P_CAB, warehouse: '主仓', quantity: '5' },
      { model_code: P_QTY, warehouse: '主仓', quantity: '0' },
      { model_code: P_QTY, warehouse: '主仓', quantity: '3' },
      { model_code: P_QTY, warehouse: '主仓', quantity: '4' },
    ]);
    const e = errorsOf(bad);
    expect(e[0]).toContain('按序列号管理');
    expect(e[1]).toContain('须大于 0');
    expect(e[3]).toContain('同一物料、同一位置');
    const r = await commit('stock_qty', [{ model_code: P_QTY, warehouse: '主仓', quantity: '200' }, { model_code: P_QTY, warehouse: '主仓', bin: `A-${tag}`, quantity: '12.5' }]);
    expect(r.status).toBe(200);
    const pid = (rawDb.prepare('SELECT id FROM products WHERE model_code = ?').get(P_QTY) as any).id;
    expect(count('SELECT COALESCE(SUM(quantity), 0) AS n FROM stock_balances WHERE product_id = ?', pid)).toBe(212.5);
    const again = await preview('stock_qty', [{ model_code: P_QTY, warehouse: '主仓', quantity: '1' }]);
    expect(again.results[0].warnings[0]).toContain('已有余额 200');
  });

  const PO = `PO-QC-${tag}`;
  const SO = `SO-QC-${tag}`;

  it('合同：表头不一致、超执行、引用不存在时标错', async () => {
    const pv = await preview('contracts', [
      { contract_no: PO, contract_type: '采购', partner: SUPPLIER, signed_date: '2024-01-10', model_code: P_CAB, quantity: '10', unit_price: '1000', executed_quantity: '11' },
      { contract_no: PO, contract_type: '采购', partner: '别的供应商', model_code: P_PART, quantity: '2', unit_price: '50' },
      { contract_no: SO, contract_type: '销售', partner: CUSTOMER, signed_date: '2024-02-01', model_code: 'NOPE', quantity: '1', unit_price: '1' },
      { contract_no: `${SO}-2`, contract_type: '销售', partner: CUSTOMER, hospital: `${HOSPITAL}-不存在`, project_name: 'P', signed_date: '2024-02-01', warranty_start_date: '2024-03-01', warranty_end_date: '2027-02-28', model_code: P_CAB, quantity: '1', unit_price: '1', owner: U.E.mobile },
    ]);
    const e = errorsOf(pv);
    expect(e[0]).toContain('已执行数量 11 超过数量 10');
    expect(e[1]).toContain('签约对象“别的供应商”与本合同其他行');
    expect(e[2]).toContain('销售合同医院必填');
    expect(e[2]).toContain('物料“NOPE”不存在');
    expect(e[3]).toContain('医院“' + `${HOSPITAL}-不存在` + '”不存在');
    expect(e[3]).toContain('合同负责人需具有合同发起人或部门负责人角色');
  });

  it('合同：执行一半的采购合同直接为已审核，带已入库、已付款、已到票；剩余可正常入库，不能超出；冲红不低于期初', async () => {
    const list = [
      { contract_no: PO, contract_type: '采购', partner: SUPPLIER, signed_date: '2024-01-10', delivery_deadline: '2024-06-30', owner: U.O.mobile, model_code: P_CAB, quantity: '10', unit_price: '1000', executed_quantity: '4', paid_amount: '5000', invoiced_amount: '4000' },
      { contract_no: PO, model_code: P_PART, quantity: '2', unit_price: '50' },
      {
        contract_no: SO, contract_type: '销售', partner: CUSTOMER, hospital: HOSPITAL, project_name: '智能柜项目', signed_date: '2024-02-01',
        warranty_start_date: '2024-03-01', warranty_end_date: '2027-02-28', model_code: P_CAB, quantity: '3', unit_price: '2000', executed_quantity: '1', paid_amount: '2000', invoiced_amount: '6000',
      },
    ];
    const pv = await preview('contracts', list);
    expect(pv.summary.error_rows).toBe(0);
    expect(pv.results[0].warnings.join('')).toContain('另行导入');
    const r = await commit('contracts', list);
    expect(r.status).toBe(200);

    const po = rawDb.prepare('SELECT * FROM purchase_contracts WHERE contract_no = ?').get(PO) as any;
    expect(po).toMatchObject({ audit_status: 'APPROVED', total_amount: 10100, paid_amount: 5000, invoiced_amount: 4000, owner_id: U.O.id });
    const poLines = rawDb.prepare('SELECT * FROM purchase_contract_lines WHERE contract_id = ? ORDER BY id').all(po.id) as any[];
    expect(poLines.map((l) => [l.quantity, l.delivered_quantity, l.opening_delivered_quantity])).toEqual([[10, 4, 4], [2, 0, 0]]);
    expect(rawDb.prepare('SELECT record_kind, amount FROM payment_records WHERE contract_id = ?').all(po.id)).toEqual([{ record_kind: 'OPENING', amount: 5000 }]);
    const flow = rawDb.prepare(`SELECT * FROM contract_flows WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(po.id) as any;
    expect(flow).toMatchObject({ status: 'RUNNING', phase: 'EXECUTION' });
    const tasks = rawDb.prepare(`SELECT step_name, step_kind, status, comment FROM contract_flow_tasks WHERE flow_id = ? ORDER BY id`).all(flow.id) as any[];
    expect(tasks.filter((t) => t.step_kind === 'APPROVE').every((t) => t.status === 'AUTO_PASSED' && t.comment === '期初导入')).toBe(true);
    expect(tasks.find((t) => t.step_name === '用印')?.status).toBe('NOT_REQUIRED');
    expect(tasks.find((t) => t.step_name === '全部入库')?.status).toBe('PENDING');
    // 未审核的通知不发给审批人：导入时没有审批待办
    expect(count(`SELECT COUNT(*) AS n FROM contract_flow_tasks WHERE flow_id = ? AND step_kind = 'APPROVE' AND status = 'PENDING'`, flow.id)).toBe(0);

    const so = rawDb.prepare('SELECT * FROM sales_contracts WHERE contract_no = ?').get(SO) as any;
    expect(so).toMatchObject({ audit_status: 'APPROVED', total_amount: 6000, received_amount: 2000, invoiced_amount: 6000, terminal_customer_name: HOSPITAL });
    expect(rawDb.prepare('SELECT record_kind, confirm_status FROM receipt_records WHERE contract_id = ?').get(so.id)).toEqual({ record_kind: 'OPENING', confirm_status: 'CONFIRMED' });
    expect((rawDb.prepare('SELECT shipped_quantity FROM sales_contract_lines WHERE contract_id = ?').get(so.id) as any).shipped_quantity).toBe(1);

    // 正常入库剩余 6 台
    const line = poLines[0];
    const sns = Array.from({ length: 6 }, (_, i) => `SN-PO-${tag}-${i}`);
    const inbound = await admin.ok<any>(`/purchase-contracts/${po.id}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse: '主仓', serial_numbers: sns } });
    expect(inbound.count).toBe(6);
    expect((rawDb.prepare('SELECT delivered_quantity FROM purchase_contract_lines WHERE id = ?').get(line.id) as any).delivered_quantity).toBe(10);
    expect((rawDb.prepare(`SELECT status FROM contract_flow_tasks WHERE flow_id = ? AND step_name = '全部入库' ORDER BY id DESC LIMIT 1`).get(flow.id) as any).status).toBe('PENDING');
    // 不能超出合同数量
    const over = await admin.call(`/purchase-contracts/${po.id}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse: '主仓', serial_numbers: [`SN-PO-${tag}-X`] } });
    expect(over.status).toBe(409);
    // 冲红本次入库：回到期初的 4，不会更低
    const doc = rawDb.prepare('SELECT id FROM stock_documents WHERE doc_no = ?').get(inbound.doc_no) as any;
    await admin.ok(`/stock-documents/${doc.id}/reverse`, { method: 'POST', body: { reason: '扫错' } });
    expect((rawDb.prepare('SELECT delivered_quantity FROM purchase_contract_lines WHERE id = ?').get(line.id) as any).delivered_quantity).toBe(4);

    // 同一合同编号不能再次导入
    const dupe = await preview('contracts', [list[0]]);
    expect(dupe.results[0].errors.join('')).toContain('已存在');
  });

  it('医院在用设备：直接在用、自动建安装位置、关联销售合同，进入巡查计划', async () => {
    const sn1 = `SN-USE-${tag}-1`;
    const sn2 = `SN-USE-${tag}-2`;
    const sn3 = `SN-USE-${tag}-3`;
    const bad = await preview('installed', [
      { serial_number: `SN-A-${tag}`, model_code: P_CAB, hospital: HOSPITAL, dept_name: '手术室', commissioned_at: '2024-05-20' },
      { serial_number: sn1, model_code: P_QTY, hospital: HOSPITAL, dept_name: '手术室', commissioned_at: '2024-05-20' },
      { serial_number: sn2, model_code: P_CAB, hospital: '不存在的医院', dept_name: '手术室', commissioned_at: '2024-05-20' },
      { serial_number: sn3, model_code: P_CAB, hospital: HOSPITAL, dept_name: '手术室', commissioned_at: '2024-05-20', sales_contract_no: 'NOPE' },
    ]);
    const e = errorsOf(bad);
    expect(e[0]).toContain('SN 已存在');
    expect(e[1]).toContain('按数量管理');
    expect(e[2]).toContain('不存在');
    expect(e[3]).toContain('销售合同“NOPE”不存在');

    const list = [
      { serial_number: sn1, model_code: P_CAB, hospital: HOSPITAL, dept_name: '手术室', dept_type: '手术室', commissioned_at: '2024-05-20', sales_contract_no: SO, remarks: '一期' },
      { serial_number: sn2, model_code: P_CAB, hospital: HOSPITAL, dept_name: '手术室', commissioned_at: '2024-06-01', warranty_end_date: '2027-05-31', operation_status: '试运行' },
      { serial_number: sn3, model_code: P_CAB, hospital: HOSPITAL, dept_name: '检验科', commissioned_at: '2024-06-01', warranty_end_date: '2027-05-31', operation_status: '停用' },
    ];
    const pv = await preview('installed', list);
    expect(pv.summary.error_rows).toBe(0);
    expect(pv.results[0].info).toContain('将新建安装位置');
    const r = await commit('installed', list);
    expect(r.status).toBe(200);
    expect(r.data.doc_nos.length).toBe(3); // 期初入库 1 张 + 按医院 / 合同出库 2 张

    const so = rawDb.prepare('SELECT * FROM sales_contracts WHERE contract_no = ?').get(SO) as any;
    const d1 = device(sn1);
    expect(d1).toMatchObject({ status_id: 'SOLD', operation_status: 'IN_USE', commissioned_at: '2024-05-20', sales_contract_id: so.id, source: 'OPENING', warranty_end_date: '2027-04-20' });
    const loc = rawDb.prepare('SELECT * FROM site_locations WHERE id = ?').get(d1.site_location_id) as any;
    expect(loc).toMatchObject({ dept_name: '手术室', dept_type: 'OR' });
    const d2 = device(sn2);
    expect(d2).toMatchObject({ operation_status: 'TRIAL', site_location_id: d1.site_location_id, sales_contract_id: null, current_company_name: CUSTOMER });
    expect(device(sn3)).toMatchObject({ operation_status: 'SUSPENDED' });
    expect(count(`SELECT COUNT(*) AS n FROM site_locations WHERE terminal_customer_id = ?`, loc.terminal_customer_id)).toBe(2);
    const outDoc = rawDb.prepare(`SELECT * FROM stock_documents WHERE business_type = 'OPENING_OUT' AND contract_id IS NULL AND ref_id = ?`).get(r.data.batch_id) as any;
    expect(outDoc).toMatchObject({ direction: 'OUT', terminal_customer_name: HOSPITAL, total_quantity: 2 });

    // 下月 3 日生成计划：在用、试运行的设备有月度巡查，停用的没有
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 3, 2));
    backend.siteServices.maintenance.generatePlans(next);
    const plans = (id: number) => rawDb.prepare(`SELECT kind FROM maintenance_plans WHERE device_id = ? AND status IN ('PENDING', 'OVERDUE')`).all(id) as any[];
    expect(plans(d1.id).map((p) => p.kind)).toContain('MONTHLY');
    expect(plans(d2.id).map((p) => p.kind)).toContain('MONTHLY');
    expect(plans(device(sn3).id)).toHaveLength(0);
    expect(plans(d1.id)[0]).toBeTruthy();
    const plan = rawDb.prepare(`SELECT * FROM maintenance_plans WHERE device_id = ? AND kind = 'MONTHLY' ORDER BY id DESC LIMIT 1`).get(d1.id) as any;
    expect(plan.engineer_id).toBe(U.E.id);

    // 数据范围：按医院授权的用户能看到没有销售合同的在用设备；其他医院的看不到
    const other = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: `其他医院-${tag}`, type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [so.customer_id] } })).id;
    await createUser('S', ['SITE_STAFF'], { data_scopes: [{ scope_type: 'TERMINAL_CUSTOMER', ref_id: loc.terminal_customer_id }] });
    await createUser('S2', ['SITE_STAFF'], { data_scopes: [{ scope_type: 'TERMINAL_CUSTOMER', ref_id: other }] });
    await createUser('C', ['SITE_STAFF'], { data_scopes: [{ scope_type: 'CUSTOMER', ref_id: so.customer_id }] });
    const seen = async (client: ApiClient) => ((await client.ok<any>(`/devices?q=SN-USE-${tag}&limit=50`)).data as any[]).map((d) => d.serial_number).sort();
    expect(await seen(U.S.client)).toEqual([sn1, sn2, sn3]);
    expect(await seen(U.C.client)).toEqual([sn1, sn2, sn3]);
    expect(await seen(U.S2.client)).toEqual([]);
    expect((await U.S.client.call(`/device-history/${encodeURIComponent(sn2)}`)).status).toBe(200);
    expect((await U.S2.client.call(`/device-history/${encodeURIComponent(sn2)}`)).status).toBe(404);
    // 序列号查询（报修、退货带出）：没有销售合同的在用设备按安装位置带出医院与主客户；范围外不带出
    const look = async (client: ApiClient) => (await client.ok<any>('/devices/lookup', { method: 'POST', body: { serial_numbers: [sn2], context: { mode: 'any' } } })).results[0];
    expect(await look(U.S.client)).toMatchObject({ terminal_customer_id: loc.terminal_customer_id, terminal_customer_name: HOSPITAL, customer_name: CUSTOMER });
    expect(await look(U.S2.client)).toMatchObject({ terminal_customer_id: null, customer_name: null });
  });

  it('导入记录', async () => {
    const all = await admin.ok<any[]>('/import/batches');
    expect(all.length).toBeGreaterThanOrEqual(8);
    const contracts = await admin.ok<any[]>('/import/batches?kind=contracts');
    expect(contracts[0]).toMatchObject({ kind: 'contracts', kind_label: '未执行完的合同', row_count: 3, created_count: 3, file_name: 'contracts.xlsx' });
    expect(today).toBe(localDate(Date.now()));
  });

  // ==========================================================
  // 截至日期、在用设备计入合同、撤销本批导入、库位管理关闭
  // ==========================================================
  const PO2 = `PO-AS-${tag}`;
  const SO2 = `SO-IN-${tag}`;
  const SO3 = `SO-TR-${tag}`;
  const SO4 = `SO-UN-${tag}`;
  const flowTask = (contractId: number, stepName: string) =>
    rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_type = 'SALES' AND contract_id = ? AND step_name = ? ORDER BY id DESC LIMIT 1`).get(contractId, stepName) as any;
  const salesContract = (no: string) => rawDb.prepare('SELECT * FROM sales_contracts WHERE contract_no = ?').get(no) as any;
  const salesRow = (no: string, qty: number) => ({
    contract_no: no, contract_type: '销售', partner: CUSTOMER, hospital: HOSPITAL, project_name: '二期', signed_date: '2024-02-01',
    warranty_start_date: '2024-03-01', warranty_end_date: '2027-02-28', model_code: P_CAB, quantity: String(qty), unit_price: '1000',
  });
  const installedRow = (sn: string, contractNo: string | null, status = '在用') => ({
    serial_number: sn, model_code: P_CAB, hospital: HOSPITAL, dept_name: '手术室', commissioned_at: '2024-05-20', operation_status: status, ...(contractNo ? { sales_contract_no: contractNo } : {}),
  });
  const undoCheck = (id: number) => admin.ok<any>(`/import/batches/${id}/undo-check`);
  const undo = (id: number, reason = '导错了') => admin.call(`/import/batches/${id}/undo`, { method: 'POST', body: { reason } });

  it('合同截至日期：作为期初收付款、发票的日期；不晚于今天、不早于签订日期', async () => {
    const base = { contract_no: PO2, contract_type: '采购', partner: SUPPLIER, signed_date: '2024-01-10', model_code: P_CAB, quantity: '5', unit_price: '100', executed_quantity: '2', paid_amount: '300', invoiced_amount: '200' };
    const bad = await preview('contracts', [{ ...base, as_of_date: '2099-01-01' }, { ...base, contract_no: `${PO2}-B`, as_of_date: '2023-12-31' }]);
    const e = errorsOf(bad);
    expect(e[0]).toContain('截至日期不能晚于今天');
    expect(e[1]).toContain('截至日期不能早于签订日期');
    const r = await commit('contracts', [{ ...base, as_of_date: '2024/12/31' }]);
    expect(r.status).toBe(200);
    const po = rawDb.prepare('SELECT * FROM purchase_contracts WHERE contract_no = ?').get(PO2) as any;
    expect(rawDb.prepare('SELECT payment_date, remarks FROM payment_records WHERE contract_id = ?').get(po.id)).toMatchObject({ payment_date: '2024-12-31' });
    expect((rawDb.prepare(`SELECT remarks FROM payment_records WHERE contract_id = ?`).get(po.id) as any).remarks).toContain('截至 2024-12-31');
    expect((rawDb.prepare(`SELECT invoice_date FROM invoice_records WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(po.id) as any).invoice_date).toBe('2024-12-31');
    // 不填时为导入当天
    const kinds = await admin.ok<any[]>('/import/kinds');
    expect(kinds.find((k) => k.kind === 'contracts').columns.map((c: any) => c.header)).toContain('截至日期');
  });

  it('在用设备关联销售合同：计入已出库，超出未出库数量预览报错；在用的记为验收通过，全部出库、安装验收完成环节完成', async () => {
    const step = (over: Record<string, unknown>) => ({ handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over });
    await admin.ok('/contract-flows/config/SALES', {
      method: 'PUT',
      body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '全部出库', kind: 'AUTO', auto_condition: 'OUTBOUND_ALL' }), step({ name: '安装验收完成', kind: 'AUTO', auto_condition: 'ACCEPTANCE_DONE' })], settings: { change_step_seqs: 'ALL' } },
    });
    expect((await commit('contracts', [salesRow(SO2, 2), salesRow(SO3, 1), salesRow(SO4, 1)])).status).toBe(200);
    const so2 = salesContract(SO2);
    expect(flowTask(so2.id, '全部出库').status).toBe('PENDING');

    const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((x) => `SN-IN-${tag}-${x}`);
    const pv = await preview('installed', [installedRow(a, SO2), installedRow(b, SO2), installedRow(c, SO2), { ...installedRow(d, SO2), model_code: P_PART }]);
    const e = errorsOf(pv);
    expect(e[0]).toBe('');
    expect(e[1]).toBe('');
    expect(e[2]).toContain(`超出销售合同“${SO2}”`);
    expect(e[2]).toContain('本文件前面的行已占 2');
    expect(e[3]).toContain('明细');
    expect(pv.results[0].info).toContain('计入合同已出库');

    const r = await commit('installed', [installedRow(a, SO2), installedRow(b, SO2)]);
    expect(r.status).toBe(200);
    expect(rawDb.prepare('SELECT shipped_quantity, opening_shipped_quantity FROM sales_contract_lines WHERE contract_id = ?').get(so2.id)).toEqual({ shipped_quantity: 2, opening_shipped_quantity: 2 });
    const out = rawDb.prepare(`SELECT l.contract_line_id FROM stock_document_lines l JOIN stock_documents s ON s.id = l.document_id WHERE s.business_type = 'OPENING_OUT' AND s.ref_id = ?`).get(r.data.batch_id) as any;
    expect(out.contract_line_id).toBeGreaterThan(0);
    const acc = rawDb.prepare('SELECT * FROM acceptances WHERE sales_contract_id = ?').get(so2.id) as any;
    expect(acc).toMatchObject({ status: 'ACCEPTED', source: 'OPENING', import_batch_id: r.data.batch_id, conclusion: 'PASS' });
    expect(acc.accepted_at.slice(0, 10)).toBe('2024-05-20');
    expect(count('SELECT COUNT(*) AS n FROM acceptance_devices WHERE acceptance_id = ?', acc.id)).toBe(2);
    expect(flowTask(so2.id, '全部出库').status).toBe('DONE');
    expect(flowTask(so2.id, '安装验收完成').status).toBe('DONE');
    expect((rawDb.prepare(`SELECT status FROM contract_flows WHERE contract_type = 'SALES' AND contract_id = ?`).get(so2.id) as any).status).toBe('COMPLETED');
    // 验收单在 S6 中可见、状态为已通过
    expect((await admin.ok<any>(`/acceptances/${acc.id}`)).status_label).toBe('已通过');
    // 试运行的设备：计入已出库，但安装验收等正常验收
    const so3 = salesContract(SO3);
    expect((await commit('installed', [installedRow(`SN-IN-${tag}-E`, SO3, '试运行')])).status).toBe(200);
    expect((rawDb.prepare('SELECT shipped_quantity FROM sales_contract_lines WHERE contract_id = ?').get(so3.id) as any).shipped_quantity).toBe(1);
    expect(flowTask(so3.id, '全部出库').status).toBe('DONE');
    expect(flowTask(so3.id, '安装验收完成').status).toBe('PENDING');
    expect(count('SELECT COUNT(*) AS n FROM acceptances WHERE sales_contract_id = ?', so3.id)).toBe(0);
    // 再导入一台到已全部出库的合同：超出
    expect(errorsOf(await preview('installed', [installedRow(`SN-IN-${tag}-F`, SO3)]))[0]).toContain('超出');
  });

  it('撤销：在库设备（设备被预留时不能撤销；撤销后冲红、可用同一 SN 重新导入）', async () => {
    const [u1, u2] = [`SN-UN-${tag}-1`, `SN-UN-${tag}-2`];
    const r = await commit('stock_serial', [{ serial_number: u1, model_code: P_CAB, warehouse: '主仓' }, { serial_number: u2, model_code: P_CAB, warehouse: '主仓' }]);
    expect(r.status).toBe(200);
    const so2 = salesContract(SO2);
    const line = rawDb.prepare('SELECT id FROM sales_contract_lines WHERE contract_id = ?').get(so2.id) as any;
    const wh = device(u1).warehouse_id;
    const resId = Number(rawDb.prepare(`INSERT INTO stock_reservations (contract_id, contract_line_id, product_id, serial_number, quantity, warehouse_id, status, created_at) VALUES (?, ?, ?, ?, 1, ?, 'ACTIVE', ?)`)
      .run(so2.id, line.id, device(u1).product_model_id, u1, wh, new Date().toISOString()).lastInsertRowid);
    const chk = await undoCheck(r.data.batch_id);
    expect(chk.can_undo).toBe(false);
    expect(chk.blockers.join('；')).toContain(`${u1}：设备已被预留`);
    const blocked = await undo(r.data.batch_id);
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toContain('不能撤销');
    expect(device(u1).status_id).toBe('STOCK');
    rawDb.prepare(`UPDATE stock_reservations SET status = 'RELEASED' WHERE id = ?`).run(resId);

    expect((await admin.call(`/import/batches/${r.data.batch_id}/undo`, { method: 'POST', body: { reason: ' ' } })).status).toBe(400);
    const ok = await undo(r.data.batch_id, '仓库填错');
    expect(ok.status).toBe(200);
    expect(ok.data.doc_nos).toHaveLength(1);
    expect(device(u1)).toMatchObject({ status_id: 'REVERSED' });
    expect(device(u2)).toMatchObject({ status_id: 'REVERSED' });
    const rev = rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(ok.data.doc_nos[0]) as any;
    const orig = rawDb.prepare('SELECT * FROM stock_documents WHERE doc_no = ?').get(r.data.doc_nos[0]) as any;
    expect(rev).toMatchObject({ business_type: 'OPENING_REVERSAL', direction: 'OUT', reversal_of_doc_id: orig.id });
    const batch = (await admin.ok<any[]>('/import/batches?kind=stock_serial')).find((x) => x.id === r.data.batch_id);
    expect(batch).toMatchObject({ undone_by: expect.any(String), undo_reason: '仓库填错', undo_doc_nos: ok.data.doc_nos });
    expect(batch.undone_at).toBeTruthy();
    expect((await undo(r.data.batch_id)).status).toBe(409);
    // 同一 SN 可重新导入（沿用已冲红的设备档案）
    const again = await preview('stock_serial', [{ serial_number: u1, model_code: P_CAB, warehouse: '主仓' }]);
    expect(again.results[0].errors).toEqual([]);
    expect(again.results[0].info).toContain('沿用');
    expect((await commit('stock_serial', [{ serial_number: u1, model_code: P_CAB, warehouse: '主仓' }])).status).toBe(200);
    expect(device(u1).status_id).toBe('STOCK');
  });

  it('撤销：数量库存（撤销后余额不够其他合同的预留时不能撤销）', async () => {
    const pid = (rawDb.prepare('SELECT id FROM products WHERE model_code = ?').get(P_QTY) as any).id;
    const total = () => count('SELECT COALESCE(SUM(quantity), 0) AS n FROM stock_balances WHERE product_id = ?', pid);
    const before = total();
    const r = await commit('stock_qty', [{ model_code: P_QTY, warehouse: '主仓', quantity: '7' }]);
    expect(r.status).toBe(200);
    expect(total()).toBe(before + 7);
    const so2 = salesContract(SO2);
    const line = rawDb.prepare('SELECT id FROM sales_contract_lines WHERE contract_id = ?').get(so2.id) as any;
    const wh = (rawDb.prepare(`SELECT id FROM warehouses WHERE code = 'WH-001'`).get() as any).id;
    const resId = Number(rawDb.prepare(`INSERT INTO stock_reservations (contract_id, contract_line_id, product_id, quantity, warehouse_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`)
      .run(so2.id, line.id, pid, before + 3, wh, new Date().toISOString()).lastInsertRowid);
    const chk = await undoCheck(r.data.batch_id);
    expect(chk.can_undo).toBe(false);
    expect(chk.blockers[0]).toContain('已预留');
    expect((await undo(r.data.batch_id)).status).toBe(409);
    rawDb.prepare(`UPDATE stock_reservations SET status = 'RELEASED' WHERE id = ?`).run(resId);
    const ok = await undo(r.data.batch_id);
    expect(ok.status).toBe(200);
    expect(total()).toBe(before);
  });

  it('撤销：医院在用设备（已有巡查记录时不能撤销；撤销后设备冲红、验收单作废、合同已出库减回、流程环节重新打开）', async () => {
    // 有巡查记录的批次不能撤销
    const so2 = salesContract(SO2);
    const batchA = Number((rawDb.prepare(`SELECT import_batch_id AS id FROM acceptances WHERE sales_contract_id = ?`).get(so2.id) as any).id);
    const devA = device(`SN-IN-${tag}-A`);
    rawDb.prepare(`INSERT INTO inspection_records (record_no, kind, device_id, engineer_id, started_at, items_snapshot_json, status) VALUES (?, 'MONTHLY', ?, ?, ?, '[]', 'SUBMITTED')`)
      .run(`XC-${tag}`, devA.id, U.E.id, new Date().toISOString());
    const chk = await undoCheck(batchA);
    expect(chk.can_undo).toBe(false);
    expect(chk.blockers).toContain(`${devA.serial_number}：已有巡查养护记录`);
    expect((await undo(batchA)).status).toBe(409);

    // 没有后续业务的批次可以撤销
    const so4 = salesContract(SO4);
    const sn = `SN-IN-${tag}-G`;
    const r = await commit('installed', [installedRow(sn, SO4)]);
    expect(r.status).toBe(200);
    expect(flowTask(so4.id, '安装验收完成').status).toBe('DONE');
    const acc = rawDb.prepare('SELECT * FROM acceptances WHERE sales_contract_id = ?').get(so4.id) as any;
    const plan = rawDb.prepare(`INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, created_at) VALUES (?, ?, ?, 'MONTHLY', '2099-01', '2099-01-03', '2099-01-20', ?, 'PENDING', ?)`)
      .run(`JH-${tag}`, device(sn).id, so4.terminal_customer_id, U.E.id, new Date().toISOString()).lastInsertRowid;
    const c2 = await undoCheck(r.data.batch_id);
    expect(c2.can_undo).toBe(true);
    expect(c2.effects.join('；')).toContain(`作废期初验收单 ${acc.acceptance_no}`);
    expect(c2.effects.join('；')).toContain(`销售合同 ${SO4} 已出库减 1`);
    const ok = await undo(r.data.batch_id, '医院填错');
    expect(ok.status).toBe(200);
    expect(ok.data.doc_nos).toHaveLength(2);
    expect(device(sn)).toMatchObject({ status_id: 'REVERSED', operation_status: null, site_location_id: null, sales_contract_id: null, commissioned_at: null });
    expect(rawDb.prepare('SELECT status, cancel_reason FROM maintenance_plans WHERE id = ?').get(plan)).toMatchObject({ status: 'CANCELLED', cancel_reason: expect.stringContaining('医院填错') });
    expect((rawDb.prepare('SELECT status FROM acceptances WHERE id = ?').get(acc.id) as any).status).toBe('VOID');
    expect(count(`SELECT COUNT(*) AS n FROM acceptance_logs WHERE acceptance_id = ? AND action = 'VOID'`, acc.id)).toBe(1);
    expect(rawDb.prepare('SELECT shipped_quantity, opening_shipped_quantity FROM sales_contract_lines WHERE contract_id = ?').get(so4.id)).toEqual({ shipped_quantity: 0, opening_shipped_quantity: 0 });
    expect(flowTask(so4.id, '全部出库').status).toBe('PENDING');
    const docs = rawDb.prepare(`SELECT business_type FROM stock_documents WHERE doc_no IN (?, ?) ORDER BY id`).all(...ok.data.doc_nos) as any[];
    expect(docs.map((x) => x.business_type)).toEqual(['OPENING_OUT_REVERSAL', 'OPENING_REVERSAL']);
    // 可以重新导入同一 SN
    expect((await preview('installed', [installedRow(sn, SO4)])).summary.error_rows).toBe(0);
  });

  it('撤销：未执行完的合同（关联设备时不能撤销；撤销后冲销期初收付款、合同作废、让出编号）', async () => {
    const bySo2 = Number((rawDb.prepare(`SELECT batch_id FROM import_batch_items WHERE entity_type = 'SALES_CONTRACT' AND item_key = ?`).get(SO2) as any).batch_id);
    const chk = await undoCheck(bySo2);
    expect(chk.can_undo).toBe(false);
    expect(chk.blockers.join('；')).toContain(`销售合同 ${SO2} 关联设备 2 台`);

    const po = rawDb.prepare('SELECT * FROM purchase_contracts WHERE contract_no = ?').get(PO2) as any;
    const batch = Number((rawDb.prepare(`SELECT batch_id FROM import_batch_items WHERE entity_type = 'PURCHASE_CONTRACT' AND entity_id = ?`).get(po.id) as any).batch_id);
    const c2 = await undoCheck(batch);
    expect(c2.can_undo).toBe(true);
    const ok = await undo(batch, '合同金额错');
    expect(ok.status).toBe(200);
    const after = rawDb.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(po.id) as any;
    expect(after).toMatchObject({ audit_status: 'VOID', contract_no: `${PO2}-撤销${batch}`, paid_amount: 0, invoiced_amount: 0 });
    expect(rawDb.prepare('SELECT record_kind, amount FROM payment_records WHERE contract_id = ? ORDER BY id').all(po.id)).toEqual([{ record_kind: 'OPENING', amount: 300 }, { record_kind: 'REVERSAL', amount: -300 }]);
    expect((rawDb.prepare(`SELECT reversed_by_id FROM payment_records WHERE contract_id = ? AND record_kind = 'OPENING'`).get(po.id) as any).reversed_by_id).toBeGreaterThan(0);
    expect(rawDb.prepare(`SELECT record_kind, amount FROM invoice_records WHERE contract_type = 'PURCHASE' AND contract_id = ? ORDER BY id`).all(po.id)).toEqual([{ record_kind: 'OPENING', amount: 200 }, { record_kind: 'REVERSAL', amount: -200 }]);
    expect(rawDb.prepare('SELECT delivered_quantity, opening_delivered_quantity FROM purchase_contract_lines WHERE contract_id = ?').get(po.id)).toEqual({ delivered_quantity: 0, opening_delivered_quantity: 0 });
    expect((rawDb.prepare(`SELECT status FROM contract_flows WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(po.id) as any).status).toBe('CANCELLED');
    // 原编号可以重新导入
    const again = await preview('contracts', [{ contract_no: PO2, contract_type: '采购', partner: SUPPLIER, signed_date: '2024-01-10', model_code: P_CAB, quantity: '5', unit_price: '100', invoiced_amount: '200' }]);
    expect(again.results[0].errors).toEqual([]);
  });

  it('撤销：物料、合作伙伴（只删本批新建且未被引用的；被引用时不能撤销；更新不还原）', async () => {
    const productBatches = (rawDb.prepare(`SELECT id FROM import_batches WHERE kind = 'products' ORDER BY id`).all() as any[]).map((x) => x.id);
    const blocked = await undoCheck(productBatches[0]);
    expect(blocked.can_undo).toBe(false);
    expect(blocked.blockers.join('；')).toContain(`物料 ${P_CAB} 已被引用`);
    const updateOnly = await undoCheck(productBatches[1]);
    expect(updateOnly.can_undo).toBe(true);
    expect(updateOnly.notes[0]).toContain('不还原');
    const code = `NEW-${tag}`;
    const r = await commit('products', [{ model_name: '新物料', model_code: code }, { model_name: '主板 V3', model_code: P_PART }]);
    expect(r.status).toBe(200);
    expect((await undo(r.data.batch_id)).status).toBe(200);
    expect(count('SELECT COUNT(*) AS n FROM products WHERE model_code = ?', code)).toBe(0);
    expect((rawDb.prepare('SELECT model_name FROM products WHERE model_code = ?').get(P_PART) as any).model_name).toBe('主板 V3');

    const partnerBatches = (rawDb.prepare(`SELECT id FROM import_batches WHERE kind = 'partners' ORDER BY id`).all() as any[]).map((x) => x.id);
    const pb = await undoCheck(partnerBatches[0]);
    expect(pb.can_undo).toBe(false);
    expect(pb.blockers.join('；')).toContain(`${HOSPITAL} 已被引用`);
    const names = [`供应商-U-${tag}`, `客户-U-${tag}`, `医院-U-${tag}`];
    const p = await commit('partners', [
      { name: names[0], type_code: '供应商' },
      { name: names[1], type_code: '客户' },
      { name: names[2], type_code: '终端客户', customers: names[1], engineer: U.E.mobile, hospital_owner_name: '王主任', hospital_owner_phone: '13911112222' },
    ]);
    expect(p.status).toBe(200);
    const hid = (rawDb.prepare(`SELECT id FROM companies WHERE name = ?`).get(names[2]) as any).id;
    expect(count('SELECT COUNT(*) AS n FROM site_profiles WHERE terminal_customer_id = ?', hid)).toBe(1);
    expect((await undo(p.data.batch_id)).status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM companies WHERE name IN (?, ?, ?)`, ...names)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM terminal_customer_links WHERE terminal_customer_id = ?', hid)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM site_profiles WHERE terminal_customer_id = ?', hid)).toBe(0);
  });

  it('库位管理关闭：模板、预览不出现库位列，填写的库位忽略', async () => {
    await admin.ok('/system-settings/bin-management', { method: 'PUT', body: { enabled: false } });
    const kinds = await admin.ok<any[]>('/import/kinds');
    expect(kinds.find((k) => k.kind === 'stock_serial').columns.map((c: any) => c.key)).not.toContain('bin');
    expect(kinds.find((k) => k.kind === 'stock_qty').columns.map((c: any) => c.key)).not.toContain('bin');
    expect(kinds.find((k) => k.kind === 'stock_qty').depends).not.toContain('库位');
    const res = await fetch(`${baseUrl}/import/stock_serial/template`, { headers: { cookie: admin.cookie } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as any);
    expect((wb.getWorksheet('在库设备')!.getRow(1).values as unknown[]).filter(Boolean)).not.toContain('库位');
    // 文件里的库位列按不认识的列忽略
    const csv = Buffer.from(`SN,型号编码,仓库,库位\nSN-NB-${tag},${P_CAB},主仓,NOPE\n`, 'utf8');
    const parsed = await upload('stock_serial', '在库.csv', csv, 'text/csv');
    expect(parsed.data.unknown_headers).toEqual(['库位']);
    // 预览、导入：库位不校验、不使用
    const sn = `SN-NB-${tag}`;
    const pv = await preview('stock_serial', [{ serial_number: sn, model_code: P_CAB, warehouse: '主仓', bin: 'NOPE' }]);
    expect(pv.results[0].errors).toEqual([]);
    expect((await commit('stock_serial', [{ serial_number: sn, model_code: P_CAB, warehouse: '主仓', bin: `A-${tag}` }])).status).toBe(200);
    expect(device(sn).bin_id).toBe(0);
  });
});
