import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { ApiClient } from './helpers/client';

// 我的待办（WP6）API 测试：GET /api/my-todos 汇总多类待办（合同审批、巡查计划按医院汇总、待院方确认、异常、安装验收、维修、SPD 核查），
// 按权限点与数据范围过滤；手机首页复用同一汇总，原有字段不变并列出新增的待办
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const yesterday = addDays(today, -1);
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let customerId = 0;
let t1 = 0;
let t2 = 0;
let productId = 0;
let mobileSeq = 0;
let purchaseId = 0;
let seq = 0;

async function createUser(key: string, roles: string[], extra: Record<string, unknown> = {}) {
  const mobile = `137${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, ...extra },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

const plan = (engineerId: number, terminalId: number, planDate: string, dueDate: string, status = 'PENDING') => {
  const n = ++seq;
  return Number(rawDb.prepare(`
    INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, created_at)
    VALUES (?, ?, ?, 'MONTHLY', ?, ?, ?, ?, ?, ?)
  `).run(`JH-WP6-${n}`, 900000 + n, terminalId, `P${n}`, planDate, dueDate, engineerId, status, new Date().toISOString()).lastInsertRowid);
};

const record = (engineerId: number, terminalId: number, status = 'PENDING_CONFIRM') => {
  const n = ++seq;
  const now = new Date().toISOString();
  return Number(rawDb.prepare(`
    INSERT INTO inspection_records (record_no, kind, device_id, terminal_customer_id, engineer_id, started_at, submitted_at, outcome, items_snapshot_json, status)
    VALUES (?, 'MONTHLY', ?, ?, ?, ?, ?, 'ALL_OK', '[]', ?)
  `).run(`XC-WP6-${n}`, 900000 + n, terminalId, engineerId, now, now, status).lastInsertRowid);
};

const repair = (terminalId: number, name: string) => {
  const n = ++seq;
  return Number(rawDb.prepare(`
    INSERT INTO repair_tickets (ticket_no, product_name, terminal_customer_id, terminal_customer_name, status_id, status_name, created_at, reported_at)
    VALUES (?, '智能耗材柜', ?, ?, 'PENDING', '待处理', ?, ?)
  `).run(`WX-WP6-${n}`, terminalId, name, today, new Date().toISOString()).lastInsertRowid);
};

const all = (home: any) => [...home.todos.overdue, ...home.todos.today, ...home.todos.other];

describe('我的待办（WP6）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp6-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-wp6-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-WP6', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-WP6', type_code: 'CUSTOMER' } })).id;
    t1 = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '待办一院', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customerId], primary_customer_id: customerId } })).id;
    t2 = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '待办二院', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customerId], primary_customer_id: customerId } })).id;
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP6-${randomUUID().slice(0, 6)}`, model_name: '智能耗材柜', bom: [], standard_price: 100 } })).id;

    await createUser('A', ['READONLY']);
    // E：运维工程师，只能看一院；E2：运维工程师（默认部门范围）；S：一院驻场（有巡查权限）
    await createUser('E', ['ENGINEER'], { data_scopes: [{ scope_type: 'TERMINAL_CUSTOMER', ref_id: t1 }] });
    await createUser('E2', ['ENGINEER']);
    await createUser('S', ['SITE_STAFF']);

    // 合同审批：采购合同提交后到 A
    await admin.ok('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: { steps: [{ name: '部门审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [U.A.id], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }], settings: { change_step_seqs: 'ALL' } },
    });
    const c = await admin.ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-WP6-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
    });
    purchaseId = c.id;
    await admin.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });

    // 巡查计划：E 在一院 2 项（1 项已逾期）、二院 1 项；未到执行期、已完成的不算；派给 S 的一院计划 E 看不到（E 不是一院驻场）
    plan(U.E.id, t1, addDays(today, -20), yesterday, 'OVERDUE');
    plan(U.E.id, t1, addDays(today, -2), addDays(today, 10));
    plan(U.E.id, t2, today, addDays(today, 3));
    plan(U.E.id, t1, addDays(today, 1), addDays(today, 20));
    plan(U.E.id, t2, addDays(today, -5), addDays(today, 5), 'DONE');
    plan(U.S.id, t1, addDays(today, -1), addDays(today, 5));

    // 待院方确认的巡查记录：E 在一院 2 条；已确认的不算
    record(U.E.id, t1);
    record(U.E.id, t1);
    record(U.E.id, t2, 'CONFIRMED');

    // 安装验收：E 是实施负责人，试运行中 1 单、已通过 1 单
    const tests = JSON.stringify([]);
    rawDb.prepare(`INSERT INTO acceptances (acceptance_no, sales_contract_id, terminal_customer_id, lead_engineer_id, tests_json, status, created_at) VALUES (?, 1, ?, ?, ?, 'TRIAL', ?)`)
      .run('YS-WP6-1', t1, U.E.id, tests, new Date().toISOString());
    rawDb.prepare(`INSERT INTO acceptances (acceptance_no, sales_contract_id, terminal_customer_id, lead_engineer_id, tests_json, status, created_at) VALUES (?, 1, ?, ?, ?, 'ACCEPTED', ?)`)
      .run('YS-WP6-2', t1, U.E.id, tests, new Date().toISOString());

    // 维修：一院、二院各 1 张待接单；一院另有 1 张派给 E、已取消（误报）的不算待办
    repair(t1, '待办一院');
    repair(t2, '待办二院');
    rawDb.prepare(`UPDATE repair_tickets SET status_id = 'CANCELLED', status_name = '已取消', technician_id = ? WHERE id = ?`).run(U.E.id, repair(t1, '待办一院'));

    // SPD 核查：S 是一院驻场；上月核查未提交、更早的已提交
    rawDb.prepare(`INSERT INTO site_profiles (terminal_customer_id, site_staff_ids, engineer_id) VALUES (?, ?, ?)`).run(t1, JSON.stringify([U.S.id]), U.E.id);
    rawDb.prepare(`INSERT INTO spd_checks (terminal_customer_id, month, status, created_at) VALUES (?, '2026-09', 'PENDING', ?)`).run(t1, new Date().toISOString());
    rawDb.prepare(`INSERT INTO spd_checks (terminal_customer_id, month, status, created_at) VALUES (?, '2026-08', 'SUBMITTED', ?)`).run(t1, new Date().toISOString());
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

  it('需要登录', async () => {
    expect((await new ApiClient(() => baseUrl).call('/my-todos')).status).toBe(401);
  });

  it('审批人：合同审批待办，跳到合同跟踪并带合同 id', async () => {
    const r = await U.A.client.ok<any>('/my-todos');
    expect(r.items.map((t: any) => t.type)).toEqual(['FLOW_TASK']);
    expect(r.items[0]).toMatchObject({
      title: '部门审批', overdue: false, target: { tab: 'contract-tracking', id: purchaseId, params: { contract_type: 'PURCHASE' } },
    });
    expect(r.items[0].mobile_path).toMatch(/^#\/task\/\d+$/);
    expect(r).toMatchObject({ total: 1, overdue: 0, by_type: { FLOW_TASK: { count: 1, overdue: 0 } } });
  });

  it('运维工程师：计划按医院汇总、待院方确认、安装验收、维修（按数据范围）；已超时排在最前', async () => {
    const r = await U.E.client.ok<any>('/my-todos');
    const of = (type: string) => r.items.filter((t: any) => t.type === type);

    const plans = of('PLAN');
    expect(plans).toHaveLength(2);
    const p1 = plans.find((p: any) => p.id === t1);
    expect(p1).toMatchObject({ count: 2, overdue: true, sla: 'OVERDUE', due_at: yesterday, subtitle: '待办一院', target: { tab: 'maintenance', id: t1, params: { view: 'PLANS' } } });
    expect(p1.title).toContain('1 项已逾期');
    expect(plans.find((p: any) => p.id === t2)).toMatchObject({ count: 1, overdue: false, subtitle: '待办二院' });

    const confirms = of('SITE_CONFIRM');
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({ id: t1, count: 2, target: { tab: 'maintenance', id: t1, params: { view: 'RECORDS' } } });
    expect(confirms[0].mobile_path).toMatch(/^#\/confirm-batch\?ids=\d+,\d+$/);

    expect(of('ACCEPTANCE').map((a: any) => a.subtitle)).toEqual(['YS-WP6-1 待办一院']);
    // 维修：只看得到数据范围内（一院）的待接单
    const repairs = of('REPAIR');
    expect(repairs).toHaveLength(1);
    expect(repairs[0].subtitle).toContain('待办一院');
    expect(repairs[0].target.tab).toBe('repairs');

    // 不是驻场：没有 SPD 核查；不是审批人：没有合同待办
    expect(of('SPD_CHECK')).toHaveLength(0);
    expect(of('FLOW_TASK')).toHaveLength(0);

    // 已超时在最前
    expect(r.items[0]).toMatchObject({ type: 'PLAN', overdue: true });
    expect(r.overdue).toBe(r.items.filter((t: any) => t.overdue).length);
  });

  it('异常：派给我的未关闭异常，逾期的标为已超时；关闭后消失', async () => {
    const issue = await admin.ok<any>('/site-issues', {
      method: 'POST', body: { terminal_customer_id: t1, severity: 'HIGH', description: '柜门无法关闭', owner_id: U.E.id, due_date: yesterday },
    });
    const r = await U.E.client.ok<any>('/my-todos');
    const item = r.items.find((t: any) => t.type === 'SITE_ISSUE');
    expect(item).toMatchObject({ id: issue.id, overdue: true, urgent: true, due_at: yesterday, target: { tab: 'site-issues', id: issue.id } });
    expect(item.title).toContain('柜门无法关闭');
    // 别人看不到
    expect((await U.E2.client.ok<any>('/my-todos')).items.some((t: any) => t.type === 'SITE_ISSUE')).toBe(false);

    await U.E.client.ok(`/site-issues/${issue.id}/close`, { method: 'POST', body: { verify_result: '已更换门锁' } });
    expect((await U.E.client.ok<any>('/my-todos')).items.some((t: any) => t.type === 'SITE_ISSUE')).toBe(false);
  });

  it('驻场：本院 SPD 核查；本院的巡查计划（不论派给谁）按医院汇总，别的医院的看不到', async () => {
    const r = await U.S.client.ok<any>('/my-todos');
    const spd = r.items.filter((t: any) => t.type === 'SPD_CHECK');
    expect(spd).toHaveLength(1);
    expect(spd[0]).toMatchObject({ title: 'SPD 核查 · 2026-09', subtitle: '待办一院', target: { tab: 'spd-checks' } });
    expect(spd[0].mobile_path).toBe(`#/spd-check/${spd[0].id}`);
    // 一院：派给 E 的 2 项（1 项逾期）+ 派给 S 的 1 项；二院不是 S 驻场的医院
    const plans = r.items.filter((t: any) => t.type === 'PLAN');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ id: t1, count: 3, overdue: true, subtitle: '待办一院', mobile_path: '#/plans' });
    // 默认不需要院方确认：没有待院方确认的待办
    expect(r.items.some((t: any) => t.type === 'SITE_CONFIRM')).toBe(false);
    // 其他工程师不是驻场，看不到
    expect((await U.E2.client.ok<any>('/my-todos')).items.some((t: any) => t.type === 'SPD_CHECK')).toBe(false);
  });

  it('手机首页复用同一汇总：原有字段不变，计划、待院方确认、验收、SPD 也作为待办列出', async () => {
    const home = await U.E.client.ok<any>('/mobile/home');
    for (const key of ['todos', 'todo_count', 'stuck_contracts', 'money_due', 'device_due', 'unread', 'shortcuts']) expect(home).toHaveProperty(key);
    expect(Object.keys(home.todos).sort()).toEqual(['other', 'overdue', 'today']);
    const items = all(home);
    expect(home.todo_count).toBe(items.length);
    const desk = await U.E.client.ok<any>('/my-todos');
    expect(items.length).toBe(desk.total);
    for (const t of items) {
      expect(t).toEqual(expect.objectContaining({ kind: expect.any(String), id: expect.any(Number), title: expect.any(String), sub: expect.any(String), sla: expect.any(String), link_path: expect.any(String), urgent: expect.any(Boolean) }));
    }
    const kinds = new Set(items.map((t: any) => t.kind));
    for (const k of ['PLAN', 'SITE_CONFIRM', 'ACCEPTANCE', 'REPAIR']) expect(kinds.has(k)).toBe(true);
    // 逾期计划在“已超时”分组，链接到手机计划页
    expect(home.todos.overdue.find((t: any) => t.kind === 'PLAN')).toMatchObject({ id: t1, link_path: '#/plans', count: 2 });

    const homeS = await U.S.client.ok<any>('/mobile/home');
    expect(all(homeS).filter((t: any) => t.kind === 'SPD_CHECK')).toHaveLength(1);
    const homeA = await U.A.client.ok<any>('/mobile/home');
    expect(all(homeA).map((t: any) => t.kind)).toEqual(['FLOW_TASK']);
  });
});
