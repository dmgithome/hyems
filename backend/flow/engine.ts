// --------------------------------------------
// 合同流程引擎：状态变化与事务（S2）
// 规则判断全部在 shared/domain/contractFlow.ts；这里负责读写库、事件与日志。
// 读合同执行事实、改合同状态、记版本、应用变更由 server.ts 通过 ContractOps 注入。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { ADMIN_ROLE } from '../../shared/domain/permissions';
import type { RuleViolation } from '../../shared/domain/org';
import {
  AUTO_PASS_TEXT,
  assertNotDeadlocked,
  decideResubmit,
  evaluateAutoCondition,
  findUnconfiguredSteps,
  isStepDone,
  resolveHandlers,
  resolveStepHandlers,
  shouldAutoPass,
  validateFlowConfig,
  type ContractFacts,
  type FlowPhase,
  type FlowStatus,
  type FlowStepConfig,
  type HandlerContext,
  type ResolvedHandler,
  type TaskStatus,
} from '../../shared/domain/contractFlow';
import { addWorkHours, computeDue, DEFAULT_WORK_CALENDAR, type WorkCalendar } from '../../shared/domain/workCalendar';
import { currentUser, type AuthUser } from '../auth/context';
import { isAuthOff } from '../auth/schema';
import { hasAttachment } from './attachments';
import {
  bizTypeOf,
  contractBrief,
  contractTableOf,
  emitEvent,
  FlowError,
  nowIso,
  transferTask,
  userName,
  writeFlowLog,
  type ContractKindCode,
} from './common';

// --------------------------------------------
// 注入接口
// --------------------------------------------
export interface ContractInfo {
  id: number;
  type: ContractKindCode;
  contract_no: string;
  title: string;
  audit_status: string;
  owner_id: number | null;
  created_by_id: number | null;
  dates: Record<string, string | null>;
}

export interface ContractOps {
  info(type: ContractKindCode, id: number): ContractInfo | null;
  /** 提交前校验：至少一条明细、总额 = 货值 + 调整、总额 ≥ 已收付款与已开票 */
  validateForSubmit(type: ContractKindCode, id: number): RuleViolation[];
  /** 关键内容（稳定序列化，引擎取 sha256） */
  keyContent(type: ContractKindCode, id: number): string;
  facts(type: ContractKindCode, id: number): ContractFacts;
  /** 使条件首次满足的单据号 */
  evidenceDocNo(type: ContractKindCode, id: number, condition: string): string | null;
  hasExecutionOrFinance(type: ContractKindCode, id: number): boolean;
  /** 直接写合同审核状态并留痕（流程引擎专用；revoke 为撤销审核受控转换） */
  setAuditStatus(
    type: ContractKindCode,
    id: number,
    next: string,
    opts?: { approvedBy?: string | null; approvedById?: number | null; approvedAt?: string | null; reason?: string; revoke?: boolean }
  ): void;
  recordVersion(type: ContractKindCode, id: number, action: string, opts?: { reason?: string; changeRequestId?: number }): void;
  currentVersionNo(type: ContractKindCode, id: number): number;
  /** 校验变更内容并算出 diff，不写库（失败抛 FlowError） */
  dryRunChange(type: ContractKindCode, id: number, body: Record<string, unknown>): { diff: unknown };
  /** 写入变更（失败抛 FlowError），在调用方事务内执行 */
  applyChange(type: ContractKindCode, id: number, body: Record<string, unknown>, opts: { changeRequestId: number; reason: string }): void;
}

// --------------------------------------------
// 行类型
// --------------------------------------------
export interface FlowRow {
  id: number;
  contract_type: ContractKindCode;
  contract_id: number;
  round_no: number;
  steps_snapshot_json: string;
  status: FlowStatus;
  phase: FlowPhase;
  current_seq: number | null;
  resume_seq: number | null;
  key_hash: string | null;
  urgent: number;
  submitter_id: number;
  submitted_at: string;
  returned_at: string | null;
  stuck_notified_at: string | null;
  finished_at: string | null;
}

export interface TaskRow {
  id: number;
  flow_id: number;
  contract_type: ContractKindCode;
  contract_id: number;
  round_no: number;
  step_seq: number;
  step_name: string;
  step_kind: FlowStepConfig['kind'];
  task_type: 'NORMAL' | 'RESUBMIT' | 'CHANGE' | 'REVOKE_CONFIRM';
  batch: number;
  change_request_id: number | null;
  handler_id: number;
  principal_id: number | null;
  status: TaskStatus;
  arrived_at: string;
  warn_at: string | null;
  due_at: string | null;
  done_at: string | null;
  done_by: number | null;
  comment: string | null;
  evidence_doc_no: string | null;
  reopen_count: number;
  warned_at: string | null;
  overdue_notified_at: string | null;
  forwarded_at: string | null;
  urge_count: number;
  last_urged_at: string | null;
}

export interface ChangeRequestRow {
  id: number;
  change_no: string;
  kind: 'MODIFY' | 'TERMINATE' | 'REVOKE_APPROVAL';
  contract_type: ContractKindCode;
  contract_id: number;
  base_version_no: number;
  patch_json: string | null;
  lines_json: string | null;
  diff_json: string | null;
  reason: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'RETURNED' | 'REJECTED' | 'WITHDRAWN' | 'APPLY_FAILED';
  apply_error: string | null;
  steps_snapshot_json: string;
  current_seq: number | null;
  created_by_id: number;
  created_at: string;
}

const APPROVED_STATUSES: TaskStatus[] = ['DONE', 'OFFLINE'];
const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const stepFromRow = (r: any): FlowStepConfig => ({
  id: r.id,
  seq: r.seq,
  name: r.name,
  kind: r.kind,
  handler_type: r.handler_type,
  handler_user_ids: parseJson<number[]>(r.handler_user_ids, []),
  pass_mode: r.pass_mode,
  time_limit: r.time_limit,
  time_unit: r.time_unit,
  due_date_field: r.due_date_field,
  overdue_action: r.overdue_action,
  forward_to_type: r.forward_to_type,
  forward_to_user_id: r.forward_to_user_id,
  forward_after_work_hours: r.forward_after_work_hours,
  required_attachment_kind: r.required_attachment_kind,
  auto_condition: r.auto_condition,
  auto_condition_param: r.auto_condition_param,
  hint: r.hint,
  enabled: Boolean(r.enabled),
});

export class FlowEngine {
  constructor(public db: Database.Database, public ops: ContractOps) {}

  // ==========================================================
  // 读取
  // ==========================================================
  calendar(): WorkCalendar {
    const s = this.db.prepare('SELECT * FROM work_calendar_settings WHERE id = 1').get() as any;
    const days = this.db.prepare('SELECT date, is_workday FROM work_calendar_days').all() as any[];
    return {
      segments: parseJson(s?.segments_json, DEFAULT_WORK_CALENDAR.segments),
      workdays: parseJson(s?.default_workdays, DEFAULT_WORK_CALENDAR.workdays),
      overrides: Object.fromEntries(days.map((d) => [d.date, Boolean(d.is_workday)])),
      utcOffsetMinutes: DEFAULT_WORK_CALENDAR.utcOffsetMinutes,
    };
  }

  configSteps(type: ContractKindCode): FlowStepConfig[] {
    return (this.db.prepare('SELECT * FROM contract_flow_steps WHERE contract_type = ? ORDER BY seq').all(type) as any[]).map(stepFromRow);
  }

  settings(type: ContractKindCode): { change_step_seqs: 'ALL' | number[]; stuck_returned_work_hours: number } {
    const row = this.db.prepare('SELECT * FROM contract_flow_settings WHERE contract_type = ?').get(type) as any;
    return {
      change_step_seqs: parseJson<'ALL' | number[]>(row?.change_step_seqs, 'ALL'),
      stuck_returned_work_hours: Number(row?.stuck_returned_work_hours ?? 15),
    };
  }

  userContext(at: string) {
    const users = this.db.prepare('SELECT id, manager_id, status FROM users').all() as any[];
    const activeUserIds = new Set<number>(users.filter((u) => u.status === 'ACTIVE').map((u) => u.id));
    const managerOf = new Map<number, number | null>(users.map((u) => [u.id, u.manager_id ?? null]));
    const delegations = this.db.prepare("SELECT * FROM user_delegations WHERE status = 'ACTIVE'").all() as any[];
    const adminIds = (this.db.prepare(`
      SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id WHERE r.role_code = ? AND u.status = 'ACTIVE' ORDER BY u.id
    `).all(ADMIN_ROLE) as any[]).map((r) => r.id as number);
    if (isAuthOff()) {
      // 测试模式：内置用户 Admin（id 0）视为在职的系统管理员
      activeUserIds.add(0);
      adminIds.push(0);
    }
    return { activeUserIds, managerOf, delegations, adminIds, at };
  }

  getFlow(type: ContractKindCode, id: number): FlowRow | undefined {
    return this.db.prepare('SELECT * FROM contract_flows WHERE contract_type = ? AND contract_id = ?').get(type, id) as FlowRow | undefined;
  }

  getFlowById(id: number): FlowRow | undefined {
    return this.db.prepare('SELECT * FROM contract_flows WHERE id = ?').get(id) as FlowRow | undefined;
  }

  stepsOf(flow: FlowRow): FlowStepConfig[] {
    return parseJson<FlowStepConfig[]>(flow.steps_snapshot_json, []);
  }

  getTask(id: number): TaskRow | undefined {
    return this.db.prepare('SELECT * FROM contract_flow_tasks WHERE id = ?').get(id) as TaskRow | undefined;
  }

  getChangeRequest(id: number): ChangeRequestRow | undefined {
    return this.db.prepare('SELECT * FROM contract_change_requests WHERE id = ?').get(id) as ChangeRequestRow | undefined;
  }

