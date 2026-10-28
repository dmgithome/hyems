// --------------------------------------------
// 款项计划与分摊（S3）：读写款项、触发事实、分摊视图、款项余额
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  allocateRecords,
  computePlanDate,
  resolveTriggerDate,
  termStatus,
  TERM_NAMES,
  validateTerms,
  type AllocRecord,
  type TermDraft,
  type TriggerFacts,
} from '../../shared/domain/paymentTerms';
import { localDate } from '../../shared/domain/workCalendar';
import { firstAttachmentDate } from '../flow/attachments';
import { FlowError } from '../flow/common';

type Kind = 'PURCHASE' | 'SALES';
const contractTable = (type: Kind) => (type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const lineTable = (type: Kind) => (type === 'PURCHASE' ? 'purchase_contract_lines' : 'sales_contract_lines');
const cents = (n: number) => Math.round(Number(n || 0) * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface TermRow {
  id: number;
  contract_type: Kind;
  contract_id: number;
  seq: number;
  name_code: string;
  name: string;
  ratio: number | null;
  amount: number;
  trigger_event: TermDraft['trigger_event'];
  offset_days: number;
  fixed_date: string | null;
  invoice_rule: TermDraft['invoice_rule'];
  remarks: string | null;
}

export class FinanceService {
  /** S6：销售合同最后一台设备的安装验收日期（未全部验收为 null） */
  acceptanceDateOf: ((salesContractId: number) => string | null) | null = null;

  constructor(private db: Database.Database) {}

  terms(type: Kind, id: number): TermRow[] {
    return this.db.prepare('SELECT * FROM contract_payment_terms WHERE contract_type = ? AND contract_id = ? ORDER BY seq').all(type, id) as TermRow[];
  }

  /** 款项计划日期依据的事实：签订、盖章版、首次 / 全部执行、验收、质保期满 */
  triggerFacts(type: Kind, id: number): TriggerFacts {
    const c = this.db.prepare(`SELECT * FROM ${contractTable(type)} WHERE id = ?`).get(id) as any;
    if (!c) return {};
    const planned = Number((this.db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM ${lineTable(type)} WHERE contract_id = ?`).get(id) as any).q);
    const [normal, reversal] = type === 'PURCHASE' ? ['PURCHASE_IN', 'PURCHASE_IN_REVERSAL'] : ['SALES_OUT', 'SALES_OUT_REVERSAL'];
    const docs = this.db.prepare(`
      SELECT business_type, movement_date, total_quantity FROM stock_documents
      WHERE contract_type = ? AND contract_id = ? AND business_type IN (?, ?) ORDER BY movement_date, id
    `).all(type, id, normal, reversal) as any[];
    let cumulative = 0;
    let first: string | null = null;
    let full: string | null = null;
    for (const d of docs) {
      cumulative += (d.business_type === reversal ? -1 : 1) * Number(d.total_quantity || 0);
      if (cumulative > 0 && !first) first = d.movement_date;
      if (cumulative <= 0) first = null;
      if (planned > 0 && cumulative >= planned && !full) full = d.movement_date;
      if (cumulative < planned) full = null;
    }
    const attachmentDate = (kind: string) => {
      const t = firstAttachmentDate(this.db, type, id, kind);
      return t ? localDate(Date.parse(t)) : null;
    };
    return {
      signed_date: type === 'PURCHASE' ? c.created_at : c.signed_date,
      signed_copy_date: attachmentDate('SIGNED_COPY'),
      first_execution_date: first,
      full_execution_date: full,
      // 验收：系统内安装验收优先，无安装验收的合同取上传验收单的日期
      acceptance_date: (type === 'SALES' ? this.acceptanceDateOf?.(id) : null) ?? attachmentDate('ACCEPTANCE'),
      warranty_end_date: c.warranty_end_date ?? null,
    };
  }

  /** 收付款记录（收款只计已确认的） */
  settleRecords(type: Kind, id: number): AllocRecord[] {
    const rows = type === 'PURCHASE'
      ? (this.db.prepare(`SELECT id, amount, payment_date AS date, term_id, reversal_of_id FROM payment_records WHERE contract_id = ?`).all(id) as any[])
      : (this.db.prepare(`SELECT id, amount, receipt_date AS date, term_id, reversal_of_id FROM receipt_records WHERE contract_id = ? AND COALESCE(confirm_status, 'CONFIRMED') = 'CONFIRMED'`).all(id) as any[]);
    return rows.map((r) => ({ ...r, date: String(r.date || '') }));
  }

  invoiceRecords(type: Kind, id: number): AllocRecord[] {
    return (this.db.prepare(`SELECT id, amount, invoice_date AS date, term_id, reversal_of_id FROM invoice_records WHERE contract_id = ? AND contract_type = ?`).all(id, type) as any[])
      .map((r) => ({ ...r, date: String(r.date || '') }));
  }

  /** 款项视图：计划日期、状态、已结、已开票、分摊明细（全部为派生值） */
  termsView(type: Kind, id: number, today = localDate(Date.now())) {
    const terms = this.terms(type, id);
    const facts = this.triggerFacts(type, id);
    const alloc = allocateRecords(terms, this.settleRecords(type, id));
    const invoiceAlloc = allocateRecords(terms, this.invoiceRecords(type, id));
    const contract = this.db.prepare(`SELECT total_amount FROM ${contractTable(type)} WHERE id = ?`).get(id) as any;
    const items = terms.map((t) => {
      const triggerDate = resolveTriggerDate(t.trigger_event, facts, t.fixed_date);
      const planDate = computePlanDate(triggerDate, t.offset_days);
      const settled = alloc.settled.get(t.id) ?? 0;
      return {
        ...t,
        trigger_date: triggerDate,
        plan_date: planDate,
        status: termStatus({ amount: t.amount, plan_date: planDate }, settled, today),
        settled_amount: settled,
        unsettled_amount: round2(t.amount - settled),
        invoiced_amount: invoiceAlloc.settled.get(t.id) ?? 0,
        uninvoiced_amount: round2(t.amount - (invoiceAlloc.settled.get(t.id) ?? 0)),
        settled_parts: alloc.parts.get(t.id) ?? [],
        invoiced_parts: invoiceAlloc.parts.get(t.id) ?? [],
      };
    });
    const totalAmount = Number(contract?.total_amount || 0);
    const termsTotal = round2(terms.reduce((s, t) => s + Number(t.amount), 0));
    return {
      terms: items,
      has_terms: terms.length > 0,
      total_amount: totalAmount,
      terms_total: termsTotal,
      total_matches: terms.length === 0 || cents(termsTotal) === cents(totalAmount),
      unallocated_settled: alloc.unallocated,
      unallocated_invoiced: invoiceAlloc.unallocated,
      facts,
    };
  }

  /** 登记时校验：本次金额不超过所选款项的未结 / 未开票金额 */
  assertWithinTerm(type: Kind, id: number, termId: number, amount: number, mode: 'settle' | 'invoice') {
    const view = this.termsView(type, id);
    const term = view.terms.find((t) => t.id === termId);
    if (!term) throw new FlowError(400, '所选款项不属于该合同');
    const remaining = mode === 'settle' ? term.unsettled_amount : term.uninvoiced_amount;
    if (cents(amount) > cents(remaining)) {
      throw new FlowError(400, `超出“${term.name}”${mode === 'settle' ? '未结' : '未开票'}金额 ¥${remaining.toFixed(2)}`);
    }
  }

  /** 给流程用的事实：盖章版是否已传、各款项是否已结清、最早未结款项的计划日期 */
  flowFacts(type: Kind, id: number) {
    const view = this.termsView(type, id);
    const settledByName: Record<string, boolean> = {};
    for (const code of TERM_NAMES.map((n) => n.code)) {
      const same = view.terms.filter((t) => t.name_code === code);
      settledByName[code] = same.length > 0 && same.every((t) => t.status === 'SETTLED');
    }
    const nextPlan = view.terms.filter((t) => t.status !== 'SETTLED' && t.plan_date).map((t) => t.plan_date!).sort()[0] ?? null;
    return {
      signed_copy: Boolean(view.facts.signed_copy_date),
      term_settled: settledByName,
      term_plan_date: nextPlan,
    };
  }

  /**
   * 整体保存款项（按 id 更新、新增、删除；已有收付款或发票分摊到的款项不能删除）。
   * 调用方负责“冻结”判断与事务；合计校验见 validateTermsTotal（提交审批、变更生效时强制）。
   */
  saveTerms(type: Kind, id: number, drafts: TermDraft[]) {
    const violations = validateTerms(drafts);
    if (violations.length) throw new FlowError(400, violations[0].message, violations);
    const existing = this.terms(type, id);
    const keepIds = new Set(drafts.filter((d) => d.id).map((d) => Number(d.id)));
    for (const d of drafts) {
      if (d.id && !existing.some((e) => e.id === Number(d.id))) throw new FlowError(400, '款项不属于该合同');
    }
    for (const e of existing.filter((x) => !keepIds.has(x.id))) {
      const used = ['payment_records', 'receipt_records', 'invoice_records'].some((table) =>
        Boolean(this.db.prepare(`SELECT 1 FROM ${table} WHERE term_id = ? LIMIT 1`).get(e.id))
      );
      if (used) throw new FlowError(409, `款项“${e.name}”已有收付款或发票记录，不能删除`);
    }
    this.db.transaction(() => {
      // 先把序号挪开，避免唯一约束冲突
      this.db.prepare('UPDATE contract_payment_terms SET seq = -id WHERE contract_type = ? AND contract_id = ?').run(type, id);
      for (const e of existing.filter((x) => !keepIds.has(x.id))) this.db.prepare('DELETE FROM contract_payment_terms WHERE id = ?').run(e.id);
      drafts.forEach((d, i) => {
        const values = [
          i + 1, d.name_code, d.name || TERM_NAMES.find((n) => n.code === d.name_code)?.label || d.name_code,
          d.ratio ?? null, round2(Number(d.amount)), d.trigger_event, Number(d.offset_days || 0),
          d.trigger_event === 'FIXED_DATE' ? d.fixed_date ?? null : null, d.invoice_rule, d.remarks ?? null,
        ];
        if (d.id) {
          this.db.prepare(`
            UPDATE contract_payment_terms SET seq = ?, name_code = ?, name = ?, ratio = ?, amount = ?, trigger_event = ?, offset_days = ?,
              fixed_date = ?, invoice_rule = ?, remarks = ? WHERE id = ?
          `).run(...values, Number(d.id));
        } else {
          this.db.prepare(`
            INSERT INTO contract_payment_terms (seq, name_code, name, ratio, amount, trigger_event, offset_days, fixed_date, invoice_rule, remarks, contract_type, contract_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(...values, type, id);
        }
      });
    })();
  }

  /** 版本快照与关键内容里的款项（稳定字段） */
  snapshotTerms(type: Kind, id: number) {
    return this.terms(type, id).map((t) => ({
      id: t.id, seq: t.seq, name_code: t.name_code, name: t.name, ratio: t.ratio, amount: round2(t.amount),
      trigger_event: t.trigger_event, offset_days: t.offset_days, fixed_date: t.fixed_date, invoice_rule: t.invoice_rule,
    }));
  }
}
