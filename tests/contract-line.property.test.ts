/**
 * Property-Based Tests for Contract Line Amount Calculation
 * 
 * **Feature: business-logic-enhancement, Property 1: 合同明细行金额计算一致性**
 * **Validates: Requirements 1.1, 3.1**
 * 
 * Property: For any contract line, the amount should equal quantity * unit_price
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { calculateLineAmount } from '../types';

describe('Contract Line Amount Calculation - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 1: 合同明细行金额计算一致性**
   * **Validates: Requirements 1.1, 3.1**
   * 
   * *For any* 合同明细行，其小计金额(amount)应等于计划数量(quantity)乘以单价(unit_price)
   */
  it('Property 1: amount should equal quantity * unit_price for any valid inputs', () => {
    fc.assert(
      fc.property(
        // Generate positive integers for quantity (1 to 10000)
        fc.integer({ min: 1, max: 10000 }),
        // Generate positive numbers for unit_price (0.01 to 1000000)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (quantity, unitPrice) => {
          const calculatedAmount = calculateLineAmount(quantity, unitPrice);
          const expectedAmount = quantity * unitPrice;
          
          // The calculated amount should equal quantity * unit_price
          expect(calculatedAmount).toBe(expectedAmount);
        }
      ),
      { numRuns: 100 } // Run 100 iterations as specified in design doc
    );
  });

  /**
   * Edge case: Zero quantity should result in zero amount
   */
  it('Property 1 (edge case): zero quantity should result in zero amount', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (unitPrice) => {
          const calculatedAmount = calculateLineAmount(0, unitPrice);
          expect(calculatedAmount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Zero unit price should result in zero amount
   */
  it('Property 1 (edge case): zero unit price should result in zero amount', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        (quantity) => {
          const calculatedAmount = calculateLineAmount(quantity, 0);
          expect(calculatedAmount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property: Amount calculation should be commutative in terms of multiplication
   * (quantity * unitPrice should equal unitPrice * quantity)
   */
  it('Property 1 (commutativity): calculation should be commutative', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (quantity, unitPrice) => {
          const amount1 = calculateLineAmount(quantity, unitPrice);
          const amount2 = unitPrice * quantity;
          
          expect(amount1).toBe(amount2);
        }
      ),
      { numRuns: 100 }
    );
  });
});