  /** 某环节最新一批普通任务 */
  latestBatch(flowId: number, round: number, seq: number): TaskRow[] {
    const max = (this.db.prepare(`
      SELECT MAX(batch) AS b FROM contract_flow_tasks WHERE flow_id = ? AND round_no = ? AND step_seq = ? AND task_type = 'NORMAL'
    `).get(flowId, round, seq) as any)?.b;
    if (!max) return [];
    return this.db.prepare(`
      SELECT * FROM contract_flow_tasks WHERE flow_id = ? AND round_no = ? AND step_seq = ? AND task_type = 'NORMAL' AND batch = ? ORDER BY id
    `).all(flowId, round, seq, max) as TaskRow[];
  }

  pendingTasks(flowId: number): TaskRow[] {
    return this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE flow_id = ? AND status = 'PENDING' ORDER BY id`).all(flowId) as TaskRow[];
  }

  stepDone(flow: FlowRow, step: FlowStepConfig): boolean {
    const tasks = this.latestBatch(flow.id, flow.round_no, step.seq);
    return tasks.length > 0 && isStepDone(step.kind, step.pass_mode, tasks);
  }

  contractInfo(type: ContractKindCode, id: number): ContractInfo {
    const info = this.ops.info(type, id);
    if (!info) throw new FlowError(404, '合同不存在');
    return info;
  }

  // ==========================================================
  // 内部：写入
  // ==========================================================
  private me(): AuthUser {
    const user = currentUser();
    if (!user) throw new FlowError(401, '请先登录');
    return user;
  }

  private isAdmin(user: AuthUser) {
    return user.roles.includes(ADMIN_ROLE);
  }

  /** 事务包装：返回可执行函数，调用处 this.tx(() => {...})() */
  tx<T>(fn: () => T): () => T {
    return this.db.transaction(fn) as unknown as () => T;
  }

  private saveFlow(flow: FlowRow) {
    this.db.prepare(`
      UPDATE contract_flows SET round_no = ?, steps_snapshot_json = ?, status = ?, phase = ?, current_seq = ?, resume_seq = ?, key_hash = ?,
        urgent = ?, submitter_id = ?, submitted_at = ?, returned_at = ?, stuck_notified_at = ?, finished_at = ?
      WHERE id = ?
    `).run(
      flow.round_no, flow.steps_snapshot_json, flow.status, flow.phase, flow.current_seq, flow.resume_seq, flow.key_hash,
      flow.urgent, flow.submitter_id, flow.submitted_at, flow.returned_at, flow.stuck_notified_at, flow.finished_at, flow.id
    );
  }

  handlerContext(flow: { submitter_id: number }, info: ContractInfo, at = nowIso()): HandlerContext {
    const uc = this.userContext(at);
    return {
      ownerId: info.owner_id,
      submitterId: flow.submitter_id,
      managerOf: uc.managerOf,
      activeUserIds: uc.activeUserIds,
      delegations: uc.delegations,
      adminIds: uc.adminIds,
      fallbackAdminId: 0,
      at,
    };
  }

  private eventPayload(flow: { contract_type: ContractKindCode; contract_id: number; urgent?: number }, extra: Record<string, unknown> = {}) {
    const brief = contractBrief(this.db, flow.contract_type, flow.contract_id);
    return {
      contract_type: flow.contract_type,
      contract_id: flow.contract_id,
      contract_no: brief?.contract_no,
      contract_name: brief?.title,
      urgent: Boolean(flow.urgent),
      ...extra,
    };
  }

  emit(flow: FlowRow | { contract_type: ContractKindCode; contract_id: number; urgent?: number }, eventType: string, receivers: number[], extra: Record<string, unknown> = {}) {
    emitEvent(this.db, eventType, {
      bizType: bizTypeOf(flow.contract_type),
      bizId: flow.contract_id,
      receivers,
      urgent: Boolean(flow.urgent),
      payload: this.eventPayload(flow, extra),
    });
  }

  /** 生成任务并发到达事件 */
  private createTasks(
    flow: FlowRow,
    step: FlowStepConfig,
    handlers: ResolvedHandler[],
    opts: { taskType?: TaskRow['task_type']; batch?: number; changeRequestId?: number | null; reopenCount?: number; arrivedAt?: string } = {}
  ): number[] {
    const info = this.contractInfo(flow.contract_type, flow.contract_id);
    const arrived = opts.arrivedAt ?? nowIso();
    const due = computeDue(arrived, step, this.calendar(), info.dates);
    const taskType = opts.taskType ?? 'NORMAL';
    const batch = opts.batch ?? (taskType === 'NORMAL'
      ? Number((this.db.prepare(`SELECT MAX(batch) AS b FROM contract_flow_tasks WHERE flow_id = ? AND round_no = ? AND step_seq = ? AND task_type = 'NORMAL'`).get(flow.id, flow.round_no, step.seq) as any)?.b || 0) + 1
      : 1);
    const ins = this.db.prepare(`
      INSERT INTO contract_flow_tasks (
        flow_id, contract_type, contract_id, round_no, step_seq, step_name, step_kind, task_type, batch, change_request_id,
        handler_id, principal_id, status, arrived_at, warn_at, due_at, reopen_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)
    `);
    const ids = handlers.map((h) => Number(ins.run(
      flow.id, flow.contract_type, flow.contract_id, flow.round_no, step.seq, step.name, step.kind, taskType, batch,
      opts.changeRequestId ?? null, h.handler_id, h.principal_id, arrived, due?.warn_at ?? null, due?.due_at ?? null, opts.reopenCount ?? 0
    ).lastInsertRowid));
    handlers.forEach((h, i) => {
      this.emit(flow, 'TASK_ARRIVED', [h.handler_id], {
        task_id: ids[i], step_name: step.name, step_kind: step.kind, task_type: taskType, due_at: due?.due_at ?? null,
        on_behalf_of: h.principal_id, change_request_id: opts.changeRequestId ?? null,
      });
    });
    return ids;
  }

  private closeTask(taskId: number, status: TaskStatus, input: { comment?: string | null; evidence?: string | null; offline?: { approver: string; date: string } } = {}): boolean {
    return this.db.prepare(`
      UPDATE contract_flow_tasks SET status = ?, done_at = ?, done_by = ?, comment = COALESCE(?, comment), evidence_doc_no = COALESCE(?, evidence_doc_no),
        offline_approver = COALESCE(?, offline_approver), offline_date = COALESCE(?, offline_date)
      WHERE id = ? AND status = 'PENDING'
    `).run(
      status, nowIso(), currentUser()?.id ?? null, input.comment ?? null, input.evidence ?? null,
      input.offline?.approver ?? null, input.offline?.date ?? null, taskId
    ).changes > 0;
  }

  /** 同一环节同批其余待办（任一人通过、退回、不同意后）关闭 */
  private closeSiblings(task: TaskRow, status: TaskStatus = 'CANCELLED') {
    const siblings = this.db.prepare(`
      SELECT id FROM contract_flow_tasks
      WHERE flow_id = ? AND round_no = ? AND step_seq = ? AND task_type = ? AND batch = ? AND status = 'PENDING' AND id != ?
        AND COALESCE(change_request_id, 0) = COALESCE(?, 0)
    `).all(task.flow_id, task.round_no, task.step_seq, task.task_type, task.batch, task.id, task.change_request_id) as any[];
    for (const s of siblings) this.closeTask(s.id, status);
  }

  /** 关闭流程中全部待办（撤回、退回发起人、不同意、撤销审核、作废、终止） */
  private closeAllPending(flow: FlowRow, status: TaskStatus, opts: { includeChange?: boolean } = {}) {
    const rows = this.db.prepare(`
      SELECT id FROM contract_flow_tasks WHERE flow_id = ? AND status = 'PENDING' ${opts.includeChange ? '' : 'AND change_request_id IS NULL'}
    `).all(flow.id) as any[];
    for (const r of rows) this.closeTask(r.id, status);
  }

  /** 审批阶段结束：合同变为已审核，记录最后一位同意人与版本（期初导入：换原因、不发通知） */
  private enterExecution(flow: FlowRow, opts: { reason?: string; silent?: boolean } = {}) {
    if (flow.phase !== 'APPROVAL') return;
    const reason = opts.reason ?? '合同流程审批通过';
    flow.phase = 'EXECUTION';
    this.saveFlow(flow);
    const approveSeqs = this.stepsOf(flow).filter((s) => s.kind === 'APPROVE').map((s) => s.seq);
    const last = this.db.prepare(`
      SELECT * FROM contract_flow_tasks
      WHERE flow_id = ? AND round_no = ? AND task_type = 'NORMAL' AND status IN ('DONE', 'OFFLINE', 'AUTO_PASSED', 'SKIPPED')
        AND step_seq IN (${approveSeqs.map(() => '?').join(',') || 'NULL'})
      ORDER BY done_at DESC, id DESC LIMIT 1
    `).get(flow.id, flow.round_no, ...approveSeqs) as TaskRow | undefined;
    const approverId = last ? (last.status === 'SKIPPED' ? last.done_by : last.handler_id) : currentUser()?.id ?? null;
    const approvedAt = nowIso();
    this.ops.setAuditStatus(flow.contract_type, flow.contract_id, 'APPROVED', {
      approvedBy: userName(this.db, approverId),
      approvedById: approverId && approverId > 0 ? approverId : null,
      approvedAt,
      reason,
    });
    this.ops.recordVersion(flow.contract_type, flow.contract_id, 'AUDIT_STATUS', { reason });
    writeFlowLog(this.db, flow.id, 'APPROVED', { payload: { round_no: flow.round_no }, ...(opts.silent ? { comment: reason } : {}) });
    if (opts.silent) return;
    const info = this.contractInfo(flow.contract_type, flow.contract_id);
    this.emit(flow, 'APPROVED', [flow.submitter_id, info.owner_id ?? 0]);
  }

  private maybeComplete(flow: FlowRow) {
    if (flow.status !== 'RUNNING') return;
    const steps = this.stepsOf(flow);
    if (this.pendingTasks(flow.id).some((t) => t.change_request_id == null)) return;
    if (!steps.every((s) => this.stepDone(flow, s))) return;
    if (flow.phase === 'APPROVAL') this.enterExecution(flow);
    flow.status = 'COMPLETED';
    flow.phase = 'DONE';
    flow.finished_at = nowIso();
    this.saveFlow(flow);
    writeFlowLog(this.db, flow.id, 'FLOW_COMPLETE');
  }

  /** 前一审批环节的实际同意人（用于“连续同一人自动通过”） */
  private prevApprovers(flow: FlowRow, index: number): number[] | null {
    const steps = this.stepsOf(flow);
    const prev = steps[index - 1];
    if (!prev || prev.kind !== 'APPROVE') return null;
    const tasks = this.latestBatch(flow.id, flow.round_no, prev.seq).filter((t) => ['DONE', 'OFFLINE', 'AUTO_PASSED'].includes(t.status));
    return tasks.length ? tasks.map((t) => t.handler_id) : null;
  }

  /** 自动环节：读事实求值 */
  private autoMet(flow: FlowRow, step: FlowStepConfig): boolean {
    return evaluateAutoCondition(step.auto_condition, step.auto_condition_param, this.ops.facts(flow.contract_type, flow.contract_id));
  }

  /**
   * 从第 index 个环节开始依次到达：审批环节可自动通过、自动环节条件已满足则直接完成，
   * 直到停在需要人处理或条件未满足的环节，或流程结束。
   */
  arriveFrom(flow: FlowRow, index: number) {
    const steps = this.stepsOf(flow);
    let i = index;
    while (i < steps.length) {
      const step = steps[i];
      if (flow.phase === 'APPROVAL' && step.kind !== 'APPROVE') this.enterExecution(flow);
      const info = this.contractInfo(flow.contract_type, flow.contract_id);
      const ctx = this.handlerContext(flow, info);
      const { handlers, noHandler } = resolveStepHandlers(step, ctx);
      const ids = this.createTasks(flow, step, handlers);
      flow.current_seq = step.seq;
      this.saveFlow(flow);
      if (noHandler) {
        writeFlowLog(this.db, flow.id, 'NO_HANDLER', { taskId: ids[0], payload: { step_name: step.name } });
        this.emit(flow, 'NO_HANDLER', handlers.map((h) => h.handler_id), { step_name: step.name, message: '请修改流程或指定处理人' });
      }
      if (step.kind === 'APPROVE') {
        const reason = shouldAutoPass('APPROVE', handlers.map((h) => h.handler_id), flow.submitter_id, this.prevApprovers(flow, i));
        if (reason) {
          ids.forEach((id) => this.closeTask(id, 'AUTO_PASSED', { comment: AUTO_PASS_TEXT[reason] }));
          writeFlowLog(this.db, flow.id, 'AUTO_PASS', { taskId: ids[0], comment: AUTO_PASS_TEXT[reason], payload: { step_name: step.name } });
          i++;
          continue;
        }
        return;
      }
      if (step.kind === 'AUTO' && this.autoMet(flow, step)) {
        const evidence = this.ops.evidenceDocNo(flow.contract_type, flow.contract_id, step.auto_condition || '');
        ids.forEach((id, n) => (n === 0 ? this.closeTask(id, 'DONE', { evidence, comment: '条件已满足' }) : this.closeTask(id, 'CANCELLED')));
        writeFlowLog(this.db, flow.id, 'AUTO_COMPLETE', { taskId: ids[0], payload: { step_name: step.name, evidence_doc_no: evidence } });
        i++;
        continue;
      }
      return;
    }
    if (flow.phase === 'APPROVAL') this.enterExecution(flow);
    this.maybeComplete(flow);
  }

  /** 环节完成后：是当前环节则推进，否则（重开的旧环节）只检查是否全部完成 */
  private advanceAfter(flow: FlowRow, stepSeq: number) {
    const steps = this.stepsOf(flow);
    const index = steps.findIndex((s) => s.seq === stepSeq);
    if (stepSeq === flow.current_seq) this.arriveFrom(flow, index + 1);
    else this.maybeComplete(flow);
  }

  private checkDeadlock(flow: FlowRow | undefined) {
    if (!flow) return;
    const fresh = this.getFlowById(flow.id)!;
    const uc = this.userContext(nowIso());
    const ok = assertNotDeadlocked({
      status: fresh.status,
      phase: fresh.phase,
      pendingHandlerIds: this.pendingTasks(fresh.id).map((t) => t.handler_id),
      submitterId: fresh.submitter_id,
      activeUserIds: uc.activeUserIds,
      adminIds: uc.adminIds,
    });
    if (ok) return;
    const message = `合同流程 #${fresh.id} 无人可处理`;
    if (process.env.NODE_ENV === 'production') {
      console.error(message);
      this.emit(fresh, 'NO_HANDLER', uc.adminIds, { message });
    } else {
      throw new Error(message);
    }
  }

