import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  allocateRecords,
  computePlanDate,
  resolveTriggerDate,
  splitByRatio,
  termStatus,
  validateTermsTotal,
  type TriggerEvent,
} from '../shared/domain/paymentTerms';
import { validateFinanceReversal, validateStockReversal } from '../shared/domain/reversal';

const cents = (n: number) => Math.round(n * 100);

describe('Property 1: 款项合计', () => {
  it('splitByRatio 之和等于总额；三笔以内每笔与理论值相差不超过 1 分', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000_000 }).map((c) => c / 100),
        fc.array(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 3 }),
        (total, raw) => {
          // 归一为合计 100 的比例
          const ratios = [...raw.slice(0, -1)];
          const rest = 100 - ratios.reduce((s, r) => s + r, 0);
          if (rest <= 0) return;
          ratios.push(rest);
          const amounts = splitByRatio(total, ratios);
          expect(amounts.reduce((s, a) => s + cents(a), 0)).toBe(cents(total));
          amounts.forEach((a, i) => expect(Math.abs(cents(a) - (cents(total) * ratios[i]) / 100)).toBeLessThanOrEqual(1));
          expect(validateTermsTotal(amounts.map((amount) => ({ amount })), total)).toEqual([]);
        }
      )
    );
  });

  it('合计不等于总额时报错', () => {
    expect(validateTermsTotal([{ amount: 30 }, { amount: 60 }], 100)[0].message).toBe('款项合计 ¥90.00 与合同总额 ¥100.00 不一致');
    expect(validateTermsTotal([], 100)).toEqual([]);
  });
});

describe('Property 2: 分摊守恒', () => {
  it('各款项已结之和 + 未分摊 = 记录之和；每笔已结在 0 与款项金额之间', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 10_000 }), { minLength: 1, maxLength: 4 }),
        fc.array(
          fc.record({
            amount: fc.integer({ min: -5_000, max: 8_000 }).filter((n) => n !== 0),
            day: fc.integer({ min: 1, max: 28 }),
            term: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
            reverses: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
          }),
          { maxLength: 12 }
        ),
        (termAmounts, specs) => {
          const terms = termAmounts.map((a, i) => ({ id: i + 1, seq: i + 1, amount: a / 100 }));
          const records = specs.map((s, i) => ({
            id: i + 1,
            amount: s.amount / 100,
            date: `2026-01-${String(s.day).padStart(2, '0')}`,
            term_id: s.term != null && s.term < terms.length ? terms[s.term].id : null,
            reversal_of_id: s.amount < 0 && s.reverses != null && s.reverses < i ? s.reverses + 1 : null,
          }));
          const alloc = allocateRecords(terms, records);
          const settledSum = Array.from(alloc.settled.values()).reduce((s, v) => s + cents(v), 0);
          expect(settledSum + cents(alloc.unallocated)).toBe(records.reduce((s, r) => s + cents(r.amount), 0));
          for (const t of terms) {
            const settled = cents(alloc.settled.get(t.id)!);
            expect(settled).toBeGreaterThanOrEqual(0);
            expect(settled).toBeLessThanOrEqual(cents(t.amount));
          }
        }
      )
    );
  });

  it('未指定款项的记录按序号先后填入；冲销从原记录所在款项扣减', () => {
    const terms = [{ id: 1, seq: 1, amount: 30 }, { id: 2, seq: 2, amount: 70 }];
    const a = allocateRecords(terms, [
      { id: 1, amount: 50, date: '2026-01-01' },
      { id: 2, amount: -20, date: '2026-01-02', reversal_of_id: 1 },
    ]);
    expect(a.settled.get(1)).toBe(30);
    expect(a.settled.get(2)).toBe(0);
    expect(a.unallocated).toBe(0);
  });
});

