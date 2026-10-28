import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { approveContractViaFlow } from './helpers/flow';

// WP1：医院（终端客户）只在 companies（type_code='TERMINAL_CUSTOMER'）+ terminal_customer_links，
// 现场运维、出借合同、客户详情页的终端客户维护都用同一套 id；旧表 terminal_customers 不再被读写
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

async function call<T = any>(apiPath: string, init?: { method?: string; body?: unknown }): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method: init?.method ?? 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function ok<T = any>(apiPath: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await call<T>(apiPath, init);
  if (r.status >= 400) throw new Error(`${init?.method ?? 'GET'} ${apiPath} failed: ${(r.data as any)?.error ?? r.status}`);
  return r.data;
}

const apiFetch = async <T = any>(p: string, init?: RequestInit): Promise<T> =>
  ok<T>(p, { method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

const legacyCount = () => Number((rawDb.prepare('SELECT COUNT(*) AS n FROM terminal_customers').get() as any).n);
const today = new Date().toISOString().split('T')[0];
const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString().split('T')[0];

describe('医院统一为 companies（WP1）', () => {
  let customerA = 0;
  let customerB = 0;
  let supplierId = 0;

  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp1-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    supplierId = (await ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-WP1', type_code: 'SUPPLIER' } })).id;
    customerA = (await ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户甲-WP1', type_code: 'CUSTOMER' } })).id;
    customerB = (await ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户乙-WP1', type_code: 'CUSTOMER' } })).id;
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

  it('终端客户页建的医院（关联两个客户）进入运维档案，销售合同上的医院在现场运维里名称正确', async () => {
    // 终端客户页：建医院并关联客户甲，再从客户乙关联
    const hospital = (await ok<{ id: number }>('/companies', {
      method: 'POST',
      body: { name: '人民医院-WP1', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customerA], primary_customer_id: customerA },
    })).id;
    await ok(`/customers/${customerB}/link-terminal-customer`, { method: 'POST', body: { terminal_customer_id: hospital } });
    expect((await ok<any[]>(`/companies/${customerB}/terminal-customers`)).map((t) => t.id)).toContain(hospital);

    // 旧表里放一条同号不同名的记录（已迁移标记）：现场运维不能再读到它
    rawDb.prepare(`INSERT INTO terminal_customers (id, company_id, name, created_at) VALUES (?, ?, '旧表同号医院', ?)`).run(hospital, customerA, today);
    try { rawDb.prepare('ALTER TABLE terminal_customers ADD COLUMN migrated_company_id INTEGER').run(); } catch {}
    rawDb.prepare('UPDATE terminal_customers SET migrated_company_id = ? WHERE id = ?').run(hospital, hospital);

    const profiles = await ok<any[]>('/site-profiles');
    expect(profiles.find((p) => p.terminal_customer_id === hospital)).toMatchObject({ terminal_customer_name: '人民医院-WP1', has_profile: false });
    expect(profiles.some((p) => p.terminal_customer_name === '旧表同号医院')).toBe(false);
    expect(await ok<any>(`/site-profiles/${hospital}`)).toMatchObject({ terminal_customer_id: hospital, terminal_customer_name: '人民医院-WP1' });

    // 运维档案、安装位置按新模型 id 保存
    await ok(`/site-profiles/${hospital}`, { method: 'PUT', body: { hospital_owner_name: '王主任' } });
    const loc = await ok<any>('/site-locations', { method: 'POST', body: { terminal_customer_id: hospital, dept_name: '手术室', dept_type: 'OR' } });
    expect(loc.terminal_customer_id).toBe(hospital);
    expect((await call('/site-locations', { method: 'POST', body: { terminal_customer_id: customerA, dept_name: '手术室', dept_type: 'OR' } })).status).toBe(404);

    // 采购入库 → 销售（客户乙、该医院）→ 出库：现场运维的待验收合同、设备所在医院按新模型解析名称
    const product = (await ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP1-${randomUUID().slice(0, 6)}`, model_name: '智能柜-WP1', bom: [], standard_price: 100 } })).id;
    const pc = await ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-WP1-${randomUUID().slice(0, 6)}`, supplier_id: supplierId, total_amount: 100, created_at: today, delivery_deadline: nextYear, warranty_end_date: nextYear, lines: [{ product_model_id: product, quantity: 1, unit_price: 100 }] },
    });
    await approveContractViaFlow(apiFetch, 'purchase', pc.id);
    const sn = `SN-WP1-${randomUUID().slice(0, 6)}`;
    const pline = rawDb.prepare('SELECT id FROM purchase_contract_lines WHERE contract_id = ?').get(pc.id) as any;
    await ok(`/purchase-contracts/${pc.id}/inbound`, { method: 'POST', body: { contract_line_id: pline.id, serial_numbers: [sn] } });

    const sc = await ok<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: {
        contract_no: `SO-WP1-${randomUUID().slice(0, 6)}`, customer_id: customerB, terminal_customer_id: hospital, project_name: 'WP1 项目',
        total_amount: 200, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear, lines: [{ product_model_id: product, quantity: 1, unit_price: 200 }],
      },
    });
    expect((rawDb.prepare('SELECT terminal_customer_id, terminal_customer_name FROM sales_contracts WHERE id = ?').get(sc.id) as any)).toEqual({ terminal_customer_id: hospital, terminal_customer_name: '人民医院-WP1' });
    await approveContractViaFlow(apiFetch, 'sales', sc.id);
    const sline = rawDb.prepare('SELECT id FROM sales_contract_lines WHERE contract_id = ?').get(sc.id) as any;
    await ok(`/sales-contracts/${sc.id}/outbound`, { method: 'POST', body: { contract_line_id: sline.id, serial_numbers: [sn] } });

    expect((await ok<any[]>('/acceptances/contracts')).find((c) => c.id === sc.id)).toMatchObject({ terminal_customer_id: hospital, terminal_customer_name: '人民医院-WP1', pending_devices: 1 });
    expect((await ok<any>(`/site-profiles/${hospital}`)).device_counts).toMatchObject({ PENDING_INSTALL: 1 });
    expect(legacyCount()).toBe(1); // 只有上面手工放的一条
  });

  it('出借合同可用新模型医院 id 创建（外键指向 companies）', async () => {
    const fks = rawDb.prepare('PRAGMA foreign_key_list(loan_contracts)').all() as any[];
    expect(fks.find((f) => f.from === 'terminal_customer_id')?.table).toBe('companies');
    expect(fks.some((f) => f.table === 'terminal_customers')).toBe(false);

    const hospital = (await ok<{ id: number }>('/companies', {
      method: 'POST',
      body: { name: '中心医院-WP1', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customerA], primary_customer_id: customerA },
    })).id;
    const loan = await ok<{ id: number; contract_no: string }>('/loan-contracts', {
      method: 'POST',
      body: { customer_id: customerA, terminal_customer_id: hospital, start_date: today, end_date: nextYear, deposit_amount: 0 },
    });
    expect(rawDb.prepare('SELECT terminal_customer_id, terminal_customer_name FROM loan_contracts WHERE id = ?').get(loan.id)).toEqual({ terminal_customer_id: hospital, terminal_customer_name: '中心医院-WP1' });
    // 未关联该客户的医院仍被拒绝
    expect((await call('/loan-contracts', { method: 'POST', body: { customer_id: customerB, terminal_customer_id: hospital, start_date: today, end_date: nextYear } })).status).toBe(404);
    // 被出借合同引用的医院不能从终端客户页删除
    const del = await call(`/companies/${hospital}`, { method: 'DELETE' });
    expect(del.status).toBe(409);
    expect(del.data.error).toContain('出借合同');
  });

  it('客户详情页的终端客户维护：新建 / 修改 / 删除都操作 companies + 关联', async () => {
    const before = legacyCount();
    const created = await ok<{ id: number }>(`/companies/${customerA}/terminal-customers`, {
      method: 'POST', body: { name: '妇幼医院-WP1', contact_name: '李老师', contact_phone: '13900001111', address: '解放路 1 号', notes: '备注' },
    });
    expect(legacyCount()).toBe(before);
    expect(rawDb.prepare('SELECT name, type_code, contact_name, contact_phone, address, notes FROM companies WHERE id = ?').get(created.id)).toEqual({
      name: '妇幼医院-WP1', type_code: 'TERMINAL_CUSTOMER', contact_name: '李老师', contact_phone: '13900001111', address: '解放路 1 号', notes: '备注',
    });
    expect(rawDb.prepare('SELECT customer_id, is_primary FROM terminal_customer_links WHERE terminal_customer_id = ?').all(created.id)).toEqual([{ customer_id: customerA, is_primary: 1 }]);
    expect((await ok<any[]>(`/companies/${customerA}/terminal-customers`)).find((t) => t.id === created.id)).toMatchObject({ name: '妇幼医院-WP1', company_id: customerA, is_primary: 1 });
    expect((await ok<any[]>('/terminal-customers')).map((t) => t.id)).toContain(created.id);
    expect((await ok<any[]>('/site-profiles')).find((p) => p.terminal_customer_id === created.id)?.terminal_customer_name).toBe('妇幼医院-WP1');
    expect((await call(`/companies/${customerA}/terminal-customers`, { method: 'POST', body: { name: ' ' } })).status).toBe(400);
    expect((await call(`/companies/${supplierId}/terminal-customers`, { method: 'POST', body: { name: '错挂医院' } })).status).toBe(400);

    // 修改：只能改关联在本客户下的医院；改名后现场运维同步
    expect((await call(`/companies/${customerB}/terminal-customers/${created.id}`, { method: 'PUT', body: { name: '越权改名' } })).status).toBe(404);
    await ok(`/companies/${customerA}/terminal-customers/${created.id}`, { method: 'PUT', body: { name: '妇幼保健院-WP1', contact_name: '李老师' } });
    expect((await ok<any>(`/site-profiles/${created.id}`)).terminal_customer_name).toBe('妇幼保健院-WP1');

    // 删除：还关联其他客户时只解除本客户的关联，主关联转给剩下的客户
    await ok(`/customers/${customerB}/link-terminal-customer`, { method: 'POST', body: { terminal_customer_id: created.id } });
    expect(await ok(`/companies/${customerA}/terminal-customers/${created.id}`, { method: 'DELETE' })).toEqual({ success: true, deleted: false });
    expect(rawDb.prepare('SELECT customer_id, is_primary FROM terminal_customer_links WHERE terminal_customer_id = ?').all(created.id)).toEqual([{ customer_id: customerB, is_primary: 1 }]);
    expect((await call(`/companies/${customerA}/terminal-customers/${created.id}`, { method: 'DELETE' })).status).toBe(404);

    // 只关联本客户且被现场运维引用：不能删
    await ok(`/site-profiles/${created.id}`, { method: 'PUT', body: { hospital_owner_name: '赵主任' } });
    const refused = await call(`/companies/${customerB}/terminal-customers/${created.id}`, { method: 'DELETE' });
    expect(refused.status).toBe(409);
    expect(refused.data.error).toContain('运维档案');
    expect((await call(`/companies/${created.id}`, { method: 'DELETE' })).status).toBe(409);

    // 只关联本客户、没有引用：连医院一起删除
    const spare = await ok<{ id: number }>(`/companies/${customerB}/terminal-customers`, { method: 'POST', body: { name: '临时医院-WP1' } });
    expect(await ok(`/companies/${customerB}/terminal-customers/${spare.id}`, { method: 'DELETE' })).toEqual({ success: true, deleted: true });
    expect(rawDb.prepare('SELECT 1 FROM companies WHERE id = ?').get(spare.id)).toBeUndefined();
    expect(rawDb.prepare('SELECT 1 FROM terminal_customer_links WHERE terminal_customer_id = ?').get(spare.id)).toBeUndefined();
  });
});
