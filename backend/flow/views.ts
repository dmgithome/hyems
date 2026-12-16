// --------------------------------------------
// 合同流程视图：当前环节、流程轴、跟踪列表、待办、看板（只读）
// --------------------------------------------
import { attachmentKindLabel } from '../../shared/domain/attachments';
import {
  autoConditionName,
  computeProgress,
  isStuck,
  TASK_STATUS_LABELS,
  type FlowStepConfig,
} from '../../shared/domain/contractFlow';
import { slaState, workHoursBetween, type SlaState, type WorkCalendar } from '../../shared/domain/workCalendar';
import { currentUser, type AuthUser } from '../auth/context';
import { bizTypeOf, contractTableOf, nowIso, userName, type ContractKindCode } from './common';
import type { FlowEngine, FlowRow, TaskRow } from './engine';

export interface CurrentStepView {
  source: 'DRAFT' | 'RETURNED' | 'FLOW' | 'CHANGE';
  step_name: string;
  step_kind?: string;
  task_type?: string;
  handlers: Array<{ id: number; name: string; on_behalf_of?: string | null }>;
  arrived_at: string | null;
  due_at?: string | null;
  stay_work_hours: number;
  sla: SlaState;
  overdue_work_hours: number;
  urgent: boolean;
}

const SLA_RANK: Record<SlaState, number> = { OK: 0, WARN: 1, OVERDUE: 2 };
const round1 = (n: number) => Math.round(n * 10) / 10;
const prefixOf = (type: ContractKindCode) => (type === 'PURCHASE' ? 'purchase_contract' : 'sales_contract');
const CHANGE_KIND_LABEL: Record<string, string> = { MODIFY: '变更单', TERMINATE: '终止申请', REVOKE_APPROVAL: '撤销审核申请' };

export class FlowViews {
  /** 下一笔未结款项（S3 注入；未设置时为 null） */
  nextTermOf?: (type: ContractKindCode, id: number) => { name: string; plan_date: string | null; status: string; unsettled_amount: number } | null;

  constructor(private engine: FlowEngine) {}

  private get db() {
    return this.engine.db;
  }

  private name(id: number | null | undefined) {
    return id == null ? '' : userName(this.db, id);
  }

  /** 一组待办任务 → 当前环节 */
  private groupView(tasks: TaskRow[], source: CurrentStepView['source'], stepName: string, flow: FlowRow | undefined, cal: WorkCalendar, now: string): CurrentStepView {
    const arrived = tasks.map((t) => t.arrived_at).sort()[0];
    const dues = tasks.map((t) => t.due_at).filter(Boolean).sort() as string[];
    const sla = tasks.map((t) => slaState(t, now)).sort((a, b) => SLA_RANK[b] - SLA_RANK[a])[0] ?? 'OK';
    const due = dues[0] ?? null;
    return {
      source,
      step_name: stepName,
      step_kind: tasks[0]?.step_kind,
      task_type: tasks[0]?.task_type,
      handlers: tasks.map((t) => ({ id: t.handler_id, name: this.name(t.handler_id), on_behalf_of: t.principal_id ? this.name(t.principal_id) : null })),
      arrived_at: arrived,
      due_at: due,
      stay_work_hours: round1(Math.max(0, workHoursBetween(arrived, now, cal))),
      sla,
      overdue_work_hours: due && sla === 'OVERDUE' ? round1(Math.max(0, workHoursBetween(due, now, cal))) : 0,
      urgent: Boolean(flow?.urgent),
    };
  }

