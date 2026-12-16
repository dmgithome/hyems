// --------------------------------------------
// 维修时限与现场 / 返厂（S6 需求 10、11、12）：响应、到场扫码、挂起 / 恢复、已恢复（院方确认关闭）、
// 调级、改模式、改派、取消、返厂三种去向、送修单；只追加的维修日志；时限调度与升级
// --------------------------------------------
import {
  CAUSE_LABELS,
  DEFAULT_SLA,
  DEPOT_DESTINATION_LABELS,
  escalationStage,
  escalationTargets,
  HOLD_REASON_LABELS,
  REPAIR_LEVEL_LABELS,
  REPAIR_MODE_LABELS,
  repairSlaState,
  validateSlaConfig,
  type DepotDestination,
  type RepairMode,
  type SlaConfig,
} from '../../shared/domain/repairSla';
import { parseScanText } from '../../shared/domain/deviceCode';
import { REPAIR_STATUS_LABEL } from '../../shared/domain/repairFlow';
import { addWorkHours, dailyWorkHours, localDate } from '../../shared/domain/workCalendar';
import { currentUser } from '../auth';
import { FlowError } from '../flow/common';
import { parseJson, SiteCore } from './core';
import type { SiteConfirmResult, SiteConfirmService } from './confirm';
import type { ProfileService } from './profiles';

export class RepairOps extends SiteCore {
  confirm!: SiteConfirmService;
  profiles!: ProfileService;

