// --------------------------------------------
// 现场运维规则（S6，纯函数，前后端与测试共用）
// 依据：HW-MNT-01 巡查维护、HW-IMP-01 安装验收、HW-TRN-01 培训考核、HW-SOP-04～09
// 所有记录追加式：已提交的不改，错了追加更正或作废重做。
// --------------------------------------------
import type { RuleViolation } from './org';
import { addDays as addDaysToDate } from './paymentTerms';
import { isWorkday, type WorkCalendar } from './workCalendar';

// --------------------------------------------
// 设备类别、运行状态、科室类型
// --------------------------------------------
export type DeviceCategory = 'GZ' | 'GW' | 'DW' | 'HJ' | 'SJ' | 'JQ' | 'OTHER';
export const DEVICE_CATEGORY_LABELS: Record<DeviceCategory, string> = {
  GZ: '高值智能柜',
  GW: '高值耗材智能屋',
  DW: '低值耗材智能屋',
  HJ: '普通耗材智能货架',
  SJ: '诊断试剂智能柜',
  JQ: '耗材转运机器人',
  OTHER: '其他',
};

export type OperationStatus = 'PENDING_INSTALL' | 'TRIAL' | 'IN_USE' | 'SUSPENDED' | 'WITHDRAWN';
export const OPERATION_STATUS_LABELS: Record<OperationStatus, string> = {
  PENDING_INSTALL: '待安装',
  TRIAL: '试运行',
  IN_USE: '在用',
  SUSPENDED: '停用',
  WITHDRAWN: '已撤出',
};

export type DeptType = 'OR' | 'INTERVENTION' | 'LAB' | 'WARD' | 'CENTRAL' | 'OTHER';
export const DEPT_TYPE_LABELS: Record<DeptType, string> = {
  OR: '手术室',
  INTERVENTION: '介入',
  LAB: '检验',
  WARD: '普通病区',
  CENTRAL: '中心库',
  OTHER: '其他',
};

/** 运行状态由单据驱动（需求 3.3）：返回目标状态，不合法时返回错误 */
export type OperationEvent = 'SHIPPED' | 'TRIAL' | 'ACCEPTED' | 'ACCEPT_REVOKED' | 'SUSPEND' | 'RESUME' | 'WITHDRAW' | 'SHIP_REVERSED';
export function nextOperationStatus(current: OperationStatus | null | undefined, event: OperationEvent): { status: OperationStatus | null } | { error: string } {
  const cur = current ?? null;
  switch (event) {
    case 'SHIPPED':
      return { status: 'PENDING_INSTALL' };
    case 'SHIP_REVERSED':
      return cur === 'PENDING_INSTALL' || cur === null ? { status: null } : { error: '设备已安装，不能冲红出库，请走撤出' };
    case 'TRIAL':
      return cur === 'PENDING_INSTALL' || cur === 'TRIAL' || cur === null ? { status: 'TRIAL' } : { error: `设备当前为“${OPERATION_STATUS_LABELS[cur]}”，不能进入试运行` };
    case 'ACCEPTED':
      return cur === 'TRIAL' ? { status: 'IN_USE' } : { error: '设备须先进入试运行' };
    case 'ACCEPT_REVOKED':
      return cur === 'IN_USE' ? { status: 'TRIAL' } : { error: '设备不在用，不能撤销验收' };
    case 'SUSPEND':
      return cur === 'IN_USE' || cur === 'TRIAL' ? { status: 'SUSPENDED' } : { error: '只有试运行、在用的设备可以停用' };
    case 'RESUME':
      return cur === 'SUSPENDED' ? { status: 'IN_USE' } : { error: '设备未停用' };
    case 'WITHDRAW':
      return cur === 'WITHDRAWN' ? { error: '设备已撤出' } : { status: 'WITHDRAWN' };
    default:
      return { error: '操作无效' };
  }
}

/** 会生成巡查计划的运行状态（需求 6.3） */
export const PLANNABLE_STATUSES: OperationStatus[] = ['TRIAL', 'IN_USE'];

/** 停用满 30 天恢复前须专项检查（需求 13.2） */
export const SUSPEND_SPECIAL_CHECK_DAYS = 30;

// --------------------------------------------
// 运维档案
// --------------------------------------------
export const SALES_SCALE_OPTIONS = ['<3000万', '3000万～1亿', '>1亿'] as const;
export type ManagedScope = 'HIGH' | 'LOW' | 'REAGENT' | 'GENERAL';
export const MANAGED_SCOPE_LABELS: Record<ManagedScope, string> = { HIGH: '高值耗材', LOW: '低值耗材', REAGENT: '诊断试剂', GENERAL: '通用 / 转运' };
/** 第 29 项：管理范围对应的设备类别 */
export const SCOPE_CATEGORIES: Record<ManagedScope, DeviceCategory[]> = { HIGH: ['GZ', 'GW'], LOW: ['DW', 'HJ'], REAGENT: ['SJ'], GENERAL: ['JQ'] };