  private keyHash(type: ContractKindCode, id: number) {
    return createHash('sha256').update(this.ops.keyContent(type, id)).digest('hex');
  }

  // ==========================================================
  // 提交、预览
  // ==========================================================
  /** 提交前预览：每个环节解析到人、时限、是否会自动通过 */
  preview(type: ContractKindCode, id: number) {
    const me = this.me();
    const info = this.contractInfo(type, id);
    const steps = this.configSteps(type).filter((s) => s.enabled);
    const ctx = this.handlerContext({ submitter_id: me.id }, info);
    let prevHandlers: number[] | null = null;
    const items = steps.map((step, i) => {
      const unconfigured = step.handler_type === 'USERS' && step.handler_user_ids.length === 0;
      const { handlers, noHandler } = resolveStepHandlers(step, ctx);
      const ids = handlers.map((h) => h.handler_id);
      const autoPass = step.kind === 'APPROVE' ? shouldAutoPass('APPROVE', ids, me.id, i > 0 && steps[i - 1].kind === 'APPROVE' ? prevHandlers : null) : null;
      prevHandlers = step.kind === 'APPROVE' ? ids : null;
      return {
        seq: step.seq, name: step.name, kind: step.kind, pass_mode: step.pass_mode,
        time_limit: step.time_limit, time_unit: step.time_unit, due_date_field: step.due_date_field,
        auto_condition: step.auto_condition, auto_condition_param: step.auto_condition_param,
        handlers: handlers.map((h) => ({ id: h.handler_id, name: userName(this.db, h.handler_id), on_behalf_of: h.principal_id ? userName(this.db, h.principal_id) : null })),
        no_handler: noHandler, unconfigured, auto_pass: autoPass ? AUTO_PASS_TEXT[autoPass] : null,
      };
    });
    const flow = this.getFlow(type, id);
    let resume: { seq: number; name: string } | null = null;
    if (flow && (flow.status === 'RETURNED' || flow.status === 'WITHDRAWN')) {
      const decision = decideResubmit(flow, this.keyHash(type, id));
      if (decision.mode === 'RESUME') resume = { seq: decision.seq, name: this.stepsOf(flow).find((s) => s.seq === decision.seq)?.name ?? '' };
    }
    return {
      steps: items,
      violations: this.ops.validateForSubmit(type, id),
      unconfigured: items.some((s) => s.unconfigured),
      resume,
      audit_status: info.audit_status,
    };
  }

  submit(type: ContractKindCode, id: number, input: { urgent?: boolean } = {}) {
    const me = this.me();
    const info = this.contractInfo(type, id);
    if (!['DRAFT', 'REJECTED'].includes(info.audit_status)) {
      throw new FlowError(409, info.audit_status === 'PENDING_APPROVAL' ? '合同已在审批中' : '当前状态不能提交审批');
    }
    const violations = this.ops.validateForSubmit(type, id);
    if (violations.length) throw new FlowError(400, violations[0].message, violations);
    const config = this.configSteps(type).filter((s) => s.enabled);
    if (config.length === 0 || findUnconfiguredSteps(config).length > 0) {
      // 在事务外通知管理员，提交本身被拒绝
      const uc = this.userContext(nowIso());
      emitEvent(this.db, 'FLOW_CONFIG_INCOMPLETE', {
        bizType: bizTypeOf(type), bizId: id, receivers: uc.adminIds,
        payload: { contract_type: type, contract_id: id, contract_no: info.contract_no, message: '合同流程尚未配置完整，请补充指定人员' },
      });
      throw new FlowError(409, '合同流程尚未配置完整，请联系系统管理员');
    }

    let flowId = 0;
    this.tx(() => {
      const hash = this.keyHash(type, id);
      const existing = this.getFlow(type, id);
      if (existing && existing.status === 'RUNNING') throw new FlowError(409, '合同已在审批中');
      let flow: FlowRow;
      let startIndex = 0;
      let mode: 'NEW' | 'RESUME' | 'NEW_ROUND' = 'NEW';
      if (!existing) {
        const newId = Number(this.db.prepare(`
          INSERT INTO contract_flows (contract_type, contract_id, round_no, steps_snapshot_json, status, phase, key_hash, urgent, submitter_id, submitted_at)
          VALUES (?, ?, 1, ?, 'RUNNING', 'APPROVAL', ?, ?, ?, ?)
        `).run(type, id, JSON.stringify(config), hash, input.urgent ? 1 : 0, me.id, nowIso()).lastInsertRowid);
        flow = this.getFlowById(newId)!;
      } else {
        flow = existing;
        const decision = decideResubmit(existing, hash);
        if (decision.mode === 'RESUME') {
          mode = 'RESUME';
          startIndex = Math.max(0, this.stepsOf(flow).findIndex((s) => s.seq === decision.seq));
        } else {
          mode = 'NEW_ROUND';
          flow.round_no += 1;
          flow.steps_snapshot_json = JSON.stringify(config);
          flow.current_seq = null;
          flow.submitted_at = nowIso();
        }
        flow.status = 'RUNNING';
        flow.phase = 'APPROVAL';
        flow.resume_seq = null;
        flow.returned_at = null;
        flow.stuck_notified_at = null;
        flow.finished_at = null;
        flow.key_hash = hash;
        flow.urgent = input.urgent ? 1 : 0;
        flow.submitter_id = me.id;
        this.saveFlow(flow);
      }
      flowId = flow.id;
      this.db.prepare(`UPDATE ${contractTableOf(type)} SET flow_id = ? WHERE id = ?`).run(flow.id, id);
      this.ops.setAuditStatus(type, id, 'PENDING_APPROVAL', { reason: '提交审批' });
      writeFlowLog(this.db, flow.id, 'SUBMIT', { payload: { round_no: flow.round_no, mode, urgent: Boolean(input.urgent) } });
      this.arriveFrom(flow, startIndex);
    })();
    this.checkDeadlock(this.getFlowById(flowId));
    return flowId;
  }

