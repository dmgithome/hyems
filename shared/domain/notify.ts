// --------------------------------------------
// 通知与提醒规则（S4，纯函数，前后端与测试共用）
// 规则只决定“提醒谁、何时、走什么渠道”，不改变业务状态。
// --------------------------------------------
import { DEFAULT_WORK_CALENDAR, type WorkCalendar } from './workCalendar';

export type NotifyCategory = 'FLOW' | 'MONEY' | 'DEVICE' | 'SYSTEM';
export type NotifyChannel = 'WECHAT' | 'SMS' | 'EMAIL';

export const NOTIFY_CATEGORY_LABELS: Record<NotifyCategory, string> = {
  FLOW: '审批与流程',
  MONEY: '款项',
  DEVICE: '设备、仓储与售后',
  SYSTEM: '系统',
};

export const NOTIFY_CHANNEL_LABELS: Record<NotifyChannel, string> = { WECHAT: '微信', SMS: '短信', EMAIL: '邮件' };

// --------------------------------------------
// 接收人
// --------------------------------------------
/**
 * EVENT_RECEIVERS：事件自带接收人；OWNER：业务对象负责人；SUBMITTER：流程发起人；
 * HANDLER：维修工单处理人；SITE_MANAGERS：具备现场运维管理权限（site.manage）的在职主管；{ user }、{ role }：直接指定人员或角色
 */
export type ReceiverSpec = 'EVENT_RECEIVERS' | 'OWNER' | 'SUBMITTER' | 'HANDLER' | 'SITE_MANAGERS' | { role: string } | { user: number };

export const RECEIVER_LABELS: Record<string, string> = {
  EVENT_RECEIVERS: '处理人 / 相关人',
  OWNER: '负责人',
  SUBMITTER: '发起人',
  HANDLER: '维修处理人',
  SITE_MANAGERS: '运维主管',
};

export interface ReceiverContext {
  eventReceivers: number[];
  ownerId?: number | null;
  submitterId?: number | null;
  handlerId?: number | null;
  siteManagerIds?: number[];
  usersOfRole: (role: string) => number[];
  activeUserIds: ReadonlySet<number>;
}

/** 展开接收人：去掉停用、不存在的用户，去重并保持出现顺序 */
export function expandReceivers(specs: ReceiverSpec[], ctx: ReceiverContext): number[] {
  const out: number[] = [];
  const push = (id: number | null | undefined) => {
    if (id == null || id <= 0 || !ctx.activeUserIds.has(id) || out.includes(id)) return;
    out.push(id);
  };
  for (const s of specs) {
    if (s === 'EVENT_RECEIVERS') ctx.eventReceivers.forEach(push);
    else if (s === 'OWNER') push(ctx.ownerId);
    else if (s === 'SUBMITTER') push(ctx.submitterId);
    else if (s === 'HANDLER') push(ctx.handlerId);
    else if (s === 'SITE_MANAGERS' || (typeof s === 'string' && (s as string) === 'OPS_LEAD')) (ctx.siteManagerIds ?? []).forEach(push);
    else if (typeof s === 'object' && 'role' in s) ctx.usersOfRole(s.role).forEach(push);
    else if (typeof s === 'object' && 'user' in s) push(Number(s.user));
  }
  return out;
}

export const receiverLabel = (s: ReceiverSpec, roleNames: Record<string, string> = {}, userNames: Record<number, string> = {}) =>
  typeof s === 'string' ? RECEIVER_LABELS[s] ?? s : 'role' in s ? `角色：${roleNames[s.role] ?? s.role}` : `人员：${userNames[s.user] ?? s.user}`;

// --------------------------------------------
// 提醒规则（预置；参数、接收人、是否必达、启用可由管理员调整）
// --------------------------------------------
export interface ReminderRuleSeed {
  code: string;
  category: NotifyCategory;
  name: string;
  /** EVENT：由 domain_events 触发；SCAN：每日扫描；DIGEST：早报 / 周报；RECEIPT：报修短信回执 */
  source: 'EVENT' | 'SCAN' | 'DIGEST' | 'RECEIPT';
  /** 触发的事件类型（逗号分隔，可多个） */
  event_type: string | null;
  params: Record<string, number | boolean>;
  receivers: ReceiverSpec[];
  must_reach: boolean;
  sms_receipt?: boolean;
  /** 参数说明（管理页面显示） */
  param_labels?: Record<string, string>;
}

