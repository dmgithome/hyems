// --------------------------------------------
// 考核看板与证据包（S6 需求 17）、运维月报（需求 18.1）、HW-TZ-01～03 台账与年度计划导出（需求 18.2、18.3）
// 只取系统中真实发生的记录；缺口如实显示。导出为 CSV（UTF-8 BOM）打包 ZIP，记录为可打印 HTML。
// --------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { ASSESSMENT_ITEMS, CELL_STATUS_LABELS, assessCustomer, coverageOf, monthlyMetrics, type AssessmentFacts, type Metric, type MonthlyInput } from '../../shared/domain/assessment';
import { CAUSE_LABELS, REPAIR_LEVEL_LABELS } from '../../shared/domain/repairSla';
import { CHECK_KIND_LABELS, DEVICE_CATEGORY_LABELS, OPERATION_STATUS_LABELS, PLAN_STATUS_LABELS, SEVERITY_LABELS, ruleGeneratesOn, type CheckKind, type DeviceCategory, type DeptType, type ManagedScope } from '../../shared/domain/siteOps';
import { localDate } from '../../shared/domain/workCalendar';
import { addDays } from '../../shared/domain/paymentTerms';
import { UPLOAD_DIR } from '../flow/attachments';
import { FlowError } from '../flow/common';
import { parseJson, SiteCore } from './core';
import type { MaintenanceService } from './maintenance';
import type { ProfileService } from './profiles';
import type { RepairOps } from './repairOps';
import type { TrainingService } from './training';
import { buildZip, toCsv, type ZipEntry } from './zip';

const EFFECTIVE = `('PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED')`;
const ISSUE_STATUS: Record<string, string> = { OPEN: '处理中', DONE: '已关闭', TO_REPAIR: '已转维修', CANCELLED: '已取消' };
const RECORD_STATUS: Record<string, string> = { PENDING_CONFIRM: '待院方确认', CONFIRMED: '院方已确认', UNCONFIRMED_CLOSED: '院方未确认关闭', CLOSED: '现场找不到设备', VOID: '已作废', CORRECTION: '更正记录', DRAFT: '草稿' };
const PLAN_STATUS: Record<string, string> = PLAN_STATUS_LABELS;
/** 月度巡查记录按 HW-TZ-01“巡查记录”列归类 */
const PATROL_COLUMNS: Array<{ label: string; match: RegExp }> = [
  { label: '外观结构', match: /外观|结构|柜体|货架|摆放|紧固|清洁/ },
  { label: '电源环境', match: /电源|环境|插座|散热/ },
  { label: '网络连接', match: /网络|联机|在线|通讯/ },
  { label: '标识完整', match: /标识|操作卡/ },
  { label: '门禁/门锁或货位', match: /门禁|门锁|门体|货位|柜门/ },
  { label: '温湿度(适用)', match: /温|湿|制冷/ },
  { label: '预警记录', match: /预警|告警|报警/ },
];
const CORE_COLUMN = '核心功能';

const mask = (phone: string | null | undefined) => (phone && /^\d{11}$/.test(phone) ? `${phone.slice(0, 3)}****${phone.slice(7)}` : phone ?? '');
const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16) : '');
const hours = (a: string | null | undefined, b: string | null | undefined) => (a && b ? Math.round(((Date.parse(b) - Date.parse(a)) / 3_600_000) * 10) / 10 : '');
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface Period { from: string; to: string }
interface Sheet { name: string; csv: string }

export class ReportService extends SiteCore {
  profiles!: ProfileService;
  maintenance!: MaintenanceService;
  training!: TrainingService;
  repairOps!: RepairOps;

  // ---------------- 期间与公共查询 ----------------
  private localMonth(iso: string | null | undefined) {
    return iso ? localDate(Date.parse(iso), this.deps.calendar()).slice(0, 7) : '';
  }

  private localDay(iso: string | null | undefined) {
    return iso ? localDate(Date.parse(iso), this.deps.calendar()) : '';
  }

  private monthEnd(month: string) {
    const [y, m] = month.split('-').map(Number);
    return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  }

