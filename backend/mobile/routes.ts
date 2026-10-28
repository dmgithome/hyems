// --------------------------------------------
// 手机端与公开接口（S4）：首页、扫码、设备卡、位置、维修处理、出入库待办、合同摘要、设备标签、免登录报修
// 手机端不新增业务规则：审批、收款、出入库、借出、退货调用已有接口
// --------------------------------------------
import type { Express, Response } from 'express';
import type Database from 'better-sqlite3';
import { createHmac } from 'node:crypto';
import QRCode from 'qrcode';
import { deviceCodeUrl, parseScanText, signDeviceCode, verifyDeviceCode } from '../../shared/domain/deviceCode';
import { isMobilePhone, PUBLIC_SYMPTOMS, toPublicDeviceCard } from '../../shared/domain/repairFlow';
import { addDays } from '../../shared/domain/paymentTerms';
import { localDate, localDayStart } from '../../shared/domain/workCalendar';
import { actorId, currentUser, scopeCanSee, scopeFilter } from '../auth';
import type { AuthUser } from '../auth/context';
import { FlowError, nowIso } from '../flow/common';
import { parsePublicPhoto, storeAttachment, listAttachments } from '../flow/attachments';
import type { FlowViews } from '../flow';
import type { FinanceService } from '../finance';
import type { NotifyService } from '../notify';
import { publicBaseUrl } from '../notify/channels';
import type { RepairService } from './repairs';