  /** 合同当前环节（需求 13.1、13.2） */
  currentSteps(type: ContractKindCode, id: number, cal = this.engine.calendar(), now = nowIso()): CurrentStepView[] {
    const info = this.engine.ops.info(type, id);
    if (!info || info.audit_status === 'VOID') return [];
    const flow = this.engine.getFlow(type, id);
    const views: CurrentStepView[] = [];
    const draftHandler = info.owner_id ?? info.created_by_id;
    const draftView = (stepName: string, source: CurrentStepView['source'], arrived: string | null, handlerId: number | null): CurrentStepView => ({
      source, step_name: stepName,
      handlers: handlerId != null ? [{ id: handlerId, name: this.name(handlerId) }] : [],
      arrived_at: arrived, stay_work_hours: arrived ? round1(Math.max(0, workHoursBetween(arrived, now, cal))) : 0,
      sla: 'OK', overdue_work_hours: 0, urgent: false,
    });

    if (info.audit_status === 'DRAFT' || info.audit_status === 'REJECTED') {
      if (flow?.status === 'RETURNED') views.push(draftView('待重新提交（发起人）', 'RETURNED', flow.returned_at, flow.submitter_id));
      else if (flow?.status === 'REJECTED') views.push(draftView('不同意，待修改后重新提交或作废', 'RETURNED', flow.finished_at, flow.submitter_id));
      else {
        const created = (this.db.prepare(`SELECT MIN(created_at) AS t FROM contract_versions WHERE contract_type = ? AND contract_id = ?`).get(type, id) as any)?.t;
        const lastWithdraw = flow
          ? (this.db.prepare(`SELECT created_at FROM contract_flow_logs WHERE flow_id = ? AND action IN ('WITHDRAW', 'REVOKE_CONFIRM') ORDER BY id DESC LIMIT 1`).get(flow.id) as any)?.created_at
          : null;
        const arrived = lastWithdraw ?? (created ? new Date(String(created).replace(' ', 'T') + (String(created).includes('Z') ? '' : 'Z')).toISOString() : null);
        views.push(draftView('待提交（发起人）', 'DRAFT', arrived, draftHandler));
      }
    }

    if (flow) {
      const pending = this.engine.pendingTasks(flow.id);
      const groups = new Map<string, TaskRow[]>();
      for (const t of pending) {
        const key = `${t.change_request_id ?? 0}:${t.task_type}:${t.step_seq}:${t.batch}`;
        groups.set(key, [...(groups.get(key) ?? []), t]);
      }
      for (const tasks of groups.values()) {
        const t = tasks[0];
        if (t.change_request_id) {
          const cr = this.engine.getChangeRequest(t.change_request_id);
          views.push(this.groupView(tasks, 'CHANGE', `${CHANGE_KIND_LABEL[cr?.kind ?? 'MODIFY']} ${cr?.change_no ?? ''}：${t.step_name}`, flow, cal, now));
        } else {
          const name = t.task_type === 'RESUBMIT' ? `${t.step_name}（退回，待负责人处理后重新提交）` : t.step_name;
          views.push(this.groupView(tasks, 'FLOW', name, flow, cal, now));
        }
      }
    }
    return views.sort((a, b) => SLA_RANK[b.sla] - SLA_RANK[a.sla] || b.overdue_work_hours - a.overdue_work_hours || b.stay_work_hours - a.stay_work_hours);
  }

  progress(type: ContractKindCode, id: number) {
    const flow = this.engine.getFlow(type, id);
    if (!flow || flow.status === 'CANCELLED') {
      return computeProgress(this.engine.configSteps(type).filter((s) => s.enabled).map(() => false));
    }
    const steps = this.engine.stepsOf(flow);
    if (flow.status === 'TERMINATED') return computeProgress(steps.map(() => true));
    return computeProgress(steps.map((s) => this.engine.stepDone(flow, s)));
  }

  stuck(type: ContractKindCode, id: number, current: CurrentStepView[], cal: WorkCalendar, now = nowIso()) {
    const flow = this.engine.getFlow(type, id);
    const returnedHours = flow?.status === 'RETURNED' && flow.returned_at ? workHoursBetween(flow.returned_at, now, cal) : null;
    return isStuck({
      slas: current.filter((c) => c.source === 'FLOW' || c.source === 'CHANGE').map((c) => c.sla),
      returnedWorkHours: returnedHours,
      returnedThresholdHours: this.engine.settings(type).stuck_returned_work_hours,
    });
  }

  private taskView(t: TaskRow, cal: WorkCalendar, now: string, attachments: Map<number, any[]>) {
    return {
      ...t,
      handler_name: this.name(t.handler_id),
      principal_name: t.principal_id ? this.name(t.principal_id) : null,
      done_by_name: t.done_by != null ? this.name(t.done_by) : null,
      status_label: TASK_STATUS_LABELS[t.status],
      sla: t.status === 'PENDING' ? slaState(t, now) : (t.due_at && t.done_at && t.done_at > t.due_at ? 'OVERDUE' : 'OK'),
      used_work_hours: round1(Math.max(0, workHoursBetween(t.arrived_at, t.done_at ?? now, cal))),
      attachments: attachments.get(t.id) ?? [],
    };
  }