/** 进入试运行、在用前档案须有院内责任人与默认工程师（需求 1.2） */
export function profileGaps(p: { hospital_owner_name?: string | null; hospital_owner_phone?: string | null; engineer_id?: number | null } | null | undefined): string[] {
  const gaps: string[] = [];
  if (!p || !p.hospital_owner_name || !String(p.hospital_owner_name).trim()) gaps.push('院内设备责任人');
  if (!p || !p.hospital_owner_phone || !/^1\d{10}$/.test(String(p.hospital_owner_phone).trim())) gaps.push('院内设备责任人手机');
  if (!p || !p.engineer_id) gaps.push('默认运维工程师');
  return gaps;
}

// --------------------------------------------
// 检查项、计划规则
// --------------------------------------------
export type CheckKind = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'SENSOR' | 'SPECIAL';
export const CHECK_KIND_LABELS: Record<CheckKind, string> = {
  MONTHLY: '月度巡查',
  QUARTERLY: '季度养护',
  ANNUAL: '年度检查',
  SENSOR: '传感器比对',
  SPECIAL: '专项检查',
};
/** 记录编号前缀（需求 7.6） */
export const RECORD_PREFIX: Record<CheckKind, string> = { MONTHLY: 'XC', QUARTERLY: 'WH', ANNUAL: 'NJ', SENSOR: 'BD', SPECIAL: 'ZX' };

export type ResultType = 'OK_NG' | 'NUMBER' | 'TEXT';

export interface CheckItemLike {
  id: number;
  name: string;
  standard?: string | null;
  abnormal_guide?: string | null;
  evidence_hint?: string | null;
  is_key: boolean | number;
  result_type: ResultType;
  range_min?: number | null;
  range_max?: number | null;
  unit?: string | null;
}

// --------------------------------------------
// 巡查养护模板级 SOP 作业指导卡（按设备类别 × 检查类别配置，开始记录时快照）
// --------------------------------------------
export interface SopGuide {
  device_category: DeviceCategory;
  kind: CheckKind;
  sop_code: string;
  title: string;
  version: string;
  prep_notes: string | null;
  steps: string[];
  attachment_id: number | null;
  attachment_name?: string | null;
  updated_at?: string | null;
}

export function validateSopGuide(input: {
  device_category?: unknown;
  kind?: unknown;
  sop_code?: unknown;
  title?: unknown;
  version?: unknown;
  steps?: unknown;
}): { steps: string[]; violations: RuleViolation[] } {
  const v: RuleViolation[] = [];
  if (!Object.keys(DEVICE_CATEGORY_LABELS).includes(String(input.device_category))) {
    v.push({ field: 'device_category', message: '设备类别不合法' });
  }
  if (!Object.keys(CHECK_KIND_LABELS).includes(String(input.kind))) {
    v.push({ field: 'kind', message: '检查类别不合法' });
  }
  if (!String(input.sop_code ?? '').trim()) v.push({ field: 'sop_code', message: '请填写 SOP 编号' });
  if (!String(input.title ?? '').trim()) v.push({ field: 'title', message: '请填写 SOP 标题' });
  const rawSteps = Array.isArray(input.steps)
    ? input.steps
    : typeof input.steps === 'string'
      ? input.steps.split(/\r?\n/)
      : [];
  const steps = rawSteps.map((s) => String(s ?? '').trim()).filter(Boolean);
  if (steps.length === 0) v.push({ field: 'steps', message: '请至少填写 1 条标准作业步骤' });
  if (steps.length > 12) v.push({ field: 'steps', message: 'SOP 作业步骤最多 12 条，请保持简明扼要' });
  return { steps, violations: v };
}

export interface CheckResultInput {
  check_item_id: number;
  result?: 'OK' | 'NG' | 'NA' | null;
  value?: number | null;
  text_value?: string | null;
  description?: string | null;
  action?: string | null;
  photo_ids?: number[] | null;
  transfer_to?: 'NONE' | 'ISSUE' | 'REPAIR' | null;
}

/** 单项判定：默认正常；数值超出合格范围自动判为异常（需求 7.2） */
export function evaluateCheckItem(item: CheckItemLike, input: CheckResultInput | undefined): 'OK' | 'NG' | 'NA' {
  if (!input) return 'OK';
  if (input.result === 'NA') return 'NA';
  if (item.result_type === 'NUMBER' && input.value != null && input.value !== ('' as any)) {
    const v = Number(input.value);
    if (item.range_min != null && v < Number(item.range_min)) return 'NG';
    if (item.range_max != null && v > Number(item.range_max)) return 'NG';
    if (input.result === 'NG') return 'NG';
    return 'OK';
  }
  return input.result === 'NG' ? 'NG' : 'OK';
}

