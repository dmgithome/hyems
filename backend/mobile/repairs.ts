// --------------------------------------------
// 维修工单（S4 调整）：创建（编号生成、客户推导、来源、分类可空）、接单、记录、完成、重新打开
// 电脑端与手机端共用；状态只在 待处理 → 维修中 → 已完成、已完成 → 维修中 之间变化
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  nextRepairStatus,
  REPAIR_CATEGORIES,
  REPAIR_STATUS_LABEL,
  validateRepairCreate,
  type RepairAction,
  type RepairSource,
  type RepairStatusId,
} from '../../shared/domain/repairFlow';
import { localDate } from '../../shared/domain/workCalendar';
import { predictLevel, type RepairMode } from '../../shared/domain/repairSla';
import { actorId, actorName, currentUser, isAuthOff } from '../auth';
import { emitEvent, FlowError, nowIso } from '../flow/common';

export interface RepairDeps {
  createMovement(
    modelId: number, modelName: string, warehouse: string, typeId: string, typeName: string, qty: number, docNo: string,
    contractId: number | null, contractType: 'PURCHASE' | 'SALES' | null, companyId: number | null, companyName: string | null,
    terminalId: number | null, terminalName: string | null
  ): void;
  log(entityId: number, action: string, description: string, fieldName?: string, oldValue?: string, newValue?: string): void;
  customerCompany(id: number): { id: number; name: string } | null;
  terminalOfCompany(companyId: number, terminalId: number): { id: number; name: string } | null;
  siteManagerIds(): number[];
}

export interface RepairCreateInput {
  ticket_no?: string;
  deviceSn?: string;
  issue?: string;
  symptom?: string | null;
  problem_category?: string | null;
  customerId?: number | string | null;
  terminalCustomerId?: number | string | null;
  fault_reason?: string | null;
  solution?: string | null;
  parts_replaced?: string | null;
  repair_cost?: number | null;
  result_notes?: string | null;
  custom_fields?: Record<string, unknown>;
  source?: RepairSource;
  reporter_name?: string | null;
  reporter_phone?: string | null;
  /** S6：现场维修 / 返厂维修；缺省按来源与设备运行状态判断 */
  repair_mode?: RepairMode | null;
}

/** 维修方式缺省（S6 需求 10.1）：设备在本公司库存 → 返厂；扫码、手机报修或设备在医院（已安装 / 待安装）→ 现场；其余保持原返厂行为 */
export function defaultRepairMode(source: RepairSource, device: { status_id: string; operation_status?: string | null }, requested?: string | null): RepairMode {
  if (requested === 'ONSITE' || requested === 'DEPOT') return requested;
  if (device.status_id === 'STOCK') return 'DEPOT';
  if (source === 'PUBLIC_SCAN' || source === 'MOBILE') return 'ONSITE';
  if (['PENDING_INSTALL', 'TRIAL', 'IN_USE', 'SUSPENDED'].includes(String(device.operation_status || ''))) return 'ONSITE';
  return 'DEPOT';
}

/** 返厂维修不能直接完成时的提示（WP5） */
export const DEPOT_COMPLETE_HINT = '返厂维修请用“返厂完成”登记去向（送回原医院 / 入库 / 报废），不能直接完成';

/** 手机端操作在日志里注明来源 */
const sourceTag = () => (currentUser()?.client === 'MOBILE' ? '（手机）' : '');

export class RepairService {
  constructor(private db: Database.Database, private deps: RepairDeps) {}

  get(id: number) {
    return this.db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(id) as any;
  }

  /** BX-YYYYMMDD-NNN，当天顺序号 */
  nextTicketNo(now = Date.now()) {
    const day = localDate(now).replace(/-/g, '');
    const prefix = `BX-${day}-`;
    const last = this.db.prepare(`SELECT ticket_no FROM repair_tickets WHERE ticket_no LIKE ? ORDER BY ticket_no DESC LIMIT 1`).get(`${prefix}%`) as any;
    let seq = last ? Number(String(last.ticket_no).slice(prefix.length)) || 0 : 0;
    let no = '';
    do {
      seq += 1;
      no = `${prefix}${String(seq).padStart(3, '0')}`;
    } while (this.db.prepare('SELECT 1 FROM repair_tickets WHERE ticket_no = ?').get(no));
    return no;
  }