type Kind = 'PURCHASE' | 'SALES';
const contractTable = (t: Kind) => (t === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const lineTable = (t: Kind) => (t === 'PURCHASE' ? 'purchase_contract_lines' : 'sales_contract_lines');

export interface MobileDeps {
  views: FlowViews;
  finance: FinanceService;
  notify: NotifyService;
  repairs: RepairService;
  deviceHistory(sn: string): any[];
  deviceLog(deviceId: number, description: string, oldValue: string, newValue: string): void;
  qrSecret(): string;
  /** S5：首页仓储待办、出库扫码可用性 */
  warehouse?: {
    confirmTasks(userId: number): Array<{ id: number; biz_label: string; step_name: string; title: string | null; due_at: string | null }>;
    transfersToReceive(): Array<{ id: number; transfer_no: string; from_warehouse_name: string; to_warehouse_name: string; eta: string | null }>;
    myStocktakes(): Array<{ id: number; stocktake_no: string; status: string; my_role: string | null; planned_date: string }>;
    pendingInspections(): number;
    oldPartsDue(userId: number): Array<{ issue_id: number; issue_no: string; count: number }>;
    usableMessage(sn: string, forContractId: number | null): string | null;
    markSeen(sn: string): void;
  };
}

const hmac = (key: string, msg: string) => new Uint8Array(createHmac('sha256', key).update(msg).digest());

export function registerMobileRoutes(app: Express, db: Database.Database, deps: MobileDeps) {
  const handle = (res: Response, fn: () => unknown) => {
    try {
      const out = fn();
      if (out instanceof Promise) {
        return out.then((v) => res.json(v ?? { success: true })).catch((e) => fail(res, e));
      }
      res.json(out ?? { success: true });
    } catch (e: any) {
      fail(res, e);
    }
  };
  const fail = (res: Response, e: any) => {
    if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
    console.error('手机端接口异常', e);
    res.status(500).json({ error: '服务异常，请稍后重试' });
  };
  const me = (): AuthUser => currentUser()!;
  const can = (p: string) => me().permissions.has(p);
  const deviceBySn = (sn: string) => db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
  const signOf = (sn: string) => signDeviceCode(sn, deps.qrSecret(), hmac);
  const verify = (sn: string, k: unknown) => verifyDeviceCode(sn, String(k || ''), deps.qrSecret(), hmac);
  const today = () => localDate(Date.now());

  // ---------------- 首页 ----------------
  app.get('/api/mobile/home', (_req, res) => handle(res, () => {
    const user = me();
    const now = nowIso();
    const todayStr = today();
    const endOfToday = new Date(localDayStart(addDays(todayStr, 1))).toISOString();
    type Todo = { kind: string; id: number; title: string; sub: string; due_at: string | null; sla: 'OK' | 'WARN' | 'OVERDUE'; link_path: string; urgent: boolean };
    const todos: Todo[] = [];

    // S2 流程待办
    const tasks = deps.views.myTasks(user, 'pending') as any;
    for (const t of tasks.items as any[]) {
      todos.push({
        kind: 'FLOW_TASK', id: t.id, title: `${t.change_no ? `${t.change_kind_label ?? '变更'} · ` : ''}${t.step_name}`,
        sub: [t.contract_no, t.contract_title].filter(Boolean).join(' '), due_at: t.due_at ?? null, sla: t.sla ?? 'OK', link_path: `#/task/${t.id}`, urgent: Boolean(t.urgent),
      });
    }
    // 维修工单：我处理中的；有维修权限时加上范围内待接单的
    const notAcceptedHours = Number(deps.notify.rule('REPAIR_NOT_ACCEPTED')?.params.hours ?? 4);
    const repairs = scopeFilter('REPAIR', db.prepare(`SELECT * FROM repair_tickets WHERE status_id != 'COMPLETED' ORDER BY id DESC`).all() as any[])
      .filter((r) => r.technician_id === user.id || (r.status_id === 'PENDING' && can('repair.edit')));
    for (const r of repairs) {
      const reported = r.reported_at ?? `${r.created_at}T00:00:00+08:00`;
      const overdue = r.status_id === 'PENDING' && Date.now() - Date.parse(reported) > notAcceptedHours * 3_600_000;
      todos.push({
        kind: 'REPAIR', id: r.id, title: `${r.status_id === 'PENDING' ? '待接单' : '维修中'} · ${r.product_name ?? ''}`,
        sub: `${r.ticket_no} ${r.terminal_customer_name ?? ''}`.trim(), due_at: null, sla: overdue ? 'OVERDUE' : 'OK', link_path: `#/repair/${r.id}`, urgent: false,
      });
    }
    // S3 待确认收款
    if (can('finance.confirm')) {
      const visible = new Set(scopeFilter('SALES_CONTRACT', db.prepare('SELECT * FROM sales_contracts').all() as any[]).map((c: any) => c.id));
      for (const r of db.prepare(`SELECT r.*, c.contract_no FROM receipt_records r JOIN sales_contracts c ON c.id = r.contract_id WHERE r.confirm_status = 'PENDING' ORDER BY r.id`).all() as any[]) {
        if (!visible.has(r.contract_id)) continue;
        todos.push({ kind: 'RECEIPT_CONFIRM', id: r.id, title: '收款待确认', sub: `${r.contract_no} ¥${Number(r.amount).toLocaleString()}`, due_at: null, sla: 'OK', link_path: `#/contract/SALES/${r.contract_id}`, urgent: false });
      }
    }
    // S2 跟进到期（今天及之前）
    for (const f of db.prepare(`SELECT * FROM contract_followups WHERE owner_id = ? AND status = 'OPEN' AND next_action_at IS NOT NULL AND next_action_at < ?`).all(user.id, endOfToday) as any[]) {
      const c = db.prepare(`SELECT contract_no FROM ${contractTable(f.contract_type)} WHERE id = ?`).get(f.contract_id) as any;
      todos.push({
        kind: 'FOLLOWUP', id: f.id, title: '跟进到期', sub: `${c?.contract_no ?? ''} ${f.content}`, due_at: f.next_action_at,
        sla: f.next_action_at < now ? 'OVERDUE' : 'WARN', link_path: `#/contract/${f.contract_type}/${f.contract_id}`, urgent: false,
      });
    }
    // S5 仓储待办：确认环节、调拨签收、盘点、到货验收、旧件交回
    if (deps.warehouse) {
      const w = deps.warehouse;
      for (const t of w.confirmTasks(user.id)) {
        const sla = t.due_at && t.due_at <= now ? 'OVERDUE' : 'OK';
        todos.push({ kind: 'CONFIRM', id: t.id, title: `${t.biz_label} · ${t.step_name}`, sub: t.title ?? '', due_at: t.due_at, sla, link_path: `#/confirm/${t.id}`, urgent: false });
      }
      for (const t of w.transfersToReceive()) {
        todos.push({ kind: 'TRANSFER_RECEIVE', id: t.id, title: '调拨待签收', sub: `${t.transfer_no} ${t.from_warehouse_name} → ${t.to_warehouse_name}`, due_at: t.eta ? `${t.eta}T10:00:00.000Z` : null, sla: 'OK', link_path: `#/transfer/receive/${t.id}`, urgent: false });
      }
      for (const s0 of w.myStocktakes()) {
        todos.push({ kind: 'STOCKTAKE', id: s0.id, title: s0.my_role === 'REVIEWER' ? '盘点待复核' : '盘点任务', sub: `${s0.stocktake_no} 计划 ${s0.planned_date}`, due_at: null, sla: s0.planned_date < todayStr && s0.status === 'DRAFT' ? 'OVERDUE' : 'OK', link_path: `#/stocktake/${s0.id}`, urgent: false });
      }
      const inspections = can('stock.inbound') ? w.pendingInspections() : 0;
      if (inspections > 0) todos.push({ kind: 'INSPECTION', id: 0, title: '到货待验收', sub: `${inspections} 项`, due_at: null, sla: 'OK', link_path: '#/inspection', urgent: false });
      for (const o of w.oldPartsDue(user.id)) {
        todos.push({ kind: 'OLD_PART', id: o.issue_id, title: '旧件待交回', sub: `${o.issue_no}（${o.count} 件）`, due_at: null, sla: 'OK', link_path: `#/issue/${o.issue_id}`, urgent: false });
      }
    }
    const groups = { overdue: [] as Todo[], today: [] as Todo[], other: [] as Todo[] };
    for (const t of todos) {
      if (t.sla === 'OVERDUE') groups.overdue.push(t);
      else if (t.sla === 'WARN' || (t.due_at && t.due_at < endOfToday)) groups.today.push(t);
      else groups.other.push(t);
    }

    // 卡住的合同（我发起或负责）
    const digest = deps.views.digest(user.id);

    // 7 天内到期的款项：我负责的合同；有财务权限时为范围内全部
    const financeRole = can('finance.confirm') || can('finance.payment.register');
    const moneyDue: any[] = [];
    for (const type of ['PURCHASE', 'SALES'] as Kind[]) {
      const contracts = scopeFilter(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', db.prepare(`
        SELECT * FROM ${contractTable(type)} WHERE COALESCE(audit_status, 'DRAFT') = 'APPROVED'
          AND id IN (SELECT contract_id FROM contract_payment_terms WHERE contract_type = ?)
      `).all(type) as any[]).filter((c: any) => financeRole || c.owner_id === user.id || c.created_by_id === user.id);
      for (const c of contracts) {
        for (const t of deps.finance.termsView(type, c.id, todayStr).terms) {
          if (t.status === 'SETTLED' || !t.plan_date || t.plan_date > addDays(todayStr, 7)) continue;
          moneyDue.push({
            contract_type: type, contract_id: c.id, contract_no: c.contract_no, partner_name: type === 'PURCHASE' ? c.supplier_name : c.sign_company_name,
            term_name: t.name, amount: t.unsettled_amount, plan_date: t.plan_date, status: t.status, direction: type === 'SALES' ? 'IN' : 'OUT',
          });
        }
      }
    }
    moneyDue.sort((a, b) => a.plan_date.localeCompare(b.plan_date));

    // 维保 30 天内到期（销售合同）、借出 3 天内到期或逾期
    const deviceDue: any[] = [];
    const sales = scopeFilter('SALES_CONTRACT', db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM devices d WHERE d.sales_contract_id = c.id) AS device_count FROM sales_contracts c
      WHERE c.warranty_end_date IS NOT NULL AND c.warranty_end_date >= ? AND c.warranty_end_date <= ? AND COALESCE(c.audit_status, 'DRAFT') = 'APPROVED'
    `).all(todayStr, addDays(todayStr, 30)) as any[]);
    for (const c of sales.filter((c: any) => Number(c.device_count) > 0)) {
      deviceDue.push({ kind: 'WARRANTY', contract_no: c.contract_no, terminal_customer_name: c.terminal_customer_name, device_count: c.device_count, due_date: c.warranty_end_date, link_path: `#/contract/SALES/${c.id}` });
    }
    if (can('loan.view')) {
      const loans = scopeFilter('LOAN', db.prepare(`SELECT * FROM loan_orders WHERE status = 'ACTIVE' AND due_date IS NOT NULL AND due_date <= ?`).all(addDays(todayStr, 3)) as any[]);
      for (const l of loans) {
        const sns = JSON.parse(l.device_sn_list || '[]');
        deviceDue.push({ kind: 'LOAN', loan_no: l.loan_no, borrower_name: l.borrower_name, terminal_customer_name: l.terminal_customer_name, due_date: l.due_date, overdue: l.due_date < todayStr, link_path: sns[0] ? `#/d/${encodeURIComponent(sns[0])}` : '#/' });
      }
    }
    deviceDue.sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));

    const unread = Number((db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id) as any).n);
    return {
      todos: groups,
      todo_count: todos.length,
      stuck_contracts: digest.stuck_contracts.length,
      money_due: moneyDue.slice(0, 20),
      device_due: deviceDue.slice(0, 20),
      unread,
      shortcuts: {
        scan: true,
        repair: can('repair.edit'),
        receipt: can('finance.receipt.register'),
        followup: can('purchase_contract.view') || can('sales_contract.view'),
        stock_in: can('stock.inbound'),
        stock_out: can('stock.outbound'),
        loan: can('loan.edit'),
      },
    };
  }));

  /** 通知链接 #/task/:id → 合同 */
  app.get('/api/mobile/task-ref/:id', (req, res) => handle(res, () => {
    const t = db.prepare('SELECT id, contract_type, contract_id, status, handler_id, principal_id FROM contract_flow_tasks WHERE id = ?').get(Number(req.params.id)) as any;
    if (!t) throw new FlowError(404, '待办不存在');
    const c = db.prepare(`SELECT * FROM ${contractTable(t.contract_type)} WHERE id = ?`).get(t.contract_id);
    const mine = t.handler_id === me().id || t.principal_id === me().id;
    if (!mine && !scopeCanSee(t.contract_type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', c)) throw new FlowError(404, '待办不存在');
    return { task_id: t.id, contract_type: t.contract_type, contract_id: t.contract_id, status: t.status, mine };
  }));

  /** 手机合同摘要：一屏显示对方、金额、明细摘要、款项、附件 */
  app.get('/api/mobile/contracts/:type/:id/summary', (req, res) => handle(res, () => {
    const type = String(req.params.type).toUpperCase() as Kind;
    if (type !== 'PURCHASE' && type !== 'SALES') throw new FlowError(400, '合同类型只能是采购或销售');
    const id = Number(req.params.id);
    const c = db.prepare(`SELECT * FROM ${contractTable(type)} WHERE id = ?`).get(id) as any;
    const handled = db.prepare('SELECT 1 FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ? AND (handler_id = ? OR principal_id = ?) LIMIT 1').get(type, id, me().id, me().id);
    if (!c || (!handled && !scopeCanSee(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', c))) throw new FlowError(404, '合同不存在');
    const lines = db.prepare(`SELECT l.*, p.model_name AS product_name FROM ${lineTable(type)} l LEFT JOIN products p ON p.id = l.product_model_id WHERE l.contract_id = ? ORDER BY l.id`).all(id) as any[];
    const entity = type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
    return {
      contract: {
        type, id, contract_no: c.contract_no,
        title: type === 'PURCHASE' ? c.supplier_name : c.project_name || c.sign_company_name,
        partner_name: type === 'PURCHASE' ? c.supplier_name : c.sign_company_name,
        terminal_customer_name: type === 'SALES' ? c.terminal_customer_name : null,
        total_amount: c.total_amount, audit_status: c.audit_status || 'DRAFT',
        signed_date: type === 'PURCHASE' ? c.created_at : c.signed_date, delivery_deadline: c.delivery_deadline, warranty_end_date: c.warranty_end_date,
        paid_amount: type === 'PURCHASE' ? c.paid_amount : null, received_amount: type === 'SALES' ? c.received_amount : null, invoiced_amount: c.invoiced_amount,
      },
      lines: lines.map((l) => ({
        id: l.id, product_name: l.product_name ?? l.model_name ?? `型号#${l.product_model_id}`, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount ?? l.quantity * l.unit_price,
        done: type === 'PURCHASE' ? l.delivered_quantity ?? 0 : l.shipped_quantity ?? 0,
      })),
      terms: deps.finance.termsView(type, id),
      attachments: listAttachments(db, entity, id),
    };
  }));

  // ---------------- 扫码与设备卡 ----------------
  app.get('/api/scan/resolve', (req, res) => handle(res, () => {
    const parsed = parseScanText(String(req.query.text || ''));
    let sn = parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value;
    if (!sn) throw new FlowError(400, '请输入或扫描序列号');
    if (parsed.kind === 'DEVICE_CODE' && !verify(parsed.sn, parsed.sig)) throw new FlowError(404, '二维码无效，请联系售后');
    let device = deviceBySn(sn);
    if (!device && parsed.kind === 'RAW') {
      // 铭牌条码大小写不一致时再试一次
      device = db.prepare('SELECT * FROM devices WHERE UPPER(serial_number) = UPPER(?)').get(sn) as any;
      if (device) sn = device.serial_number;
    }
    if (!device || !scopeCanSee('DEVICE', device)) {
      return { found: false, sn, can_inbound: can('stock.inbound'), message: '未找到该设备' };
    }
    // 扫码即“见过”（S5 年度在用设备核对）
    deps.warehouse?.markSeen(device.serial_number);
    return { found: true, sn: device.serial_number, device_id: device.id, link_path: `#/d/${encodeURIComponent(device.serial_number)}` };
  }));

  app.get('/api/devices/by-sn/:sn/card', (req, res) => handle(res, () => {
    const device = deviceBySn(String(req.params.sn));
    if (!device || !scopeCanSee('DEVICE', device)) throw new FlowError(404, '未找到该设备');
    const sales = device.sales_contract_id ? (db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(device.sales_contract_id) as any) : null;
    const purchase = device.purchase_contract_id ? (db.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(device.purchase_contract_id) as any) : null;
    const warrantyEnd = device.warranty_end_date || sales?.warranty_end_date || null;
    const daysLeft = warrantyEnd ? Math.round((Date.parse(`${String(warrantyEnd).slice(0, 10)}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000) : null;
    const repairs = db.prepare('SELECT * FROM repair_tickets WHERE device_sn = ? ORDER BY id DESC').all(device.serial_number) as any[];
    const activeLoan = (db.prepare(`SELECT * FROM loan_orders WHERE status = 'ACTIVE' AND device_sn_list LIKE ? ORDER BY id DESC LIMIT 1`).get(`%"${device.serial_number}"%`) as any) ?? null;
    const pendingReturn = (db.prepare(`SELECT * FROM return_orders WHERE device_sn = ? AND status != 'COMPLETED' ORDER BY id DESC LIMIT 1`).get(device.serial_number) as any) ?? null;
    const open = repairs.filter((r) => r.status_id !== 'COMPLETED');
    const actions: string[] = [];
    if (can('repair.edit') && device.status_id !== 'REVERSED') actions.push('REPAIR');
    if (can('repair.edit') && open.length) actions.push('PROCESS_REPAIR');
    if (can('device.edit')) actions.push('LOCATION');
    if (can('loan.edit') && device.status_id === 'STOCK') actions.push('LOAN');
    if (can('loan.edit') && activeLoan) actions.push('LOAN_RETURN');
    if (can('return.process') && pendingReturn) actions.push('RETURN_RECEIVE');
    const custom = (() => {
      try {
        return JSON.parse(device.custom_fields || '{}');
      } catch {
        return {};
      }
    })();
    return {
      id: device.id, serial_number: device.serial_number, model_name: device.model_name, model_code: device.model_code,
      status_id: device.status_id, status_name: device.status_name,
      customer_name: sales?.sign_company_name ?? device.current_company_name ?? null,
      terminal_customer_name: sales?.terminal_customer_name ?? null,
      location: device.location,
      purchase_contract: purchase && can('purchase_contract.view') ? { id: purchase.id, contract_no: purchase.contract_no } : null,
      sales_contract: sales && can('sales_contract.view') ? { id: sales.id, contract_no: sales.contract_no } : null,
      warranty_end_date: warrantyEnd, warranty_days_left: daysLeft,
      firmware_version: custom.firmware_version ?? custom.software_version ?? null,
      open_repairs: open.map((r) => ({ id: r.id, ticket_no: r.ticket_no, status_id: r.status_id, status_name: r.status_name, issue: r.issue_description, created_at: r.reported_at ?? r.created_at, technician: r.technician })),
      recent_repairs: repairs.filter((r) => r.status_id === 'COMPLETED').slice(0, 5).map((r) => ({ id: r.id, ticket_no: r.ticket_no, issue: r.issue_description, result: r.result_notes, completed_at: r.completed_at ?? null })),
      active_loan: activeLoan ? { id: activeLoan.id, loan_no: activeLoan.loan_no, borrower_name: activeLoan.borrower_name, due_date: activeLoan.due_date } : null,
      pending_return: pendingReturn ? { id: pendingReturn.id, rma_no: pendingReturn.rma_no, type: pendingReturn.type, status: pendingReturn.status, reason: pendingReturn.reason } : null,
      timeline: deps.deviceHistory(device.serial_number),
      attachments: listAttachments(db, 'DEVICE', device.id),
      actions,
    };
  }));

  /** 更新位置：写设备、操作日志与时间线；照片作为设备附件上传 */
  app.post('/api/devices/:id/location', (req, res) => handle(res, () => {
    const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(req.params.id)) as any;
    if (!device || !scopeCanSee('DEVICE', device)) throw new FlowError(404, '未找到该设备');
    const location = String(req.body?.location ?? '').trim();
    if (!location) throw new FlowError(400, '请填写位置');
    if (location.length > 100) throw new FlowError(400, '位置不能超过 100 字');
    if (location === device.location) return { success: true, location };
    db.transaction(() => {
      db.prepare('UPDATE devices SET location = ? WHERE id = ?').run(location, device.id);
      deps.deviceLog(device.id, `位置变更：${device.location || '未填写'} → ${location}${currentUser()?.client === 'MOBILE' ? '（手机）' : ''}`, device.location || '', location);
    })();
    return { success: true, location };
  }));

  // ---------------- 维修工单 ----------------
  app.post('/api/repairs/:id/accept', (req, res) => handle(res, () => deps.repairs.accept(Number(req.params.id), req.body?.technician)));
  app.post('/api/repairs/:id/progress', (req, res) => handle(res, () => deps.repairs.progress(Number(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/complete', (req, res) => handle(res, () => deps.repairs.complete(Number(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/reopen', (req, res) => handle(res, () => deps.repairs.reopen(Number(req.params.id), req.body?.reason)));

  // ---------------- 出入库待办 ----------------
  app.get('/api/mobile/stock-tasks', (req, res) => handle(res, () => {
    const direction = String(req.query.direction || 'IN').toUpperCase() === 'OUT' ? 'OUT' : 'IN';
    const type: Kind = direction === 'IN' ? 'PURCHASE' : 'SALES';
    const doneCol = direction === 'IN' ? 'delivered_quantity' : 'shipped_quantity';
    const contracts = scopeFilter(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', db.prepare(`
      SELECT * FROM ${contractTable(type)} WHERE COALESCE(audit_status, 'DRAFT') = 'APPROVED' ORDER BY id DESC
    `).all() as any[]);
    const out: any[] = [];
    for (const c of contracts) {
      const flow = db.prepare('SELECT status FROM contract_flows WHERE contract_type = ? AND contract_id = ?').get(type, c.id) as any;
      if (flow && ['TERMINATED', 'CANCELLED'].includes(flow.status)) continue;
      const lines = (db.prepare(`SELECT l.*, p.model_name AS product_name, p.model_code FROM ${lineTable(type)} l LEFT JOIN products p ON p.id = l.product_model_id WHERE l.contract_id = ? ORDER BY l.id`).all(c.id) as any[])
        .map((l) => ({ id: l.id, product_model_id: l.product_model_id, product_name: l.product_name ?? `型号#${l.product_model_id}`, model_code: l.model_code, quantity: l.quantity, done: Number(l[doneCol] || 0), remaining: Math.max(0, Number(l.quantity || 0) - Number(l[doneCol] || 0)) }))
        .filter((l) => l.remaining > 0);
      if (lines.length === 0) continue;
      out.push({
        contract_type: type, contract_id: c.id, contract_no: c.contract_no,
        partner_name: type === 'PURCHASE' ? c.supplier_name : c.sign_company_name,
        terminal_customer_name: type === 'SALES' ? c.terminal_customer_name : null,
        delivery_deadline: c.delivery_deadline ?? null, lines,
      });
    }
    return { direction, contracts: out };
  }));

  /** 出库扫码实时校验：设备在库且型号与明细一致 */
  app.get('/api/mobile/stock-check', (req, res) => handle(res, () => {
    const direction = String(req.query.direction || 'IN').toUpperCase() === 'OUT' ? 'OUT' : 'IN';
    const sn = String(req.query.sn || '').trim();
    const productId = Number(req.query.product_model_id);
    if (!sn) throw new FlowError(400, '请扫描序列号');
    const d = deviceBySn(sn);
    if (direction === 'IN') {
      if (d && d.status_id !== 'REVERSED') return { ok: false, message: `序列号 ${sn} 已存在（${d.status_name}）` };
      return { ok: true, reused: Boolean(d) };
    }
    if (!d) return { ok: false, message: `未找到序列号 ${sn}` };
    if (d.status_id !== 'STOCK') return { ok: false, message: `${sn} 当前为“${d.status_name}”，不在库` };
    if (productId && d.product_model_id !== productId) return { ok: false, message: `${sn} 型号为 ${d.model_name}，与明细不一致` };
    // S5：所在仓库计入可用、未预留给其他合同
    const unusable = deps.warehouse?.usableMessage(sn, req.query.contract_id ? Number(req.query.contract_id) : null);
    if (unusable) return { ok: false, message: unusable };
    return { ok: true, model_name: d.model_name, location: d.location };
  }));

  // ---------------- 设备标签 ----------------
  app.post('/api/device-labels', (req, res) => handle(res, async () => {
    const ids = (Array.isArray(req.body?.device_ids) ? req.body.device_ids : []).map(Number).filter(Boolean);
    const sns = (Array.isArray(req.body?.serial_numbers) ? req.body.serial_numbers : []).map((s: unknown) => String(s).trim()).filter(Boolean);
    if (ids.length === 0 && sns.length === 0) throw new FlowError(400, '请选择设备');
    if (ids.length + sns.length > 500) throw new FlowError(400, '一次最多打印 500 张');
    const devices = [
      ...(ids.length ? (db.prepare(`SELECT * FROM devices WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as any[]) : []),
      ...(sns.length ? (db.prepare(`SELECT * FROM devices WHERE serial_number IN (${sns.map(() => '?').join(',')})`).all(...sns) as any[]) : []),
    ].filter((d, i, arr) => arr.findIndex((x) => x.id === d.id) === i && scopeCanSee('DEVICE', d));
    if (devices.length === 0) throw new FlowError(404, '未找到设备');
    const base = publicBaseUrl() || `${req.protocol}://${req.get('host')}`;
    const phone = deps.notify.setting('after_sales_phone');
    const layout = req.body?.layout === 'A4' ? 'A4' : 'LABEL';
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const labels = await Promise.all(devices.map(async (d) => {
      const svg = await QRCode.toString(deviceCodeUrl(base, d.serial_number, signOf(d.serial_number)), { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      return `<div class="label"><div class="qr">${svg}</div><div class="info"><div class="model">${esc(d.model_name)}</div><div class="sn">SN ${esc(d.serial_number)}</div>${phone ? `<div class="tel">售后 ${esc(phone)}</div>` : ''}<div class="hint">扫码查看 / 报修</div></div></div>`;
    }));
    const stamp = nowIso();
    const mark = db.prepare('UPDATE devices SET qr_printed_at = ? WHERE id = ?');
    db.transaction(() => devices.forEach((d) => mark.run(stamp, d.id)))();
    const css = layout === 'A4'
      ? '@page{size:A4;margin:8mm}.sheet{display:grid;grid-template-columns:repeat(3,63mm);gap:2mm}.label{width:63mm;height:30mm}'
      : '@page{size:50mm 30mm;margin:0}.label{width:50mm;height:30mm;page-break-after:always}';
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>设备标签（${devices.length} 张）</title><style>
      body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}${css}
      .label{box-sizing:border-box;display:flex;align-items:center;gap:2mm;padding:2mm;overflow:hidden}
      .qr{width:24mm;height:24mm;flex:none}.qr svg{width:100%;height:100%}
      .info{min-width:0;font-size:2.6mm;line-height:1.35}.model{font-weight:600;font-size:3mm}.sn{font-family:monospace;word-break:break-all}.hint{color:#666}
    </style></head><body><div class="sheet">${labels.join('')}</div><script>window.onload=()=>window.print()</script></body></html>`;
    return { count: devices.length, html, printed_by: actorId() };
  }));

  // ---------------- 免登录：设备简卡、报修、照片 ----------------
  const openReportNo = (sn: string) =>
    (db.prepare(`SELECT ticket_no FROM repair_tickets WHERE device_sn = ? AND status_id != 'COMPLETED' ORDER BY id DESC LIMIT 1`).get(sn) as any)?.ticket_no ?? null;
  const publicDevice = (sn: string, k: unknown) => {
    const d = verify(sn, k) ? deviceBySn(sn) : null;
    if (!d) throw new FlowError(404, '二维码无效，请联系售后');
    return d;
  };

  app.get('/api/public/devices/:sn', (req, res) => handle(res, () => {
    const sn = String(req.params.sn);
    const d = publicDevice(sn, req.query.k);
    const sales = d.sales_contract_id ? (db.prepare('SELECT terminal_customer_name, sign_company_name FROM sales_contracts WHERE id = ?').get(d.sales_contract_id) as any) : null;
    return {
      card: toPublicDeviceCard(d, {
        unit_name: sales?.terminal_customer_name || sales?.sign_company_name || d.current_company_name || null,
        after_sales_phone: deps.notify.setting('after_sales_phone') || null,
        open_report_no: openReportNo(sn),
      }),
      symptoms: PUBLIC_SYMPTOMS,
    };
  }));

  app.post('/api/public/attachments', parsePublicPhoto, (req, res) => handle(res, () => {
    const sn = String(req.body?.sn || '');
    publicDevice(sn, req.body?.k);
    const recent = Number((db.prepare(`SELECT COUNT(*) AS n FROM attachments WHERE source = 'PUBLIC' AND entity_id = 0 AND remark = ? AND uploaded_at >= ?`).get(`PUBLIC:${sn}`, new Date(Date.now() - 3_600_000).toISOString()) as any).n);
    if (recent >= 10) throw new FlowError(429, '上传太频繁，请稍后再试或致电售后');
    const file = (req as any).file as { originalname: string; buffer: Buffer } | undefined;
    const stored = storeAttachment(db, {
      entity_type: 'REPAIR', entity_id: 0, kind: 'SITE_PHOTO', file_name: String(file?.originalname || 'photo.jpg'), buffer: file?.buffer ?? null,
      remark: `PUBLIC:${sn}`, uploaded_by: 0, source: 'PUBLIC', imagesOnly: true, maxBytes: 5 * 1024 * 1024,
    });
    if ('error' in stored) throw new FlowError(stored.status, stored.error);
    return { id: stored.id };
  }));

  app.post('/api/public/repairs', (req, res) => handle(res, () => {
    const b = req.body || {};
    const sn = String(b.sn || '');
    const device = publicDevice(sn, b.k);
    const phone = String(b.reporter_phone || '').trim();
    const name = String(b.reporter_name || '').trim();
    const symptom = String(b.symptom || '').trim();
    if (!symptom) throw new FlowError(400, '请选择故障现象');
    if (!name) throw new FlowError(400, '请填写称呼');
    if (!isMobilePhone(phone)) throw new FlowError(400, '请填写 11 位手机号');
    const photoIds = (Array.isArray(b.photo_ids) ? b.photo_ids : []).map(Number).filter(Boolean);
    if (photoIds.length > 3) throw new FlowError(400, '照片最多 3 张');

    // 同一设备 10 分钟内已有扫码报修：返回原工单
    const dup = db.prepare(`
      SELECT ticket_no FROM repair_tickets WHERE device_sn = ? AND source = 'PUBLIC_SCAN' AND status_id = 'PENDING' AND reported_at >= ? ORDER BY id DESC LIMIT 1
    `).get(device.serial_number, new Date(Date.now() - 10 * 60_000).toISOString()) as any;
    if (dup) return { duplicate: true, ticket_no: dup.ticket_no, message: `已有报修 ${dup.ticket_no} 正在处理` };

    // 限流：同一手机号 1 小时内最多 5 次
    const windowStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
    const used = Number((db.prepare('SELECT count FROM public_report_limits WHERE phone = ? AND window_start = ?').get(phone, windowStart) as any)?.count ?? 0);
    if (used >= 5) throw new FlowError(429, '提交太频繁，请稍后再试或致电售后');

    let created: { id: number; ticket_no: string } | null = null;
    db.transaction(() => {
      db.prepare(`INSERT INTO public_report_limits (phone, window_start, count) VALUES (?, ?, 1) ON CONFLICT(phone, window_start) DO UPDATE SET count = count + 1`).run(phone, windowStart);
      created = deps.repairs.create({
        deviceSn: device.serial_number, issue: [symptom, String(b.description || '').trim()].filter(Boolean).join('：'), symptom,
        source: 'PUBLIC_SCAN', reporter_name: name, reporter_phone: phone,
      });
      if (photoIds.length) {
        db.prepare(`UPDATE attachments SET entity_id = ? WHERE id IN (${photoIds.map(() => '?').join(',')}) AND entity_type = 'REPAIR' AND entity_id = 0 AND source = 'PUBLIC' AND remark = ?`)
          .run(created!.id, ...photoIds, `PUBLIC:${sn}`);
      }
      const receipt = deps.notify.rule('PUBLIC_REPAIR_RECEIPT');
      if (receipt?.enabled && receipt.sms_receipt) {
        deps.notify.smsToPhone(phone, `报修已受理 ${created!.ticket_no}`, '工程师会尽快联系你', `#/d/${encodeURIComponent(sn)}?k=${signOf(sn)}`);
      }
    })();
    const c = created as unknown as { id: number; ticket_no: string };
    return { duplicate: false, ticket_no: c.ticket_no, message: '已提交，工程师会尽快联系你' };
  }));
}