/** 提交前校验：异常须说明、照片、现场处置；关键项异常须选去向；数值项须填写 */
export function validateCheckResults(items: CheckItemLike[], inputs: CheckResultInput[]): RuleViolation[] {
  const byId = new Map(inputs.map((i) => [i.check_item_id, i]));
  const v: RuleViolation[] = [];
  for (const item of items) {
    const input = byId.get(item.id);
    if (item.result_type === 'NUMBER' && (input?.result ?? 'OK') !== 'NA' && (input?.value == null || (input.value as any) === '')) {
      v.push({ field: `items.${item.id}`, message: `“${item.name}”请填写数值` });
      continue;
    }
    const result = evaluateCheckItem(item, input);
    if (result !== 'NG') continue;
    if (!input?.description || !String(input.description).trim()) v.push({ field: `items.${item.id}`, message: `“${item.name}”异常，请填写说明` });
    else if (!input.photo_ids || input.photo_ids.length === 0) v.push({ field: `items.${item.id}`, message: `“${item.name}”异常，请拍照` });
    else if (!input.action || !String(input.action).trim()) v.push({ field: `items.${item.id}`, message: `“${item.name}”异常，请填写现场处置` });
    else if (item.is_key && (!input.transfer_to || input.transfer_to === 'NONE')) v.push({ field: `items.${item.id}`, message: `关键项“${item.name}”异常，请选择转异常跟踪或维修工单` });
  }
  return v;
}

/** 生成规则：M1 每月 1 日；QEND_M1 季末月（3、6、9、12 月）1 日；MM-DD 每年该日 */
export function ruleGeneratesOn(rule: string, date: string): boolean {
  const [, m, d] = date.split('-').map(Number);
  let mm: RegExpExecArray | null;
  if ((mm = /^M(\d{1,2})$/.exec(rule))) return d === Number(mm[1]);
  if ((mm = /^QEND_M(\d{1,2})$/.exec(rule))) return m % 3 === 0 && d === Number(mm[1]);
  if ((mm = /^(\d{2})-(\d{2})$/.exec(rule))) return m === Number(mm[1]) && d === Number(mm[2]);
  return false;
}

/** 生成规则在某日期所属周期的生成日（用于停机后补生成：生成日 ≤ 今天 ≤ 截止日） */
export function generateDateInPeriod(rule: string, date: string): string | null {
  const [y, m] = date.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  let mm: RegExpExecArray | null;
  if ((mm = /^M(\d{1,2})$/.exec(rule))) return `${y}-${pad(m)}-${pad(Number(mm[1]))}`;
  if ((mm = /^QEND_M(\d{1,2})$/.exec(rule))) return m % 3 === 0 ? `${y}-${pad(m)}-${pad(Number(mm[1]))}` : null;
  if ((mm = /^(\d{2})-(\d{2})$/.exec(rule))) return `${y}-${mm[1]}-${mm[2]}`;
  return null;
}

/** 周期键：每月 2026-10；每季 2026Q4；每年 2026 */
export function periodKey(frequency: 'MONTHLY' | 'QUARTERLY' | 'YEARLY', date: string): string {
  const [y, m] = date.split('-').map(Number);
  if (frequency === 'MONTHLY') return `${y}-${String(m).padStart(2, '0')}`;
  if (frequency === 'QUARTERLY') return `${y}Q${Math.ceil(m / 3)}`;
  return String(y);
}

const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 遇非工作日提前到前一个工作日 */
function backToWorkday(date: string, cal: WorkCalendar): string {
  let d = date;
  for (let i = 0; i < 15 && !isWorkday(d, cal); i++) d = addDaysToDate(d, -1);
  return d;
}

/**
 * 截止日规则：M25 当月 25 日（遇非工作日提前）；MEND 当月最后一个工作日；
 * QEND_LAST_WORKDAY 季末月最后一个工作日；MM-DD 当年该日（遇非工作日提前）
 */
export function resolveDueDate(rule: string, generateDate: string, cal: WorkCalendar): string {
  const [y, m] = generateDate.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  let mm: RegExpExecArray | null;
  if ((mm = /^M(\d{1,2})$/.exec(rule))) return backToWorkday(`${y}-${pad(m)}-${pad(Math.min(Number(mm[1]), lastDayOfMonth(y, m)))}`, cal);
  if (rule === 'MEND') return backToWorkday(`${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`, cal);
  if (rule === 'QEND_LAST_WORKDAY') {
    const qm = Math.ceil(m / 3) * 3;
    return backToWorkday(`${y}-${pad(qm)}-${pad(lastDayOfMonth(y, qm))}`, cal);
  }
  if ((mm = /^(\d{2})-(\d{2})$/.exec(rule))) return backToWorkday(`${y}-${mm[1]}-${mm[2]}`, cal);
  return backToWorkday(`${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`, cal);
}

export function validatePlanRule(r: { generate_rule?: unknown; due_rule?: unknown; frequency?: unknown; kind?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(String(r.frequency))) v.push({ field: 'frequency', message: '频率只能是每月、每季或每年' });
  if (!Object.keys(CHECK_KIND_LABELS).includes(String(r.kind))) v.push({ field: 'kind', message: '检查类别不合法' });
  if (!/^(M\d{1,2}|QEND_M\d{1,2}|\d{2}-\d{2})$/.test(String(r.generate_rule))) v.push({ field: 'generate_rule', message: '生成日格式：M1（每月 1 日）、QEND_M1（季末月 1 日）或 10-01' });
  if (!/^(M\d{1,2}|MEND|QEND_LAST_WORKDAY|\d{2}-\d{2})$/.test(String(r.due_rule))) v.push({ field: 'due_rule', message: '截止日格式：M25、MEND、QEND_LAST_WORKDAY 或 12-15' });
  return v;
}

