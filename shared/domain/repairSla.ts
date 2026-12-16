// --------------------------------------------
// 维修分级与时限（S6，纯函数）：依据 HW-INC-01 §6 故障分级、§服务时限
// 响应、到场按自然时间；恢复后关闭期限按工作日历；挂起只暂停“恢复用时”。
// --------------------------------------------
import { computeDue, type WorkCalendar } from './workCalendar';

export type RepairLevel = 1 | 2 | 3;
export type RepairMode = 'ONSITE' | 'DEPOT';
export const REPAIR_LEVEL_LABELS: Record<RepairLevel, string> = { 1: '一级 / 紧急', 2: '二级 / 重要', 3: '三级 / 一般' };
export const REPAIR_MODE_LABELS: Record<RepairMode, string> = { ONSITE: '现场维修', DEPOT: '返厂维修' };
export const HOLD_REASON_LABELS: Record<string, string> = { WAIT_PARTS: '等备件', WAIT_HOSPITAL: '等医院条件', DEPOT: '返厂中' };
export const CAUSE_LABELS: Record<string, string> = {
  HARDWARE: '设备硬件', POWER: '电源', NETWORK: '网络', UPSTREAM: '上游系统 / 接口', CONFIG: '配置', OPERATION: '操作', OTHER: '其他',
};
export type DepotDestination = 'BACK_TO_SITE' | 'TO_STOCK' | 'SCRAP';
export const DEPOT_DESTINATION_LABELS: Record<DepotDestination, string> = { BACK_TO_SITE: '送回原医院', TO_STOCK: '入库', SCRAP: '报废' };

export interface SlaConfig {
  response_hours: number;
  onsite_hours: number;
  close_workdays: number;
  /** 挂起超过多少个工作日提醒运维负责人 */
  hold_alert_workdays: number;
}
export const DEFAULT_SLA: SlaConfig = { response_hours: 2, onsite_hours: 48, close_workdays: 3, hold_alert_workdays: 3 };

/** 出现这些现象恒为一级（人身或电气风险） */
export const LEVEL1_KEYWORDS = ['冒烟', '异味', '进水'];

/** 分级预判（Property 3）：危险现象恒为一级；命中“类别 + 现象”规则取规则；否则二级 */
export function predictLevel(
  category: string | null | undefined,
  symptom: string | null | undefined,
  rules: Array<{ device_category: string; symptom: string; level: number }>,
  text?: string | null
): RepairLevel {
  const s = `${symptom ?? ''} ${text ?? ''}`;
  if (LEVEL1_KEYWORDS.some((k) => s.includes(k))) return 1;
  const sym = String(symptom ?? '').trim();
  const hit = rules.find((r) => r.symptom === sym && r.device_category === category) ?? rules.find((r) => r.symptom === sym && r.device_category === 'ALL');
  if (hit && [1, 2, 3].includes(Number(hit.level))) return Number(hit.level) as RepairLevel;
  return 2;
}

export interface TicketTimes {
  reported_at: string;
  responded_at?: string | null;
  need_onsite?: boolean | number | null;
  onsite_at?: string | null;
  recovered_at?: string | null;
  /** 已结束的挂起累计分钟 */
  hold_minutes?: number | null;
  /** 正在挂起的开始时间 */
  hold_started_at?: string | null;
}

export interface SlaPart {
  due: string | null;
  /** 达标 true / 超时 false / 还没到期也没完成 null */
  met: boolean | null;
  overdue_minutes: number;
}

const MIN = 60_000;
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

function part(start: number, hours: number, done: string | null | undefined, now: number): SlaPart {
  const due = start + hours * 3_600_000;
  const end = done ? at(done) : now;
  const met = done ? at(done) <= due : now > due ? false : null;
  return { due: iso(due), met, overdue_minutes: Math.max(0, Math.round((end - due) / MIN)) };
}

/** 时限状态（Property 2） */
export function repairSlaState(t: TicketTimes, cfg: SlaConfig, now: Date | string | number, cal: WorkCalendar) {
  const nowMs = new Date(now).getTime();
  const start = at(t.reported_at);
  const response = part(start, cfg.response_hours, t.responded_at, nowMs);
  const onsite = t.need_onsite === false || t.need_onsite === 0
    ? { due: null, met: null, overdue_minutes: 0 }
    : part(start, cfg.onsite_hours, t.onsite_at, nowMs);
  const end = t.recovered_at ? at(t.recovered_at) : nowMs;
  const holding = t.hold_started_at && !t.recovered_at ? Math.max(0, end - at(t.hold_started_at)) : 0;
  const held = Number(t.hold_minutes || 0) * MIN + holding;
  const recovery = Math.max(0, Math.round((end - start - held) / MIN));
  const close = t.recovered_at ? computeDue(t.recovered_at, { time_limit: cfg.close_workdays, time_unit: 'WORK_DAY' }, cal) : null;
  return { response, onsite, recovery_minutes: recovery, close_due: close?.due_at ?? null, on_hold: Boolean(t.hold_started_at && !t.recovered_at) };
}

/**
 * 响应超时升级阶段（需求 12.3）：0 未超时；1 超时 → 运维负责人；2 超时再 2 小时 → 部门负责人
 */
export function escalationStage(t: TicketTimes, cfg: SlaConfig, now: Date | string | number): 0 | 1 | 2 {
  if (t.responded_at) return 0;
  const due = at(t.reported_at) + cfg.response_hours * 3_600_000;
  const n = new Date(now).getTime();
  if (n <= due) return 0;
  return n > due + 2 * 3_600_000 ? 2 : 1;
}

export function escalationTargets(stage: 0 | 1 | 2, ctx: { engineer_id: number | null; site_manager_ids: number[]; escalate_manager_ids: number[] }): number[] {
  const ids = stage === 0 ? [ctx.engineer_id] : stage === 1 ? [...ctx.site_manager_ids, ctx.engineer_id] : [...ctx.escalate_manager_ids, ...ctx.site_manager_ids];
  return Array.from(new Set(ids.filter((x): x is number => x != null && x > 0)));
}

export function validateSlaConfig(c: Partial<SlaConfig>): string | null {
  for (const k of ['response_hours', 'onsite_hours', 'close_workdays', 'hold_alert_workdays'] as const) {
    if (c[k] != null && !(Number(c[k]) > 0)) return '时限必须大于 0';
  }
  return null;
}
