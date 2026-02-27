/**
 * 属性测试：逾期借出判断正确性
 * **Feature: return-loan-enhancement, Property 16: 逾期借出判断正确性**
 * **Validates: Requirements 7.4**
 * 
 * *For any* 借出单，若状态为 'ACTIVE' 且当前日期 > due_date，则应标记为逾期
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { isLoanOverdue } from '../types';

// 辅助函数：生成 YYYY-MM-DD 格式的日期字符串
function formatDateString(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// 辅助函数：从基准日期计算偏移后的日期字符串
function addDays(baseDate: string, days: number): string {
  const date = new Date(baseDate + 'T00:00:00');
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return formatDateString(year, month, day);
}

// 辅助函数：创建一个固定的基准日期对象
function createBaseDate(dateStr: string): Date {
  const date = new Date(dateStr + 'T00:00:00');
  date.setHours(0, 0, 0, 0);
  return date;
}

describe('Property 16: 逾期借出判断正确性', () => {
  // 生成有效的基准日期字符串 (YYYY-MM-DD)
  const baseDateArb = fc.record({
    year: fc.integer({ min: 2020, max: 2029 }),
    month: fc.integer({ min: 1, max: 12 }),
    day: fc.integer({ min: 1, max: 28 }) // 使用28避免月末问题
  }).map(({ year, month, day }) => formatDateString(year, month, day));

  /**
   * Property 16.1: 非 ACTIVE 状态的借出单不应标记为逾期
   * 只有 ACTIVE 状态的借出单才可能逾期
   */
  it('非 ACTIVE 状态的借出单不应标记为逾期', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('RETURNED', 'OVERDUE'),
        baseDateArb,
        fc.integer({ min: -30, max: 30 }), // 任意天数偏移
        (status, currentDateStr, daysOffset) => {
          const dueDateStr = addDays(currentDateStr, daysOffset);
          const currentDate = createBaseDate(currentDateStr);
          
          const loanOrder = {
            status,
            due_date: dueDateStr
          };

          const result = isLoanOverdue(loanOrder, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16.2: ACTIVE 状态且当前日期 > due_date 的借出单应标记为逾期
   */
  it('ACTIVE 状态且当前日期 > due_date 的借出单应标记为逾期', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 365 }), // 已逾期天数（至少1天）
        baseDateArb,
        (daysOverdue, currentDateStr) => {
          // due_date 在当前日期之前
          const dueDateStr = addDays(currentDateStr, -daysOverdue);
          const currentDate = createBaseDate(currentDateStr);

          const loanOrder = {
            status: 'ACTIVE',
            due_date: dueDateStr
          };

          const result = isLoanOverdue(loanOrder, currentDate);
          expect(result).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16.3: ACTIVE 状态且当前日期 <= due_date 的借出单不应标记为逾期
   */
  it('ACTIVE 状态且当前日期 <= due_date 的借出单不应标记为逾期', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 365 }), // 剩余天数（0表示当天到期）
        baseDateArb,
        (daysRemaining, currentDateStr) => {
          // due_date 在当前日期或之后
          const dueDateStr = addDays(currentDateStr, daysRemaining);
          const currentDate = createBaseDate(currentDateStr);

          const loanOrder = {
            status: 'ACTIVE',
            due_date: dueDateStr
          };

          const result = isLoanOverdue(loanOrder, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16.4: 逾期判断的边界条件 - 到期当天不算逾期
   */
  it('到期当天不算逾期', () => {
    fc.assert(
      fc.property(
        baseDateArb,
        (currentDateStr) => {
          // due_date 等于当前日期
          const dueDateStr = currentDateStr;
          const currentDate = createBaseDate(currentDateStr);

          const loanOrder = {
            status: 'ACTIVE',
            due_date: dueDateStr
          };

          const result = isLoanOverdue(loanOrder, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 16.5: 逾期判断的边界条件 - 到期后一天算逾期
   */
  it('到期后一天算逾期', () => {
    fc.assert(
      fc.property(
        baseDateArb,
        (currentDateStr) => {
          // due_date 在当前日期前一天
          const dueDateStr = addDays(currentDateStr, -1);
          const currentDate = createBaseDate(currentDateStr);

          const loanOrder = {
            status: 'ACTIVE',
            due_date: dueDateStr
          };

          const result = isLoanOverdue(loanOrder, currentDate);
          expect(result).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});
