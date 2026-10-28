// --------------------------------------------
// 款项计划（S3）：比例拆分、合计校验、计划日期、分摊、款项状态（纯函数）
// 金额一律按“分”计算，避免浮点误差。
// --------------------------------------------
import type { RuleViolation } from './org';

export type TriggerEvent = 'SIGNED' | 'SIGNED_COPY' | 'FIRST_EXECUTION' | 'FULL_EXECUTION' | 'ACCEPTANCE' | 'WARRANTY_END' | 'FIXED_DATE';
export type InvoiceRule = 'INVOICE_FIRST' | 'PAYMENT_FIRST' | 'NO_INVOICE';
export type TermStatus = 'PENDING_TRIGGER' | 'NOT_DUE' | 'DUE_SOON' | 'OVERDUE' | 'PARTIAL' | 'SETTLED';

export const TERM_NAMES: Array<{ code: string; label: string }> = [
  { code: 'PREPAY', label: '预付款' },
  { code: 'ARRIVAL', label: '到货款' },
  { code: 'ACCEPTANCE', label: '验收款' },
  { code: 'PROGRESS', label: '进度款' },
  { code: 'RETENTION', label: '质保金' },
  { code: 'SERVICE_FEE', label: '服务费' },
  { code: 'OTHER', label: '其他' },
];

export const TRIGGER_EVENTS: Array<{ code: TriggerEvent; label: string; labelByType?: Partial<Record<'PURCHASE' | 'SALES', string>> }> = [
  { code: 'SIGNED', label: '签订' },
  { code: 'SIGNED_COPY', label: '双方盖章版上传' },
  { code: 'FIRST_EXECUTION', label: '首次入库 / 出库', labelByType: { PURCHASE: '首次入库', SALES: '首次出库' } },
  { code: 'FULL_EXECUTION', label: '全部入库 / 出库', labelByType: { PURCHASE: '全部入库', SALES: '全部出库' } },
  { code: 'ACCEPTANCE', label: '验收' },
  { code: 'WARRANTY_END', label: '质保期满' },
  { code: 'FIXED_DATE', label: '固定日期' },
];

export const INVOICE_RULES: Array<{ code: InvoiceRule; label: string }> = [
  { code: 'INVOICE_FIRST', label: '先票后款' },
  { code: 'PAYMENT_FIRST', label: '先款后票' },
  { code: 'NO_INVOICE', label: '无需发票' },
];

export const TERM_STATUS_LABELS: Record<TermStatus, string> = {
  PENDING_TRIGGER: '待触发',
  NOT_DUE: '未到期',
  DUE_SOON: '7 天内到期',
  OVERDUE: '已逾期',
  PARTIAL: '部分结清',
  SETTLED: '已结清',
};

export interface TermDraft {
  id?: number;
  name_code: string;
  name: string;
  ratio?: number | null;
  amount: number;
  trigger_event: TriggerEvent;
  offset_days: number;
  fixed_date?: string | null;
  invoice_rule: InvoiceRule;
  remarks?: string | null;
}

