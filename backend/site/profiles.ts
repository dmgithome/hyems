// --------------------------------------------
// 运维档案、安装位置、设备类别、运行状态（S6 需求 1、2、3、13）
// --------------------------------------------
import {
  DEPT_TYPE_LABELS,
  DEVICE_CATEGORY_LABELS,
  nextOperationStatus,
  OPERATION_STATUS_LABELS,
  profileGaps,
  SALES_SCALE_OPTIONS,
  SUSPEND_SPECIAL_CHECK_DAYS,
  type OperationEvent,
  type OperationStatus,
} from '../../shared/domain/siteOps';
import { writeOrgLog } from '../auth';
import { FlowError } from '../flow/common';
import { parseJson, SiteCore } from './core';

const PROFILE_FIELDS = ['hospital_owner_name', 'hospital_owner_phone', 'site_staff_ids', 'engineer_id', 'dispatcher_id', 'service_phone', 'sales_scale', 'managed_scopes', 'responsibility_attachment_id', 'self_check_attachment_id'] as const;
const FIELD_LABELS: Record<string, string> = {
  hospital_owner_name: '院内设备责任人', hospital_owner_phone: '责任人手机', site_staff_ids: '驻场人员', engineer_id: '默认运维工程师',
  dispatcher_id: '报修受理人', service_phone: '售后电话', sales_scale: '耗材年销售额档次', managed_scopes: '管理范围',
  responsibility_attachment_id: '责任确认书', self_check_attachment_id: '配置适配性自查表',
};

export class ProfileService extends SiteCore {
  // ---------------- 运维档案 ----------------
  getProfile(terminalId: number) {
    const t = this.terminal(terminalId);
    if (!t) throw new FlowError(404, '终端客户不存在');
    const p = this.profile(terminalId);
    const devices = this.db.prepare(`SELECT operation_status, COUNT(*) AS n FROM devices WHERE id IN (${this.deviceIdsSql()}) GROUP BY operation_status`).all(terminalId, terminalId, terminalId) as any[];
    return {
      terminal_customer_id: terminalId,
      terminal_customer_name: t.name,
      ...(p ?? { site_staff_ids: [], managed_scopes: [] }),
      engineer_name: p?.engineer_id ? this.userName(p.engineer_id) : null,
      dispatcher_name: p?.dispatcher_id ? this.userName(p.dispatcher_id) : null,
      site_staff_names: (p?.site_staff_ids ?? []).map((id: number) => this.userName(id)),
      gaps: profileGaps(p),
      device_counts: Object.fromEntries(devices.map((d) => [d.operation_status ?? 'NONE', d.n])),
      locations: this.listLocations(terminalId),
    };
  }

  /** 设备属于某终端客户的 SQL（按安装位置、销售合同、借出单） */
  deviceIdsSql() {
    return `
      SELECT d.id FROM devices d LEFT JOIN site_locations l ON l.id = d.site_location_id LEFT JOIN sales_contracts c ON c.id = d.sales_contract_id
      WHERE l.terminal_customer_id = ? OR (d.site_location_id IS NULL AND c.terminal_customer_id = ?)
        OR (d.site_location_id IS NULL AND d.sales_contract_id IS NULL AND EXISTS (SELECT 1 FROM loan_orders o WHERE o.status = 'ACTIVE' AND o.terminal_customer_id = ? AND o.device_sn_list LIKE '%"' || d.serial_number || '"%'))
    `;
  }