  private stepState(flow: FlowRow, step: FlowStepConfig) {
    const tasks = this.engine.latestBatch(flow.id, flow.round_no, step.seq);
    if (tasks.length === 0) return 'WAITING';
    if (tasks.some((t) => t.status === 'PENDING')) return 'ACTIVE';
    if (this.engine.stepDone(flow, step)) {
      for (const s of ['SKIPPED', 'AUTO_PASSED', 'MANUAL_CONFIRMED', 'NOT_REQUIRED', 'OFFLINE'] as const) {
        if (tasks.some((t) => t.status === s)) return s;
      }
      return 'DONE';
    }
    return 'INTERRUPTED';
  }

  /** 流程轴（合同详情“流程”页签） */
  axis(type: ContractKindCode, id: number) {
    const me = currentUser()!;
    const cal = this.engine.calendar();
    const now = nowIso();
    const info = this.engine.ops.info(type, id)!;
    const flow = this.engine.getFlow(type, id);
    const tasks = flow ? (this.db.prepare('SELECT * FROM contract_flow_tasks WHERE flow_id = ? ORDER BY id').all(flow.id) as TaskRow[]) : [];
    const attachmentRows = tasks.length
      ? (this.db.prepare(`
          SELECT id, entity_id, kind, file_name, mime, size, uploaded_at FROM attachments
          WHERE entity_type = 'FLOW_TASK' AND deleted_at IS NULL AND entity_id IN (${tasks.map(() => '?').join(',')})
        `).all(...tasks.map((t) => t.id)) as any[])
      : [];
    const attachments = new Map<number, any[]>();
    for (const a of attachmentRows) attachments.set(a.entity_id, [...(attachments.get(a.entity_id) ?? []), { ...a, kind_label: attachmentKindLabel(a.kind) }]);
    const taskViews = tasks.map((t) => this.taskView(t, cal, now, attachments));

    const steps = flow && this.engine.stepsOf(flow).length ? this.engine.stepsOf(flow) : this.engine.configSteps(type).filter((s) => s.enabled);
    const stepViews = steps.map((s) => ({
      seq: s.seq, name: s.name, kind: s.kind, handler_type: s.handler_type, pass_mode: s.pass_mode,
      time_limit: s.time_limit, time_unit: s.time_unit, due_date_field: s.due_date_field,
      required_attachment_kind: s.required_attachment_kind, required_attachment_label: s.required_attachment_kind ? attachmentKindLabel(s.required_attachment_kind) : null,
      auto_condition: s.auto_condition, auto_condition_name: s.kind === 'AUTO' ? autoConditionName(s.auto_condition, type, s.auto_condition_param) : null,
      hint: s.hint,
      state: flow && flow.round_no ? this.stepState(flow, s) : 'WAITING',
      tasks: flow ? taskViews.filter((t) => t.round_no === flow.round_no && t.step_seq === s.seq && t.change_request_id == null) : [],
    }));

    const logs = flow
      ? (this.db.prepare('SELECT * FROM contract_flow_logs WHERE flow_id = ? ORDER BY id').all(flow.id) as any[]).map((l) => ({ ...l, payload: l.payload_json ? JSON.parse(l.payload_json) : null }))
      : [];
    const changeRequests = (this.db.prepare('SELECT * FROM contract_change_requests WHERE contract_type = ? AND contract_id = ? ORDER BY id DESC').all(type, id) as any[]).map((cr) => ({
      ...cr,
      kind_label: CHANGE_KIND_LABEL[cr.kind],
      created_by_name: this.name(cr.created_by_id),
      diff: cr.diff_json ? JSON.parse(cr.diff_json) : null,
      tasks: taskViews.filter((t) => t.change_request_id === cr.id),
    }));
    const followups = (this.db.prepare('SELECT * FROM contract_followups WHERE contract_type = ? AND contract_id = ? ORDER BY id DESC').all(type, id) as any[]).map((f) => ({
      ...f, owner_name: this.name(f.owner_id), created_by_name: this.name(f.created_by),
    }));
    const current = this.currentSteps(type, id, cal, now);
    const openRequest = changeRequests.find((c) => c.status === 'PENDING_APPROVAL');
    const pending = taskViews.filter((t) => t.status === 'PENDING');
    const isSubmitterOrOwner = Boolean(flow && (me.id === flow.submitter_id || me.id === info.owner_id)) || me.id === info.owner_id;
    const prefix = prefixOf(type);
    const flowRunning = flow?.status === 'RUNNING';
    const terminated = flow?.status === 'TERMINATED' || flow?.status === 'CANCELLED';

    const myTasks = pending.filter((t) => t.handler_id === me.id).map((t) => {
      const ops: string[] = ['comment', 'transfer'];
      let returnTargets: Array<{ value: string | number; label: string }> = [];
      if (t.task_type === 'RESUBMIT') ops.push('resubmit');
      else if (t.task_type !== 'NORMAL') ops.push('approve', 'return', 'reject');
      else if (t.step_kind === 'APPROVE') {
        ops.push('approve', 'return', 'reject');
        returnTargets = [
          { value: 'SUBMITTER', label: '退回发起人' },
          ...stepViews.filter((s) => s.kind === 'APPROVE' && s.seq < t.step_seq && flow && this.engine.stepDone(flow, steps.find((x) => x.seq === s.seq)!))
            .map((s) => ({ value: s.seq, label: `退回到「${s.name}」` })),
        ];
      } else if (t.step_kind === 'HANDLE') {
        ops.push('complete', 'return');
        const index = steps.findIndex((s) => s.seq === t.step_seq);
        returnTargets = [{ value: 'OWNER', label: '退回合同负责人' }, ...(index > 0 ? [{ value: steps[index - 1].seq, label: `退回到「${steps[index - 1].name}」` }] : [])];
      } else if (t.step_kind === 'AUTO') ops.push('manual_confirm');
      const step = steps.find((s) => s.seq === t.step_seq);
      return {
        ...t,
        ops,
        return_targets: returnTargets,
        required_attachment_kind: t.task_type === 'NORMAL' ? step?.required_attachment_kind ?? null : null,
        hint: t.task_type === 'NORMAL' ? step?.hint ?? null : null,
      };
    });

    const hasRecords = this.engine.ops.hasExecutionOrFinance(type, id);
    return {
      contract: {
        type, id, contract_no: info.contract_no, title: info.title, audit_status: info.audit_status,
        owner_id: info.owner_id, owner_name: this.name(info.owner_id),
      },
      flow: flow ? { ...flow, submitter_name: this.name(flow.submitter_id), steps_snapshot_json: undefined } : null,
      steps: stepViews,
      history: taskViews.filter((t) => flow && t.round_no !== flow.round_no && t.change_request_id == null),
      logs,
      change_requests: changeRequests,
      followups,
      current_steps: current,
      progress: this.progress(type, id),
      stuck: this.stuck(type, id, current, cal, now),
      my_tasks: myTasks,
      actions: {
        can_submit: ['DRAFT', 'REJECTED'].includes(info.audit_status) && me.permissions.has(`${prefix}.submit`),
        can_withdraw: Boolean(flowRunning && flow!.phase === 'APPROVAL' && (isSubmitterOrOwner || me.permissions.has('flow.intervene'))),
        can_urge: pending.length > 0 && (isSubmitterOrOwner || me.permissions.has('flow.intervene')),
        offline_tasks: flowRunning && (me.id === flow!.submitter_id || me.permissions.has('flow.intervene'))
          ? pending.filter((t) => t.task_type === 'NORMAL' && t.step_kind === 'APPROVE').map((t) => ({ id: t.id, step_name: t.step_name, handler_name: t.handler_name }))
          : [],
        can_intervene: me.permissions.has('flow.intervene') && pending.length > 0,
        can_revoke: info.audit_status === 'APPROVED' && Boolean(flow) && !terminated && !hasRecords && !openRequest && isSubmitterOrOwner,
        can_change: info.audit_status === 'APPROVED' && !terminated && !openRequest && me.permissions.has(`${prefix}.change`),
        can_terminate: info.audit_status === 'APPROVED' && !terminated && !openRequest && me.permissions.has(`${prefix}.change`),
        can_withdraw_request: openRequest && (openRequest.created_by_id === me.id || me.permissions.has('flow.intervene')) ? openRequest.id : null,
        intervene_return_targets: flow
          ? stepViews.filter((s) => this.engine.stepDone(flow, steps.find((x) => x.seq === s.seq)!) && (flow.phase === 'APPROVAL' ? s.kind === 'APPROVE' : s.kind !== 'APPROVE'))
              .map((s) => ({ seq: s.seq, name: s.name }))
          : [],
      },
    };
  }

