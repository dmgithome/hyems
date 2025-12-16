/**
 * Property-Based Tests for Warranty Expiring Filter
 * 
 * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
 * **Validates: Requirements 7.3**
 * 
 * Property: For any warranty expiring query, returned contracts should have
 * warranty_end_date within 30 days from current date (today <= warranty_end_date <= today + 30 days)
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// 维保预警筛选逻辑
// ============================================

interface SalesContract {
  id: number;
  contract_no: string;
  customer_name: string;
  warranty_end_date: string | null;
}

interface WarrantyExpiringResult {
  contract_id: number;
  contract_no: string;
  customer_name: string;
  warranty_end_date: string;
  days_remaining: number;
}

/**
 * 筛选维保即将到期的合同
 * Property 9: 维保预警筛选正确性
 * *For any* 维保到期预警查询，返回的合同应满足维保结束日期在当前日期后30天内
 * 
 * @param contracts - 所有销售合同
 * @param referenceDate - 参考日期（用于测试，默认为当前日期）
 * @param days - 预警天数，默认30天
 * @returns 维保即将到期的合同列表
 */
export function filterWarrantyExpiring(
  contracts: SalesContract[],
  referenceDate: Date = new Date(),
  days: number = 30
): WarrantyExpiringResult[] {
  const todayStr = referenceDate.toISOString().split('T')[0];
  const futureDate = new Date(referenceDate.getTime() + days * 24 * 60 * 60 * 1000);
  const futureDateStr = futureDate.toISOString().split('T')[0];
  
  return contracts
    .filter(contract => {
      if (!contract.warranty_end_date) return false;
      return contract.warranty_end_date >= todayStr && contract.warranty_end_date <= futureDateStr;
    })
    .map(contract => ({
      contract_id: contract.id,
      contract_no: contract.contract_no,
      customer_name: contract.customer_name,
      warranty_end_date: contract.warranty_end_date!,
      days_remaining: Math.floor(
        (new Date(contract.warranty_end_date!).getTime() - referenceDate.getTime()) / (24 * 60 * 60 * 1000)
      )
    }))
    .sort((a, b) => a.warranty_end_date.localeCompare(b.warranty_end_date));
}

/**
 * 验证日期是否在指定范围内
 */
function isDateInRange(dateStr: string, startStr: string, endStr: string): boolean {
  return dateStr >= startStr && dateStr <= endStr;
}

/**
 * 生成随机日期字符串
 */
function generateDateString(baseDate: Date, offsetDays: number): string {
  const date = new Date(baseDate.getTime() + offsetDays * 24 * 60 * 60 * 1000);
  return date.toISOString().split('T')[0];
}