  /** 全部医院（companies 中的终端客户），有没有建档案都列出 */
  listProfiles() {
    const terminals = this.db.prepare(`SELECT id, name FROM companies WHERE type_code = 'TERMINAL_CUSTOMER' ORDER BY name`).all() as any[];
    return terminals.map((t) => {
      const p = this.profile(t.id);
      const inUse = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE operation_status IN ('TRIAL', 'IN_USE') AND id IN (${this.deviceIdsSql()})`).get(t.id, t.id, t.id) as any).n);
      return {
        terminal_customer_id: t.id, terminal_customer_name: t.name, has_profile: Boolean(p),
        hospital_owner_name: p?.hospital_owner_name ?? null, engineer_id: p?.engineer_id ?? null, engineer_name: p?.engineer_id ? this.userName(p.engineer_id) : null,
        site_staff_names: (p?.site_staff_ids ?? []).map((id: number) => this.userName(id)), gaps: profileGaps(p), in_use: inUse,
      };
    });
  }

  saveProfile(terminalId: number, input: Record<string, any>, opts: { transfer_open_work?: boolean } = {}) {
    const t = this.terminal(terminalId);
    if (!t) throw new FlowError(404, '终端客户不存在');
    const active = new Set((this.db.prepare(`SELECT id FROM users WHERE status = 'ACTIVE'`).all() as any[]).map((u) => u.id));
    for (const k of ['engineer_id', 'dispatcher_id'] as const) {
      if (input[k] != null && input[k] !== '' && !active.has(Number(input[k]))) throw new FlowError(400, `${FIELD_LABELS[k]}需为在职用户`);
    }
    if (input.site_staff_ids !== undefined && (!Array.isArray(input.site_staff_ids) || input.site_staff_ids.some((id: unknown) => !active.has(Number(id))))) throw new FlowError(400, '驻场人员需为在职用户');
    if (input.hospital_owner_phone && !/^1\d{10}$/.test(String(input.hospital_owner_phone).trim())) throw new FlowError(400, '责任人手机须为 11 位手机号');
    if (input.sales_scale && !SALES_SCALE_OPTIONS.includes(input.sales_scale)) throw new FlowError(400, '耗材年销售额档次不合法');
    if (input.managed_scopes !== undefined && (!Array.isArray(input.managed_scopes) || input.managed_scopes.some((s: unknown) => !['HIGH', 'LOW', 'REAGENT', 'GENERAL'].includes(String(s))))) throw new FlowError(400, '管理范围不合法');
    const before = this.profile(terminalId);
    const next: Record<string, any> = { ...(before ?? {}) };
    for (const k of PROFILE_FIELDS) if (input[k] !== undefined) next[k] = input[k] === '' ? null : input[k];
    const engineerChanged = before && input.engineer_id !== undefined && Number(input.engineer_id || 0) !== Number(before.engineer_id || 0);
    this.tx(() => {
      this.db.prepare(`
        INSERT INTO site_profiles (terminal_customer_id, hospital_owner_name, hospital_owner_phone, site_staff_ids, engineer_id, dispatcher_id, service_phone, sales_scale,
          managed_scopes, responsibility_attachment_id, self_check_attachment_id, self_check_year, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (terminal_customer_id) DO UPDATE SET hospital_owner_name = excluded.hospital_owner_name, hospital_owner_phone = excluded.hospital_owner_phone,
          site_staff_ids = excluded.site_staff_ids, engineer_id = excluded.engineer_id, dispatcher_id = excluded.dispatcher_id, service_phone = excluded.service_phone,
          sales_scale = excluded.sales_scale, managed_scopes = excluded.managed_scopes, responsibility_attachment_id = excluded.responsibility_attachment_id,
          self_check_attachment_id = excluded.self_check_attachment_id,
          self_check_year = CASE WHEN excluded.self_check_attachment_id IS NOT site_profiles.self_check_attachment_id THEN excluded.self_check_year ELSE site_profiles.self_check_year END,
          incomplete_notified_at = NULL, updated_by = excluded.updated_by, updated_at = excluded.updated_at
      `).run(
        terminalId, next.hospital_owner_name ?? null, next.hospital_owner_phone ?? null, JSON.stringify((next.site_staff_ids ?? []).map(Number)),
        next.engineer_id ? Number(next.engineer_id) : null, next.dispatcher_id ? Number(next.dispatcher_id) : null, next.service_phone ?? null, next.sales_scale ?? null,
        JSON.stringify(next.managed_scopes ?? []), next.responsibility_attachment_id ?? null, next.self_check_attachment_id ?? null,
        next.self_check_attachment_id ? Number(this.today().slice(0, 4)) : null, this.actor().id, this.now()
      );
      // 变更写操作日志（需求 1.3）
      for (const k of PROFILE_FIELDS) {
        if (input[k] === undefined) continue;
        const oldV = JSON.stringify(before?.[k] ?? null);
        const newV = JSON.stringify(next[k] ?? null);
        if (oldV !== newV) writeOrgLog(this.db, 'SITE_PROFILE', terminalId, 'UPDATE', `运维档案（${t.name}）${FIELD_LABELS[k]}变更`, { name: k, oldValue: oldV, newValue: newV });
      }
      // 默认工程师变更：可选把未完成的计划、工单、异常一并转给新工程师
      if (engineerChanged && opts.transfer_open_work && next.engineer_id) this.transferOpenWork(terminalId, Number(before!.engineer_id || 0), Number(next.engineer_id));
    });
    return this.getProfile(terminalId);
  }

  /** 预览：改默认工程师时有多少未完成工作 */
  openWorkOf(terminalId: number, engineerId: number) {
    const plans = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM maintenance_plans WHERE terminal_customer_id = ? AND engineer_id = ? AND status IN ('PENDING', 'OVERDUE')`).get(terminalId, engineerId) as any).n);
    const tickets = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE terminal_customer_id = ? AND technician_id = ? AND status_id IN ('PENDING', 'PROCESSING')`).get(terminalId, engineerId) as any).n);
    const issues = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM site_issues WHERE terminal_customer_id = ? AND owner_id = ? AND status = 'OPEN'`).get(terminalId, engineerId) as any).n);
    return { plans, tickets, issues };
  }

  private transferOpenWork(terminalId: number, from: number, to: number) {
    const name = this.userName(to);
    this.db.prepare(`UPDATE maintenance_plans SET engineer_id = ?, adjust_reason = '默认工程师变更' WHERE terminal_customer_id = ? AND engineer_id = ? AND status IN ('PENDING', 'OVERDUE')`).run(to, terminalId, from);
    const tickets = this.db.prepare(`SELECT id FROM repair_tickets WHERE terminal_customer_id = ? AND technician_id = ? AND status_id IN ('PENDING', 'PROCESSING')`).all(terminalId, from) as any[];
    for (const t of tickets) {
      this.db.prepare('UPDATE repair_tickets SET technician_id = ?, technician = ?, owner_id = ? WHERE id = ?').run(to, name, to, t.id);
      this.deps.logRepair(t.id, 'REASSIGN', `默认工程师变更，工单转给 ${name}`);
    }
    this.db.prepare(`UPDATE site_issues SET owner_id = ? WHERE terminal_customer_id = ? AND owner_id = ? AND status = 'OPEN'`).run(to, terminalId, from);
  }

  // ---------------- 安装位置 ----------------
  listLocations(terminalId: number, opts: { includeDisabled?: boolean } = {}) {
    return (this.db.prepare(`SELECT * FROM site_locations WHERE terminal_customer_id = ? ${opts.includeDisabled ? '' : "AND status = 'ACTIVE'"} ORDER BY campus, building_floor, dept_name`).all(terminalId) as any[])
      .map((l) => ({ ...l, dept_type_label: DEPT_TYPE_LABELS[l.dept_type as keyof typeof DEPT_TYPE_LABELS] ?? l.dept_type, text: this.locationText(l.id) }));
  }

  saveLocation(id: number | null, input: Record<string, any>) {
    if (!input.dept_name || !String(input.dept_name).trim()) throw new FlowError(400, '请填写科室名称');
    if (!Object.keys(DEPT_TYPE_LABELS).includes(String(input.dept_type))) throw new FlowError(400, '请选择科室类型');
    if (input.contact_phone && !/^[\d-]{7,20}$/.test(String(input.contact_phone).trim())) throw new FlowError(400, '科室联系电话格式不正确');
    const vals = [input.campus ?? null, input.building_floor ?? null, String(input.dept_name).trim(), input.dept_type, input.spot ?? null, input.contact_name ?? null, input.contact_phone ?? null];
    if (id) {
      const l = this.db.prepare('SELECT * FROM site_locations WHERE id = ?').get(id) as any;
      if (!l) throw new FlowError(404, '安装位置不存在');
      if (input.status === 'DISABLED' && this.db.prepare(`SELECT 1 FROM devices WHERE site_location_id = ? AND COALESCE(operation_status, '') NOT IN ('WITHDRAWN') LIMIT 1`).get(id)) {
        throw new FlowError(409, '该位置还有设备，请先搬迁或撤出');
      }
      this.db.prepare('UPDATE site_locations SET campus = ?, building_floor = ?, dept_name = ?, dept_type = ?, spot = ?, contact_name = ?, contact_phone = ?, status = COALESCE(?, status) WHERE id = ?').run(...vals, input.status ?? null, id);
      return this.listLocations(l.terminal_customer_id, { includeDisabled: true }).find((x) => x.id === id);
    }
    if (!(Number(input.terminal_customer_id) > 0)) throw new FlowError(400, '请选择终端客户');
    if (!this.terminal(Number(input.terminal_customer_id))) throw new FlowError(404, '终端客户不存在');
    const newId = Number(this.db.prepare('INSERT INTO site_locations (terminal_customer_id, campus, building_floor, dept_name, dept_type, spot, contact_name, contact_phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Number(input.terminal_customer_id), ...vals).lastInsertRowid);
    return this.listLocations(Number(input.terminal_customer_id)).find((x) => x.id === newId);
  }

  setDeviceCategory(productId: number, category: unknown) {
    if (category !== null && !Object.keys(DEVICE_CATEGORY_LABELS).includes(String(category))) throw new FlowError(400, '设备类别不合法');
    const r = this.db.prepare('UPDATE products SET device_category = ? WHERE id = ?').run(category ?? null, productId);
    if (r.changes === 0) throw new FlowError(404, '产品不存在');
    return this.db.prepare('SELECT id, model_name, device_category FROM products WHERE id = ?').get(productId);
  }

  // ---------------- 运行状态 ----------------
  /** 运行状态变化（单据驱动）；返回新状态，非法时抛错 */
  applyOperation(deviceId: number, event: OperationEvent, extra: Record<string, unknown> = {}, opts: { silent?: boolean } = {}) {
    const d = this.device(deviceId);
    const r = nextOperationStatus(d.operation_status, event);
    if ('error' in r) {
      if (opts.silent) return d.operation_status as OperationStatus | null;
      throw new FlowError(409, `${d.serial_number}：${r.error}`);
    }
    const sets = ['operation_status = ?'];
    const vals: unknown[] = [r.status];
    for (const [k, v] of Object.entries(extra)) {
      sets.push(`${k} = ?`);
      vals.push(v);
    }
    this.db.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id = ?`).run(...vals, deviceId);
    if (d.operation_status !== r.status) {
      this.deps.logDevice(deviceId, `运行状态：${d.operation_status ? OPERATION_STATUS_LABELS[d.operation_status as OperationStatus] : '—'} → ${r.status ? OPERATION_STATUS_LABELS[r.status] : '—'}`);
    }
    // 停用、撤出：未完成计划取消（需求 6.4、13.4）
    if (r.status === 'SUSPENDED' || r.status === 'WITHDRAWN') {
      this.db.prepare(`UPDATE maintenance_plans SET status = 'CANCELLED', cancel_reason = ? WHERE device_id = ? AND status IN ('PENDING', 'OVERDUE') AND kind <> 'SPECIAL'`)
        .run(r.status === 'SUSPENDED' ? '设备停用' : '设备撤出', deviceId);
    }
    return r.status;
  }

  /** 销售出库（合同有终端客户）、出借到医院：设备待安装 */
  onShipped(serials: string[]) {
    for (const sn of serials) {
      const d = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any;
      if (d) this.applyOperation(d.id, 'SHIPPED', {}, { silent: true });
    }
  }

  /** 出库冲红：待安装的清空运行状态 */
  onShipReversed(serials: string[]) {
    for (const sn of serials) {
      const d = this.db.prepare('SELECT id, operation_status FROM devices WHERE serial_number = ?').get(sn) as any;
      if (d && (d.operation_status === 'PENDING_INSTALL' || d.operation_status == null)) this.db.prepare('UPDATE devices SET operation_status = NULL WHERE id = ?').run(d.id);
    }
  }

  /** 投放收回、退货：已撤出 */
  onWithdrawn(serials: string[], reason: string) {
    for (const sn of serials) {
      const d = this.db.prepare('SELECT id, operation_status FROM devices WHERE serial_number = ?').get(sn) as any;
      if (d && d.operation_status && d.operation_status !== 'WITHDRAWN') {
        this.applyOperation(d.id, 'WITHDRAW', {}, { silent: true });
        this.deps.logDevice(d.id, `设备撤出：${reason}`);
      }
    }
  }

  /** 搬迁：更新安装位置，写入设备时间线 */
  moveDevice(deviceId: number, input: { site_location_id?: number; note?: string; photo_ids?: number[] }) {
    const d = this.device(deviceId);
    const loc = this.db.prepare(`SELECT * FROM site_locations WHERE id = ? AND status = 'ACTIVE'`).get(Number(input.site_location_id)) as any;
    if (!loc) throw new FlowError(400, '请选择安装位置');
    const terminal = this.terminalOfDevice(d);
    if (terminal && loc.terminal_customer_id !== terminal) throw new FlowError(400, '安装位置不属于设备所在医院');
    if (d.site_location_id === loc.id) throw new FlowError(400, '设备已在该位置');
    const fromText = this.locationText(d.site_location_id) ?? '未登记';
    const toText = this.locationText(loc.id)!;
    this.tx(() => {
      this.db.prepare('UPDATE devices SET site_location_id = ?, location = ? WHERE id = ?').run(loc.id, toText, deviceId);
      this.deps.logDevice(deviceId, `搬迁：${fromText} → ${toText}${input.note ? `（${input.note}）` : ''}${input.photo_ids?.length ? `，照片 ${input.photo_ids.length} 张` : ''}`);
    });
    return this.deviceSiteView(deviceId);
  }

  suspend(deviceId: number, input: { reason?: string; expected_resume_at?: string }) {
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写停用原因');
    this.tx(() => {
      this.applyOperation(deviceId, 'SUSPEND', { suspended_at: this.now(), suspend_reason: String(input.reason).trim(), expected_resume_at: input.expected_resume_at || null, suspend_notified_at: null });
    });
    return this.deviceSiteView(deviceId);
  }

  /** 恢复：停用满 30 天须先完成专项检查（需求 13.2） */
  resume(deviceId: number) {
    const d = this.device(deviceId);
    if (d.operation_status !== 'SUSPENDED') throw new FlowError(409, '设备未停用');
    const days = d.suspended_at ? (Date.now() - Date.parse(d.suspended_at)) / 86_400_000 : 0;
    if (days >= SUSPEND_SPECIAL_CHECK_DAYS) {
      const done = this.db.prepare(`SELECT 1 FROM inspection_records WHERE device_id = ? AND kind = 'SPECIAL' AND status IN ('PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED') AND submitted_at >= ? LIMIT 1`).get(deviceId, d.suspended_at);
      if (!done) throw new FlowError(409, `设备停用已满 ${SUSPEND_SPECIAL_CHECK_DAYS} 天，恢复使用前须先完成一次专项检查`);
    }
    this.tx(() => {
      this.applyOperation(deviceId, 'RESUME', { suspended_at: null, expected_resume_at: null, special_check_required: 0 });
    });
    return this.deviceSiteView(deviceId);
  }

  withdraw(deviceId: number, input: { reason?: string; ref?: string }) {
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写撤出原因');
    this.tx(() => {
      this.applyOperation(deviceId, 'WITHDRAW');
      this.deps.logDevice(deviceId, `撤出：${input.reason}${input.ref ? `（关联 ${input.ref}）` : ''}`);
    });
    return this.deviceSiteView(deviceId);
  }

  /** 设备卡的运维信息：运行状态、位置、维修中标记、计划、最近记录 */
  deviceSiteView(deviceId: number) {
    const d = this.device(deviceId);
    const terminal = this.terminalOfDevice(d);
    const openRepair = this.db.prepare(`SELECT id, ticket_no, level FROM repair_tickets WHERE device_sn = ? AND status_id IN ('PENDING', 'PROCESSING') ORDER BY id DESC LIMIT 1`).get(d.serial_number) as any;
    return {
      device_id: d.id, serial_number: d.serial_number, operation_status: d.operation_status ?? null,
      operation_status_label: d.operation_status ? OPERATION_STATUS_LABELS[d.operation_status as OperationStatus] : null,
      category: this.categoryOf(d), site_location_id: d.site_location_id ?? null, location_text: this.locationText(d.site_location_id),
      terminal_customer_id: terminal, terminal_customer_name: this.terminalName(terminal),
      commissioned_at: d.commissioned_at ?? null, suspended_at: d.suspended_at ?? null, suspend_reason: d.suspend_reason ?? null, expected_resume_at: d.expected_resume_at ?? null,
      // 一级、二级未关闭工单显示“维修中”标记，不改运行状态（需求 3.4）
      repairing: Boolean(openRepair && Number(openRepair.level || 2) <= 2), open_repair: openRepair ?? null,
      pending_plans: this.db.prepare(`SELECT id, plan_no, kind, due_date, status FROM maintenance_plans WHERE device_id = ? AND status IN ('PENDING', 'OVERDUE') ORDER BY due_date`).all(deviceId),
      recent_records: this.db.prepare(`SELECT id, record_no, kind, submitted_at, status, outcome FROM inspection_records WHERE device_id = ? AND status <> 'DRAFT' ORDER BY id DESC LIMIT 5`).all(deviceId),
    };
  }

  /** 档案不完整（有试运行 / 在用设备但缺责任人或工程师）的终端客户 */
  incompleteProfiles(): Array<{ terminal_customer_id: number; name: string; gaps: string[] }> {
    const rows = this.db.prepare(`
      SELECT DISTINCT COALESCE(l.terminal_customer_id, c.terminal_customer_id) AS tid FROM devices d
      LEFT JOIN site_locations l ON l.id = d.site_location_id LEFT JOIN sales_contracts c ON c.id = d.sales_contract_id
      WHERE d.operation_status IN ('TRIAL', 'IN_USE') AND COALESCE(l.terminal_customer_id, c.terminal_customer_id) IS NOT NULL
    `).all() as any[];
    return rows.map((r) => ({ terminal_customer_id: r.tid, name: this.terminalName(r.tid), gaps: profileGaps(this.profile(r.tid)) })).filter((r) => r.gaps.length > 0);
  }

  parse = parseJson;
}
