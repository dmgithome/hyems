import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import * as fc from 'fast-check';

// 登录模式下的用户体系测试（需求 S1：认证、权限、数据范围、金额、操作人、停用交接）
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const ADMIN_MOBILE = '13800000000';
const ADMIN_PASSWORD = 'Admin12345';
const NEW_PASSWORD = 'Passw0rd2026';
const today = new Date().toISOString().split('T')[0];

class Client {
  cookie = '';

  async call(apiPath: string, init: { method?: string; body?: unknown } = {}) {
    const res = await fetch(`${baseUrl}${apiPath}`, {
      method: init.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = /ems_session=([^;]*)/.exec(setCookie);
      if (m) this.cookie = m[1] ? `ems_session=${m[1]}` : '';
    }
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // 非 JSON
    }
    return { status: res.status, data };
  }

  async ok<T = any>(apiPath: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const { status, data } = await this.call(apiPath, init);
    if (status >= 400) throw new Error(`${init.method || 'GET'} ${apiPath} → ${status}: ${data?.error ?? data}`);
    return data as T;
  }

  login(mobile: string, password: string, client: 'PC' | 'MOBILE' = 'PC') {
    return this.call('/auth/login', { method: 'POST', body: { mobile, password, client } });
  }
}

const admin = new Client();
const users: Record<string, { id: number; mobile: string; name: string; client: Client }> = {};
let rootDeptId = 0;
let supplierId = 0;

/** 管理员建用户 → 用户用初始密码登录 → 改密 */
async function createUser(key: string, roles: string[], extra: Record<string, unknown> = {}) {
  const mobile = `139${String(Object.keys(users).length + 1).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, ...extra },
  });
  const client = new Client();
  expect((await client.login(mobile, created.initial_password)).status).toBe(200);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  users[key] = { id: created.user.id, mobile, name: `用户${key}`, client };
  return users[key];
}

const createPurchase = (client: Client, extra: Record<string, unknown> = {}) =>
  client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: { contract_no: `PO-AUTH-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 500, created_at: today, ...extra },
  });

