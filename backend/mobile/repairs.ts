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
import { actorId, actorName, currentUser } from '../auth';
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
  opsLeadId(): number | null;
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
}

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

  /** 负责该终端客户的运维工程师（数据范围含该终端客户或其客户）；没有则为运维负责人 */
  engineersFor(customerId: number | null, terminalId: number | null): number[] {
    const ids = (this.db.prepare(`
      SELECT DISTINCT s.user_id FROM user_data_scopes s
      JOIN user_roles r ON r.user_id = s.user_id AND r.role_code = 'ENGINEER'
      JOIN users u ON u.id = s.user_id AND u.status = 'ACTIVE'
      WHERE (s.scope_type = 'TERMINAL_CUSTOMER' AND s.ref_id = ?) OR (s.scope_type = 'CUSTOMER' AND s.ref_id = ?)
    `).all(terminalId ?? -1, customerId ?? -1) as any[]).map((r) => r.user_id as number);
    if (ids.length) return ids;
    const lead = this.deps.opsLeadId();
    return lead ? [lead] : [];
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
        input.repair_cost ?? null, input.result_notes || null, JSON.stringify(input.custom_fields || {}), me, me, source,
        input.reporter_name || null, input.reporter_phone || null, input.symptom || null, now
      ).lastInsertRowid);
      this.db.prepare(`UPDATE devices SET status_id = 'REPAIR', status_name = '维修中', last_seen_at = ? WHERE id = ?`).run(now, device.id);
      this.deps.createMovement(
        device.product_model_id, device.model_name, device.location || '未指定', 'REPAIR_OUT', '维修出库', -1, ticketNo, null, null,
        customer?.id ?? null, customer?.name ?? null, terminal?.id ?? null, terminal?.name ?? null
      );
      const label = source === 'PUBLIC_SCAN' ? `扫码报修（${input.reporter_name || '医院人员'} ${input.reporter_phone || ''}）` : source === 'PROXY' ? `代录报修（${input.reporter_name || ''}）` : '';
      this.deps.log(id, 'CREATE', `创建维修工单 ${ticketNo}${sourceTag()}${label ? `，${label}` : ''}${input.problem_category ? `，问题分类: ${input.problem_category}` : ''}`);
      emitEvent(this.db, 'REPAIR_CREATED', {
        bizType: 'REPAIR', bizId: id, receivers: this.engineersFor(customer?.id ?? null, terminal?.id ?? contract?.terminal_customer_id ?? null),
        urgent: false,
        payload: { repair_id: id, ticket_no: ticketNo, model_name: device.model_name, sn, terminal_customer_name: terminal?.name ?? device.current_company_name ?? '', issue, source },
      });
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

  /** 接单：维修中，处理人为本人 */
  accept(id: number, technicianName?: string | null) {
    const { ticket, status } = this.transition(id, 'ACCEPT');
    this.db.transaction(() => {
      this.db.prepare('UPDATE repair_tickets SET technician = ?, technician_id = ?, accepted_at = ? WHERE id = ?')
        .run(technicianName || actorName(), actorId() || null, nowIso(), id);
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

  /** 完成：问题分类与结果说明必填；设备回库（与原有规则一致） */
  complete(id: number, body: Record<string, any> = {}) {
    // 先按“本次填写 + 已有记录”校验，通过后才保存，避免校验失败时留下半截记录
    const current = this.get(id);
    if (!current) throw new FlowError(404, '维修工单不存在');
    const { ticket, status } = this.transition(id, 'COMPLETE', {
      problem_category: body.problem_category || current.problem_category,
      result_notes: body.result_notes || current.result_notes,
    });
    this.db.transaction(() => {
      if (Object.keys(body).some((k) => ['problem_category', 'fault_reason', 'solution', 'parts_replaced', 'repair_cost', 'result_notes'].includes(k))) {
        this.progress(id, body);
      }
      this.setStatus(id, ticket.status_name || '维修中', status, `completed_at = '${nowIso()}'`);
      if (!ticket.technician) this.db.prepare('UPDATE repair_tickets SET technician = ?, technician_id = ? WHERE id = ?').run(actorName(), actorId() || null, id);
      const dev = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(ticket.device_sn) as any;
      if (dev) {
        this.db.prepare(`UPDATE devices SET status_id = 'STOCK', status_name = '在库', last_seen_at = ? WHERE id = ?`).run(nowIso(), dev.id);
        this.deps.createMovement(
          dev.product_model_id, dev.model_name, dev.location || '未指定', 'REPAIR_IN', '维修归还', 1, ticket.ticket_no, null, null,
          ticket.customer_id ?? null, ticket.customer_name ?? null, ticket.terminal_customer_id ?? null, ticket.terminal_customer_name ?? null
        );
      }
    })();
    return this.get(id);
  }

  /** 重新打开：原因必填，回到维修中，设备回到维修状态，记入设备时间线 */
  reopen(id: number, reason: string | null | undefined) {
    const { ticket, status } = this.transition(id, 'REOPEN', { reason });
    this.db.transaction(() => {
      this.db.prepare('UPDATE repair_tickets SET reopen_count = COALESCE(reopen_count, 0) + 1, completed_at = NULL, accepted_at = ? WHERE id = ?').run(nowIso(), id);
      this.setStatus(id, ticket.status_name || '已完成', status, '');
      this.deps.log(id, 'REOPEN', `重新打开${sourceTag()}：${String(reason).trim()}`);
      const dev = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(ticket.device_sn) as any;
      if (dev) {
        this.db.prepare(`UPDATE devices SET status_id = 'REPAIR', status_name = '维修中' WHERE id = ?`).run(dev.id);
        this.deps.createMovement(
          dev.product_model_id, dev.model_name, dev.location || '未指定', 'REPAIR_OUT', '维修出库', -1, ticket.ticket_no, null, null,
          ticket.customer_id ?? null, ticket.customer_name ?? null, ticket.terminal_customer_id ?? null, ticket.terminal_customer_name ?? null
        );
      }
      emitEvent(this.db, 'REPAIR_REOPENED', {
        bizType: 'REPAIR', bizId: id, receivers: [ticket.technician_id ?? 0, this.deps.opsLeadId() ?? 0],
        payload: { repair_id: id, ticket_no: ticket.ticket_no, reason: String(reason).trim(), handler_id: ticket.technician_id },
      });
    })();
    return this.get(id);
  }
}