  // ---------------- 设置 ----------------
  sla(): SlaConfig {
    return { ...DEFAULT_SLA, ...parseJson<Partial<SlaConfig>>((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'repair_sla'`).get() as any)?.value, {}) };
  }

  saveSla(input: Partial<SlaConfig>) {
    const err = validateSlaConfig(input);
    if (err) throw new FlowError(400, err);
    const next = { ...this.sla(), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v != null).map(([k, v]) => [k, Number(v)])) };
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('repair_sla', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(JSON.stringify(next), this.actor().id, this.now());
    return next;
  }

  levelRules() {
    return this.db.prepare('SELECT * FROM repair_level_rules ORDER BY device_category, symptom').all();
  }

  saveLevelRules(rules: Array<{ device_category: string; symptom: string; level: number }>) {
    if (!Array.isArray(rules)) throw new FlowError(400, '规则格式不正确');
    for (const r of rules) if (!r.device_category || !r.symptom || ![1, 2, 3].includes(Number(r.level))) throw new FlowError(400, '每条规则须有设备类别、故障现象与级别（1～3）');
    this.tx(() => {
      this.db.prepare('DELETE FROM repair_level_rules').run();
      const ins = this.db.prepare('INSERT INTO repair_level_rules (device_category, symptom, level) VALUES (?, ?, ?)');
      for (const r of rules) ins.run(r.device_category, String(r.symptom).trim(), Number(r.level));
    });
    return this.levelRules();
  }

  // ---------------- 读取 ----------------
  private ticket(id: number) {
    const t = this.db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(id) as any;
    if (!t) throw new FlowError(404, '维修工单不存在');
    return t;
  }

  private open(id: number) {
    const t = this.ticket(id);
    if (t.status_id === 'COMPLETED') throw new FlowError(409, '工单已完成，如问题复现请重新打开');
    if (t.status_id === 'CANCELLED') throw new FlowError(409, '工单已取消');
    return t;
  }

  /** 工程师本人、运维负责人、受理人可操作 */
  private assertHandler(t: any) {
    const me = this.me();
    if (me.id === 0 || me.id === t.technician_id || this.isOpsLead()) return;
    const p = this.profile(t.terminal_customer_id);
    if (p?.dispatcher_id === me.id || (!t.technician_id && currentUser()?.permissions.has('repair.edit'))) return;
    throw new FlowError(403, '只有处理工程师或运维负责人可以操作');
  }

  log(ticketId: number, action: string, comment?: string | null, payload?: Record<string, unknown>) {
    const u = currentUser();
    this.db.prepare('INSERT INTO repair_logs (ticket_id, action, operator_id, operator, source, comment, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ticketId, action, this.actor().id, u ? this.actor().name : '系统', u ? (u.client === 'MOBILE' ? 'MOBILE' : 'PC') : 'SYSTEM', comment ?? null, payload ? JSON.stringify(payload) : null, this.now());
    this.deps.logRepair(ticketId, action, comment ?? action);
  }

  slaView(t: any, now = new Date()) {
    const s = repairSlaState({
      reported_at: t.reported_at ?? `${t.created_at}T00:00:00+08:00`, responded_at: t.responded_at ?? t.accepted_at, need_onsite: t.need_onsite == null ? null : Boolean(t.need_onsite),
      onsite_at: t.onsite_at, recovered_at: t.recovered_at, hold_minutes: t.hold_minutes, hold_started_at: t.hold_started_at,
    }, this.sla(), now, this.deps.calendar());
    return { ...s, level: t.level ?? 2, level_label: REPAIR_LEVEL_LABELS[(t.level ?? 2) as 1 | 2 | 3], mode: (t.repair_mode || 'DEPOT') as RepairMode, mode_label: REPAIR_MODE_LABELS[(t.repair_mode || 'DEPOT') as RepairMode], escalation_level: t.escalation_level ?? 0 };
  }

  view(id: number) {
    const t = this.ticket(id);
    return {
      ...t,
      recover_photo_ids: parseJson<number[]>(t.recover_photo_ids, []),
      sla: this.slaView(t),
      hold_reason_label: t.hold_reason ? HOLD_REASON_LABELS[t.hold_reason] ?? t.hold_reason : null,
      cause_label: t.cause_code ? CAUSE_LABELS[t.cause_code] ?? t.cause_code : null,
      depot_destination_label: t.depot_destination ? DEPOT_DESTINATION_LABELS[t.depot_destination as DepotDestination] : null,
      logs: this.db.prepare('SELECT * FROM repair_logs WHERE ticket_id = ? ORDER BY id').all(id),
      confirmations: this.confirm.list('REPAIR', id),
      repair_outs: this.listOuts({ ticket_id: id }),
    };
  }

  // ---------------- 处理步骤 ----------------
  /** 有效响应：初步判断、临时措施、是否需要到场（S4 接单同时记响应） */
  respond(id: number, input: { judgement?: string; workaround?: string; need_onsite?: boolean }) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!input.judgement || !String(input.judgement).trim()) throw new FlowError(400, '请填写初步判断');
    if (!input.workaround || !String(input.workaround).trim()) throw new FlowError(400, '请填写临时措施');
    if (typeof input.need_onsite !== 'boolean') throw new FlowError(400, '请选择是否需要到场');
    if (t.responded_at) throw new FlowError(409, '已记录有效响应');
    this.tx(() => {
      if (t.status_id === 'PENDING') this.deps.repairs.accept(id);
      this.db.prepare('UPDATE repair_tickets SET responded_at = ?, judgement = ?, workaround = ?, need_onsite = ? WHERE id = ?')
        .run(this.now(), String(input.judgement).trim(), String(input.workaround).trim(), input.need_onsite ? 1 : 0, id);
      this.log(id, 'RESPOND', `初步判断：${input.judgement}；临时措施：${input.workaround}；${input.need_onsite ? '需要到场' : '远程处理'}`);
    });
    return this.view(id);
  }

  /** 到场：扫故障设备二维码记录时间 */
  onsite(id: number, input: { device_code?: string }) {
    const t = this.open(id);
    this.assertHandler(t);
    const raw = String(input.device_code ?? '').trim();
    const parsed = parseScanText(raw);
    const sn = parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value;
    if (!sn || sn.toUpperCase() !== String(t.device_sn).toUpperCase()) throw new FlowError(400, '请扫描故障设备的二维码');
    if (t.onsite_at) throw new FlowError(409, '已记录到场');
    this.tx(() => {
      if (t.status_id === 'PENDING') this.deps.repairs.accept(id);
      this.db.prepare('UPDATE repair_tickets SET onsite_at = ?, responded_at = COALESCE(responded_at, ?) WHERE id = ?').run(this.now(), this.now(), id);
      this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE serial_number = ?').run(this.now(), t.device_sn);
      this.log(id, 'ONSITE', '扫码到场');
    });
    return this.view(id);
  }

  hold(id: number, input: { reason?: string; note?: string }) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!input.reason || !HOLD_REASON_LABELS[input.reason]) throw new FlowError(400, '请选择挂起原因：等备件 / 等医院条件 / 返厂中');
    if (t.hold_started_at) throw new FlowError(409, '工单已挂起');
    if (t.recovered_at) throw new FlowError(409, '已恢复，等待院方确认');
    this.tx(() => {
      this.db.prepare('UPDATE repair_tickets SET hold_reason = ?, hold_started_at = ?, hold_alerted_at = NULL WHERE id = ?').run(input.reason, this.now(), id);
      this.log(id, 'HOLD', `${HOLD_REASON_LABELS[input.reason!]}${input.note ? `：${input.note}` : ''}`);
    });
    return this.view(id);
  }

  resume(id: number) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!t.hold_started_at) throw new FlowError(409, '工单未挂起');
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(t.hold_started_at)) / 60_000));
    this.tx(() => {
      this.db.prepare('UPDATE repair_tickets SET hold_minutes = COALESCE(hold_minutes, 0) + ?, hold_started_at = NULL, hold_reason = NULL WHERE id = ?').run(minutes, id);
      this.log(id, 'RESUME', `挂起 ${minutes} 分钟后恢复处理`);
    });
    return this.view(id);
  }

  /** 已恢复：原因分类、处理措施、复测照片；之后发起院方确认，确认后关闭 */
  recover(id: number, input: { cause_code?: string; measure?: string; photo_ids?: number[]; problem_category?: string }) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!input.cause_code || !CAUSE_LABELS[input.cause_code]) throw new FlowError(400, '请选择故障原因');
    if (!input.measure || !String(input.measure).trim()) throw new FlowError(400, '请填写处理措施');
    if (!input.photo_ids || input.photo_ids.length === 0) throw new FlowError(400, '请上传复测照片');
    if (t.recovered_at) throw new FlowError(409, '已登记恢复');
    if ((t.repair_mode || 'DEPOT') === 'DEPOT') throw new FlowError(409, '返厂维修请登记去向（送回原医院 / 入库 / 报废）');
    this.tx(() => {
      if (t.status_id === 'PENDING') this.deps.repairs.accept(id);
      const holding = t.hold_started_at ? Math.max(0, Math.round((Date.now() - Date.parse(t.hold_started_at)) / 60_000)) : 0;
      this.db.prepare(`UPDATE repair_tickets SET recovered_at = ?, cause_code = ?, measure = ?, recover_photo_ids = ?, hold_minutes = COALESCE(hold_minutes, 0) + ?, hold_started_at = NULL,
        problem_category = COALESCE(?, problem_category, 'HARDWARE'), fault_reason = COALESCE(fault_reason, ?), solution = COALESCE(solution, ?), result_notes = COALESCE(result_notes, ?) WHERE id = ?`)
        .run(this.now(), input.cause_code, String(input.measure).trim(), JSON.stringify(input.photo_ids), holding, input.problem_category ?? null, CAUSE_LABELS[input.cause_code!], String(input.measure).trim(), String(input.measure).trim(), id);
      this.log(id, 'RECOVER', `${CAUSE_LABELS[input.cause_code!]}：${input.measure}`);
    });
    return this.view(id);
  }

  /** 院方确认回调：关闭工单 */
  closedByConfirm(id: number, result: SiteConfirmResult, info: { signer_name?: string | null; note?: string | null }) {
    const t = this.ticket(id);
    if (t.status_id === 'COMPLETED') return;
    this.deps.repairs.complete(id, { result_notes: t.result_notes || t.measure || '已恢复' });
    this.db.prepare('UPDATE repair_tickets SET closed_at = ?, close_mode = ? WHERE id = ?').run(this.now(), result === 'CONFIRMED' ? 'CONFIRMED' : 'UNCONFIRMED', id);
    this.log(id, 'CLOSE', result === 'CONFIRMED' ? `院方确认关闭${info.signer_name ? `（${info.signer_name}）` : ''}` : `院方未确认关闭：${info.note ?? ''}`);
  }

  assertCanConfirm(id: number) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!t.recovered_at) throw new FlowError(409, '请先登记“已恢复”');
  }

  setLevel(id: number, level: number, reason: string) {
    const t = this.open(id);
    this.assertHandler(t);
    if (![1, 2, 3].includes(Number(level))) throw new FlowError(400, '级别只能是一、二、三级');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写调级原因');
    if (Number(level) === Number(t.level)) throw new FlowError(400, '级别未变化');
    this.tx(() => {
      this.db.prepare('UPDATE repair_tickets SET level = ?, level_reason = ? WHERE id = ?').run(Number(level), String(reason).trim(), id);
      this.log(id, Number(level) < Number(t.level ?? 2) ? 'UPGRADE' : 'DOWNGRADE', `${REPAIR_LEVEL_LABELS[(t.level ?? 2) as 1 | 2 | 3]} → ${REPAIR_LEVEL_LABELS[Number(level) as 1 | 2 | 3]}：${reason}`);
      if (Number(level) === 1) {
        this.emit('REPAIR_LEVEL1', { bizType: 'REPAIR', bizId: id, urgent: true, receivers: [t.technician_id ?? 0, ...this.deps.siteManagerIds(), ...this.siteStaff(t.terminal_customer_id)], payload: { repair_id: id, ticket_no: t.ticket_no, model_name: t.product_name, sn: t.device_sn, terminal_customer_name: t.terminal_customer_name, issue: t.issue_description, sms: true } });
      }
    });
    return this.view(id);
  }

  /** 改为返厂维修：登记取回日期，设备库存状态“维修中”并移入维修区（S5）；记下原状态以便送回 */
  setMode(id: number, input: { mode?: string; pickup_at?: string; reason?: string }) {
    const t = this.open(id);
    this.assertHandler(t);
    if (input.mode !== 'DEPOT' && input.mode !== 'ONSITE') throw new FlowError(400, '维修方式只能是现场或返厂');
    if (input.mode === (t.repair_mode || 'DEPOT')) throw new FlowError(400, '维修方式未变化');
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写原因');
    // 已登记恢复的等院方确认关闭；改成返厂后就只能经“返厂完成”关闭，两条路不能混用（WP5）
    if (t.recovered_at) throw new FlowError(409, '已登记恢复，等待院方确认，不能再改维修方式');
    const d = this.device(t.device_sn);
    this.tx(() => {
      if (input.mode === 'DEPOT') {
        const pickup = input.pickup_at || this.today();
        const repairWh = this.deps.warehouse.ledger.systemWarehouse('REPAIR');
        this.db.prepare('UPDATE repair_tickets SET repair_mode = ?, depot_pickup_at = ?, depot_prev_status = ?, depot_prev_warehouse_id = ?, depot_prev_location = ? WHERE id = ?')
          .run('DEPOT', pickup, d.status_id, d.warehouse_id ?? null, d.location ?? null, id);
        this.db.prepare(`UPDATE devices SET status_id = 'REPAIR', status_name = '维修中', warehouse_id = ?, bin_id = 0 WHERE id = ?`).run(repairWh.id, d.id);
        this.log(id, 'SET_MODE', `改为返厂维修，${pickup} 取回：${input.reason}`);
      } else {
        if (d.status_id === 'REPAIR') this.restoreDevice(t, d);
        this.db.prepare(`UPDATE repair_tickets SET repair_mode = 'ONSITE' WHERE id = ?`).run(id);
        this.log(id, 'SET_MODE', `改为现场维修：${input.reason}`);
      }
    });
    return this.view(id);
  }

  /** 恢复返厂前的库存状态与位置 */
  private restoreDevice(t: any, d: any) {
    const prev = t.depot_prev_status || 'SOLD';
    // 返厂前记录过原状态时按原样恢复仓库（已售出 / 借出的设备原本可能没有仓库）
    this.db.prepare(`UPDATE devices SET status_id = ?, status_name = ?, warehouse_id = ?, location = COALESCE(?, location) WHERE id = ?`)
      .run(prev, { SOLD: '已售出', LOAN: '借出中', STOCK: '在库' }[prev as 'SOLD'] ?? prev, t.depot_prev_status ? t.depot_prev_warehouse_id ?? null : d.warehouse_id ?? null, t.depot_prev_location ?? null, d.id);
  }

  /** 返厂维修完成：送回原医院 / 入库 / 报废 */
  depotComplete(id: number, input: { destination?: string; result_notes?: string; problem_category?: string }) {
    const t = this.open(id);
    this.assertHandler(t);
    if ((t.repair_mode || 'DEPOT') !== 'DEPOT') throw new FlowError(409, '现场维修请登记“已恢复”并发起院方确认');
    const dest = input.destination as DepotDestination;
    if (!DEPOT_DESTINATION_LABELS[dest]) throw new FlowError(400, '请选择去向：送回原医院、入库或报废');
    const notes = String(input.result_notes ?? t.result_notes ?? '').trim();
    if (!notes) throw new FlowError(400, '请填写维修结果');
    const d = this.device(t.device_sn);
    this.tx(() => {
      if (t.status_id === 'PENDING') this.deps.repairs.accept(id);
      if (dest === 'BACK_TO_SITE') {
        this.restoreDevice(t, d);
      } else if (dest === 'TO_STOCK') {
        // 入库：经库存账进总仓，原销售合同关系保留在时间线
        const hq = this.deps.warehouse.ledger.defaultWarehouse();
        this.deps.warehouse.ledger.postStockDocument({ prefix: 'WR', business_type: 'REPAIR_STOCK_IN', direction: 'IN', ref_type: 'REPAIR', ref_id: id, remarks: `返厂维修入库 ${t.ticket_no}`, lines: [{ product_id: d.product_model_id, serial_numbers: [d.serial_number], from: null, to: { warehouse_id: hq.id, bin_id: 0 } }] });
        this.db.prepare('UPDATE devices SET sales_contract_id = NULL, current_company_name = NULL WHERE id = ?').run(d.id);
        this.profiles.onWithdrawn([d.serial_number], `返厂维修后入库（${t.ticket_no}）`);
      } else {
        // 报废：先入维修区，再生成报废单（经报废确认环节）
        const repairWh = this.deps.warehouse.ledger.systemWarehouse('REPAIR');
        this.deps.warehouse.ledger.postStockDocument({ prefix: 'WR', business_type: 'REPAIR_STOCK_IN', direction: 'IN', ref_type: 'REPAIR', ref_id: id, remarks: `返厂维修待报废 ${t.ticket_no}`, lines: [{ product_id: d.product_model_id, serial_numbers: [d.serial_number], from: null, to: { warehouse_id: repairWh.id, bin_id: 0 } }] });
        this.db.prepare('UPDATE devices SET sales_contract_id = NULL, current_company_name = NULL WHERE id = ?').run(d.id);
        const scrap = this.deps.warehouse.wh.createScrap({ reason_code: 'DAMAGED', opinion: `维修工单 ${t.ticket_no}：${notes}`, lines: [{ serial_number: d.serial_number }] });
        this.db.prepare('UPDATE repair_tickets SET depot_scrap_order_id = ? WHERE id = ?').run(scrap.id, id);
        this.profiles.onWithdrawn([d.serial_number], `返厂维修后报废（${t.ticket_no}）`);
      }
      this.db.prepare('UPDATE repair_tickets SET depot_destination = ?, recovered_at = COALESCE(recovered_at, ?) WHERE id = ?').run(dest, this.now(), id);
      // 设备已按去向处理，完成时不再“回库”
      this.deps.repairs.complete(id, { result_notes: notes, problem_category: input.problem_category || t.problem_category || 'HARDWARE' }, { depot: true });
      this.log(id, 'DEPOT_COMPLETE', `去向：${DEPOT_DESTINATION_LABELS[dest]}；${notes}`);
    });
    return this.view(id);
  }

  reassign(id: number, toUserId: number, reason: string) {
    const t = this.open(id);
    const me = this.me();
    if (!this.isOpsLead() && me.id !== t.technician_id) throw new FlowError(403, '只有运维负责人或当前工程师可以改派');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写改派原因');
    const u = this.db.prepare(`SELECT id, display_name FROM users WHERE id = ? AND status = 'ACTIVE'`).get(Number(toUserId)) as any;
    if (!u) throw new FlowError(400, '工程师需为在职用户');
    this.tx(() => {
      // 负责人随工程师变更，改派后新工程师按数据范围可见
      this.db.prepare('UPDATE repair_tickets SET technician_id = ?, technician = ?, owner_id = ? WHERE id = ?').run(u.id, u.display_name, u.id, id);
      this.log(id, 'REASSIGN', `${t.technician ?? '未指派'} → ${u.display_name}：${reason}`);
      this.emit('REPAIR_ASSIGNED', { bizType: 'REPAIR', bizId: id, urgent: Number(t.level) === 1, receivers: [u.id], payload: { repair_id: id, ticket_no: t.ticket_no, model_name: t.product_name, terminal_customer_name: t.terminal_customer_name, issue: t.issue_description, reason } });
    });
    return this.view(id);
  }

  /** 误报取消：原因必填，返厂中的设备恢复原状态，通知报修人 */
  cancel(id: number, reason: string) {
    const t = this.open(id);
    this.assertHandler(t);
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写取消原因');
    const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(t.device_sn) as any;
    this.tx(() => {
      if (d && (t.repair_mode || 'DEPOT') === 'DEPOT' && d.status_id === 'REPAIR') this.restoreDevice(t, d);
      this.db.prepare(`UPDATE repair_tickets SET status_id = 'CANCELLED', status_name = ?, cancel_reason = ?, closed_at = ?, close_mode = 'CANCELLED' WHERE id = ?`).run(REPAIR_STATUS_LABEL.CANCELLED, String(reason).trim(), this.now(), id);
      this.log(id, 'CANCEL', reason);
    });
    if (t.reporter_phone) this.deps.sms(t.reporter_phone, '报修已取消', `${t.ticket_no} 已取消：${String(reason).trim()}`, '');
    return this.view(id);
  }

  // ---------------- 送修单（给供应商） ----------------
  listOuts(filter: { status?: string | null; ticket_id?: number | null }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status) { where.push('o.status = ?'); params.push(filter.status); }
    if (filter.ticket_id) { where.push('o.ticket_id = ?'); params.push(filter.ticket_id); }
    return (this.db.prepare(`SELECT o.*, c.name AS supplier_name, t.ticket_no, d.serial_number AS device_sn, d.model_name FROM repair_outs o LEFT JOIN companies c ON c.id = o.supplier_id LEFT JOIN repair_tickets t ON t.id = o.ticket_id LEFT JOIN devices d ON d.id = o.device_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY o.id DESC`).all(...params) as any[])
      .map((o) => ({ ...o, overdue: ['SENT'].includes(o.status) && o.eta && o.eta < this.today() }));
  }

  createOut(input: { ticket_id?: number; device_id?: number; part_product_id?: number; part_sn?: string; supplier_id?: number; eta?: string }) {
    if (!(Number(input.supplier_id) > 0) || !this.db.prepare(`SELECT 1 FROM companies WHERE id = ?`).get(Number(input.supplier_id))) throw new FlowError(400, '请选择供应商');
    const t = input.ticket_id ? this.ticket(Number(input.ticket_id)) : null;
    const d = input.device_id ? this.device(Number(input.device_id)) : t ? (this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(t.device_sn) as any) : null;
    if (!d && !input.part_sn && !input.part_product_id) throw new FlowError(400, '请选择送修的设备或部件');
    // 是否在供应商质保内：设备采购合同质保截止 ≥ 今天
    const pc = d?.purchase_contract_id ? (this.db.prepare('SELECT warranty_end_date FROM purchase_contracts WHERE id = ?').get(d.purchase_contract_id) as any) : null;
    const inWarranty = Boolean(pc?.warranty_end_date && String(pc.warranty_end_date).slice(0, 10) >= this.today());
    const id = Number(this.db.prepare(`INSERT INTO repair_outs (out_no, ticket_id, device_id, part_product_id, part_sn, supplier_id, in_supplier_warranty, eta, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`)
      .run(this.dailyNo('repair_outs', 'out_no', 'FX'), t?.id ?? null, d?.id ?? null, input.part_product_id ?? null, input.part_sn ?? null, Number(input.supplier_id), inWarranty ? 1 : 0, input.eta ?? null, this.actor().id, this.now()).lastInsertRowid);
    if (t) this.log(t.id, 'REPAIR_OUT', `送修供应商（${inWarranty ? '质保内' : '质保外'}）`);
    return this.listOuts({}).find((o) => o.id === id);
  }

  sendOut(id: number, input: { sent_at?: string; waybill?: string; eta?: string }) {
    const o = this.db.prepare('SELECT * FROM repair_outs WHERE id = ?').get(id) as any;
    if (!o) throw new FlowError(404, '送修单不存在');
    if (o.status !== 'PENDING') throw new FlowError(409, '送修单已发出');
    if (!input.eta && !o.eta) throw new FlowError(400, '请填写预计返回日期');
    this.db.prepare(`UPDATE repair_outs SET status = 'SENT', sent_at = ?, waybill = ?, eta = COALESCE(?, eta) WHERE id = ?`).run(input.sent_at || this.today(), input.waybill ?? null, input.eta ?? null, id);
    return this.listOuts({}).find((x) => x.id === id);
  }

  returnOut(id: number, input: { returned_at?: string; result?: string; fee?: number }) {
    const o = this.db.prepare('SELECT * FROM repair_outs WHERE id = ?').get(id) as any;
    if (!o) throw new FlowError(404, '送修单不存在');
    if (o.status !== 'SENT') throw new FlowError(409, '送修单未发出或已返回');
    if (!input.result || !String(input.result).trim()) throw new FlowError(400, '请填写维修结果');
    if (input.fee != null && !(Number(input.fee) >= 0)) throw new FlowError(400, '费用不能为负');
    this.db.prepare(`UPDATE repair_outs SET status = 'RETURNED', returned_at = ?, result = ?, fee = ? WHERE id = ?`).run(input.returned_at || this.today(), String(input.result).trim(), input.fee ?? null, id);
    if (o.ticket_id) this.log(o.ticket_id, 'REPAIR_OUT_RETURN', `供应商返回：${input.result}`);
    return this.listOuts({}).find((x) => x.id === id);
  }

  // ---------------- 调度（每 5 分钟） ----------------
  runScheduler(now = new Date()) {
    const cfg = this.sla();
    const cal = this.deps.calendar();
    const siteManagers = this.deps.siteManagerIds();
    const interveneLeads = this.deps.warehouse.wh.usersWithPermission('flow.intervene');
    const managerOf = new Map<number, number | null>(
      (this.db.prepare(`SELECT u.id, u.manager_id FROM users u LEFT JOIN users m ON m.id = u.manager_id AND m.status = 'ACTIVE'`).all() as any[])
        .map((r) => [r.id as number, (r.manager_id ?? null) as number | null])
    );
    const counts = { warned: 0, escalated: 0, onsite: 0, hold: 0 };
    this.tx(() => {
      for (const t of this.db.prepare(`SELECT * FROM repair_tickets WHERE status_id IN ('PENDING', 'PROCESSING')`).all() as any[]) {
        const reported = t.reported_at ?? `${t.created_at}T00:00:00+08:00`;
        const s = repairSlaState({ reported_at: reported, responded_at: t.responded_at ?? t.accepted_at, need_onsite: t.need_onsite == null ? null : Boolean(t.need_onsite), onsite_at: t.onsite_at }, cfg, now, cal);
        const urgent = Number(t.level) === 1;
        const base = { repair_id: t.id, ticket_no: t.ticket_no, model_name: t.product_name, terminal_customer_name: t.terminal_customer_name, level: t.level ?? 2 };
        const responded = Boolean(t.responded_at ?? t.accepted_at);
        const engId = t.technician_id ?? this.engineerOf(t.terminal_customer_id);
        // 响应到期前 30 分钟提醒工程师
        if (!responded && !t.response_warned_at && s.response.due && Date.parse(s.response.due) - now.getTime() <= 30 * 60_000 && Date.parse(s.response.due) > now.getTime()) {
          this.db.prepare('UPDATE repair_tickets SET response_warned_at = ? WHERE id = ?').run(now.toISOString(), t.id);
          this.emit('REPAIR_RESPONSE_DUE', { bizType: 'REPAIR', bizId: t.id, urgent, receivers: [engId ?? 0], payload: { ...base, due_at: s.response.due } });
          counts.warned++;
        }
        // 无人响应：超时升级运维主管，再过 2 小时升级直属上级 / 流程干预主管（不硬编码角色编码）
        const stage = responded ? 0 : escalationStage({ reported_at: reported }, cfg, now);
        if (stage > Number(t.escalation_level || 0)) {
          this.db.prepare('UPDATE repair_tickets SET escalation_level = ? WHERE id = ?').run(stage, t.id);
          this.log(t.id, 'ESCALATE', stage === 1 ? '响应超时，升级给运维主管' : '响应超时 2 小时，升级给上级主管');
          const directMgr = engId ? managerOf.get(engId) ?? null : null;
          this.emit('REPAIR_ESCALATED', {
            bizType: 'REPAIR', bizId: t.id, urgent,
            receivers: escalationTargets(stage, {
              engineer_id: engId,
              site_manager_ids: siteManagers,
              escalate_manager_ids: directMgr ? [directMgr, ...interveneLeads] : interveneLeads,
            }),
            payload: { ...base, stage, overdue_minutes: s.response.overdue_minutes },
          });
          counts.escalated++;
        }
        // 到场：到期前 12 小时提醒；超时提醒运维主管
        if (s.onsite.due && !t.onsite_at && t.need_onsite) {
          const left = Date.parse(s.onsite.due) - now.getTime();
          if (!t.onsite_warned_at && left <= 12 * 3_600_000 && left > 0) {
            this.db.prepare('UPDATE repair_tickets SET onsite_warned_at = ? WHERE id = ?').run(now.toISOString(), t.id);
            this.emit('REPAIR_ONSITE_DUE', { bizType: 'REPAIR', bizId: t.id, urgent, receivers: [t.technician_id ?? 0], payload: { ...base, due_at: s.onsite.due } });
            counts.onsite++;
          } else if (!t.onsite_overdue_at && left <= 0) {
            this.db.prepare('UPDATE repair_tickets SET onsite_overdue_at = ? WHERE id = ?').run(now.toISOString(), t.id);
            this.log(t.id, 'ONSITE_OVERDUE', '到场超时，升级给运维主管');
            this.emit('REPAIR_ONSITE_OVERDUE', { bizType: 'REPAIR', bizId: t.id, urgent, receivers: [t.technician_id ?? 0, ...siteManagers], payload: { ...base, overdue_minutes: s.onsite.overdue_minutes } });
            counts.onsite++;
          }
        }
        // 挂起超过 N 个工作日提醒运维主管
        if (t.hold_started_at && !t.hold_alerted_at && addWorkHours(t.hold_started_at, cfg.hold_alert_workdays * dailyWorkHours(cal), cal).getTime() <= now.getTime()) {
          this.db.prepare('UPDATE repair_tickets SET hold_alerted_at = ? WHERE id = ?').run(now.toISOString(), t.id);
          this.emit('REPAIR_HOLD_LONG', { bizType: 'REPAIR', bizId: t.id, receivers: [...siteManagers, t.technician_id ?? 0], payload: { ...base, hold_reason: HOLD_REASON_LABELS[t.hold_reason] ?? t.hold_reason, since: t.hold_started_at } });
          counts.hold++;
        }
      }
    });
    return counts;
  }

  /** 每日：送修超过预计返回日期 */
  runOutReminders(now = new Date()) {
    const today = localDate(now.getTime(), this.deps.calendar());
    let n = 0;
    for (const o of this.db.prepare(`SELECT * FROM repair_outs WHERE status = 'SENT' AND eta IS NOT NULL AND eta < ? AND COALESCE(overdue_notified_on, '') <> ?`).all(today, today) as any[]) {
      this.db.prepare('UPDATE repair_outs SET overdue_notified_on = ? WHERE id = ?').run(today, o.id);
      this.emit('REPAIR_OUT_OVERDUE', { bizType: 'REPAIR_OUT', bizId: o.id, receivers: [o.created_by ?? 0, ...this.deps.siteManagerIds()], payload: { out_no: o.out_no, eta: o.eta, supplier: (this.db.prepare('SELECT name FROM companies WHERE id = ?').get(o.supplier_id) as any)?.name ?? '' } });
      n++;
    }
    return n;
  }
}
