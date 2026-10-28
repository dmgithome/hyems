// --------------------------------------------
// 考核看板（第 29～38 项）与运维月报（HW-TZ-04 13 项）（S6，纯函数）
// 只取系统中真实发生的记录；缺口如实显示，不手工补造。
// --------------------------------------------
import { SCOPE_CATEGORIES, type DeptType, type DeviceCategory, type ManagedScope } from './siteOps';

export type CellStatus = 'OK' | 'GAP' | 'FAIL' | 'NOT_STARTED';
export const CELL_STATUS_LABELS: Record<CellStatus, string> = { OK: '证据齐全', GAP: '有缺口', FAIL: '不达标', NOT_STARTED: '未开展' };
/** 状态好坏顺序（Property 6：补充证据后不倒退） */
export const CELL_RANK: Record<CellStatus, number> = { NOT_STARTED: 0, FAIL: 1, GAP: 2, OK: 3 };

export const ASSESSMENT_ITEMS: Array<{ no: number; name: string }> = [
  { no: 29, name: '管理范围覆盖' },
  { no: 30, name: '规模适配' },
  { no: 31, name: '设备选型合理性' },
  { no: 32, name: '责任人明确' },
  { no: 33, name: 'SOP 与操作卡' },
  { no: 34, name: '日清月结' },
  { no: 35, name: '预警推送' },
  { no: 36, name: '设备巡查' },
  { no: 37, name: '应急与报修' },
  { no: 38, name: '操作掌握' },
];

/**
 * 覆盖口径（WP5）：返厂维修期间免检（计划状态“返厂免检”）且没有做的设备不算应做、不算漏检；免检设备如果送回后做了，照常计入。
 * 返回应做台数、已做台数（只数应做的）、免检不计的台数。
 */
export function coverageOf(inUseIds: Iterable<number>, doneIds: Iterable<number>, exemptIds: Iterable<number> = []) {
  const done = new Set(doneIds);
  const exempt = new Set(exemptIds);
  let required = 0;
  let covered = 0;
  let exempted = 0;
  for (const id of new Set(inUseIds)) {
    if (exempt.has(id) && !done.has(id)) {
      exempted++;
      continue;
    }
    required++;
    if (done.has(id)) covered++;
  }
  return { required, done: covered, exempted };
}

export interface AssessmentCell {
  item: number;
  status: CellStatus;
  missing: string[];
}

export interface AssessmentFacts {
  profile: {
    managed_scopes: ManagedScope[];
    hospital_owner_name?: string | null;
    engineer_id?: number | null;
    responsibility_attachment_id?: number | null;
  } | null;
  devices: Array<{ id: number; sn: string; category: DeviceCategory | null; dept_type: DeptType | null; dept_name?: string | null }>;
  /** 本年度配置适配性自查表（HW-BD-15）已上传 */
  self_check_uploaded: boolean;
  /** 最近一次有月度巡查的月份：已巡查设备、操作卡项异常的设备、返厂免检的设备（不算未巡查） */
  latest_monthly: { month: string; inspected_ids: number[]; op_card_ng_ids: number[]; exempt_ids?: number[] } | null;
  /** 期间内应核查的月份 */
  months: string[];
  spd: Array<{ month: string; daily_done: boolean; monthly_done: boolean; expiry: boolean; low_stock: boolean; offline: boolean }>;
  /** 每月：当月应巡查的在用设备（不含返厂免检，见 coverageOf）、已巡查设备、记录是否全部经院方确认、返厂免检不计的台数 */
  coverage: Array<{ month: string; in_use: number; inspected: number; all_confirmed: boolean; exempt?: number }>;
  has_inspection: boolean;
  emergency_plan_uploaded: boolean;
  overdue_open_tickets: number;
  training: { has_training: boolean; uncovered_depts: string[]; new_staff_total: number; new_staff_passed: number };
}

/** 选型对照（第 31 项）：科室类型可接受的设备类别；null 为任意 */
export const DEPT_CATEGORY_MATCH: Record<DeptType, DeviceCategory[] | null> = {
  OR: ['GZ', 'GW'],
  INTERVENTION: ['GZ', 'GW'],
  LAB: ['SJ'],
  WARD: ['DW', 'HJ'],
  CENTRAL: null,
  OTHER: null,
};

