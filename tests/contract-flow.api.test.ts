import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { addWorkHours, DEFAULT_WORK_CALENDAR, localDate } from '../shared/domain/workCalendar';
import { ApiClient, TINY_PNG_BASE64 } from './helpers/client';

// 合同流程（S2）API 测试：登录模式下按角色走完审批、办理、自动环节与各类逆向、不卡壳场景
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const yesterday = localDate(Date.now() - 86_400_000);
const nextYear = localDate(Date.now() + 365 * 86_400_000);
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; name: string; mobile: string; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let productId = 0;
let mobileSeq = 0;

async function createUser(key: string, roles: string[], extra: Record<string, unknown> = {}) {
  const mobile = `137${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, ...extra },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, name: `用户${key}`, mobile, client };
  return U[key];
}

const step = (over: Record<string, unknown>) => ({
  handler_type: 'USERS', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over,
});

async function configurePurchaseFlow(extraSettings: Record<string, unknown> = {}) {
  await admin.ok('/contract-flows/config/PURCHASE', {
    method: 'PUT',
    body: {
      steps: [
        step({ name: '部门负责人审批', kind: 'APPROVE', handler_type: 'SUBMITTER_MANAGER', time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'FORWARD', forward_to_type: 'HANDLER_MANAGER', forward_after_work_hours: 7.5 }),
        step({ name: '财务审核', kind: 'APPROVE', handler_user_ids: [U.F.id], time_limit: 1, time_unit: 'WORK_DAY' }),
        step({ name: '总经理审批', kind: 'APPROVE', handler_user_ids: [U.GM.id], time_limit: 1, time_unit: 'WORK_DAY' }),
        step({ name: '用印', kind: 'HANDLE', handler_user_ids: [U.S.id], time_limit: 4, time_unit: 'WORK_HOUR' }),
        step({ name: '寄出并跟进供应商签回', kind: 'HANDLE', handler_type: 'OWNER', time_limit: 5, time_unit: 'WORK_DAY' }),
        step({ name: '全部入库', kind: 'AUTO', handler_user_ids: [U.W.id], auto_condition: 'INBOUND_ALL', time_unit: 'CONTRACT_DATE', due_date_field: 'delivery_deadline' }),
        step({ name: '收票', kind: 'AUTO', handler_user_ids: [U.F.id], auto_condition: 'INVOICE_ALL', time_limit: 10, time_unit: 'WORK_DAY' }),
        step({ name: '付款（质保金除外）', kind: 'AUTO', handler_type: 'OWNER', auto_condition: 'PAID_RATIO', auto_condition_param: '95' }),
        step({ name: '质保期', kind: 'AUTO', handler_type: 'OWNER', auto_condition: 'DATE_REACHED', auto_condition_param: 'warranty_end_date' }),
        step({ name: '质保金支付', kind: 'AUTO', handler_user_ids: [U.F.id], auto_condition: 'PAID_RATIO', auto_condition_param: '100', time_limit: 30, time_unit: 'NATURAL_DAY' }),
        step({ name: '归档', kind: 'HANDLE', handler_type: 'OWNER', time_limit: 5, time_unit: 'WORK_DAY' }),
      ],
      settings: { change_step_seqs: 'ALL', ...extraSettings },
    },
  });
}

async function newContract(client: ApiClient, opts: { qty?: number; price?: number; warranty_end_date?: string } = {}) {
  const qty = opts.qty ?? 2;
  const price = opts.price ?? 500;
  return client.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: {
      contract_no: `PO-FLOW-${randomUUID().slice(0, 8)}`,
      supplier_id: supplierId,
      total_amount: qty * price,
      created_at: today,
      delivery_deadline: nextYear,
      warranty_end_date: opts.warranty_end_date ?? nextYear,
      lines: [{ product_model_id: productId, quantity: qty, unit_price: price }],
    },
  });
}

const pendingTasks = (contractId: number) =>
  rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_type = 'PURCHASE' AND contract_id = ? AND status = 'PENDING' ORDER BY id`).all(contractId) as any[];