  /**
   * 负责该终端客户的运维处理人：
   * 1) 运维档案直接指定的默认工程师（在职）；
   * 2) 数据范围含该医院或客户、且具备 repair.edit 权限的在职人员（不硬编码 ENGINEER 角色编码）；
   * 3) 具备 site.manage 权限的在职运维主管兜底。
   */
  engineersFor(customerId: number | null, terminalId: number | null): number[] {
    const profile = terminalId ? (this.db.prepare(`SELECT p.engineer_id FROM site_profiles p JOIN users u ON u.id = p.engineer_id AND u.status = 'ACTIVE' WHERE p.terminal_customer_id = ?`).get(terminalId) as any) : null;
    if (profile?.engineer_id) return [profile.engineer_id];
    const ids = (this.db.prepare(`
      SELECT DISTINCT s.user_id FROM user_data_scopes s
      JOIN users u ON u.id = s.user_id AND u.status = 'ACTIVE'
      JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE ((s.scope_type = 'TERMINAL_CUSTOMER' AND s.ref_id = ?) OR (s.scope_type = 'CUSTOMER' AND s.ref_id = ?))
        AND (ur.role_code = 'ADMIN' OR rp.permission_code = 'repair.edit')
    `).all(terminalId ?? -1, customerId ?? -1) as any[]).map((r) => r.user_id as number);
    if (ids.length) return ids;
    return this.deps.siteManagerIds();
  }

  /** 驻场人员（S6 运维档案） */
  siteStaff(terminalId: number): number[] {
    const row = this.db.prepare('SELECT site_staff_ids FROM site_profiles WHERE terminal_customer_id = ?').get(terminalId) as any;
    try {
      return (JSON.parse(row?.site_staff_ids || '[]') as unknown[]).map(Number).filter((n) => n > 0);
    } catch {
      return [];
    }
  }