  // --------------------------------------------
  // 跟踪列表、待办、看板
  // --------------------------------------------
  trackingRow(type: ContractKindCode, contract: any, cal: WorkCalendar, now: string) {
    const current = this.currentSteps(type, contract.id, cal, now);
    const stuck = this.stuck(type, contract.id, current, cal, now);
    const partnerName = type === 'PURCHASE' ? contract.supplier_name : contract.sign_company_name;
    return {
      contract_type: type,
      contract_id: contract.id,
      contract_no: contract.contract_no,
      partner_name: partnerName ?? '',
      partner_id: type === 'PURCHASE' ? contract.supplier_id : contract.customer_id,
      project_name: type === 'SALES' ? contract.project_name : null,
      terminal_customer_name: type === 'SALES' ? contract.terminal_customer_name ?? null : null,
      total_amount: contract.total_amount,
      audit_status: contract.audit_status || 'DRAFT',
      owner_id: contract.owner_id ?? null,
      owner_name: this.name(contract.owner_id),
      created_by_id: contract.created_by_id ?? null,
      current_steps: current,
      progress: this.progress(type, contract.id),
      next_term: this.nextTermOf?.(type, contract.id) ?? null,
      stuck: stuck.stuck,
      stuck_reasons: stuck.reasons,
      flow_status: this.engine.getFlow(type, contract.id)?.status ?? null,
    };
  }