export function assessCustomer(f: AssessmentFacts): AssessmentCell[] {
  const cells: AssessmentCell[] = [];
  const cell = (item: number, status: CellStatus, missing: string[] = []) => cells.push({ item, status, missing });
  const usedCats = new Set(f.devices.map((d) => d.category).filter(Boolean) as DeviceCategory[]);

  // 29 管理范围覆盖
  const scopes = f.profile?.managed_scopes ?? [];
  if (scopes.length === 0) cell(29, 'NOT_STARTED', ['运维档案未填写管理范围']);
  else {
    const lacking = scopes.filter((s) => !SCOPE_CATEGORIES[s].some((c) => usedCats.has(c)));
    cell(29, lacking.length === 0 ? 'OK' : lacking.length >= 3 ? 'FAIL' : 'GAP', lacking.map((s) => `管理范围“${s}”没有对应类别的在用设备`));
  }

  // 30 规模适配
  cell(30, f.self_check_uploaded ? 'OK' : 'NOT_STARTED', f.self_check_uploaded ? [] : ['未上传本年度配置适配性自查表（HW-BD-15）']);

  // 31 选型合理性
  const noLocation = f.devices.filter((d) => !d.dept_type);
  if (f.devices.length === 0 || noLocation.length === f.devices.length) cell(31, 'NOT_STARTED', ['在用设备未登记安装位置']);
  else {
    const mismatch = f.devices.filter((d) => {
      if (!d.dept_type || !d.category) return false;
      const ok = DEPT_CATEGORY_MATCH[d.dept_type];
      return ok !== null && !ok.includes(d.category);
    });
    const missing = [...mismatch.map((d) => `${d.sn} 类别与科室${d.dept_name ? `（${d.dept_name}）` : ''}不匹配`), ...noLocation.map((d) => `${d.sn} 未登记安装位置`)];
    cell(31, mismatch.length >= 2 ? 'FAIL' : mismatch.length === 1 || noLocation.length > 0 ? 'GAP' : 'OK', missing);
  }

  // 32 责任人明确
  const p = f.profile;
  if (!p || (!p.hospital_owner_name && !p.engineer_id && !p.responsibility_attachment_id)) cell(32, 'NOT_STARTED', ['运维档案为空']);
  else if (!p.hospital_owner_name || !p.engineer_id) cell(32, 'FAIL', [!p.hospital_owner_name ? '缺院内设备责任人' : '', !p.engineer_id ? '缺默认运维工程师' : ''].filter(Boolean));
  else cell(32, p.responsibility_attachment_id ? 'OK' : 'GAP', p.responsibility_attachment_id ? [] : ['缺责任确认书（HW-BD-13）']);

  // 33 SOP 与操作卡
  if (!f.latest_monthly) cell(33, 'NOT_STARTED', ['无月度巡查记录']);
  else {
    const exempt = new Set(f.latest_monthly.exempt_ids ?? []);
    const notInspected = f.devices.filter((d) => !f.latest_monthly!.inspected_ids.includes(d.id) && !exempt.has(d.id));
    const ng = f.devices.filter((d) => f.latest_monthly!.op_card_ng_ids.includes(d.id));
    cell(33, notInspected.length === 0 && ng.length === 0 ? 'OK' : 'GAP', [
      ...notInspected.map((d) => `${d.sn} ${f.latest_monthly!.month} 未巡查`),
      ...ng.map((d) => `${d.sn} 标识 / 操作卡异常`),
    ]);
  }

  // 34 日清月结、35 预警推送
  if (f.spd.length === 0) {
    cell(34, 'NOT_STARTED', ['无日清月结核查记录']);
    cell(35, 'NOT_STARTED', ['无预警推送核查记录']);
  } else {
    const byMonth = new Map(f.spd.map((s) => [s.month, s]));
    const miss34: string[] = [];
    for (const m of f.months) {
      const s = byMonth.get(m);
      if (!s) miss34.push(`${m} 无核查记录`);
      else if (!s.daily_done || !s.monthly_done) {
        miss34.push(`${m} ${!s.daily_done ? '日清' : ''}${!s.daily_done && !s.monthly_done ? '、' : ''}${!s.monthly_done ? '月结' : ''}未完成`);
      }
    }
    cell(34, miss34.length === 0 ? 'OK' : 'GAP', miss34);
    const miss35: string[] = [];
    let anyPush = false;
    for (const m of f.months) {
      const s = byMonth.get(m);
      if (!s) {
        miss35.push(`${m} 无核查记录`);
        continue;
      }
      if (s.expiry || s.low_stock || s.offline) anyPush = true;
      const lack = [!s.expiry ? '近效期' : '', !s.low_stock ? '库存下限' : '', !s.offline ? '离线故障' : ''].filter(Boolean);
      if (lack.length) miss35.push(`${m} 未推送：${lack.join('、')}`);
    }
    cell(35, miss35.length === 0 ? 'OK' : anyPush ? 'GAP' : 'FAIL', miss35);
  }

  // 36 设备巡查
  if (!f.has_inspection) cell(36, 'NOT_STARTED', ['无巡查记录']);
  else {
    const miss = f.coverage.filter((c) => c.in_use > 0 && (c.inspected < c.in_use || !c.all_confirmed))
      .map((c) => `${c.month} ${c.inspected < c.in_use ? `覆盖 ${c.inspected}/${c.in_use}${c.exempt ? `（另有 ${c.exempt} 台返厂免检不计）` : ''}` : '有记录未经院方确认'}`);
    cell(36, miss.length === 0 ? 'OK' : 'GAP', miss);
  }

  // 37 应急与报修
  if (!f.emergency_plan_uploaded) cell(37, 'FAIL', ['未上传应急制度（HW-INC-01）']);
  else cell(37, f.overdue_open_tickets > 0 ? 'GAP' : 'OK', f.overdue_open_tickets > 0 ? [`有 ${f.overdue_open_tickets} 张超期未关闭的维修工单`] : []);

  // 38 操作掌握
  const t = f.training;
  if (!t.has_training) cell(38, 'NOT_STARTED', ['无培训记录']);
  else {
    const miss = [
      ...t.uncovered_depts.map((d) => `${d} 没有考核合格的培训`),
      ...(t.new_staff_passed < t.new_staff_total ? [`新进人员 ${t.new_staff_total - t.new_staff_passed} 人未考核合格`] : []),
    ];
    cell(38, miss.length === 0 ? 'OK' : 'GAP', miss);
  }
  return cells;
}