  create(input: RepairCreateInput): { id: number; ticket_no: string } {
    const source: RepairSource = input.source && ['PC', 'MOBILE', 'PUBLIC_SCAN', 'PROXY'].includes(input.source) ? input.source : currentUser()?.client === 'MOBILE' ? 'MOBILE' : 'PC';
    const sn = String(input.deviceSn ?? '').trim();
    const issue = String(input.issue ?? '').trim();
    if (!sn) throw new FlowError(400, '设备序列号不能为空');
    if (!issue) throw new FlowError(400, '故障描述不能为空');
    const v = validateRepairCreate({ source, problem_category: input.problem_category || null });
    if (v.length) throw new FlowError(400, v[0].message, v);

    const device = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
    if (!device) throw new FlowError(404, '设备 SN 不存在');

    // 客户与终端客户：缺省取设备销售合同
    const contract = device.sales_contract_id ? (this.db.prepare('SELECT customer_id, terminal_customer_id FROM sales_contracts WHERE id = ?').get(device.sales_contract_id) as any) : null;
    const customerId = input.customerId ? Number(input.customerId) : contract?.customer_id ?? null;
    const terminalId = input.terminalCustomerId ? Number(input.terminalCustomerId) : contract?.terminal_customer_id ?? null;
    let customer: { id: number; name: string } | null = null;
    let terminal: { id: number; name: string } | null = null;
    if (source !== 'PUBLIC_SCAN' || customerId) {
      if (!customerId) throw new FlowError(400, '请选择客户');
      if (!terminalId) throw new FlowError(400, '请选择终端客户');
      customer = this.deps.customerCompany(customerId);
      if (!customer) throw new FlowError(400, '请选择有效客户');
      terminal = this.deps.terminalOfCompany(customerId, terminalId);
      if (!terminal) throw new FlowError(400, '终端客户不属于该客户或不存在');
    }
    const ticketNo = String(input.ticket_no ?? '').trim() || this.nextTicketNo();
    if (this.db.prepare('SELECT 1 FROM repair_tickets WHERE ticket_no = ?').get(ticketNo)) throw new FlowError(409, `工单编号 ${ticketNo} 已存在`);
    const now = nowIso();
    const me = actorId() || null;

    // S6：维修方式与级别
    const mode = defaultRepairMode(source, device, input.repair_mode);
    const category = (this.db.prepare('SELECT device_category FROM products WHERE id = ?').get(device.product_model_id) as any)?.device_category ?? null;
    const rules = this.db.prepare('SELECT * FROM repair_level_rules').all() as any[];
    const level = predictLevel(category, input.symptom ?? null, rules, issue);

    let id = 0;
    this.db.transaction(() => {
      id = Number(this.db.prepare(`
        INSERT INTO repair_tickets (
          ticket_no, device_id, device_sn, product_name, customer_id, customer_name, terminal_customer_id, terminal_customer_name,
          issue_description, status_id, status_name, created_at, problem_category, fault_reason, solution, parts_replaced, repair_cost, result_notes,
          custom_fields, created_by_id, owner_id, source, reporter_name, reporter_phone, symptom, reported_at, reopen_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', '待处理', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `).run(
        ticketNo, device.id, sn, device.model_name, customer?.id ?? null, customer?.name ?? null, terminal?.id ?? null, terminal?.name ?? device.current_company_name ?? null,
        issue, localDate(Date.now()), input.problem_category || null, input.fault_reason || null, input.solution || null, input.parts_replaced || null,
        input.repair_cost ?? null, input.result_notes || null, JSON.stringify(input.custom_fields || {}), me,
        // 免登录扫码报修没有登记人：负责人取该医院的默认运维工程师（S6），以便其按数据范围看到并处理
        me ?? this.engineersFor(customer?.id ?? null, terminal?.id ?? contract?.terminal_customer_id ?? null)[0] ?? null, source,
        input.reporter_name || null, input.reporter_phone || null, input.symptom || null, now
      ).lastInsertRowid);
      // 创建即返厂：取回日记为报修当天（WP5：返厂期间从这天起算，巡查计划暂停）
      this.db.prepare('UPDATE repair_tickets SET repair_mode = ?, level = ?, depot_pickup_at = ?, depot_prev_status = ?, depot_prev_warehouse_id = ?, depot_prev_location = ? WHERE id = ?')
        .run(mode, level, mode === 'DEPOT' ? localDate(Date.now()) : null, mode === 'DEPOT' ? device.status_id : null, mode === 'DEPOT' ? device.warehouse_id ?? null : null, mode === 'DEPOT' ? device.location ?? null : null, id);
      this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now, device.id);
      // 现场维修不改库存状态、不记流水（S6 需求 10.2）；返厂维修保持原行为
      if (mode === 'DEPOT') {
        this.db.prepare(`UPDATE devices SET status_id = 'REPAIR', status_name = '维修中' WHERE id = ?`).run(device.id);
        this.deps.createMovement(
          device.product_model_id, device.model_name, device.location || '未指定', 'REPAIR_OUT', '维修出库', -1, ticketNo, null, null,
          customer?.id ?? null, customer?.name ?? null, terminal?.id ?? null, terminal?.name ?? null
        );
      }
      const label = source === 'PUBLIC_SCAN' ? `扫码报修（${input.reporter_name || '医院人员'} ${input.reporter_phone || ''}）` : source === 'PROXY' ? `代录报修（${input.reporter_name || ''}）` : '';
      this.deps.log(id, 'CREATE', `创建维修工单 ${ticketNo}${sourceTag()}${label ? `，${label}` : ''}${input.problem_category ? `，问题分类: ${input.problem_category}` : ''}`);
      const terminalOf = terminal?.id ?? contract?.terminal_customer_id ?? null;
      emitEvent(this.db, 'REPAIR_CREATED', {
        bizType: 'REPAIR', bizId: id, receivers: this.engineersFor(customer?.id ?? null, terminal?.id ?? contract?.terminal_customer_id ?? null),
        urgent: false,
        payload: { repair_id: id, ticket_no: ticketNo, model_name: device.model_name, sn, terminal_customer_name: terminal?.name ?? device.current_company_name ?? '', issue, source, level, repair_mode: mode },
      });
      // 一级故障：立即推送工程师、运维主管、驻场人员，必达（S6 需求 11.7）
      if (level === 1) {
        const staff = terminalOf ? this.siteStaff(terminalOf) : [];
        emitEvent(this.db, 'REPAIR_LEVEL1', {
          bizType: 'REPAIR', bizId: id, urgent: true,
          receivers: [...this.engineersFor(customer?.id ?? null, terminalOf), ...this.deps.siteManagerIds(), ...staff],
          payload: { repair_id: id, ticket_no: ticketNo, model_name: device.model_name, sn, terminal_customer_name: terminal?.name ?? device.current_company_name ?? '', issue, sms: true },
        });
      }
    })();
    return { id, ticket_no: ticketNo };
  }

  private transition(id: number, action: RepairAction, input: { problem_category?: string | null; result_notes?: string | null; reason?: string | null } = {}) {
    const t = this.get(id);
    if (!t) throw new FlowError(404, '维修工单不存在');
    const r = nextRepairStatus({ status_id: (t.status_id || 'PENDING') as RepairStatusId, problem_category: t.problem_category, result_notes: t.result_notes }, action, input);
    if ('error' in r) throw new FlowError(r.conflict ? 409 : 400, r.error);
    return { ticket: t, status: r.status };
  }

  private setStatus(id: number, from: string, status: RepairStatusId, extra: string) {
    this.db.prepare(`UPDATE repair_tickets SET status_id = ?, status_name = ?${extra ? `, ${extra}` : ''} WHERE id = ?`).run(status, REPAIR_STATUS_LABEL[status], id);
    this.deps.log(id, 'STATUS_CHANGE', `状态变更: ${from} → ${REPAIR_STATUS_LABEL[status]}${sourceTag()}`, 'status', from, REPAIR_STATUS_LABEL[status]);
  }

  /** 接单：维修中，处理人绑定真实在职用户（默认当前登录人） */
  accept(id: number, technicianInput?: string | number | null) {
    const { ticket, status } = this.transition(id, 'ACCEPT');
    let techId: number | null = actorId() || null;
    let techName: string = actorName();
    if (typeof technicianInput === 'number' && technicianInput > 0) {
      const u = this.db.prepare("SELECT id, display_name FROM users WHERE id = ? AND status = 'ACTIVE'").get(technicianInput) as { id: number; display_name: string } | undefined;
      if (!u) throw new FlowError(400, '技术员需为在职用户');
      techId = u.id;
      techName = u.display_name;
    } else if (isAuthOff()) {
      const legacyName = typeof technicianInput === 'string' ? technicianInput.trim() : '';
      if (legacyName) techName = legacyName;
    } else if (!techId && ticket.technician_id) {
      const existing = this.db.prepare("SELECT id, display_name FROM users WHERE id = ? AND status = 'ACTIVE'").get(ticket.technician_id) as { id: number; display_name: string } | undefined;
      if (existing) {
        techId = existing.id;
        techName = existing.display_name;
      }
    }
    this.db.transaction(() => {
      this.db.prepare('UPDATE repair_tickets SET technician = ?, technician_id = ?, owner_id = COALESCE(?, owner_id), accepted_at = ? WHERE id = ?')
        .run(techName, techId, techId, nowIso(), id);
      this.setStatus(id, ticket.status_name || '待处理', status, '');
    })();
    return this.get(id);
  }

  /** 记录处理过程（分类、原因、方案、配件、费用、结果说明） */
  progress(id: number, body: Record<string, any>) {
    const t = this.get(id);
    if (!t) throw new FlowError(404, '维修工单不存在');
    if (t.status_id === 'COMPLETED') throw new FlowError(409, '工单已完成，如问题复现请重新打开');
    if (body.problem_category && !REPAIR_CATEGORIES.includes(body.problem_category)) throw new FlowError(400, '无效的问题分类值');
    const fields = ['problem_category', 'fault_reason', 'solution', 'parts_replaced', 'repair_cost', 'result_notes'] as const;
    const changes = fields.filter((f) => body[f] !== undefined && String(body[f] ?? '') !== String(t[f] ?? ''));
    if (changes.length === 0) return t;
    if (body.repair_cost !== undefined && body.repair_cost !== null && body.repair_cost !== '' && !(Number(body.repair_cost) >= 0)) throw new FlowError(400, '费用不能为负数');
    this.db.transaction(() => {
      for (const f of changes) {
        const value = f === 'repair_cost' ? (body[f] === '' || body[f] == null ? null : Number(body[f])) : body[f] || null;
        this.db.prepare(`UPDATE repair_tickets SET ${f} = ? WHERE id = ?`).run(value, id);
      }
      this.deps.log(id, 'UPDATE', `记录处理过程${sourceTag()}：${changes.join('、')}`);
    })();
    return this.get(id);
  }

  /**
   * 完成：问题分类与结果说明必填。
   * 返厂维修（无论创建时选的还是中途改的）只能经“返厂完成”登记去向后关闭（WP5）：直接完成接口一律 409；
   * opts.depot 仅供返厂完成（repairOps.depotComplete）在登记去向后调用，HTTP 接口传不进来。
   */
  complete(id: number, body: Record<string, any> = {}, opts: { depot?: boolean } = {}) {
    // 先按“本次填写 + 已有记录”校验，通过后才保存，避免校验失败时留下半截记录
    const current = this.get(id);
    if (!current) throw new FlowError(404, '维修工单不存在');
    if (current.repair_mode === 'DEPOT' && !opts.depot) throw new FlowError(409, DEPOT_COMPLETE_HINT);
    const { ticket, status } = this.transition(id, 'COMPLETE', {
      problem_category: body.problem_category || current.problem_category,
      result_notes: body.result_notes || current.result_notes,
    });
    this.db.transaction(() => {
      if (Object.keys(body).some((k) => ['problem_category', 'fault_reason', 'solution', 'parts_replaced', 'repair_cost', 'result_notes'].includes(k))) {
        this.progress(id, body);
      }
      const closedAt = nowIso();
      this.setStatus(id, ticket.status_name || '维修中', status, `completed_at = '${closedAt}'`);
      // 未经院方确认的直接完成（电脑端旧流程、远程处理）：关闭方式记为 DIRECT
      this.db.prepare(`UPDATE repair_tickets SET closed_at = COALESCE(closed_at, ?), close_mode = COALESCE(close_mode, 'DIRECT'), recovered_at = COALESCE(recovered_at, ?),
        depot_destination = CASE WHEN repair_mode = 'DEPOT' THEN COALESCE(depot_destination, 'TO_STOCK') ELSE depot_destination END WHERE id = ?`).run(closedAt, closedAt, id);
      if (!ticket.technician) this.db.prepare('UPDATE repair_tickets SET technician = ?, technician_id = ? WHERE id = ?').run(actorName(), actorId() || null, id);
      const dev = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(ticket.device_sn) as any;
      // 现场维修不改库存状态；返厂维修“完成即回库”只保留给去向为入库的情况（S6 需求 10.6）
      if (dev && (ticket.repair_mode || 'DEPOT') === 'DEPOT' && dev.status_id === 'REPAIR') {
        this.db.prepare(`UPDATE devices SET status_id = 'STOCK', status_name = '在库', last_seen_at = ? WHERE id = ?`).run(nowIso(), dev.id);
        this.deps.createMovement(
          dev.product_model_id, dev.model_name, dev.location || '未指定', 'REPAIR_IN', '维修归还', 1, ticket.ticket_no, null, null,
          ticket.customer_id ?? null, ticket.customer_name ?? null, ticket.terminal_customer_id ?? null, ticket.terminal_customer_name ?? null
        );
      }
    })();
    return this.get(id);
  }

  /**
   * 重新打开：原因必填，回到维修中，记入设备时间线。
   * 返厂工单须说明设备是否再次返厂：是 → 从今天起算返厂期间（巡查计划免检），设备进维修区，之后仍经“返厂完成”登记去向；
   * 否 → 改为现场维修（设备留在原处），之后经“已恢复”关闭。
   */
  reopen(id: number, reason: string | null | undefined, opts: { back_to_factory?: unknown } = {}) {
    const { ticket, status } = this.transition(id, 'REOPEN', { reason });
    const depot = (ticket.repair_mode || 'DEPOT') === 'DEPOT';
    const flag = opts.back_to_factory;
    if (depot && (flag === undefined || flag === null || flag === '')) throw new FlowError(400, '返厂维修工单重新打开时，请选择设备是否再次返厂');
    const again = flag === true || flag === 'true' || flag === 1 || flag === '1';
    this.db.transaction(() => {
      this.db.prepare('UPDATE repair_tickets SET reopen_count = COALESCE(reopen_count, 0) + 1, completed_at = NULL, accepted_at = ? WHERE id = ?').run(nowIso(), id);
      this.setStatus(id, ticket.status_name || '已完成', status, '');
      this.deps.log(id, 'REOPEN', `重新打开${sourceTag()}：${String(reason).trim()}${depot ? (again ? '；设备再次返厂' : '；设备未返厂，改为现场维修') : ''}`);
      this.db.prepare('UPDATE repair_tickets SET closed_at = NULL, close_mode = NULL, recovered_at = NULL WHERE id = ?').run(id);
      const dev = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(ticket.device_sn) as any;
      if (depot && again) {
        // 新的返厂期间：清掉上次去向，记下当前状态与位置，返厂完成时按此恢复
        this.db.prepare('UPDATE repair_tickets SET depot_destination = NULL, depot_pickup_at = ?, depot_prev_status = ?, depot_prev_warehouse_id = ?, depot_prev_location = ? WHERE id = ?')
          .run(localDate(Date.now()), dev?.status_id ?? null, dev?.warehouse_id ?? null, dev?.location ?? null, id);
        if (dev && dev.status_id !== 'REPAIR') {
          const repairWh = this.db.prepare(`SELECT id FROM warehouses WHERE type = 'REPAIR' ORDER BY id LIMIT 1`).get() as any;
          this.db.prepare(`UPDATE devices SET status_id = 'REPAIR', status_name = '维修中', warehouse_id = COALESCE(?, warehouse_id), bin_id = 0 WHERE id = ?`).run(repairWh?.id ?? null, dev.id);
          if (dev.status_id === 'STOCK') {
            this.deps.createMovement(
              dev.product_model_id, dev.model_name, dev.location || '未指定', 'REPAIR_OUT', '维修出库', -1, ticket.ticket_no, null, null,
              ticket.customer_id ?? null, ticket.customer_name ?? null, ticket.terminal_customer_id ?? null, ticket.terminal_customer_name ?? null
            );
          }
        }
      } else if (depot) {
        this.db.prepare(`UPDATE repair_tickets SET repair_mode = 'ONSITE' WHERE id = ?`).run(id);
      }
      emitEvent(this.db, 'REPAIR_REOPENED', {
        bizType: 'REPAIR', bizId: id, receivers: [ticket.technician_id ?? 0, ...this.deps.siteManagerIds()],
        payload: { repair_id: id, ticket_no: ticket.ticket_no, reason: String(reason).trim(), handler_id: ticket.technician_id },
      });
    })();
    return this.get(id);
  }
}