  /** 卡住最久排前：超时时长、停留时长 */
  static sortRows<T extends { current_steps: CurrentStepView[] }>(rows: T[]) {
    const key = (r: T) => {
      const worst = r.current_steps[0];
      return worst ? SLA_RANK[worst.sla] * 1e6 + worst.overdue_work_hours * 1e3 + worst.stay_work_hours : -1;
    };
    return rows.sort((a, b) => key(b) - key(a));
  }

  /** 待我处理 / 我已处理 */
  myTasks(user: AuthUser, box: 'pending' | 'done') {
    const cal = this.engine.calendar();
    const now = nowIso();
    const rows = box === 'pending'
      ? (this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING' ORDER BY arrived_at`).all(user.id) as TaskRow[])
      : (this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE done_by = ? AND status NOT IN ('PENDING', 'CANCELLED', 'TRANSFERRED') ORDER BY done_at DESC LIMIT 200`).all(user.id) as TaskRow[]);
    const items = rows.map((t) => {
      const contract = this.db.prepare(`SELECT * FROM ${contractTableOf(t.contract_type)} WHERE id = ?`).get(t.contract_id) as any;
      const flow = this.engine.getFlowById(t.flow_id);
      const cr = t.change_request_id ? this.engine.getChangeRequest(t.change_request_id) : null;
      return {
        ...this.taskView(t, cal, now, new Map()),
        contract_no: contract?.contract_no,
        contract_title: t.contract_type === 'PURCHASE' ? contract?.supplier_name : contract?.project_name || contract?.sign_company_name,
        total_amount: contract?.total_amount ?? null,
        urgent: Boolean(flow?.urgent),
        submitter_name: flow ? this.name(flow.submitter_id) : '',
        change_no: cr?.change_no ?? null,
        change_kind_label: cr ? CHANGE_KIND_LABEL[cr.kind] : null,
        stay_work_hours: round1(Math.max(0, workHoursBetween(t.arrived_at, t.done_at ?? now, cal))),
      };
    });
    if (box === 'done') return { items };
    return {
      items,
      overdue: items.filter((i) => i.sla === 'OVERDUE').length,
      warn: items.filter((i) => i.sla === 'WARN').length,
    };
  }

  /** 卡点看板：按处理人、按环节（需求 14） */
  board(visibleContract: (type: ContractKindCode, id: number) => boolean) {
    const cal = this.engine.calendar();
    const now = nowIso();
    const pending = (this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE status = 'PENDING'`).all() as TaskRow[])
      .filter((t) => visibleContract(t.contract_type, t.contract_id));
    const byHandler = new Map<number, { handler_id: number; handler_name: string; contracts: Set<string>; overdue: number; max_stay: number; tasks: any[] }>();
    for (const t of pending) {
      const entry = byHandler.get(t.handler_id) ?? { handler_id: t.handler_id, handler_name: this.name(t.handler_id), contracts: new Set(), overdue: 0, max_stay: 0, tasks: [] };
      const stay = workHoursBetween(t.arrived_at, now, cal);
      entry.contracts.add(`${t.contract_type}:${t.contract_id}`);
      if (slaState(t, now) === 'OVERDUE') entry.overdue += 1;
      entry.max_stay = Math.max(entry.max_stay, stay);
      const contract = this.db.prepare(`SELECT contract_no FROM ${contractTableOf(t.contract_type)} WHERE id = ?`).get(t.contract_id) as any;
      entry.tasks.push({ task_id: t.id, contract_type: t.contract_type, contract_id: t.contract_id, contract_no: contract?.contract_no, step_name: t.step_name, sla: slaState(t, now), stay_work_hours: round1(stay) });
      byHandler.set(t.handler_id, entry);
    }
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const done = (this.db.prepare(`
      SELECT * FROM contract_flow_tasks WHERE done_at >= ? AND status IN ('DONE', 'OFFLINE', 'MANUAL_CONFIRMED') AND task_type = 'NORMAL'
    `).all(since) as TaskRow[]).filter((t) => visibleContract(t.contract_type, t.contract_id));
    const byStep = new Map<string, { step_name: string; count: number; total_hours: number; overdue: number }>();
    for (const t of done) {
      const entry = byStep.get(t.step_name) ?? { step_name: t.step_name, count: 0, total_hours: 0, overdue: 0 };
      entry.count += 1;
      entry.total_hours += Math.max(0, workHoursBetween(t.arrived_at, t.done_at!, cal));
      if (t.due_at && t.done_at! > t.due_at) entry.overdue += 1;
      byStep.set(t.step_name, entry);
    }
    return {
      by_handler: Array.from(byHandler.values())
        .map((e) => ({ handler_id: e.handler_id, handler_name: e.handler_name, contract_count: e.contracts.size, task_count: e.tasks.length, overdue_count: e.overdue, max_stay_work_hours: round1(e.max_stay), tasks: e.tasks }))
        .sort((a, b) => b.overdue_count - a.overdue_count || b.max_stay_work_hours - a.max_stay_work_hours),
      by_step: Array.from(byStep.values())
        .map((e) => ({ step_name: e.step_name, done_count: e.count, avg_work_hours: round1(e.total_hours / e.count), overdue_ratio: Math.round((e.overdue / e.count) * 100) / 100 }))
        .sort((a, b) => b.avg_work_hours - a.avg_work_hours),
    };
  }