describe('用户体系（EMS_AUTH_MODE=on）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-auth-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = ADMIN_MOBILE;
    process.env.EMS_ADMIN_PASSWORD = ADMIN_PASSWORD;

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath, { readonly: true });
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

  it('未登录访问业务接口返回 401；健康检查免登录', async () => {
    const anonymous = new Client();
    expect((await anonymous.call('/purchase-contracts')).status).toBe(401);
    expect((await anonymous.call('/auth/me')).status).toBe(401);
    expect((await anonymous.call('/health')).status).toBe(200);
  });

  it('首个管理员按环境变量创建并可登录', async () => {
    const res = await admin.login(ADMIN_MOBILE, ADMIN_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.data.user.roles).toEqual(['ADMIN']);
    expect(admin.cookie).toContain('ems_session=');
    const departments = await admin.ok<any[]>('/departments');
    rootDeptId = departments.find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-权限测试', type_code: 'SUPPLIER' } })).id;
  });

  it('新用户首次登录必须先改密', async () => {
    const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
      method: 'POST',
      body: { display_name: '首登用户', mobile: '13700000001', department_id: rootDeptId, roles: ['READONLY'] },
    });
    expect(created.initial_password).toMatch(/^(?=.*[A-Za-z])(?=.*\d).{10}$/);
    const client = new Client();
    await client.login('13700000001', created.initial_password);
    const blocked = await client.call('/purchase-contracts');
    expect(blocked.status).toBe(403);
    expect(blocked.data.code).toBe('PASSWORD_CHANGE_REQUIRED');
    // 弱密码被拒
    expect((await client.call('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: 'abcdefgh' } })).status).toBe(400);
    await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
    expect((await client.call('/purchase-contracts')).status).toBe(200);
  });

  it('15 分钟内连续 5 次密码错误锁定账号', async () => {
    await admin.ok('/users', { method: 'POST', body: { display_name: '锁定测试', mobile: '13700000002', department_id: rootDeptId, roles: ['READONLY'] } });
    const client = new Client();
    for (let i = 0; i < 4; i++) expect((await client.login('13700000002', 'wrong-pass-1')).status).toBe(401);
    const fifth = await client.login('13700000002', 'wrong-pass-1');
    expect(fifth.status).toBe(423);
    expect(fifth.data.error).toContain('分钟后再试');
    const log = rawDb.prepare("SELECT * FROM operation_logs WHERE entity_type = 'USER' AND action = 'LOGIN_LOCKED'").get();
    expect(log).toBeTruthy();
  });

  it('准备业务用户', async () => {
    await createUser('A', ['CONTRACT_OWNER']);
    await createUser('B', ['CONTRACT_OWNER']);
    await createUser('W', ['WAREHOUSE']);
  });

  it('Property 5: 操作人取自会话，请求体 operator 被忽略', async () => {
    const a = users.A;
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 12 }), async (forged) => {
        const contract = await createPurchase(a.client, { operator: forged });
        await a.client.ok(`/purchase-contracts/${contract.id}`, { method: 'PUT', body: { notes: `备注-${forged}-${Math.random()}`, operator: forged } });
        const row = rawDb.prepare('SELECT created_by_id, owner_id FROM purchase_contracts WHERE id = ?').get(contract.id) as any;
        expect(row).toEqual({ created_by_id: a.id, owner_id: a.id });
        const versions = rawDb.prepare("SELECT operator, operator_id FROM contract_versions WHERE contract_type = 'PURCHASE' AND contract_id = ?").all(contract.id) as any[];
        const logs = rawDb.prepare("SELECT operator, operator_id FROM operation_logs WHERE entity_type = 'PURCHASE_CONTRACT' AND entity_id = ?").all(contract.id) as any[];
        for (const r of [...versions, ...logs]) expect(r).toEqual({ operator: a.name, operator_id: a.id });
        expect(versions.length).toBeGreaterThanOrEqual(2);
      }),
      { numRuns: 6 }
    );
  });

  it('Property 3: 仅本人范围看不到他人合同，直接访问返回 404', async () => {
    const mine = await createPurchase(users.A.client);
    const listA = await users.A.client.ok<any[]>('/purchase-contracts');
    expect(listA.some((c) => c.id === mine.id)).toBe(true);
    expect(listA.find((c) => c.id === mine.id).owner_name).toBe(users.A.name);

    const listB = await users.B.client.ok<any[]>('/purchase-contracts');
    expect(listB.some((c) => c.id === mine.id)).toBe(false);
    expect((await users.B.client.call(`/purchase-contracts/${mine.id}/lines`)).status).toBe(404);
    expect((await users.B.client.call(`/purchase-contracts/${mine.id}`, { method: 'PUT', body: { notes: 'x' } })).status).toBe(404);
    expect((await users.B.client.call(`/operation-logs/entity/PURCHASE_CONTRACT/${mine.id}`)).status).toBe(404);
  });

  it('缺少权限返回 403；无金额权限时金额置空', async () => {
    const w = users.W.client;
    const created = await w.call('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: 'PO-W-1', supplier_id: supplierId, total_amount: 1, created_at: today },
    });
    expect(created.status).toBe(403);
    expect(created.data.error).toContain('新建采购合同');
    expect((await w.call('/users', { method: 'POST', body: {} })).status).toBe(403);

    const list = await w.ok<any[]>('/purchase-contracts');
    expect(list.length).toBeGreaterThan(0);
    for (const c of list) {
      expect(c.total_amount).toBeNull();
      expect(c.paid_amount).toBeNull();
      expect(c.contract_no).toBeTruthy();
    }
    const versions = await w.ok<any[]>(`/purchase-contracts/${list[0].id}/versions`);
    const lines = versions.flatMap((v) => v.diff?.contract_changes ?? []).filter((c: any) => c.field === 'total_amount');
    for (const change of lines) {
      expect(change.before).toBeNull();
      expect(change.after).toBeNull();
    }
    // 有金额权限的人能看到
    const own = await users.A.client.ok<any[]>('/purchase-contracts');
    expect(own[0].total_amount).toBe(500);
  });

  it('无金额权限时提交金额字段返回 403', async () => {
    await admin.ok('/roles', {
      method: 'POST',
      body: { code: 'NO_AMOUNT_CREATOR', name: '无金额建单', permissions: ['purchase_contract.view', 'purchase_contract.create'] },
    });
    const c = await createUser('C', ['NO_AMOUNT_CREATOR'], { data_scopes: [{ scope_type: 'SELF' }] });
    const res = await c.client.call('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: 'PO-C-1', supplier_id: supplierId, total_amount: 10, created_at: today },
    });
    expect(res.status).toBe(403);
    expect(res.data.error).toContain('不能提交金额');
  });

  it('上级不能成环；代理不能成链', async () => {
    const put = (key: string, managerId: number | null) =>
      admin.call(`/users/${users[key].id}`, {
        method: 'PUT',
        body: { display_name: users[key].name, mobile: users[key].mobile, department_id: rootDeptId, roles: ['CONTRACT_OWNER'], manager_id: managerId },
      });
    expect((await put('A', users.B.id)).status).toBe(200);
    const cycle = await put('B', users.A.id);
    expect(cycle.status).toBe(400);
    expect(cycle.data.error).toBe('不能把下级设为上级');
    expect((await put('A', null)).status).toBe(200);

    const start = new Date(Date.now() + 3600_000).toISOString();
    const end = new Date(Date.now() + 5 * 3600_000).toISOString();
    await users.B.client.ok('/delegations', { method: 'POST', body: { delegate_user_id: users.W.id, start_at: start, end_at: end } });
    const chain = await users.A.client.call('/delegations', { method: 'POST', body: { delegate_user_id: users.B.id, start_at: start, end_at: end } });
    expect(chain.status).toBe(400);
    expect(chain.data.error).toBe('代理人在该时段已设置了自己的代理');
    // 只能给自己设代理
    expect((await users.A.client.call('/delegations', { method: 'POST', body: { user_id: users.B.id, delegate_user_id: users.W.id, start_at: start, end_at: end } })).status).toBe(403);
  });

  it('移交合同负责人：需移交权限，可直接指定任意在职用户，非在职用户拒绝', async () => {
    const contract = await createPurchase(users.A.client);
    expect((await users.A.client.call(`/purchase-contracts/${contract.id}/owner`, { method: 'PUT', body: { owner_id: users.B.id } })).status).toBe(403);
    expect((await admin.call(`/purchase-contracts/${contract.id}/owner`, { method: 'PUT', body: { owner_id: 999999 } })).status).toBe(400);
    // 直接指定任意在职人员（如库管 W）均可成功，不再强制绑定特定角色
    await admin.ok(`/purchase-contracts/${contract.id}/owner`, { method: 'PUT', body: { owner_id: users.W.id, reason: '临时跟进' } });
    await admin.ok(`/purchase-contracts/${contract.id}/owner`, { method: 'PUT', body: { owner_id: users.B.id, reason: '分工调整' } });
    const listB = await users.B.client.ok<any[]>('/purchase-contracts');
    expect(listB.some((c) => c.id === contract.id)).toBe(true);
  });

  it('核心合同流程按角色分工跑通：发起、审核、入库、付款', async () => {
    const head = await createUser('H', ['DEPT_HEAD']);
    const cashier = await createUser('F', ['CASHIER']);
    const product = await admin.ok<{ id: number }>('/products', {
      method: 'POST',
      body: { model_code: `M-AUTH-${randomUUID().slice(0, 6)}`, model_name: '权限测试型号', bom: [], standard_price: 100 },
    });

    const b = users.B.client;
    const contract = await createPurchase(b, { total_amount: 200 });
    const line = await b.ok<{ id: number }>(`/purchase-contracts/${contract.id}/lines`, {
      method: 'POST', body: { product_model_id: product.id, quantity: 2, unit_price: 100 },
    });
    // 合同流程：一个审批环节，由部门负责人审批
    await admin.ok('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: { steps: [{ name: '部门负责人审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [head.id], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }], settings: { change_step_seqs: 'ALL' } },
    });
    const submitted = await b.ok(`/contracts/purchase/${contract.id}/flow/submit`, { method: 'POST', body: {} });
    expect(submitted.contract.audit_status).toBe('PENDING_APPROVAL');
    const taskId = submitted.current_steps.length ? (rawDb.prepare("SELECT id FROM contract_flow_tasks WHERE contract_id = ? AND contract_type = 'PURCHASE' AND status = 'PENDING'").get(contract.id) as any).id : 0;
    // 发起人不能自己审核通过；审核状态也不能直接改
    expect((await b.call(`/flow-tasks/${taskId}/approve`, { method: 'POST', body: {} })).status).toBe(403);
    expect((await b.call(`/purchase-contracts/${contract.id}/audit-status`, { method: 'PUT', body: { audit_status: 'APPROVED' } })).status).toBe(409);
    await head.client.ok(`/flow-tasks/${taskId}/approve`, { method: 'POST', body: { comment: '同意', operator: '冒名' } });
    expect(rawDb.prepare('SELECT approved_by, approved_by_id FROM purchase_contracts WHERE id = ?').get(contract.id)).toEqual({
      approved_by: head.name, approved_by_id: head.id,
    });

    const sns = [`SN-AUTH-${randomUUID().slice(0, 6)}-1`, `SN-AUTH-${randomUUID().slice(0, 6)}-2`];
    expect((await b.call(`/purchase-contracts/${contract.id}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse: '主仓', serial_numbers: sns } })).status).toBe(403);
    await users.W.client.ok(`/purchase-contracts/${contract.id}/inbound`, { method: 'POST', body: { contract_line_id: line.id, warehouse: '主仓', serial_numbers: sns } });
    const doc = rawDb.prepare("SELECT created_by_id, operator FROM stock_documents WHERE contract_type = 'PURCHASE' AND contract_id = ?").get(contract.id);
    expect(doc).toEqual({ created_by_id: users.W.id, operator: users.W.name });
    const movement = rawDb.prepare("SELECT operator_id FROM stock_movements WHERE contract_type = 'PURCHASE' AND contract_id = ? LIMIT 1").get(contract.id) as any;
    expect(movement.operator_id).toBe(users.W.id);

    expect((await users.W.client.call(`/purchase-contracts/${contract.id}/payments`, { method: 'POST', body: { amount: 100, payment_date: today } })).status).toBe(403);
    await cashier.client.ok(`/purchase-contracts/${contract.id}/payments`, { method: 'POST', body: { amount: 100, payment_date: today, operator: '冒名' } });
    expect(rawDb.prepare('SELECT operator, operator_id FROM payment_records WHERE contract_id = ?').get(contract.id)).toEqual({
      operator: cashier.name, operator_id: cashier.id,
    });

    // 库管看得到设备，看不到金额
    const devices = await users.W.client.ok<any>(`/devices?product_model_id=${product.id}`);
    expect(devices.total).toBe(2);
    const products = await users.W.client.ok<any[]>('/products');
    expect(products.find((p) => p.id === product.id).standard_price).toBeNull();
  });

  it('Property 7: 改密后其他会话失效，当前会话保留', async () => {
    const second = new Client();
    expect((await second.login(users.B.mobile, NEW_PASSWORD, 'MOBILE')).status).toBe(200);
    expect((await second.call('/auth/me')).status).toBe(200);
    await users.B.client.ok('/auth/change-password', { method: 'POST', body: { old_password: NEW_PASSWORD, new_password: 'Passw0rd2027' } });
    expect((await second.call('/auth/me')).status).toBe(401);
    expect((await users.B.client.call('/auth/me')).status).toBe(200);
  });

  it('Property 7: 停用需先交接，停用后会话立即失效、不能登录', async () => {
    const preview = await admin.ok<any>(`/users/${users.A.id}/handover-preview`);
    expect(preview.contracts.length).toBeGreaterThan(0);

    const blocked = await admin.call(`/users/${users.A.id}/disable`, { method: 'POST', body: {} });
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toContain('请先指定接手人');

    await admin.ok(`/users/${users.A.id}/disable`, { method: 'POST', body: { contract_receiver_id: users.B.id } });
    const remaining = rawDb.prepare('SELECT COUNT(*) AS c FROM purchase_contracts WHERE owner_id = ?').get(users.A.id) as any;
    expect(remaining.c).toBe(0);
    expect((await users.A.client.call('/auth/me')).status).toBe(401);
    expect((await new Client().login(users.A.mobile, NEW_PASSWORD)).status).toBe(403);
    // 已停用用户不出现在选人列表
    const picker = await users.B.client.ok<any[]>('/users');
    expect(picker.some((u) => u.id === users.A.id)).toBe(false);
  });

  it('不能停用自己', async () => {
    const me = await admin.ok<any>('/auth/me');
    expect((await admin.call(`/users/${me.id}/disable`, { method: 'POST', body: {} })).status).toBe(400);
  });

  it('指派即放行：仅只读/无合同查看权限的人员被直接指定为审批人时，可只读查看该合同明细与金额并完成审批', async () => {
    await admin.ok('/roles', {
      method: 'POST',
      body: { code: 'PURE_EMPTY', name: '纯空白权限包', permissions: ['product.view'], default_scope: 'SELF' },
    });
    const reviewer = await createUser('R', ['PURE_EMPTY']);
    const product = await admin.ok<{ id: number }>('/products', {
      method: 'POST',
      body: { model_code: `M-ASSIGN-${randomUUID().slice(0, 6)}`, model_name: '指派放行测试型号', bom: [], standard_price: 80 },
    });
    const otherContract = await createPurchase(users.B.client, { total_amount: 80 });
    await users.B.client.ok(`/purchase-contracts/${otherContract.id}/lines`, {
      method: 'POST', body: { product_model_id: product.id, quantity: 1, unit_price: 80 },
    });
    // 未被指派时：列表 403，单据子表 403
    expect((await reviewer.client.call('/purchase-contracts')).status).toBe(403);
    expect((await reviewer.client.call(`/purchase-contracts/${otherContract.id}/lines`)).status).toBe(403);

    // 直接指定 reviewer 为审批人
    await admin.ok('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: {
        steps: [{ name: '直接指定人审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [reviewer.id], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }],
        settings: { change_step_seqs: 'ALL' },
      },
    });
    const assigned = await createPurchase(users.B.client, { total_amount: 160 });
    await users.B.client.ok(`/purchase-contracts/${assigned.id}/lines`, {
      method: 'POST', body: { product_model_id: product.id, quantity: 2, unit_price: 80 },
    });
    await users.B.client.ok(`/contracts/purchase/${assigned.id}/flow/submit`, { method: 'POST', body: {} });

    // 被指派后：整表列表仍 403，但所经办单据的明细、款项、流程、手机摘要均可正常读取且审批人可见金额
    expect((await reviewer.client.call('/purchase-contracts')).status).toBe(403);
    expect((await reviewer.client.call(`/purchase-contracts/${otherContract.id}/lines`)).status).toBe(403);
    const lines = await reviewer.client.ok<any[]>(`/purchase-contracts/${assigned.id}/lines`);
    expect(lines).toHaveLength(1);
    expect(lines[0].unit_price).toBe(80);
    expect((await reviewer.client.call(`/contracts/purchase/${assigned.id}/payment-terms`)).status).toBe(200);
    const summary = await reviewer.client.ok<any>(`/mobile/contracts/purchase/${assigned.id}/summary`);
    expect(summary.contract.total_amount).toBe(160);

    const flow = await reviewer.client.ok<any>(`/contracts/purchase/${assigned.id}/flow`);
    expect(flow.my_tasks).toHaveLength(1);
    await reviewer.client.ok(`/flow-tasks/${flow.my_tasks[0].id}/approve`, { method: 'POST', body: { comment: '指派即放行通过' } });
  });

  it('医院运维档案指派自动映射数据范围 + 维修技术员绑定真实用户 + 离职全量交接', async () => {
    const customer = await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '直派客户', type_code: 'CUSTOMER' } });
    const h1 = await admin.ok<{ id: number }>('/companies', {
      method: 'POST',
      body: { name: '直派一院', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customer.id], primary_customer_id: customer.id },
    });
    const h2 = await admin.ok<{ id: number }>('/companies', {
      method: 'POST',
      body: { name: '直派二院', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customer.id], primary_customer_id: customer.id },
    });
    const prod = await admin.ok<{ id: number }>('/products', {
      method: 'POST',
      body: { model_code: `M-SITE-${randomUUID().slice(0, 6)}`, model_name: '医院档案联动柜', bom: [], standard_price: 100 },
    });
    // 创建两位仅 SELF 范围的工程师（不手工在 user_data_scopes 勾选医院）
    const eng1 = await createUser('E1', ['ENGINEER'], { data_scopes: [{ scope_type: 'SELF' }] });
    const eng2 = await createUser('E2', ['ENGINEER'], { data_scopes: [{ scope_type: 'SELF' }] });

    // 入库 2 台设备并分别销售出库到一院、二院
    const po = await createPurchase(admin, { total_amount: 200 });
    const poLine = await admin.ok<{ id: number }>(`/purchase-contracts/${po.id}/lines`, {
      method: 'POST', body: { product_model_id: prod.id, quantity: 2, unit_price: 100 },
    });
    await admin.ok('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: { steps: [{ name: '审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [eng1.id], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }], settings: { change_step_seqs: 'ALL' } },
    });
    await admin.ok(`/contracts/purchase/${po.id}/flow/submit`, { method: 'POST', body: {} });
    const poFlow = await eng1.client.ok<any>(`/contracts/purchase/${po.id}/flow`);
    await eng1.client.ok(`/flow-tasks/${poFlow.my_tasks[0].id}/approve`, { method: 'POST', body: {} });
    const sn1 = `SN-H1-${randomUUID().slice(0, 6)}`;
    const sn2 = `SN-H2-${randomUUID().slice(0, 6)}`;
    await admin.ok(`/purchase-contracts/${po.id}/inbound`, { method: 'POST', body: { contract_line_id: poLine.id, warehouse: '主仓', serial_numbers: [sn1, sn2] } });

    const makeSalesAndShip = async (hid: number, sn: string) => {
      const sc = await admin.ok<{ id: number }>('/sales-contracts', {
        method: 'POST',
        body: {
          contract_no: `SO-SITE-${randomUUID().slice(0, 6)}`, customer_id: customer.id, terminal_customer_id: hid,
          project_name: '直派测试', total_amount: 100, signed_date: today, warranty_start_date: today, warranty_end_date: today,
          lines: [{ product_model_id: prod.id, quantity: 1, unit_price: 100 }],
        },
      });
      await admin.ok('/contract-flows/config/SALES', {
        method: 'PUT',
        body: { steps: [{ name: '销售审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [eng1.id], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }], settings: { change_step_seqs: 'ALL' } },
      });
      await admin.ok(`/contracts/sales/${sc.id}/flow/submit`, { method: 'POST', body: {} });
      const sf = await eng1.client.ok<any>(`/contracts/sales/${sc.id}/flow`);
      await eng1.client.ok(`/flow-tasks/${sf.my_tasks[0].id}/approve`, { method: 'POST', body: {} });
      const sLines = await admin.ok<any[]>(`/sales-contracts/${sc.id}/lines`);
      await admin.ok(`/sales-contracts/${sc.id}/outbound`, { method: 'POST', body: { contract_line_id: sLines[0].id, serial_numbers: [sn] } });
      return sc.id;
    };
    await makeSalesAndShip(h1.id, sn1);
    await makeSalesAndShip(h2.id, sn2);

    const r1 = await admin.ok<{ id: number }>('/repairs', { method: 'POST', body: { deviceSn: sn1, issue: '一院报修', problem_category: 'HARDWARE', customerId: customer.id, terminalCustomerId: h1.id } });
    const r2 = await admin.ok<{ id: number }>('/repairs', { method: 'POST', body: { deviceSn: sn2, issue: '二院报修', problem_category: 'HARDWARE', customerId: customer.id, terminalCustomerId: h2.id } });

    // 指派医院档案前：eng2（仅 SELF）看不到任何一院/二院报修
    expect(await eng2.client.ok<any[]>('/repairs')).toHaveLength(0);

    // 在一院运维档案将 eng1 设为默认工程师、eng2 设为驻场人员 -> 自动获得一院可见范围，仍看不到二院
    await admin.ok(`/site-profiles/${h1.id}`, {
      method: 'PUT',
      body: { hospital_owner_name: '李主任', hospital_owner_phone: '13900008888', engineer_id: eng1.id, site_staff_ids: [eng2.id] },
    });
    const eng2Repairs = await eng2.client.ok<any[]>('/repairs');
    expect(eng2Repairs.map((x) => x.id)).toEqual([r1.id]);
    expect((await eng2.client.call(`/repairs/${r2.id}`)).status).toBe(404);

    // 维修技术员绑定真实在职用户：拒绝不存在的用户与乱填假名，成功绑定同步 technician_id / technician / owner_id
    expect((await admin.call(`/repairs/${r1.id}`, { method: 'PUT', body: { technician_id: 999999 } })).status).toBe(400);
    expect((await admin.call(`/repairs/${r1.id}`, { method: 'PUT', body: { technician: '不存在的张三' } })).status).toBe(400);
    const bound = await admin.ok<any>(`/repairs/${r1.id}`, { method: 'PUT', body: { technician_id: eng1.id } });
    expect(bound).toMatchObject({ technician_id: eng1.id, technician: eng1.name, owner_id: eng1.id });

    // 再把 eng1 配置到仓储确认、仓库负责人、提醒规则指定人员中，验证离职全量扫描与一键原子交接
    await admin.ok('/confirm-configs/SCRAP', {
      method: 'PUT',
      body: { steps: [{ name: '鉴定', handler_type: 'USERS', handler_user_ids: [eng1.id], time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true }] },
    });
    const whs = await admin.ok<any[]>('/warehouses');
    const mainWh = whs.find((w) => !w.system)!;
    await admin.ok(`/warehouses/${mainWh.id}`, { method: 'PUT', body: { name: mainWh.name, manager_ids: [eng1.id] } });
    await admin.ok('/reminder-rules/LOW_STOCK', {
      method: 'PUT',
      body: { enabled: true, params: {}, receivers: ['EVENT_RECEIVERS', { user: eng1.id }], must_reach: false, sms_receipt: false },
    });

    const preview = await admin.ok<any>(`/users/${eng1.id}/handover-preview`);
    expect(preview.pending_task_count).toBeGreaterThanOrEqual(1); // 未结维修工单 r1
    expect(preview.assignment_count).toBeGreaterThanOrEqual(5); // 采购流程 + 销售流程 + 报废确认 + 一院档案 + 主仓负责人 + 提醒规则
    expect((await admin.call(`/users/${eng1.id}/disable`, { method: 'POST', body: {} })).status).toBe(409);

    await admin.ok(`/users/${eng1.id}/disable`, {
      method: 'POST',
      body: { task_receiver_id: eng2.id, assignment_receiver_id: eng2.id },
    });

    // 验证未结工单与全部 5 类长期直接指派配置已原子替换为 eng2（且 site_staff_ids 自动去重）
    expect(await admin.ok<any>(`/repairs/${r1.id}`)).toMatchObject({ technician_id: eng2.id, technician: eng2.name, owner_id: eng2.id });
    expect((await admin.ok<any>('/contract-flows/config/PURCHASE')).steps[0].handler_user_ids).toEqual([eng2.id]);
    expect((await admin.ok<any[]>('/confirm-configs/SCRAP'))[0].handler_user_ids).toEqual([eng2.id]);
    const h1Profile = await admin.ok<any>(`/site-profiles/${h1.id}`);
    expect(h1Profile.engineer_id).toBe(eng2.id);
    expect(h1Profile.site_staff_ids).toEqual([eng2.id]);
    const updatedMainWh = (await admin.ok<any[]>('/warehouses')).find((w) => w.id === mainWh.id)!;
    expect(updatedMainWh.manager_ids).toEqual([eng2.id]);
    const lowStockRule = (await admin.ok<any>('/reminder-rules')).rules.find((r: any) => r.code === 'LOW_STOCK');
    expect(lowStockRule.receivers).toContainEqual({ user: eng2.id });
    expect(lowStockRule.receivers).not.toContainEqual({ user: eng1.id });
  });

  it('路由权限表覆盖全部 /api 接口', async () => {
    const { matchRouteRule } = await import('../backend/auth/routePermissions');
    const stack: any[] = (backend.app as any).router.stack;
    const missing: string[] = [];
    for (const layer of stack) {
      const route = layer.route;
      if (!route || typeof route.path !== 'string' || !route.path.startsWith('/api/')) continue;
      const samplePath = route.path.replace(/:([A-Za-z_]+)/g, (_: string, name: string) => (name === 'entityType' ? 'DEVICE' : '1'));
      for (const method of Object.keys(route.methods)) {
        if (!matchRouteRule(method.toUpperCase(), samplePath)) missing.push(`${method.toUpperCase()} ${route.path}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