/** 计划唯一键（Property 1） */
export const planKey = (deviceId: number, kind: string, period: string) => `${deviceId}:${kind}:${period}`;

// --------------------------------------------
// 计划状态；返厂维修期间免检（WP5）
// 设备返厂维修期间不在医院：不派新计划（本周期记一条“返厂免检”计划留痕）；截止日落在返厂期间的未完成计划
// 到期改为“返厂免检”而不是逾期；考核看板与月报的覆盖率不把免检设备算作漏检。设备送回后下一周期照常生成。
// --------------------------------------------
export type PlanStatus = 'PENDING' | 'OVERDUE' | 'DONE' | 'CANCELLED' | 'EXEMPT';
export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = { PENDING: '待执行', OVERDUE: '已逾期', DONE: '已完成', CANCELLED: '已取消', EXEMPT: '返厂免检' };
/** 未完成（可执行）的计划状态 */
export const OPEN_PLAN_STATUSES: PlanStatus[] = ['PENDING', 'OVERDUE'];
/** 免检原因（写在计划的取消 / 免检原因里） */
export const DEPOT_EXEMPT_REASON = '返厂维修期间免检';

/** 设备返厂维修的期间（本地日期 YYYY-MM-DD；to 为空表示还没送回） */
export interface DepotWindow {
  from: string;
  to: string | null;
}

/**
 * 一张维修工单对应的返厂期间：返厂方式、未取消；从取回日（创建即返厂时为报修日）到关闭日。
 * 已登记去向后又重新打开的工单，设备已送回（或入库、报废），不再算返厂期间。
 */
export function depotWindowOf(t: {
  repair_mode?: string | null;
  status_id?: string | null;
  depot_pickup_at?: string | null;
  depot_destination?: string | null;
  /** 报修日（本地日期） */
  reported_day: string;
  /** 关闭日（本地日期） */
  closed_day?: string | null;
}): DepotWindow | null {
  if ((t.repair_mode || 'DEPOT') !== 'DEPOT' || t.status_id === 'CANCELLED') return null;
  const from = t.depot_pickup_at ? String(t.depot_pickup_at).slice(0, 10) : t.reported_day;
  if (t.status_id === 'COMPLETED') return { from, to: t.closed_day ? String(t.closed_day).slice(0, 10) : from };
  if (t.depot_destination) return null;
  return { from, to: null };
}

/** 某日设备是否在返厂维修 */
export const awayForRepairOn = (date: string, windows: DepotWindow[]): boolean =>
  windows.some((w) => w.from <= date && (w.to == null || date <= w.to));

/** 设备现在是否在返厂维修：库存状态“维修中”（返厂取回），或有未结束的返厂期间 */
export const atFactoryNow = (statusId: string | null | undefined, windows: DepotWindow[], today: string): boolean =>
  statusId === 'REPAIR' || awayForRepairOn(today, windows);

/**
 * 计划生成资格：试运行 / 在用且不在返厂 → 生成待执行计划（PENDING）；试运行 / 在用但返厂中 → 本周期记“返厂免检”（EXEMPT），
 * 不派给工程师；其余运行状态不生成（null）
 */
export function planEligibility(operationStatus: string | null | undefined, atFactory: boolean): 'PENDING' | 'EXEMPT' | null {
  if (!PLANNABLE_STATUSES.includes(operationStatus as OperationStatus)) return null;
  return atFactory ? 'EXEMPT' : 'PENDING';
}

/** 截止日已过仍未完成的计划：截止日设备在返厂维修 → 返厂免检；否则逾期（专项检查不免检） */
export function overduePlanStatus(kind: string, awayOnDueDate: boolean): 'EXEMPT' | 'OVERDUE' {
  return awayOnDueDate && kind !== 'SPECIAL' ? 'EXEMPT' : 'OVERDUE';
}

// --------------------------------------------
// 巡查养护执行人：巡查养护由我方驻院人员（项目驻场）完成，没有驻场的医院由运维工程师上门
// --------------------------------------------
/**
 * 计划生成时派给谁：运维档案的驻场人员（第一位在职的）→ 默认运维工程师（在职）→ 运维负责人。
 * source = 'OPS_LEAD' 表示该院既没有驻场也没有默认工程师（提醒补档案）。
 */
export function planExecutor(
  profile: { site_staff_ids?: readonly number[] | null; engineer_id?: number | null } | null | undefined,
  isActive: (userId: number) => boolean,
  opsLeadId: number | null,
): { executor: number | null; source: 'SITE_STAFF' | 'ENGINEER' | 'OPS_LEAD' } {
  const staff = (profile?.site_staff_ids ?? []).map(Number).find((id) => id > 0 && isActive(id));
  if (staff) return { executor: staff, source: 'SITE_STAFF' };
  if (profile?.engineer_id && isActive(Number(profile.engineer_id))) return { executor: Number(profile.engineer_id), source: 'ENGINEER' };
  return { executor: opsLeadId, source: 'OPS_LEAD' };
}

