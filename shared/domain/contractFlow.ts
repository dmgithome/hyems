// --------------------------------------------
// 合同流程规则（纯函数，前后端与测试共用）
// 顺序执行：每种合同一条环节清单，无分支、无并行；复杂度放在“出了状况怎么办”。
// --------------------------------------------
import { resolveActingHandler, type DelegationLike, type RuleViolation } from './org';
import type { SlaState, TimeUnit } from './workCalendar';
import { TERM_NAMES } from './paymentTerms';

export type ContractKind = 'PURCHASE' | 'SALES';
export type FlowStepKind = 'APPROVE' | 'HANDLE' | 'AUTO';
export type HandlerType = 'USERS' | 'OWNER' | 'SUBMITTER_MANAGER';
export type PassMode = 'ANY' | 'ALL';
export type OverdueAction = 'REMIND' | 'FORWARD';
export type ForwardToType = 'HANDLER_MANAGER' | 'USER';

export interface FlowStepConfig {
  id?: number;
  seq: number;
  name: string;
  kind: FlowStepKind;
  handler_type: HandlerType;
  handler_user_ids: number[];
  pass_mode: PassMode;
  time_limit?: number | null;
  time_unit?: TimeUnit | null;
  due_date_field?: string | null;
  overdue_action: OverdueAction;
  forward_to_type?: ForwardToType | null;
  forward_to_user_id?: number | null;
  forward_after_work_hours?: number | null;
  required_attachment_kind?: string | null;
  auto_condition?: string | null;
  auto_condition_param?: string | null;
  hint?: string | null;
  enabled: boolean;
}

export const STEP_KIND_LABELS: Record<FlowStepKind, string> = { APPROVE: '审批', HANDLE: '办理', AUTO: '自动' };
export const HANDLER_TYPE_LABELS: Record<HandlerType, string> = {
  USERS: '指定人员',
  OWNER: '合同负责人',
  SUBMITTER_MANAGER: '发起人的直属上级',
};
export const TIME_UNIT_LABELS: Record<TimeUnit, string> = {
  WORK_HOUR: '工作小时',
  WORK_DAY: '工作日',
  NATURAL_DAY: '自然日',
  CONTRACT_DATE: '按合同日期',
};

// --------------------------------------------
// 合同日期字段、自动环节完成条件清单
// --------------------------------------------
export interface ContractDateField {
  code: string;
  label: string;
  types: ContractKind[];
  available: boolean;
}

export const CONTRACT_DATE_FIELDS: ContractDateField[] = [
  { code: 'delivery_deadline', label: '交货期', types: ['PURCHASE', 'SALES'], available: true },
  { code: 'warranty_end_date', label: '维保结束日期', types: ['PURCHASE', 'SALES'], available: true },
  { code: 'term_plan_date', label: '款项计划日期（最早未结的一笔）', types: ['PURCHASE', 'SALES'], available: true },
];

export type AutoConditionParam = 'RATIO' | 'DATE_FIELD' | 'TERM_NAME' | null;

export interface AutoConditionDef {
  code: string;
  name: string;
  /** 按合同类型显示的名称（如“已收票 / 已开票”） */
  nameByType?: Partial<Record<ContractKind, string>>;
  types: ContractKind[];
  param: AutoConditionParam;
  /** 依赖的后续规格未上线时为 false */
  available: boolean;
  requires?: string;
}

export const AUTO_CONDITIONS: AutoConditionDef[] = [
  { code: 'INBOUND_ALL', name: '全部入库', types: ['PURCHASE'], param: null, available: true },
  { code: 'OUTBOUND_ALL', name: '全部出库', types: ['SALES'], param: null, available: true },
  {
    code: 'INVOICE_ALL', name: '已收票 / 已开票 ≥ 合同总额',
    nameByType: { PURCHASE: '已收票 ≥ 合同总额', SALES: '已开票 ≥ 合同总额' },
    types: ['PURCHASE', 'SALES'], param: null, available: true,
  },
  { code: 'PAID_RATIO', name: '已付款达到合同总额的 N%', types: ['PURCHASE'], param: 'RATIO', available: true },
  { code: 'RECEIVED_RATIO', name: '已收款达到合同总额的 N%', types: ['SALES'], param: 'RATIO', available: true },
  { code: 'DATE_REACHED', name: '合同日期已到', types: ['PURCHASE', 'SALES'], param: 'DATE_FIELD', available: true },
  { code: 'SIGNED_COPY', name: '双方盖章版已上传', types: ['PURCHASE', 'SALES'], param: null, available: true },
  { code: 'TERM_SETTLED', name: '指定款项已结清', types: ['PURCHASE', 'SALES'], param: 'TERM_NAME', available: true },
  { code: 'RESERVED_ALL', name: '库存已全部预留', types: ['SALES'], param: null, available: true },
  { code: 'ACCEPTANCE_DONE', name: '安装验收完成', types: ['SALES'], param: null, available: true },
];

