/**
 * 属性测试：合同到期预警判断正确性
 * **Feature: return-loan-enhancement, Property 17: 合同到期预警判断正确性**
 * **Validates: Requirements 7.5**
 * 
 * *For any* 出借合同，若状态为 'ACTIVE' 且 end_date 与当前日期相差 ≤ 7 天，则应显示预警
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { isContractExpiringSoon, LoanContractStatus } from '../types';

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

describe('Property 17: 合同到期预警判断正确性', () => {
  // 生成有效的基准日期字符串 (YYYY-MM-DD)
  const baseDateArb = fc.record({
    year: fc.integer({ min: 2020, max: 2029 }),
    month: fc.integer({ min: 1, max: 12 }),
    day: fc.integer({ min: 1, max: 28 }) // 使用28避免月末问题
  }).map(({ year, month, day }) => formatDateString(year, month, day));

  /**
   * Property 17.1: 非 ACTIVE 状态的合同不应显示预警
   * 只有 ACTIVE 状态的合同才需要预警
   */
  it('非 ACTIVE 状态的合同不应显示预警', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<LoanContractStatus>('DRAFT', 'COMPLETED', 'CANCELLED'),
        baseDateArb,
        fc.integer({ min: -30, max: 30 }), // 任意天数偏移
        (status, currentDateStr, daysOffset) => {
          const endDateStr = addDays(currentDateStr, daysOffset);
          const currentDate = createBaseDate(currentDateStr);
          
          const contract = {
            status,
            end_date: endDateStr
          };

          const result = isContractExpiringSoon(contract, 7, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17.2: ACTIVE 状态且剩余天数 <= 7 天的合同应显示预警
   */
  it('ACTIVE 状态且剩余天数 <= 7 天的合同应显示预警', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 7 }), // 剩余天数 0-7 天
        baseDateArb,
        (daysRemaining, currentDateStr) => {
          const endDateStr = addDays(currentDateStr, daysRemaining);
          const currentDate = createBaseDate(currentDateStr);

          const contract = {
            status: 'ACTIVE' as LoanContractStatus,
            end_date: endDateStr
          };

          const result = isContractExpiringSoon(contract, 7, currentDate);
          expect(result).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17.3: ACTIVE 状态且剩余天数 > 7 天的合同不应显示预警
   */
  it('ACTIVE 状态且剩余天数 > 7 天的合同不应显示预警', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 365 }), // 剩余天数 > 7 天
        baseDateArb,
        (daysRemaining, currentDateStr) => {
          const endDateStr = addDays(currentDateStr, daysRemaining);
          const currentDate = createBaseDate(currentDateStr);

          const contract = {
            status: 'ACTIVE' as LoanContractStatus,
            end_date: endDateStr
          };

          const result = isContractExpiringSoon(contract, 7, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17.4: 已过期的合同（剩余天数 < 0）不应显示预警
   * 预警只针对即将到期，不针对已过期
   */
  it('已过期的合同不应显示预警', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 365 }), // 已过期天数
        baseDateArb,
        (daysExpired, currentDateStr) => {
          const endDateStr = addDays(currentDateStr, -daysExpired);
          const currentDate = createBaseDate(currentDateStr);

          const contract = {
            status: 'ACTIVE' as LoanContractStatus,
            end_date: endDateStr
          };

          const result = isContractExpiringSoon(contract, 7, currentDate);
          expect(result).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 17.5: 自定义预警天数应正确生效
   */
  it('自定义预警天数应正确生效', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }), // 自定义预警天数
        fc.integer({ min: 0, max: 60 }), // 剩余天数
        baseDateArb,
        (warningDays, daysRemaining, currentDateStr) => {
          const endDateStr = addDays(currentDateStr, daysRemaining);
          const currentDate = createBaseDate(currentDateStr);

          const contract = {
            status: 'ACTIVE' as LoanContractStatus,
            end_date: endDateStr
          };

          const result = isContractExpiringSoon(contract, warningDays, currentDate);
          
          // 预期：剩余天数 >= 0 且 <= warningDays 时应预警
          const expected = daysRemaining >= 0 && daysRemaining <= warningDays;
          expect(result).toBe(expected);
        }
      ),
      { numRuns: 100 }
    );
  });
});