/** 操作人：用户 id、是否运维负责人、驻场的医院 */
export interface PlanActor {
  id: number;
  opsLead: boolean;
  staffTerminalIds: readonly number[];
}

/**
 * 谁能执行一条巡查养护计划（开始记录、填写、提交、一键完成、找不到设备、改派、调整日期）：
 * 派给的执行人、该医院的驻场人员、运维负责人。记录同样按 (执行人, 医院) 判断。
 */
export function canExecutePlan(target: { engineer_id?: number | null; terminal_customer_id?: number | null }, actor: PlanActor): boolean {
  if (actor.opsLead) return true;
  if (target.engineer_id != null && Number(target.engineer_id) === actor.id) return true;
  return target.terminal_customer_id != null && actor.staffTerminalIds.includes(Number(target.terminal_customer_id));
}

/** “我的计划”（计划列表 mine=1、手机我的计划、我的待办）：派给我的，加上我驻场医院的；运维负责人也只看这些 */
export const isMyPlan = (target: { engineer_id?: number | null; terminal_customer_id?: number | null }, actor: PlanActor): boolean =>
  canExecutePlan(target, { ...actor, opsLead: false });

/** 不能执行时的提示 */
export const NOT_EXECUTOR_MESSAGE = '只有执行人、本院驻场或运维负责人可以执行';

/** 用户驻场的医院：运维档案“驻场人员”含该用户（site_staff_ids 为 JSON 数组或已解析的数组） */
export function staffTerminalIds(userId: number, profiles: ReadonlyArray<{ terminal_customer_id: number; site_staff_ids: string | readonly number[] | null | undefined }>): number[] {
  const out: number[] = [];
  for (const p of profiles) {
    let ids: unknown = p.site_staff_ids;
    if (typeof ids === 'string') {
      try {
        ids = JSON.parse(ids || '[]');
      } catch {
        ids = [];
      }
    }
    if (Array.isArray(ids) && ids.map(Number).includes(userId)) out.push(Number(p.terminal_customer_id));
  }
  return out;
}

// --------------------------------------------
// 一键批量完成（WP2）：选一批计划，检查项全部按“正常”生成记录并提交；
// 需要现场填写的（数值项、传感器比对的参考仪器与证书）跳过，列出来逐台执行
// --------------------------------------------
/** 一次批量处理的上限（计划、记录） */
export const BATCH_LIMIT = 200;

/** 记录录入方式：逐台扫码执行（默认，空值）/ 一键批量完成 */
export type InspectionEntryMode = 'SCAN' | 'BATCH';
export const ENTRY_MODE_LABELS: Record<InspectionEntryMode, string> = { SCAN: '扫码逐项执行', BATCH: '一键批量完成（全部正常）' };

/** 计划能否一键完成：不能时返回原因（检查项来自开始时的快照） */
export function batchSkipReason(kind: CheckKind, items: Array<Pick<CheckItemLike, 'name' | 'result_type'>>): string | null {
  if (kind === 'SENSOR') return '传感器比对须填写参考仪器与证书，请逐台执行';
  if (items.length === 0) return `没有配置“${CHECK_KIND_LABELS[kind] ?? kind}”检查项`;
  const numeric = items.filter((it) => it.result_type === 'NUMBER').map((it) => it.name);
  if (numeric.length) return `有数值项须现场填写：${numeric.slice(0, 3).join('、')}${numeric.length > 3 ? ` 等 ${numeric.length} 项` : ''}`;
  return null;
}

/** 批量处理的 id 列表：去重、正整数、不超过上限 */
export function normalizeBatchIds(ids: unknown, what = '计划'): { ids: number[]; error: string | null } {
  if (!Array.isArray(ids) || ids.length === 0) return { ids: [], error: `请选择${what}` };
  const list = Array.from(new Set(ids.map((x) => Number(x))));
  if (list.some((x) => !Number.isInteger(x) || x <= 0)) return { ids: [], error: `${what}编号不正确` };
  if (list.length > BATCH_LIMIT) return { ids: [], error: `一次最多处理 ${BATCH_LIMIT} 条${what}` };
  return { ids: list, error: null };
}

/**
 * 巡查养护是否需要院方确认：巡查养护由我方驻院人员（项目驻场）完成，默认不需要院方确认（NONE，提交即完成）；
 * 管理员可改为 BATCH（同一医院一批记录一次签名或一条短信）。未设置按 NONE。维修、验收的院方确认不受影响。
 */
export type InspectionConfirmMode = 'BATCH' | 'NONE';
export const INSPECTION_CONFIRM_MODE_LABELS: Record<InspectionConfirmMode, string> = {
  NONE: '不需要院方确认（默认，提交即完成）',
  BATCH: '需要院方确认（同一医院一批记录一次签名或一条短信）',
};
export const DEFAULT_INSPECTION_CONFIRM_MODE: InspectionConfirmMode = 'NONE';
export const parseInspectionConfirmMode = (v: unknown): InspectionConfirmMode => (v === 'BATCH' ? 'BATCH' : 'NONE');
/** 按设置无需院方确认时写入确认记录的说明 */
export const NO_CONFIRM_NOTE = '按设置无需院方确认';