const toCents = (n: number) => Math.round(Number(n || 0) * 100);
const fromCents = (c: number) => c / 100;
const money = (n: number) => `¥${fromCents(toCents(n)).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** 按比例拆分合同总额：到分；比例合计为 100% 时尾差计入最后一笔 */
export function splitByRatio(total: number, ratios: number[]): number[] {
  const totalCents = toCents(total);
  const cents = ratios.map((r) => Math.round((totalCents * Number(r || 0)) / 100));
  const ratioSum = ratios.reduce((s, r) => s + Number(r || 0), 0);
  if (cents.length > 0 && Math.abs(ratioSum - 100) < 1e-9) {
    const others = cents.slice(0, -1).reduce((s, c) => s + c, 0);
    cents[cents.length - 1] = totalCents - others;
  }
  return cents.map(fromCents);
}

/** 款项合计必须等于合同总额（没有款项时不校验） */
export function validateTermsTotal(terms: Array<{ amount: number }>, total: number): RuleViolation[] {
  if (terms.length === 0) return [];
  const sum = terms.reduce((s, t) => s + toCents(t.amount), 0);
  if (sum !== toCents(total)) {
    return [{ field: 'terms', message: `款项合计 ${money(fromCents(sum))} 与合同总额 ${money(total)} 不一致` }];
  }
  return [];
}

/** 单笔款项字段校验 */
export function validateTerms(terms: TermDraft[]): RuleViolation[] {
  const v: RuleViolation[] = [];
  terms.forEach((t, i) => {
    const at = (message: string) => v.push({ field: `terms[${i}]`, message: `第 ${i + 1} 笔款项：${message}` });
    if (!TERM_NAMES.some((n) => n.code === t.name_code)) at('请选择款项名称');
    if (!(toCents(t.amount) > 0)) at('金额必须大于 0');
    if (t.ratio != null && !(Number(t.ratio) > 0 && Number(t.ratio) <= 100)) at('比例需在 0～100 之间');
    if (!TRIGGER_EVENTS.some((e) => e.code === t.trigger_event)) at('请选择触发事件');
    if (!Number.isInteger(Number(t.offset_days)) || Number(t.offset_days) < 0) at('触发后天数需为不小于 0 的整数');
    if (t.trigger_event === 'FIXED_DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(String(t.fixed_date || ''))) at('请填写固定日期');
    if (!INVOICE_RULES.some((r) => r.code === t.invoice_rule)) at('请选择票款顺序');
  });
  return v;
}

// --------------------------------------------
// 计划日期（Property 3）
// --------------------------------------------
export interface TriggerFacts {
  signed_date?: string | null;
  signed_copy_date?: string | null;
  first_execution_date?: string | null;
  full_execution_date?: string | null;
  acceptance_date?: string | null;
  warranty_end_date?: string | null;
}

const dateOnly = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

export function resolveTriggerDate(event: TriggerEvent, f: TriggerFacts, fixedDate?: string | null): string | null {
  switch (event) {
    case 'SIGNED': return dateOnly(f.signed_date);
    case 'SIGNED_COPY': return dateOnly(f.signed_copy_date);
    case 'FIRST_EXECUTION': return dateOnly(f.first_execution_date);
    case 'FULL_EXECUTION': return dateOnly(f.full_execution_date);
    case 'ACCEPTANCE': return dateOnly(f.acceptance_date);
    case 'WARRANTY_END': return dateOnly(f.warranty_end_date);
    case 'FIXED_DATE': return dateOnly(fixedDate);
    default: return null;
  }
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + Number(days || 0))).toISOString().slice(0, 10);
}

export function computePlanDate(triggerDate: string | null, offsetDays: number): string | null {
  return triggerDate ? addDays(triggerDate, offsetDays) : null;
}

// --------------------------------------------
// 分摊（Property 2）
// --------------------------------------------
export interface AllocTerm {
  id: number;
  seq: number;
  amount: number;
}

export interface AllocRecord {
  id: number;
  amount: number;
  date: string;
  term_id?: number | null;
  reversal_of_id?: number | null;
}

export interface Allocation {
  /** 每笔款项已结金额 */
  settled: Map<number, number>;
  /** 每笔款项包含哪些记录及金额 */
  parts: Map<number, Array<{ record_id: number; amount: number }>>;
  /** 超出款项或无处扣减的金额（正为多收付，负为多冲） */
  unallocated: number;
}

/**
 * 读取时分摊，不改写原记录：
 * 指定了款项的记录先计入该款项；其余正数记录按日期先后填入序号最小的未满款项；
 * 负数记录从原记录所在款项扣减，原记录无款项时从最后一个有余额的款项扣减；超出部分记“未分摊”。
 */
export function allocateRecords(terms: AllocTerm[], records: AllocRecord[]): Allocation {
  const ordered = [...terms].sort((a, b) => a.seq - b.seq);
  const cap = new Map(ordered.map((t) => [t.id, toCents(t.amount)]));
  const settled = new Map<number, number>(ordered.map((t) => [t.id, 0]));
  const parts = new Map<number, Array<{ record_id: number; amount: number }>>(ordered.map((t) => [t.id, []]));
  const recordParts = new Map<number, Array<{ term_id: number; cents: number }>>();
  let unallocated = 0;

  const put = (termId: number, recordId: number, cents: number) => {
    settled.set(termId, settled.get(termId)! + cents);
    parts.get(termId)!.push({ record_id: recordId, amount: fromCents(cents) });
    recordParts.set(recordId, [...(recordParts.get(recordId) ?? []), { term_id: termId, cents }]);
  };

  const sorted = [...records].sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));
  const withTerm = sorted.filter((r) => r.term_id != null && cap.has(r.term_id));
  const withoutTerm = sorted.filter((r) => r.term_id == null || !cap.has(r.term_id));

  for (const r of withTerm) {
    const cents = toCents(r.amount);
    const termId = r.term_id!;
    const current = settled.get(termId)!;
    if (cents >= 0) {
      const take = Math.min(cents, Math.max(0, cap.get(termId)! - current));
      if (take > 0) put(termId, r.id, take);
      unallocated += cents - take;
    } else {
      const take = Math.min(-cents, current);
      if (take > 0) put(termId, r.id, -take);
      unallocated += cents + take;
    }
  }

  for (const r of withoutTerm) {
    let cents = toCents(r.amount);
    if (cents > 0) {
      for (const t of ordered) {
        if (cents <= 0) break;
        const space = cap.get(t.id)! - settled.get(t.id)!;
        if (space <= 0) continue;
        const take = Math.min(space, cents);
        put(t.id, r.id, take);
        cents -= take;
      }
      unallocated += cents;
    } else if (cents < 0) {
      let need = -cents;
      // 先从原记录所在款项扣减
      const origin = r.reversal_of_id != null ? [...(recordParts.get(r.reversal_of_id) ?? [])].reverse() : [];
      const targets = [...origin.map((p) => p.term_id), ...[...ordered].reverse().map((t) => t.id)];
      for (const termId of targets) {
        if (need <= 0) break;
        const available = settled.get(termId)!;
        if (available <= 0) continue;
        const take = Math.min(available, need);
        put(termId, r.id, -take);
        need -= take;
      }
      unallocated -= need;
    }
  }

  return {
    settled: new Map(Array.from(settled.entries()).map(([k, v]) => [k, fromCents(v)])),
    parts,
    unallocated: fromCents(unallocated),
  };
}

/** 款项状态（派生）：已结清 > 已逾期 > 7 天内到期 > 部分结清 > 待触发 / 未到期 */
export function termStatus(term: { amount: number; plan_date: string | null }, settled: number, today: string): TermStatus {
  if (toCents(settled) >= toCents(term.amount)) return 'SETTLED';
  if (term.plan_date && term.plan_date < today) return 'OVERDUE';
  if (term.plan_date && term.plan_date <= addDays(today, 7)) return 'DUE_SOON';
  if (toCents(settled) > 0) return 'PARTIAL';
  return term.plan_date ? 'NOT_DUE' : 'PENDING_TRIGGER';
}

// --------------------------------------------
// 常用组合
// --------------------------------------------
const draft = (name_code: string, ratio: number, trigger_event: TriggerEvent, offset_days = 0, invoice_rule: InvoiceRule = 'INVOICE_FIRST'): Omit<TermDraft, 'amount'> & { ratio: number } => ({
  name_code, name: TERM_NAMES.find((n) => n.code === name_code)!.label, ratio, trigger_event, offset_days, invoice_rule,
});

export const TERM_PRESETS: Record<'PURCHASE' | 'SALES', Array<{ label: string; terms: Array<Omit<TermDraft, 'amount'> & { ratio: number }> }>> = {
  PURCHASE: [
    { label: '30% 预付 + 60% 到货后 30 天 + 10% 质保期满', terms: [draft('PREPAY', 30, 'SIGNED'), draft('ARRIVAL', 60, 'FULL_EXECUTION', 30), draft('RETENTION', 10, 'WARRANTY_END')] },
    { label: '50% 预付 + 50% 到货', terms: [draft('PREPAY', 50, 'SIGNED'), draft('ARRIVAL', 50, 'FULL_EXECUTION')] },
    { label: '100% 到货后 30 天', terms: [draft('ARRIVAL', 100, 'FULL_EXECUTION', 30)] },
  ],
  SALES: [
    { label: '30% 预付 + 60% 验收后 30 天 + 10% 质保期满', terms: [draft('PREPAY', 30, 'SIGNED'), draft('ACCEPTANCE', 60, 'ACCEPTANCE', 30), draft('RETENTION', 10, 'WARRANTY_END')] },
    { label: '30% 签订 + 70% 验收', terms: [draft('PREPAY', 30, 'SIGNED'), draft('ACCEPTANCE', 70, 'ACCEPTANCE')] },
    { label: '100% 验收后 30 天', terms: [draft('ACCEPTANCE', 100, 'ACCEPTANCE', 30)] },
  ],
};

/** 按常用组合生成款项（金额按合同总额拆分） */
export function buildPresetTerms(type: 'PURCHASE' | 'SALES', index: number, total: number): TermDraft[] {
  const preset = TERM_PRESETS[type][index];
  if (!preset) return [];
  const amounts = splitByRatio(total, preset.terms.map((t) => t.ratio));
  return preset.terms.map((t, i) => ({ ...t, amount: amounts[i], fixed_date: null, remarks: null }));
}