  /** 期间：默认截至上月的最近 12 个月（本月核查、巡查尚未结束） */
  period(input: { from?: unknown; to?: unknown } = {}): Period {
    const ok = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);
    const today = this.today();
    const [ty, tm] = today.split('-').map(Number);
    const last = tm === 1 ? `${ty - 1}-12` : `${ty}-${String(tm - 1).padStart(2, '0')}`;
    const to = ok(input.to) ? String(input.to) : last;
    let from = ok(input.from) ? String(input.from) : '';
    if (!from) {
      const [y, m] = to.split('-').map(Number);
      const t = y * 12 + (m - 1) - 11;
      from = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
    }
    if (from > to) throw new FlowError(400, '开始月份不能晚于结束月份');
    if (this.months({ from, to }).length > 36) throw new FlowError(400, '期间最长 36 个月');
    return { from, to };
  }

  months(p: Period): string[] {
    const out: string[] = [];
    let [y, m] = p.from.split('-').map(Number);
    while (`${y}-${String(m).padStart(2, '0')}` <= p.to && out.length < 400) {
      out.push(`${y}-${String(m).padStart(2, '0')}`);
      m === 12 ? ((y += 1), (m = 1)) : (m += 1);
    }
    return out;
  }

  private terminalDevicesWhere(tid: number | null) {
    return tid ? { sql: `AND d.id IN (${this.profiles.deviceIdsSql()})`, params: [tid, tid, tid] } : { sql: '', params: [] as unknown[] };
  }

  /** 某月末在用的设备（投用日期不晚于月末；当前在用，或月末后才停用） */
  private inUseAt(tid: number | null, month: string) {
    const end = this.monthEnd(month);
    const w = this.terminalDevicesWhere(tid);
    return this.db.prepare(`
      SELECT d.id, d.serial_number, d.product_model_id FROM devices d
      WHERE d.commissioned_at IS NOT NULL AND d.commissioned_at <= ? AND (d.operation_status = 'IN_USE' OR (d.operation_status = 'SUSPENDED' AND d.suspended_at > ?)) ${w.sql}
    `).all(end, `${end}T23:59:59`, ...w.params) as any[];
  }

  /** 返厂维修期间免检的计划（WP5）：计划日期在期间内的设备与检查类别；覆盖率不把这些设备算作漏检（coverageOf） */
  private exemptPlans(kinds: CheckKind[], fromDay: string, toDay: string): Array<{ device_id: number; kind: string }> {
    return this.db.prepare(`SELECT DISTINCT device_id, kind FROM maintenance_plans WHERE status = 'EXEMPT' AND kind IN (${kinds.map(() => '?').join(',')}) AND plan_date BETWEEN ? AND ?`)
      .all(...kinds, fromDay, toDay) as Array<{ device_id: number; kind: string }>;
  }

  private categoryOfProduct(productId: number | null): DeviceCategory {
    return (((this.db.prepare('SELECT device_category FROM products WHERE id = ?').get(productId) as any)?.device_category) || 'OTHER') as DeviceCategory;
  }

  /** 有效巡查养护记录（已提交、未作废；更正记录并入原记录，结果取最新更正） */
  private effectiveRecords(filter: { tid?: number | null; from: string; to: string; kind?: CheckKind | null }) {
    const rows = this.db.prepare(`
      SELECT r.* FROM inspection_records r WHERE r.status IN ${EFFECTIVE} ${filter.tid ? 'AND r.terminal_customer_id = ?' : ''} ${filter.kind ? 'AND r.kind = ?' : ''} ORDER BY r.id
    `).all(...[filter.tid, filter.kind].filter((x) => x)) as any[];
    return rows
      .map((r) => ({ ...r, month: this.localMonth(r.submitted_at ?? r.started_at) }))
      .filter((r) => r.month >= filter.from && r.month <= filter.to)
      .map((r) => {
        const latest = this.db.prepare('SELECT id FROM inspection_records WHERE corrects_record_id = ? ORDER BY id DESC LIMIT 1').get(r.id) as any;
        const resultId = latest?.id ?? r.id;
        const items = parseJson<any[]>(r.items_snapshot_json, []);
        const results = this.db.prepare('SELECT * FROM inspection_results WHERE record_id = ?').all(resultId) as any[];
        return { ...r, result_record_id: resultId, items, results };
      });
  }

  private ngResults(rec: { results: any[] }) {
    return rec.results.filter((x) => x.result === 'NG');
  }

  private recordComplete(rec: { results: any[] }) {
    return this.ngResults(rec).every((x) => x.description && String(x.description).trim() && parseJson<number[]>(x.photo_ids, []).length > 0);
  }

  // ---------------- 考核看板 ----------------
  terminals(): number[] {
    const rows = this.db.prepare(`
      SELECT terminal_customer_id AS tid FROM site_profiles
      UNION SELECT l.terminal_customer_id FROM devices d JOIN site_locations l ON l.id = d.site_location_id WHERE d.operation_status IN ('TRIAL', 'IN_USE', 'SUSPENDED')
      UNION SELECT c.terminal_customer_id FROM devices d JOIN sales_contracts c ON c.id = d.sales_contract_id WHERE d.operation_status IN ('TRIAL', 'IN_USE', 'SUSPENDED') AND c.terminal_customer_id IS NOT NULL
    `).all() as any[];
    return rows.map((r) => Number(r.tid)).filter((x) => x > 0);
  }

  facts(tid: number, p: Period): AssessmentFacts {
    const months = this.months(p);
    const profile = this.profile(tid);
    const w = this.terminalDevicesWhere(tid);
    const devices = (this.db.prepare(`
      SELECT d.id, d.serial_number, d.product_model_id, l.dept_type, l.dept_name FROM devices d LEFT JOIN site_locations l ON l.id = d.site_location_id
      WHERE d.operation_status = 'IN_USE' ${w.sql} ORDER BY d.serial_number
    `).all(...w.params) as any[]).map((d) => ({ id: d.id, sn: d.serial_number, category: this.categoryOfProduct(d.product_model_id), dept_type: (d.dept_type ?? null) as DeptType | null, dept_name: d.dept_name }));
    const year = Number(p.to.slice(0, 4));
    const attachmentOk = (id: number | null | undefined) => Boolean(id && this.db.prepare('SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL').get(id));

    const records = this.effectiveRecords({ tid, from: p.from, to: p.to });
    const monthly = records.filter((r) => r.kind === 'MONTHLY');
    const latestMonth = monthly.map((r) => r.month).sort().pop();
    let latest_monthly: AssessmentFacts['latest_monthly'] = null;
    if (latestMonth) {
      const recs = monthly.filter((r) => r.month === latestMonth);
      const ng = new Set<number>();
      for (const r of recs) {
        const opItems = new Set(r.items.filter((it: any) => it.code === 'OP_CARD').map((it: any) => it.id));
        if (r.results.some((x: any) => opItems.has(x.check_item_id) && x.result === 'NG')) ng.add(r.device_id);
      }
      latest_monthly = {
        month: latestMonth, inspected_ids: Array.from(new Set(recs.map((r) => r.device_id))), op_card_ng_ids: Array.from(ng),
        exempt_ids: this.exemptPlans(['MONTHLY'], `${latestMonth}-01`, this.monthEnd(latestMonth)).map((x) => x.device_id),
      };
    }

    const spd = (this.db.prepare(`SELECT * FROM spd_checks WHERE terminal_customer_id = ? AND month BETWEEN ? AND ? AND status = 'SUBMITTED'`).all(tid, p.from, p.to) as any[]).map((s) => ({
      month: s.month,
      daily_done: s.daily_diff_total != null && Number(s.daily_diff_same_day) >= Number(s.daily_diff_total),
      monthly_done: Boolean(s.monthly_reconciled),
      expiry: Boolean(s.push_expiry), low_stock: Boolean(s.push_low_stock), offline: Boolean(s.push_offline),
    }));

    // 返厂免检（WP5）且没做的设备不计入应巡查
    const coverage = months.map((m) => {
      const inUse = new Set(this.inUseAt(tid, m).map((d) => d.id));
      const recs = monthly.filter((r) => r.month === m && inUse.has(r.device_id));
      const c = coverageOf(inUse, recs.map((r) => r.device_id), this.exemptPlans(['MONTHLY'], `${m}-01`, this.monthEnd(m)).map((x) => x.device_id));
      return { month: m, in_use: c.required, inspected: c.done, all_confirmed: recs.every((r) => r.status === 'CONFIRMED'), exempt: c.exempted };
    });

    // 37：期间内报修、至今未关闭且已超时的工单
    const now = new Date();
    const fromDay = `${p.from}-01`;
    const toDay = this.monthEnd(p.to);
    const overdue = (this.db.prepare(`SELECT * FROM repair_tickets WHERE terminal_customer_id = ? AND status_id NOT IN ('COMPLETED', 'CANCELLED')`).all(tid) as any[]).filter((t) => {
      const day = this.localDay(t.reported_at ?? t.created_at);
      if (day < fromDay || day > toDay) return false;
      const s = this.repairOps.slaView(t, now);
      return s.response.met === false || s.onsite.met === false || (s.close_due != null && Date.parse(s.close_due) < now.getTime());
    }).length;
    const emergency = (this.db.prepare(`SELECT value FROM system_settings WHERE key = 'emergency_plan_attachment_id'`).get() as any)?.value;

    // 38：在用设备所在科室均有考核合格的培训；新进人员考核合格
    const trainings = (this.db.prepare('SELECT * FROM trainings WHERE terminal_customer_id = ?').all(tid) as any[]).filter((t) => {
      const m = this.localMonth(t.start_at);
      return m >= p.from && m <= p.to;
    });
    const passedDepts = new Set<string>();
    for (const t of trainings) {
      for (const a of this.db.prepare('SELECT dept_name FROM training_attendees WHERE training_id = ? AND exam_passed = 1 AND void_reason IS NULL').all(t.id) as any[]) passedDepts.add(String(a.dept_name).trim());
      if (t.dept_name && this.db.prepare('SELECT 1 FROM training_attendees WHERE training_id = ? AND exam_passed = 1 AND void_reason IS NULL').get(t.id)) passedDepts.add(String(t.dept_name).trim());
    }
    const deviceDepts = Array.from(new Set(devices.map((d) => d.dept_name).filter(Boolean).map((x) => String(x).trim())));
    const newStaff = (this.db.prepare('SELECT * FROM new_staff WHERE terminal_customer_id = ?').all(tid) as any[]).filter((s) => {
      const m = this.localMonth(s.registered_at);
      return m >= p.from && m <= p.to;
    });

    return {
      profile: profile ? { managed_scopes: profile.managed_scopes as ManagedScope[], hospital_owner_name: profile.hospital_owner_name, engineer_id: profile.engineer_id, responsibility_attachment_id: attachmentOk(profile.responsibility_attachment_id) ? profile.responsibility_attachment_id : null } : null,
      devices,
      self_check_uploaded: Boolean(profile && attachmentOk(profile.self_check_attachment_id) && Number(profile.self_check_year) === year),
      latest_monthly,
      months,
      spd,
      coverage,
      has_inspection: records.length > 0,
      emergency_plan_uploaded: attachmentOk(Number(emergency) || null),
      overdue_open_tickets: overdue,
      training: { has_training: trainings.length > 0, uncovered_depts: deviceDepts.filter((d) => !passedDepts.has(d)), new_staff_total: newStaff.length, new_staff_passed: newStaff.filter((s) => s.passed_attendee_id).length },
    };
  }

  board(input: { from?: unknown; to?: unknown; terminal_customer_id?: number | null }) {
    const p = this.period(input);
    const tids = input.terminal_customer_id ? [Number(input.terminal_customer_id)] : this.terminals();
    const rows = tids.map((tid) => ({ terminal_customer_id: tid, terminal_customer_name: this.terminalName(tid), cells: assessCustomer(this.facts(tid, p)) }))
      .sort((a, b) => a.terminal_customer_name.localeCompare(b.terminal_customer_name, 'zh'));
    return { period: p, items: ASSESSMENT_ITEMS, status_labels: CELL_STATUS_LABELS, rows };
  }

  // ---------------- 证据包 ----------------
  private attachmentEntry(id: number | null | undefined, folder: string): ZipEntry | null {
    if (!id) return null;
    const a = this.db.prepare('SELECT * FROM attachments WHERE id = ? AND deleted_at IS NULL').get(id) as any;
    if (!a) return null;
    const abs = path.join(UPLOAD_DIR, a.storage_path);
    if (!fs.existsSync(abs)) return null;
    return { name: `${folder}/${safe(a.file_name)}`, data: fs.readFileSync(abs) };
  }

  evidence(input: { terminal_customer_id?: number; from?: unknown; to?: unknown }) {
    const tid = Number(input.terminal_customer_id);
    if (!(tid > 0)) throw new FlowError(400, '请选择医院');
    const p = this.period(input);
    const name = this.terminalName(tid);
    const root = safe(`${name}_考核证据_${p.from}至${p.to}`);
    const cells = assessCustomer(this.facts(tid, p));
    const folder = (no: number) => `${root}/${no}_${safe(ASSESSMENT_ITEMS.find((i) => i.no === no)!.name)}`;
    const entries: ZipEntry[] = [];
    const push = (e: ZipEntry | null) => e && entries.push(e);
    const profile = this.profile(tid);

    entries.push({ name: `${root}/00_看板结果.csv`, data: toCsv(['评分项', '名称', '状态', '缺什么'], cells.map((c) => [c.item, ASSESSMENT_ITEMS.find((i) => i.no === c.item)?.name, CELL_STATUS_LABELS[c.status], c.missing.join('；')]), `${name} 考核看板（${p.from}～${p.to}，导出于 ${fmtTime(this.now())}）`) });
    const ledger01 = this.ledgerSheets('hw-tz-01', p, tid);
    const sheet = (sheets: Sheet[], n: string) => sheets.find((s) => s.name === n)!.csv;

    // 29、31：设备台账（含科室）
    entries.push({ name: `${folder(29)}/HW-TZ-01 设备台账.csv`, data: sheet(ledger01, '设备台账') });
    entries.push({ name: `${folder(29)}/运维档案-管理范围.txt`, data: `管理范围：${(profile?.managed_scopes ?? []).join('、') || '未填写'}\r\n` });
    entries.push({ name: `${folder(31)}/HW-TZ-01 设备台账.csv`, data: sheet(ledger01, '设备台账') });
    // 30、32：附件
    push(this.attachmentEntry(profile?.self_check_attachment_id, folder(30)));
    push(this.attachmentEntry(profile?.responsibility_attachment_id, folder(32)));
    entries.push({ name: `${folder(32)}/运维档案-责任人.txt`, data: `院内设备责任人：${profile?.hospital_owner_name ?? '未填写'} ${mask(profile?.hospital_owner_phone)}\r\n默认运维工程师：${profile?.engineer_id ? this.userName(profile.engineer_id) : '未填写'}\r\n驻场人员：${(profile?.site_staff_ids ?? []).map((id: number) => this.userName(id)).join('、') || '无'}\r\n` });
    // 33、36：巡查记录（打印版）、院方签名、照片
    const records = this.effectiveRecords({ tid, from: p.from, to: p.to });
    const latestMonth = records.filter((r) => r.kind === 'MONTHLY').map((r) => r.month).sort().pop();
    for (const r of records) {
      const html = this.maintenance.printRecord(r.result_record_id);
      const target = r.kind === 'MONTHLY' && r.month === latestMonth ? [folder(33), folder(36)] : [folder(36)];
      for (const f of target) entries.push({ name: `${f}/${r.month}/${r.record_no}.html`, data: html });
      for (const c of this.db.prepare(`SELECT signature_attachment_id FROM site_confirmations WHERE biz_type = 'INSPECTION' AND biz_id = ? AND signature_attachment_id IS NOT NULL`).all(r.id) as any[]) push(this.attachmentEntry(c.signature_attachment_id, `${folder(36)}/${r.month}/${r.record_no}_签字`));
      const recPhotos = new Set<number>([
        ...parseJson<number[]>(r.photo_ids, []),
        ...r.results.flatMap((x: any) => parseJson<number[]>(x.photo_ids, [])),
      ]);
      for (const pid of recPhotos) push(this.attachmentEntry(pid, `${folder(36)}/${r.month}/${r.record_no}_照片与附件`));
    }
    entries.push({ name: `${folder(36)}/HW-TZ-01 巡查记录.csv`, data: sheet(ledger01, '巡查记录') });
    entries.push({ name: `${folder(36)}/HW-TZ-01 维护记录.csv`, data: sheet(ledger01, '维护记录') });
    entries.push({ name: `${folder(36)}/HW-TZ-01 异常跟踪.csv`, data: sheet(ledger01, '异常跟踪') });
    // 34、35：SPD 核查与截图
    const spd = this.db.prepare(`SELECT * FROM spd_checks WHERE terminal_customer_id = ? AND month BETWEEN ? AND ? ORDER BY month`).all(tid, p.from, p.to) as any[];
    entries.push({ name: `${folder(34)}/日清月结核查.csv`, data: toCsv(['月份', '状态', '日清差异总数', '当日处理数', '月结对账', '核查人', '提交时间'], spd.map((s) => [s.month, s.status === 'SUBMITTED' ? '已提交' : '待填写', s.daily_diff_total, s.daily_diff_same_day, s.monthly_reconciled ? '已完成' : '未完成', this.userName(s.checker_id), fmtTime(s.submitted_at)])) });
    entries.push({ name: `${folder(35)}/预警推送核查.csv`, data: toCsv(['月份', '近效期', '库存下限', '离线/故障'], spd.map((s) => [s.month, s.push_expiry ? '已推送' : '未推送', s.push_low_stock ? '已推送' : '未推送', s.push_offline ? '已推送' : '未推送'])) });
    for (const s of spd) {
      push(this.attachmentEntry(s.monthly_attachment_id, `${folder(34)}/${s.month}`));
      for (const k of ['push_expiry_attachment_id', 'push_low_stock_attachment_id', 'push_offline_attachment_id']) push(this.attachmentEntry(s[k], `${folder(35)}/${s.month}`));
    }
    // 37：应急制度、故障闭环台账
    push(this.attachmentEntry(Number((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'emergency_plan_attachment_id'`).get() as any)?.value) || null, folder(37)));
    entries.push({ name: `${folder(37)}/HW-TZ-02 故障闭环台账.csv`, data: sheet(this.ledgerSheets('hw-tz-02', p, tid), '故障闭环台账') });
    // 38：培训签到 / 实施记录、照片、考核台账
    const ledger03 = this.ledgerSheets('hw-tz-03', p, tid);
    for (const s of ledger03) entries.push({ name: `${folder(38)}/HW-TZ-03 ${s.name}.csv`, data: s.csv });
    for (const t of (this.db.prepare('SELECT * FROM trainings WHERE terminal_customer_id = ?').all(tid) as any[]).filter((t) => this.localMonth(t.start_at) >= p.from && this.localMonth(t.start_at) <= p.to)) {
      entries.push({ name: `${folder(38)}/${t.training_no}.html`, data: this.training.printSignin(t.id) });
      for (const pid of parseJson<number[]>(t.photo_ids, [])) push(this.attachmentEntry(pid, `${folder(38)}/${t.training_no}_现场照片`));
      for (const aid of parseJson<number[]>(t.attachment_ids, [])) push(this.attachmentEntry(aid, `${folder(38)}/${t.training_no}_课件与考核附件`));
      const attRows = this.db.prepare('SELECT name, exam_photo_ids, quiz_answers_json FROM training_attendees WHERE training_id = ? AND void_reason IS NULL').all(t.id) as any[];
      for (const a of attRows) {
        for (const eid of parseJson<number[]>(a.exam_photo_ids, [])) push(this.attachmentEntry(eid, `${folder(38)}/${t.training_no}_实操考核留痕`));
      }
      const quizRows = attRows.filter((a) => a.quiz_answers_json);
      if (quizRows.length > 0) {
        const qCsv = toCsv(
          ['姓名', '总分', '答对题数', '总题数', '结论', '答题明细'],
          quizRows.map((a) => {
            const q = parseJson<any>(a.quiz_answers_json, {});
            const detail = (q.details ?? []).map((d: any, idx: number) => `Q${idx + 1}:${d.correct ? '✓' : '✗'}(${d.chosen_text ?? ''})`).join(' | ');
            return [a.name, q.total_score ?? '', q.correct_count ?? '', q.question_count ?? '', q.passed ? '合格' : '不合格', detail];
          }),
          `${t.training_no} 随堂扫码答题留痕汇总`,
        );
        entries.push({ name: `${folder(38)}/${t.training_no}_随堂考核答卷留痕.csv`, data: qCsv });
      }
    }
    entries.push({ name: `${root}/缺口说明.txt`, data: cells.filter((c) => c.status !== 'OK').map((c) => `${c.item} ${ASSESSMENT_ITEMS.find((i) => i.no === c.item)?.name}【${CELL_STATUS_LABELS[c.status]}】\r\n${c.missing.map((m) => `  - ${m}`).join('\r\n')}`).join('\r\n\r\n') || '全部证据齐全\r\n' });
    return { file_name: `${root}.zip`, buffer: buildZip(entries) };
  }

  // ---------------- 台账（HW-TZ-01～03） ----------------
  ledger(code: string, input: { from?: unknown; to?: unknown; terminal_customer_id?: number | null }) {
    const p = this.period(input);
    const tid = input.terminal_customer_id ? Number(input.terminal_customer_id) : null;
    const sheets = this.ledgerSheets(code, p, tid);
    const title = { 'hw-tz-01': 'HW-TZ-01 智能设备巡查维护计划与记录台账', 'hw-tz-02': 'HW-TZ-02 设备故障处理闭环台账', 'hw-tz-03': 'HW-TZ-03 设备操作培训与考核台账' }[code]!;
    const root = safe(`${title}_${tid ? `${this.terminalName(tid)}_` : ''}${p.from}至${p.to}`);
    return { file_name: `${root}.zip`, buffer: buildZip(sheets.map((s) => ({ name: `${root}/${s.name}.csv`, data: s.csv }))) };
  }

  private deviceRow(deviceId: number) {
    const d = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId) as any;
    const loc = d?.site_location_id ? (this.db.prepare('SELECT * FROM site_locations WHERE id = ?').get(d.site_location_id) as any) : null;
    return { d, loc, category: DEVICE_CATEGORY_LABELS[this.categoryOfProduct(d?.product_model_id)], place: this.locationText(d?.site_location_id) ?? '' };
  }

  ledgerSheets(code: string, p: Period, tid: number | null): Sheet[] {
    const fromDay = `${p.from}-01`;
    const toDay = this.monthEnd(p.to);
    const inPeriod = (iso: string | null | undefined) => {
      const day = this.localDay(iso);
      return day >= fromDay && day <= toDay;
    };
    const head = (form: string, sheet: string) => `${form} ${sheet}（${tid ? `${this.terminalName(tid)}，` : ''}${p.from}～${p.to}，系统导出于 ${fmtTime(this.now())}）`;

    if (code === 'hw-tz-01') {
      const w = this.terminalDevicesWhere(tid);
      const devices = this.db.prepare(`SELECT d.* FROM devices d WHERE d.operation_status IS NOT NULL ${w.sql} ORDER BY d.serial_number`).all(...w.params) as any[];
      const deviceRows = devices.map((d, i) => {
        const { loc, category, place } = this.deviceRow(d.id);
        const t = this.terminalOfDevice(d);
        const prof = this.profile(t);
        return [i + 1, this.terminalName(t), loc?.dept_name ?? '', d.serial_number, category, d.model_name, d.serial_number, place, d.commissioned_at ?? '', OPERATION_STATUS_LABELS[d.operation_status as keyof typeof OPERATION_STATUS_LABELS] ?? d.operation_status,
          loc?.contact_name || prof?.hospital_owner_name || '', mask(loc?.contact_phone || prof?.hospital_owner_phone), '', this.localDay(d.last_seen_at), d.suspend_reason ?? ''];
      });
      const plans = (this.db.prepare(`SELECT * FROM maintenance_plans WHERE plan_date BETWEEN ? AND ? ${tid ? 'AND terminal_customer_id = ?' : ''} ORDER BY plan_date, plan_no`).all(fromDay, toDay, ...(tid ? [tid] : [])) as any[]);
      const planRow = (pl: any, monthly: boolean) => {
        const { d, category, place } = this.deviceRow(pl.device_id);
        const rec = pl.record_id ? (this.db.prepare('SELECT record_no, submitted_at FROM inspection_records WHERE id = ?').get(pl.record_id) as any) : null;
        const base = [pl.plan_no, d?.serial_number, category, this.terminalName(pl.terminal_customer_id), place];
        const tail = [this.userName(pl.engineer_id), '', PLAN_STATUS[pl.status] ?? pl.status, this.localDay(rec?.submitted_at), rec?.record_no ?? '', [pl.cancel_reason, pl.adjust_reason].filter(Boolean).join('；')];
        return monthly ? [...base, pl.period, pl.plan_date, ...tail] : [...base, CHECK_KIND_LABELS[pl.kind as CheckKind], pl.plan_date, CHECK_KIND_LABELS[pl.kind as CheckKind], ...tail];
      };
      const records = this.effectiveRecords({ tid, from: p.from, to: p.to });
      const confirmText = (r: any) => {
        const c = this.db.prepare(`SELECT * FROM site_confirmations WHERE biz_type = 'INSPECTION' AND biz_id = ? AND status = 'CONFIRMED' ORDER BY id DESC LIMIT 1`).get(r.id) as any;
        if (c?.mode === 'NONE') return c.closed_note || '按设置无需院方确认';
        return c ? `${c.signer_name ?? '院方'} ${c.mode === 'SMS' ? '短信确认' : '签字'} ${fmtTime(c.confirmed_at)}` : RECORD_STATUS[r.status] ?? r.status;
      };
      const hasAnyPhoto = (r: any) =>
        parseJson<number[]>(r.photo_ids, []).length > 0 || r.results.some((x: any) => parseJson<number[]>(x.photo_ids, []).length > 0);
      const evidence = (r: any) => `${r.record_no}.html${hasAnyPhoto(r) ? ` / ${r.record_no}_照片与附件` : ''}`;
      const patrolRows = records.filter((r) => r.kind === 'MONTHLY').map((r) => {
        const { category, place } = this.deviceRow(r.device_id);
        const byCol = new Map<string, string[]>();
        for (const it of r.items) {
          const res = r.results.find((x: any) => x.check_item_id === it.id)?.result ?? 'OK';
          const col = PATROL_COLUMNS.find((c) => c.match.test(`${it.item_group ?? ''}${it.name}`))?.label ?? CORE_COLUMN;
          byCol.set(col, [...(byCol.get(col) ?? []), res]);
        }
        const colText = (label: string) => {
          const rs = byCol.get(label);
          if (!rs || rs.every((x) => x === 'NA')) return '不适用';
          return rs.includes('NG') ? '异常' : '正常';
        };
        const ng = this.ngResults(r);
        const d = this.db.prepare('SELECT serial_number FROM devices WHERE id = ?').get(r.device_id) as any;
        return [r.record_no, this.localDay(r.submitted_at), this.terminalName(r.terminal_customer_id), place, d?.serial_number, category, CHECK_KIND_LABELS[r.kind as CheckKind],
          ...PATROL_COLUMNS.slice(0, 4).map((c) => colText(c.label)), colText(CORE_COLUMN), ...PATROL_COLUMNS.slice(4).map((c) => colText(c.label)),
          ng.length ? '异常' : '正常', ng.map((x) => x.description).filter(Boolean).join('；'), ng.map((x) => x.action).filter(Boolean).join('；'), this.userName(r.engineer_id), confirmText(r), evidence(r)];
      });
      const maintRows = records.filter((r) => r.kind !== 'MONTHLY').map((r) => {
        const { category, place } = this.deviceRow(r.device_id);
        const ng = this.ngResults(r);
        const version = r.items.filter((it: any) => /版本/.test(it.name)).map((it: any) => r.results.find((x: any) => x.check_item_id === it.id)?.text_value).filter(Boolean).join('；');
        const d = this.db.prepare('SELECT serial_number FROM devices WHERE id = ?').get(r.device_id) as any;
        return [r.record_no, this.localDay(r.submitted_at), this.terminalName(r.terminal_customer_id), place, d?.serial_number, category, CHECK_KIND_LABELS[r.kind as CheckKind], `${r.items.length} 项`, '',
          ng.map((x) => x.action).filter(Boolean).join('；'), version, '', ng.length ? `${ng.length} 项异常` : '正常', ng.length ? '有异常，已转跟踪' : '正常',
          this.userName(r.engineer_id), confirmText(r), evidence(r), r.kind === 'SENSOR' ? [r.ref_tool_name, r.ref_tool_no, r.ref_tool_cert_no].filter(Boolean).join(' ') : r.note ?? ''];
      });
      const issues = (this.db.prepare(`SELECT * FROM site_issues WHERE status <> 'CANCELLED' ${tid ? 'AND terminal_customer_id = ?' : ''} ORDER BY id`).all(...(tid ? [tid] : [])) as any[]).filter((i) => inPeriod(i.created_at));
      const issueRows = issues.map((i) => {
        const d = i.device_id ? (this.db.prepare('SELECT serial_number FROM devices WHERE id = ?').get(i.device_id) as any) : null;
        const end = i.closed_at ? this.localDay(i.closed_at) : this.today();
        const days = Math.max(0, Math.round((Date.parse(end) - Date.parse(this.localDay(i.created_at))) / 86_400_000));
        return [i.issue_no, i.source_ref ?? i.source, this.localDay(i.created_at), this.terminalName(i.terminal_customer_id), d?.serial_number ?? '', SEVERITY_LABELS[i.severity as keyof typeof SEVERITY_LABELS] ?? i.severity, i.description, i.workaround ?? '',
          this.userName(i.owner_id), i.due_date, this.localDay(i.closed_at), ISSUE_STATUS[i.status] ?? i.status, days, i.verify_result ?? (i.repair_ticket_id ? `维修工单 #${i.repair_ticket_id}` : ''), parseJson<number[]>(i.verify_photo_ids, []).length ? `${i.issue_no}_验证照片` : ''];
      });
      return [
        { name: '设备台账', csv: toCsv(['序号', '项目/医院', '科室', '设备编号', '设备类型', '型号', '序列号', '安装位置', '投用日期', '运行状态', '院内责任人', '联系方式', '手册版本', '最近核对日期', '备注'], deviceRows, head('HW-TZ-01', '设备台账')) },
        { name: '巡查计划', csv: toCsv(['计划编号', '设备编号', '设备类型', '项目/医院', '科室/位置', '计划月份', '计划日期', '执行人', '手工状态', '自动状态', '完成日期', '记录编号', '备注'], plans.filter((x) => x.kind === 'MONTHLY').map((x) => planRow(x, true)), head('HW-TZ-01', '月度巡查计划')) },
        { name: '维护计划', csv: toCsv(['计划编号', '设备编号', '设备类型', '项目/医院', '科室/位置', '维护频次', '计划日期', '维护项目', '执行人', '手工状态', '自动状态', '完成日期', '记录编号', '备注'], plans.filter((x) => x.kind !== 'MONTHLY').map((x) => planRow(x, false)), head('HW-TZ-01', '预防性维护与年度检查计划')) },
        { name: '巡查记录', csv: toCsv(['记录编号', '巡查日期', '项目/医院', '科室/位置', '设备编号', '设备类型', '巡查类别', '外观结构', '电源环境', '网络连接', '标识完整', '核心功能', '门禁/门锁或货位', '温湿度(适用)', '预警记录', '巡查结论', '异常说明', '现场处置', '执行人', '现场确认', '证据路径'], patrolRows, head('HW-TZ-01', '设备巡查记录')) },
        { name: '维护记录', csv: toCsv(['记录编号', '维护日期', '项目/医院', '科室/位置', '设备编号', '设备类型', '维护类别', '维护项目', '维护前状态', '实施措施', '软件/固件版本', '更换部件', '功能验证', '维护结论', '执行人', '现场确认', '证据路径', '备注'], maintRows, head('HW-TZ-01', '设备维护保养记录')) },
        { name: '异常跟踪', csv: toCsv(['异常编号', '来源记录', '发现日期', '项目/医院', '设备编号', '严重程度', '异常说明', '临时措施', '责任人', '要求完成日期', '实际完成日期', '状态', '持续天数', '验证结果', '证据路径'], issueRows, head('HW-TZ-01', '巡查维护异常跟踪')) },
      ];
    }

    if (code === 'hw-tz-02') {
      const now = new Date();
      const tickets = (this.db.prepare(`SELECT * FROM repair_tickets WHERE status_id <> 'CANCELLED' ${tid ? 'AND terminal_customer_id = ?' : ''} ORDER BY id`).all(...(tid ? [tid] : [])) as any[])
        .filter((t) => inPeriod(t.reported_at ?? t.created_at));
      const rows = tickets.map((t) => {
        const s = this.repairOps.slaView(t, now);
        const dev = t.device_id ? this.deviceRow(t.device_id) : (() => { const d = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(t.device_sn) as any; return d ? this.deviceRow(d.id) : null; })();
        const reported = t.reported_at ?? t.created_at;
        const responded = t.responded_at ?? t.accepted_at;
        const confirm = this.db.prepare(`SELECT signer_name FROM site_confirmations WHERE biz_type = 'REPAIR' AND biz_id = ? AND status = 'CONFIRMED' ORDER BY id DESC LIMIT 1`).get(t.id) as any;
        const closed = t.status_id === 'COMPLETED';
        return [t.ticket_no, t.terminal_customer_name || this.terminalName(t.terminal_customer_id), dev?.place ?? '', t.device_sn, dev?.category ?? '', REPAIR_LEVEL_LABELS[(t.level ?? 2) as 1 | 2 | 3],
          fmtTime(reported), fmtTime(t.accepted_at), fmtTime(t.responded_at), hours(reported, responded), s.response.met === true ? '达标' : s.response.met === false ? '超时' : '',
          t.need_onsite == null ? '' : t.need_onsite ? '是' : '否', fmtTime(t.onsite_at), t.need_onsite ? hours(reported, t.onsite_at) : '不适用',
          t.need_onsite ? (s.onsite.met === true ? '达标' : s.onsite.met === false ? '超时' : '') : '不适用',
          t.symptom || t.issue_description || '', '', t.workaround ?? '', CAUSE_LABELS[t.cause_code] ?? t.fault_reason ?? '', t.measure ?? t.solution ?? '', fmtTime(t.recovered_at), fmtTime(t.closed_at ?? t.completed_at),
          closed ? (t.close_mode === 'UNCONFIRMED' ? '已关闭（院方未确认）' : '已关闭') : '处理中', confirm?.signer_name ?? '', t.result_notes ?? ''];
      });
      return [{ name: '故障闭环台账', csv: toCsv(['故障编号', '项目/医院', '科室/位置', '设备编号', '设备类型', '故障级别', '报修时间', '接单时间', '首次有效响应时间', '响应用时(小时)', '2小时响应', '需要到场', '到场时间', '到场用时(小时)', '48小时到场', '故障现象', '影响范围', '临时措施', '原因', '处理措施', '恢复时间', '关闭时间', '闭环状态', '现场确认人', '证据路径/备注'], rows, head('HW-TZ-02', '故障闭环台账')) }];
    }

    if (code === 'hw-tz-03') {
      const trainings = (this.db.prepare(`SELECT * FROM trainings ${tid ? 'WHERE terminal_customer_id = ?' : ''} ORDER BY start_at`).all(...(tid ? [tid] : [])) as any[]).filter((t) => inPeriod(t.start_at));
      const items = this.training.examItems();
      const recRows: unknown[][] = [];
      const signRows: unknown[][] = [];
      const examRows: unknown[][] = [];
      for (const t of trainings) {
        const cats = parseJson<string[]>(t.device_categories, []).map((c) => DEVICE_CATEGORY_LABELS[c as DeviceCategory] ?? c).join('、');
        const attendees = this.db.prepare('SELECT * FROM training_attendees WHERE training_id = ? AND void_reason IS NULL ORDER BY id').all(t.id) as any[];
        const hasTrainFiles = parseJson<number[]>(t.photo_ids, []).length > 0 || parseJson<number[]>(t.attachment_ids, []).length > 0;
        recRows.push([t.training_no, this.localDay(t.start_at), this.terminalName(t.terminal_customer_id), [t.dept_name, t.place].filter(Boolean).join(' / '), cats, t.topic, t.topic, this.userName(t.trainer_id), t.minutes, attendees.length,
          attendees.some((a) => a.is_new) ? '是' : '否', t.material_version ?? '', hasTrainFiles ? `${t.training_no}_照片与附件` : '', '']);
        for (const a of attendees) {
          signRows.push([t.training_no, this.localDay(t.start_at), this.terminalName(t.terminal_customer_id), a.dept_name, a.name, a.post ?? '', mask(a.phone), a.source === 'TRAINER_ADDED' ? '讲师补录' : `扫码 ${fmtTime(a.signed_at).slice(11)}`, a.is_new ? '新进使用者' : '']);
          if (!a.exam_round) continue;
          const roundScores = (round: number) => {
            const out: Record<string, number> = {};
            for (const s of this.db.prepare('SELECT * FROM exam_scores WHERE attendee_id = ? AND exam_round = ? ORDER BY id').all(a.id, round) as any[]) out[s.item_code] = Number(s.score);
            return out;
          };
          const first = roundScores(1);
          const firstTotal = items.reduce((s, it) => s + Number(first[it.code] ?? 0), 0);
          const firstPassed = firstTotal >= 80 && items.filter((it) => it.is_key).every((it) => Number(first[it.code] ?? 0) >= it.full_score * 0.6);
          examRows.push([`${t.training_no}-${a.id}`, this.localDay(a.exam_at), this.terminalName(t.terminal_customer_id), a.dept_name, a.name, cats, this.userName(a.examiner_id),
            ...items.map((it) => first[it.code] ?? ''), firstTotal, firstPassed ? '是' : '否', firstPassed ? '合格' : '不合格',
            a.exam_round > 1 ? this.localDay(a.exam_at) : firstPassed ? '' : a.retest_due ?? '', a.exam_round > 1 ? `${a.exam_total} 分 ${a.exam_passed ? '合格' : '不合格'}` : '', '', '']);
        }
      }
      return [
        { name: '培训记录', csv: toCsv(['培训记录编号', '培训日期', '项目/医院', '科室/地点', '设备类型', '培训主题', '培训内容', '讲师', '时长(分钟)', '参训人数', '含新进使用者', '材料版本', '照片/附件路径', '备注'], recRows, head('HW-TZ-03', '培训实施记录')) },
        { name: '签到表', csv: toCsv(['培训记录编号', '培训日期', '项目/医院', '科室', '姓名', '岗位/角色', '工号/联系方式', '签字', '备注'], signRows, head('HW-TZ-03', '培训签到表')) },
        { name: '操作考核', csv: toCsv(['考核编号', '考核日期', '项目/医院', '科室', '姓名', '设备类型', '考核人', ...items.map((it) => `${it.name}(${it.full_score})`), '总分', '关键项全部通过', '结论', '补训/复考日期', '复考结果', '双方确认', '备注'], examRows, head('HW-TZ-03', '设备独立操作考核')) },
      ];
    }
    throw new FlowError(404, '台账不存在');
  }

  /** 年度运维计划（HW-TZ-04）：由计划规则排出，每月一行 */
  annualPlan(year: number) {
    const rules = this.db.prepare('SELECT * FROM plan_rules WHERE enabled = 1').all() as any[];
    const lead = this.userName(this.deps.opsLeadId());
    const rows: string[][] = [];
    for (let m = 1; m <= 12; m++) {
      const mm = String(m).padStart(2, '0');
      const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
      const kinds = new Set<string>();
      for (const r of rules) {
        for (let d = 1; d <= days; d++) if (ruleGeneratesOn(r.generate_rule, `${year}-${mm}-${String(d).padStart(2, '0')}`)) kinds.add(r.kind);
      }
      const maint = ['QUARTERLY', 'ANNUAL', 'SENSOR'].filter((k) => kinds.has(k)).map((k) => (k === 'SENSOR' ? '试剂柜传感器比对' : CHECK_KIND_LABELS[k as CheckKind]));
      rows.push([`${m}月`, kinds.has('MONTHLY') ? '全部在用设备月度巡查' : '', maint.join('；'), m === 1 ? '年度培训计划编制；关键岗位年度复训' : '新进人员独立操作前培训', m === 12 ? '编制下一年度运维计划；在用设备年度核对' : '', lead]);
    }
    return { year, rows, csv: toCsv(['月份', '巡查', '维护保养/检查', '培训', '升级改造/其他重点工作', '责任人'], rows, `HW-TZ-04 ${year} 年度运维工作计划（由计划规则自动排出）`) };
  }

  // ---------------- 运维月报（HW-TZ-04） ----------------
  monthlyInput(month: string): MonthlyInput {
    const [y, m] = month.split('-').map(Number);
    const quarterEnd = m % 3 === 0;
    const end = this.monthEnd(month);
    const inUse = this.inUseAt(null, month);
    const all = this.effectiveRecords({ from: quarterEnd ? `${y}-${String(m - 2).padStart(2, '0')}` : month, to: month });
    const records = all.filter((r) => r.month === month);
    const now = new Date();
    const inMonth = (iso: string | null | undefined) => this.localMonth(iso) === month;
    const tickets = (this.db.prepare(`SELECT * FROM repair_tickets WHERE status_id <> 'CANCELLED'`).all() as any[]);
    const devId = (t: any) => t.device_id ?? (this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(t.device_sn) as any)?.id ?? 0;
    const since = Date.parse(`${addDays(end, -29)}T00:00:00+08:00`);
    const until = Date.parse(`${end}T23:59:59+08:00`);
    return {
      month,
      quarter_end: quarterEnd,
      in_use_ids: inUse.map((d) => d.id),
      reagent_in_use_ids: inUse.filter((d) => this.categoryOfProduct(d.product_model_id) === 'SJ').map((d) => d.id),
      records: records.map((r) => ({ device_id: r.device_id, kind: r.kind, confirmed: r.status === 'CONFIRMED', complete: this.recordComplete(r) })),
      quarter_records: all.map((r) => ({ device_id: r.device_id, kind: r.kind })),
      issues_due: (this.db.prepare(`SELECT status, closed_at FROM site_issues WHERE status <> 'CANCELLED' AND due_date BETWEEN ? AND ?`).all(`${month}-01`, end) as any[])
        .map((i) => ({ closed: ['DONE', 'TO_REPAIR'].includes(i.status) && this.localDay(i.closed_at) <= end })),
      tickets: tickets.filter((t) => inMonth(t.reported_at ?? t.created_at)).map((t) => {
        const s = this.repairOps.slaView(t, now);
        return { device_id: devId(t), responded: Boolean(t.responded_at ?? t.accepted_at), response_met: s.response.met === true, need_onsite: Boolean(t.need_onsite), onsite_met: s.onsite.met === true };
      }),
      tickets_30d: tickets.filter((t) => t.recovered_at && Date.parse(t.recovered_at) >= since && Date.parse(t.recovered_at) <= until).map((t) => ({ device_id: devId(t), cause_code: t.cause_code ?? null })),
      exams: (this.db.prepare(`SELECT exam_passed, exam_at FROM training_attendees WHERE exam_round > 0 AND void_reason IS NULL`).all() as any[]).filter((a) => inMonth(a.exam_at)).map((a) => ({ passed: Boolean(a.exam_passed) })),
      new_staff: (this.db.prepare('SELECT registered_at, passed_attendee_id FROM new_staff').all() as any[]).filter((s) => inMonth(s.registered_at)).map((s) => ({ passed: Boolean(s.passed_attendee_id) })),
      spd: (this.db.prepare('SELECT * FROM spd_checks WHERE month = ?').all(month) as any[]).map((c) => ({
        daily_total: c.status === 'SUBMITTED' ? c.daily_diff_total : null, daily_same_day: c.status === 'SUBMITTED' ? c.daily_diff_same_day : null,
        monthly_reconciled: c.status === 'SUBMITTED' && Boolean(c.monthly_reconciled), push_all: c.status === 'SUBMITTED' && Boolean(c.push_expiry && c.push_low_stock && c.push_offline),
      })),
      // 返厂免检（WP5）：当月月度巡查、当季季度养护与传感器比对
      exempt: [
        ...this.exemptPlans(['MONTHLY'], `${month}-01`, end),
        ...this.exemptPlans(['QUARTERLY', 'SENSOR'], `${y}-${String(Math.ceil(m / 3) * 3 - 2).padStart(2, '0')}-01`, end),
      ],
    };
  }

  /** 本月完成工作：从工单、验收、培训、巡查养护记录自动列出 */
  private autoWorks(month: string) {
    const inMonth = (iso: string | null | undefined) => this.localMonth(iso) === month;
    const works: Array<Record<string, unknown>> = [];
    for (const t of this.db.prepare(`SELECT * FROM repair_tickets WHERE status_id = 'COMPLETED'`).all() as any[]) {
      if (!inMonth(t.closed_at ?? t.completed_at)) continue;
      works.push({ hospital: t.terminal_customer_name || this.terminalName(t.terminal_customer_id), content: `${t.device_sn ?? ''} ${t.symptom || t.issue_description || ''}，已修复${t.cause_code ? `（${CAUSE_LABELS[t.cause_code] ?? t.cause_code}）` : ''}`.trim(), category: '故障处理', ref_no: t.ticket_no, note: '' });
    }
    for (const a of this.db.prepare(`SELECT * FROM acceptances WHERE status IN ('ACCEPTED', 'CONDITIONAL')`).all() as any[]) {
      if (!inMonth(a.accepted_at)) continue;
      const n = (this.db.prepare('SELECT COUNT(*) AS n FROM acceptance_devices WHERE acceptance_id = ?').get(a.id) as any).n;
      works.push({ hospital: this.terminalName(a.terminal_customer_id), content: `${n} 台设备安装验收${a.status === 'CONDITIONAL' ? '（有条件通过）' : '通过'}`, category: '安装验收', ref_no: a.acceptance_no, note: '' });
    }
    for (const t of this.db.prepare('SELECT * FROM trainings').all() as any[]) {
      if (!inMonth(t.start_at)) continue;
      const c = this.db.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN exam_passed = 1 THEN 1 ELSE 0 END) AS p FROM training_attendees WHERE training_id = ? AND void_reason IS NULL`).get(t.id) as any;
      works.push({ hospital: this.terminalName(t.terminal_customer_id), content: `${t.topic}：${c.n} 人参训，${c.p ?? 0} 人考核合格`, category: '培训', ref_no: t.training_no, note: '' });
    }
    const byHospital = new Map<number, Record<string, number>>();
    for (const r of this.effectiveRecords({ from: month, to: month })) {
      const k = byHospital.get(r.terminal_customer_id) ?? {};
      k[r.kind] = (k[r.kind] ?? 0) + 1;
      byHospital.set(r.terminal_customer_id, k);
    }
    for (const [tid, k] of byHospital) {
      works.push({ hospital: this.terminalName(tid), content: Object.entries(k).map(([kind, n]) => `${CHECK_KIND_LABELS[kind as CheckKind]} ${n} 台`).join('，'), category: '巡查养护', ref_no: '', note: '' });
    }
    return works;
  }

  /** 下月计划：由已生成的计划与补考日期列出（月初生成时下月计划可能尚未生成，按规则补充说明） */
  private autoPlan(month: string) {
    const [y, m] = month.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    const rows = this.db.prepare(`
      SELECT terminal_customer_id, kind, engineer_id, COUNT(*) AS n, MAX(due_date) AS due FROM maintenance_plans
      WHERE status IN ('PENDING', 'OVERDUE') AND substr(plan_date, 1, 7) <= ? GROUP BY terminal_customer_id, kind, engineer_id ORDER BY terminal_customer_id
    `).all(next) as any[];
    const plan = rows.map((r) => ({ hospital: this.terminalName(r.terminal_customer_id), content: `${CHECK_KIND_LABELS[r.kind as CheckKind]} ${r.n} 台`, category: '巡查养护', owner: this.userName(r.engineer_id), due_date: r.due }));
    const annual = this.annualPlan(Number(next.slice(0, 4))).rows[Number(next.slice(5, 7)) - 1];
    if (annual) plan.push({ hospital: '全部', content: [annual[1], annual[2]].filter(Boolean).join('；'), category: '按年度计划', owner: annual[5], due_date: this.monthEnd(next) });
    for (const a of this.db.prepare(`SELECT a.name, a.retest_due, t.terminal_customer_id, t.trainer_id FROM training_attendees a JOIN trainings t ON t.id = a.training_id WHERE a.exam_passed = 0 AND a.void_reason IS NULL AND substr(a.retest_due, 1, 7) = ?`).all(next) as any[]) {
      plan.push({ hospital: this.terminalName(a.terminal_customer_id), content: `${a.name} 补训复考`, category: '培训', owner: this.userName(a.trainer_id), due_date: a.retest_due });
    }
    return plan;
  }

  private reportRow(month: string) {
    return this.db.prepare('SELECT * FROM monthly_reports WHERE month = ?').get(month) as any;
  }

  /** 生成 / 重算草稿：保留人工填写的未达标原因与补充条目 */
  generateMonthly(month: string, now = new Date()) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new FlowError(400, '月份格式为 YYYY-MM');
    const old = this.reportRow(month);
    if (old?.status === 'FINAL') return old;
    const reasons = new Map(parseJson<Metric[] & { reason?: string }[]>(old?.metrics_json, []).map((x: any) => [x.no, x.reason ?? '']));
    const metrics = monthlyMetrics(this.monthlyInput(month)).map((x) => ({ ...x, reason: reasons.get(x.no) ?? '' }));
    const manualWorks = parseJson<any[]>(old?.works_json, []).filter((w) => w.manual);
    const manualPlan = parseJson<any[]>(old?.plan_json, []).filter((w) => w.manual);
    const works = [...this.autoWorks(month), ...manualWorks];
    const plan = [...this.autoPlan(month), ...manualPlan];
    this.db.prepare(`
      INSERT INTO monthly_reports (month, metrics_json, works_json, plan_json, status, generated_at) VALUES (?, ?, ?, ?, 'DRAFT', ?)
      ON CONFLICT(month) DO UPDATE SET metrics_json = excluded.metrics_json, works_json = excluded.works_json, plan_json = excluded.plan_json, generated_at = excluded.generated_at
    `).run(month, JSON.stringify(metrics), JSON.stringify(works), JSON.stringify(plan), now.toISOString());
    return this.reportRow(month);
  }

  getMonthly(month: string) {
    const r = this.reportRow(month) ?? this.generateMonthly(month);
    return {
      ...r, metrics: parseJson<any[]>(r.metrics_json, []), works: parseJson<any[]>(r.works_json, []), plan: parseJson<any[]>(r.plan_json, []),
      metrics_json: undefined, works_json: undefined, plan_json: undefined,
      updated_by_name: this.userName(r.updated_by), finalized_by_name: this.userName(r.finalized_by),
    };
  }

  listMonthly() {
    return (this.db.prepare('SELECT month, status, generated_at, finalized_at, finalized_by FROM monthly_reports ORDER BY month DESC LIMIT 36').all() as any[]).map((r) => ({ ...r, finalized_by_name: this.userName(r.finalized_by) }));
  }

  private isDeptHead() {
    const me = this.me();
    return me.id === 0 || me.roles.includes('ADMIN') || me.roles.includes('DEPT_HEAD');
  }

  /** 编辑：未达标原因、补充完成工作与下月计划（自动条目不可删，可加备注） */
  updateMonthly(month: string, input: { reasons?: Record<string, string>; works?: any[]; plan?: any[]; notes?: string }) {
    const r = this.reportRow(month) ?? this.generateMonthly(month);
    if (r.status === 'FINAL') throw new FlowError(409, '月报已定稿，请先撤回定稿');
    if (!this.isOpsLead() && !this.isDeptHead()) throw new FlowError(403, '只有运维负责人或部门负责人可以编辑月报');
    const metrics = parseJson<any[]>(r.metrics_json, []).map((x) => (input.reasons && input.reasons[x.no] !== undefined ? { ...x, reason: String(input.reasons[x.no] ?? '') } : x));
    const clean = (list: any[] | undefined, old: any[], fields: string[]) => {
      if (!list) return old;
      const auto = old.filter((w) => !w.manual);
      const notes = new Map(list.filter((w) => !w.manual && w.key != null).map((w) => [Number(w.key), String(w.note ?? '')]));
      const manual = list.filter((w) => w.manual).map((w) => {
        const out: Record<string, unknown> = { manual: true };
        for (const f of fields) out[f] = w[f] == null ? '' : String(w[f]).slice(0, 500);
        if (!String(out.content ?? '').trim()) throw new FlowError(400, '补充条目须填写内容');
        return out;
      });
      return [...auto.map((w, i) => (notes.has(i) ? { ...w, note: notes.get(i) } : w)), ...manual];
    };
    const works = clean(input.works, parseJson<any[]>(r.works_json, []), ['hospital', 'content', 'category', 'ref_no', 'note']);
    const plan = clean(input.plan, parseJson<any[]>(r.plan_json, []), ['hospital', 'content', 'category', 'owner', 'due_date']);
    this.db.prepare('UPDATE monthly_reports SET metrics_json = ?, works_json = ?, plan_json = ?, notes = COALESCE(?, notes), updated_by = ?, updated_at = ? WHERE month = ?')
      .run(JSON.stringify(metrics), JSON.stringify(works), JSON.stringify(plan), input.notes ?? null, this.actor().id, this.now(), month);
    return this.getMonthly(month);
  }

  /** 定稿：部门负责人；未达标指标须填写原因 */
  finalizeMonthly(month: string) {
    if (!this.isDeptHead()) throw new FlowError(403, '只有部门负责人可以定稿');
    const r = this.reportRow(month);
    if (!r) throw new FlowError(404, '月报不存在');
    if (r.status === 'FINAL') throw new FlowError(409, '月报已定稿');
    const missing = parseJson<any[]>(r.metrics_json, []).filter((x) => x.value != null && x.value < (x.target === '≥95%' ? 0.95 : x.target === '100%' ? 1 : 0) && !String(x.reason ?? '').trim());
    if (missing.length) throw new FlowError(400, `请填写未达标原因：${missing.map((x) => x.name).join('、')}`);
    this.db.prepare(`UPDATE monthly_reports SET status = 'FINAL', finalized_by = ?, finalized_at = ? WHERE month = ?`).run(this.actor().id, this.now(), month);
    return this.getMonthly(month);
  }

  /** 撤回定稿（发现数据有误）：部门负责人，原因必填，留痕 */
  reopenMonthly(month: string, reason: string) {
    if (!this.isDeptHead()) throw new FlowError(403, '只有部门负责人可以撤回定稿');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写撤回原因');
    const r = this.reportRow(month);
    if (r?.status !== 'FINAL') throw new FlowError(409, '月报未定稿');
    const notes = `${r.notes ? `${r.notes}\n` : ''}[${fmtTime(this.now())} ${this.actor().name} 撤回定稿：${String(reason).trim()}]`;
    this.db.prepare(`UPDATE monthly_reports SET status = 'DRAFT', finalized_by = NULL, finalized_at = NULL, notes = ? WHERE month = ?`).run(notes, month);
    return this.getMonthly(month);
  }

  /** HW-TZ-04 打印版 */
  printMonthly(month: string) {
    const r = this.getMonthly(month);
    const [y, m] = month.split('-').map(Number);
    const next = m === 12 ? 1 : m + 1;
    const tr = (cells: unknown[]) => `<tr>${cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>运维月报 ${month}</title><style>body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;font-size:12px;margin:16px}table{border-collapse:collapse;width:100%;margin-bottom:12px}td,th{border:1px solid #333;padding:4px 6px}h2{text-align:center}@media print{button{display:none}}</style></head><body>
      <div>表单编号：HW-TZ-04${r.status === 'FINAL' ? '' : '　【草稿】'}</div><h2>${m} 月运维工作总结及 ${next} 月工作计划（${y}）</h2>
      <h3>一、本月运维指标</h3><table><tr><th>序号</th><th>指标</th><th>目标值</th><th>本月实际</th><th>分子 / 分母</th><th>未达标原因及措施</th></tr>
      ${r.metrics.map((x: any) => tr([x.no, x.name, x.target, x.display, x.denominator == null ? (x.numerator ?? '') : `${x.numerator ?? 0} / ${x.denominator}`, x.reason ?? ''])).join('')}</table>
      <h3>二、本月运维工作完成情况</h3><table><tr><th>序号</th><th>医院/项目</th><th>工作完成情况</th><th>工作类别</th><th>关联记录编号</th><th>备注</th></tr>
      ${r.works.length ? r.works.map((w: any, i: number) => tr([i + 1, w.hospital, w.content, w.category, w.ref_no, w.note])).join('') : tr(['', '无', '', '', '', ''])}</table>
      <h3>三、下月工作计划</h3><table><tr><th>序号</th><th>医院/项目</th><th>计划工作内容</th><th>工作类别</th><th>责任人</th><th>计划完成日期</th></tr>
      ${r.plan.length ? r.plan.map((w: any, i: number) => tr([i + 1, w.hospital, w.content, w.category, w.owner, w.due_date])).join('') : tr(['', '无', '', '', '', ''])}</table>
      ${r.notes ? `<p>备注：${esc(r.notes).replace(/\n/g, '<br>')}</p>` : ''}
      <p>编制：${esc(r.updated_by_name || '系统生成')}　　审核：${esc(r.finalized_by_name || '')}　　日期：${esc(this.localDay(r.finalized_at ?? r.generated_at))}</p>
      <button onclick="window.print()">打印 / 存为 PDF</button></body></html>`;
  }
}