describe('Property 3: 计划日期派生', () => {
  const events: TriggerEvent[] = ['SIGNED', 'SIGNED_COPY', 'FIRST_EXECUTION', 'FULL_EXECUTION', 'ACCEPTANCE', 'WARRANTY_END'];
  it('事件未发生时为空，发生时等于事件日期 + 天数', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...events),
        fc.option(fc.integer({ min: 0, max: 3000 }).map((d) => new Date(Date.UTC(2024, 0, 1 + d)).toISOString().slice(0, 10)), { nil: null }),
        fc.integer({ min: 0, max: 400 }),
        (event, date, days) => {
          const facts = {
            signed_date: date, signed_copy_date: date, first_execution_date: date, full_execution_date: date,
            acceptance_date: date, warranty_end_date: date,
          };
          const plan = computePlanDate(resolveTriggerDate(event, facts), days);
          if (!date) expect(plan).toBeNull();
          else expect(plan).toBe(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10));
        }
      )
    );
    expect(computePlanDate(resolveTriggerDate('FIXED_DATE', {}, '2026-03-31'), 1)).toBe('2026-04-01');
  });

  it('款项状态', () => {
    expect(termStatus({ amount: 100, plan_date: null }, 0, '2026-10-28')).toBe('PENDING_TRIGGER');
    expect(termStatus({ amount: 100, plan_date: '2026-10-27' }, 50, '2026-10-28')).toBe('OVERDUE');
    expect(termStatus({ amount: 100, plan_date: '2026-11-03' }, 0, '2026-10-28')).toBe('DUE_SOON');
    expect(termStatus({ amount: 100, plan_date: '2026-12-01' }, 10, '2026-10-28')).toBe('PARTIAL');
    expect(termStatus({ amount: 100, plan_date: '2026-12-01' }, 100, '2026-10-28')).toBe('SETTLED');
  });
});

describe('Property 4: 冲销净额为零且仅一次（规则层）', () => {
  it('正常记录可冲销；已冲销、冲销记录、退货抵扣被拒；红冲必须有红字发票号', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }).map((c) => c / 100), (amount) => {
        expect(validateFinanceReversal({ record_kind: 'NORMAL', amount }, { reason: '录错', isInvoice: false })).toEqual([]);
        const again = validateFinanceReversal({ record_kind: 'NORMAL', amount, reversed_by_id: 9, reversed_at: '2026-10-01T00:00:00Z' }, { reason: '再冲', isInvoice: false });
        expect(again[0].conflict).toBe(true);
        expect(validateFinanceReversal({ record_kind: 'REVERSAL', amount: -amount }, { reason: 'x', isInvoice: false })).toHaveLength(1);
        expect(validateFinanceReversal({ record_kind: 'NORMAL', amount }, { reason: 'x', isInvoice: true })[0].message).toBe('请填写红字发票号');
      })
    );
  });
});

describe('Property 6: 冲红前置', () => {
  const statusArb = fc.constantFrom('STOCK', 'SOLD', 'LOAN', 'REPAIR', 'RMA', 'SCRAP');
  it('拒绝当且仅当存在不在原状态或有后续单据的设备', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ status: statusArb, downstream: fc.boolean(), sameContract: fc.boolean() }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom<'IN' | 'OUT'>('IN', 'OUT'),
        (specs, direction) => {
          const items = specs.map((_, i) => ({ serial_number: `SN${i}`, reversed_at: null }));
          const devices = specs.map((s, i) => ({
            serial_number: `SN${i}`, status_id: s.status, downstream: s.downstream ? ['维修工单'] : [],
            sales_contract_id: s.sameContract ? 7 : 8,
          }));
          const doc = { business_type: direction === 'IN' ? 'PURCHASE_IN' : 'SALES_OUT', contract_id: 7 };
          const violations = validateStockReversal(doc, items, devices, direction, '扫错');
          const expectedBlocked = specs.some((s) =>
            direction === 'IN' ? s.status !== 'STOCK' || s.downstream : s.status !== 'SOLD' || !s.sameContract || s.downstream
          );
          expect(violations.length > 0).toBe(expectedBlocked);
        }
      )
    );
  });

  it('已冲过的序列号不能再冲；原因必填', () => {
    const doc = { business_type: 'PURCHASE_IN', contract_id: 1 };
    const devices = [{ serial_number: 'A', status_id: 'STOCK' }];
    expect(validateStockReversal(doc, [{ serial_number: 'A', reversed_at: '2026-10-01' }], devices, 'IN', '重复')[0].message).toContain('已冲红过');
    expect(validateStockReversal(doc, [{ serial_number: 'A' }], devices, 'IN', '')[0].message).toBe('请填写冲红原因');
  });
});
