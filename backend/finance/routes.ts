// --------------------------------------------
// 款项、财务冲销 / 红冲、收款确认、系统设置、款项到期提醒（S3）
// 读写合同聚合值、操作日志、流程重新判断由 server.ts 通过 FinanceDeps 注入。
// --------------------------------------------
import type { Express, Response } from 'express';
import type Database from 'better-sqlite3';
import { TERM_NAMES, TERM_PRESETS, INVOICE_RULES, TRIGGER_EVENTS, addDays, type TermDraft } from '../../shared/domain/paymentTerms';
import { validateFinanceReversal } from '../../shared/domain/reversal';
import { localDate } from '../../shared/domain/workCalendar';
import { actorId, actorName, currentUser, scopeCanSee } from '../auth';
import { emitEvent, FlowError, nowIso } from '../flow/common';
import { getSetting, receiptRequiresConfirm } from './schema';
import { FinanceService } from './service';

type Kind = 'PURCHASE' | 'SALES';
const contractTable = (type: Kind) => (type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const bizType = (type: Kind) => (type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT');

export interface FinanceDeps {
  syncAggregates(type: Kind, id: number): void;
  logFinance(type: Kind, id: number, action: string, amount: number, info: string): void;
  recheck(type: Kind, id: number): void;
  currentSteps(type: Kind, id: number): unknown;
}

const RECORD_TABLES = {
  payments: { table: 'payment_records', type: 'PURCHASE' as Kind, dateCol: 'payment_date', label: '付款', action: 'PAYMENT' },
  receipts: { table: 'receipt_records', type: 'SALES' as Kind, dateCol: 'receipt_date', label: '收款', action: 'RECEIPT' },
  invoices: { table: 'invoice_records', type: null, dateCol: 'invoice_date', label: '发票', action: 'INVOICE' },
} as const;

/** 有某权限的在职用户（通知收款待确认等） */
const usersWithPermission = (db: Database.Database, permission: string): number[] =>
  (db.prepare(`
    SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
    LEFT JOIN role_permissions rp ON rp.role_code = ur.role_code
    WHERE u.status = 'ACTIVE' AND (ur.role_code = 'ADMIN' OR rp.permission_code = ?)
  `).all(permission) as any[]).map((r) => r.id);

export function registerFinanceRoutes(app: Express, db: Database.Database, service: FinanceService, deps: FinanceDeps) {
  const handle = (res: Response, fn: () => unknown) => {
    try {
      res.json(fn() ?? { success: true });
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      console.error('财务接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };

  const contractOf = (type: Kind, id: number) => {
    const row = db.prepare(`SELECT * FROM ${contractTable(type)} WHERE id = ?`).get(id) as any;
    if (!row || !scopeCanSee(bizType(type), row)) throw new FlowError(404, '合同不存在');
    return row;
  };
  const parseType = (raw: unknown): Kind => {
    const v = String(raw || '').toUpperCase();
    if (v !== 'PURCHASE' && v !== 'SALES') throw new FlowError(400, '合同类型只能是采购或销售');
    return v;
  };
  const ownerOf = (row: any) => row.owner_id ?? row.created_by_id ?? 0;

  // ---------------- 款项 ----------------
  app.get('/api/payment-term-presets/:type', (req, res) => handle(res, () => {
    const type = parseType(req.params.type);
    return { presets: TERM_PRESETS[type], names: TERM_NAMES, triggers: TRIGGER_EVENTS, invoice_rules: INVOICE_RULES };
  }));

  app.get('/api/contracts/:type/:id/payment-terms', (req, res) => handle(res, () => {
    const type = parseType(req.params.type);
    const id = Number(req.params.id);
    contractOf(type, id);
    return service.termsView(type, id);
  }));

  app.put('/api/contracts/:type/:id/payment-terms', (req, res) => handle(res, () => {
    const type = parseType(req.params.type);
    const id = Number(req.params.id);
    const row = contractOf(type, id);
    const status = row.audit_status || 'DRAFT';
    if (status !== 'DRAFT' && status !== 'REJECTED') throw new FlowError(409, '合同已冻结，请通过变更单修改款项');
    const drafts = (Array.isArray(req.body?.terms) ? req.body.terms : []) as TermDraft[];
    service.saveTerms(type, id, drafts);
    const view = service.termsView(type, id);
    return { ...view, warnings: view.total_matches ? [] : [`款项合计 ¥${view.terms_total.toFixed(2)} 与合同总额 ¥${Number(view.total_amount).toFixed(2)} 不一致，提交审批前需调整`] };
  }));

  // ---------------- 冲销 / 红冲 ----------------
  app.post('/api/finance/:kind/:id/reverse', (req, res) => handle(res, () => {
    const kind = String(req.params.kind) as keyof typeof RECORD_TABLES;
    const cfg = RECORD_TABLES[kind];
    if (!cfg) throw new FlowError(404, '记录不存在');
    const record = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(Number(req.params.id)) as any;
    if (!record) throw new FlowError(404, '记录不存在');
    const type: Kind = cfg.type ?? record.contract_type;
    const contract = contractOf(type, record.contract_id);
    const isInvoice = kind === 'invoices';
    const violations = validateFinanceReversal(
      { record_kind: record.record_kind, reversed_by_id: record.reversed_by_id, reversed_at: record.reversed_at, amount: record.amount, confirm_status: record.confirm_status },
      { reason: req.body?.reason, red_invoice_no: req.body?.red_invoice_no, isInvoice }
    );
    if (violations.length) throw new FlowError(violations[0].conflict ? 409 : 400, violations[0].message, violations);
    const reason = String(req.body.reason).trim();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.date || '')) ? req.body.date : localDate(Date.now());
    let newId = 0;
    db.transaction(() => {
      if (kind === 'payments') {
        newId = Number(db.prepare(`
          INSERT INTO payment_records (contract_id, amount, payment_date, payment_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?)
        `).run(record.contract_id, -record.amount, date, record.payment_method, record.bank_info, `冲销付款记录 #${record.id}：${reason}`, actorName(), actorId(), record.term_id, record.id, reason).lastInsertRowid);
      } else if (kind === 'receipts') {
        newId = Number(db.prepare(`
          INSERT INTO receipt_records (contract_id, amount, receipt_date, receipt_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason, confirm_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?, 'CONFIRMED')
        `).run(record.contract_id, -record.amount, date, record.receipt_method, record.bank_info, `冲销收款记录 #${record.id}：${reason}`, actorName(), actorId(), record.term_id, record.id, reason).lastInsertRowid);
      } else {
        newId = Number(db.prepare(`
          INSERT INTO invoice_records (contract_id, contract_type, invoice_no, amount, invoice_date, invoice_type, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason, red_invoice_no)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?, ?)
        `).run(record.contract_id, record.contract_type, String(req.body.red_invoice_no).trim(), -record.amount, date, record.invoice_type, `红冲发票 ${record.invoice_no}：${reason}`, actorName(), actorId(), record.term_id, record.id, reason, String(req.body.red_invoice_no).trim()).lastInsertRowid);
      }
      db.prepare(`UPDATE ${cfg.table} SET reversed_by_id = ?, reversed_at = ?, reversal_reason = ? WHERE id = ?`).run(newId, nowIso(), reason, record.id);
      deps.syncAggregates(type, record.contract_id);
      deps.logFinance(type, record.contract_id, isInvoice ? (type === 'PURCHASE' ? 'INVOICE_IN' : 'INVOICE_OUT') : cfg.action, -record.amount, `${isInvoice ? '红冲' : '冲销'}${cfg.label}记录 #${record.id}，原因：${reason}`);
      emitEvent(db, isInvoice ? 'INVOICE_RED' : 'FINANCE_REVERSED', {
        bizType: bizType(type), bizId: record.contract_id, receivers: [ownerOf(contract)],
        payload: { contract_no: contract.contract_no, record_kind: kind, record_id: record.id, reversal_id: newId, amount: record.amount, reason },
      });
    })();
    deps.recheck(type, record.contract_id);
    return { success: true, reversal_id: newId, terms: service.termsView(type, record.contract_id), current_steps: deps.currentSteps(type, record.contract_id) };
  }));

  // ---------------- 收款确认 ----------------
  app.post('/api/finance/receipts/:id/confirm', (req, res) => handle(res, () => {
    const record = db.prepare('SELECT * FROM receipt_records WHERE id = ?').get(Number(req.params.id)) as any;
    if (!record) throw new FlowError(404, '记录不存在');
    const contract = contractOf('SALES', record.contract_id);
    if (record.confirm_status !== 'PENDING') throw new FlowError(409, '该收款不是待确认状态');
    const action = String(req.body?.action || 'CONFIRM').toUpperCase();
    if (action !== 'CONFIRM' && action !== 'RETURN') throw new FlowError(400, '操作只能是确认或退回');
    const comment = req.body?.comment ? String(req.body.comment) : null;
    if (action === 'RETURN' && !comment) throw new FlowError(400, '请填写退回原因');
    db.transaction(() => {
      db.prepare(`UPDATE receipt_records SET confirm_status = ?, confirmed_by = ?, confirmed_at = ?, confirm_comment = ? WHERE id = ?`)
        .run(action === 'CONFIRM' ? 'CONFIRMED' : 'RETURNED', actorId(), nowIso(), comment, record.id);
      deps.syncAggregates('SALES', record.contract_id);
      deps.logFinance('SALES', record.contract_id, 'RECEIPT', record.amount, `${action === 'CONFIRM' ? '确认到账' : '退回'}收款记录 #${record.id}${comment ? `：${comment}` : ''}`);
      if (action === 'RETURN') {
        emitEvent(db, 'RECEIPT_RETURNED', {
          bizType: 'SALES_CONTRACT', bizId: record.contract_id, receivers: [record.operator_id ?? 0],
          payload: { contract_no: contract.contract_no, record_id: record.id, amount: record.amount, comment },
        });
      }
    })();
    if (action === 'CONFIRM') deps.recheck('SALES', record.contract_id);
    return { success: true, terms: service.termsView('SALES', record.contract_id), current_steps: deps.currentSteps('SALES', record.contract_id) };
  }));

  // ---------------- 系统设置：收款需财务确认 ----------------
  app.get('/api/system-settings/receipt-requires-confirm', (_req, res) => handle(res, () => ({ value: receiptRequiresConfirm(db) })));
  app.put('/api/system-settings/receipt-requires-confirm', (req, res) => handle(res, () => {
    db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('receipt_requires_confirm', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(req.body?.value ? '1' : '0', actorId(), nowIso());
    return { value: getSetting(db, 'receipt_requires_confirm') === '1' };
  }));
}

/**
 * 登记收款时的确认状态：开关打开且登记人没有 finance.confirm 时为“待确认”，并通知能确认的人。
 * 在 server.ts 的收款事务内调用。
 */
export function receiptConfirmStatus(db: Database.Database): 'CONFIRMED' | 'PENDING' {
  if (!receiptRequiresConfirm(db)) return 'CONFIRMED';
  return currentUser()?.permissions.has('finance.confirm') ? 'CONFIRMED' : 'PENDING';
}

export function notifyPendingReceipt(db: Database.Database, contract: { id: number; contract_no: string }, recordId: number, amount: number) {
  emitEvent(db, 'RECEIPT_PENDING_CONFIRM', {
    bizType: 'SALES_CONTRACT', bizId: contract.id, receivers: usersWithPermission(db, 'finance.confirm'),
    payload: { contract_no: contract.contract_no, record_id: recordId, amount },
  });
}

/** 款项到期提醒（每日）：7 天内到期、到期当日、逾期（每周一）；同一款项同一类事件一天最多一次 */
export function runPaymentTermScheduler(db: Database.Database, service: FinanceService, now: Date = new Date()) {
  const today = localDate(now.getTime());
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const contracts = db.prepare(`
    SELECT DISTINCT t.contract_type, t.contract_id FROM contract_payment_terms t
  `).all() as Array<{ contract_type: Kind; contract_id: number }>;
  let emitted = 0;
  const already = db.prepare(`
    SELECT 1 FROM domain_events WHERE event_type = ? AND json_extract(payload_json, '$.term_id') = ? AND json_extract(payload_json, '$.notice_date') = ? LIMIT 1
  `);
  db.transaction(() => {
    for (const ref of contracts) {
      const contract = db.prepare(`SELECT * FROM ${contractTable(ref.contract_type)} WHERE id = ?`).get(ref.contract_id) as any;
      if (!contract || (contract.audit_status || 'DRAFT') !== 'APPROVED') continue;
      const flow = db.prepare('SELECT status FROM contract_flows WHERE contract_type = ? AND contract_id = ?').get(ref.contract_type, ref.contract_id) as any;
      if (flow && ['TERMINATED', 'CANCELLED'].includes(flow.status)) continue;
      const view = service.termsView(ref.contract_type, ref.contract_id, today);
      for (const t of view.terms) {
        if (t.status === 'SETTLED' || !t.plan_date) continue;
        let eventType: string | null = null;
        if (t.plan_date === today) eventType = 'TERM_DUE_TODAY';
        else if (t.plan_date > today && t.plan_date <= addDays(today, 7)) eventType = 'TERM_DUE_SOON';
        else if (t.plan_date < today && weekday === 1) eventType = 'TERM_OVERDUE';
        if (!eventType || already.get(eventType, t.id, today)) continue;
        emitEvent(db, eventType, {
          bizType: bizType(ref.contract_type), bizId: ref.contract_id, receivers: [contract.owner_id ?? contract.created_by_id ?? 0],
          payload: {
            term_id: t.id, notice_date: today, contract_no: contract.contract_no, term_name: t.name, plan_date: t.plan_date,
            amount: t.amount, unsettled_amount: t.unsettled_amount,
          },
        });
        emitted++;
      }
    }
  })();
  return { emitted };
}