export const autoConditionName = (code: string | null | undefined, type: ContractKind, param?: string | null) => {
  const def = AUTO_CONDITIONS.find((c) => c.code === code);
  if (!def) return code ?? '';
  const base = def.nameByType?.[type] ?? def.name;
  if (def.param === 'RATIO') return base.replace('N%', `${param || 100}%`);
  if (def.param === 'DATE_FIELD') {
    const field = CONTRACT_DATE_FIELDS.find((f) => f.code === param);
    return field ? `${field.label}已到` : base;
  }
  if (def.param === 'TERM_NAME') {
    const term = TERM_NAMES.find((n) => n.code === param);
    return term ? `${term.label}已结清` : base;
  }
  return base;
};

// --------------------------------------------
// 配置校验（Property 1）
// --------------------------------------------
export function validateFlowConfig(
  type: ContractKind,
  steps: FlowStepConfig[],
  ctx: { activeUserIds: ReadonlySet<number> }
): RuleViolation[] {
  const v: RuleViolation[] = [];
  const enabled = steps.filter((s) => s.enabled);
  if (!enabled.some((s) => s.kind === 'APPROVE')) v.push({ field: 'steps', message: '至少需要一个启用的审批环节' });

  let seenNonApprove = false;
  enabled.forEach((s) => {
    if (s.kind !== 'APPROVE') seenNonApprove = true;
    else if (seenNonApprove) v.push({ field: 'steps', message: `审批环节「${s.name}」必须排在办理、自动环节之前` });
  });

  steps.forEach((s, i) => {
    const at = (msg: string, field = 'steps') => v.push({ field: `${field}[${i}]`, message: `第 ${i + 1} 个环节${s.name ? `「${s.name}」` : ''}：${msg}` });
    if (!s.name || !s.name.trim()) at('请填写环节名称');
    if (!['APPROVE', 'HANDLE', 'AUTO'].includes(s.kind)) at('类型不合法');
    if (!['USERS', 'OWNER', 'SUBMITTER_MANAGER'].includes(s.handler_type)) at('处理人类型不合法');
    if (s.handler_type === 'USERS') {
      const inactive = (s.handler_user_ids || []).filter((id) => !ctx.activeUserIds.has(id));
      if (inactive.length) at('指定人员中有已停用或不存在的用户');
    }
    if (s.pass_mode === 'ALL' && s.kind === 'AUTO') at('自动环节不支持“全部人通过”');
    if (s.time_unit || s.time_limit != null) {
      if (s.time_unit === 'CONTRACT_DATE') {
        if (s.kind !== 'AUTO') at('“按合同日期”只适用于自动环节');
        const field = CONTRACT_DATE_FIELDS.find((f) => f.code === s.due_date_field);
        if (!field || !field.types.includes(type)) at('请选择合同日期字段');
        else if (!field.available) at(`日期字段“${field.label}”尚未上线`);
      } else if (!s.time_unit || !(Number(s.time_limit) > 0)) {
        at('时限必须为正数并选择单位');
      }
    }
    if (s.overdue_action === 'FORWARD') {
      if (!s.time_unit) at('设置了超时转交时必须设置时限');
      if (s.forward_to_type === 'USER') {
        if (!s.forward_to_user_id || !ctx.activeUserIds.has(s.forward_to_user_id)) at('超时转交的接手人需为在职用户');
      } else if (s.forward_to_type !== 'HANDLER_MANAGER') {
        at('请选择超时转交给谁');
      }
      if (s.forward_after_work_hours != null && Number(s.forward_after_work_hours) < 0) at('超时转交的时长不能为负');
    }
    if (s.kind === 'AUTO') {
      const def = AUTO_CONDITIONS.find((c) => c.code === s.auto_condition);
      if (!def) at('请选择完成条件');
      else {
        if (!def.types.includes(type)) at(`完成条件“${def.name}”不适用于${type === 'PURCHASE' ? '采购' : '销售'}合同`);
        if (!def.available) at(`完成条件“${def.name}”需在 ${def.requires} 上线后使用`);
        if (def.param === 'RATIO') {
          const n = Number(s.auto_condition_param ?? 100);
          if (!(n > 0 && n <= 100)) at('比例需在 1～100 之间');
        }
        if (def.param === 'DATE_FIELD') {
          const field = CONTRACT_DATE_FIELDS.find((f) => f.code === s.auto_condition_param);
          if (!field || !field.available || !field.types.includes(type) || field.code === 'term_plan_date') at('请选择日期字段');
        }
        if (def.param === 'TERM_NAME' && !TERM_NAMES.some((n) => n.code === s.auto_condition_param)) at('请选择款项');
      }
    }
  });
  return v;
}

