// --------------------------------------------
// 工作日历与时限计算（纯函数，前后端共用）
// 时间一律用 UTC 毫秒或 ISO 字符串传入；“上班时段”按日历的时区偏移解释（默认东八区）。
// --------------------------------------------

export interface WorkCalendar {
  /** 每日工作时段，如 [["09:00","12:00"],["13:30","18:00"]] */
  segments: Array<[string, string]>;
  /** 默认工作日：1=周一 … 7=周日 */
  workdays: number[];
  /** 指定日期是否上班（节假日 false、调休上班 true），键为 YYYY-MM-DD */
  overrides: Record<string, boolean>;
  /** 时区偏移（分钟），东八区为 480 */
  utcOffsetMinutes: number;
}

export const DEFAULT_WORK_CALENDAR: WorkCalendar = {
  segments: [['09:00', '12:00'], ['13:30', '18:00']],
  workdays: [1, 2, 3, 4, 5],
  overrides: {},
  utcOffsetMinutes: 480,
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 防止日历全是休息日时死循环：最多向后找 10 年 */
const MAX_SCAN_DAYS = 3660;

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};

/** 本地日期（YYYY-MM-DD） */
export function localDate(ms: number, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): string {
  return new Date(ms + cal.utcOffsetMinutes * MINUTE).toISOString().slice(0, 10);
}

/** 本地日期零点对应的 UTC 毫秒 */
export function localDayStart(date: string, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - cal.utcOffsetMinutes * MINUTE;
}

const isoWeekday = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
};

export function isWorkday(date: string, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): boolean {
  if (Object.prototype.hasOwnProperty.call(cal.overrides, date)) return cal.overrides[date];
  return cal.workdays.includes(isoWeekday(date));
}

/** 一个工作日的工作小时数（默认 7.5） */
export function dailyWorkHours(cal: WorkCalendar = DEFAULT_WORK_CALENDAR): number {
  return cal.segments.reduce((sum, [s, e]) => sum + Math.max(0, toMinutes(e) - toMinutes(s)), 0) / 60;
}

/** 某天的工作时段（UTC 毫秒区间），非工作日为空 */
function workIntervals(date: string, cal: WorkCalendar): Array<[number, number]> {
  if (!isWorkday(date, cal)) return [];
  const start = localDayStart(date, cal);
  return cal.segments
    .map(([s, e]) => [start + toMinutes(s) * MINUTE, start + toMinutes(e) * MINUTE] as [number, number])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
}

/** a 到 b 之间的工作小时数；b 早于 a 时为负 */
export function workHoursBetween(a: Date | number | string, b: Date | number | string, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): number {
  const from = new Date(a).getTime();
  const to = new Date(b).getTime();
  if (to < from) return -workHoursBetween(to, from, cal);
  let total = 0;
  let date = localDate(from, cal);
  const lastDate = localDate(to, cal);
  for (let i = 0; i <= MAX_SCAN_DAYS; i++) {
    for (const [s, e] of workIntervals(date, cal)) {
      const overlap = Math.min(e, to) - Math.max(s, from);
      if (overlap > 0) total += overlap;
    }
    if (date >= lastDate) break;
    date = localDate(localDayStart(date, cal) + DAY + HOUR, cal);
  }
  return total / HOUR;
}

/** 从 start 起累计 hours 个工作小时后的时刻 */
export function addWorkHours(start: Date | number | string, hours: number, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): Date {
  const from = new Date(start).getTime();
  if (!(hours > 0)) return new Date(from);
  let remaining = hours * HOUR;
  let date = localDate(from, cal);
  for (let i = 0; i <= MAX_SCAN_DAYS; i++) {
    for (const [s, e] of workIntervals(date, cal)) {
      const begin = Math.max(s, from);
      if (e <= begin) continue;
      const available = e - begin;
      if (remaining <= available) return new Date(begin + remaining);
      remaining -= available;
    }
    date = localDate(localDayStart(date, cal) + DAY + HOUR, cal);
  }
  // 日历没有任何工作时段：按自然时间兜底
  return new Date(from + hours * HOUR);
}

/** t 之后（不含 t）下一个工作日的上班时刻；用于“每个工作日 9:00 重复提醒” */
export function nextWorkdayStart(t: Date | number | string, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): Date {
  const from = new Date(t).getTime();
  let date = localDate(from, cal);
  for (let i = 0; i <= MAX_SCAN_DAYS; i++) {
    date = localDate(localDayStart(date, cal) + DAY + HOUR, cal);
    const first = workIntervals(date, cal)[0];
    if (first) return new Date(first[0]);
  }
  return new Date(from + DAY);
}

export type TimeUnit = 'WORK_HOUR' | 'WORK_DAY' | 'NATURAL_DAY' | 'CONTRACT_DATE';

export interface TimeLimit {
  time_limit?: number | null;
  time_unit?: TimeUnit | null;
  due_date_field?: string | null;
}

/** 时限对应的工作小时数（工作日按日历折算）；自然日、按合同日期返回 null */
export function limitInWorkHours(limit: TimeLimit, cal: WorkCalendar = DEFAULT_WORK_CALENDAR): number | null {
  if (!limit.time_limit || limit.time_limit <= 0) return null;
  if (limit.time_unit === 'WORK_HOUR') return limit.time_limit;
  if (limit.time_unit === 'WORK_DAY') return limit.time_limit * dailyWorkHours(cal);
  return null;
}

/**
 * 截止时间与预警时间（时限的 80%）。
 * 按合同日期：截止为该日期当天结束；日期为空则不计时。
 */
export function computeDue(
  arrivedAt: Date | number | string,
  limit: TimeLimit,
  cal: WorkCalendar = DEFAULT_WORK_CALENDAR,
  contractDates: Record<string, string | null | undefined> = {}
): { warn_at: string; due_at: string } | null {
  const arrived = new Date(arrivedAt).getTime();
  if (limit.time_unit === 'CONTRACT_DATE') {
    const date = limit.due_date_field ? contractDates[limit.due_date_field] : null;
    if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
    const due = localDayStart(date.slice(0, 10), cal) + DAY - 1000;
    const warn = due <= arrived ? due : arrived + (due - arrived) * 0.8;
    return { warn_at: new Date(warn).toISOString(), due_at: new Date(due).toISOString() };
  }
  if (!limit.time_limit || limit.time_limit <= 0 || !limit.time_unit) return null;
  if (limit.time_unit === 'NATURAL_DAY') {
    return {
      warn_at: new Date(arrived + limit.time_limit * DAY * 0.8).toISOString(),
      due_at: new Date(arrived + limit.time_limit * DAY).toISOString(),
    };
  }
  const hours = limitInWorkHours(limit, cal)!;
  return {
    warn_at: addWorkHours(arrived, hours * 0.8, cal).toISOString(),
    due_at: addWorkHours(arrived, hours, cal).toISOString(),
  };
}

export type SlaState = 'OK' | 'WARN' | 'OVERDUE';

export function slaState(task: { warn_at?: string | null; due_at?: string | null }, now: Date | number | string): SlaState {
  const t = new Date(now).getTime();
  if (task.due_at && new Date(task.due_at).getTime() <= t) return 'OVERDUE';
  if (task.warn_at && new Date(task.warn_at).getTime() <= t) return 'WARN';
  return 'OK';
}
