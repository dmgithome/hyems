/**
 * Property-Based Tests for Return Deduction Calculation
 * 
 * **Feature: return-loan-enhancement, Property 3: 退货抵扣金额计算正确性**
 * **Validates: Requirements 1.3, 2.1**
 * 
 * Property: For any contract line (with unit price) and return quantity,
 * the suggested deduction amount should equal unit_price × return_quantity.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { calculateSuggestedDeduction } from '../types';

// ============================================
// Property Tests
// ============================================

describe('Return Deduction Calculation - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 3: 退货抵扣金额计算正确性**
   * **Validates: Requirements 1.3, 2.1**
   * 
   * *For any* 合同明细行（包含单价）和退货数量，
   * 建议抵扣金额应等于 单价 × 退货数量
   */
  it('Property 3: Suggested deduction should equal unit_price × return_quantity', () => {
    fc.assert(
      fc.property(
        // 生成单价（正数，最多两位小数）
        fc.double({ min: 0.01, max: 100000, noNaN: true }),
        // 生成退货数量（正整数）
        fc.integer({ min: 1, max: 1000 }),
        (unitPrice, returnQuantity) => {
          // 计算建议抵扣金额
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
          
          // 预期值 = 单价 × 退货数量，保留两位小数
          const expected = Math.round(unitPrice * returnQuantity * 100) / 100;
          
          // 验证计算结果
          expect(suggestedDeduction).toBeCloseTo(expected, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 补充：抵扣金额应为非负数
   */
  it('Property 3 (non-negative): Suggested deduction should always be non-negative', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100000, noNaN: true }),
        fc.integer({ min: 0, max: 1000 }),
        (unitPrice, returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
          expect(suggestedDeduction).toBeGreaterThanOrEqual(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 补充：零数量应返回零抵扣
   */
  it('Property 3 (zero quantity): Zero return quantity should result in zero deduction', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 100000, noNaN: true }),
        (unitPrice) => {
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, 0);
          expect(suggestedDeduction).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 补充：零单价应返回零抵扣
   */
  it('Property 3 (zero price): Zero unit price should result in zero deduction', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        (returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(0, returnQuantity);
          expect(suggestedDeduction).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 补充：负数输入应返回零
   */
  it('Property 3 (negative inputs): Negative inputs should result in zero deduction', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -100000, max: -0.01, noNaN: true }),
        fc.integer({ min: 1, max: 1000 }),
        (negativePrice, returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(negativePrice, returnQuantity);
          expect(suggestedDeduction).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 补充：结果应保留两位小数
   */
  it('Property 3 (precision): Result should have at most 2 decimal places', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 100000, noNaN: true }),
        fc.integer({ min: 1, max: 1000 }),
        (unitPrice, returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
          
          // 检查小数位数不超过2位
          const decimalPart = suggestedDeduction.toString().split('.')[1];
          if (decimalPart) {
            expect(decimalPart.length).toBeLessThanOrEqual(2);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：大数值计算
   */
  it('Property 3 (edge case): Large values should calculate correctly', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 10000, max: 100000, noNaN: true }),
        fc.integer({ min: 100, max: 1000 }),
        (unitPrice, returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
          const expected = Math.round(unitPrice * returnQuantity * 100) / 100;
          
          expect(suggestedDeduction).toBeCloseTo(expected, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：小数值计算
   */
  it('Property 3 (edge case): Small values should calculate correctly', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        fc.integer({ min: 1, max: 10 }),
        (unitPrice, returnQuantity) => {
          const suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
          const expected = Math.round(unitPrice * returnQuantity * 100) / 100;
          
          expect(suggestedDeduction).toBeCloseTo(expected, 2);
        }
      ),
      { numRuns: 100 }
    );
  });
});