  /** 日报数据（S4 推送用） */
  digest(userId: number) {
    const cal = this.engine.calendar();
    const now = nowIso();
    const pending = this.db.prepare(`SELECT * FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(userId) as TaskRow[];
    const mine = [
      ...(this.db.prepare(`SELECT * FROM purchase_contracts WHERE owner_id = ? AND COALESCE(audit_status, 'DRAFT') != 'VOID'`).all(userId) as any[]).map((c) => ['PURCHASE', c] as const),
      ...(this.db.prepare(`SELECT * FROM sales_contracts WHERE owner_id = ? AND COALESCE(audit_status, 'DRAFT') != 'VOID'`).all(userId) as any[]).map((c) => ['SALES', c] as const),
    ];
    const stuckContracts = mine
      .map(([type, c]) => this.trackingRow(type, c, cal, now))
      .filter((r) => r.stuck)
      .map((r) => ({ contract_type: r.contract_type, contract_id: r.contract_id, contract_no: r.contract_no, reasons: r.stuck_reasons, current_steps: r.current_steps }));
    const followups = this.db.prepare(`SELECT * FROM contract_followups WHERE owner_id = ? AND status = 'OPEN' AND next_action_at IS NOT NULL AND next_action_at <= ?`).all(userId, now);
    return {
      user_id: userId,
      generated_at: now,
      pending_count: pending.length,
      overdue_count: pending.filter((t) => slaState(t, now) === 'OVERDUE').length,
      warn_count: pending.filter((t) => slaState(t, now) === 'WARN').length,
      stuck_contracts: stuckContracts,
      due_followups: followups,
    };
  }
}

export { bizTypeOf };