export const REMINDER_RULE_SEEDS: ReminderRuleSeed[] = [
  // 合同流程（S2 事件）
  { code: 'FLOW_TASK_ARRIVED', category: 'FLOW', name: '环节到达（待我处理）', source: 'EVENT', event_type: 'TASK_ARRIVED', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '加急合同为必达' } },
  { code: 'FLOW_TASK_WARN', category: 'FLOW', name: '环节快到期', source: 'EVENT', event_type: 'WARN', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_TASK_OVERDUE', category: 'FLOW', name: '环节超时', source: 'EVENT', event_type: 'OVERDUE,OVERDUE_REPEAT', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '加急合同为必达' } },
  { code: 'FLOW_TASK_FORWARDED', category: 'FLOW', name: '超时转交', source: 'EVENT', event_type: 'FORWARDED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: true },
  { code: 'FLOW_RETURNED', category: 'FLOW', name: '被退回', source: 'EVENT', event_type: 'RETURNED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_REJECTED', category: 'FLOW', name: '不同意', source: 'EVENT', event_type: 'REJECTED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_APPROVED', category: 'FLOW', name: '审批通过', source: 'EVENT', event_type: 'APPROVED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_COMMENT', category: 'FLOW', name: '有人评论', source: 'EVENT', event_type: 'COMMENT', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_URGED', category: 'FLOW', name: '被催办（第 3 次起必达）', source: 'EVENT', event_type: 'URGED', params: { must_reach_from: 3 }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { must_reach_from: '第几次催办起必达' } },
  { code: 'FLOW_REOPENED', category: 'FLOW', name: '自动环节重开', source: 'EVENT', event_type: 'REOPENED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_NO_HANDLER', category: 'FLOW', name: '找不到处理人 / 流程未配置完整', source: 'EVENT', event_type: 'NO_HANDLER,FLOW_CONFIG_INCOMPLETE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: true },
  { code: 'FLOW_RETURNED_STUCK', category: 'FLOW', name: '退回后长时间未重新提交', source: 'EVENT', event_type: 'RETURNED_STUCK', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_FOLLOWUP_DUE', category: 'FLOW', name: '跟进到期', source: 'EVENT', event_type: 'FOLLOWUP_DUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_CHANGE_RESULT', category: 'FLOW', name: '变更 / 终止 / 撤销审核结果', source: 'EVENT', event_type: 'CHANGE_APPLIED,CHANGE_RETURNED,CHANGE_REJECTED,CHANGE_APPLY_FAILED,REVOKED,TERMINATED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FLOW_INTERVENED', category: 'FLOW', name: '管理员干预、代录线下审批', source: 'EVENT', event_type: 'INTERVENED,OFFLINE_RECORDED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  // 款项（S3 事件）
  { code: 'TERM_DUE_SOON', category: 'MONEY', name: '款项 7 天内到期', source: 'EVENT', event_type: 'TERM_DUE_SOON', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'TERM_DUE_TODAY', category: 'MONEY', name: '款项到期当日', source: 'EVENT', event_type: 'TERM_DUE_TODAY', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'TERM_OVERDUE', category: 'MONEY', name: '款项逾期（每周一）', source: 'EVENT', event_type: 'TERM_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'RECEIPT_PENDING_CONFIRM', category: 'MONEY', name: '收款待确认', source: 'EVENT', event_type: 'RECEIPT_PENDING_CONFIRM', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'RECEIPT_RETURNED', category: 'MONEY', name: '收款被退回', source: 'EVENT', event_type: 'RECEIPT_RETURNED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'FINANCE_REVERSED', category: 'MONEY', name: '冲销 / 红冲通知', source: 'EVENT', event_type: 'FINANCE_REVERSED,INVOICE_RED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'STOCK_REVERSED', category: 'MONEY', name: '入库 / 出库冲红通知', source: 'EVENT', event_type: 'STOCK_IN_REVERSED,STOCK_OUT_REVERSED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  // 设备与售后
  { code: 'WARRANTY_DUE_30', category: 'DEVICE', name: '维保 30 天内到期', source: 'SCAN', event_type: 'WARRANTY_DUE_30', params: { days: 30 }, receivers: ['OWNER', 'SITE_MANAGERS'], must_reach: false, param_labels: { days: '提前天数' } },
  { code: 'WARRANTY_DUE_7', category: 'DEVICE', name: '维保 7 天内到期', source: 'SCAN', event_type: 'WARRANTY_DUE_7', params: { days: 7 }, receivers: ['OWNER', 'SITE_MANAGERS'], must_reach: false, param_labels: { days: '提前天数' } },
  { code: 'LOAN_DUE_SOON', category: 'DEVICE', name: '借出 3 天内到期', source: 'SCAN', event_type: 'LOAN_DUE_SOON', params: { days: 3 }, receivers: ['OWNER', { role: 'WAREHOUSE' }], must_reach: false, param_labels: { days: '提前天数' } },
  { code: 'LOAN_OVERDUE', category: 'DEVICE', name: '借出逾期', source: 'SCAN', event_type: 'LOAN_OVERDUE', params: {}, receivers: ['OWNER', { role: 'WAREHOUSE' }], must_reach: false },
  { code: 'LOAN_CONTRACT_DUE', category: 'DEVICE', name: '出借合同 7 天内到期', source: 'SCAN', event_type: 'LOAN_CONTRACT_DUE', params: { days: 7 }, receivers: ['OWNER'], must_reach: false, param_labels: { days: '提前天数' } },
  { code: 'DEPOSIT_TO_RETURN', category: 'DEVICE', name: '押金待退还', source: 'SCAN', event_type: 'DEPOSIT_TO_RETURN', params: {}, receivers: ['OWNER', { role: 'FINANCE' }], must_reach: false },
  { code: 'REPAIR_CREATED', category: 'DEVICE', name: '维修工单新建', source: 'EVENT', event_type: 'REPAIR_CREATED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'REPAIR_REOPENED', category: 'DEVICE', name: '维修工单重新打开', source: 'EVENT', event_type: 'REPAIR_REOPENED', params: {}, receivers: ['EVENT_RECEIVERS', 'SITE_MANAGERS'], must_reach: false },
  { code: 'REPAIR_NOT_ACCEPTED', category: 'DEVICE', name: '维修工单未接单', source: 'SCAN', event_type: 'REPAIR_NOT_ACCEPTED', params: { hours: 4 }, receivers: ['SITE_MANAGERS'], must_reach: false, param_labels: { hours: '超过多少小时' } },
  { code: 'REPAIR_TOO_LONG', category: 'DEVICE', name: '维修中过久', source: 'SCAN', event_type: 'REPAIR_TOO_LONG', params: { days: 3 }, receivers: ['HANDLER', 'SITE_MANAGERS'], must_reach: false, param_labels: { days: '超过多少天' } },
  { code: 'RETURN_PENDING_TOO_LONG', category: 'DEVICE', name: '退货单未处理', source: 'SCAN', event_type: 'RETURN_PENDING_TOO_LONG', params: { days: 3 }, receivers: [{ role: 'WAREHOUSE' }], must_reach: false, param_labels: { days: '超过多少天' } },
  { code: 'PUBLIC_REPAIR_RECEIPT', category: 'DEVICE', name: '扫码报修短信回执（发给报修人）', source: 'RECEIPT', event_type: null, params: {}, receivers: [], must_reach: false, sms_receipt: true },
  // 仓储（S5）：确认环节（报废、让步接收、盘点差异）
  { code: 'CONFIRM_ARRIVED', category: 'FLOW', name: '确认环节到达（报废 / 让步接收 / 盘点差异）', source: 'EVENT', event_type: 'CONFIRM_ARRIVED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'CONFIRM_DUE', category: 'FLOW', name: '确认环节快到期 / 超时', source: 'EVENT', event_type: 'CONFIRM_WARN,CONFIRM_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'CONFIRM_FORWARDED', category: 'FLOW', name: '确认环节超时转交', source: 'EVENT', event_type: 'CONFIRM_FORWARDED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: true },
  { code: 'CONFIRM_RESULT', category: 'FLOW', name: '确认结果（通过 / 退回 / 不同意）', source: 'EVENT', event_type: 'CONFIRM_RESULT,CONFIRM_INTERVENED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'CONFIRM_NO_HANDLER', category: 'FLOW', name: '确认环节找不到处理人', source: 'EVENT', event_type: 'CONFIRM_NO_HANDLER', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: true },
  // 仓储（S5）：库存与作业
  { code: 'LOW_STOCK', category: 'DEVICE', name: '低于安全库存（每日 8:00）', source: 'EVENT', event_type: 'LOW_STOCK', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'INSPECTION_OVERDUE', category: 'DEVICE', name: '到货待检超过 2 个工作日', source: 'EVENT', event_type: 'INSPECTION_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'RESERVATION_OVERDUE', category: 'DEVICE', name: '预留超过 30 天未出库', source: 'EVENT', event_type: 'RESERVATION_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'TRANSFER_TO_RECEIVE', category: 'DEVICE', name: '调拨待签收', source: 'EVENT', event_type: 'TRANSFER_TO_RECEIVE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'TRANSFER_OVERDUE', category: 'DEVICE', name: '调拨在途超期（预计到达 + 2 天）', source: 'EVENT', event_type: 'TRANSFER_OVERDUE,TRANSFER_RESULT', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'OLD_PART_OVERDUE', category: 'DEVICE', name: '旧件 5 个工作日未交回', source: 'EVENT', event_type: 'OLD_PART_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'STOCKTAKE_REMIND', category: 'DEVICE', name: '盘点计划、未开始、未提交、退回重盘', source: 'EVENT', event_type: 'STOCKTAKE_PLAN,STOCKTAKE_NOT_STARTED,STOCKTAKE_NOT_SUBMITTED,STOCKTAKE_RECOUNT', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'STOCKTAKE_TO_REVIEW', category: 'DEVICE', name: '盘点待复核', source: 'EVENT', event_type: 'STOCKTAKE_TO_REVIEW', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'STALE_STOCK', category: 'DEVICE', name: '呆滞库存（库龄超过 180 天，每月 1 日）', source: 'EVENT', event_type: 'STALE_STOCK', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'ASSET_CHECK_ASSIGNED', category: 'DEVICE', name: '年度在用设备核对任务（12 月 1 日）', source: 'EVENT', event_type: 'ASSET_CHECK_ASSIGNED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  // 现场运维（S6）：维修时限、巡查养护、院方确认、异常、验收、培训、SPD 核查
  { code: 'REPAIR_LEVEL1', category: 'DEVICE', name: '一级故障（紧急，短信必达）', source: 'EVENT', event_type: 'REPAIR_LEVEL1', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: true },
  { code: 'REPAIR_SLA_DUE', category: 'DEVICE', name: '维修响应 / 到场即将超时', source: 'EVENT', event_type: 'REPAIR_RESPONSE_DUE,REPAIR_ONSITE_DUE', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '一级故障为必达' } },
  { code: 'REPAIR_SLA_OVERDUE', category: 'DEVICE', name: '维修响应超时升级 / 到场超时', source: 'EVENT', event_type: 'REPAIR_ESCALATED,REPAIR_ONSITE_OVERDUE', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '一级故障为必达' } },
  { code: 'REPAIR_HOLD_LONG', category: 'DEVICE', name: '维修挂起过久', source: 'EVENT', event_type: 'REPAIR_HOLD_LONG', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'REPAIR_ASSIGNED', category: 'DEVICE', name: '维修工单改派给我', source: 'EVENT', event_type: 'REPAIR_ASSIGNED', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '一级故障为必达' } },
  { code: 'REPAIR_OUT_OVERDUE', category: 'DEVICE', name: '送修超期未返回', source: 'EVENT', event_type: 'REPAIR_OUT_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'PLAN_ASSIGNED', category: 'DEVICE', name: '巡查养护计划转给我', source: 'EVENT', event_type: 'PLAN_ASSIGNED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'PLAN_DUE', category: 'DEVICE', name: '巡查养护计划即将到期 / 逾期', source: 'EVENT', event_type: 'PLAN_DUE_SOON,PLAN_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'SITE_CONFIRM', category: 'DEVICE', name: '院方 3 个工作日未确认 / 有异议', source: 'EVENT', event_type: 'SITE_CONFIRM_PENDING,SITE_CONFIRM_OBJECTED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'SITE_ISSUE_ASSIGNED', category: 'DEVICE', name: '异常跟踪指派给我', source: 'EVENT', event_type: 'SITE_ISSUE_ASSIGNED', params: { urgent_must_reach: true }, receivers: ['EVENT_RECEIVERS'], must_reach: false, param_labels: { urgent_must_reach: '严重程度“高”为必达' } },
  { code: 'SITE_ISSUE_DUE', category: 'DEVICE', name: '异常到期 / 逾期', source: 'EVENT', event_type: 'SITE_ISSUE_DUE,SITE_ISSUE_OVERDUE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'SITE_PROFILE_INCOMPLETE', category: 'DEVICE', name: '运维档案不完整', source: 'EVENT', event_type: 'SITE_PROFILE_INCOMPLETE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'DEVICE_SITE_ALERT', category: 'DEVICE', name: '现场找不到设备 / 停用满 30 天', source: 'EVENT', event_type: 'DEVICE_NOT_FOUND,DEVICE_SUSPENDED_LONG', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'ACCEPTANCE_DONE', category: 'DEVICE', name: '安装验收完成', source: 'EVENT', event_type: 'ACCEPTANCE_DONE', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'TRAINING_REMIND', category: 'DEVICE', name: '补考提醒 / 新进人员 7 天未考核', source: 'EVENT', event_type: 'RETEST_DUE,NEW_STAFF_UNTRAINED', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  { code: 'SPD_CHECK_TODO', category: 'DEVICE', name: 'SPD 对接月度核查待办（每月 5 日）', source: 'EVENT', event_type: 'SPD_CHECK_TODO', params: {}, receivers: ['EVENT_RECEIVERS'], must_reach: false },
  // 早报、周报
  { code: 'DIGEST_DAILY', category: 'SYSTEM', name: '早报（工作日 8:30）', source: 'DIGEST', event_type: null, params: {}, receivers: [], must_reach: false },
  { code: 'DIGEST_WEEKLY', category: 'SYSTEM', name: '卡点周报（周一 9:00，部门负责人）', source: 'DIGEST', event_type: null, params: {}, receivers: [{ role: 'DEPT_HEAD' }], must_reach: false },
];

export interface ReminderRuleLike {
  code: string;
  must_reach: boolean;
  params: Record<string, number | boolean>;
}

/** 必达：规则设为必达；或加急合同的环节到达 / 超时；或第 N 次催办；或事件注明需要短信 */
export function isMustReach(rule: ReminderRuleLike, event: { urgent?: boolean; payload: Record<string, unknown> }): boolean {
  if (rule.must_reach) return true;
  if (rule.params.urgent_must_reach && (event.urgent || event.payload.urgent === true)) return true;
  const from = Number(rule.params.must_reach_from || 0);
  if (from > 0 && Number(event.payload.urge_count || 0) >= from) return true;
  return event.payload.sms === true && rule.code !== 'FLOW_URGED';
}

// --------------------------------------------
// 免打扰（Property 2）
// --------------------------------------------
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isValidHhmm = (v: unknown): v is string => typeof v === 'string' && HHMM.test(v);

/** 本地时刻 HH:MM */
export function localHhmm(ms: number, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): string {
  return new Date(ms + cal.utcOffsetMinutes * 60_000).toISOString().slice(11, 16);
}

/** 是否处于免打扰时段（支持跨零点，如 20:00～08:00；开始等于结束视为关闭） */
export function isQuietTime(ms: number, quiet: { start?: string | null; end?: string | null }, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): boolean {
  const start = isValidHhmm(quiet.start) ? quiet.start : null;
  const end = isValidHhmm(quiet.end) ? quiet.end : null;
  if (!start || !end || start === end) return false;
  const t = localHhmm(ms, cal);
  return start < end ? t >= start && t < end : t >= start || t < end;
}

// --------------------------------------------
// 投递计划（Property 1、2、3）
// --------------------------------------------
export interface UserReach {
  wechat_bound: boolean;
  has_mobile: boolean;
  has_email: boolean;
  /** 个人类别开关（缺省：微信开、短信关） */
  prefs: Partial<Record<NotifyCategory, { wechat: boolean; sms: boolean }>>;
  quiet_start?: string | null;
  quiet_end?: string | null;
}

export interface ChannelPlan {
  channel: NotifyChannel;
  /** IMMEDIATE：单独立即发送；MERGE：进入 10 分钟合并窗口 */
  mode: 'IMMEDIATE' | 'MERGE';
}

export const MERGE_WINDOW_MS = 10 * 60_000;

/**
 * 一条消息给一个用户的投递计划：
 * - 必达：立即发微信；未绑定微信（或微信未配置）时立即发短信；不受个人关闭与免打扰影响
 * - 普通：免打扰时段内不投递（并入早报）；否则按个人开关进入合并窗口；短信只在个人开启该类别时发送
 */
export function planDelivery(
  msg: { category: NotifyCategory; must_reach: boolean },
  user: UserReach,
  now: number,
  available: Partial<Record<NotifyChannel, boolean>>,
  cal: WorkCalendar = DEFAULT_WORK_CALENDAR
): ChannelPlan[] {
  const wechatOk = Boolean(available.WECHAT) && user.wechat_bound;
  const smsOk = Boolean(available.SMS) && user.has_mobile;
  if (msg.must_reach) {
    if (wechatOk) return [{ channel: 'WECHAT', mode: 'IMMEDIATE' }];
    return smsOk ? [{ channel: 'SMS', mode: 'IMMEDIATE' }] : [];
  }
  if (isQuietTime(now, { start: user.quiet_start, end: user.quiet_end }, cal)) return [];
  const pref = user.prefs[msg.category] ?? { wechat: true, sms: false };
  const plans: ChannelPlan[] = [];
  if (pref.wechat && wechatOk) plans.push({ channel: 'WECHAT', mode: 'MERGE' });
  if (pref.sms && smsOk) plans.push({ channel: 'SMS', mode: 'MERGE' });
  return plans;
}

/** 必达消息微信最终失败后是否补发短信（Property 3） */
export const needSmsFallback = (mustReach: boolean, channel: NotifyChannel, user: { has_mobile: boolean }, smsAvailable: boolean) =>
  mustReach && channel === 'WECHAT' && user.has_mobile && smsAvailable;

export interface PendingDelivery {
  id?: number;
  user_id: number;
  channel: NotifyChannel;
  /** 用户 + 渠道 + 类别；必达为 null（不合并） */
  merge_key: string | null;
  notification_ids: number[];
  send_after: number;
}

export const mergeKeyOf = (userId: number, channel: NotifyChannel, category: NotifyCategory) => `${userId}:${channel}:${category}`;

/**
 * 把一条消息放进投递列表（Property 1）：必达单独一条、立即发送；
 * 普通消息找同一合并键、尚未发出的投递追加，否则新建，发送时间为 10 分钟后。
 * 返回被修改或新建的投递（不改动入参）。
 */
export function addToDeliveries(
  waiting: PendingDelivery[],
  msg: { id: number; user_id: number; category: NotifyCategory; must_reach: boolean },
  plans: ChannelPlan[],
  now: number
): PendingDelivery[] {
  const changed: PendingDelivery[] = [];
  for (const p of plans) {
    if (p.mode === 'IMMEDIATE' || msg.must_reach) {
      changed.push({ user_id: msg.user_id, channel: p.channel, merge_key: null, notification_ids: [msg.id], send_after: now });
      continue;
    }
    const key = mergeKeyOf(msg.user_id, p.channel, msg.category);
    const open = [...waiting, ...changed].find((d) => d.merge_key === key && d.send_after > now);
    if (open) {
      const updated = { ...open, notification_ids: [...open.notification_ids, msg.id] };
      const idx = changed.indexOf(open);
      if (idx >= 0) changed[idx] = updated;
      else changed.push(updated);
    } else {
      changed.push({ user_id: msg.user_id, channel: p.channel, merge_key: key, notification_ids: [msg.id], send_after: now + MERGE_WINDOW_MS });
    }
  }
  return changed;
}

/** 失败重试：第 1、2、3 次失败后分别在 1、5、30 分钟后重试；之后为最终失败（返回 null） */
export function nextRetryDelayMs(attemptsSoFar: number): number | null {
  return [60_000, 5 * 60_000, 30 * 60_000][attemptsSoFar - 1] ?? null;
}

// --------------------------------------------
// 去重键（Property 4）
// --------------------------------------------
/** 每日扫描：同一规则、同一对象、同一日期一条 */
export const scanDedupeKey = (ruleCode: string, bizType: string, bizId: number | string, date: string) => `${ruleCode}:${bizType}:${bizId}:${date}`;
/** 事件：同一事件对同一用户一条 */
export const eventDedupeKey = (eventId: number) => `EV:${eventId}`;

// --------------------------------------------
// 消息文案与跳转
// --------------------------------------------
export interface RenderedNotification {
  title: string;
  content: string;
  link_path: string;
  biz_no?: string | null;
}

const contractLink = (p: Record<string, any>) => (p.contract_type && p.contract_id ? `#/contract/${p.contract_type}/${p.contract_id}` : '#/messages');
const contractLabel = (p: Record<string, any>) => [p.contract_no, p.contract_name].filter(Boolean).join(' ') || '合同';
const repairLink = (p: Record<string, any>) => (p.repair_id ? `#/repair/${p.repair_id}` : '#/messages');
const lv = (p: Record<string, any>) => (Number(p.level) === 1 ? '【一级】' : '');
const hhmm = (iso: unknown) => (iso ? new Date(String(iso)).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const siteLink = (p: Record<string, any>) =>
  p.biz_type === 'REPAIR' ? `#/repair/${p.biz_id}` : p.biz_type === 'ACCEPTANCE' ? `#/acceptance/${p.biz_id}` : p.biz_type === 'INSPECTION' ? `#/inspect/${p.biz_id}` : '#/messages';
const yuan = (n: unknown) => (n == null ? '' : `¥${Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`);

/** 按事件类型生成标题、内容与手机端跳转路径 */
export function renderNotification(eventType: string, payload: Record<string, any>, bizType?: string | null, bizId?: number | null): RenderedNotification {
  const p = payload || {};
  const c = contractLabel(p);
  const link = contractLink({ contract_type: p.contract_type ?? (bizType === 'PURCHASE_CONTRACT' ? 'PURCHASE' : bizType === 'SALES_CONTRACT' ? 'SALES' : null), contract_id: p.contract_id ?? bizId });
  const taskLink = p.task_id ? `#/task/${p.task_id}` : link;
  const step = p.step_name ? `「${p.step_name}」` : '';
  switch (eventType) {
    case 'TASK_ARRIVED':
      return { title: `${p.urgent ? '【加急】' : ''}待你处理：${step}`, content: `${c}${p.on_behalf_of ? '（代理）' : ''}`, link_path: taskLink, biz_no: p.contract_no };
    case 'WARN':
      return { title: `环节快到期：${step}`, content: `${c}，请尽快处理`, link_path: taskLink, biz_no: p.contract_no };
    case 'OVERDUE':
    case 'OVERDUE_REPEAT':
      return { title: `${p.urgent ? '【加急】' : ''}环节已超时：${step}`, content: `${c}${p.overdue_work_hours ? `，已超时 ${p.overdue_work_hours} 工作小时` : ''}`, link_path: taskLink, biz_no: p.contract_no };
    case 'FORWARDED':
      return { title: `超时转交：${step}`, content: `${c} 已超时，已转交处理`, link_path: link, biz_no: p.contract_no };
    case 'RETURNED':
      return { title: `合同被退回${step ? `（${step}）` : ''}`, content: `${c}${p.comment ? `：${p.comment}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'REJECTED':
      return { title: `合同未通过${step ? `（${step}）` : ''}`, content: `${c}${p.comment ? `：${p.comment}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'APPROVED':
      return { title: '合同审批通过', content: c, link_path: link, biz_no: p.contract_no };
    case 'COMMENT':
      return { title: `有新评论${step ? `（${step}）` : ''}`, content: `${c}：${p.comment ?? ''}`, link_path: link, biz_no: p.contract_no };
    case 'URGED':
      return { title: `被催办${p.urge_count ? `（第 ${p.urge_count} 次）` : ''}`, content: `${c}${Array.isArray(p.step_names) ? ` · ${p.step_names.join('、')}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'REOPENED':
      return { title: `环节重新打开：${step}`, content: `${c} 的完成条件已不满足`, link_path: link, biz_no: p.contract_no };
    case 'NO_HANDLER':
      return { title: '找不到处理人', content: `${c}${step ? ` ${step}` : ''}：${p.message ?? '请修改流程或指定处理人'}`, link_path: link, biz_no: p.contract_no };
    case 'FLOW_CONFIG_INCOMPLETE':
      return { title: '合同流程未配置完整', content: `${p.contract_no ?? ''} ${p.message ?? ''}`.trim(), link_path: link, biz_no: p.contract_no };
    case 'RETURNED_STUCK':
      return { title: '退回后尚未重新提交', content: c, link_path: link, biz_no: p.contract_no };
    case 'FOLLOWUP_DUE':
      return { title: '跟进到期', content: `${c}：${p.content ?? ''}`, link_path: link, biz_no: p.contract_no };
    case 'CHANGE_APPLIED':
      return { title: `变更已生效${p.change_no ? ` ${p.change_no}` : ''}`, content: c, link_path: link, biz_no: p.contract_no };
    case 'CHANGE_RETURNED':
    case 'CHANGE_REJECTED':
    case 'CHANGE_APPLY_FAILED':
      return { title: `变更未生效${p.change_no ? ` ${p.change_no}` : ''}`, content: `${c}${p.message ? `：${p.message}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'REVOKED':
      return { title: '合同已撤销审核', content: c, link_path: link, biz_no: p.contract_no };
    case 'TERMINATED':
      return { title: '合同已终止', content: c, link_path: link, biz_no: p.contract_no };
    case 'INTERVENED':
      return { title: '管理员干预了流程', content: `${c}${step ? ` ${step}` : ''}${p.reason ? `：${p.reason}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'OFFLINE_RECORDED':
      return { title: '已代录线下审批', content: `${c}${step ? ` ${step}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'TERM_DUE_SOON':
      return { title: `款项快到期：${p.term_name ?? ''}`, content: `${p.contract_no ?? ''} 计划 ${p.plan_date ?? ''}，未结 ${yuan(p.unsettled_amount)}`, link_path: link, biz_no: p.contract_no };
    case 'TERM_DUE_TODAY':
      return { title: `款项今日到期：${p.term_name ?? ''}`, content: `${p.contract_no ?? ''} 未结 ${yuan(p.unsettled_amount)}`, link_path: link, biz_no: p.contract_no };
    case 'TERM_OVERDUE':
      return { title: `款项已逾期：${p.term_name ?? ''}`, content: `${p.contract_no ?? ''} 计划 ${p.plan_date ?? ''}，未结 ${yuan(p.unsettled_amount)}`, link_path: link, biz_no: p.contract_no };
    case 'RECEIPT_PENDING_CONFIRM':
      return { title: '收款待确认', content: `${p.contract_no ?? ''} 收款 ${yuan(p.amount)}`, link_path: link, biz_no: p.contract_no };
    case 'RECEIPT_RETURNED':
      return { title: '收款登记被退回', content: `${p.contract_no ?? ''} ${yuan(p.amount)}${p.comment ? `：${p.comment}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'FINANCE_REVERSED':
      return { title: '收付款已冲销', content: `${p.contract_no ?? ''} ${yuan(p.amount)}${p.reason ? `：${p.reason}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'INVOICE_RED':
      return { title: '发票已红冲', content: `${p.contract_no ?? ''} ${yuan(p.amount)}${p.reason ? `：${p.reason}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'STOCK_IN_REVERSED':
    case 'STOCK_OUT_REVERSED':
      return { title: `${eventType === 'STOCK_IN_REVERSED' ? '入库' : '出库'}已冲红`, content: `${p.contract_no ?? ''} ${p.reversal_doc_no ?? ''}${p.reason ? `：${p.reason}` : ''}`, link_path: link, biz_no: p.contract_no };
    case 'WARRANTY_DUE_30':
    case 'WARRANTY_DUE_7':
      return {
        title: `维保 ${p.days_left ?? ''} 天后到期`,
        content: p.sn
          ? `${p.model_name ?? ''} ${p.sn}${p.terminal_customer_name ? ` · ${p.terminal_customer_name}` : ''}，${p.warranty_end_date ?? ''} 到期`
          : `${p.contract_no ?? ''} ${p.terminal_customer_name ?? ''}（${p.device_count ?? 0} 台），${p.warranty_end_date ?? ''} 到期`,
        link_path: p.sn ? `#/d/${encodeURIComponent(p.sn)}` : link,
        biz_no: p.sn ?? p.contract_no,
      };
    case 'LOAN_DUE_SOON':
      return { title: '借出即将到期', content: `${p.loan_no ?? ''} ${p.borrower_name ?? ''}，${p.due_date ?? ''} 到期`, link_path: '#/messages', biz_no: p.loan_no };
    case 'LOAN_OVERDUE':
      return { title: '借出已逾期', content: `${p.loan_no ?? ''} ${p.borrower_name ?? ''}，应于 ${p.due_date ?? ''} 归还`, link_path: '#/messages', biz_no: p.loan_no };
    case 'LOAN_CONTRACT_DUE':
      return { title: '出借合同即将到期', content: `${p.contract_no ?? ''} ${p.customer_name ?? ''}，${p.end_date ?? ''} 到期`, link_path: '#/messages', biz_no: p.contract_no };
    case 'DEPOSIT_TO_RETURN':
      return { title: '押金待退还', content: `${p.contract_no ?? ''} ${p.customer_name ?? ''} 押金 ${yuan(p.deposit_amount)}`, link_path: '#/messages', biz_no: p.contract_no };
    case 'REPAIR_CREATED':
      return { title: `新报修${p.source === 'PUBLIC_SCAN' ? '（扫码）' : ''}：${p.model_name ?? ''}`, content: `${p.ticket_no ?? ''} ${p.terminal_customer_name ?? ''}：${p.issue ?? ''}`, link_path: p.repair_id ? `#/repair/${p.repair_id}` : '#/messages', biz_no: p.ticket_no };
    case 'REPAIR_REOPENED':
      return { title: '维修工单重新打开', content: `${p.ticket_no ?? ''}：${p.reason ?? ''}`, link_path: p.repair_id ? `#/repair/${p.repair_id}` : '#/messages', biz_no: p.ticket_no };
    case 'REPAIR_NOT_ACCEPTED':
      return { title: '维修工单未接单', content: `${p.ticket_no ?? ''} ${p.terminal_customer_name ?? ''} 已等待 ${p.hours ?? ''} 小时`, link_path: p.repair_id ? `#/repair/${p.repair_id}` : '#/messages', biz_no: p.ticket_no };
    case 'REPAIR_TOO_LONG':
      return { title: '维修中时间过长', content: `${p.ticket_no ?? ''} 已维修 ${p.days ?? ''} 天`, link_path: p.repair_id ? `#/repair/${p.repair_id}` : '#/messages', biz_no: p.ticket_no };
    case 'RETURN_PENDING_TOO_LONG':
      return { title: '退货单待处理', content: `${p.rma_no ?? ''} ${p.customer_name ?? ''} 已 ${p.days ?? ''} 天未处理`, link_path: p.sn ? `#/d/${encodeURIComponent(p.sn)}` : '#/messages', biz_no: p.rma_no };
    // ---------------- 仓储（S5） ----------------
    case 'CONFIRM_ARRIVED':
      return { title: `待你确认：${p.biz_label ?? ''}${step}`, content: `${p.title ?? p.biz_no ?? ''}${p.on_behalf_of ? '（代理）' : ''}`, link_path: p.confirm_task_id ? `#/confirm/${p.confirm_task_id}` : '#/messages', biz_no: p.biz_no };
    case 'CONFIRM_WARN':
      return { title: `确认快到期：${p.biz_label ?? ''}${step}`, content: p.title ?? '', link_path: p.confirm_task_id ? `#/confirm/${p.confirm_task_id}` : '#/messages', biz_no: p.biz_no };
    case 'CONFIRM_OVERDUE':
      return { title: `确认已超时：${p.biz_label ?? ''}${step}`, content: `${p.title ?? ''}${p.overdue_work_hours ? `，已超时 ${p.overdue_work_hours} 工作小时` : ''}`, link_path: p.confirm_task_id ? `#/confirm/${p.confirm_task_id}` : '#/messages', biz_no: p.biz_no };
    case 'CONFIRM_FORWARDED':
      return { title: `确认超时已转交：${p.biz_label ?? ''}${step}`, content: p.title ?? '', link_path: p.confirm_task_id ? `#/confirm/${p.confirm_task_id}` : '#/messages', biz_no: p.biz_no };
    case 'CONFIRM_RESULT': {
      const r = p.result === 'APPROVED' ? '已通过' : p.result === 'RETURNED' ? '被退回' : '未通过';
      return { title: `${p.biz_label ?? '确认'}${r}`, content: `${p.title ?? ''}${p.comment ? `：${p.comment}` : ''}`, link_path: '#/messages', biz_no: p.biz_no };
    }
    case 'CONFIRM_INTERVENED':
      return { title: `管理员干预了${p.biz_label ?? '确认'}`, content: `${p.title ?? ''}${p.reason ? `：${p.reason}` : ''}`, link_path: '#/messages', biz_no: p.biz_no };
    case 'CONFIRM_NO_HANDLER':
      return { title: `${p.biz_label ?? '确认'}找不到处理人`, content: `${p.title ?? ''} ${step}：请在仓储设置中指定处理人`.trim(), link_path: '#/messages', biz_no: p.biz_no };
    case 'LOW_STOCK':
      return { title: `低于安全库存：${p.model_name ?? ''}`, content: `可用仓库合计 ${p.on_hand ?? 0}，安全库存 ${p.safety_qty ?? ''}${p.purchase_on_way ? `，采购在途 ${p.purchase_on_way}` : ''}`, link_path: '#/messages' };
    case 'INSPECTION_OVERDUE':
      return { title: '到货待检超时', content: `${p.doc_no ?? ''} 还有 ${p.count ?? ''} 项待验收`, link_path: '#/inspection', biz_no: p.doc_no };
    case 'RESERVATION_OVERDUE':
      return { title: '预留超过 30 天未出库', content: `${p.contract_no ?? ''} 预留 ${p.quantity ?? ''}`, link_path: link, biz_no: p.contract_no };
    case 'TRANSFER_TO_RECEIVE':
      return { title: `调拨待签收${p.reassigned ? '（转交）' : ''}：${p.transfer_no ?? ''}`, content: `${p.from_name ?? ''} → ${p.to_name ?? ''}${p.count ? `，${p.count} 件` : ''}${p.eta ? `，预计 ${p.eta} 到` : ''}`, link_path: p.transfer_id ? `#/transfer/receive/${p.transfer_id}` : '#/messages', biz_no: p.transfer_no };
    case 'TRANSFER_OVERDUE':
      return { title: `调拨在途超期：${p.transfer_no ?? ''}`, content: `${p.days != null ? `已发出 ${p.days} 天` : ''}${p.proxy_available ? '，库管负责人可代签' : ''}`, link_path: p.transfer_id ? `#/transfer/receive/${p.transfer_id}` : '#/messages', biz_no: p.transfer_no };
    case 'TRANSFER_RESULT':
      return { title: `调拨${p.rejected ? '有拒收' : '已代签'}：${p.transfer_no ?? ''}`, content: p.rejected ? '拒收的物料已退回源仓库' : '超过 7 天未签收，已由库管负责人代签', link_path: '#/messages', biz_no: p.transfer_no };
    case 'OLD_PART_OVERDUE':
      return { title: '旧件未交回', content: `${p.issue_no ?? ''}${p.old_part_sn ? ` 旧件 ${p.old_part_sn}` : ''} 已超过 5 个工作日`, link_path: p.issue_id ? `#/issue/${p.issue_id}` : '#/messages', biz_no: p.issue_no };
    case 'STOCKTAKE_PLAN':
      return { title: `明天盘点：${p.stocktake_no ?? ''}`, content: `计划日期 ${p.planned_date ?? ''}`, link_path: p.stocktake_id ? `#/stocktake/${p.stocktake_id}` : '#/stocktake', biz_no: p.stocktake_no };
    case 'STOCKTAKE_NOT_STARTED':
      return { title: `盘点未开始：${p.stocktake_no ?? ''}`, content: `计划日期 ${p.planned_date ?? ''} 已过`, link_path: p.stocktake_id ? `#/stocktake/${p.stocktake_id}` : '#/stocktake', biz_no: p.stocktake_no };
    case 'STOCKTAKE_NOT_SUBMITTED':
      return { title: `盘点未提交：${p.stocktake_no ?? ''}`, content: `还有 ${p.waiting ?? ''} 名盘点人未提交，库管负责人可代提交`, link_path: p.stocktake_id ? `#/stocktake/${p.stocktake_id}` : '#/stocktake', biz_no: p.stocktake_no };
    case 'STOCKTAKE_RECOUNT':
      return { title: `盘点退回重盘：${p.stocktake_no ?? ''}`, content: p.reason ?? '复核人要求重新盘点部分库位或物料', link_path: p.stocktake_id ? `#/stocktake/${p.stocktake_id}` : '#/stocktake', biz_no: p.stocktake_no };
    case 'STOCKTAKE_TO_REVIEW':
      return { title: `盘点待复核：${p.stocktake_no ?? ''}`, content: `${p.diffs ?? 0} 条差异待处理`, link_path: '#/messages', biz_no: p.stocktake_no };
    case 'STALE_STOCK':
      return { title: `呆滞库存 ${p.count ?? ''} 件`, content: `库龄超过 ${p.days ?? 180} 天：${Array.isArray(p.products) ? p.products.join('、') : ''}`, link_path: '#/messages' };
    case 'ASSET_CHECK_ASSIGNED':
      return { title: `${p.year ?? ''} 年度设备核对`, content: `你有 ${p.count ?? ''} 台在用设备全年未扫到，请现场核对`, link_path: '#/messages' };
    // ---------------- 现场运维（S6） ----------------
    case 'REPAIR_LEVEL1':
      return { title: `【一级故障】${p.terminal_customer_name ?? ''} ${p.model_name ?? ''}`, content: `${p.ticket_no ?? ''}：${p.issue ?? ''}，请立即响应`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_RESPONSE_DUE':
      return { title: `${lv(p)}维修待响应：${p.ticket_no ?? ''}`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''}，${hhmm(p.due_at)} 前须有效响应`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_ESCALATED':
      return { title: `${lv(p)}维修响应超时${p.stage === 2 ? '（已升级部门负责人）' : '（已升级运维负责人）'}`, content: `${p.ticket_no ?? ''} ${p.terminal_customer_name ?? ''}，已超时 ${p.overdue_minutes ?? ''} 分钟`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_ONSITE_DUE':
      return { title: `${lv(p)}维修待到场：${p.ticket_no ?? ''}`, content: `${p.terminal_customer_name ?? ''}，${hhmm(p.due_at)} 前须到场`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_ONSITE_OVERDUE':
      return { title: `${lv(p)}维修到场超时：${p.ticket_no ?? ''}`, content: `${p.terminal_customer_name ?? ''}，已超时 ${p.overdue_minutes ?? ''} 分钟`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_HOLD_LONG':
      return { title: `维修挂起过久：${p.ticket_no ?? ''}`, content: `${p.terminal_customer_name ?? ''}，${p.hold_reason ?? ''}，自 ${String(p.since ?? '').slice(0, 10)} 起`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_ASSIGNED':
      return { title: `${lv(p)}维修工单转给你：${p.ticket_no ?? ''}`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''}：${p.issue ?? ''}${p.reason ? `（${p.reason}）` : ''}`, link_path: repairLink(p), biz_no: p.ticket_no };
    case 'REPAIR_OUT_OVERDUE':
      return { title: `送修超期：${p.out_no ?? ''}`, content: `${p.supplier ?? ''}，预计 ${p.eta ?? ''} 返回`, link_path: '#/messages', biz_no: p.out_no };
    case 'PLAN_ASSIGNED':
      return { title: `巡查养护计划转给你：${p.plan_no ?? ''}`, content: `${p.due_date ?? ''} 前完成${p.reason ? `（${p.reason}）` : ''}`, link_path: '#/plans', biz_no: p.plan_no };
    case 'PLAN_DUE_SOON':
      return { title: `${p.kind_label ?? '巡查养护'}即将到期`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''} ${p.sn ?? ''}，${p.due_date ?? ''} 截止`, link_path: '#/plans', biz_no: p.plan_no };
    case 'PLAN_OVERDUE':
      return { title: `${p.kind_label ?? '巡查养护'}已逾期`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''} ${p.sn ?? ''}，应于 ${p.due_date ?? ''} 完成`, link_path: '#/plans', biz_no: p.plan_no };
    case 'SITE_CONFIRM_PENDING':
      return { title: `院方未确认：${p.title ?? ''}`, content: `${p.device ?? ''}，已 3 个工作日未确认，请联系院方`, link_path: siteLink(p), biz_no: p.title };
    case 'SITE_CONFIRM_OBJECTED':
      return { title: `院方有异议：${p.title ?? ''}`, content: `${p.device ?? ''}：${p.objection ?? ''}`, link_path: siteLink(p), biz_no: p.title };
    case 'SITE_ISSUE_ASSIGNED':
      return { title: `${p.severity === 'HIGH' ? '【高】' : ''}异常待处理：${p.issue_no ?? ''}`, content: `${p.description ?? ''}，${p.due_date ?? ''} 前关闭`, link_path: '#/issues', biz_no: p.issue_no };
    case 'SITE_ISSUE_DUE':
      return { title: `异常明天到期：${p.issue_no ?? ''}`, content: p.description ?? '', link_path: '#/issues', biz_no: p.issue_no };
    case 'SITE_ISSUE_OVERDUE':
      return { title: `异常已逾期${p.escalated ? '（已通知运维负责人）' : ''}：${p.issue_no ?? ''}`, content: `${p.description ?? ''}，应于 ${p.due_date ?? ''} 关闭`, link_path: '#/issues', biz_no: p.issue_no };
    case 'SITE_PROFILE_INCOMPLETE':
      return { title: `运维档案不完整：${p.terminal_customer_name ?? ''}`, content: `缺：${Array.isArray(p.gaps) ? p.gaps.join('、') : ''}`, link_path: '#/messages' };
    case 'DEVICE_NOT_FOUND':
      return { title: `现场找不到设备：${p.sn ?? ''}`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''}：${p.description ?? ''}`, link_path: p.sn ? `#/d/${encodeURIComponent(p.sn)}` : '#/messages', biz_no: p.sn };
    case 'DEVICE_SUSPENDED_LONG':
      return { title: `设备停用满 30 天：${p.sn ?? ''}`, content: `${p.terminal_customer_name ?? ''} ${p.model_name ?? ''}，恢复使用前须完成专项检查（${p.plan_no ?? ''}）`, link_path: '#/plans', biz_no: p.sn };
    case 'ACCEPTANCE_DONE':
      return { title: `安装验收完成：${p.contract_no ?? ''}`, content: `${p.acceptance_no ?? ''}，${p.devices ?? ''} 台设备已投用`, link_path: link, biz_no: p.acceptance_no };
    case 'RETEST_DUE':
      return { title: `补考提醒：${p.name ?? ''}`, content: `${p.dept_name ?? ''}，${p.retest_due ?? ''} 前完成补训复考`, link_path: p.training_id ? `#/training/${p.training_id}` : '#/messages', biz_no: p.training_no };
    case 'NEW_STAFF_UNTRAINED':
      return { title: `新进人员未考核：${p.name ?? ''}`, content: `${p.terminal_customer_name ?? ''} ${p.dept_name ?? ''}，登记已满 7 天，独立操作前须培训考核`, link_path: '#/messages' };
    case 'SPD_CHECK_TODO':
      return { title: `SPD 对接核查：${p.terminal_customer_name ?? ''}`, content: `请填写 ${p.month ?? ''} 日清月结与预警推送核查`, link_path: '#/spd-check', biz_no: p.month };
    default:
      return { title: String(p.title ?? eventType), content: String(p.content ?? ''), link_path: link };
  }
}

/** 合并推送的汇总文案：“你有 3 条待处理：…” */
export function mergedSummary(items: Array<{ title: string; category: NotifyCategory }>): { title: string; content: string } {
  if (items.length === 1) return { title: items[0].title, content: '' };
  const label = NOTIFY_CATEGORY_LABELS[items[0].category];
  return { title: `你有 ${items.length} 条${label}提醒`, content: items.slice(0, 3).map((i) => i.title).join('；') + (items.length > 3 ? ' 等' : '') };
}

/** 早报文案；没有任何内容时返回 null（需求 8.3） */
export function renderDailyDigest(d: {
  pending: number;
  overdue: number;
  stuck: Array<{ contract_no: string; reason: string }>;
  terms_today: Array<{ contract_no: string; term_name: string; amount: number | null }>;
  repairs: number;
  quiet: { count: number; titles: string[] };
}): { title: string; content: string } | null {
  const parts: string[] = [];
  if (d.pending > 0) parts.push(`待我处理 ${d.pending} 项${d.overdue > 0 ? `（超时 ${d.overdue}）` : ''}`);
  if (d.repairs > 0) parts.push(`维修工单 ${d.repairs} 张未完成`);
  if (d.stuck.length > 0) parts.push(`卡住的合同：${d.stuck.slice(0, 3).map((s) => `${s.contract_no}（${s.reason}）`).join('、')}`);
  if (d.terms_today.length > 0) parts.push(`今天到期款项：${d.terms_today.map((t) => `${t.contract_no} ${t.term_name}${t.amount != null ? ` ${yuan(t.amount)}` : ''}`).join('、')}`);
  if (d.quiet.count > 0) parts.push(`昨晚有 ${d.quiet.count} 条消息：${d.quiet.titles.slice(0, 3).join('；')}`);
  if (parts.length === 0) return null;
  return { title: `早报：待我处理 ${d.pending} 项`, content: parts.join('\n') };
}