/** 提交前检查：有环节处理人为空（指定人员未填）时不能提交（需求 18.2） */
export function findUnconfiguredSteps(steps: FlowStepConfig[]): FlowStepConfig[] {
  return steps.filter((s) => s.enabled && s.handler_type === 'USERS' && (!s.handler_user_ids || s.handler_user_ids.length === 0));
}

// --------------------------------------------
// 处理人解析（Property 2）
// --------------------------------------------
export interface HandlerContext {
  ownerId: number | null;
  submitterId: number;
  managerOf: ReadonlyMap<number, number | null | undefined>;
  activeUserIds: ReadonlySet<number>;
  delegations: DelegationLike[];
  /** 在职系统管理员；为空时（仅测试模式）用 fallbackAdminId */
  adminIds: number[];
  fallbackAdminId?: number;
  at: string;
}

export interface ResolvedHandler {
  handler_id: number;
  principal_id: number | null;
}

export function rawStepHandlers(step: Pick<FlowStepConfig, 'handler_type' | 'handler_user_ids'>, ctx: Pick<HandlerContext, 'ownerId' | 'submitterId' | 'managerOf'>): number[] {
  switch (step.handler_type) {
    case 'USERS':
      return step.handler_user_ids || [];
    case 'OWNER':
      return ctx.ownerId ? [ctx.ownerId] : [];
    case 'SUBMITTER_MANAGER': {
      const manager = ctx.managerOf.get(ctx.submitterId);
      return manager ? [manager] : [];
    }
    default:
      return [];
  }
}

/** 解析到在职处理人；代理期内换成代理人；一个都没有时交系统管理员（noHandler） */
export function resolveHandlers(rawIds: number[], ctx: HandlerContext): { handlers: ResolvedHandler[]; noHandler: boolean } {
  const result: ResolvedHandler[] = [];
  const seen = new Set<number>();
  for (const id of rawIds) {
    if (!ctx.activeUserIds.has(id)) continue;
    const acting = resolveActingHandler(id, ctx.at, ctx.delegations);
    const handler = acting !== id && ctx.activeUserIds.has(acting) ? acting : id;
    if (seen.has(handler)) continue;
    seen.add(handler);
    result.push({ handler_id: handler, principal_id: handler === id ? null : id });
  }
  if (result.length > 0) return { handlers: result, noHandler: false };
  const admins = ctx.adminIds.filter((id) => ctx.activeUserIds.has(id));
  const fallback = admins.length > 0 ? admins : [ctx.fallbackAdminId ?? 0];
  return { handlers: fallback.map((id) => ({ handler_id: id, principal_id: null })), noHandler: true };
}

export function resolveStepHandlers(step: Pick<FlowStepConfig, 'handler_type' | 'handler_user_ids'>, ctx: HandlerContext) {
  return resolveHandlers(rawStepHandlers(step, ctx), ctx);
}

// --------------------------------------------
// 自动通过（Property 3）
// --------------------------------------------
export type AutoPassReason = 'SUBMITTER' | 'SAME_AS_PREVIOUS';

export const AUTO_PASS_TEXT: Record<AutoPassReason, string> = {
  SUBMITTER: '发起人本人，自动通过',
  SAME_AS_PREVIOUS: '与上一环节同一审批人，自动通过',
};

/**
 * 审批环节自动通过：处理人仅为发起人；或为单人且与上一审批环节实际同意人（单人）相同。
 * prevApproverIds：上一审批环节实际同意人，上一环节不是审批环节时为 null。
 */
export function shouldAutoPass(
  kind: FlowStepKind,
  handlerIds: number[],
  submitterId: number,
  prevApproverIds: number[] | null
): AutoPassReason | null {
  if (kind !== 'APPROVE' || handlerIds.length === 0) return null;
  const unique = Array.from(new Set(handlerIds));
  if (unique.length === 1 && unique[0] === submitterId) return 'SUBMITTER';
  if (prevApproverIds) {
    const prev = Array.from(new Set(prevApproverIds));
    if (unique.length === 1 && prev.length === 1 && prev[0] === unique[0]) return 'SAME_AS_PREVIOUS';
  }
  return null;
}