const pendingOf = (contractId: number, userKey: string) => pendingTasks(contractId).find((t) => t.handler_id === U[userKey].id);
const auditStatus = (contractId: number) => (rawDb.prepare('SELECT audit_status FROM purchase_contracts WHERE id = ?').get(contractId) as any).audit_status;
const flowRow = (contractId: number) => rawDb.prepare(`SELECT * FROM contract_flows WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(contractId) as any;
const events = (type: string, contractId?: number) =>
  rawDb.prepare(`SELECT * FROM domain_events WHERE event_type = ? ${contractId ? 'AND biz_id = ?' : ''} ORDER BY id`).all(...(contractId ? [type, contractId] : [type])) as any[];
const lines = (contractId: number) => rawDb.prepare('SELECT * FROM purchase_contract_lines WHERE contract_id = ?').all(contractId) as any[];

async function act(userKey: string, taskId: number, action: string, body: Record<string, unknown> = {}) {
  return U[userKey].client.ok(`/flow-tasks/${taskId}/${action}`, { method: 'POST', body });
}

async function approveThrough(contractId: number, keys: string[]) {
  for (const key of keys) {
    const task = pendingOf(contractId, key);
    expect(task, `${key} 应有待办`).toBeTruthy();
    await act(key, task.id, 'approve', { comment: `${key} 同意` });
  }
}

async function inbound(contractId: number, count: number) {
  const line = lines(contractId)[0];
  await U.W.client.ok(`/purchase-contracts/${contractId}/inbound`, {
    method: 'POST',
    body: { contract_line_id: line.id, warehouse: '主仓', serial_numbers: Array.from({ length: count }, () => `SN-F-${randomUUID().slice(0, 8)}`) },
  });
}

describe('合同流程（S2）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-flow-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-flow-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-流程', type_code: 'SUPPLIER' } })).id;
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `FLOW-${randomUUID().slice(0, 6)}`, model_name: '流程测试型号', bom: [], standard_price: 500 } })).id;

    await createUser('GM', ['DEPT_HEAD']);
    await createUser('M', ['DEPT_HEAD'], { manager_id: U.GM.id });
    await createUser('O', ['CONTRACT_OWNER'], { manager_id: U.M.id });
    await createUser('O2', ['CONTRACT_OWNER']);
    await createUser('F', ['FINANCE']);
    await createUser('F2', ['FINANCE']);
    await createUser('S', ['SEAL_KEEPER']);
    await createUser('W', ['WAREHOUSE']);
    await createUser('C', ['CASHIER']);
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

  it('初始化：示例流程与工作日历；指定人员未填时拒绝提交并通知管理员', async () => {
    const config = await admin.ok<any>('/contract-flows/config/PURCHASE');
    expect(config.steps.map((s: any) => s.name)).toEqual([
      '部门负责人审批', '财务审核', '总经理审批', '用印', '寄出并跟进供应商签回', '全部入库', '收票', '付款（质保金除外）', '质保期', '质保金支付', '归档',
    ]);
    expect((await admin.ok<any>('/contract-flows/config/SALES')).steps).toHaveLength(13);
    const calendar = await admin.ok<any>('/work-calendar');
    expect(calendar.segments).toEqual([['09:00', '12:00'], ['13:30', '18:00']]);
    expect(calendar.daily_work_hours).toBe(7.5);
    const dayMap = new Map<string, any>(calendar.days.map((d: any) => [d.date, d]));
    expect(dayMap.get('2026-10-01')).toEqual({ date: '2026-10-01', is_workday: false, remark: '国庆节' });
    expect(dayMap.get('2026-10-10')).toEqual({ date: '2026-10-10', is_workday: true, remark: '国庆调休' });
    expect(dayMap.get('2027-02-05')).toEqual({ date: '2027-02-05', is_workday: false, remark: '春节' });
    expect(dayMap.get('2027-02-14')).toEqual({ date: '2027-02-14', is_workday: true, remark: '春节调休' });

    const c = await newContract(U.O.client);
    const res = await U.O.client.call(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('合同流程尚未配置完整，请联系系统管理员');
    expect(events('FLOW_CONFIG_INCOMPLETE', c.id).length).toBe(1);
    expect(auditStatus(c.id)).toBe('DRAFT');
  });

  it('配置校验：审批环节须在前、自动条件须适用', async () => {
    const bad = await admin.call('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: { steps: [step({ name: '用印', kind: 'HANDLE', handler_type: 'OWNER' }), step({ name: '审批', kind: 'APPROVE', handler_type: 'OWNER' })], settings: { change_step_seqs: 'ALL' } },
    });
    expect(bad.status).toBe(400);
    const wrongCondition = await admin.call('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: { steps: [step({ name: '审批', kind: 'APPROVE', handler_type: 'OWNER' }), step({ name: '出库', kind: 'AUTO', handler_type: 'OWNER', auto_condition: 'OUTBOUND_ALL' })], settings: { change_step_seqs: 'ALL' } },
    });
    expect(wrongCondition.status).toBe(400);
    await configurePurchaseFlow();
  });

  it('采购合同全流程：三级审批 → 用印 → 签回 → 两次入库后自动完成 → 收票、付款 95% → 质保 → 质保金 → 归档', async () => {
    const c = await newContract(U.O.client, { warranty_end_date: yesterday });
    const preview = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow/preview`, { method: 'POST', body: {} });
    expect(preview.steps[0].handlers.map((h: any) => h.name)).toEqual([U.M.name]);
    expect(preview.violations).toEqual([]);

    const axis = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(axis.contract.audit_status).toBe('PENDING_APPROVAL');
    expect(axis.current_steps[0].step_name).toBe('部门负责人审批');
    expect(axis.current_steps[0].handlers[0].name).toBe(U.M.name);

    // 审批中冻结、未审核不能执行
    expect((await U.O.client.call(`/purchase-contracts/${c.id}`, { method: 'PUT', body: { notes: 'x' } })).data.error).toBe('采购合同正在审批中，请先撤回');
    expect((await U.C.client.call(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 10, payment_date: today } })).data.error).toBe('合同未审核通过，不能登记付款');

    await approveThrough(c.id, ['M', 'F', 'GM']);
    expect(auditStatus(c.id)).toBe('APPROVED');
    expect(rawDb.prepare('SELECT approved_by, approved_by_id FROM purchase_contracts WHERE id = ?').get(c.id)).toEqual({ approved_by: U.GM.name, approved_by_id: U.GM.id });

    await act('S', pendingOf(c.id, 'S').id, 'complete', { comment: '已盖章' });
    await act('O', pendingOf(c.id, 'O').id, 'complete', { comment: '供应商已签回' });

    await inbound(c.id, 1);
    expect(pendingOf(c.id, 'W')).toBeTruthy();
    await inbound(c.id, 1);
    const inboundTask = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_id = ? AND step_name = '全部入库' AND status = 'DONE'`).get(c.id) as any;
    expect(inboundTask.evidence_doc_no).toMatch(/^PI-/);

    await U.F.client.ok(`/contracts/${c.id}/invoices`, { method: 'POST', body: { contract_type: 'PURCHASE', invoice_no: `INV-${randomUUID().slice(0, 6)}`, amount: 1000, invoice_date: today } });
    await U.C.client.ok(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 950, payment_date: today } });
    // 质保期已到（昨天）→ 自动完成；质保金待付
    const waiting = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow`);
    expect(waiting.current_steps.map((s: any) => s.step_name)).toEqual(['质保金支付']);
    await U.C.client.ok(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 50, payment_date: today } });
    await act('O', pendingOf(c.id, 'O').id, 'complete', { comment: '已归档' });

    const done = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow`);
    expect(done.flow.status).toBe('COMPLETED');
    expect(done.progress).toEqual({ done: 11, total: 11 });
    expect(done.current_steps).toEqual([]);
    expect(events('APPROVED', c.id).length).toBe(1);
  });

  it('退回发起人后未改内容续审、改了单价重新开始；撤回后续审', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M']);
    await act('F', pendingOf(c.id, 'F').id, 'return', { comment: '付款条件不清楚', to: 'SUBMITTER' });
    expect(auditStatus(c.id)).toBe('DRAFT');
    const returned = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow`);
    expect(returned.current_steps[0].source).toBe('RETURNED');
    expect(returned.current_steps[0].step_name).toBe('待重新提交（发起人）');

    // 未改内容：从财务审核继续，部门负责人不再审批
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(flowRow(c.id).round_no).toBe(1);
    expect(pendingTasks(c.id).map((t) => t.handler_id)).toEqual([U.F.id]);

    // 撤回后再提交：仍从当前环节继续
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/withdraw`, { method: 'POST', body: {} });
    expect(auditStatus(c.id)).toBe('DRAFT');
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(pendingTasks(c.id).map((t) => t.handler_id)).toEqual([U.F.id]);

    // 退回后改单价：新一轮从第一个环节开始
    await act('F', pendingOf(c.id, 'F').id, 'return', { comment: '单价偏高', to: 'SUBMITTER' });
    const line = lines(c.id)[0];
    await U.O.client.ok(`/purchase-contracts/${c.id}/lines/${line.id}`, { method: 'PUT', body: { quantity: 2, unit_price: 490 } });
    await U.O.client.ok(`/purchase-contracts/${c.id}`, { method: 'PUT', body: { total_amount: 980 } });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(flowRow(c.id).round_no).toBe(2);
    expect(pendingTasks(c.id).map((t) => t.handler_id)).toEqual([U.M.id]);
  });

  it('不同意后修改并重新提交为新一轮；退回到前面的审批环节', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M', 'F']);
    // 总经理退回到财务审核
    await act('GM', pendingOf(c.id, 'GM').id, 'return', { comment: '财务再核一下', to: 2 });
    expect(pendingTasks(c.id).map((t) => t.handler_id)).toEqual([U.F.id]);
    expect(auditStatus(c.id)).toBe('PENDING_APPROVAL');
    await approveThrough(c.id, ['F']);
    const rejectNoReason = await U.GM.client.call(`/flow-tasks/${pendingOf(c.id, 'GM').id}/reject`, { method: 'POST', body: {} });
    expect(rejectNoReason.status).toBe(400);
    await act('GM', pendingOf(c.id, 'GM').id, 'reject', { comment: '不采购了' });
    expect(auditStatus(c.id)).toBe('REJECTED');
    expect(events('REJECTED', c.id).length).toBe(1);
    await U.O.client.ok(`/purchase-contracts/${c.id}`, { method: 'PUT', body: { notes: '调整后重新提交' } });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    expect(flowRow(c.id).round_no).toBe(2);
    expect(pendingTasks(c.id).map((t) => t.handler_id)).toEqual([U.M.id]);
  });

  it('超时预警、超时提醒、超时自动转给上级（转交后按原时限重算截止）', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    const task = pendingOf(c.id, 'M');
    const warnRun = backend.runFlowScheduler(new Date(new Date(task.warn_at).getTime() + 1000));
    expect(warnRun.warned).toBeGreaterThanOrEqual(1);
    expect(events('WARN', c.id).length).toBe(1);

    const overdueAt = addWorkHours(task.due_at, 1, DEFAULT_WORK_CALENDAR);
    backend.runFlowScheduler(overdueAt);
    const overdue = events('OVERDUE', c.id);
    expect(overdue.length).toBe(1);
    expect(JSON.parse(overdue[0].receiver_ids)).toEqual(expect.arrayContaining([U.M.id, U.O.id]));
    expect(pendingOf(c.id, 'M')).toBeTruthy();

    const forwardAt = addWorkHours(task.due_at, 8, DEFAULT_WORK_CALENDAR);
    backend.runFlowScheduler(forwardAt);
    const forwarded = pendingOf(c.id, 'GM');
    expect(forwarded).toBeTruthy();
    expect(forwarded.arrived_at).toBe(task.arrived_at);
    expect(new Date(forwarded.due_at).toISOString()).toBe(addWorkHours(forwardAt, 7.5, DEFAULT_WORK_CALENDAR).toISOString());
    expect((rawDb.prepare('SELECT status FROM contract_flow_tasks WHERE id = ?').get(task.id) as any).status).toBe('TRANSFERRED');
  });

  it('代理、找不到人交管理员、发起人即审批人自动通过、停用交接', async () => {
    // F 请假，F2 代理
    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await U.F.client.ok('/delegations', { method: 'POST', body: { delegate_user_id: U.F2.id, start_at: start, end_at: end } });
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M']);
    const delegated = pendingOf(c.id, 'F2');
    expect(delegated.principal_id).toBe(U.F.id);
    const axis = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow`);
    expect(axis.current_steps[0].handlers[0].on_behalf_of).toBe(U.F.name);
    await act('F2', delegated.id, 'approve');
    const delegations = await U.F.client.ok<any[]>('/delegations');
    await U.F.client.ok(`/delegations/${delegations.find((d) => d.delegate_user_id === U.F2.id).id}/cancel`, { method: 'POST', body: {} });

    // O2 没有上级：部门负责人审批交给系统管理员
    const c2 = await newContract(U.O2.client);
    await U.O2.client.ok(`/contracts/purchase/${c2.id}/flow/submit`, { method: 'POST', body: {} });
    const adminMe = await admin.ok<any>('/auth/me');
    expect(pendingTasks(c2.id).map((t) => t.handler_id)).toEqual([adminMe.id]);
    expect(events('NO_HANDLER', c2.id).length).toBe(1);

    // M 自己发起：部门负责人审批的处理人是 GM（M 的上级）；财务环节配置成 M 时自动通过
    // 停用交接：F 名下待办交给 F2
    await act('GM', pendingOf(c.id, 'GM').id, 'approve');
    const c3 = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c3.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c3.id, ['M']);
    expect(pendingOf(c3.id, 'F')).toBeTruthy();
    const preview = await admin.ok<any>(`/users/${U.F.id}/handover-preview`);
    expect(preview.pending_task_count).toBeGreaterThanOrEqual(1);
    const blocked = await admin.call(`/users/${U.F.id}/disable`, { method: 'POST', body: {} });
    expect(blocked.status).toBe(409);
    await admin.ok(`/users/${U.F.id}/disable`, { method: 'POST', body: { task_receiver_id: U.F2.id } });
    expect(pendingOf(c3.id, 'F2')).toBeTruthy();
    expect(pendingOf(c3.id, 'F')).toBeFalsy();
    await admin.ok(`/users/${U.F.id}/enable`, { method: 'POST', body: {} });
    const relogin = new ApiClient(() => baseUrl);
    await relogin.login(U.F.mobile, NEW_PASSWORD);
    U.F.client = relogin;
  });

  it('发起人本人在审批名单上自动通过；连续同一审批人自动通过', async () => {
    await admin.ok('/contract-flows/config/PURCHASE', {
      method: 'PUT',
      body: {
        steps: [
          step({ name: '负责人审批', kind: 'APPROVE', handler_type: 'OWNER' }),
          step({ name: '财务审核', kind: 'APPROVE', handler_user_ids: [U.F2.id] }),
          step({ name: '财务复核', kind: 'APPROVE', handler_user_ids: [U.F2.id] }),
          step({ name: '归档', kind: 'HANDLE', handler_type: 'OWNER' }),
        ],
        settings: { change_step_seqs: 'ALL' },
      },
    });
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    const autoPassed = rawDb.prepare(`SELECT step_name, comment FROM contract_flow_tasks WHERE contract_id = ? AND status = 'AUTO_PASSED' ORDER BY id`).all(c.id) as any[];
    expect(autoPassed).toEqual([{ step_name: '负责人审批', comment: '发起人本人，自动通过' }]);
    await act('F2', pendingOf(c.id, 'F2').id, 'approve');
    const second = rawDb.prepare(`SELECT step_name, comment FROM contract_flow_tasks WHERE contract_id = ? AND step_name = '财务复核'`).get(c.id) as any;
    expect(second.comment).toBe('与上一环节同一审批人，自动通过');
    expect(auditStatus(c.id)).toBe('APPROVED');
    await configurePurchaseFlow();
  });

  it('代录线下审批、评论、催办频率、管理员换人 / 跳过 / 退回', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M']);

    // 评论：计时不变、通知发起人
    const fTask = pendingOf(c.id, 'F');
    await act('F', fTask.id, 'comment', { comment: '发票类型确认一下' });
    expect(pendingOf(c.id, 'F').id).toBe(fTask.id);
    expect(events('COMMENT', c.id).length).toBe(1);

    // 催办：2 个工作小时内只能一次
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/urge`, { method: 'POST', body: {} });
    const again = await U.O.client.call(`/contracts/purchase/${c.id}/flow/urge`, { method: 'POST', body: {} });
    expect(again.status).toBe(429);

    // 管理员换人：F → F2，到达时间不变
    await admin.ok(`/contracts/purchase/${c.id}/flow/intervene`, { method: 'POST', body: { action: 'REASSIGN', task_id: fTask.id, to_user_id: U.F2.id, reason: '人员调整' } });
    const reassigned = pendingOf(c.id, 'F2');
    expect(reassigned.arrived_at).toBe(fTask.arrived_at);
    await act('F2', reassigned.id, 'approve');

    // 代录线下审批：未上传签字页被拒，上传后成功
    const gmTask = pendingOf(c.id, 'GM');
    const noFile = await U.O.client.call(`/contracts/purchase/${c.id}/flow/offline-approval`, { method: 'POST', body: { task_id: gmTask.id, approver_name: '王总', approved_date: today } });
    expect(noFile.status).toBe(400);
    expect(noFile.data.error).toBe('请上传线下签字页');
    await U.O.client.ok('/attachments', { method: 'POST', body: { entity_type: 'FLOW_TASK', entity_id: gmTask.id, kind: 'OFFLINE_APPROVAL', file_name: '签字页.png', data_base64: TINY_PNG_BASE64 } });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/offline-approval`, { method: 'POST', body: { task_id: gmTask.id, approver_name: '王总', approved_date: today } });
    const offline = rawDb.prepare('SELECT status, offline_approver FROM contract_flow_tasks WHERE id = ?').get(gmTask.id) as any;
    expect(offline).toEqual({ status: 'OFFLINE', offline_approver: '王总' });
    expect(auditStatus(c.id)).toBe('APPROVED');

    // 用印环节：管理员跳过；执行阶段退回到已完成的办理环节
    const seal = pendingOf(c.id, 'S');
    await admin.ok(`/contracts/purchase/${c.id}/flow/intervene`, { method: 'POST', body: { action: 'SKIP', task_id: seal.id, reason: '已线下用印' } });
    expect((rawDb.prepare('SELECT status FROM contract_flow_tasks WHERE id = ?').get(seal.id) as any).status).toBe('SKIPPED');
    const ownerTask = pendingOf(c.id, 'O');
    const badReturn = await admin.call(`/contracts/purchase/${c.id}/flow/intervene`, { method: 'POST', body: { action: 'RETURN', task_id: ownerTask.id, to_seq: 1, reason: '回到审批' } });
    expect(badReturn.status).toBe(400);
    await admin.ok(`/contracts/purchase/${c.id}/flow/intervene`, { method: 'POST', body: { action: 'RETURN', task_id: ownerTask.id, to_seq: 4, reason: '重新用印' } });
    expect(pendingOf(c.id, 'S')).toBeTruthy();
    expect(events('INTERVENED', c.id).length).toBe(3);
  });

  it('办理环节退回合同负责人，负责人处理后重新提交本环节', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M', 'F', 'GM']);
    await act('S', pendingOf(c.id, 'S').id, 'return', { comment: '合同版本不对', to: 'OWNER' });
    const resubmit = pendingOf(c.id, 'O');
    expect(resubmit.task_type).toBe('RESUBMIT');
    expect(auditStatus(c.id)).toBe('APPROVED');
    await act('O', resubmit.id, 'resubmit-step', { comment: '已换成最新版' });
    expect(pendingOf(c.id, 'S')).toBeTruthy();
  });

  it('手工确认完成后补录不回退；条件不再满足时自动环节重新打开', async () => {
    const c = await newContract(U.O.client, { qty: 1, price: 1000 });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M', 'F', 'GM']);
    await act('S', pendingOf(c.id, 'S').id, 'complete');
    await act('O', pendingOf(c.id, 'O').id, 'complete');
    await inbound(c.id, 1);
    // 收票：财务手工确认（发票已收但还没录）
    const invoiceTask = pendingOf(c.id, 'F');
    expect((await U.F.client.call(`/flow-tasks/${invoiceTask.id}/manual-confirm`, { method: 'POST', body: {} })).status).toBe(400);
    await act('F', invoiceTask.id, 'manual-confirm', { reason: '纸质发票已收到，稍后录入' });
    await U.F.client.ok(`/contracts/${c.id}/invoices`, { method: 'POST', body: { contract_type: 'PURCHASE', invoice_no: `INV-${randomUUID().slice(0, 6)}`, amount: 500, invoice_date: today } });
    expect((rawDb.prepare('SELECT status FROM contract_flow_tasks WHERE id = ?').get(invoiceTask.id) as any).status).toBe('MANUAL_CONFIRMED');

    // 付款 95% 完成后变更加价：付款环节重新打开
    await U.C.client.ok(`/purchase-contracts/${c.id}/payments`, { method: 'POST', body: { amount: 950, payment_date: today } });
    const paidStep = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_id = ? AND step_name = '付款（质保金除外）' AND status = 'DONE'`).get(c.id) as any;
    expect(paidStep).toBeTruthy();
    const line = lines(c.id)[0];
    const change = await U.O.client.ok<any>(`/purchase-contracts/${c.id}/change`, {
      method: 'POST',
      body: { reason: '追加一台', lines: [{ id: line.id, product_model_id: productId, quantity: 1, unit_price: 1000 }, { product_model_id: productId, quantity: 1, unit_price: 1000 }] },
    });
    expect(change.change_request.status).toBe('PENDING_APPROVAL');
    // 变更单审批中合同按原内容继续执行
    expect(auditStatus(c.id)).toBe('APPROVED');
    for (const key of ['M', 'F', 'GM']) {
      const t = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_id = ? AND task_type = 'CHANGE' AND status = 'PENDING' AND handler_id = ?`).get(c.id, U[key].id) as any;
      await act(key, t.id, 'approve');
    }
    const cr = rawDb.prepare('SELECT * FROM contract_change_requests WHERE id = ?').get(change.change_request.id) as any;
    expect(cr.status).toBe('APPROVED');
    expect((rawDb.prepare('SELECT total_amount FROM purchase_contracts WHERE id = ?').get(c.id) as any).total_amount).toBe(2000);
    const reopened = pendingTasks(c.id).filter((t) => t.step_name === '付款（质保金除外）');
    expect(reopened).toHaveLength(1);
    expect(reopened[0].reopen_count).toBe(1);
    // 全部入库也因明细增加而重开：两个环节各一条重开事件
    expect(pendingTasks(c.id).some((t) => t.step_name === '全部入库')).toBe(true);
    expect(events('REOPENED', c.id).length).toBe(2);
  });

  it('撤销审核（无记录成功、有记录被拒）、变更基准冲突、终止', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M', 'F', 'GM']);
    await U.O.client.ok(`/contracts/purchase/${c.id}/revoke-approval`, { method: 'POST', body: { reason: '供应商改了报价' } });
    const confirm = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_id = ? AND task_type = 'REVOKE_CONFIRM' AND status = 'PENDING'`).get(c.id) as any;
    expect(confirm.handler_id).toBe(U.GM.id);
    await act('GM', confirm.id, 'approve');
    expect(auditStatus(c.id)).toBe('DRAFT');
    expect(flowRow(c.id).status).toBe('REVOKED');
    expect(pendingTasks(c.id)).toEqual([]);

    // 有执行记录：撤销被拒
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    await approveThrough(c.id, ['M', 'F', 'GM']);
    await inbound(c.id, 1);
    const refused = await U.O.client.call(`/contracts/purchase/${c.id}/revoke-approval`, { method: 'POST', body: { reason: '再撤' } });
    expect(refused.status).toBe(409);
    expect(refused.data.error).toBe('已有入库 / 出库 / 收付款 / 发票记录，请改用变更或终止');

    // 变更基准冲突：审批期间合同版本被更新
    const change = await U.O.client.ok<any>(`/purchase-contracts/${c.id}/change`, { method: 'POST', body: { reason: '改备注', notes: '新备注' } });
    const dup = await U.O.client.call(`/purchase-contracts/${c.id}/change`, { method: 'POST', body: { reason: '再改', notes: 'x' } });
    expect(dup.status).toBe(409);
    const maxVersion = (rawDb.prepare(`SELECT MAX(version_no) AS v FROM contract_versions WHERE contract_type = 'PURCHASE' AND contract_id = ?`).get(c.id) as any).v;
    rawDb.prepare(`INSERT INTO contract_versions (contract_type, contract_id, version_no, action, snapshot_json, operator, created_at) VALUES ('PURCHASE', ?, ?, 'MANUAL', '{}', '测试', datetime('now'))`).run(c.id, maxVersion + 1);
    for (const key of ['M', 'F', 'GM']) {
      const t = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE change_request_id = ? AND status = 'PENDING' AND handler_id = ?`).get(change.change_request.id, U[key].id) as any;
      await act(key, t.id, 'approve');
    }
    const failed = rawDb.prepare('SELECT status, apply_error FROM contract_change_requests WHERE id = ?').get(change.change_request.id) as any;
    expect(failed.status).toBe('APPLY_FAILED');
    expect(failed.apply_error).toBe(`合同已更新到 V${maxVersion + 1}，请重新发起`);
    expect((rawDb.prepare('SELECT notes FROM purchase_contracts WHERE id = ?').get(c.id) as any).notes).not.toBe('新备注');

    // 终止：未完成环节无需处理，已发生的入库保留
    const terminate = await U.O.client.ok<any>(`/purchase-contracts/${c.id}/change`, { method: 'POST', body: { kind: 'TERMINATE', reason: '项目取消' } });
    for (const key of ['M', 'F', 'GM']) {
      const t = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE change_request_id = ? AND status = 'PENDING' AND handler_id = ?`).get(terminate.change_request.id, U[key].id) as any;
      await act(key, t.id, 'approve');
    }
    expect(flowRow(c.id).status).toBe('TERMINATED');
    expect(pendingTasks(c.id)).toEqual([]);
    expect(lines(c.id)[0].delivered_quantity).toBe(1);
  });

  it('作废取消流程；审核状态接口只能作废', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    const direct = await U.O.client.call(`/purchase-contracts/${c.id}/audit-status`, { method: 'PUT', body: { audit_status: 'APPROVED' } });
    expect(direct.status).toBe(409);
    await U.O.client.ok(`/purchase-contracts/${c.id}/audit-status`, { method: 'PUT', body: { audit_status: 'VOID', reason: '重复录入' } });
    expect(flowRow(c.id).status).toBe('CANCELLED');
    expect(pendingTasks(c.id)).toEqual([]);
  });

  it('合同跟踪、待我处理、卡点看板、跟进记录、负责人移交', async () => {
    const c = await newContract(U.O.client);
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    const mine = await U.O.client.ok<any[]>('/contract-tracking?box=mine&type=purchase');
    const row = mine.find((r) => r.contract_id === c.id);
    expect(row.current_steps[0].step_name).toBe('部门负责人审批');
    expect(row.progress.total).toBe(11);

    const todo = await U.M.client.ok<any>('/flow-tasks?box=pending');
    expect(todo.items.some((t: any) => t.contract_id === c.id)).toBe(true);
    const handling = await U.M.client.ok<any[]>('/contract-tracking?box=handling');
    expect(handling.some((r) => r.contract_id === c.id)).toBe(true);

    const board = await U.GM.client.ok<any>('/contract-tracking/board');
    expect(board.by_handler.some((h: any) => h.handler_id === U.M.id)).toBe(true);

    await U.O.client.ok(`/contracts/purchase/${c.id}/followups`, { method: 'POST', body: { content: '已电话催部门负责人', next_action_at: new Date(Date.now() - 1000).toISOString() } });
    backend.runFlowScheduler(new Date());
    expect(events('FOLLOWUP_DUE', c.id).length).toBe(1);

    // 负责人移交：处理人为“合同负责人”的进行中环节一并转给新负责人
    await approveThrough(c.id, ['M', 'F', 'GM']);
    await act('S', pendingOf(c.id, 'S').id, 'complete');
    expect(pendingOf(c.id, 'O')).toBeTruthy();
    await admin.ok('/contracts/owner-transfer', { method: 'POST', body: { contract_refs: [{ type: 'PURCHASE', id: c.id }], to_user_id: U.O2.id, reason: '调岗' } });
    expect(pendingOf(c.id, 'O2')).toBeTruthy();
    expect(pendingOf(c.id, 'O')).toBeFalsy();
  });
});
