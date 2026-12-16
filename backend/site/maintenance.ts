// --------------------------------------------
// 巡查养护（S6 需求 5、6、7、9）：检查项、计划规则、计划自动生成、扫码执行与提交、找不到设备、
// 更正与作废（追加式）、打印版式；异常跟踪
// --------------------------------------------
import {
  atFactoryNow,
  awayForRepairOn,
  batchSkipReason,
  canExecutePlan,
  CHECK_KIND_LABELS,
  defaultIssueDue,
  DEPOT_EXEMPT_REASON,
  depotWindowOf,
  ENTRY_MODE_LABELS,
  INSPECTION_CONFIRM_MODE_LABELS,
  isMyPlan,
  NO_CONFIRM_NOTE,
  normalizeBatchIds,
  NOT_EXECUTOR_MESSAGE,
  OPERATION_STATUS_LABELS,
  overduePlanStatus,
  parseInspectionConfirmMode,
  planEligibility,
  evaluateCheckItem,
  generateDateInPeriod,
  periodKey,
  PLANNABLE_STATUSES,
  RECORD_PREFIX,
  resolveDueDate,
  SEVERITY_LABELS,
  validateCheckResults,
  validatePlanRule,
  validateSopGuide,
  type CheckKind,
  type CheckResultInput,
  type DepotWindow,
  type DeviceCategory,
  type InspectionConfirmMode,
  type OperationStatus,
  type PlanActor,
  type Severity,
  type SopGuide,
} from '../../shared/domain/siteOps';
import { CHECK_ITEM_SEEDS, SOP_GUIDE_SEEDS } from '../../shared/domain/siteSeeds';
import { attachmentKindLabel } from '../../shared/domain/attachments';
import { parseScanText } from '../../shared/domain/deviceCode';
import { addDays } from '../../shared/domain/paymentTerms';
import { isWorkday, localDate } from '../../shared/domain/workCalendar';
import { FlowError } from '../flow/common';
import { parseJson, SiteCore } from './core';
import { insertSeedCheckItems } from './schema';
import type { SiteConfirmService } from './confirm';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** 表单编号：月度巡查按类别对应 HW-BD-01～04，季度 / 年度 / 专项 HW-BD-05，传感器比对 HW-BD-08 */
const FORM_OF = (kind: CheckKind, category: string) =>
  kind === 'MONTHLY' ? ({ GZ: 'HW-BD-01', GW: 'HW-BD-02', DW: 'HW-BD-02', HJ: 'HW-BD-03', SJ: 'HW-BD-04' } as Record<string, string>)[category] ?? 'HW-BD-01' : kind === 'SENSOR' ? 'HW-BD-08' : 'HW-BD-05';

export class MaintenanceService extends SiteCore {
  confirm!: SiteConfirmService;

