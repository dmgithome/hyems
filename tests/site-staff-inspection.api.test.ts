import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { canExecutePlan, isMyPlan, planExecutor, staffTerminalIds } from '../shared/domain/siteOps';
import { ApiClient } from './helpers/client';

// 巡查养护由驻场完成：默认不需要院方确认（提交 / 一键完成即完成）；计划驻场优先派单（驻场 → 默认工程师 → 运维负责人）；
// 本院驻场都可以执行、改派本院计划，不能动别院的；“我的计划” / 我的待办含驻场医院的计划；
// 已有数据库：内置“项目驻场”角色补上 site.inspect，旧默认写入的 BATCH 改为 NONE（管理员选过的不变）
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let uploadDir = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const thisMonth = today.slice(0, 7);
const [ty, tm] = thisMonth.split('-').map(Number);
const nextMonth = tm === 12 ? `${ty + 1}-01` : `${ty}-${String(tm + 1).padStart(2, '0')}`;
const bj = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);

const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; client: ApiClient }> = {};
let mobileSeq = 0;
let rootDeptId = 0;
let customerId = 0;
let productId = 0;
const hospitals: Record<string, { id: number; location: number }> = {};
let planSeq = 0;

async function createUser(key: string, roles: string[]) {
  const mobile = `136${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', { method: 'POST', body: { display_name: `驻场测试${key}`, mobile, department_id: rootDeptId, roles } });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

async function createHospital(key: string, profile: Record<string, unknown> | null) {
  const id = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: `驻场医院-${key}` } })).id;
  if (profile) await admin.ok(`/site-profiles/${id}`, { method: 'PUT', body: profile });
  const location = (await admin.ok<any>('/site-locations', { method: 'POST', body: { terminal_customer_id: id, campus: '本部', building_floor: '2F', dept_name: `${key}科`, dept_type: 'OR', spot: '护士站' } })).id;
  hospitals[key] = { id, location };
}

/** 直接造一台在医院使用中的设备 */
const makeDevice = (hospital: string) => {
  const sn = `SN-STAFF-${randomUUID().slice(0, 8)}`;
  rawDb.prepare(`INSERT INTO devices (serial_number, product_model_id, model_name, status_id, status_name, operation_status, site_location_id, commissioned_at) VALUES (?, ?, '高值柜', 'SOLD', '已售', 'IN_USE', ?, ?)`)
    .run(sn, productId, hospitals[hospital].location, addDays(today, -40));
  return Number((rawDb.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any).id);
};
const makePlan = (deviceId: number, engineer: string, hospital: string, kind = 'MONTHLY') => {
  const no = `JH-STAFF-${String(++planSeq).padStart(4, '0')}`;
  rawDb.prepare(`INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`)
    .run(no, deviceId, hospitals[hospital].id, kind, `${thisMonth}-${no}`, today, addDays(today, 10), U[engineer].id, new Date().toISOString());
  return Number((rawDb.prepare('SELECT id FROM maintenance_plans WHERE plan_no = ?').get(no) as any).id);
};
const plan = (id: number) => rawDb.prepare('SELECT * FROM maintenance_plans WHERE id = ?').get(id) as any;
const rec = (id: number) => rawDb.prepare('SELECT * FROM inspection_records WHERE id = ?').get(id) as any;
const confirmRows = (recordId: number) => rawDb.prepare(`SELECT * FROM site_confirmations WHERE biz_type = 'INSPECTION' AND biz_id = ? ORDER BY id`).all(recordId) as any[];
const events = (type: string) => rawDb.prepare('SELECT * FROM domain_events WHERE event_type = ? ORDER BY id').all(type) as any[];
const batchComplete = (client: ApiClient, planIds: number[]) =>
  client.ok<{ completed: any[]; skipped: any[]; confirm_mode: string }>('/inspection-records/batch-complete', { method: 'POST', body: { plan_ids: planIds } });

describe('巡查养护由驻场完成（默认不需要院方确认、驻场优先派单、本院驻场可执行）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-staff-${randomUUID()}.db`);
    uploadDir = path.join(os.tmpdir(), `ems-staff-uploads-${randomUUID()}`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = uploadDir;

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-驻场', type_code: 'CUSTOMER' } })).id;
    await createUser('E', ['ENGINEER']);
    await createUser('L', ['ENGINEER']);
    await createUser('S1', ['SITE_STAFF']);
    await createUser('S2', ['SITE_STAFF']);
    await admin.ok('/notify-settings', { method: 'PUT', body: { ops_lead_user_id: U.L.id } });
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `STAFF-GZ-${randomUUID().slice(0, 4)}`, model_name: '高值柜', bom: [], standard_price: 1000 } })).id;
    await admin.ok(`/products/${productId}/device-category`, { method: 'PUT', body: { device_category: 'GZ' } });
    // 甲：有两位驻场；乙：只有默认工程师；丙：都没有（档案只填了责任人）
    await createHospital('甲', { hospital_owner_name: '甲主任', hospital_owner_phone: '13900000601', engineer_id: U.E.id, site_staff_ids: [U.S1.id, U.S2.id] });
    await createHospital('乙', { hospital_owner_name: '乙主任', hospital_owner_phone: '13900000602', engineer_id: U.E.id });
    await createHospital('丙', { hospital_owner_name: '丙主任', hospital_owner_phone: '13900000603' });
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
      try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('项目驻场角色有巡查养护权限；默认不需要院方确认', async () => {
    expect((await U.S1.client.ok<any>('/auth/me')).permissions).toContain('site.inspect');
    const setting = await U.S1.client.ok<any>('/system-settings/inspection-confirm-mode');
    expect(setting).toMatchObject({ value: 'NONE', updated_at: null });
    expect(setting.label).toContain('不需要院方确认');
  });

  it('计划生成：驻场优先（第一位），没有驻场时默认工程师，都没有时运维负责人并只为该院提醒补档案', async () => {
    const dJia = makeDevice('甲');
    const dYi = makeDevice('乙');
    const dBing = makeDevice('丙');
    const incomplete = events('SITE_PROFILE_INCOMPLETE').length;
    const gen = backend.siteServices.maintenance.generatePlans(bj(`${nextMonth}-02`, '09:00'));
    expect(gen.created).toBeGreaterThanOrEqual(3);
    const monthly = (deviceId: number) => rawDb.prepare(`SELECT * FROM maintenance_plans WHERE device_id = ? AND kind = 'MONTHLY' AND period = ?`).get(deviceId, nextMonth) as any;
    expect(monthly(dJia).engineer_id).toBe(U.S1.id);
    expect(monthly(dYi).engineer_id).toBe(U.E.id);
    expect(monthly(dBing).engineer_id).toBe(U.L.id);
    const added = events('SITE_PROFILE_INCOMPLETE').slice(incomplete);
    expect(added.map((e) => e.biz_id)).toEqual([hospitals.丙.id]);
    expect(JSON.parse(added[0].payload_json).gaps).toEqual(['驻场人员或默认运维工程师']);

    // 专项检查同样驻场优先
    const special = await U.S2.client.ok<any>('/maintenance-plans/special', { method: 'POST', body: { device_id: dJia, reason: '科室搬迁后检查' } });
    expect(special.engineer_id).toBe(U.S1.id);
  });

  it('“我的计划”含驻场医院的全部计划；默认工程师只看派给自己的', async () => {
    const pS1 = makePlan(makeDevice('甲'), 'S1', '甲');
    const pE = makePlan(makeDevice('乙'), 'E', '乙');
    const mineS2 = (await U.S2.client.ok<any[]>('/maintenance-plans?mine=1&status=OPEN')).map((p) => p.id);
    expect(mineS2).toContain(pS1);
    expect(mineS2).not.toContain(pE);
    const mineE = (await U.E.client.ok<any[]>('/maintenance-plans?mine=1&status=OPEN')).map((p) => p.id);
    expect(mineE).toContain(pE);
    expect(mineE).not.toContain(pS1);
    // 我的待办：S2 有甲院的巡查计划（今天到期执行的），没有乙院的，也没有待院方确认
    const todos = await U.S2.client.ok<any>('/my-todos');
    const plans = todos.items.filter((t: any) => t.type === 'PLAN');
    expect(plans.map((t: any) => t.id)).toEqual([hospitals.甲.id]);
    expect(plans[0].count).toBeGreaterThanOrEqual(1);
    expect(todos.items.some((t: any) => t.type === 'SITE_CONFIRM')).toBe(false);
    // 手机首页同一汇总
    const home = await U.S2.client.ok<any>('/mobile/home');
    expect([...home.todos.overdue, ...home.todos.today, ...home.todos.other].some((t: any) => t.kind === 'PLAN' && t.id === hospitals.甲.id)).toBe(true);
  });

  it('一键批量完成：驻场可以完成本院（派给其他驻场的）计划，不能完成别院的；默认直接完成并留说明', async () => {
    const p1 = makePlan(makeDevice('甲'), 'S1', '甲');
    const p2 = makePlan(makeDevice('甲'), 'S1', '甲');
    const pYi = makePlan(makeDevice('乙'), 'E', '乙');
    const out = await batchComplete(U.S2.client, [p1, p2, pYi]);
    expect(out.confirm_mode).toBe('NONE');
    expect(out.completed.map((c) => c.plan_id).sort()).toEqual([p1, p2].sort());
    expect(out.skipped).toEqual([expect.objectContaining({ plan_id: pYi, reason: '只有执行人、本院驻场或运维负责人可以执行' })]);
    for (const c of out.completed) {
      expect(rec(c.record_id)).toMatchObject({ status: 'CONFIRMED', engineer_id: U.S2.id, entry_mode: 'BATCH', terminal_customer_id: hospitals.甲.id });
      expect(confirmRows(c.record_id)).toEqual([expect.objectContaining({ mode: 'NONE', status: 'CONFIRMED', closed_note: '按设置无需院方确认' })]);
      expect(plan(c.plan_id)).toMatchObject({ status: 'DONE', record_id: c.record_id });
    }
    expect(plan(pYi).status).toBe('PENDING');
    // 没有待院方确认的记录；列表带出确认方式（电脑端显示“已完成”）
    expect(await U.S2.client.ok<any[]>('/inspection-records?status=PENDING_CONFIRM')).toEqual([]);
    expect((await U.S2.client.ok<any[]>('/inspection-records?mine=1')).find((r) => r.id === out.completed[0].record_id)).toMatchObject({ status: 'CONFIRMED', confirm_mode: 'NONE' });
    // 运维负责人照常可以完成任何医院的计划
    expect((await batchComplete(U.L.client, [pYi])).completed).toHaveLength(1);
  });

  it('逐台扫码：驻场可以开始、填写、提交本院计划（同事开始的也可以提交），提交即完成；别院计划 403；临时巡查不挂别人的计划', async () => {
    const dA = makeDevice('甲');
    const pA = makePlan(dA, 'S2', '甲');
    const dYi = makeDevice('乙');
    const pYi = makePlan(dYi, 'E', '乙');

    expect((await U.S1.client.call('/inspection-records/start', { method: 'POST', body: { plan_id: pYi, device_id: dYi } })).status).toBe(403);
    expect((await U.S1.client.call('/inspection-records/not-found', { method: 'POST', body: { plan_id: pYi, description: '没找到' } })).status).toBe(403);
    // 临时巡查扫到别院设备：不挂到别人的计划，计划仍待执行
    const adhoc = await U.S1.client.ok<any>('/inspection-records/start', { method: 'POST', body: { device_id: dYi, kind: 'MONTHLY' } });
    expect(adhoc).toMatchObject({ status: 'DRAFT', plan_id: null });
    expect(plan(pYi).status).toBe('PENDING');

    // S1 开始派给 S2 的甲院计划；不是驻场的工程师不能填写；S2 提交同事开始的记录
    const draft = await U.S1.client.ok<any>('/inspection-records/start', { method: 'POST', body: { plan_id: pA, device_id: dA } });
    expect(draft).toMatchObject({ status: 'DRAFT', plan_id: pA, engineer_id: U.S1.id });
    expect((await U.E.client.call(`/inspection-records/${draft.id}`, { method: 'PUT', body: { results: [] } })).status).toBe(403);
    expect((await U.E.client.call(`/inspection-records/${draft.id}/submit`, { method: 'POST', body: {} })).status).toBe(403);
    const done = await U.S2.client.ok<any>(`/inspection-records/${draft.id}/submit`, { method: 'POST', body: {} });
    expect(done.status).toBe('CONFIRMED');
    expect(done.confirmations).toEqual([expect.objectContaining({ mode: 'NONE', status: 'CONFIRMED', closed_note: '按设置无需院方确认' })]);
    expect(plan(pA)).toMatchObject({ status: 'DONE', record_id: draft.id });
    // 已完成的不能再发起院方确认
    expect((await U.S1.client.call('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: draft.id, mode: 'SMS' } })).status).toBe(409);
  });

  it('改派、调整日期：本院驻场之间可以改派，别院的不行', async () => {
    const p = makePlan(makeDevice('甲'), 'S1', '甲');
    const pYi = makePlan(makeDevice('乙'), 'E', '乙');
    expect((await U.S2.client.ok<any>(`/maintenance-plans/${p}/reassign`, { method: 'POST', body: { to_user_id: U.S2.id, reason: 'S1 休假' } })).engineer_id).toBe(U.S2.id);
    const denied = await U.S2.client.call(`/maintenance-plans/${pYi}/reassign`, { method: 'POST', body: { to_user_id: U.S2.id, reason: '抢活' } });
    expect(denied.status).toBe(403);
    expect(denied.data.error).toBe('只有执行人、本院驻场或运维负责人可以调整计划');
    const adjust = await U.S1.client.ok<any>('/maintenance-plans/batch-adjust', { method: 'POST', body: { plan_ids: [p, pYi], due_date: addDays(today, 3), reason: '院方要求提前' } });
    expect(adjust.updated).toEqual([p]);
    expect(adjust.skipped).toEqual([expect.objectContaining({ plan_id: pYi, reason: '只有执行人、本院驻场或运维负责人可以调整计划' })]);
  });

  it('管理员改为需要院方确认：之后提交的记录待院方确认，出现在我的待办；再改回不需要', async () => {
    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'BATCH' } });
    const p = makePlan(makeDevice('甲'), 'S1', '甲');
    const out = await batchComplete(U.S1.client, [p]);
    expect(out.confirm_mode).toBe('BATCH');
    expect(rec(out.completed[0].record_id).status).toBe('PENDING_CONFIRM');
    expect((await U.S1.client.ok<any>('/my-todos')).items.filter((t: any) => t.type === 'SITE_CONFIRM').map((t: any) => t.id)).toEqual([hospitals.甲.id]);
    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'NONE' } });
  });

  it('已有数据库：旧默认写入的 BATCH（管理员没改过）启动时改为 NONE；管理员选过的 BATCH 保持', async () => {
    const { initSiteSchema } = await import('../backend/site/schema');
    rawDb.prepare(`UPDATE system_settings SET value = 'BATCH', updated_by = NULL, updated_at = NULL WHERE key = 'inspection_confirm_mode'`).run();
    initSiteSchema(rawDb);
    expect(rawDb.prepare(`SELECT value FROM system_settings WHERE key = 'inspection_confirm_mode'`).get()).toEqual({ value: 'NONE' });

    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'BATCH' } });
    initSiteSchema(rawDb);
    expect((await admin.ok<any>('/system-settings/inspection-confirm-mode')).value).toBe('BATCH');
    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'NONE' } });
  });
});

