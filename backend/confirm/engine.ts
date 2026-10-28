// --------------------------------------------
// 确认环节引擎（S5）：报废、让步接收、盘点差异共用
// 顺序执行，每个环节任一处理人同意即通过；退回、不同意、转交、代理、超时提醒与超时转交、管理员干预。
// 处理人解析、代理、自动通过、截止时间复用 S2 规则（contractFlow.ts、workCalendar.ts）。
// 没有启用的环节时（小公司可全部关闭）：照样建确认记录并记“未配置确认环节，直接生效”，提交即通过。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  activeConfirmSteps,
  CONFIRM_BIZ_LABELS,
  confirmStepsOff,
  DEFAULT_CONFIRM_STEPS,
  DIRECT_EFFECT_TEXT,
  rawConfirmHandlers,
  validateConfirmSteps,
  type ConfirmBizType,
  type ConfirmStatus,
  type ConfirmStepConfig,
} from '../../shared/domain/confirmFlow';
import { resolveHandlers, shouldAutoPass } from '../../shared/domain/contractFlow';
import { computeDue, nextWorkdayStart, workHoursBetween, type WorkCalendar } from '../../shared/domain/workCalendar';
import { ADMIN_ROLE } from '../../shared/domain/permissions';
import { actorId, actorName, currentUser } from '../auth/context';
import { emitEvent, FlowError, nowIso, userName } from '../flow/common';

export interface ConfirmHooks {
  /** 全部环节通过（在同一事务内调用） */
  approved(bizId: number): void;
  returned?(bizId: number, comment: string): void;
  rejected?(bizId: number, comment: string): void;
  /** 发起人撤回 */
  withdrawn?(bizId: number): void;
  /** 当前用户能否查看该单据的确认记录 */
  canView?(bizId: number): boolean;
}

export interface ConfirmDeps {
  calendar(): WorkCalendar;
  userContext(at: string): { activeUserIds: Set<number>; managerOf: Map<number, number | null>; delegations: any[]; adminIds: number[] };
  opsLeadId(): number | null;
  warehouseManagers(warehouseId: number): number[];
}