// --------------------------------------------
// 运维月报 13 项（Property 7）
// --------------------------------------------
export interface Metric {
  no: number;
  name: string;
  numerator: number | null;
  denominator: number | null;
  /** 比例（0～1）；分母为 0 或非适用月份为 null */
  value: number | null;
  display: string;
  target: string;
}

export interface MonthlyInput {
  month: string;
  quarter_end: boolean;
  in_use_ids: number[];
  reagent_in_use_ids: number[];
  /** 当月巡查养护记录（不含作废、更正） */
  records: Array<{ device_id: number; kind: string; confirmed: boolean; complete: boolean }>;
  /** 当季（季末月用）记录 */
  quarter_records: Array<{ device_id: number; kind: string }>;
  /** 当月应关闭的异常 */
  issues_due: Array<{ closed: boolean }>;
  /** 当月报修的工单 */
  tickets: Array<{ device_id: number; responded: boolean; response_met: boolean; need_onsite: boolean; onsite_met: boolean }>;
  /** 截至月末 30 天内的工单（重复故障） */
  tickets_30d: Array<{ device_id: number; cause_code: string | null }>;
  exams: Array<{ passed: boolean }>;
  new_staff: Array<{ passed: boolean }>;
  spd: Array<{ daily_total: number | null; daily_same_day: number | null; monthly_reconciled: boolean; push_all: boolean }>;
  /** 返厂免检的计划（WP5）：当月的月度巡查、当季的季度养护与传感器比对；这些设备没做不算漏检 */
  exempt?: Array<{ device_id: number; kind: string }>;
}