// --------------------------------------------
// 环节完成判定
// --------------------------------------------
export type TaskStatus =
  | 'PENDING' | 'DONE' | 'RETURNED' | 'REJECTED' | 'TRANSFERRED' | 'AUTO_PASSED'
  | 'SKIPPED' | 'OFFLINE' | 'MANUAL_CONFIRMED' | 'NOT_REQUIRED' | 'CANCELLED';

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  PENDING: '处理中', DONE: '已完成', RETURNED: '已退回', REJECTED: '不同意', TRANSFERRED: '已转交',
  AUTO_PASSED: '自动通过', SKIPPED: '已跳过', OFFLINE: '线下审批', MANUAL_CONFIRMED: '手工确认',
  NOT_REQUIRED: '无需处理', CANCELLED: '已取消',
};

/** 视为环节完成的终结状态 */
const STEP_CLOSING: ReadonlySet<TaskStatus> = new Set(['AUTO_PASSED', 'SKIPPED', 'MANUAL_CONFIRMED', 'NOT_REQUIRED']);

export function isStepDone(kind: FlowStepKind, passMode: PassMode, tasks: Array<{ status: TaskStatus }>): boolean {
  if (tasks.some((t) => STEP_CLOSING.has(t.status))) return true;
  if (kind === 'AUTO') return tasks.some((t) => t.status === 'DONE');
  const active = tasks.filter((t) => t.status !== 'TRANSFERRED' && t.status !== 'CANCELLED');
  const approved = (t: { status: TaskStatus }) => t.status === 'DONE' || t.status === 'OFFLINE';
  if (passMode === 'ALL') return active.length > 0 && active.every(approved);
  return active.some(approved);
}

// --------------------------------------------
// 重新提交：续审或新一轮（Property 5）
// --------------------------------------------
export type FlowStatus = 'RUNNING' | 'COMPLETED' | 'RETURNED' | 'WITHDRAWN' | 'REJECTED' | 'REVOKED' | 'TERMINATED' | 'CANCELLED';
export type FlowPhase = 'APPROVAL' | 'EXECUTION' | 'DONE';

export const FLOW_STATUS_LABELS: Record<FlowStatus, string> = {
  RUNNING: '进行中', COMPLETED: '已完成', RETURNED: '已退回', WITHDRAWN: '已撤回', REJECTED: '不同意',
  REVOKED: '已撤销审核', TERMINATED: '已终止', CANCELLED: '已取消',
};

export function decideResubmit(prev: {
  status: FlowStatus;
  key_hash: string | null;
  resume_seq: number | null;
}, nextHash: string): { mode: 'RESUME'; seq: number } | { mode: 'NEW_ROUND' } {
  if ((prev.status === 'RETURNED' || prev.status === 'WITHDRAWN') && prev.key_hash === nextHash && prev.resume_seq != null) {
    return { mode: 'RESUME', seq: prev.resume_seq };
  }
  return { mode: 'NEW_ROUND' };
}

/** 关键内容：对方、调整金额、合同总额、明细（产品、数量、单价）、款项计划；稳定序列化 */
export function buildKeyContent(input: {
  partner_id: number | null;
  adjustment_amount: number | null;
  total_amount: number | null;
  lines: Array<{ id?: number; product_model_id: number; quantity: number; unit_price: number }>;
  terms?: Array<{ name: string; amount: number; trigger_event?: string | null; offset_days?: number | null }>;
}): string {
  const money = (n: number | null | undefined) => Math.round(Number(n || 0) * 100);
  const lines = [...input.lines]
    .map((l) => [Number(l.product_model_id), Number(l.quantity), money(l.unit_price), Number(l.id ?? 0)])
    .sort((a, b) => a[0] - b[0] || a[3] - b[3])
    .map(([p, q, u]) => [p, q, u]);
  const terms = (input.terms ?? []).map((t) => [t.name, money(t.amount), t.trigger_event ?? '', Number(t.offset_days ?? 0)]);
  return JSON.stringify({
    partner: input.partner_id ?? null,
    adjustment: money(input.adjustment_amount),
    total: money(input.total_amount),
    lines,
    terms,
  });
}

// --------------------------------------------
// 自动环节条件求值
// --------------------------------------------
export interface ContractFacts {
  planned_quantity: number;
  executed_quantity: number;
  total_amount: number;
  paid_amount: number;
  received_amount: number;
  invoiced_amount: number;
  dates: Record<string, string | null | undefined>;
  /** 今天（本地日期 YYYY-MM-DD） */
  today: string;
  /** S3：双方盖章版已上传 */
  signed_copy?: boolean;
  /** S3：按款项名称（name_code）是否已全部结清 */
  term_settled?: Record<string, boolean>;
  /** S5：销售合同有效预留数量（已出库 + 有效预留 ≥ 计划数量即“全部预留”） */
  reserved_quantity?: number;
  /** S6：合同已出库设备全部有通过 / 有条件通过的安装验收 */
  acceptance_done?: boolean;
}