/** 批量院方确认：记录须都在待院方确认、属于同一医院 */
export function validateConfirmBatch(records: Array<{ id: number; status: string; terminal_customer_id: number | null; record_no?: string }>): RuleViolation[] {
  const v: RuleViolation[] = [];
  const notReady = records.filter((r) => r.status !== 'PENDING_CONFIRM');
  if (notReady.length) v.push({ field: 'biz_ids', message: `${notReady.map((r) => r.record_no ?? `#${r.id}`).slice(0, 3).join('、')} 不在待院方确认状态` });
  const hospitals = new Set(records.map((r) => r.terminal_customer_id ?? 0));
  if (hospitals.size > 1) v.push({ field: 'biz_ids', message: '一次确认的记录须属于同一家医院' });
  return v;
}

// --------------------------------------------
// 异常跟踪
// --------------------------------------------
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';
export const SEVERITY_LABELS: Record<Severity, string> = { HIGH: '高', MEDIUM: '中', LOW: '低' };
export const SEVERITY_DUE_DAYS: Record<Severity, number> = { HIGH: 3, MEDIUM: 7, LOW: 30 };

export function defaultIssueDue(severity: Severity, from: string): string {
  return addDaysToDate(from, SEVERITY_DUE_DAYS[severity] ?? 7);
}

// --------------------------------------------
// 院方确认（Property 4）
// --------------------------------------------
export const CONFIRM_TOKEN_DAYS = 7;

/** 链接能否使用：未使用、未过期、仍在等待确认 */
export function tokenUsable(row: { status: string; expires_at: string | null; token_hash: string | null } | null | undefined, now: string): 'OK' | 'USED' | 'EXPIRED' | 'NOT_FOUND' {
  if (!row || !row.token_hash) return 'NOT_FOUND';
  if (row.status !== 'SENT') return 'USED';
  if (!row.expires_at || row.expires_at <= now) return 'EXPIRED';
  return 'OK';
}

// --------------------------------------------
// 安装验收
// --------------------------------------------
export interface AcceptanceTest {
  code: string;
  name: string;
  content?: string;
  result?: 'PASS' | 'FAIL' | 'NA' | null;
  note?: string | null;
}

/** 进入试运行：全部测试通过或不适用 */
export function validateTrial(tests: AcceptanceTest[]): RuleViolation[] {
  const pending = tests.filter((t) => !t.result);
  if (pending.length) return [{ field: 'tests', message: `还有 ${pending.length} 项测试未填写结果` }];
  const failed = tests.filter((t) => t.result === 'FAIL');
  if (failed.length) return [{ field: 'tests', message: `测试未通过：${failed.map((t) => t.name).join('、')}` }];
  return [];
}

export type AcceptanceConclusion = 'PASS' | 'CONDITIONAL' | 'FAIL';
export interface OpenItem {
  content: string;
  owner_id: number | null;
  due_date: string | null;
}

export function validateConclusion(conclusion: unknown, openItems: OpenItem[] | null | undefined): RuleViolation[] {
  if (!['PASS', 'CONDITIONAL', 'FAIL'].includes(String(conclusion))) return [{ field: 'conclusion', message: '请选择验收结论' }];
  if (conclusion === 'CONDITIONAL') {
    const items = openItems ?? [];
    if (items.length === 0) return [{ field: 'open_items', message: '有条件通过须填写遗留项' }];
    const bad = items.findIndex((i) => !i.content || !String(i.content).trim() || !i.owner_id || !i.due_date);
    if (bad >= 0) return [{ field: `open_items[${bad}]`, message: `第 ${bad + 1} 条遗留项须填写内容、责任人、期限` }];
  }
  return [];
}

/** 设备维保截止：投用日 + 合同维保月数；合同未设起止时用合同截止日 */
/** 根据验收合格起算日期与维保年限（年，支持小数如 0.5/1.5）计算维保截止日期 */
export function calculateWarrantyEndDate(startDate: string, warrantyYears: number | null | undefined): string | null {
  const s = String(startDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const years = Number(warrantyYears);
  if (!Number.isFinite(years) || years <= 0) return null;
  const months = Math.round(years * 12);
  if (months <= 0) return null;
  const [cy, cm, cd] = s.split('-').map(Number);
  const total = cm - 1 + months;
  const y = cy + Math.floor(total / 12);
  const m = (total % 12) + 1;
  const d = Math.min(cd, lastDayOfMonth(y, m));
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function deviceWarrantyEnd(
  commissioned: string,
  contract: { warranty_years?: number | null; warranty_start_date?: string | null; warranty_end_date?: string | null }
): string | null {
  // 优先按合同约定的维保年限（年）自验收合格日起算
  if (contract.warranty_years != null && Number(contract.warranty_years) > 0) {
    return calculateWarrantyEndDate(commissioned, Number(contract.warranty_years));
  }
  const s = contract.warranty_start_date ? String(contract.warranty_start_date).slice(0, 10) : null;
  const e = contract.warranty_end_date ? String(contract.warranty_end_date).slice(0, 10) : null;
  if (!s || !e) return e;
  const [sy, sm, sd] = s.split('-').map(Number);
  const [ey, em, ed] = e.split('-').map(Number);
  const months = (ey - sy) * 12 + (em - sm) + (ed >= sd ? 0 : -1);
  if (months <= 0) return e;
  const [cy, cm, cd] = commissioned.split('-').map(Number);
  const total = cm - 1 + months;
  const y = cy + Math.floor(total / 12);
  const m = (total % 12) + 1;
  const d = Math.min(cd, lastDayOfMonth(y, m));
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// --------------------------------------------
// 培训考核（需求 14、15）
// --------------------------------------------
export interface ExamItem {
  code: string;
  name: string;
  full_score: number;
  is_key: boolean;
}

/** 合格：总分 ≥ 80 且关键项全部 ≥ 该项满分的 60% */
export function examResult(items: ExamItem[], scores: Record<string, number>): { total: number; passed: boolean; failed_keys: string[]; violations: RuleViolation[] } {
  const violations: RuleViolation[] = [];
  for (const it of items) {
    const s = scores[it.code];
    if (s == null || Number.isNaN(Number(s))) violations.push({ field: it.code, message: `请填写“${it.name}”得分` });
    else if (Number(s) < 0 || Number(s) > it.full_score) violations.push({ field: it.code, message: `“${it.name}”得分需在 0～${it.full_score} 之间` });
  }
  const total = Math.round(items.reduce((sum, it) => sum + Number(scores[it.code] || 0), 0) * 10) / 10;
  const failedKeys = items.filter((it) => it.is_key && Number(scores[it.code] || 0) < it.full_score * 0.6).map((it) => it.name);
  return { total, passed: violations.length === 0 && total >= 80 && failedKeys.length === 0, failed_keys: failedKeys, violations };
}

/** 签到时间窗：开始前 30 分钟至结束后 2 小时 */
export function signinOpen(training: { start_at: string; minutes: number }, now: string): boolean {
  const start = Date.parse(training.start_at);
  const end = start + Number(training.minutes || 0) * 60_000;
  const t = Date.parse(now);
  return t >= start - 30 * 60_000 && t <= end + 2 * 3_600_000;
}

/** 随堂考核题（按设备类别或通用 ALL 配置；参训人扫码签到后可选作答自动判分并留存答卷） */
export interface QuizQuestion {
  code: string;
  device_category: DeviceCategory | 'ALL';
  question: string;
  options: string[];
  answer_index: number;
  explanation?: string | null;
}

export interface QuizAnswerDetail {
  code: string;
  question: string;
  chosen_index: number;
  chosen_text: string;
  answer_index: number;
  answer_text: string;
  correct: boolean;
  explanation: string | null;
}

export function selectQuizQuestions(all: ReadonlyArray<QuizQuestion>, categories: ReadonlyArray<string>): QuizQuestion[] {
  const cats = new Set((categories ?? []).filter(Boolean));
  const matched = all.filter((q) => cats.has(q.device_category));
  const general = all.filter((q) => q.device_category === 'ALL');
  if (matched.length > 0) {
    // 设备专项题优先，不足 5 题时用通用题补齐，上限 8 题避免现场负担过重
    const extra = general.slice(0, Math.max(0, 5 - matched.length));
    return [...matched, ...extra].slice(0, 8);
  }
  return general.slice(0, 8);
}

export function validateQuizQuestions(questions: ReadonlyArray<Partial<QuizQuestion>>): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!Array.isArray(questions) || questions.length === 0) {
    return [{ field: 'questions', message: '请至少保留 1 道随堂考题' }];
  }
  const validCats = new Set(['ALL', ...Object.keys(DEVICE_CATEGORY_LABELS)]);
  questions.forEach((q, idx) => {
    const label = `第 ${idx + 1} 题`;
    if (!validCats.has(String(q.device_category ?? 'ALL'))) v.push({ field: `questions[${idx}].device_category`, message: `${label}设备类别不合法` });
    if (!String(q.question ?? '').trim()) v.push({ field: `questions[${idx}].question`, message: `${label}请填写题干` });
    const opts = (q.options ?? []).map((o) => String(o ?? '').trim()).filter(Boolean);
    if (opts.length < 2 || opts.length > 6) v.push({ field: `questions[${idx}].options`, message: `${label}需设置 2～6 个有效选项` });
    const ans = Number(q.answer_index);
    if (!Number.isInteger(ans) || ans < 0 || ans >= opts.length) {
      v.push({ field: `questions[${idx}].answer_index`, message: `${label}请选择正确的标准答案` });
    }
  });
  return v;
}

export function gradeQuiz(
  questions: ReadonlyArray<QuizQuestion>,
  answers: Record<string, number>,
): { total_score: number; correct_count: number; question_count: number; passed: boolean; details: QuizAnswerDetail[]; violations: RuleViolation[] } {
  if (questions.length === 0) {
    return { total_score: 0, correct_count: 0, question_count: 0, passed: false, details: [], violations: [{ field: 'questions', message: '当前培训没有配置随堂考题' }] };
  }
  const violations: RuleViolation[] = [];
  const details: QuizAnswerDetail[] = [];
  let correctCount = 0;
  questions.forEach((q, i) => {
    const chosen = answers?.[q.code];
    if (chosen == null || !Number.isInteger(Number(chosen)) || Number(chosen) < 0 || Number(chosen) >= q.options.length) {
      violations.push({ field: q.code, message: `请作答第 ${i + 1} 题` });
      return;
    }
    const idx = Number(chosen);
    const ok = idx === q.answer_index;
    if (ok) correctCount++;
    details.push({
      code: q.code,
      question: q.question,
      chosen_index: idx,
      chosen_text: q.options[idx] ?? '',
      answer_index: q.answer_index,
      answer_text: q.options[q.answer_index] ?? '',
      correct: ok,
      explanation: q.explanation ?? null,
    });
  });
  const totalScore = Math.round((correctCount / questions.length) * 1000) / 10;
  return {
    total_score: totalScore,
    correct_count: correctCount,
    question_count: questions.length,
    passed: violations.length === 0 && totalScore >= 80,
    details,
    violations,
  };
}

/** 将随堂答题正确率折算为各考核评分项得分，使总分与 examResult、HW-TZ-03 台账完全一致 */
export function scoresFromQuizRatio(items: ReadonlyArray<ExamItem>, correctCount: number, questionCount: number): Record<string, number> {
  if (items.length === 0 || questionCount <= 0) return {};
  const ratio = Math.max(0, Math.min(1, correctCount / questionCount));
  const targetTotal = Math.round(ratio * 1000) / 10;
  const out: Record<string, number> = {};
  let sum = 0;
  for (const it of items) {
    const s = Math.round(it.full_score * ratio * 10) / 10;
    out[it.code] = s;
    sum = Math.round((sum + s) * 10) / 10;
  }
  const diff = Math.round((targetTotal - sum) * 10) / 10;
  if (diff !== 0) {
    const adjustItem = [...items].sort((a, b) => b.full_score - a.full_score)[0];
    if (adjustItem) {
      const next = Math.round((out[adjustItem.code] + diff) * 10) / 10;
      out[adjustItem.code] = Math.max(0, Math.min(adjustItem.full_score, next));
    }
  }
  return out;
}

/** 培训留痕状态（非强制阻断，仅用于列表/详情清晰提示留痕完整度） */
export function trainingTraceSummary(input: {
  signed: number;
  examined: number;
  photo_count: number;
  attachment_count: number;
}): { ready: boolean; gaps: string[] } {
  const gaps: string[] = [];
  if (input.signed === 0) gaps.push('暂无签到');
  else if (input.examined < input.signed) gaps.push(`待考核 ${input.signed - input.examined} 人`);
  if (input.photo_count === 0 && input.attachment_count === 0) gaps.push('待传现场照片或附件');
  return { ready: input.signed > 0 && input.examined > 0 && (input.photo_count > 0 || input.attachment_count > 0), gaps };
}

// --------------------------------------------
// SPD 核查（需求 16）
// --------------------------------------------
export function validateSpdCheck(c: {
  daily_diff_total?: number | null;
  daily_diff_same_day?: number | null;
  monthly_reconciled?: boolean | number | null;
  monthly_attachment_id?: number | null;
  push_expiry?: boolean | number | null;
  push_expiry_attachment_id?: number | null;
  push_low_stock?: boolean | number | null;
  push_low_stock_attachment_id?: number | null;
  push_offline?: boolean | number | null;
  push_offline_attachment_id?: number | null;
}, submitting: boolean): RuleViolation[] {
  const v: RuleViolation[] = [];
  const total = c.daily_diff_total;
  const same = c.daily_diff_same_day;
  if (total != null && !(Number(total) >= 0)) v.push({ field: 'daily_diff_total', message: '日清差异总数不能为负' });
  if (same != null && !(Number(same) >= 0)) v.push({ field: 'daily_diff_same_day', message: '当日处理数不能为负' });
  if (total != null && same != null && Number(same) > Number(total)) v.push({ field: 'daily_diff_same_day', message: '当日处理数不能大于差异总数' });
  if (submitting) {
    if (total == null || same == null) v.push({ field: 'daily_diff_total', message: '请填写日清差异总数与当日处理数' });
    if (c.monthly_reconciled && !c.monthly_attachment_id) v.push({ field: 'monthly_attachment_id', message: '月结已完成须上传三方确认附件' });
    if (c.push_expiry && !c.push_expiry_attachment_id) v.push({ field: 'push_expiry_attachment_id', message: '近效期预警已推送须上传截图' });
    if (c.push_low_stock && !c.push_low_stock_attachment_id) v.push({ field: 'push_low_stock_attachment_id', message: '库存下限预警已推送须上传截图' });
    if (c.push_offline && !c.push_offline_attachment_id) v.push({ field: 'push_offline_attachment_id', message: '离线故障预警已推送须上传截图' });
  }
  return v;
}

/** 上一个月 YYYY-MM */
export function previousMonth(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