const pct = (n: number | null, d: number | null) => (n == null || d == null || d === 0 ? null : n / d);
const fmt = (v: number | null) => (v == null ? '—' : `${Math.round(v * 1000) / 10}%`);

export function monthlyMetrics(i: MonthlyInput): Metric[] {
  const exemptOf = (kind: string) => (i.exempt ?? []).filter((e) => e.kind === kind).map((e) => e.device_id);
  const monthly = coverageOf(i.in_use_ids, i.records.filter((r) => r.kind === 'MONTHLY').map((r) => r.device_id), exemptOf('MONTHLY'));
  const quarterly = coverageOf(i.in_use_ids, i.quarter_records.filter((r) => r.kind === 'QUARTERLY').map((r) => r.device_id), exemptOf('QUARTERLY'));
  const sensor = coverageOf(i.reagent_in_use_ids, i.quarter_records.filter((r) => r.kind === 'SENSOR').map((r) => r.device_id), exemptOf('SENSOR'));
  const responded = i.tickets.filter((t) => t.responded);
  const needOnsite = i.tickets.filter((t) => t.need_onsite);
  const repeat = new Map<string, number>();
  for (const t of i.tickets_30d) {
    if (!t.cause_code) continue;
    const k = `${t.device_id}:${t.cause_code}`;
    repeat.set(k, (repeat.get(k) ?? 0) + 1);
  }
  const repeatDevices = new Set(Array.from(repeat.entries()).filter(([, n]) => n >= 2).map(([k]) => Number(k.split(':')[0])));
  const spdTotal = i.spd.reduce((s, c) => s + Number(c.daily_total || 0), 0);
  const spdSame = i.spd.reduce((s, c) => s + Number(c.daily_same_day || 0), 0);
  const m = (no: number, name: string, target: string, n: number | null, d: number | null, display?: string): Metric => {
    const value = pct(n, d);
    return { no, name, target, numerator: n, denominator: d, value, display: display ?? fmt(value) };
  };
  return [
    m(1, '月度巡查覆盖率', '100%', monthly.done, monthly.required),
    i.quarter_end ? m(2, '季度维护完成率', '100%', quarterly.done, quarterly.required) : m(2, '季度维护完成率（季末月）', '100%', null, null),
    m(3, '巡查维护记录完整率', '100%', i.records.filter((r) => r.confirmed && r.complete).length, i.records.length),
    m(4, '巡查维护异常关闭率', '≥95%', i.issues_due.filter((x) => x.closed).length, i.issues_due.length),
    m(5, '2 小时有效响应达成率', '100%', responded.filter((t) => t.response_met).length, responded.length),
    m(6, '48 小时到场达成率', '100%', needOnsite.filter((t) => t.onsite_met).length, needOnsite.length),
    { no: 7, name: '重复故障数', target: '0', numerator: repeatDevices.size, denominator: null, value: null, display: String(repeatDevices.size) },
    i.quarter_end ? m(8, '试剂柜传感器比对完成率', '100%', sensor.done, sensor.required) : m(8, '试剂柜传感器比对完成率（季末月）', '100%', null, null),
    m(9, '培训考核合格率', '—', i.exams.filter((e) => e.passed).length, i.exams.length),
    m(10, '新进人员独立操作前培训覆盖率', '100%', i.new_staff.filter((s) => s.passed).length, i.new_staff.length),
    m(11, '日清差异当日处理率', '100%', spdSame, spdTotal),
    m(12, '月结对账完成率', '100%', i.spd.filter((c) => c.monthly_reconciled).length, i.spd.length),
    (() => {
      const all = i.spd.filter((c) => c.push_all).length;
      return { no: 13, name: '预警推送核查结果', target: '3 类均推送', numerator: all, denominator: i.spd.length, value: pct(all, i.spd.length), display: i.spd.length ? `${all}/${i.spd.length} 家三类均推送` : '—' };
    })(),
  ];
}
