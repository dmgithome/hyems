import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import {
  atFactoryNow,
  awayForRepairOn,
  DEPOT_EXEMPT_REASON,
  depotWindowOf,
  overduePlanStatus,
  PLAN_STATUS_LABELS,
  planEligibility,
} from '../shared/domain/siteOps';
import { assessCustomer, coverageOf, monthlyMetrics, type AssessmentFacts, type MonthlyInput } from '../shared/domain/assessment';
import { ApiClient } from './helpers/client';

// 维修与联动（WP5）：返厂期间不派巡查计划、到期计划记“返厂免检”且考核 / 月报不算漏检、送回后下一周期恢复；
// 返厂工单不能走旧“直接完成”；电脑端报修不填客户 / 医院时由设备销售合同带出、工单号由后端生成
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let uploadDir = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const [ty, tm] = today.slice(0, 7).split('-').map(Number);
const monthAfter = (n: number) => {
  const t = ty * 12 + (tm - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const nextMonth = monthAfter(1);
const bj = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);

const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; client: ApiClient }> = {};
let mobileSeq = 0;
let rootDeptId = 0;
let customerId = 0;
let terminalId = 0;
let locationId = 0;
let productId = 0;
let salesId = 0;

async function createUser(key: string, roles: string[]) {
  const mobile = `134${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', { method: 'POST', body: { display_name: `维修${key}`, mobile, department_id: rootDeptId, roles } });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

/** 直接造一台已售出的设备（库存走法在 S5 测试覆盖）；inUse 时已在医院投用 40 天 */
const makeDevice = (inUse: boolean) => {
  const sn = `SN-WP5-${randomUUID().slice(0, 8)}`;
  rawDb.prepare(`INSERT INTO devices (serial_number, product_model_id, model_name, status_id, status_name, operation_status, site_location_id, commissioned_at, sales_contract_id) VALUES (?, ?, '高值柜', 'SOLD', '已售出', ?, ?, ?, ?)`)
    .run(sn, productId, inUse ? 'IN_USE' : null, inUse ? locationId : null, inUse ? addDays(today, -40) : null, salesId);
  return sn;
};
const device = (sn: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
const ticket = (id: number) => rawDb.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(id) as any;
const monthlyPlans = (sn: string) => rawDb.prepare(`SELECT * FROM maintenance_plans WHERE kind = 'MONTHLY' AND device_id = ? ORDER BY period`).all(device(sn).id) as any[];
const createRepair = (body: Record<string, unknown>) => admin.ok<{ id: number; ticket_no: string }>('/repairs', { method: 'POST', body: { issue: '无法开机', problem_category: 'HARDWARE', ...body } });

describe('维修与联动（WP5）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp5-${randomUUID()}.db`);
    uploadDir = path.join(os.tmpdir(), `ems-wp5-uploads-${randomUUID()}`);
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
    await createUser('E', ['ENGINEER']);
    await createUser('L', ['ENGINEER']);
    await admin.ok('/notify-settings', { method: 'PUT', body: { ops_lead_user_id: U.L.id } });
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-WP5', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '医院-WP5' } })).id;
    await admin.ok(`/site-profiles/${terminalId}`, { method: 'PUT', body: { hospital_owner_name: '王主任', hospital_owner_phone: '13900000501', engineer_id: U.E.id } });
    locationId = (await admin.ok<any>('/site-locations', { method: 'POST', body: { terminal_customer_id: terminalId, campus: '本部', building_floor: '2F', dept_name: '手术室', dept_type: 'OR', spot: '护士站' } })).id;
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP5-GZ-${randomUUID().slice(0, 4)}`, model_name: '高值柜', bom: [], standard_price: 1000 } })).id;
    await admin.ok(`/products/${productId}/device-category`, { method: 'PUT', body: { device_category: 'GZ' } });
    salesId = (await admin.ok<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: {
        contract_no: `SO-WP5-${randomUUID().slice(0, 6)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: 'WP5 项目',
        total_amount: 1000, signed_date: today, warranty_start_date: today, warranty_end_date: addDays(today, 365), lines: [{ product_model_id: productId, quantity: 5, unit_price: 200 }],
      },
    })).id;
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

  it('规则（纯函数）：返厂期间、计划资格、到期状态、覆盖口径', () => {
    // 创建即返厂：报修日起；中途改返厂：取回日起；关闭日止；取消、现场维修、已登记去向后重新打开的不算
    expect(depotWindowOf({ repair_mode: 'DEPOT', status_id: 'PROCESSING', reported_day: '2026-11-03' })).toEqual({ from: '2026-11-03', to: null });
    expect(depotWindowOf({ repair_mode: 'DEPOT', status_id: 'COMPLETED', depot_pickup_at: '2026-11-05', reported_day: '2026-11-03', closed_day: '2026-11-20' })).toEqual({ from: '2026-11-05', to: '2026-11-20' });
    expect(depotWindowOf({ repair_mode: 'DEPOT', status_id: 'CANCELLED', reported_day: '2026-11-03' })).toBeNull();
    expect(depotWindowOf({ repair_mode: 'ONSITE', status_id: 'PROCESSING', reported_day: '2026-11-03' })).toBeNull();
    expect(depotWindowOf({ repair_mode: 'DEPOT', status_id: 'PROCESSING', depot_destination: 'BACK_TO_SITE', reported_day: '2026-11-03' })).toBeNull();
    const w = [{ from: '2026-11-05', to: '2026-11-20' }];
    expect([awayForRepairOn('2026-11-04', w), awayForRepairOn('2026-11-05', w), awayForRepairOn('2026-11-20', w), awayForRepairOn('2026-11-21', w)]).toEqual([false, true, true, false]);
    expect(atFactoryNow('REPAIR', [], '2026-11-30')).toBe(true);
    expect(atFactoryNow('SOLD', w, '2026-11-30')).toBe(false);

    expect(planEligibility('IN_USE', false)).toBe('PENDING');
    expect(planEligibility('TRIAL', true)).toBe('EXEMPT');
    expect(planEligibility('SUSPENDED', true)).toBeNull();
    expect(overduePlanStatus('MONTHLY', true)).toBe('EXEMPT');
    expect(overduePlanStatus('MONTHLY', false)).toBe('OVERDUE');
    expect(overduePlanStatus('SPECIAL', true)).toBe('OVERDUE');
    expect(PLAN_STATUS_LABELS.EXEMPT).toBe('返厂免检');

    // 免检且没做的不算应做；免检但送回后做了的照常计入
    expect(coverageOf([1, 2, 3, 4], [1, 3], [2, 3])).toEqual({ required: 3, done: 2, exempted: 1 });
    const base: MonthlyInput = {
      month: '2026-12', quarter_end: true, in_use_ids: [1, 2, 3], reagent_in_use_ids: [3],
      records: [{ device_id: 1, kind: 'MONTHLY', confirmed: true, complete: true }], quarter_records: [{ device_id: 1, kind: 'QUARTERLY' }],
      issues_due: [], tickets: [], tickets_30d: [], exams: [], new_staff: [], spd: [],
    };
    expect(monthlyMetrics(base)[0]).toMatchObject({ numerator: 1, denominator: 3 });
    const withExempt = monthlyMetrics({ ...base, exempt: [{ device_id: 2, kind: 'MONTHLY' }, { device_id: 3, kind: 'MONTHLY' }, { device_id: 2, kind: 'QUARTERLY' }, { device_id: 3, kind: 'SENSOR' }] });
    expect(withExempt[0]).toMatchObject({ numerator: 1, denominator: 1, value: 1 });
    expect(withExempt[1]).toMatchObject({ numerator: 1, denominator: 2 });
    expect(withExempt[7]).toMatchObject({ denominator: 0, value: null });

    // 考核看板第 33、36 项：免检设备不算未巡查
    const facts: AssessmentFacts = {
      profile: null, devices: [{ id: 1, sn: 'A', category: 'GZ', dept_type: 'OR' }, { id: 2, sn: 'B', category: 'GZ', dept_type: 'OR' }],
      self_check_uploaded: false, latest_monthly: { month: '2026-11', inspected_ids: [1], op_card_ng_ids: [], exempt_ids: [2] }, months: ['2026-11'], spd: [],
      coverage: [{ month: '2026-11', in_use: 1, inspected: 1, all_confirmed: true, exempt: 1 }], has_inspection: true, emergency_plan_uploaded: true, overdue_open_tickets: 0,
      training: { has_training: false, uncovered_depts: [], new_staff_total: 0, new_staff_passed: 0 },
    };
    const cells = assessCustomer(facts);
    expect(cells.find((c) => c.item === 33)?.status).toBe('OK');
    expect(cells.find((c) => c.item === 36)?.status).toBe('OK');
    const gap = assessCustomer({ ...facts, latest_monthly: { ...facts.latest_monthly!, exempt_ids: [] }, coverage: [{ month: '2026-11', in_use: 3, inspected: 1, all_confirmed: true, exempt: 1 }] });
    expect(gap.find((c) => c.item === 33)?.missing).toEqual(['B 2026-11 未巡查']);
    expect(gap.find((c) => c.item === 36)?.missing).toEqual(['2026-11 覆盖 1/3（另有 1 台返厂免检不计）']);
  });

  it('电脑端报修：不填客户 / 医院由设备销售合同带出，工单号后端生成（BX-），维修方式按所选', async () => {
    const sn = makeDevice(false);
    const created = await createRepair({ deviceSn: sn, repair_mode: 'ONSITE' });
    expect(created.ticket_no).toMatch(/^BX-\d{8}-\d{3}$/);
    expect(ticket(created.id)).toMatchObject({ customer_id: customerId, terminal_customer_id: terminalId, terminal_customer_name: '医院-WP5', repair_mode: 'ONSITE', source: 'PC' });
    // 现场维修不改库存状态
    expect(device(sn).status_id).toBe('SOLD');
    // 选了别的客户而医院不属于它：拒绝
    const other = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-WP5-别家', type_code: 'CUSTOMER' } })).id;
    expect((await admin.call('/repairs', { method: 'POST', body: { deviceSn: makeDevice(false), issue: 'x', problem_category: 'HARDWARE', customerId: other } })).status).toBe(400);
  });

  it('旧“直接完成”拒绝创建时即选返厂的工单（三个入口都拦），只能“返厂完成”登记去向；现场维修仍可直接完成', async () => {
    const sn = makeDevice(false);
    const r = await createRepair({ deviceSn: sn, repair_mode: 'DEPOT' });
    expect(ticket(r.id)).toMatchObject({ repair_mode: 'DEPOT', depot_pickup_at: today, depot_prev_status: 'SOLD' });
    expect(device(sn).status_id).toBe('REPAIR');
    await admin.ok(`/repairs/${r.id}/accept`, { method: 'POST', body: {} });

    const direct = await admin.call(`/repairs/${r.id}/complete`, { method: 'POST', body: { result_notes: '修好', problem_category: 'HARDWARE' } });
    expect(direct.status).toBe(409);
    expect(direct.data.error).toContain('返厂完成');
    expect((await admin.call(`/repairs/${r.id}/status`, { method: 'PUT', body: { status: '已完成', result_notes: '修好' } })).status).toBe(409);
    expect((await admin.call(`/repairs/${r.id}`, { method: 'PUT', body: { status_name: '已完成', result_notes: '修好' } })).status).toBe(409);
    expect(ticket(r.id).status_id).toBe('PROCESSING');
    expect(device(sn).status_id).toBe('REPAIR');

    const done = await admin.ok<any>(`/repairs/${r.id}/depot-complete`, { method: 'POST', body: { destination: 'BACK_TO_SITE', result_notes: '更换主板后送回' } });
    expect(done).toMatchObject({ status_id: 'COMPLETED', depot_destination: 'BACK_TO_SITE' });
    expect(device(sn).status_id).toBe('SOLD');

    // 重新打开返厂工单须说明是否再次返厂
    const ask = await admin.call(`/repairs/${r.id}/reopen`, { method: 'POST', body: { reason: '问题复现' } });
    expect(ask.status).toBe(400);
    expect(ask.data.error).toContain('是否再次返厂');
    // 再次返厂：从今天起算返厂期间（去向清空、设备进维修区），直接完成照样拒绝，仍经“返厂完成”关闭
    await admin.ok(`/repairs/${r.id}/reopen`, { method: 'POST', body: { reason: '问题复现', back_to_factory: true } });
    expect(ticket(r.id)).toMatchObject({ status_id: 'PROCESSING', repair_mode: 'DEPOT', depot_destination: null, depot_pickup_at: today, depot_prev_status: 'SOLD' });
    expect(device(sn).status_id).toBe('REPAIR');
    expect(depotWindowOf({ ...ticket(r.id), reported_day: today })).toEqual({ from: today, to: null });
    expect((await admin.call(`/repairs/${r.id}/complete`, { method: 'POST', body: { result_notes: '再修' } })).status).toBe(409);
    await admin.ok(`/repairs/${r.id}/depot-complete`, { method: 'POST', body: { destination: 'BACK_TO_SITE', result_notes: '二次返修后送回' } });
    expect(device(sn).status_id).toBe('SOLD');
    // 未再返厂：改为现场维修，设备留在医院
    await admin.ok(`/repairs/${r.id}/reopen`, { method: 'POST', body: { reason: '偶发报警', back_to_factory: false } });
    expect(ticket(r.id)).toMatchObject({ status_id: 'PROCESSING', repair_mode: 'ONSITE' });
    expect(device(sn).status_id).toBe('SOLD');

    // 现场维修：直接完成照常可用（手机端“直接完成”）
    const onsite = await createRepair({ deviceSn: makeDevice(false), repair_mode: 'ONSITE' });
    await admin.ok(`/repairs/${onsite.id}/accept`, { method: 'POST', body: {} });
    expect((await admin.ok<any>(`/repairs/${onsite.id}/complete`, { method: 'POST', body: { result_notes: '远程重启后正常' } })).status_id).toBe('COMPLETED');
  });

  it('返厂期间：不派新计划（本周期记返厂免检）、到期的未完成计划记返厂免检不算逾期、批量完成跳过；考核与月报不算漏检；送回后下一周期恢复', async () => {
    const X = makeDevice(true); // 生成前已返厂
    const Y = makeDevice(true); // 对照：一直在医院
    const Z = makeDevice(true); // 生成后才返厂
    const rx = await createRepair({ deviceSn: X, repair_mode: 'DEPOT' });
    expect(device(X).status_id).toBe('REPAIR');

    const gen = backend.siteServices.maintenance.generatePlans(bj(`${nextMonth}-02`, '09:00'));
    expect(gen.exempted).toBeGreaterThanOrEqual(1);
    expect(monthlyPlans(X)).toEqual([expect.objectContaining({ period: nextMonth, status: 'EXEMPT', cancel_reason: DEPOT_EXEMPT_REASON, engineer_id: U.E.id })]);
    expect(monthlyPlans(Y)[0]).toMatchObject({ period: nextMonth, status: 'PENDING' });
    expect(monthlyPlans(Z)[0]).toMatchObject({ period: nextMonth, status: 'PENDING' });
    // 免检计划不在待办里
    expect((await U.E.client.ok<any[]>('/maintenance-plans?mine=1&status=OPEN')).some((p) => p.device_sn === X)).toBe(false);
    expect((await U.E.client.ok<any[]>('/maintenance-plans?status=EXEMPT')).map((p) => p.device_sn)).toContain(X);

    // Z 现场改返厂：计划仍待执行（送回早的话还能做），列表标出返厂中；批量完成跳过
    const rz = await createRepair({ deviceSn: Z, repair_mode: 'ONSITE' });
    await admin.ok(`/repairs/${rz.id}/set-mode`, { method: 'POST', body: { mode: 'DEPOT', reason: '主板返厂', pickup_at: today } });
    const zPlan = monthlyPlans(Z)[0];
    expect((await U.E.client.ok<any[]>('/maintenance-plans?mine=1&status=OPEN')).find((p) => p.id === zPlan.id)?.device_status_id).toBe('REPAIR');
    const batch = await U.E.client.ok<any>('/inspection-records/batch-complete', { method: 'POST', body: { plan_ids: [zPlan.id] } });
    expect(batch.completed).toHaveLength(0);
    expect(batch.skipped[0].reason).toContain('返厂维修中');

    // 截止日已过：Z 截止日在返厂 → 返厂免检、不发逾期提醒；Y → 逾期
    const overdueBefore = Number((rawDb.prepare(`SELECT COUNT(*) AS n FROM domain_events WHERE event_type = 'PLAN_OVERDUE' AND biz_id = ?`).get(zPlan.id) as any).n);
    const rem = backend.siteServices.maintenance.runPlanReminders(bj(`${nextMonth}-28`, '09:00'));
    expect(rem.exempted).toBeGreaterThanOrEqual(1);
    expect(monthlyPlans(Z)[0]).toMatchObject({ status: 'EXEMPT', cancel_reason: DEPOT_EXEMPT_REASON });
    expect(monthlyPlans(Y)[0].status).toBe('OVERDUE');
    expect(Number((rawDb.prepare(`SELECT COUNT(*) AS n FROM domain_events WHERE event_type = 'PLAN_OVERDUE' AND biz_id = ?`).get(zPlan.id) as any).n)).toBe(overdueBefore);

    // Y 当月巡查过；X、Z 免检：考核看板第 33、36 项不算缺口，月报覆盖率分母不含 X、Z
    const yId = device(Y).id;
    rawDb.prepare(`INSERT INTO inspection_records (record_no, kind, plan_id, device_id, terminal_customer_id, engineer_id, started_at, submitted_at, outcome, items_snapshot_json, status)
      VALUES (?, 'MONTHLY', ?, ?, ?, ?, ?, ?, 'ALL_OK', '[]', 'CONFIRMED')`).run(`XC-WP5-${randomUUID().slice(0, 6)}`, monthlyPlans(Y)[0].id, yId, terminalId, U.E.id, `${nextMonth}-05T01:00:00.000Z`, `${nextMonth}-05T02:00:00.000Z`);
    const board = await admin.ok<any>(`/assessment/board?from=${nextMonth}&to=${nextMonth}&terminal_customer_id=${terminalId}`);
    const cell = (no: number) => board.rows[0].cells.find((c: any) => c.item === no);
    expect(cell(36)).toMatchObject({ status: 'OK', missing: [] });
    expect(cell(33)).toMatchObject({ status: 'OK', missing: [] });
    const report = await admin.ok<any>(`/monthly-reports/${nextMonth}/regenerate`, { method: 'POST', body: {} });
    expect(report.metrics[0]).toMatchObject({ no: 1, numerator: 1, denominator: 1 });

    // 送回：X 返厂完成送回原医院；当期不补派计划，下一周期照常生成
    await admin.ok(`/repairs/${rx.id}/depot-complete`, { method: 'POST', body: { destination: 'BACK_TO_SITE', result_notes: '修复送回' } });
    expect(device(X)).toMatchObject({ status_id: 'SOLD', operation_status: 'IN_USE' });
    expect(backend.siteServices.maintenance.generatePlans(bj(`${nextMonth}-03`, '09:00')).created).toBe(0);
    expect(monthlyPlans(X)).toHaveLength(1);
    const later = monthAfter(2);
    backend.siteServices.maintenance.generatePlans(bj(`${later}-02`, '09:00'));
    expect(monthlyPlans(X).at(-1)).toMatchObject({ period: later, status: 'PENDING', cancel_reason: null });
    // Z 仍在返厂：下一周期继续免检
    expect(monthlyPlans(Z).at(-1)).toMatchObject({ period: later, status: 'EXEMPT' });
  });
});