  // ==========================================================
  // 任务处理
  // ==========================================================
  private loadPendingTaskForActor(taskId: number, kinds?: Array<FlowStepConfig['kind']>, types: Array<TaskRow['task_type']> = ['NORMAL']) {
    const me = this.me();
    const task = this.getTask(taskId);
    if (!task) throw new FlowError(404, '任务不存在');
    if (task.status !== 'PENDING') throw new FlowError(409, '已被处理，请刷新');
    if (task.handler_id !== me.id) throw new FlowError(403, '这一步不在你名下');
    if (!types.includes(task.task_type)) throw new FlowError(400, '该任务不支持此操作');
    if (kinds && !kinds.includes(task.step_kind)) throw new FlowError(400, '该环节不支持此操作');
    const flow = this.getFlowById(task.flow_id)!;
    return { me, task, flow };
  }

  stepOfTask(flow: FlowRow, task: TaskRow): FlowStepConfig {
    if (task.change_request_id) {
      const cr = this.getChangeRequest(task.change_request_id)!;
      return parseJson<FlowStepConfig[]>(cr.steps_snapshot_json, []).find((s) => s.seq === task.step_seq)!;
    }
    return this.stepsOf(flow).find((s) => s.seq === task.step_seq)!;
  }

  private requireAttachment(flow: FlowRow, task: TaskRow, step: FlowStepConfig) {
    if (!step?.required_attachment_kind) return;
    const ok = hasAttachment(this.db, [
      { entity_type: 'FLOW_TASK', entity_id: task.id },
      { entity_type: bizTypeOf(flow.contract_type), entity_id: flow.contract_id },
    ], step.required_attachment_kind);
    if (!ok) throw new FlowError(400, `请先上传必传附件`, { required_attachment_kind: step.required_attachment_kind });
  }