export interface ConfirmFlowRow {
  id: number;
  biz_type: ConfirmBizType;
  biz_id: number;
  round_no: number;
  steps_snapshot_json: string;
  status: ConfirmStatus;
  current_seq: number | null;
  submitter_id: number;
  amount: number | null;
  warehouse_id: number | null;
  biz_no: string | null;
  title: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ConfirmTaskRow {
  id: number;
  flow_id: number;
  biz_type: ConfirmBizType;
  biz_id: number;
  round_no: number;
  step_seq: number;
  step_name: string;
  handler_id: number;
  principal_id: number | null;
  status: string;
  arrived_at: string;
  warn_at: string | null;
  due_at: string | null;
  done_at: string | null;
  comment: string | null;
  warned_at: string | null;
  overdue_notified_at: string | null;
  forwarded_at: string | null;
}

const parse = <T,>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export class ConfirmEngine {
  private hooks = new Map<ConfirmBizType, ConfirmHooks>();

  constructor(public db: Database.Database, private deps: ConfirmDeps) {}

  register(bizType: ConfirmBizType, hooks: ConfirmHooks) {
    this.hooks.set(bizType, hooks);
  }

  // ---------------- 配置 ----------------
  config(bizType: ConfirmBizType): ConfirmStepConfig[] {
    const row = this.db.prepare('SELECT steps_json FROM confirm_flow_configs WHERE biz_type = ?').get(bizType) as any;
    return parse<ConfirmStepConfig[]>(row?.steps_json, DEFAULT_CONFIRM_STEPS[bizType]);
  }

  saveConfig(bizType: ConfirmBizType, steps: ConfirmStepConfig[]) {
    if (!CONFIRM_BIZ_LABELS[bizType]) throw new FlowError(404, '单据类型不存在');
    const normalized = steps.map((s, i) => ({
      ...s,
      seq: i + 1,
      name: String(s.name ?? '').trim(),
      handler_user_ids: Array.from(new Set((s.handler_user_ids || []).map(Number))),
      enabled: s.enabled !== false,
    }));
    const v = validateConfirmSteps(normalized, { activeUserIds: this.deps.userContext(nowIso()).activeUserIds });
    if (v.length) throw new FlowError(400, v[0].message, v);
    this.db.prepare(`
      INSERT INTO confirm_flow_configs (biz_type, steps_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (biz_type) DO UPDATE SET steps_json = excluded.steps_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(bizType, JSON.stringify(normalized), actorId(), nowIso());
    return this.config(bizType);
  }

  // ---------------- 读取 ----------------
  flow(bizType: ConfirmBizType, bizId: number): ConfirmFlowRow | undefined {
    return this.db.prepare('SELECT * FROM confirm_flows WHERE biz_type = ? AND biz_id = ?').get(bizType, bizId) as ConfirmFlowRow | undefined;
  }

  task(id: number): ConfirmTaskRow | undefined {
    return this.db.prepare('SELECT * FROM confirm_tasks WHERE id = ?').get(id) as ConfirmTaskRow | undefined;
  }

  /**
   * 能否查看某单据的确认记录：处理过或正在处理其中任一环节的人、发起人、系统管理员、有干预权限的人，
   * 或业务回调认可的人（如有该单据权限）
   */
  canView(bizType: ConfirmBizType, bizId: number): boolean {
    const me = currentUser();
    if (!me) return false;
    if (me.id === 0 || me.roles.includes(ADMIN_ROLE) || me.permissions.has('flow.intervene')) return true;
    const flow = this.flow(bizType, bizId);
    if (!flow) return true;
    if (flow.submitter_id === me.id) return true;
    if (this.db.prepare('SELECT 1 FROM confirm_tasks WHERE flow_id = ? AND (handler_id = ? OR principal_id = ?) LIMIT 1').get(flow.id, me.id, me.id)) return true;
    return Boolean(this.hooks.get(bizType)?.canView?.(bizId));
  }

  /** 单据的确认进度：环节、任务、日志 */
  view(bizType: ConfirmBizType, bizId: number) {
    const flow = this.flow(bizType, bizId);
    if (!flow) return null;
    const me = currentUser();
    const tasks = (this.db.prepare('SELECT * FROM confirm_tasks WHERE flow_id = ? ORDER BY id').all(flow.id) as ConfirmTaskRow[]).map((t) => ({
      ...t,
      handler_name: userName(this.db, t.handler_id),
      principal_name: t.principal_id ? userName(this.db, t.principal_id) : null,
      mine: Boolean(me && t.status === 'PENDING' && t.handler_id === me.id),
    }));
    const logs = this.db.prepare('SELECT * FROM confirm_logs WHERE biz_type = ? AND biz_id = ? ORDER BY id').all(bizType, bizId);
    return {
      ...flow,
      steps: parse<ConfirmStepConfig[]>(flow.steps_snapshot_json, []),
      submitter_name: userName(this.db, flow.submitter_id),
      tasks,
      logs,
      can_withdraw: Boolean(me && flow.status === 'RUNNING' && me.id === flow.submitter_id),
    };
  }

  /** 我的确认待办 / 已办 */
  myTasks(userId: number, box: 'pending' | 'done') {
    const rows = box === 'pending'
      ? (this.db.prepare(`SELECT t.*, f.biz_no, f.title, f.submitter_id, f.amount FROM confirm_tasks t JOIN confirm_flows f ON f.id = t.flow_id WHERE t.handler_id = ? AND t.status = 'PENDING' ORDER BY t.id`).all(userId) as any[])
      : (this.db.prepare(`SELECT t.*, f.biz_no, f.title, f.submitter_id, f.amount FROM confirm_tasks t JOIN confirm_flows f ON f.id = t.flow_id WHERE t.done_by = ? AND t.status <> 'PENDING' ORDER BY t.done_at DESC LIMIT 100`).all(userId) as any[]);
    return rows.map((r) => ({ ...r, biz_label: CONFIRM_BIZ_LABELS[r.biz_type as ConfirmBizType], submitter_name: userName(this.db, r.submitter_id) }));
  }

  // ---------------- 内部 ----------------
  private log(flow: Pick<ConfirmFlowRow, 'biz_type' | 'biz_id'>, action: string, input: { taskId?: number | null; comment?: string | null } = {}) {
    const user = currentUser();
    this.db.prepare(`
      INSERT INTO confirm_logs (biz_type, biz_id, task_id, action, operator_id, operator, source, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(flow.biz_type, flow.biz_id, input.taskId ?? null, action, actorId(), user ? actorName() : '系统', user ? (user.client === 'MOBILE' ? 'MOBILE' : 'PC') : 'SYSTEM', input.comment ?? null, nowIso());
  }

  private emit(flow: ConfirmFlowRow, eventType: string, receivers: number[], extra: Record<string, unknown> = {}) {
    emitEvent(this.db, eventType, {
      bizType: `CONFIRM_${flow.biz_type}`, bizId: flow.biz_id, receivers,
      payload: { confirm_biz_type: flow.biz_type, biz_label: CONFIRM_BIZ_LABELS[flow.biz_type], biz_id: flow.biz_id, biz_no: flow.biz_no, title: flow.title, submitter_id: flow.submitter_id, ...extra },
    });
  }

  private steps(flow: ConfirmFlowRow): ConfirmStepConfig[] {
    return parse<ConfirmStepConfig[]>(flow.steps_snapshot_json, []);
  }

  private save(flow: ConfirmFlowRow) {
    this.db.prepare('UPDATE confirm_flows SET status = ?, current_seq = ?, finished_at = ? WHERE id = ?').run(flow.status, flow.current_seq, flow.finished_at, flow.id);
  }

  private handlerCtx(flow: ConfirmFlowRow, at: string) {
    const uc = this.deps.userContext(at);
    return {
      uc,
      ctx: {
        ownerId: null, submitterId: flow.submitter_id, managerOf: uc.managerOf, activeUserIds: uc.activeUserIds,
        delegations: uc.delegations, adminIds: uc.adminIds, fallbackAdminId: 0, at,
      },
    };
  }

  private prevApprovers(flow: ConfirmFlowRow, index: number): number[] | null {
    if (index <= 0) return null;
    const prev = this.steps(flow)[index - 1];
    const done = this.db.prepare(`SELECT handler_id FROM confirm_tasks WHERE flow_id = ? AND round_no = ? AND step_seq = ? AND status IN ('DONE', 'AUTO_PASSED')`).all(flow.id, flow.round_no, prev.seq) as any[];
    return done.length ? done.map((d) => d.handler_id) : null;
  }

  /** 到达第 index 个环节；全部走完则通过 */
  private arrive(flow: ConfirmFlowRow, index: number) {
    const steps = this.steps(flow);
    if (index >= steps.length) {
      flow.status = 'APPROVED';
      flow.current_seq = null;
      flow.finished_at = nowIso();
      this.save(flow);
      this.log(flow, 'APPROVED');
      this.hooks.get(flow.biz_type)?.approved(flow.biz_id);
      this.emit(flow, 'CONFIRM_RESULT', [flow.submitter_id], { result: 'APPROVED' });
      return;
    }
    const step = steps[index];
    const at = nowIso();
    const { uc, ctx } = this.handlerCtx(flow, at);
    const raw = rawConfirmHandlers(step, {
      submitterId: flow.submitter_id, managerOf: uc.managerOf,
      warehouseManagerIds: flow.warehouse_id ? this.deps.warehouseManagers(flow.warehouse_id) : [],
      opsLeadId: this.deps.opsLeadId(),
    });
    const { handlers, noHandler } = resolveHandlers(raw, ctx);
    flow.current_seq = step.seq;
    this.save(flow);
    const autoPass = noHandler ? null : shouldAutoPass('APPROVE', handlers.map((h) => h.handler_id), flow.submitter_id, this.prevApprovers(flow, index));
    if (autoPass) {
      const id = this.insertTask(flow, step, handlers[0].handler_id, handlers[0].principal_id, 'AUTO_PASSED', at, null);
      this.db.prepare('UPDATE confirm_tasks SET done_at = ?, comment = ? WHERE id = ?').run(at, autoPass === 'SUBMITTER' ? '发起人本人，自动通过' : '与上一环节同一处理人，自动通过', id);
      this.log(flow, 'AUTO_PASS', { taskId: id, comment: step.name });
      this.arrive(flow, index + 1);
      return;
    }
    const due = computeDue(at, { time_limit: step.time_limit ?? null, time_unit: step.time_unit ?? null }, this.deps.calendar());
    for (const h of handlers) {
      const id = this.insertTask(flow, step, h.handler_id, h.principal_id, 'PENDING', at, due);
      this.emit(flow, 'CONFIRM_ARRIVED', [h.handler_id], { confirm_task_id: id, step_name: step.name, due_at: due?.due_at ?? null, on_behalf_of: h.principal_id });
    }
    if (noHandler) {
      this.log(flow, 'NO_HANDLER', { comment: `环节「${step.name}」找不到处理人，已交系统管理员` });
      this.emit(flow, 'CONFIRM_NO_HANDLER', handlers.map((h) => h.handler_id), { step_name: step.name });
    }
  }

  private insertTask(flow: ConfirmFlowRow, step: ConfirmStepConfig, handlerId: number, principalId: number | null, status: string, at: string, due: { warn_at: string; due_at: string } | null, fromTaskId: number | null = null) {
    return Number(this.db.prepare(`
      INSERT INTO confirm_tasks (flow_id, biz_type, biz_id, round_no, step_seq, step_name, handler_id, principal_id, status, arrived_at, warn_at, due_at, from_task_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(flow.id, flow.biz_type, flow.biz_id, flow.round_no, step.seq, step.name, handlerId, principalId, status, at, due?.warn_at ?? null, due?.due_at ?? null, fromTaskId).lastInsertRowid);
  }

  private cancelPending(flow: ConfirmFlowRow, status = 'CANCELLED') {
    this.db.prepare(`UPDATE confirm_tasks SET status = ?, done_at = ? WHERE flow_id = ? AND status = 'PENDING'`).run(status, nowIso(), flow.id);
  }

  private loadPending(taskId: number): { task: ConfirmTaskRow; flow: ConfirmFlowRow } {
    const task = this.task(taskId);
    if (!task) throw new FlowError(404, '待办不存在');
    const flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(task.flow_id) as ConfirmFlowRow;
    if (task.status !== 'PENDING' || flow.status !== 'RUNNING') throw new FlowError(409, '该待办已处理');
    const me = currentUser();
    if (!me || (me.id !== task.handler_id && !(me.id === 0 && task.handler_id === 0))) throw new FlowError(403, '只有当前处理人可以操作');
    return { task, flow };
  }

  // ---------------- 写入（调用方负责事务时用 *InTx） ----------------
  /** 发起（或退回、撤回后重新发起，新一轮） */
  start(bizType: ConfirmBizType, bizId: number, input: { submitterId: number; amount?: number | null; warehouseId?: number | null; bizNo: string; title: string }) {
    const config = this.config(bizType);
    const { steps, skipped } = activeConfirmSteps(config, input.amount ?? null);
    // 全部关闭：仍建确认记录（留痕），提交即通过，业务回调在同一事务内生效
    const off = confirmStepsOff(config);
    const existing = this.flow(bizType, bizId);
    if (existing && existing.status === 'RUNNING') throw new FlowError(409, '已在确认中');
    let flow: ConfirmFlowRow;
    if (existing) {
      this.db.prepare(`
        UPDATE confirm_flows SET round_no = round_no + 1, steps_snapshot_json = ?, status = 'RUNNING', current_seq = NULL, submitter_id = ?, amount = ?, warehouse_id = ?,
          biz_no = ?, title = ?, started_at = ?, finished_at = NULL WHERE id = ?
      `).run(JSON.stringify(steps), input.submitterId, input.amount ?? null, input.warehouseId ?? null, input.bizNo, input.title, nowIso(), existing.id);
      flow = this.flow(bizType, bizId)!;
    } else {
      const id = Number(this.db.prepare(`
        INSERT INTO confirm_flows (biz_type, biz_id, steps_snapshot_json, status, submitter_id, amount, warehouse_id, biz_no, title, started_at)
        VALUES (?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?, ?)
      `).run(bizType, bizId, JSON.stringify(steps), input.submitterId, input.amount ?? null, input.warehouseId ?? null, input.bizNo, input.title, nowIso()).lastInsertRowid);
      flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(id) as ConfirmFlowRow;
    }
    this.log(flow, 'SUBMIT', { comment: skipped.length ? `金额未达门槛，跳过：${skipped.map((s) => s.name).join('、')}` : null });
    if (off) this.log(flow, 'DIRECT', { comment: DIRECT_EFFECT_TEXT });
    this.arrive(flow, 0);
    return this.flow(bizType, bizId)!;
  }

  approve(taskId: number, comment?: string | null) {
    this.db.transaction(() => {
      const { task, flow } = this.loadPending(taskId);
      this.db.prepare(`UPDATE confirm_tasks SET status = 'DONE', done_at = ?, done_by = ?, comment = ? WHERE id = ?`).run(nowIso(), actorId(), comment ?? null, task.id);
      this.db.prepare(`UPDATE confirm_tasks SET status = 'CANCELLED', done_at = ? WHERE flow_id = ? AND step_seq = ? AND round_no = ? AND status = 'PENDING'`).run(nowIso(), flow.id, task.step_seq, task.round_no);
      this.log(flow, 'APPROVE', { taskId: task.id, comment: comment ?? task.step_name });
      const index = this.steps(flow).findIndex((s) => s.seq === task.step_seq);
      this.arrive(flow, index + 1);
    })();
  }

  returnTask(taskId: number, comment: string) {
    if (!comment || !String(comment).trim()) throw new FlowError(400, '请填写退回原因');
    this.db.transaction(() => {
      const { task, flow } = this.loadPending(taskId);
      this.db.prepare(`UPDATE confirm_tasks SET status = 'RETURNED', done_at = ?, done_by = ?, comment = ? WHERE id = ?`).run(nowIso(), actorId(), comment, task.id);
      this.cancelPending(flow);
      flow.status = 'RETURNED';
      flow.finished_at = nowIso();
      this.save(flow);
      this.log(flow, 'RETURN', { taskId: task.id, comment });
      this.hooks.get(flow.biz_type)?.returned?.(flow.biz_id, comment);
      this.emit(flow, 'CONFIRM_RESULT', [flow.submitter_id], { result: 'RETURNED', step_name: task.step_name, comment });
    })();
  }

  reject(taskId: number, comment: string) {
    if (!comment || !String(comment).trim()) throw new FlowError(400, '请填写不同意的原因');
    this.db.transaction(() => {
      const { task, flow } = this.loadPending(taskId);
      this.db.prepare(`UPDATE confirm_tasks SET status = 'REJECTED', done_at = ?, done_by = ?, comment = ? WHERE id = ?`).run(nowIso(), actorId(), comment, task.id);
      this.cancelPending(flow);
      flow.status = 'REJECTED';
      flow.finished_at = nowIso();
      this.save(flow);
      this.log(flow, 'REJECT', { taskId: task.id, comment });
      this.hooks.get(flow.biz_type)?.rejected?.(flow.biz_id, comment);
      this.emit(flow, 'CONFIRM_RESULT', [flow.submitter_id], { result: 'REJECTED', step_name: task.step_name, comment });
    })();
  }

  /** 转交：原任务 TRANSFERRED，接手人得到同一时限的新任务 */
  private transferInTx(task: ConfirmTaskRow, flow: ConfirmFlowRow, toUserId: number, action: string, reason: string, opts: { timing?: { warn_at: string | null; due_at: string | null }; principalId?: number | null } = {}) {
    const uc = this.deps.userContext(nowIso());
    if (!uc.activeUserIds.has(toUserId)) throw new FlowError(400, '接手人需为在职用户');
    if (toUserId === task.handler_id) throw new FlowError(400, '不能转交给自己');
    this.db.prepare(`UPDATE confirm_tasks SET status = 'TRANSFERRED', done_at = ?, done_by = ?, comment = ? WHERE id = ?`).run(nowIso(), actorId(), reason, task.id);
    const id = Number(this.db.prepare(`
      INSERT INTO confirm_tasks (flow_id, biz_type, biz_id, round_no, step_seq, step_name, handler_id, principal_id, status, arrived_at, warn_at, due_at, from_task_id, forwarded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
    `).run(
      task.flow_id, task.biz_type, task.biz_id, task.round_no, task.step_seq, task.step_name, toUserId, opts.principalId ?? null, task.arrived_at,
      opts.timing ? opts.timing.warn_at : task.warn_at, opts.timing ? opts.timing.due_at : task.due_at, task.id, action === 'FORWARD' ? nowIso() : null
    ).lastInsertRowid);
    this.log(flow, action, { taskId: id, comment: `${userName(this.db, task.handler_id)} → ${userName(this.db, toUserId)}${reason ? `：${reason}` : ''}` });
    this.emit(flow, action === 'FORWARD' ? 'CONFIRM_FORWARDED' : 'CONFIRM_ARRIVED', action === 'FORWARD' ? [toUserId, task.handler_id] : [toUserId], {
      confirm_task_id: id, step_name: task.step_name, due_at: opts.timing ? opts.timing.due_at : task.due_at, reason,
    });
    return id;
  }

  transfer(taskId: number, toUserId: number, reason: string) {
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写转交原因');
    this.db.transaction(() => {
      const { task, flow } = this.loadPending(taskId);
      this.transferInTx(task, flow, Number(toUserId), 'TRANSFER', reason);
    })();
  }

  /** 发起人撤回（确认中） */
  withdraw(bizType: ConfirmBizType, bizId: number) {
    const flow = this.flow(bizType, bizId);
    if (!flow || flow.status !== 'RUNNING') throw new FlowError(409, '当前不在确认中');
    const me = currentUser();
    if (!me || (me.id !== flow.submitter_id && !me.roles.includes(ADMIN_ROLE))) throw new FlowError(403, '只有发起人可以撤回');
    this.cancelPending(flow);
    flow.status = 'WITHDRAWN';
    flow.finished_at = nowIso();
    this.save(flow);
    this.log(flow, 'WITHDRAW');
    this.hooks.get(flow.biz_type)?.withdrawn?.(flow.biz_id);
  }

  /** 单据作废时取消确认 */
  cancel(bizType: ConfirmBizType, bizId: number, reason: string) {
    const flow = this.flow(bizType, bizId);
    if (!flow || flow.status !== 'RUNNING') return;
    this.cancelPending(flow);
    flow.status = 'CANCELLED';
    flow.finished_at = nowIso();
    this.save(flow);
    this.log(flow, 'CANCEL', { comment: reason });
  }

  /** 管理员干预：换处理人、跳过当前环节（原因必填） */
  intervene(taskId: number, input: { action: 'REASSIGN' | 'SKIP'; to_user_id?: number; reason: string }) {
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写干预原因');
    this.db.transaction(() => {
      const task = this.task(taskId);
      if (!task || task.status !== 'PENDING') throw new FlowError(409, '该待办已处理');
      const flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(task.flow_id) as ConfirmFlowRow;
      if (input.action === 'REASSIGN') {
        this.transferInTx(task, flow, Number(input.to_user_id), 'INTERVENE_REASSIGN', input.reason);
      } else if (input.action === 'SKIP') {
        this.db.prepare(`UPDATE confirm_tasks SET status = 'SKIPPED', done_at = ?, done_by = ?, comment = ? WHERE flow_id = ? AND step_seq = ? AND round_no = ? AND status = 'PENDING'`)
          .run(nowIso(), actorId(), input.reason, flow.id, task.step_seq, task.round_no);
        this.log(flow, 'INTERVENE_SKIP', { taskId: task.id, comment: `跳过「${task.step_name}」：${input.reason}` });
        const index = this.steps(flow).findIndex((s) => s.seq === task.step_seq);
        this.arrive(flow, index + 1);
      } else throw new FlowError(400, '干预方式不合法');
      this.emit(flow, 'CONFIRM_INTERVENED', [flow.submitter_id, task.handler_id], { step_name: task.step_name, reason: input.reason });
    })();
  }

  // ---------------- 调度：预警、超时、超时转交、代理生效 ----------------
  runScheduler(nowDate: Date = new Date()) {
    const now = nowDate.toISOString();
    const cal = this.deps.calendar();
    const result = { warned: 0, overdue: 0, forwarded: 0, delegated: 0 };
    this.db.transaction(() => {
      const uc = this.deps.userContext(now);
      const pending = this.db.prepare(`SELECT * FROM confirm_tasks WHERE status = 'PENDING' ORDER BY id`).all() as ConfirmTaskRow[];
      for (const t of pending) {
        const flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(t.flow_id) as ConfirmFlowRow;
        if (!flow || flow.status !== 'RUNNING') continue;
        if (t.warn_at && t.warn_at <= now && !t.warned_at && (!t.due_at || t.due_at > now)) {
          this.db.prepare('UPDATE confirm_tasks SET warned_at = ? WHERE id = ?').run(now, t.id);
          this.emit(flow, 'CONFIRM_WARN', [t.handler_id], { confirm_task_id: t.id, step_name: t.step_name, due_at: t.due_at });
          result.warned++;
        }
        if (!t.due_at || t.due_at > now) continue;
        const repeatAt = t.overdue_notified_at ? nextWorkdayStart(t.overdue_notified_at, cal).toISOString() : null;
        if (!t.overdue_notified_at || (repeatAt && repeatAt <= now)) {
          this.db.prepare('UPDATE confirm_tasks SET overdue_notified_at = ? WHERE id = ?').run(now, t.id);
          const hours = Math.round(workHoursBetween(t.due_at, now, cal) * 10) / 10;
          this.emit(flow, 'CONFIRM_OVERDUE', t.overdue_notified_at ? [t.handler_id] : [t.handler_id, flow.submitter_id], { confirm_task_id: t.id, step_name: t.step_name, overdue_work_hours: hours });
          result.overdue++;
        }
        const step = this.steps(flow).find((s) => s.seq === t.step_seq);
        if (!step || step.overdue_action !== 'FORWARD' || t.forwarded_at) continue;
        if (workHoursBetween(t.due_at, now, cal) < Number(step.forward_after_work_hours ?? 0)) continue;
        let target: number | null = null;
        if (step.forward_to_type === 'USER') target = step.forward_to_user_id ?? null;
        else {
          const m = uc.managerOf.get(t.principal_id ?? t.handler_id) ?? null;
          target = m && uc.activeUserIds.has(m) ? m : uc.adminIds[0] ?? null;
        }
        if (target == null || !uc.activeUserIds.has(target) || target === t.handler_id) continue;
        const due = computeDue(now, { time_limit: step.time_limit ?? null, time_unit: step.time_unit ?? null }, cal);
        this.transferInTx(t, flow, target, 'FORWARD', '超时自动转交', { timing: { warn_at: due?.warn_at ?? null, due_at: due?.due_at ?? null } });
        result.forwarded++;
      }
      // 代理生效：被代理人名下的待办转给代理人
      const delegations = this.db.prepare(`SELECT * FROM user_delegations WHERE status = 'ACTIVE' AND start_at <= ? AND end_at > ?`).all(now, now) as any[];
      for (const d of delegations) {
        if (!uc.activeUserIds.has(d.delegate_user_id)) continue;
        for (const t of this.db.prepare(`SELECT * FROM confirm_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(d.user_id) as ConfirmTaskRow[]) {
          const flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(t.flow_id) as ConfirmFlowRow;
          this.transferInTx(t, flow, d.delegate_user_id, 'DELEGATE_OUT', '代理期内转给代理人', { principalId: d.user_id });
          result.delegated++;
        }
      }
    })();
    return result;
  }

  /** 停用交接：名下全部待办转给接手人 */
  transferAllPending(fromUserId: number, toUserId: number, reason: string) {
    for (const t of this.db.prepare(`SELECT * FROM confirm_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(fromUserId) as ConfirmTaskRow[]) {
      const flow = this.db.prepare('SELECT * FROM confirm_flows WHERE id = ?').get(t.flow_id) as ConfirmFlowRow;
      this.transferInTx(t, flow, toUserId, 'TRANSFER', reason);
    }
  }

  hookOf(bizType: ConfirmBizType) {
    return this.hooks.get(bizType);
  }
}