const cents = (n: number) => Math.round(Number(n || 0) * 100);

export function evaluateAutoCondition(code: string | null | undefined, param: string | null | undefined, f: ContractFacts): boolean {
  switch (code) {
    case 'INBOUND_ALL':
    case 'OUTBOUND_ALL':
      return f.planned_quantity > 0 && f.executed_quantity >= f.planned_quantity;
    case 'INVOICE_ALL':
      return f.total_amount > 0 && cents(f.invoiced_amount) >= cents(f.total_amount);
    case 'PAID_RATIO':
    case 'RECEIVED_RATIO': {
      const ratio = Number(param ?? 100) || 100;
      const done = code === 'PAID_RATIO' ? f.paid_amount : f.received_amount;
      return f.total_amount > 0 && cents(done) * 100 >= Math.round(cents(f.total_amount) * ratio);
    }
    case 'DATE_REACHED': {
      const date = param ? f.dates[param] : null;
      return Boolean(date) && String(date).slice(0, 10) <= f.today;
    }
    case 'SIGNED_COPY':
      return Boolean(f.signed_copy);
    case 'TERM_SETTLED':
      return Boolean(param && f.term_settled?.[param]);
    case 'RESERVED_ALL':
      return f.planned_quantity > 0 && f.executed_quantity + Number(f.reserved_quantity || 0) >= f.planned_quantity;
    case 'ACCEPTANCE_DONE':
      return Boolean(f.acceptance_done);
    default:
      return false;
  }
}

// --------------------------------------------
// 进度、卡住判定（Property 12）、门禁、状态映射
// --------------------------------------------
export function computeProgress(stepDone: boolean[]): { done: number; total: number } {
  return { done: stepDone.filter(Boolean).length, total: stepDone.length };
}

export function isStuck(input: {
  slas: SlaState[];
  /** 被退回、仍未重新提交时，退回后经过的工作小时 */
  returnedWorkHours: number | null;
  returnedThresholdHours: number;
}): { stuck: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.slas.includes('OVERDUE')) reasons.push('超时');
  else if (input.slas.includes('WARN')) reasons.push('即将超时');
  if (input.returnedWorkHours != null && input.returnedWorkHours >= input.returnedThresholdHours) reasons.push('退回后未重新提交');
  return { stuck: reasons.length > 0, reasons };
}

/** 执行门禁：非已审核合同不能入库、出库、收付款、登记发票 */
export function assertExecutable(auditStatus: string, operation: string): string | null {
  return auditStatus === 'APPROVED' ? null : `合同未审核通过，不能${operation}`;
}

/** 流程状态对应的合同审核状态 */
export const FLOW_AUDIT_STATUS: Record<FlowStatus, string> = {
  RUNNING: 'PENDING_APPROVAL', // 审批阶段；执行阶段为 APPROVED，见 auditStatusOfFlow
  COMPLETED: 'APPROVED',
  RETURNED: 'DRAFT',
  WITHDRAWN: 'DRAFT',
  REJECTED: 'REJECTED',
  REVOKED: 'DRAFT',
  TERMINATED: 'APPROVED',
  CANCELLED: 'VOID',
};

export function auditStatusOfFlow(status: FlowStatus, phase: FlowPhase): string {
  if (status === 'RUNNING') return phase === 'APPROVAL' ? 'PENDING_APPROVAL' : 'APPROVED';
  return FLOW_AUDIT_STATUS[status];
}

/**
 * 不卡壳（Property 11）：非终态流程至少有一个在职用户能推动它——
 * 当前待办处理人在职；或审批阶段发起人可撤回；或存在系统管理员可干预。
 */
export function assertNotDeadlocked(state: {
  status: FlowStatus;
  phase: FlowPhase;
  pendingHandlerIds: number[];
  submitterId: number;
  activeUserIds: ReadonlySet<number>;
  adminIds: number[];
}): boolean {
  if (state.status !== 'RUNNING') return true;
  if (state.pendingHandlerIds.some((id) => state.activeUserIds.has(id))) return true;
  if (state.phase === 'APPROVAL' && state.activeUserIds.has(state.submitterId)) return true;
  return state.adminIds.some((id) => state.activeUserIds.has(id));
}