  // ==========================================================
  // 检查项、计划规则
  // ==========================================================
  listCheckItems(filter: { device_category?: string | null; kind?: string | null; all?: boolean }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.device_category) {
      where.push('device_category = ?');
      params.push(filter.device_category);
    }
    if (filter.kind) {
      where.push('kind = ?');
      params.push(filter.kind);
    }
    if (!filter.all) where.push('enabled = 1');
    return this.db.prepare(`SELECT * FROM check_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY device_category, kind, seq, id`).all(...params);
  }

  /** 新增或修改检查项：只影响之后开始的记录（已开始的记录保存了副本） */
  saveCheckItem(id: number | null, input: Record<string, any>) {
    if (!input.name || !String(input.name).trim()) throw new FlowError(400, '请填写检查项目');
    if (!['OK_NG', 'NUMBER', 'TEXT'].includes(String(input.result_type ?? 'OK_NG'))) throw new FlowError(400, '结果类型不合法');
    if (input.range_min != null && input.range_max != null && input.range_min !== '' && input.range_max !== '' && Number(input.range_min) > Number(input.range_max)) throw new FlowError(400, '合格范围下限不能大于上限');
    const has = (v: unknown) => v != null && v !== '';
    if (input.result_type === 'NUMBER' && !has(input.range_min) && !has(input.range_max)) throw new FlowError(400, '数值项请填写合格范围');
    const vals = [
      input.item_group ?? null, String(input.name).trim(), input.standard ?? null, input.abnormal_guide ?? null, input.evidence_hint ?? null,
      input.code ?? null, input.is_key ? 1 : 0, input.result_type ?? 'OK_NG',
      input.unit ?? null, input.range_min === '' || input.range_min == null ? null : Number(input.range_min), input.range_max === '' || input.range_max == null ? null : Number(input.range_max), input.basis ?? null,
    ];
    if (id) {
      const r = this.db.prepare(`UPDATE check_items SET item_group = ?, name = ?, standard = ?, abnormal_guide = ?, evidence_hint = ?, code = ?, is_key = ?, result_type = ?, unit = ?, range_min = ?, range_max = ?, basis = ?, enabled = COALESCE(?, enabled), seq = COALESCE(?, seq) WHERE id = ?`)
        .run(...vals, input.enabled === undefined ? null : input.enabled ? 1 : 0, input.seq ?? null, id);
      if (r.changes === 0) throw new FlowError(404, '检查项不存在');
      return this.db.prepare('SELECT * FROM check_items WHERE id = ?').get(id);
    }
    if (!input.device_category || !Object.keys(CHECK_KIND_LABELS).includes(String(input.kind))) throw new FlowError(400, '请选择设备类别与检查类别');
    const seq = Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM check_items WHERE device_category = ? AND kind = ?').get(input.device_category, input.kind) as any).s);
    const newId = Number(this.db.prepare(`INSERT INTO check_items (device_category, kind, seq, item_group, name, standard, abnormal_guide, evidence_hint, code, is_key, result_type, unit, range_min, range_max, basis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.device_category, input.kind, seq, ...vals).lastInsertRowid);
    return this.db.prepare('SELECT * FROM check_items WHERE id = ?').get(newId);
  }

  // ---------------- 模板级 SOP 作业指导卡 ----------------
  private formatSopRow(row: any): SopGuide | null {
    if (!row) return null;
    const att = row.attachment_id
      ? (this.db.prepare('SELECT file_name FROM attachments WHERE id = ? AND deleted_at IS NULL').get(row.attachment_id) as any)
      : null;
    return {
      device_category: row.device_category as DeviceCategory,
      kind: row.kind as CheckKind,
      sop_code: row.sop_code,
      title: row.title,
      version: row.version || 'V1.0',
      prep_notes: row.prep_notes ?? null,
      steps: parseJson<string[]>(row.steps_json, []),
      attachment_id: att ? Number(row.attachment_id) : null,
      attachment_name: att?.file_name ?? null,
      updated_at: row.updated_at ?? null,
    };
  }

  getSopGuide(category: string, kind: string): SopGuide | null {
    const row = (this.db.prepare('SELECT * FROM sop_guides WHERE device_category = ? AND kind = ?').get(category, kind) as any)
      ?? (category !== 'OTHER' ? (this.db.prepare(`SELECT * FROM sop_guides WHERE device_category = 'OTHER' AND kind = ?`).get(kind) as any) : null);
    return this.formatSopRow(row);
  }

  listSopGuides(filter: { device_category?: string | null; kind?: string | null } = {}): SopGuide[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.device_category) { where.push('device_category = ?'); params.push(filter.device_category); }
    if (filter.kind) { where.push('kind = ?'); params.push(filter.kind); }
    const rows = this.db.prepare(`SELECT * FROM sop_guides ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY device_category, kind`).all(...params) as any[];
    return rows.map((r) => this.formatSopRow(r)!).filter(Boolean);
  }

  saveSopGuide(input: Record<string, any>): SopGuide {
    const { steps, violations } = validateSopGuide(input);
    if (violations.length) throw new FlowError(400, violations[0].message, violations);
    const attId = input.attachment_id === '' || input.attachment_id == null ? null : Number(input.attachment_id);
    if (attId != null && !this.db.prepare('SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL').get(attId)) {
      throw new FlowError(400, 'SOP 附件不存在');
    }
    const cat = String(input.device_category);
    const kind = String(input.kind);
    this.db.prepare(`
      INSERT INTO sop_guides (device_category, kind, sop_code, title, version, prep_notes, steps_json, attachment_id, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (device_category, kind) DO UPDATE SET
        sop_code = excluded.sop_code, title = excluded.title, version = excluded.version,
        prep_notes = excluded.prep_notes, steps_json = excluded.steps_json, attachment_id = excluded.attachment_id,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(
      cat, kind, String(input.sop_code).trim(), String(input.title).trim(),
      String(input.version ?? 'V1.0').trim() || 'V1.0',
      input.prep_notes ? String(input.prep_notes).trim() : null,
      JSON.stringify(steps), attId, this.actor().id, this.now(),
    );
    return this.getSopGuide(cat, kind)!;
  }

  /** 将指定 设备类别 × 检查类别 恢复为系统精简标准预置项与 SOP（不影响已生成的巡查记录快照） */
  resetCheckItemsToPreset(category: string, kind: string) {
    const seedItems = CHECK_ITEM_SEEDS[kind as CheckKind]?.[category as DeviceCategory];
    if (!seedItems || seedItems.length === 0) {
      throw new FlowError(400, `“${category} · ${CHECK_KIND_LABELS[kind as CheckKind] ?? kind}”没有预置标准模板`);
    }
    const seedSop = SOP_GUIDE_SEEDS.find((g) => g.device_category === category && g.kind === kind);
    this.tx(() => {
      this.db.prepare('DELETE FROM check_items WHERE device_category = ? AND kind = ?').run(category, kind);
      insertSeedCheckItems(this.db, { device_category: category, kind });
      if (seedSop) {
        const existing = this.db.prepare('SELECT attachment_id FROM sop_guides WHERE device_category = ? AND kind = ?').get(category, kind) as any;
        this.db.prepare(`
          INSERT INTO sop_guides (device_category, kind, sop_code, title, version, prep_notes, steps_json, attachment_id, updated_by, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (device_category, kind) DO UPDATE SET
            sop_code = excluded.sop_code, title = excluded.title, version = excluded.version,
            prep_notes = excluded.prep_notes, steps_json = excluded.steps_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        `).run(category, kind, seedSop.sop_code, seedSop.title, seedSop.version, seedSop.prep_notes, JSON.stringify(seedSop.steps), existing?.attachment_id ?? null, this.actor().id, this.now());
      }
    });
    return {
      items: this.listCheckItems({ device_category: category, kind, all: true }),
      sop: this.getSopGuide(category, kind),
    };
  }

  listPlanRules() {
    return this.db.prepare('SELECT * FROM plan_rules ORDER BY kind, device_category').all();
  }

  savePlanRules(rules: any[]) {
    if (!Array.isArray(rules)) throw new FlowError(400, '规则格式不正确');
    for (const r of rules) {
      const v = validatePlanRule(r);
      if (v.length) throw new FlowError(400, `${r.device_category ?? ''} ${CHECK_KIND_LABELS[r.kind as CheckKind] ?? r.kind}：${v[0].message}`, v);
    }
    this.tx(() => {
      for (const r of rules) {
        this.db.prepare(`
          INSERT INTO plan_rules (device_category, kind, frequency, generate_rule, due_rule, enabled) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (device_category, kind) DO UPDATE SET frequency = excluded.frequency, generate_rule = excluded.generate_rule, due_rule = excluded.due_rule, enabled = excluded.enabled
        `).run(r.device_category, r.kind, r.frequency, r.generate_rule, r.due_rule, r.enabled === false ? 0 : 1);
      }
    });
    return this.listPlanRules();
  }

  // ==========================================================
  // 返厂维修期间（WP5）
  // ==========================================================
  /** 各设备（按序列号）的返厂维修期间：返厂方式、未取消的维修工单（规则见 shared/domain/siteOps.ts depotWindowOf） */
  depotWindowMap(serials?: string[]): Map<string, DepotWindow[]> {
    const cal = this.deps.calendar();
    const day = (v: string | null | undefined) => (!v ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : localDate(Date.parse(String(v)), cal));
    // 设备很多时不按序列号过滤，一次读出全部返厂工单（避免 SQL 参数过多）
    const list = serials && serials.length <= 500 ? Array.from(new Set(serials)) : null;
    if (list && list.length === 0) return new Map();
    const rows = this.db.prepare(`
      SELECT device_sn, repair_mode, status_id, depot_pickup_at, depot_destination, reported_at, created_at, closed_at, completed_at FROM repair_tickets
      WHERE COALESCE(repair_mode, 'DEPOT') = 'DEPOT' AND COALESCE(status_id, '') <> 'CANCELLED' ${list ? `AND device_sn IN (${list.map(() => '?').join(',')})` : ''}
    `).all(...(list ?? [])) as any[];
    const map = new Map<string, DepotWindow[]>();
    for (const t of rows) {
      const w = depotWindowOf({ ...t, reported_day: day(t.reported_at) ?? day(t.created_at) ?? this.today(), closed_day: day(t.closed_at ?? t.completed_at) });
      if (w) map.set(t.device_sn, [...(map.get(t.device_sn) ?? []), w]);
    }
    return map;
  }

  // ==========================================================
  // 计划生成（Property 1）
  // ==========================================================
  /**
   * 生成计划：对每条启用的规则，若今天落在本周期“生成日 ～ 截止日”之间，为该周期生成日之前已进入试运行 / 在用的设备
   * 按 (设备, 类别, 周期) 唯一插入；停机后再启动会补生成。执行人驻场优先：运维档案的驻场人员（第一位在职的）→
   * 默认运维工程师 → 运维负责人（该院既没有驻场也没有默认工程师时提醒运维负责人补档案）。
   * 返厂维修中的设备（WP5）不派计划：本周期记一条“返厂免检”计划留痕，送回后下一周期照常生成。
   */
  generatePlans(now = new Date()) {
    const today = localDate(now.getTime(), this.deps.calendar());
    const cal = this.deps.calendar();
    const rules = this.db.prepare('SELECT * FROM plan_rules WHERE enabled = 1').all() as any[];
    const devices = this.db.prepare(`SELECT d.*, p.device_category FROM devices d JOIN products p ON p.id = d.product_model_id WHERE d.operation_status IN (${PLANNABLE_STATUSES.map(() => '?').join(',')})`).all(...PLANNABLE_STATUSES) as any[];
    const away = this.depotWindowMap(devices.map((d) => d.serial_number));
    let created = 0;
    let exempted = 0;
    const missingExecutor = new Set<number>();
    this.tx(() => {
      for (const d of devices) {
        const status = planEligibility(d.operation_status, atFactoryNow(d.status_id, away.get(d.serial_number) ?? [], today));
        if (!status) continue;
        const cat = d.device_category || 'OTHER';
        // 投用日期是本地日期；试运行开始是 UTC 时间戳，换成本地日期再比
        const since = d.commissioned_at ? String(d.commissioned_at).slice(0, 10) : d.trial_started_at ? localDate(Date.parse(d.trial_started_at), cal) : '';
        const terminal = this.terminalOfDevice(d);
        for (const kind of Object.keys(CHECK_KIND_LABELS) as CheckKind[]) {
          if (kind === 'SPECIAL') continue;
          const rule = rules.find((r) => r.kind === kind && r.device_category === cat) ?? rules.find((r) => r.kind === kind && r.device_category === 'ALL');
          if (!rule) continue;
          const gen = generateDateInPeriod(rule.generate_rule, today);
          if (!gen || gen > today) continue;
          const due = resolveDueDate(rule.due_rule, gen, cal);
          if (today > due) continue;
          // 生成日当天及之后才进入试运行 / 在用的设备，从下一周期开始
          if (!since || since >= gen) continue;
          const period = periodKey(rule.frequency, gen);
          if (this.db.prepare('SELECT 1 FROM maintenance_plans WHERE device_id = ? AND kind = ? AND period = ?').get(d.id, kind, period)) continue;
          const { executor: engineer, source } = this.planExecutorOf(terminal);
          if (status === 'PENDING' && source === 'OPS_LEAD' && terminal) missingExecutor.add(terminal);
          const no = this.planNo(gen);
          this.db.prepare(`INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, cancel_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(no, d.id, terminal, kind, period, gen, due, engineer, status, status === 'EXEMPT' ? DEPOT_EXEMPT_REASON : null, now.toISOString());
          if (status === 'EXEMPT') exempted++;
          else created++;
        }
      }
      for (const t of missingExecutor) {
        this.emit('SITE_PROFILE_INCOMPLETE', { bizType: 'SITE_PROFILE', bizId: t, receivers: this.deps.siteManagerIds(), payload: { terminal_customer_id: t, terminal_customer_name: this.terminalName(t), gaps: ['驻场人员或默认运维工程师'], dedupe_key: `SITE_PROFILE_INCOMPLETE:${t}:${today}` } });
      }
    });
    return { created, exempted };
  }

  private planNo(date: string) {
    const head = `JH-${date.slice(0, 7).replace('-', '')}-`;
    const last = this.db.prepare(`SELECT plan_no FROM maintenance_plans WHERE plan_no LIKE ? ORDER BY plan_no DESC LIMIT 1`).get(`${head}%`) as any;
    return `${head}${String(last ? Number(String(last.plan_no).slice(head.length)) + 1 : 1).padStart(4, '0')}`;
  }

  /**
   * 计划列表。mine：我的计划 = 派给我的，加上我驻场医院的（isMyPlan；手机“我的计划”、我的待办同一口径）
   */
  listPlans(filter: { engineer_id?: number | null; status?: string | null; terminal_customer_id?: number | null; kind?: string | null; mine?: boolean }) {
    const where: string[] = [];
    const params: unknown[] = [];
    const actor = filter.mine ? this.planActor() : null;
    if (actor) {
      where.push(`(p.engineer_id = ?${actor.staffTerminalIds.length ? ` OR p.terminal_customer_id IN (${actor.staffTerminalIds.map(() => '?').join(',')})` : ''})`);
      params.push(actor.id, ...actor.staffTerminalIds);
    } else if (filter.engineer_id) {
      where.push('p.engineer_id = ?');
      params.push(filter.engineer_id);
    }
    if (filter.status === 'OPEN') where.push(`p.status IN ('PENDING', 'OVERDUE')`);
    else if (filter.status) {
      where.push('p.status = ?');
      params.push(filter.status);
    }
    if (filter.terminal_customer_id) {
      where.push('p.terminal_customer_id = ?');
      params.push(filter.terminal_customer_id);
    }
    if (filter.kind) {
      where.push('p.kind = ?');
      params.push(filter.kind);
    }
    return (this.db.prepare(`
      SELECT p.*, d.serial_number AS device_sn, d.model_name, d.site_location_id, d.status_id AS device_status_id, c.name AS terminal_customer_name
      FROM maintenance_plans p JOIN devices d ON d.id = p.device_id LEFT JOIN companies c ON c.id = p.terminal_customer_id AND c.type_code = 'TERMINAL_CUSTOMER'
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.due_date, p.id LIMIT 1000
    `).all(...params) as any[])
      .filter((p) => !actor || isMyPlan(p, actor))
      .map((p) => ({ ...p, location: this.locationText(p.site_location_id), kind_label: CHECK_KIND_LABELS[p.kind as CheckKind], engineer_name: this.userName(p.engineer_id) }));
  }

  private plan(id: number) {
    const p = this.db.prepare('SELECT * FROM maintenance_plans WHERE id = ?').get(id) as any;
    if (!p) throw new FlowError(404, '计划不存在');
    return p;
  }

  /** 改派、调整日期：与执行同一规则（执行人、本院驻场、运维负责人） */
  private assertPlanEditor(p: any, actor: PlanActor = this.planActor()) {
    if (!canExecutePlan(p, actor)) throw new FlowError(403, '只有执行人、本院驻场或运维负责人可以调整计划');
  }

  reassignPlan(id: number, toUserId: number, reason: string, opts: { silent?: boolean; actor?: PlanActor } = {}) {
    const p = this.plan(id);
    this.assertPlanEditor(p, opts.actor);
    if (!['PENDING', 'OVERDUE'].includes(p.status)) throw new FlowError(409, '计划已完成或已取消');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写改派原因');
    if (!this.db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(Number(toUserId))) throw new FlowError(400, '执行人需为在职用户');
    this.db.prepare('UPDATE maintenance_plans SET engineer_id = ?, adjust_reason = ? WHERE id = ?').run(Number(toUserId), `改派：${String(reason).trim()}`, id);
    if (!opts.silent) this.emit('PLAN_ASSIGNED', { bizType: 'MAINTENANCE_PLAN', bizId: id, receivers: [Number(toUserId)], payload: { plan_id: id, plan_no: p.plan_no, kind: p.kind, due_date: p.due_date, reason } });
    return this.plan(id);
  }

  adjustPlan(id: number, input: { plan_date?: string; due_date?: string; reason?: string }, actor?: PlanActor) {
    const p = this.plan(id);
    this.assertPlanEditor(p, actor);
    if (!['PENDING', 'OVERDUE'].includes(p.status)) throw new FlowError(409, '计划已完成或已取消');
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写调整原因');
    const planDate = input.plan_date || p.plan_date;
    const due = input.due_date || p.due_date;
    if (due < planDate) throw new FlowError(400, '截止日不能早于计划日');
    this.db.prepare(`UPDATE maintenance_plans SET plan_date = ?, due_date = ?, adjust_reason = ?, status = CASE WHEN ? >= ? THEN 'PENDING' ELSE status END, warned_at = NULL WHERE id = ?`)
      .run(planDate, due, `调整：${String(input.reason).trim()}`, due, this.today(), id);
    return this.plan(id);
  }

  /** 计划摘要（批量结果里列出跳过的计划） */
  private planBrief(planId: number) {
    const p = this.db.prepare('SELECT * FROM maintenance_plans WHERE id = ?').get(planId) as any;
    const d = p ? (this.db.prepare('SELECT serial_number, model_name FROM devices WHERE id = ?').get(p.device_id) as any) : null;
    return {
      plan_id: planId, plan_no: p?.plan_no ?? null, device_sn: d?.serial_number ?? null, device: `${d?.model_name ?? ''} ${d?.serial_number ?? ''}`.trim(),
      kind: p?.kind ?? null, kind_label: p ? CHECK_KIND_LABELS[p.kind as CheckKind] : null,
      terminal_customer_id: p?.terminal_customer_id ?? null, terminal_customer_name: p ? this.terminalName(p.terminal_customer_id) : '',
    };
  }

  /**
   * 批量改派（WP2）：逐条用单条改派的规则；不能改派的列出原因，其余照常改派（同一事务）。
   * 新执行人只收到一条汇总提醒。
   */
  batchReassign(input: { plan_ids?: unknown; to_user_id?: unknown; reason?: string }) {
    const { ids, error } = normalizeBatchIds(input.plan_ids);
    if (error) throw new FlowError(400, error);
    const reason = String(input.reason ?? '').trim();
    if (!reason) throw new FlowError(400, '请填写改派原因');
    const to = Number(input.to_user_id);
    if (!to || !this.db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(to)) throw new FlowError(400, '执行人需为在职用户');
    const updated: number[] = [];
    const skipped: Array<ReturnType<MaintenanceService['planBrief']> & { reason: string }> = [];
    const actor = this.planActor();
    this.tx(() => {
      for (const id of ids) {
        try {
          this.reassignPlan(id, to, reason, { silent: true, actor });
          updated.push(id);
        } catch (e) {
          if (!(e instanceof FlowError)) throw e;
          skipped.push({ ...this.planBrief(id), reason: e.message });
        }
      }
      if (updated.length) {
        const rows = this.db.prepare(`SELECT plan_no, due_date FROM maintenance_plans WHERE id IN (${updated.map(() => '?').join(',')}) ORDER BY due_date, id`).all(...updated) as any[];
        this.emit('PLAN_ASSIGNED', {
          bizType: 'MAINTENANCE_PLAN', bizId: updated[0], receivers: [to],
          payload: { plan_id: updated[0], plan_ids: updated, count: updated.length, plan_no: updated.length > 1 ? `${rows[0].plan_no} 等 ${updated.length} 项` : rows[0].plan_no, due_date: rows[0].due_date, reason },
        });
      }
    });
    return { updated, skipped };
  }

  /** 批量调整截止日（WP2）：逐条用单条调整的规则；计划日晚于新截止日时一并提前到截止日 */
  batchAdjust(input: { plan_ids?: unknown; due_date?: string; reason?: string }) {
    const { ids, error } = normalizeBatchIds(input.plan_ids);
    if (error) throw new FlowError(400, error);
    const due = String(input.due_date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new FlowError(400, '请选择新的截止日');
    const reason = String(input.reason ?? '').trim();
    if (!reason) throw new FlowError(400, '请填写调整原因');
    const updated: number[] = [];
    const skipped: Array<ReturnType<MaintenanceService['planBrief']> & { reason: string }> = [];
    const actor = this.planActor();
    this.tx(() => {
      for (const id of ids) {
        try {
          const p = this.plan(id);
          this.adjustPlan(id, { due_date: due, plan_date: p.plan_date > due ? due : undefined, reason }, actor);
          updated.push(id);
        } catch (e) {
          if (!(e instanceof FlowError)) throw e;
          skipped.push({ ...this.planBrief(id), reason: e.message });
        }
      }
    });
    return { updated, skipped };
  }
  createSpecialPlan(deviceId: number, input: { reason?: string; due_date?: string }) {
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写专项检查原因');
    const d = this.device(deviceId);
    const terminal = this.terminalOfDevice(d);
    const today = this.today();
    const period = `${today}-${Date.now()}`;
    const id = Number(this.db.prepare(`INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, adjust_reason, created_at) VALUES (?, ?, ?, 'SPECIAL', ?, ?, ?, ?, 'PENDING', ?, ?)`)
      .run(this.planNo(today), deviceId, terminal, period, today, input.due_date || addDays(today, 7), this.planExecutorOf(terminal).executor, `专项：${String(input.reason).trim()}`, this.now()).lastInsertRowid);
    return this.plan(id);
  }

  // ==========================================================
  // 巡查养护记录
  // ==========================================================
  private snapshotItems(category: string, kind: CheckKind) {
    let items = this.db.prepare('SELECT * FROM check_items WHERE device_category = ? AND kind = ? AND enabled = 1 ORDER BY seq, id').all(category, kind) as any[];
    if (items.length === 0) items = this.db.prepare(`SELECT * FROM check_items WHERE device_category = 'OTHER' AND kind = ? AND enabled = 1 ORDER BY seq, id`).all(kind) as any[];
    if (items.length === 0) throw new FlowError(409, `没有配置“${CHECK_KIND_LABELS[kind]}”检查项`);
    return items;
  }

  private recordNo(kind: CheckKind) {
    return this.dailyNo('inspection_records', 'record_no', RECORD_PREFIX[kind], 3);
  }

  private resolveDevice(input: { device_code?: string; device_id?: number; sn?: string }) {
    if (input.device_id) return this.device(Number(input.device_id));
    const raw = String(input.device_code ?? input.sn ?? '').trim();
    if (!raw) throw new FlowError(400, '请扫描设备二维码');
    const parsed = parseScanText(raw);
    const sn = parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value;
    const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ? OR UPPER(serial_number) = UPPER(?)').get(sn, sn) as any;
    if (!d) throw new FlowError(404, `未找到设备 ${sn}`);
    return d;
  }

  /**
   * 开始执行：扫码记录开始时间与定位，更新“当年已见”。指定计划时须能执行该计划（执行人、本院驻场、运维负责人）；
   * 临时巡查只自动挂到自己能执行的未完成计划上
   */
  startRecord(input: { device_code?: string; device_id?: number; kind?: string; plan_id?: number; geo?: string }) {
    const me = this.me();
    const actor = this.planActor();
    let plan = input.plan_id ? this.plan(Number(input.plan_id)) : null;
    const kind = (plan?.kind ?? input.kind) as CheckKind;
    if (!CHECK_KIND_LABELS[kind]) throw new FlowError(400, '请选择检查类别');
    const d = this.resolveDevice(input);
    if (plan && plan.device_id !== d.id) {
      throw new FlowError(400, `扫到的是 ${d.serial_number}，不是本计划设备 ${(this.db.prepare('SELECT serial_number FROM devices WHERE id = ?').get(plan.device_id) as any)?.serial_number ?? ''}`);
    }
    const allowed = kind === 'SPECIAL' ? [...PLANNABLE_STATUSES, 'SUSPENDED'] : PLANNABLE_STATUSES;
    if (!allowed.includes(d.operation_status)) throw new FlowError(409, `${d.serial_number} 运行状态为“${d.operation_status ?? '未投用'}”，不能${CHECK_KIND_LABELS[kind]}`);
    if (plan && !['PENDING', 'OVERDUE'].includes(plan.status)) throw new FlowError(409, '计划已完成或已取消');
    if (plan && !canExecutePlan(plan, actor)) throw new FlowError(403, `${NOT_EXECUTOR_MESSAGE}该计划`);
    if (!plan) {
      const open = this.db.prepare(`SELECT * FROM maintenance_plans WHERE device_id = ? AND kind = ? AND status IN ('PENDING', 'OVERDUE') ORDER BY due_date, id`).all(d.id, kind) as any[];
      plan = open.find((p) => canExecutePlan(p, actor)) ?? null;
    }
    const draft = this.db.prepare(`SELECT id FROM inspection_records WHERE device_id = ? AND kind = ? AND engineer_id = ? AND status = 'DRAFT' ORDER BY id DESC LIMIT 1`).get(d.id, kind, me.id) as any;
    this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(this.now(), d.id);
    if (draft) return this.recordView(draft.id);
    const cat = this.categoryOf(d);
    const items = this.snapshotItems(cat, kind);
    const sop = this.getSopGuide(cat, kind);
    const id = this.insertRecord(d, kind, plan?.id ?? null, me.id, input.geo ?? null, items, sop, null, null, null);
    return this.recordView(id);
  }

  /** 新建草稿记录（检查项与 SOP 按开始时快照） */
  private insertRecord(d: any, kind: CheckKind, planId: number | null, engineerId: number, geo: string | null, items: any[], sop: SopGuide | null, entryMode: 'BATCH' | null, note: string | null, photoIds: number[] | null) {
    return Number(this.db.prepare(`
      INSERT INTO inspection_records (record_no, kind, plan_id, device_id, terminal_customer_id, engineer_id, started_at, geo, items_snapshot_json, sop_snapshot_json, status, entry_mode, note, photo_ids)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)
    `).run(this.recordNo(kind), kind, planId, d.id, this.terminalOfDevice(d), engineerId, this.now(), geo, JSON.stringify(items), sop ? JSON.stringify(sop) : null, entryMode, note, photoIds && photoIds.length ? JSON.stringify(photoIds) : null).lastInsertRowid);
  }

  // ---------------- 是否需要院方确认（系统设置，WP2） ----------------
  inspectionConfirmMode(): InspectionConfirmMode {
    return parseInspectionConfirmMode((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'inspection_confirm_mode'`).get() as any)?.value);
  }

  confirmModeSetting() {
    const row = this.db.prepare(`SELECT value, updated_by, updated_at FROM system_settings WHERE key = 'inspection_confirm_mode'`).get() as any;
    const value = parseInspectionConfirmMode(row?.value);
    return { value, label: INSPECTION_CONFIRM_MODE_LABELS[value], options: INSPECTION_CONFIRM_MODE_LABELS, updated_by_name: row?.updated_by ? this.userName(row.updated_by) : null, updated_at: row?.updated_at ?? null };
  }

  /** 只影响之后提交的记录；已在待院方确认的记录照常确认 */
  saveConfirmModeSetting(value: unknown) {
    if (!Object.keys(INSPECTION_CONFIRM_MODE_LABELS).includes(String(value))) throw new FlowError(400, '院方确认设置只能是“需要院方确认”或“不需要院方确认”');
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('inspection_confirm_mode', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(String(value), this.actor().id, this.now());
    return this.confirmModeSetting();
  }

  /**
   * 记录提交（须在事务内）：计划完成；按设置待院方确认，或无需确认直接“院方已确认”（留一条说明）。
   * seen：扫码执行的记录更新设备“当年已见”；一键批量完成没有扫码，不更新。
   */
  private markSubmitted(r: any, outcome: 'ALL_OK' | 'HAS_ISSUE', seen: boolean) {
    const none = this.inspectionConfirmMode() === 'NONE';
    const now = this.now();
    this.db.prepare(`UPDATE inspection_records SET status = ?, submitted_at = ?, outcome = ? WHERE id = ?`).run(none ? 'CONFIRMED' : 'PENDING_CONFIRM', now, outcome, r.id);
    if (r.plan_id) this.db.prepare(`UPDATE maintenance_plans SET status = 'DONE', record_id = ? WHERE id = ?`).run(r.id, r.plan_id);
    if (seen) this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now, r.device_id);
    if (none) {
      this.db.prepare(`INSERT INTO site_confirmations (biz_type, biz_id, mode, status, confirmed_at, closed_note, created_by, created_at) VALUES ('INSPECTION', ?, 'NONE', 'CONFIRMED', ?, ?, ?, ?)`)
        .run(r.id, now, NO_CONFIRM_NOTE, this.actor().id || null, now);
    }
  }

  /**
   * 一键批量完成（WP2）：选一批计划（可跨设备、跨检查类别），检查项全部按“正常”生成记录并提交。
   * 每条与开始一条记录的规则相同（执行人、本院驻场或运维负责人，计划未完成、设备试运行 / 在用、检查项已配置）；
   * 有数值项、传感器比对（参考仪器与证书）、已有执行中记录的计划跳过并说明原因，需逐台执行。
   * 记录标记为批量完成（entry_mode = BATCH），执行人是操作人；全部写入在一个短事务内。
   */
  batchComplete(input: { plan_ids?: unknown; note?: string; photo_ids?: unknown }) {
    const { ids, error } = normalizeBatchIds(input.plan_ids);
    if (error) throw new FlowError(400, error);
    const me = this.me();
    const actor = this.planActor();
    const note = String(input.note ?? '').trim().slice(0, 500) || null;
    const batchPhotos = Array.isArray(input.photo_ids)
      ? Array.from(new Set(input.photo_ids.map(Number).filter((x) => Number.isInteger(x) && x > 0)))
      : [];
    for (const aid of batchPhotos) {
      if (!this.db.prepare('SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL').get(aid)) {
        throw new FlowError(400, `留痕附件 #${aid} 不存在`);
      }
    }
    const skipped: Array<ReturnType<MaintenanceService['planBrief']> & { reason: string }> = [];
    const ready: Array<{ p: any; d: any; items: any[]; sop: SopGuide | null; brief: ReturnType<MaintenanceService['planBrief']> }> = [];
    const today = this.today();
    const away = this.depotWindowMap((this.db.prepare(`SELECT DISTINCT d.serial_number FROM maintenance_plans p JOIN devices d ON d.id = p.device_id WHERE p.id IN (${ids.map(() => '?').join(',')})`).all(...ids) as any[]).map((r) => r.serial_number));
    for (const planId of ids) {
      const brief = this.planBrief(planId);
      const skip = (reason: string) => skipped.push({ ...brief, reason });
      const p = this.db.prepare('SELECT * FROM maintenance_plans WHERE id = ?').get(planId) as any;
      if (!p) { skip('计划不存在'); continue; }
      if (!['PENDING', 'OVERDUE'].includes(p.status)) { skip('计划已完成或已取消'); continue; }
      if (!canExecutePlan(p, actor)) { skip(NOT_EXECUTOR_MESSAGE); continue; }
      const d = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(p.device_id) as any;
      if (!d) { skip('设备不存在'); continue; }
      const kind = p.kind as CheckKind;
      const allowed: string[] = kind === 'SPECIAL' ? [...PLANNABLE_STATUSES, 'SUSPENDED'] : PLANNABLE_STATUSES;
      if (!allowed.includes(d.operation_status)) { skip(`运行状态为“${OPERATION_STATUS_LABELS[d.operation_status as OperationStatus] ?? '未投用'}”，不能${CHECK_KIND_LABELS[kind]}`); continue; }
      if (atFactoryNow(d.status_id, away.get(d.serial_number) ?? [], today)) { skip('设备返厂维修中，送回后再执行（截止时仍在返厂的计划自动记为返厂免检）'); continue; }
      const draft = this.db.prepare(`SELECT record_no, engineer_id FROM inspection_records WHERE device_id = ? AND kind = ? AND status = 'DRAFT' ORDER BY id DESC LIMIT 1`).get(d.id, kind) as any;
      if (draft) { skip(`已有执行中的记录 ${draft.record_no}（${this.userName(draft.engineer_id)}），请在手机端继续提交`); continue; }
      const cat = this.categoryOf(d);
      let items: any[];
      try {
        items = this.snapshotItems(cat, kind);
      } catch (e: any) {
        skip(e?.message ?? '没有配置检查项');
        continue;
      }
      const reason = batchSkipReason(kind, items);
      if (reason) { skip(reason); continue; }
      ready.push({ p, d, items, sop: this.getSopGuide(cat, kind), brief });
    }
    const completed: Array<ReturnType<MaintenanceService['planBrief']> & { record_id: number; record_no: string }> = [];
    if (ready.length) {
      this.tx(() => {
        const ok = this.db.prepare(`INSERT INTO inspection_results (record_id, check_item_id, result, photo_ids, transfer_to) VALUES (?, ?, 'OK', '[]', 'NONE')`);
        for (const x of ready) {
          const id = this.insertRecord(x.d, x.p.kind, x.p.id, me.id, null, x.items, x.sop, 'BATCH', note, batchPhotos);
          for (const it of x.items) ok.run(id, it.id);
          const r = this.record(id);
          this.markSubmitted(r, 'ALL_OK', false);
          completed.push({ ...x.brief, terminal_customer_id: r.terminal_customer_id, terminal_customer_name: this.terminalName(r.terminal_customer_id), record_id: id, record_no: r.record_no });
        }
      });
    }
    return { completed, skipped, confirm_mode: this.inspectionConfirmMode() };
  }

  private record(id: number) {
    const r = this.db.prepare('SELECT * FROM inspection_records WHERE id = ?').get(id) as any;
    if (!r) throw new FlowError(404, '记录不存在');
    return r;
  }

  private attachmentsMeta(ids: number[]) {
    const uniq = Array.from(new Set(ids.filter((x) => Number.isInteger(x) && x > 0)));
    if (uniq.length === 0) return [];
    return (this.db.prepare(`SELECT id, file_name, mime, size, kind, uploaded_at FROM attachments WHERE id IN (${uniq.map(() => '?').join(',')}) AND deleted_at IS NULL`).all(...uniq) as any[])
      .map((a) => ({ ...a, kind_label: attachmentKindLabel(a.kind) }));
  }

  recordView(id: number) {
    const r = this.record(id);
    const items = parseJson<any[]>(r.items_snapshot_json, []);
    const results = new Map((this.db.prepare('SELECT * FROM inspection_results WHERE record_id = ?').all(id) as any[]).map((x) => [x.check_item_id, { ...x, photo_ids: parseJson<number[]>(x.photo_ids, []) }]));
    const d = this.db.prepare('SELECT id, serial_number, model_name, product_model_id, site_location_id FROM devices WHERE id = ?').get(r.device_id) as any;
    const corrections = this.db.prepare(`SELECT id, record_no, correct_reason, submitted_at FROM inspection_records WHERE corrects_record_id = ? ORDER BY id`).all(id);
    const recPhotoIds = parseJson<number[]>(r.photo_ids, []);
    const mappedItems = items.map((it) => {
      const res = results.get(it.id);
      return { ...it, result: res ? evaluateCheckItem(it, res) : 'OK', value: res?.value ?? null, text_value: res?.text_value ?? null, description: res?.description ?? null, action: res?.action ?? null, photo_ids: res?.photo_ids ?? [], transfer_to: res?.transfer_to ?? 'NONE', transfer_ref_id: res?.transfer_ref_id ?? null };
    });
    const allAttIds = [...recPhotoIds, ...mappedItems.flatMap((it) => it.photo_ids)];
    if (r.sop_snapshot_json) {
      const snapSop = parseJson<SopGuide | null>(r.sop_snapshot_json, null);
      if (snapSop?.attachment_id) allAttIds.push(snapSop.attachment_id);
    }
    const sop = parseJson<SopGuide | null>(r.sop_snapshot_json, null) ?? (d ? this.getSopGuide(this.categoryOf(d), r.kind) : null);
    if (sop?.attachment_id && !allAttIds.includes(sop.attachment_id)) allAttIds.push(sop.attachment_id);
    return {
      ...r,
      sop,
      photo_ids: recPhotoIds,
      attachments: this.attachmentsMeta(allAttIds),
      kind_label: CHECK_KIND_LABELS[r.kind as CheckKind],
      device_sn: d?.serial_number, model_name: d?.model_name, location: this.locationText(d?.site_location_id),
      terminal_customer_name: this.terminalName(r.terminal_customer_id), engineer_name: this.userName(r.engineer_id),
      items: mappedItems,
      confirmations: this.confirm.list('INSPECTION', id),
      corrections,
    };
  }

  /** 追加现场留痕照片或附件（只增不删、不改原检查结论） */
  addRecordAttachments(id: number, photoIds: unknown) {
    const r = this.record(id);
    if (r.status === 'VOID') throw new FlowError(409, '记录已作废，不能补充附件');
    if (!canExecutePlan(r, this.planActor())) throw new FlowError(403, '只有执行人、本院驻场或运维负责人可以补充留痕附件');
    const incoming = Array.isArray(photoIds) ? photoIds.map(Number).filter((x) => Number.isInteger(x) && x > 0) : [];
    if (incoming.length === 0) throw new FlowError(400, '请选择要补充的照片或附件');
    for (const aid of incoming) {
      if (!this.db.prepare('SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL').get(aid)) {
        throw new FlowError(400, `附件 #${aid} 不存在`);
      }
    }
    const merged = Array.from(new Set([...parseJson<number[]>(r.photo_ids, []), ...incoming]));
    this.db.prepare('UPDATE inspection_records SET photo_ids = ? WHERE id = ?').run(JSON.stringify(merged), id);
    return this.recordView(id);
  }

  /** 草稿逐项保存（默认正常，只需提交异常项与数值项） */
  saveRecord(id: number, input: { results?: CheckResultInput[]; ref_tool_name?: string; ref_tool_no?: string; ref_tool_cert_no?: string; ref_tool_cert_expire?: string; note?: string; photo_ids?: number[] }) {
    const r = this.record(id);
    if (r.status !== 'DRAFT') throw new FlowError(409, '记录已提交，不能修改；如有录错请追加更正');
    if (!canExecutePlan(r, this.planActor())) throw new FlowError(403, '只有执行人、本院驻场或运维负责人可以填写');
    const items = parseJson<any[]>(r.items_snapshot_json, []);
    const ids = new Set(items.map((i) => i.id));
    this.tx(() => {
      for (const x of input.results ?? []) {
        if (!ids.has(Number(x.check_item_id))) throw new FlowError(400, '检查项不属于本记录');
        const item = items.find((i) => i.id === Number(x.check_item_id));
        const result = evaluateCheckItem(item, x);
        this.db.prepare(`
          INSERT INTO inspection_results (record_id, check_item_id, result, value, text_value, description, action, photo_ids, transfer_to)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (record_id, check_item_id) DO UPDATE SET result = excluded.result, value = excluded.value, text_value = excluded.text_value,
            description = excluded.description, action = excluded.action, photo_ids = excluded.photo_ids, transfer_to = excluded.transfer_to
        `).run(id, Number(x.check_item_id), result, x.value === undefined || x.value === null || (x.value as any) === '' ? null : Number(x.value), x.text_value ?? null,
          x.description ?? null, x.action ?? null, JSON.stringify(x.photo_ids ?? []), x.transfer_to ?? 'NONE');
      }
      this.db.prepare(`UPDATE inspection_records SET ref_tool_name = COALESCE(?, ref_tool_name), ref_tool_no = COALESCE(?, ref_tool_no), ref_tool_cert_no = COALESCE(?, ref_tool_cert_no),
        ref_tool_cert_expire = COALESCE(?, ref_tool_cert_expire), note = COALESCE(?, note), photo_ids = COALESCE(?, photo_ids) WHERE id = ?`)
        .run(input.ref_tool_name ?? null, input.ref_tool_no ?? null, input.ref_tool_cert_no ?? null, input.ref_tool_cert_expire ?? null, input.note ?? null, input.photo_ids ? JSON.stringify(input.photo_ids) : null, id);
    });
    return this.recordView(id);
  }

  /** 提交：校验异常与关键项去向；传感器比对证书有效；转异常跟踪 / 维修工单；计划完成；按设置直接完成或待院方确认 */
  submitRecord(id: number, input: { results?: CheckResultInput[] } & Record<string, any> = {}) {
    if (input.results || input.ref_tool_cert_expire || input.note) this.saveRecord(id, input);
    const r = this.record(id);
    if (r.status !== 'DRAFT') throw new FlowError(409, '记录已提交');
    if (!canExecutePlan(r, this.planActor())) throw new FlowError(403, '只有执行人、本院驻场或运维负责人可以提交');
    const items = parseJson<any[]>(r.items_snapshot_json, []);
    const results = (this.db.prepare('SELECT * FROM inspection_results WHERE record_id = ?').all(id) as any[]).map((x) => ({ ...x, photo_ids: parseJson<number[]>(x.photo_ids, []) }));
    const v = validateCheckResults(items, results);
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (r.kind === 'SENSOR') {
      if (!r.ref_tool_name || !r.ref_tool_cert_expire) throw new FlowError(400, '请填写参考仪器及证书有效期');
      if (String(r.ref_tool_cert_expire).slice(0, 10) < this.today()) throw new FlowError(409, `参考仪器证书已于 ${String(r.ref_tool_cert_expire).slice(0, 10)} 过期，请先送检`);
    }
    const d = this.device(r.device_id);
    const ng = items.filter((it) => evaluateCheckItem(it, results.find((x) => x.check_item_id === it.id)) === 'NG');
    this.tx(() => {
      for (const it of ng) {
        const res = results.find((x) => x.check_item_id === it.id)!;
        if (res.transfer_to === 'ISSUE') {
          const issueId = this.issues.createIssue({
            source: 'INSPECTION', source_ref: r.record_no, device_id: d.id, terminal_customer_id: r.terminal_customer_id,
            severity: it.is_key ? 'HIGH' : 'MEDIUM', description: `${it.name}：${res.description}`, workaround: res.action, owner_id: r.engineer_id,
          }, { inTx: true }).id;
          this.db.prepare('UPDATE inspection_results SET transfer_ref_id = ? WHERE record_id = ? AND check_item_id = ?').run(issueId, id, it.id);
        } else if (res.transfer_to === 'REPAIR') {
          const contract = d.sales_contract_id ? (this.db.prepare('SELECT customer_id, terminal_customer_id FROM sales_contracts WHERE id = ?').get(d.sales_contract_id) as any) : null;
          if (!contract?.customer_id) throw new FlowError(400, `${d.serial_number} 没有关联销售合同，不能转维修工单，请转异常跟踪`);
          const t = this.deps.repairs.create({
            deviceSn: d.serial_number, issue: `${CHECK_KIND_LABELS[r.kind as CheckKind]}发现：${it.name}，${res.description}`, problem_category: 'HARDWARE',
            customerId: contract.customer_id, terminalCustomerId: contract.terminal_customer_id, source: 'MOBILE', repair_mode: 'ONSITE',
          });
          this.db.prepare('UPDATE inspection_results SET transfer_ref_id = ? WHERE record_id = ? AND check_item_id = ?').run(t.id, id, it.id);
        }
      }
      this.markSubmitted(r, ng.length ? 'HAS_ISSUE' : 'ALL_OK', true);
    });
    return this.recordView(id);
  }

  /** 现场找不到设备：记录说明与照片，生成在用设备核对任务（S5 需求 13） */
  notFound(input: { device_code?: string; device_id?: number; sn?: string; plan_id?: number; description?: string; photo_ids?: number[] }) {
    if (!input.description || !String(input.description).trim()) throw new FlowError(400, '请说明现场情况');
    const me = this.me();
    const plan = input.plan_id ? this.plan(Number(input.plan_id)) : null;
    if (plan && !canExecutePlan(plan, this.planActor())) throw new FlowError(403, `${NOT_EXECUTOR_MESSAGE}该计划`);
    const d = plan ? this.device(plan.device_id) : this.resolveDevice(input);
    const kind = (plan?.kind ?? 'MONTHLY') as CheckKind;
    const terminal = this.terminalOfDevice(d);
    const year = Number(this.today().slice(0, 4));
    let id = 0;
    this.tx(() => {
      id = Number(this.db.prepare(`
        INSERT INTO inspection_records (record_no, kind, plan_id, device_id, terminal_customer_id, engineer_id, started_at, submitted_at, outcome, items_snapshot_json, note, photo_ids, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DEVICE_NOT_FOUND', '[]', ?, ?, 'CLOSED')
      `).run(this.recordNo(kind), kind, plan?.id ?? null, d.id, terminal, me.id, this.now(), this.now(), String(input.description).trim(), JSON.stringify(input.photo_ids ?? [])).lastInsertRowid);
      if (plan) this.db.prepare(`UPDATE maintenance_plans SET status = 'DONE', record_id = ? WHERE id = ?`).run(id, plan.id);
      this.db.prepare(`
        INSERT INTO asset_checks (year, terminal_customer_id, device_id, reason, handler_id, source_ref) VALUES (?, ?, ?, 'NOT_FOUND', ?, ?)
        ON CONFLICT (year, device_id) DO UPDATE SET reason = 'NOT_FOUND', status = 'PENDING', handler_id = excluded.handler_id, source_ref = excluded.source_ref
      `).run(year, terminal, d.id, this.engineerOf(terminal), `巡查 ${id}`);
      this.deps.logDevice(d.id, `现场找不到设备：${String(input.description).trim()}`);
      this.emit('DEVICE_NOT_FOUND', { bizType: 'DEVICE', bizId: d.id, receivers: [...this.deps.siteManagerIds(), ...this.siteStaff(terminal)], payload: { sn: d.serial_number, model_name: d.model_name, terminal_customer_name: this.terminalName(terminal), description: input.description } });
    });
    return this.recordView(id);
  }

  /** 追加更正（Property 8）：原记录不改，新记录引用原记录 */
  correctRecord(id: number, input: { reason?: string; results?: CheckResultInput[]; note?: string }) {
    const r = this.record(id);
    if (!['PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED'].includes(r.status)) throw new FlowError(409, '只有已提交的记录可以更正');
    if (r.engineer_id !== this.me().id && !this.isOpsLead()) throw new FlowError(403, '只有执行人或运维负责人可以更正');
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写更正原因');
    const items = parseJson<any[]>(r.items_snapshot_json, []);
    const old = this.db.prepare('SELECT * FROM inspection_results WHERE record_id = ?').all(id) as any[];
    const merged = new Map(old.map((x) => [x.check_item_id, { ...x, photo_ids: parseJson<number[]>(x.photo_ids, []) }]));
    for (const x of input.results ?? []) merged.set(Number(x.check_item_id), { ...merged.get(Number(x.check_item_id)), ...x, check_item_id: Number(x.check_item_id) });
    const v = validateCheckResults(items, Array.from(merged.values()).map((x) => ({ ...x, transfer_to: x.transfer_to === 'NONE' && items.find((i) => i.id === x.check_item_id)?.is_key ? 'ISSUE' : x.transfer_to })));
    if (v.length) throw new FlowError(400, v[0].message, v);
    let newId = 0;
    this.tx(() => {
      newId = Number(this.db.prepare(`
        INSERT INTO inspection_records (record_no, kind, plan_id, device_id, terminal_customer_id, engineer_id, started_at, submitted_at, outcome, items_snapshot_json, sop_snapshot_json,
          ref_tool_name, ref_tool_no, ref_tool_cert_no, ref_tool_cert_expire, note, photo_ids, status, corrects_record_id, correct_reason)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CORRECTION', ?, ?)
      `).run(`${r.record_no}-G${Number((this.db.prepare('SELECT COUNT(*) AS n FROM inspection_records WHERE corrects_record_id = ?').get(id) as any).n) + 1}`,
        r.kind, r.device_id, r.terminal_customer_id, this.me().id || r.engineer_id, this.now(), this.now(), r.outcome, r.items_snapshot_json, r.sop_snapshot_json ?? null,
        r.ref_tool_name, r.ref_tool_no, r.ref_tool_cert_no, r.ref_tool_cert_expire, input.note ?? r.note, r.photo_ids, id, String(input.reason).trim()).lastInsertRowid);
      for (const x of merged.values()) {
        const item = items.find((i) => i.id === x.check_item_id);
        this.db.prepare(`INSERT INTO inspection_results (record_id, check_item_id, result, value, text_value, description, action, photo_ids, transfer_to, transfer_ref_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(newId, x.check_item_id, item ? evaluateCheckItem(item, x) : x.result, x.value ?? null, x.text_value ?? null, x.description ?? null, x.action ?? null, JSON.stringify(x.photo_ids ?? []), x.transfer_to ?? 'NONE', x.transfer_ref_id ?? null);
      }
    });
    return this.recordView(newId);
  }

  /** 运维负责人作废后重做：计划回到待执行（原因必填） */
  voidRecord(id: number, reason: string) {
    if (!this.isOpsLead()) throw new FlowError(403, '只有运维负责人可以作废记录');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写作废原因');
    const r = this.record(id);
    if (['VOID', 'CORRECTION'].includes(r.status)) throw new FlowError(409, '记录已作废或为更正记录');
    this.tx(() => {
      this.db.prepare(`UPDATE inspection_records SET status = 'VOID', void_reason = ? WHERE id = ?`).run(String(reason).trim(), id);
      this.confirm.expire('INSPECTION', id);
      if (r.plan_id) this.db.prepare(`UPDATE maintenance_plans SET status = CASE WHEN due_date < ? THEN 'OVERDUE' ELSE 'PENDING' END, record_id = NULL WHERE id = ? AND record_id = ?`).run(this.today(), r.plan_id, id);
    });
    return this.recordView(id);
  }

  listRecords(filter: { device_id?: number | null; terminal_customer_id?: number | null; kind?: string | null; status?: string | null; mine?: boolean; month?: string | null }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.device_id) { where.push('r.device_id = ?'); params.push(filter.device_id); }
    if (filter.terminal_customer_id) { where.push('r.terminal_customer_id = ?'); params.push(filter.terminal_customer_id); }
    if (filter.kind) { where.push('r.kind = ?'); params.push(filter.kind); }
    if (filter.status) { where.push('r.status = ?'); params.push(filter.status); }
    if (filter.mine) { where.push('r.engineer_id = ?'); params.push(this.me().id); }
    if (filter.month) { where.push("substr(COALESCE(r.submitted_at, r.started_at), 1, 7) = ?"); params.push(filter.month); }
    const rows = this.db.prepare(`
      SELECT r.id, r.record_no, r.kind, r.device_id, r.terminal_customer_id, r.engineer_id, r.started_at, r.submitted_at, r.outcome, r.status, r.corrects_record_id, r.entry_mode, r.photo_ids, r.sop_snapshot_json,
        d.serial_number AS device_sn, d.model_name, c.name AS terminal_customer_name,
        (SELECT sc.mode FROM site_confirmations sc WHERE sc.biz_type = 'INSPECTION' AND sc.biz_id = r.id AND sc.status = 'CONFIRMED' ORDER BY sc.id DESC LIMIT 1) AS confirm_mode
      FROM inspection_records r JOIN devices d ON d.id = r.device_id LEFT JOIN companies c ON c.id = r.terminal_customer_id AND c.type_code = 'TERMINAL_CUSTOMER'
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.id DESC LIMIT 500
    `).all(...params) as any[];
    const itemPhotos = new Map<number, number[]>();
    if (rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const resRows = this.db.prepare(`SELECT record_id, photo_ids FROM inspection_results WHERE record_id IN (${ids.map(() => '?').join(',')}) AND photo_ids IS NOT NULL AND photo_ids <> '[]'`).all(...ids) as any[];
      for (const rr of resRows) {
        const p = parseJson<number[]>(rr.photo_ids, []);
        if (p.length) itemPhotos.set(rr.record_id, [...(itemPhotos.get(rr.record_id) ?? []), ...p]);
      }
    }
    return rows.map((r) => {
      const recPhotos = parseJson<number[]>(r.photo_ids, []);
      const sop = parseJson<SopGuide | null>(r.sop_snapshot_json, null);
      const uniqTrace = new Set([...recPhotos, ...(itemPhotos.get(r.id) ?? [])]);
      return {
        ...r,
        photo_ids: undefined,
        sop_snapshot_json: undefined,
        sop_code: sop?.sop_code ?? null,
        trace_count: uniqTrace.size,
        kind_label: CHECK_KIND_LABELS[r.kind as CheckKind],
        engineer_name: this.userName(r.engineer_id),
      };
    });
  }

  /** 打印版式（按 HW-BD-01～05、08）：浏览器打印为 PDF */
  printRecord(id: number): string {
    const v = this.recordView(id);
    const d = this.device(v.device_id);
    const form = FORM_OF(v.kind as CheckKind, this.categoryOf(d));
    const signed = (v.confirmations as any[]).find((c) => c.status === 'CONFIRMED');
    const signedText = !signed ? '（待确认）'
      : signed.mode === 'NONE' ? NO_CONFIRM_NOTE
        : `${esc(signed.signer_name ?? '')}（${signed.mode === 'SMS' ? '短信确认' : '现场签字'} ${esc(signed.confirmed_at ? localDate(Date.parse(signed.confirmed_at), this.deps.calendar()) : '')}${signed.batch_size > 1 ? `，同批 ${signed.batch_size} 条` : ''}）`;
    const rows = v.items.map((it: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(it.item_group)}</td><td><div><b>${esc(it.name)}</b>${it.result_type === 'NUMBER' ? `（${esc(it.range_min)}～${esc(it.range_max)}${esc(it.unit)}）` : ''}</div>${it.standard ? `<div style="color:#555;font-size:11px;margin-top:2px">${esc(it.standard)}</div>` : ''}</td>
      <td>${it.result === 'OK' ? '☑正常 □异常 □不适用' : it.result === 'NG' ? '□正常 ☑异常 □不适用' : '□正常 □异常 ☑不适用'}${it.value != null ? ` ${esc(it.value)}${esc(it.unit)}` : ''}</td>
      <td>${esc([it.text_value, it.description, it.action, it.photo_ids?.length ? `留痕照片 ${it.photo_ids.length} 张` : '', it.transfer_to !== 'NONE' ? `转${it.transfer_to === 'ISSUE' ? '异常跟踪' : '维修'}` : ''].filter(Boolean).join('；'))}</td></tr>`).join('');
    const totalTrace = new Set([...(v.photo_ids ?? []), ...v.items.flatMap((it: any) => it.photo_ids ?? [])]).size;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.record_no)}</title><style>
      body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;font-size:12px;margin:16px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:4px 6px;vertical-align:top}
      h2{text-align:center;margin:4px 0 8px}.meta td{border:none;padding:2px 6px}@media print{button{display:none}}</style></head><body>
      <div style="display:flex;justify-content:space-between"><span>表单编号：${form}${v.sop ? `　作业 SOP：${esc(v.sop.sop_code)}（${esc(v.sop.version)}）` : ''}</span><span>记录编号：${esc(v.record_no)}</span></div>
      <h2>${esc(v.terminal_customer_name)} ${esc(v.kind_label)}记录</h2>
      <table class="meta"><tr><td>医院/项目：${esc(v.terminal_customer_name)}</td><td>科室/安装位置：${esc(v.location ?? '')}</td></tr>
      <tr><td>设备：${esc(v.model_name)} ${esc(v.device_sn)}</td><td>执行时间：${esc(String(v.started_at).replace('T', ' ').slice(0, 16))} 至 ${esc(String(v.submitted_at ?? '').replace('T', ' ').slice(0, 16))}</td></tr>
      ${v.kind === 'SENSOR' ? `<tr><td>参考仪器：${esc(v.ref_tool_name)} ${esc(v.ref_tool_no)}</td><td>证书：${esc(v.ref_tool_cert_no)} 有效期至 ${esc(v.ref_tool_cert_expire)}</td></tr>` : ''}</table>
      <table><tr><th>序号</th><th>类别</th><th>检查项目及 SOP 标准</th><th>检查结果</th><th>留痕备注 / 异常说明与处置</th></tr>${rows}</table>
      <p>结论：${v.outcome === 'ALL_OK' ? '☑正常' : v.outcome === 'HAS_ISSUE' ? '☑存在问题（已转异常跟踪 / 维修）' : esc(v.outcome ?? '')}　留痕照片/附件：${totalTrace} 份${v.note ? `　备注：${esc(v.note)}` : ''}</p>
      ${v.entry_mode === 'BATCH' ? `<p>录入方式：${ENTRY_MODE_LABELS.BATCH}，执行人确认各项正常</p>` : ''}
      <table class="meta"><tr><td>执行人：${esc(v.engineer_name)}</td><td>医院设备责任人：${signedText}</td></tr></table>
      ${v.status === 'VOID' ? `<p style="color:#c00">已作废：${esc(v.void_reason)}</p>` : ''}${v.corrects_record_id ? `<p>更正记录（原记录 #${v.corrects_record_id}）：${esc(v.correct_reason)}</p>` : ''}
      <button onclick="window.print()">打印 / 存为 PDF</button></body></html>`;
  }

  // ==========================================================
  // 提醒：计划即将到期 / 逾期
  // ==========================================================
  /**
   * 即将到期提醒；到期未完成：截止日设备在返厂维修（WP5）→ 返厂免检（不提醒、不算逾期），否则逾期并提醒。
   * 返厂中的设备不发即将到期提醒（送回后、截止前再提醒）。
   */
  runPlanReminders(now = new Date()) {
    const today = localDate(now.getTime(), this.deps.calendar());
    let warned = 0;
    let overdue = 0;
    let exempted = 0;
    const soon = this.db.prepare(`SELECT p.*, d.serial_number AS device_sn, d.status_id AS device_status_id FROM maintenance_plans p JOIN devices d ON d.id = p.device_id WHERE p.status = 'PENDING' AND p.warned_at IS NULL AND p.due_date <= ?`).all(addDays(today, 5)) as any[];
    const due = this.db.prepare(`SELECT p.*, d.serial_number AS device_sn FROM maintenance_plans p JOIN devices d ON d.id = p.device_id WHERE p.status = 'PENDING' AND p.due_date < ?`).all(today) as any[];
    const away = this.depotWindowMap([...soon, ...due].map((p) => p.device_sn));
    this.tx(() => {
      for (const p of soon) {
        if (p.due_date < today) continue;
        if (p.kind !== 'SPECIAL' && atFactoryNow(p.device_status_id, away.get(p.device_sn) ?? [], today)) continue;
        this.db.prepare('UPDATE maintenance_plans SET warned_at = ? WHERE id = ?').run(now.toISOString(), p.id);
        this.emit('PLAN_DUE_SOON', { bizType: 'MAINTENANCE_PLAN', bizId: p.id, receivers: [p.engineer_id ?? 0], payload: this.planPayload(p) });
        warned++;
      }
      for (const p of due) {
        if (overduePlanStatus(p.kind, awayForRepairOn(p.due_date, away.get(p.device_sn) ?? [])) === 'EXEMPT') {
          this.db.prepare(`UPDATE maintenance_plans SET status = 'EXEMPT', cancel_reason = ? WHERE id = ? AND status = 'PENDING'`).run(DEPOT_EXEMPT_REASON, p.id);
          exempted++;
          continue;
        }
        this.db.prepare(`UPDATE maintenance_plans SET status = 'OVERDUE', overdue_notified_at = ? WHERE id = ?`).run(now.toISOString(), p.id);
        this.emit('PLAN_OVERDUE', { bizType: 'MAINTENANCE_PLAN', bizId: p.id, receivers: [p.engineer_id ?? 0, ...this.deps.siteManagerIds()], payload: this.planPayload(p) });
        overdue++;
      }
    });
    return { warned, overdue, exempted };
  }

  private planPayload(p: any) {
    const d = this.db.prepare('SELECT serial_number, model_name FROM devices WHERE id = ?').get(p.device_id) as any;
    return { plan_id: p.id, plan_no: p.plan_no, kind_label: CHECK_KIND_LABELS[p.kind as CheckKind], due_date: p.due_date, sn: d?.serial_number, model_name: d?.model_name, terminal_customer_name: this.terminalName(p.terminal_customer_id) };
  }

  issues!: IssueService;
}

// ==========================================================
// 异常跟踪（需求 9）
// ==========================================================
export class IssueService extends SiteCore {
  private log(issueId: number, action: string, comment?: string | null) {
    this.db.prepare('INSERT INTO site_issue_logs (issue_id, action, operator_id, operator, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(issueId, action, this.actor().id, this.actor().name, comment ?? null, this.now());
  }

  private issue(id: number) {
    const i = this.db.prepare('SELECT * FROM site_issues WHERE id = ?').get(id) as any;
    if (!i) throw new FlowError(404, '异常不存在');
    return i;
  }

  view(id: number) {
    const i = this.issue(id);
    const d = i.device_id ? (this.db.prepare('SELECT serial_number, model_name FROM devices WHERE id = ?').get(i.device_id) as any) : null;
    return {
      ...i, verify_photo_ids: parseJson<number[]>(i.verify_photo_ids, []), severity_label: SEVERITY_LABELS[i.severity as Severity],
      device_sn: d?.serial_number ?? null, model_name: d?.model_name ?? null, terminal_customer_name: this.terminalName(i.terminal_customer_id),
      owner_name: this.userName(i.owner_id), overdue: i.status === 'OPEN' && i.due_date < this.today(),
      logs: this.db.prepare('SELECT * FROM site_issue_logs WHERE issue_id = ? ORDER BY id').all(id),
    };
  }

  list(filter: { status?: string | null; mine?: boolean; terminal_customer_id?: number | null; device_id?: number | null }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status) { where.push('status = ?'); params.push(filter.status); }
    if (filter.mine) { where.push('owner_id = ?'); params.push(this.me().id); }
    if (filter.terminal_customer_id) { where.push('terminal_customer_id = ?'); params.push(filter.terminal_customer_id); }
    if (filter.device_id) { where.push('device_id = ?'); params.push(filter.device_id); }
    return (this.db.prepare(`SELECT id FROM site_issues ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY CASE status WHEN 'OPEN' THEN 0 ELSE 1 END, due_date, id DESC LIMIT 500`).all(...params) as any[]).map((r) => this.view(r.id));
  }

  createIssue(input: { source?: string; source_ref?: string | null; device_id?: number | null; terminal_customer_id?: number | null; severity?: string; description?: string; workaround?: string | null; owner_id?: number | null; due_date?: string | null }, opts: { inTx?: boolean } = {}) {
    const severity = (input.severity || 'MEDIUM') as Severity;
    if (!SEVERITY_LABELS[severity]) throw new FlowError(400, '严重程度只能是高、中、低');
    if (!input.description || !String(input.description).trim()) throw new FlowError(400, '请填写异常说明');
    const owner = Number(input.owner_id || 0) || this.engineerOf(input.terminal_customer_id ?? null);
    if (!owner) throw new FlowError(400, '请指定责任人');
    let terminal = input.terminal_customer_id ?? null;
    if (!terminal && input.device_id) terminal = this.terminalOfDevice(this.device(Number(input.device_id)));
    const run = () => {
      const no = this.dailyNo('site_issues', 'issue_no', 'YC');
      const id = Number(this.db.prepare(`
        INSERT INTO site_issues (issue_no, source, source_ref, device_id, terminal_customer_id, severity, description, workaround, owner_id, due_date, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(no, input.source || 'MANUAL', input.source_ref ?? null, input.device_id ?? null, terminal, severity, String(input.description).trim(), input.workaround ?? null,
        owner, input.due_date || defaultIssueDue(severity, this.today()), this.actor().id, this.now()).lastInsertRowid);
      this.log(id, 'CREATE', `${SEVERITY_LABELS[severity]}：${input.description}`);
      this.emit('SITE_ISSUE_ASSIGNED', { bizType: 'SITE_ISSUE', bizId: id, receivers: [owner], urgent: severity === 'HIGH', payload: { issue_id: id, issue_no: no, severity, description: input.description, due_date: input.due_date || defaultIssueDue(severity, this.today()) } });
      return id;
    };
    const id = opts.inTx ? run() : this.tx(run);
    return this.view(id);
  }

  private assertOwner(i: any) {
    if (i.owner_id !== this.me().id && !this.isOpsLead()) throw new FlowError(403, '只有责任人或运维负责人可以处理');
    if (i.status !== 'OPEN') throw new FlowError(409, '异常已关闭');
  }

  close(id: number, input: { verify_result?: string; photo_ids?: number[] }) {
    const i = this.issue(id);
    this.assertOwner(i);
    if (!input.verify_result || !String(input.verify_result).trim()) throw new FlowError(400, '请填写验证结果');
    this.tx(() => {
      this.db.prepare(`UPDATE site_issues SET status = 'DONE', verify_result = ?, verify_photo_ids = ?, closed_at = ?, closed_by = ? WHERE id = ?`).run(String(input.verify_result).trim(), JSON.stringify(input.photo_ids ?? []), this.now(), this.actor().id, id);
      this.log(id, 'CLOSE', input.verify_result);
    });
    return this.view(id);
  }

  toRepair(id: number) {
    const i = this.issue(id);
    this.assertOwner(i);
    if (!i.device_id) throw new FlowError(400, '异常没有关联设备，不能转维修工单');
    const d = this.device(i.device_id);
    const contract = d.sales_contract_id ? (this.db.prepare('SELECT customer_id, terminal_customer_id FROM sales_contracts WHERE id = ?').get(d.sales_contract_id) as any) : null;
    if (!contract?.customer_id) throw new FlowError(400, '设备没有关联销售合同，不能转维修工单');
    let ticketId = 0;
    this.tx(() => {
      ticketId = this.deps.repairs.create({ deviceSn: d.serial_number, issue: `异常 ${i.issue_no}：${i.description}`, problem_category: 'HARDWARE', customerId: contract.customer_id, terminalCustomerId: contract.terminal_customer_id, source: 'MOBILE', repair_mode: 'ONSITE' }).id;
      this.db.prepare(`UPDATE site_issues SET status = 'TO_REPAIR', repair_ticket_id = ?, closed_at = ? WHERE id = ?`).run(ticketId, this.now(), id);
      this.db.prepare('UPDATE repair_tickets SET site_issue_id = ? WHERE id = ?').run(id, ticketId);
      this.log(id, 'TO_REPAIR', `转维修工单 #${ticketId}`);
    });
    return this.view(id);
  }

  transfer(id: number, toUserId: number, reason: string) {
    const i = this.issue(id);
    this.assertOwner(i);
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写转交原因');
    if (!this.db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(Number(toUserId))) throw new FlowError(400, '接手人需为在职用户');
    this.tx(() => {
      this.db.prepare('UPDATE site_issues SET owner_id = ?, reminded_on = NULL WHERE id = ?').run(Number(toUserId), id);
      this.log(id, 'TRANSFER', `${this.userName(i.owner_id)} → ${this.userName(Number(toUserId))}：${reason}`);
      this.emit('SITE_ISSUE_ASSIGNED', { bizType: 'SITE_ISSUE', bizId: id, receivers: [Number(toUserId)], payload: { issue_id: id, issue_no: i.issue_no, severity: i.severity, description: i.description, due_date: i.due_date, reason } });
    });
    return this.view(id);
  }

  adjustDue(id: number, dueDate: string, reason: string) {
    const i = this.issue(id);
    this.assertOwner(i);
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写调整期限的原因');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate))) throw new FlowError(400, '请选择新的期限');
    this.tx(() => {
      this.db.prepare('UPDATE site_issues SET due_date = ?, adjust_reason = ?, reminded_on = NULL, lead_notified_at = NULL WHERE id = ?').run(dueDate, String(reason).trim(), id);
      this.log(id, 'ADJUST_DUE', `${i.due_date} → ${dueDate}：${reason}`);
    });
    return this.view(id);
  }

  /** 到期前 1 天提醒；逾期每个工作日提醒；逾期 3 天提醒运维负责人 */
  runReminders(now = new Date()) {
    const cal = this.deps.calendar();
    const today = localDate(now.getTime(), cal);
    let n = 0;
    this.tx(() => {
      for (const i of this.db.prepare(`SELECT * FROM site_issues WHERE status = 'OPEN'`).all() as any[]) {
        const payload = { issue_id: i.id, issue_no: i.issue_no, severity: i.severity, description: i.description, due_date: i.due_date };
        if (i.due_date === addDays(today, 1) && i.reminded_on !== today) {
          this.db.prepare('UPDATE site_issues SET reminded_on = ? WHERE id = ?').run(today, i.id);
          this.emit('SITE_ISSUE_DUE', { bizType: 'SITE_ISSUE', bizId: i.id, receivers: [i.owner_id], payload });
          n++;
        } else if (i.due_date < today && isWorkday(today, cal) && i.reminded_on !== today) {
          this.db.prepare('UPDATE site_issues SET reminded_on = ? WHERE id = ?').run(today, i.id);
          const lead = !i.lead_notified_at && addDays(i.due_date, 3) <= today;
          if (lead) this.db.prepare('UPDATE site_issues SET lead_notified_at = ? WHERE id = ?').run(now.toISOString(), i.id);
          this.emit('SITE_ISSUE_OVERDUE', { bizType: 'SITE_ISSUE', bizId: i.id, receivers: [i.owner_id, ...(lead ? this.deps.siteManagerIds() : [])], payload: { ...payload, escalated: lead } });
          n++;
        }
      }
    });
    return n;
  }
}