describe('内置角色迁移：已有库的“项目驻场”补上 site.inspect', () => {
  it('补一次；不覆盖管理员的其他调整；管理员删掉后不再补回', async () => {
    const { seedBuiltinRoles } = await import('../backend/auth/schema');
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE roles (code TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, builtin INTEGER NOT NULL DEFAULT 0, default_scope TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE role_permissions (role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE, permission_code TEXT NOT NULL, PRIMARY KEY (role_code, permission_code));
      CREATE TABLE role_permission_seeds (role_code TEXT NOT NULL, permission_code TEXT NOT NULL, PRIMARY KEY (role_code, permission_code));
    `);
    const perms = () => (db.prepare(`SELECT permission_code FROM role_permissions WHERE role_code = 'SITE_STAFF' ORDER BY permission_code`).all() as any[]).map((r) => r.permission_code);
    seedBuiltinRoles(db);
    expect(perms()).toContain('site.inspect');

    // 旧版本建的库：没有 site.inspect（也没写过种子）；管理员删过 repair.edit、加过 report.view
    db.prepare(`DELETE FROM role_permissions WHERE role_code = 'SITE_STAFF' AND permission_code IN ('site.inspect', 'repair.edit')`).run();
    db.prepare(`DELETE FROM role_permission_seeds WHERE role_code = 'SITE_STAFF' AND permission_code = 'site.inspect'`).run();
    db.prepare(`INSERT INTO role_permissions (role_code, permission_code) VALUES ('SITE_STAFF', 'report.view')`).run();
    seedBuiltinRoles(db);
    expect(perms()).toEqual(['device.view', 'repair.view', 'report.view', 'sales_contract.view', 'site.inspect', 'site.view']);
    seedBuiltinRoles(db);
    expect(perms()).toEqual(['device.view', 'repair.view', 'report.view', 'sales_contract.view', 'site.inspect', 'site.view']);

    // 管理员之后删掉 site.inspect：不再补回
    db.prepare(`DELETE FROM role_permissions WHERE role_code = 'SITE_STAFF' AND permission_code = 'site.inspect'`).run();
    seedBuiltinRoles(db);
    expect(perms()).not.toContain('site.inspect');
    db.close();
  });
});

describe('执行人规则（shared/domain/siteOps）', () => {
  const actor = { id: 7, opsLead: false, staffTerminalIds: [100] };
  it('canExecutePlan / isMyPlan：执行人、本院驻场、运维负责人', () => {
    expect(canExecutePlan({ engineer_id: 7, terminal_customer_id: 200 }, actor)).toBe(true);
    expect(canExecutePlan({ engineer_id: 8, terminal_customer_id: 100 }, actor)).toBe(true);
    expect(canExecutePlan({ engineer_id: 8, terminal_customer_id: 200 }, actor)).toBe(false);
    expect(canExecutePlan({ engineer_id: 8, terminal_customer_id: null }, actor)).toBe(false);
    expect(canExecutePlan({ engineer_id: 8, terminal_customer_id: 200 }, { ...actor, opsLead: true })).toBe(true);
    // 运维负责人的“我的计划”也只有派给自己的和驻场医院的
    expect(isMyPlan({ engineer_id: 8, terminal_customer_id: 200 }, { ...actor, opsLead: true })).toBe(false);
    expect(isMyPlan({ engineer_id: 8, terminal_customer_id: 100 }, actor)).toBe(true);
  });
  it('planExecutor：第一位在职驻场 → 默认工程师 → 运维负责人', () => {
    const active = (id: number) => id !== 3;
    expect(planExecutor({ site_staff_ids: [3, 4], engineer_id: 5 }, active, 9)).toEqual({ executor: 4, source: 'SITE_STAFF' });
    expect(planExecutor({ site_staff_ids: [3], engineer_id: 5 }, active, 9)).toEqual({ executor: 5, source: 'ENGINEER' });
    expect(planExecutor({ site_staff_ids: [], engineer_id: 3 }, active, 9)).toEqual({ executor: 9, source: 'OPS_LEAD' });
    expect(planExecutor(null, active, null)).toEqual({ executor: null, source: 'OPS_LEAD' });
  });
  it('staffTerminalIds：按档案“驻场人员”（JSON 或数组）', () => {
    expect(staffTerminalIds(7, [{ terminal_customer_id: 1, site_staff_ids: '[7,8]' }, { terminal_customer_id: 2, site_staff_ids: [8] }, { terminal_customer_id: 3, site_staff_ids: 'bad' }, { terminal_customer_id: 4, site_staff_ids: [7] }])).toEqual([1, 4]);
  });
});