describe('Warranty Expiring Filter - Property Tests', () => {
  // 固定参考日期用于测试
  const referenceDate = new Date('2024-06-15');
  const todayStr = referenceDate.toISOString().split('T')[0];
  const thirtyDaysLater = new Date(referenceDate.getTime() + 30 * 24 * 60 * 60 * 1000);
  const thirtyDaysLaterStr = thirtyDaysLater.toISOString().split('T')[0];

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* warranty expiring query result, all returned contracts should have
   * warranty_end_date within the specified range (today to today + 30 days)
   */
  it('Property 9a: all returned contracts should have warranty_end_date within 30 days', () => {
    fc.assert(
      fc.property(
        // Generate a list of contracts with various warranty dates
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            // Generate warranty dates: some within range, some outside
            warranty_end_date: fc.oneof(
              // Within range (0 to 30 days from reference)
              fc.integer({ min: 0, max: 30 }).map(days => generateDateString(referenceDate, days)),
              // Before today (expired)
              fc.integer({ min: -365, max: -1 }).map(days => generateDateString(referenceDate, days)),
              // After 30 days (not yet warning)
              fc.integer({ min: 31, max: 365 }).map(days => generateDateString(referenceDate, days)),
              // Null (no warranty)
              fc.constant(null)
            )
          }),
          { minLength: 0, maxLength: 50 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // All returned contracts should have warranty_end_date within range
          for (const result of results) {
            expect(result.warranty_end_date).toBeDefined();
            expect(isDateInRange(result.warranty_end_date, todayStr, thirtyDaysLaterStr)).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* contract with warranty_end_date within 30 days, it should be included in results
   */
  it('Property 9b: contracts with warranty within 30 days should be included', () => {
    fc.assert(
      fc.property(
        // Generate contracts that are definitely within range
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            warranty_end_date: fc.integer({ min: 0, max: 30 }).map(days => generateDateString(referenceDate, days))
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // All input contracts should be in results (since all are within range)
          expect(results.length).toBe(contracts.length);
          
          // Verify each contract is in results
          for (const contract of contracts) {
            const found = results.find(r => r.contract_id === contract.id);
            expect(found).toBeDefined();
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* contract with warranty_end_date before today, it should NOT be included
   */
  it('Property 9c: expired contracts should not be included', () => {
    fc.assert(
      fc.property(
        // Generate contracts that are expired (before today)
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            warranty_end_date: fc.integer({ min: -365, max: -1 }).map(days => generateDateString(referenceDate, days))
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // No expired contracts should be in results
          expect(results.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* contract with warranty_end_date after 30 days, it should NOT be included
   */
  it('Property 9d: contracts with warranty beyond 30 days should not be included', () => {
    fc.assert(
      fc.property(
        // Generate contracts that are beyond 30 days
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            warranty_end_date: fc.integer({ min: 31, max: 365 }).map(days => generateDateString(referenceDate, days))
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // No contracts beyond 30 days should be in results
          expect(results.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* contract with null warranty_end_date, it should NOT be included
   */
  it('Property 9e: contracts without warranty date should not be included', () => {
    fc.assert(
      fc.property(
        // Generate contracts with null warranty dates
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            warranty_end_date: fc.constant(null)
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // No contracts without warranty date should be in results
          expect(results.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * *For any* result, days_remaining should be correctly calculated
   */
  it('Property 9f: days_remaining should be correctly calculated', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 30 }),
        (daysOffset) => {
          const warrantyDate = generateDateString(referenceDate, daysOffset);
          const contracts: SalesContract[] = [{
            id: 1,
            contract_no: 'TEST-001',
            customer_name: 'Test Customer',
            warranty_end_date: warrantyDate
          }];
          
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          expect(results.length).toBe(1);
          expect(results[0].days_remaining).toBe(daysOffset);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 9: 维保预警筛选正确性**
   * **Validates: Requirements 7.3**
   * 
   * Results should be sorted by warranty_end_date ascending
   */
  it('Property 9g: results should be sorted by warranty_end_date ascending', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            customer_name: fc.string({ minLength: 1, maxLength: 50 }),
            warranty_end_date: fc.integer({ min: 0, max: 30 }).map(days => generateDateString(referenceDate, days))
          }),
          { minLength: 2, maxLength: 20 }
        ),
        (contracts) => {
          const results = filterWarrantyExpiring(contracts, referenceDate, 30);
          
          // Verify results are sorted by warranty_end_date ascending
          for (let i = 0; i < results.length - 1; i++) {
            expect(results[i].warranty_end_date <= results[i + 1].warranty_end_date).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Empty contracts array
   */
  it('Property 9 (edge case): empty contracts array should return empty results', () => {
    const results = filterWarrantyExpiring([], referenceDate, 30);
    expect(results).toEqual([]);
  });

  /**
   * Edge case: Boundary date (exactly today)
   */
  it('Property 9 (edge case): contract expiring today should be included', () => {
    const contracts: SalesContract[] = [{
      id: 1,
      contract_no: 'TEST-001',
      customer_name: 'Test Customer',
      warranty_end_date: todayStr
    }];
    
    const results = filterWarrantyExpiring(contracts, referenceDate, 30);
    
    expect(results.length).toBe(1);
    expect(results[0].days_remaining).toBe(0);
  });

  /**
   * Edge case: Boundary date (exactly 30 days from today)
   */
  it('Property 9 (edge case): contract expiring in exactly 30 days should be included', () => {
    const contracts: SalesContract[] = [{
      id: 1,
      contract_no: 'TEST-001',
      customer_name: 'Test Customer',
      warranty_end_date: thirtyDaysLaterStr
    }];
    
    const results = filterWarrantyExpiring(contracts, referenceDate, 30);
    
    expect(results.length).toBe(1);
    expect(results[0].days_remaining).toBe(30);
  });
});