  approve(taskId: number, comment?: string | null) {
    const types: Array<TaskRow['task_type']> = ['NORMAL', 'CHANGE', 'REVOKE_CONFIRM'];
    const { task, flow } = this.loadPendingTaskForActor(taskId, ['APPROVE'], types);
    this.tx(() => {
      const step = this.stepOfTask(flow, task);
      if (task.task_type === 'NORMAL') this.requireAttachment(flow, task, step);
      if (!this.closeTask(task.id, 'DONE', { comment: comment || null })) throw new FlowError(409, '已被处理，请刷新');
      writeFlowLog(this.db, flow.id, task.task_type === 'REVOKE_CONFIRM' ? 'REVOKE_CONFIRM' : 'APPROVE', { taskId: task.id, comment, payload: { step_name: task.step_name, change_request_id: task.change_request_id } });
      if (task.task_type === 'NORMAL') {
        const fresh = this.getFlowById(flow.id)!;
        if (this.stepDone(fresh, step)) {
          this.closeSiblings(task);
          this.advanceAfter(fresh, step.seq);
        }
      } else {
        this.afterChangeTaskApproved(task, step);
      }
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  complete(taskId: number, comment?: string | null) {
    const { task, flow } = this.loadPendingTaskForActor(taskId, ['HANDLE']);
    this.tx(() => {
      const step = this.stepOfTask(flow, task);
      this.requireAttachment(flow, task, step);
      if (!this.closeTask(task.id, 'DONE', { comment: comment || null })) throw new FlowError(409, '已被处理，请刷新');
      writeFlowLog(this.db, flow.id, 'COMPLETE', { taskId: task.id, comment, payload: { step_name: task.step_name } });
      const fresh = this.getFlowById(flow.id)!;
      if (this.stepDone(fresh, step)) {
        this.closeSiblings(task);
        this.advanceAfter(fresh, step.seq);
      }
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  manualConfirm(taskId: number, reason: string) {
    if (!reason || !reason.trim()) throw new FlowError(400, '请填写原因');
    const { task, flow } = this.loadPendingTaskForActor(taskId, ['AUTO']);
    this.tx(() => {
      if (!this.closeTask(task.id, 'MANUAL_CONFIRMED', { comment: reason })) throw new FlowError(409, '已被处理，请刷新');
      this.closeSiblings(task);
      writeFlowLog(this.db, flow.id, 'MANUAL_CONFIRM', { taskId: task.id, comment: reason, payload: { step_name: task.step_name } });
      this.advanceAfter(this.getFlowById(flow.id)!, task.step_seq);
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  /** 评论：通知发起人，环节状态与计时不变 */
  comment(taskId: number, comment: string) {
    if (!comment || !comment.trim()) throw new FlowError(400, '请填写评论');
    const { task, flow } = this.loadPendingTaskForActor(taskId, undefined, ['NORMAL', 'RESUBMIT', 'CHANGE', 'REVOKE_CONFIRM']);
    this.tx(() => {
      writeFlowLog(this.db, flow.id, 'COMMENT', { taskId: task.id, comment, payload: { step_name: task.step_name } });
      this.emit(flow, 'COMMENT', [flow.submitter_id], { step_name: task.step_name, comment, task_id: task.id });
    })();
  }

  /** 主动转交：到达时间与截止时间不变 */
  transfer(taskId: number, toUserId: number, reason: string) {
    if (!reason || !reason.trim()) throw new FlowError(400, '请填写转交原因');
    const { me, task } = this.loadPendingTaskForActor(taskId, undefined, ['NORMAL', 'RESUBMIT', 'CHANGE', 'REVOKE_CONFIRM']);
    const uc = this.userContext(nowIso());
    if (!uc.activeUserIds.has(toUserId) || toUserId === me.id) throw new FlowError(400, '接手人需为其他在职用户');
    this.tx(() => {
      if (!transferTask(this.db, task.id, toUserId, { action: 'TRANSFER', reason })) throw new FlowError(409, '已被处理，请刷新');
    })();
  }

  /**
   * 退回：审批环节可退回发起人或前面已完成的审批环节；
   * 办理环节可退回上一环节或合同负责人（负责人处理后“重新提交本环节”）。
   */
  returnTask(taskId: number, comment: string, to: 'SUBMITTER' | 'OWNER' | number) {
    if (!comment || !comment.trim()) throw new FlowError(400, '请填写退回原因');
    const { task, flow } = this.loadPendingTaskForActor(taskId, ['APPROVE', 'HANDLE'], ['NORMAL', 'CHANGE', 'REVOKE_CONFIRM']);
    if (task.task_type !== 'NORMAL') {
      // 变更 / 撤销审核申请：退回即退回申请人
      this.tx(() => {
        this.closeTask(task.id, 'RETURNED', { comment });
        this.finishChangeRequest(task.change_request_id!, 'RETURNED', comment);
        writeFlowLog(this.db, flow.id, 'RETURN', { taskId: task.id, comment, payload: { step_name: task.step_name, change_request_id: task.change_request_id } });
      })();
      return;
    }
    const steps = this.stepsOf(flow);
    const index = steps.findIndex((s) => s.seq === task.step_seq);
    this.tx(() => {
      if (task.step_kind === 'APPROVE') {
        if (to === 'SUBMITTER') {
          this.closeTask(task.id, 'RETURNED', { comment });
          this.closeAllPending(flow, 'CANCELLED');
          flow.status = 'RETURNED';
          flow.resume_seq = task.step_seq;
          flow.returned_at = nowIso();
          this.saveFlow(flow);
          this.ops.setAuditStatus(flow.contract_type, flow.contract_id, 'DRAFT', { reason: `退回发起人：${comment}` });
          writeFlowLog(this.db, flow.id, 'RETURN', { taskId: task.id, comment, payload: { step_name: task.step_name, to: 'SUBMITTER' } });
          this.emit(flow, 'RETURNED', [flow.submitter_id], { step_name: task.step_name, comment });
          return;
        }
        const targetIndex = steps.findIndex((s) => s.seq === to);
        const target = steps[targetIndex];
        if (!target || targetIndex >= index || target.kind !== 'APPROVE' || !this.stepDone(flow, target)) {
          throw new FlowError(400, '只能退回到前面已完成的审批环节');
        }
        this.closeTask(task.id, 'RETURNED', { comment });
        this.closeSiblings(task);
        writeFlowLog(this.db, flow.id, 'RETURN', { taskId: task.id, comment, payload: { step_name: task.step_name, to_seq: target.seq, to_step_name: target.name } });
        this.emit(flow, 'RETURNED', [flow.submitter_id], { step_name: task.step_name, to_step_name: target.name, comment });
        this.arriveFrom(flow, targetIndex);
        return;
      }
      // 办理环节
      if (to === 'OWNER') {
        const info = this.contractInfo(flow.contract_type, flow.contract_id);
        this.closeTask(task.id, 'RETURNED', { comment });
        this.closeSiblings(task);
        const { handlers } = resolveHandlers(info.owner_id ? [info.owner_id] : [flow.submitter_id], this.handlerContext(flow, info));
        const step = steps[index];
        this.createTasks(flow, { ...step, name: step.name, time_limit: null, time_unit: null }, handlers, { taskType: 'RESUBMIT', batch: task.batch });
        writeFlowLog(this.db, flow.id, 'RETURN', { taskId: task.id, comment, payload: { step_name: task.step_name, to: 'OWNER' } });
        this.emit(flow, 'RETURNED', handlers.map((h) => h.handler_id), { step_name: task.step_name, comment });
        return;
      }
      const prev = steps[index - 1];
      if (!prev) throw new FlowError(400, '没有上一环节');
      this.closeTask(task.id, 'RETURNED', { comment });
      this.closeSiblings(task);
      writeFlowLog(this.db, flow.id, 'RETURN', { taskId: task.id, comment, payload: { step_name: task.step_name, to_seq: prev.seq, to_step_name: prev.name } });
      this.arriveFrom(flow, index - 1);
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  /** 合同负责人处理完退回的问题后，重新提交该办理环节 */
  resubmitStep(taskId: number, comment?: string | null) {
    const { task, flow } = this.loadPendingTaskForActor(taskId, undefined, ['RESUBMIT']);
    this.tx(() => {
      this.closeTask(task.id, 'DONE', { comment: comment || null });
      writeFlowLog(this.db, flow.id, 'RESUBMIT_STEP', { taskId: task.id, comment, payload: { step_name: task.step_name } });
      const steps = this.stepsOf(flow);
      this.arriveFrom(flow, steps.findIndex((s) => s.seq === task.step_seq));
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  /** 不同意：流程终止，合同 REJECTED；下次提交为新一轮 */
  reject(taskId: number, comment: string) {
    if (!comment || !comment.trim()) throw new FlowError(400, '请填写不同意的原因');
    const { task, flow } = this.loadPendingTaskForActor(taskId, ['APPROVE'], ['NORMAL', 'CHANGE', 'REVOKE_CONFIRM']);
    this.tx(() => {
      this.closeTask(task.id, 'REJECTED', { comment });
      if (task.task_type !== 'NORMAL') {
        this.closeSiblings(task);
        this.finishChangeRequest(task.change_request_id!, 'REJECTED', comment);
        writeFlowLog(this.db, flow.id, 'REJECT', { taskId: task.id, comment, payload: { step_name: task.step_name, change_request_id: task.change_request_id } });
        return;
      }
      this.closeAllPending(flow, 'CANCELLED');
      flow.status = 'REJECTED';
      flow.finished_at = nowIso();
      this.saveFlow(flow);
      this.ops.setAuditStatus(flow.contract_type, flow.contract_id, 'REJECTED', { reason: `不同意：${comment}` });
      writeFlowLog(this.db, flow.id, 'REJECT', { taskId: task.id, comment, payload: { step_name: task.step_name } });
      this.emit(flow, 'REJECTED', [flow.submitter_id], { step_name: task.step_name, comment });
    })();
  }

  // ==========================================================
  // 发起人、管理员的操作
  // ==========================================================
  private requireRunningFlow(type: ContractKindCode, id: number): FlowRow {
    const flow = this.getFlow(type, id);
    if (!flow || flow.status !== 'RUNNING') throw new FlowError(409, '合同没有进行中的流程');
    return flow;
  }

  private isSubmitterOrOwner(user: AuthUser, flow: FlowRow) {
    const info = this.contractInfo(flow.contract_type, flow.contract_id);
    return user.id === flow.submitter_id || (info.owner_id != null && user.id === info.owner_id);
  }

  /** 撤回：审批阶段发起人随时可撤回，合同回到草稿 */
  withdraw(type: ContractKindCode, id: number) {
    const me = this.me();
    const flow = this.requireRunningFlow(type, id);
    if (flow.phase !== 'APPROVAL') throw new FlowError(409, '合同已审核，请改用撤销审核或变更');
    if (!this.isSubmitterOrOwner(me, flow) && !me.permissions.has('flow.intervene')) throw new FlowError(403, '只有发起人或合同负责人可以撤回');
    this.tx(() => {
      this.closeAllPending(flow, 'CANCELLED');
      flow.status = 'WITHDRAWN';
      flow.resume_seq = flow.current_seq;
      flow.returned_at = null;
      this.saveFlow(flow);
      this.ops.setAuditStatus(type, id, 'DRAFT', { reason: '发起人撤回' });
      writeFlowLog(this.db, flow.id, 'WITHDRAW');
    })();
  }

  /** 催办：同一环节 2 个工作小时内只能一次；第 3 次起同时发短信 */
  urge(type: ContractKindCode, id: number) {
    const me = this.me();
    const flow = this.getFlow(type, id);
    if (!flow) throw new FlowError(409, '合同没有进行中的流程');
    if (!this.isSubmitterOrOwner(me, flow) && !me.permissions.has('flow.intervene')) throw new FlowError(403, '只有发起人、合同负责人或部门负责人可以催办');
    const pending = this.pendingTasks(flow.id);
    if (pending.length === 0) throw new FlowError(409, '当前没有待处理的环节');
    const cal = this.calendar();
    const now = nowIso();
    const last = pending.map((t) => t.last_urged_at).filter(Boolean).sort().pop();
    if (last) {
      const next = addWorkHours(last, 2, cal);
      if (next.getTime() > Date.now()) {
        const text = next.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        throw new FlowError(429, `请在 ${text} 后再催办`, { next_at: next.toISOString() });
      }
    }
    const count = Math.max(...pending.map((t) => t.urge_count)) + 1;
    this.tx(() => {
      this.db.prepare(`UPDATE contract_flow_tasks SET urge_count = ?, last_urged_at = ? WHERE flow_id = ? AND status = 'PENDING'`).run(count, now, flow.id);
      writeFlowLog(this.db, flow.id, 'URGE', { payload: { count, steps: Array.from(new Set(pending.map((t) => t.step_name))) } });
      this.emit(flow, 'URGED', pending.map((t) => t.handler_id), {
        step_names: Array.from(new Set(pending.map((t) => t.step_name))), urge_count: count, sms: count >= 3,
      });
    })();
    return { urge_count: count };
  }

  /** 代录线下审批：只能记“同意”；必须有线下签字页附件 */
  offlineApproval(type: ContractKindCode, id: number, input: { task_id: number; approver_name: string; approved_date: string; comment?: string | null }) {
    const me = this.me();
    const flow = this.requireRunningFlow(type, id);
    if (me.id !== flow.submitter_id && !me.permissions.has('flow.intervene')) throw new FlowError(403, '只有发起人或管理员可以代录');
    const task = this.getTask(input.task_id);
    if (!task || task.flow_id !== flow.id || task.task_type !== 'NORMAL') throw new FlowError(404, '任务不存在');
    if (task.status !== 'PENDING') throw new FlowError(409, '已被处理，请刷新');
    if (task.step_kind !== 'APPROVE') throw new FlowError(400, '只有审批环节可以代录线下审批');
    if (!input.approver_name || !input.approver_name.trim() || !input.approved_date) throw new FlowError(400, '请填写线下审批人与审批日期');
    const ok = hasAttachment(this.db, [{ entity_type: 'FLOW_TASK', entity_id: task.id }], 'OFFLINE_APPROVAL');
    if (!ok) throw new FlowError(400, '请上传线下签字页');
    this.tx(() => {
      const text = `线下审批（由 ${userName(this.db, me.id)} 代录）：${input.approver_name.trim()}，${input.approved_date}${input.comment ? `，${input.comment}` : ''}`;
      if (!this.closeTask(task.id, 'OFFLINE', { comment: text, offline: { approver: input.approver_name.trim(), date: input.approved_date } })) throw new FlowError(409, '已被处理，请刷新');
      writeFlowLog(this.db, flow.id, 'OFFLINE_RECORD', { taskId: task.id, comment: text, payload: { step_name: task.step_name, approver_name: input.approver_name, approved_date: input.approved_date } });
      this.emit(flow, 'OFFLINE_RECORDED', [task.handler_id], { step_name: task.step_name, approver_name: input.approver_name });
      const fresh = this.getFlowById(flow.id)!;
      const step = this.stepOfTask(fresh, task);
      if (this.stepDone(fresh, step)) {
        this.closeSiblings(task);
        this.advanceAfter(fresh, step.seq);
      }
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  /** 管理员干预：换人、跳过、退回到任一已完成环节（不改流程副本） */
  intervene(type: ContractKindCode, id: number, input: { action: 'REASSIGN' | 'SKIP' | 'RETURN'; task_id: number; to_user_id?: number; to_seq?: number; reason: string }) {
    const me = this.me();
    if (!me.permissions.has('flow.intervene')) throw new FlowError(403, '缺少权限：干预在途合同');
    if (!input.reason || !input.reason.trim()) throw new FlowError(400, '请填写原因');
    const flow = this.getFlow(type, id);
    if (!flow) throw new FlowError(409, '合同没有流程');
    const task = this.getTask(input.task_id);
    if (!task || task.flow_id !== flow.id) throw new FlowError(404, '任务不存在');
    if (task.status !== 'PENDING') throw new FlowError(409, '已被处理，请刷新');
    const notify = [flow.submitter_id, task.handler_id];
    this.tx(() => {
      if (input.action === 'REASSIGN') {
        const uc = this.userContext(nowIso());
        if (!input.to_user_id || !uc.activeUserIds.has(input.to_user_id)) throw new FlowError(400, '新处理人需为在职用户');
        const newId = transferTask(this.db, task.id, input.to_user_id, { action: 'INTERVENE_REASSIGN', reason: input.reason });
        if (!newId) throw new FlowError(409, '已被处理，请刷新');
        this.emit(flow, 'INTERVENED', [...notify, input.to_user_id], { action: 'REASSIGN', step_name: task.step_name, reason: input.reason });
        return;
      }
      if (input.action === 'SKIP') {
        const text = `由 ${userName(this.db, me.id)} 跳过：${input.reason}`;
        this.closeTask(task.id, 'SKIPPED', { comment: text });
        this.closeSiblings(task, 'SKIPPED');
        writeFlowLog(this.db, flow.id, 'INTERVENE_SKIP', { taskId: task.id, comment: input.reason, payload: { step_name: task.step_name } });
        this.emit(flow, 'INTERVENED', notify, { action: 'SKIP', step_name: task.step_name, reason: input.reason });
        if (task.task_type === 'NORMAL') this.advanceAfter(this.getFlowById(flow.id)!, task.step_seq);
        else if (task.task_type === 'RESUBMIT') this.arriveFrom(flow, this.stepsOf(flow).findIndex((s) => s.seq === task.step_seq) + 1);
        else this.afterChangeTaskApproved(task, this.stepOfTask(flow, task));
        return;
      }
      // RETURN：审批阶段只能退回已完成的审批环节；执行阶段只能退回已完成的办理 / 自动环节
      if (task.task_type !== 'NORMAL') throw new FlowError(400, '该任务不支持退回');
      const steps = this.stepsOf(flow);
      const targetIndex = steps.findIndex((s) => s.seq === input.to_seq);
      const target = steps[targetIndex];
      const currentIndex = steps.findIndex((s) => s.seq === task.step_seq);
      const allowedKind = flow.phase === 'APPROVAL' ? target?.kind === 'APPROVE' : target?.kind !== 'APPROVE';
      if (!target || targetIndex >= currentIndex || !allowedKind || !this.stepDone(flow, target)) {
        throw new FlowError(400, flow.phase === 'APPROVAL' ? '只能退回到已完成的审批环节' : '只能退回到已完成的办理或自动环节');
      }
      this.closeTask(task.id, 'RETURNED', { comment: `由 ${userName(this.db, me.id)} 退回：${input.reason}` });
      this.closeSiblings(task);
      writeFlowLog(this.db, flow.id, 'INTERVENE_RETURN', { taskId: task.id, comment: input.reason, payload: { step_name: task.step_name, to_seq: target.seq, to_step_name: target.name } });
      this.emit(flow, 'INTERVENED', notify, { action: 'RETURN', step_name: task.step_name, to_step_name: target.name, reason: input.reason });
      this.arriveFrom(flow, targetIndex);
    })();
    this.checkDeadlock(this.getFlowById(flow.id));
  }

  // ==========================================================
  // 期初导入（WP3）
  // ==========================================================
  /**
   * 期初导入的合同直接为已审核：建流程，审批环节与“当前执行点”之前的办理环节记为通过（备注“期初导入”，不发待办），
   * 当前已满足条件的自动环节照常完成；从第一个条件未满足的自动环节起照常到达，之后由 recheckAuto 继续判断。
   * 须在调用方事务内调用；合同须为草稿且尚无流程。
   */
  importApproved(type: ContractKindCode, id: number, reason = '期初导入') {
    const me = this.me();
    const info = this.contractInfo(type, id);
    if (info.audit_status !== 'DRAFT') throw new FlowError(409, '只有草稿合同可以按期初导入审核');
    if (this.getFlow(type, id)) throw new FlowError(409, '合同已有流程');
    const config = this.configSteps(type).filter((s) => s.enabled);
    this.tx(() => {
      const newId = Number(this.db.prepare(`
        INSERT INTO contract_flows (contract_type, contract_id, round_no, steps_snapshot_json, status, phase, key_hash, urgent, submitter_id, submitted_at)
        VALUES (?, ?, 1, ?, 'RUNNING', 'APPROVAL', ?, 0, ?, ?)
      `).run(type, id, JSON.stringify(config), this.keyHash(type, id), me.id, nowIso()).lastInsertRowid);
      const flow = this.getFlowById(newId)!;
      this.db.prepare(`UPDATE ${contractTableOf(type)} SET flow_id = ? WHERE id = ?`).run(flow.id, id);
      writeFlowLog(this.db, flow.id, 'SUBMIT', { comment: reason, payload: { round_no: 1, mode: 'IMPORT' } });
      const steps = this.stepsOf(flow);
      const facts = this.ops.facts(type, id);
      let stop = steps.findIndex((s) => s.kind === 'AUTO' && !evaluateAutoCondition(s.auto_condition, s.auto_condition_param, facts));
      if (stop < 0) stop = steps.length;
      const ins = this.db.prepare(`
        INSERT INTO contract_flow_tasks (
          flow_id, contract_type, contract_id, round_no, step_seq, step_name, step_kind, task_type, batch, change_request_id,
          handler_id, principal_id, status, arrived_at, done_at, done_by, comment, evidence_doc_no, reopen_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NORMAL', 1, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, 0)
      `);
      for (let i = 0; i < stop; i++) {
        const step = steps[i];
        if (flow.phase === 'APPROVAL' && step.kind !== 'APPROVE') this.enterExecution(flow, { reason, silent: true });
        const at = nowIso();
        const auto = step.kind === 'AUTO';
        const evidence = auto ? this.ops.evidenceDocNo(type, id, step.auto_condition || '') : null;
        const status: TaskStatus = auto ? 'DONE' : step.kind === 'APPROVE' ? 'AUTO_PASSED' : 'NOT_REQUIRED';
        const comment = auto ? `条件已满足（${reason}）` : reason;
        const taskId = Number(ins.run(flow.id, type, id, flow.round_no, step.seq, step.name, step.kind, me.id, status, at, at, me.id, comment, evidence).lastInsertRowid);
        writeFlowLog(this.db, flow.id, auto ? 'AUTO_COMPLETE' : 'AUTO_PASS', { taskId, comment, payload: { step_name: step.name, evidence_doc_no: evidence } });
        flow.current_seq = step.seq;
        this.saveFlow(flow);
      }
      if (flow.phase === 'APPROVAL') this.enterExecution(flow, { reason, silent: true });
      if (stop < steps.length) this.arriveFrom(flow, stop);
      else this.maybeComplete(flow);
    })();
  }

  // ==========================================================
  // 自动环节重新判断（每个写接口成功后调用）
  // ==========================================================
  recheckAuto(type: ContractKindCode, id: number) {
    const flow = this.getFlow(type, id);
    if (!flow || !['RUNNING', 'COMPLETED'].includes(flow.status) || flow.phase === 'APPROVAL') return;
    const steps = this.stepsOf(flow);
    const facts = this.ops.facts(type, id);
    this.tx(() => {
      const f = this.getFlowById(flow.id)!;
      for (const step of steps) {
        if (step.kind !== 'AUTO') continue;
        const tasks = this.latestBatch(f.id, f.round_no, step.seq);
        if (tasks.length === 0) continue; // 还没到达
        const met = evaluateAutoCondition(step.auto_condition, step.auto_condition_param, facts);
        const pending = tasks.filter((t) => t.status === 'PENDING');
        if (pending.length > 0) {
          if (!met) continue;
          const evidence = this.ops.evidenceDocNo(type, id, step.auto_condition || '');
          pending.forEach((t, n) => this.closeTask(t.id, n === 0 ? 'DONE' : 'CANCELLED', n === 0 ? { evidence, comment: '条件已满足' } : {}));
          writeFlowLog(this.db, f.id, 'AUTO_COMPLETE', { taskId: pending[0].id, payload: { step_name: step.name, evidence_doc_no: evidence } });
          this.advanceAfter(this.getFlowById(f.id)!, step.seq);
          continue;
        }
        // 由条件完成的环节，条件不再满足 → 重新打开（手工确认、跳过、无需处理的不回退）
        const doneByCondition = tasks.some((t) => t.status === 'DONE') && !tasks.some((t) => ['MANUAL_CONFIRMED', 'SKIPPED', 'NOT_REQUIRED'].includes(t.status));
        if (doneByCondition && !met) {
          const fresh = this.getFlowById(f.id)!;
          if (fresh.status === 'COMPLETED') {
            fresh.status = 'RUNNING';
            fresh.phase = 'EXECUTION';
            fresh.finished_at = null;
            this.saveFlow(fresh);
          }
          const info = this.contractInfo(type, id);
          const { handlers } = resolveStepHandlers(step, this.handlerContext(fresh, info));
          const reopenCount = Math.max(...tasks.map((t) => t.reopen_count)) + 1;
          const ids = this.createTasks(fresh, step, handlers, { reopenCount });
          writeFlowLog(this.db, fresh.id, 'REOPEN', { taskId: ids[0], payload: { step_name: step.name, reopen_count: reopenCount } });
          this.emit(fresh, 'REOPENED', handlers.map((h) => h.handler_id), { step_name: step.name });
        }
      }
    })();
  }

  // ==========================================================
  // 作废、负责人移交
  // ==========================================================
  /** 合同作废后取消流程 */
  cancelForVoid(type: ContractKindCode, id: number) {
    const flow = this.getFlow(type, id);
    if (!flow || ['CANCELLED'].includes(flow.status)) return;
    this.tx(() => {
      this.closeAllPending(flow, 'CANCELLED', { includeChange: true });
      this.db.prepare(`UPDATE contract_change_requests SET status = 'WITHDRAWN', finished_at = ? WHERE contract_type = ? AND contract_id = ? AND status = 'PENDING_APPROVAL'`).run(nowIso(), type, id);
      flow.status = 'CANCELLED';
      flow.phase = 'DONE';
      flow.finished_at = nowIso();
      this.saveFlow(flow);
      writeFlowLog(this.db, flow.id, 'CANCEL', { comment: '合同作废' });
    })();
  }

  /**
   * 撤销期初导入（WP3）：经流程把导入的合同作废（审核状态 → 作废并留版本，流程取消）。
   * 须在调用方事务内调用；调用方已确认合同在导入后没有执行、收付款与人工办理。
   */
  voidImported(type: ContractKindCode, id: number, reason: string) {
    this.tx(() => {
      this.ops.setAuditStatus(type, id, 'VOID', { reason: `撤销期初导入：${reason}` });
      this.ops.recordVersion(type, id, 'AUDIT_STATUS', { reason: `撤销期初导入：${reason}` });
      this.cancelForVoid(type, id);
    })();
  }

  // ==========================================================
  // 变更、终止、撤销审核
  // ==========================================================
  private openChangeRequest(type: ContractKindCode, id: number) {
    return this.db.prepare(`SELECT * FROM contract_change_requests WHERE contract_type = ? AND contract_id = ? AND status = 'PENDING_APPROVAL'`).get(type, id) as ChangeRequestRow | undefined;
  }

  private nextChangeNo() {
    const year = new Date().getFullYear();
    const prefix = `BG-${year}-`;
    const last = this.db.prepare(`SELECT change_no FROM contract_change_requests WHERE change_no LIKE ? ORDER BY id DESC LIMIT 1`).get(`${prefix}%`) as any;
    const n = last ? Number(String(last.change_no).slice(prefix.length)) + 1 : 1;
    return `${prefix}${String(n).padStart(4, '0')}`;
  }

  /** 变更单经过的审批环节：按设置取配置中的审批环节 */
  private changeSteps(type: ContractKindCode): FlowStepConfig[] {
    const approveSteps = this.configSteps(type).filter((s) => s.enabled && s.kind === 'APPROVE');
    const { change_step_seqs } = this.settings(type);
    return change_step_seqs === 'ALL' ? approveSteps : approveSteps.filter((s) => change_step_seqs.includes(s.seq));
  }

  /** 发起变更或终止申请；审批中合同按原内容继续执行 */
  createChangeRequest(type: ContractKindCode, id: number, input: { kind: 'MODIFY' | 'TERMINATE'; reason: string; body: Record<string, unknown> }) {
    const me = this.me();
    if (!input.reason || !input.reason.trim()) throw new FlowError(400, '变更原因必填');
    const info = this.contractInfo(type, id);
    if (info.audit_status !== 'APPROVED') throw new FlowError(409, '仅审核通过的合同允许发起变更或终止');
    const flow = this.getFlow(type, id);
    if (flow && ['TERMINATED', 'CANCELLED'].includes(flow.status)) throw new FlowError(409, '合同已终止');
    const open = this.openChangeRequest(type, id);
    if (open) throw new FlowError(409, `已有进行中的申请 ${open.change_no}`);
    const diff = input.kind === 'MODIFY' ? this.ops.dryRunChange(type, id, input.body).diff : null;
    const steps = this.changeSteps(type);
    let crId = 0;
    this.tx(() => {
      const flowRow = flow ?? this.ensureFlowForLegacy(type, id, me.id);
      crId = Number(this.db.prepare(`
        INSERT INTO contract_change_requests (change_no, kind, contract_type, contract_id, base_version_no, patch_json, lines_json, diff_json, reason, status, steps_snapshot_json, created_by_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?)
      `).run(
        this.nextChangeNo(), input.kind, type, id, this.ops.currentVersionNo(type, id),
        input.kind === 'MODIFY' ? JSON.stringify(input.body) : null,
        input.kind === 'MODIFY' && Array.isArray((input.body as any).lines) ? JSON.stringify((input.body as any).lines) : null,
        diff ? JSON.stringify(diff) : null, input.reason.trim(), JSON.stringify(steps), me.id, nowIso()
      ).lastInsertRowid);
      writeFlowLog(this.db, flowRow.id, input.kind === 'TERMINATE' ? 'TERMINATE_REQUEST' : 'CHANGE_REQUEST', { comment: input.reason, payload: { change_request_id: crId } });
      this.arriveChangeStep(crId, 0);
    })();
    return crId;
  }

  /** 撤销审核申请：已审核且无任何执行与财务记录；由最后一个审批环节的实际同意人确认 */
  requestRevokeApproval(type: ContractKindCode, id: number, reason: string) {
    const me = this.me();
    if (!reason || !reason.trim()) throw new FlowError(400, '请填写原因');
    const info = this.contractInfo(type, id);
    if (info.audit_status !== 'APPROVED') throw new FlowError(409, '只有已审核的合同可以撤销审核');
    if (this.ops.hasExecutionOrFinance(type, id)) throw new FlowError(409, '已有入库 / 出库 / 收付款 / 发票记录，请改用变更或终止');
    const flow = this.getFlow(type, id);
    if (!flow) throw new FlowError(409, '合同没有流程记录，不能撤销审核');
    if (!this.isSubmitterOrOwner(me, flow)) throw new FlowError(403, '只有发起人或合同负责人可以申请撤销审核');
    const open = this.openChangeRequest(type, id);
    if (open) throw new FlowError(409, `已有进行中的申请 ${open.change_no}`);
    const steps = this.stepsOf(flow);
    const lastApprove = [...steps].reverse().find((s) => s.kind === 'APPROVE');
    const confirmStep: FlowStepConfig = {
      ...(lastApprove ?? steps[0]),
      name: `撤销审核确认（${lastApprove?.name ?? '审批'}）`,
      kind: 'APPROVE', pass_mode: 'ANY', overdue_action: 'REMIND', required_attachment_kind: null,
    };
    let crId = 0;
    this.tx(() => {
      crId = Number(this.db.prepare(`
        INSERT INTO contract_change_requests (change_no, kind, contract_type, contract_id, base_version_no, reason, status, steps_snapshot_json, created_by_id, created_at)
        VALUES (?, 'REVOKE_APPROVAL', ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?)
      `).run(this.nextChangeNo(), type, id, this.ops.currentVersionNo(type, id), reason.trim(), JSON.stringify([confirmStep]), me.id, nowIso()).lastInsertRowid);
      // 处理人：最后审批环节的实际同意人；停用则按该环节处理人规则解析
      const approvers = lastApprove
        ? this.latestBatch(flow.id, flow.round_no, lastApprove.seq).filter((t) => APPROVED_STATUSES.includes(t.status) || t.status === 'AUTO_PASSED').map((t) => t.handler_id)
        : [];
      const ctx = this.handlerContext(flow, info);
      let resolved = resolveHandlers(approvers, ctx);
      if (resolved.noHandler && lastApprove) resolved = resolveStepHandlers(lastApprove, ctx);
      this.createTasks(flow, confirmStep, resolved.handlers, { taskType: 'REVOKE_CONFIRM', changeRequestId: crId });
      this.db.prepare('UPDATE contract_change_requests SET current_seq = ? WHERE id = ?').run(confirmStep.seq, crId);
      writeFlowLog(this.db, flow.id, 'REVOKE_REQUEST', { comment: reason, payload: { change_request_id: crId } });
    })();
    return crId;
  }

  /** 申请人撤回变更 / 终止 / 撤销审核申请 */
  withdrawChangeRequest(crId: number) {
    const me = this.me();
    const cr = this.getChangeRequest(crId);
    if (!cr) throw new FlowError(404, '申请不存在');
    if (cr.status !== 'PENDING_APPROVAL') throw new FlowError(409, '申请已结束');
    if (cr.created_by_id !== me.id && !me.permissions.has('flow.intervene')) throw new FlowError(403, '只有申请人可以撤回');
    this.tx(() => {
      const rows = this.db.prepare(`SELECT id FROM contract_flow_tasks WHERE change_request_id = ? AND status = 'PENDING'`).all(crId) as any[];
      rows.forEach((r) => this.closeTask(r.id, 'CANCELLED'));
      this.finishChangeRequest(crId, 'WITHDRAWN', null);
    })();
  }

  /** 早于 S2 已审核的合同没有流程实例：发起变更时补一条已完成的流程记录承载审批任务 */
  private ensureFlowForLegacy(type: ContractKindCode, id: number, submitterId: number): FlowRow {
    const existing = this.getFlow(type, id);
    if (existing) return existing;
    const newId = Number(this.db.prepare(`
      INSERT INTO contract_flows (contract_type, contract_id, round_no, steps_snapshot_json, status, phase, urgent, submitter_id, submitted_at, finished_at)
      VALUES (?, ?, 1, '[]', 'COMPLETED', 'DONE', 0, ?, ?, ?)
    `).run(type, id, submitterId, nowIso(), nowIso()).lastInsertRowid);
    this.db.prepare(`UPDATE ${contractTableOf(type)} SET flow_id = ? WHERE id = ?`).run(newId, id);
    return this.getFlowById(newId)!;
  }

  /** 到达申请的第 index 个审批环节（可自动通过）；全部通过后生效 */
  private arriveChangeStep(crId: number, index: number) {
    const cr = this.getChangeRequest(crId)!;
    const steps = parseJson<FlowStepConfig[]>(cr.steps_snapshot_json, []);
    const flow = this.getFlow(cr.contract_type, cr.contract_id)!;
    const info = this.contractInfo(cr.contract_type, cr.contract_id);
    let prevIds: number[] | null = null;
    for (let i = index; i < steps.length; i++) {
      const step = steps[i];
      const ctx = this.handlerContext({ submitter_id: cr.created_by_id }, info);
      const { handlers, noHandler } = resolveStepHandlers(step, ctx);
      const ids = this.createTasks(flow, step, handlers, { taskType: 'CHANGE', changeRequestId: crId });
      this.db.prepare('UPDATE contract_change_requests SET current_seq = ? WHERE id = ?').run(step.seq, crId);
      if (noHandler) this.emit(flow, 'NO_HANDLER', handlers.map((h) => h.handler_id), { step_name: step.name, change_request_id: crId });
      const reason = shouldAutoPass('APPROVE', handlers.map((h) => h.handler_id), cr.created_by_id, prevIds);
      if (reason) {
        ids.forEach((id) => this.closeTask(id, 'AUTO_PASSED', { comment: AUTO_PASS_TEXT[reason] }));
        writeFlowLog(this.db, flow.id, 'AUTO_PASS', { taskId: ids[0], comment: AUTO_PASS_TEXT[reason], payload: { step_name: step.name, change_request_id: crId } });
        prevIds = handlers.map((h) => h.handler_id);
        continue;
      }
      return;
    }
    this.applyChangeRequest(crId);
  }

  private afterChangeTaskApproved(task: TaskRow, step: FlowStepConfig) {
    const crId = task.change_request_id!;
    const tasks = this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE change_request_id = ? AND step_seq = ?`).all(crId, task.step_seq) as TaskRow[];
    if (!isStepDone('APPROVE', step.pass_mode, tasks)) return;
    this.closeSiblings(task);
    if (task.task_type === 'REVOKE_CONFIRM') {
      this.applyChangeRequest(crId);
      return;
    }
    const cr = this.getChangeRequest(crId)!;
    const steps = parseJson<FlowStepConfig[]>(cr.steps_snapshot_json, []);
    const index = steps.findIndex((s) => s.seq === task.step_seq);
    this.arriveChangeStep(crId, index + 1);
  }

  private finishChangeRequest(crId: number, status: ChangeRequestRow['status'], message: string | null) {
    const cr = this.getChangeRequest(crId)!;
    this.db.prepare(`UPDATE contract_change_requests SET status = ?, apply_error = COALESCE(?, apply_error), finished_at = ? WHERE id = ?`)
      .run(status, status === 'APPLY_FAILED' ? message : null, nowIso(), crId);
    const flow = this.getFlow(cr.contract_type, cr.contract_id);
    if (flow) {
      this.emit(flow, `CHANGE_${status}`, [cr.created_by_id], { change_request_id: crId, change_no: cr.change_no, kind: cr.kind, message });
    }
  }

  /** 申请审批通过后生效 */
  private applyChangeRequest(crId: number) {
    const cr = this.getChangeRequest(crId)!;
    const type = cr.contract_type;
    const id = cr.contract_id;
    const flow = this.getFlow(type, id)!;
    if (cr.kind === 'REVOKE_APPROVAL') {
      if (this.ops.hasExecutionOrFinance(type, id)) {
        this.finishChangeRequest(crId, 'APPLY_FAILED', '已有入库 / 出库 / 收付款 / 发票记录，请改用变更或终止');
        return;
      }
      this.closeAllPending(flow, 'CANCELLED');
      flow.status = 'REVOKED';
      flow.phase = 'DONE';
      flow.finished_at = nowIso();
      this.saveFlow(flow);
      this.ops.setAuditStatus(type, id, 'DRAFT', { reason: `撤销审核：${cr.reason}`, revoke: true });
      this.ops.recordVersion(type, id, 'REVOKED', { reason: cr.reason, changeRequestId: crId });
      this.db.prepare(`UPDATE contract_change_requests SET status = 'APPROVED', applied_at = ?, finished_at = ? WHERE id = ?`).run(nowIso(), nowIso(), crId);
      writeFlowLog(this.db, flow.id, 'REVOKE_CONFIRM', { comment: cr.reason, payload: { change_request_id: crId } });
      this.emit(flow, 'REVOKED', [cr.created_by_id], { change_no: cr.change_no });
      return;
    }
    const current = this.ops.currentVersionNo(type, id);
    if (current !== cr.base_version_no) {
      this.finishChangeRequest(crId, 'APPLY_FAILED', `合同已更新到 V${current}，请重新发起`);
      return;
    }
    if (cr.kind === 'TERMINATE') {
      this.closeAllPending(flow, 'NOT_REQUIRED');
      flow.status = 'TERMINATED';
      flow.phase = 'DONE';
      flow.finished_at = nowIso();
      this.saveFlow(flow);
      this.ops.recordVersion(type, id, 'TERMINATED', { reason: cr.reason, changeRequestId: crId });
      this.db.prepare(`UPDATE contract_change_requests SET status = 'APPROVED', applied_version_no = ?, applied_at = ?, finished_at = ? WHERE id = ?`)
        .run(this.ops.currentVersionNo(type, id), nowIso(), nowIso(), crId);
      writeFlowLog(this.db, flow.id, 'TERMINATE', { comment: cr.reason, payload: { change_request_id: crId } });
      this.emit(flow, 'TERMINATED', [cr.created_by_id], { change_no: cr.change_no });
      return;
    }
    try {
      this.db.transaction(() => this.ops.applyChange(type, id, parseJson(cr.patch_json, {}), { changeRequestId: crId, reason: cr.reason }))();
    } catch (e: any) {
      if (e instanceof FlowError || e?.status) {
        this.finishChangeRequest(crId, 'APPLY_FAILED', e.message);
        return;
      }
      throw e;
    }
    this.db.prepare(`UPDATE contract_change_requests SET status = 'APPROVED', applied_version_no = ?, applied_at = ?, finished_at = ? WHERE id = ?`)
      .run(this.ops.currentVersionNo(type, id), nowIso(), nowIso(), crId);
    writeFlowLog(this.db, flow.id, 'CHANGE_APPLIED', { comment: cr.reason, payload: { change_request_id: crId } });
    this.emit(flow, 'CHANGE_APPLIED', [cr.created_by_id], { change_no: cr.change_no });
    this.pendingRecheck.add(`${type}:${id}`);
  }

  /** 变更生效后需在事务外重新判断自动环节 */
  pendingRecheck = new Set<string>();

  flushRechecks() {
    const keys = Array.from(this.pendingRecheck);
    this.pendingRecheck.clear();
    for (const key of keys) {
      const [type, id] = key.split(':');
      this.recheckAuto(type as ContractKindCode, Number(id));
    }
  }

  // ==========================================================
  // 配置保存
  // ==========================================================
  saveConfig(type: ContractKindCode, steps: FlowStepConfig[], settings: { change_step_seqs: 'ALL' | number[]; stuck_returned_work_hours?: number }) {
    const me = this.me();
    const uc = this.userContext(nowIso());
    const normalized = steps.map((s, i) => ({ ...s, seq: i + 1, handler_user_ids: Array.from(new Set((s.handler_user_ids || []).map(Number))) }));
    const violations = validateFlowConfig(type, normalized, { activeUserIds: uc.activeUserIds });
    const approveSeqs = normalized.filter((s) => s.enabled && s.kind === 'APPROVE').map((s) => s.seq);
    if (settings.change_step_seqs !== 'ALL') {
      if (!Array.isArray(settings.change_step_seqs) || settings.change_step_seqs.some((n) => !approveSeqs.includes(Number(n)))) {
        violations.push({ field: 'change_step_seqs', message: '变更单经过的环节必须是启用的审批环节' });
      }
    }
    if (violations.length) throw new FlowError(400, violations[0].message, violations);
    this.tx(() => {
      this.db.prepare('DELETE FROM contract_flow_steps WHERE contract_type = ?').run(type);
      const ins = this.db.prepare(`
        INSERT INTO contract_flow_steps (
          contract_type, seq, name, kind, handler_type, handler_user_ids, pass_mode, time_limit, time_unit, due_date_field,
          overdue_action, forward_to_type, forward_to_user_id, forward_after_work_hours, required_attachment_kind,
          auto_condition, auto_condition_param, hint, enabled, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of normalized) {
        ins.run(
          type, s.seq, s.name.trim(), s.kind, s.handler_type, JSON.stringify(s.handler_type === 'USERS' ? s.handler_user_ids : []),
          s.kind === 'AUTO' ? 'ANY' : s.pass_mode || 'ANY', s.time_unit === 'CONTRACT_DATE' ? null : (s.time_limit ?? null), s.time_unit ?? null,
          s.time_unit === 'CONTRACT_DATE' ? s.due_date_field ?? null : null,
          s.overdue_action || 'REMIND', s.overdue_action === 'FORWARD' ? s.forward_to_type ?? null : null,
          s.overdue_action === 'FORWARD' && s.forward_to_type === 'USER' ? s.forward_to_user_id ?? null : null,
          s.overdue_action === 'FORWARD' ? s.forward_after_work_hours ?? 0 : null,
          s.required_attachment_kind || null, s.kind === 'AUTO' ? s.auto_condition ?? null : null,
          s.kind === 'AUTO' ? s.auto_condition_param ?? null : null, s.hint || null, s.enabled ? 1 : 0, me.id > 0 ? me.id : null, nowIso()
        );
      }
      // change_step_seqs 使用重新编号后的序号（前端按列表位置提交）
      this.db.prepare(`
        INSERT INTO contract_flow_settings (contract_type, change_step_seqs, stuck_returned_work_hours, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(contract_type) DO UPDATE SET change_step_seqs = excluded.change_step_seqs,
          stuck_returned_work_hours = excluded.stuck_returned_work_hours, updated_by = excluded.updated_by, updated_at = excluded.updated_at
      `).run(type, JSON.stringify(settings.change_step_seqs), Number(settings.stuck_returned_work_hours ?? 15), me.id > 0 ? me.id : null, nowIso());
    })();
  }
}
