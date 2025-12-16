/**
 * Property-Based Tests for Contract Execution Status Auto-Calculation
 * 
 * **Feature: business-logic-enhancement, Property 3: 合同执行状态自动计算**
 * **Validates: Requirements 1.4, 1.5, 3.4**
 * 
 * Property: For any contract, when all line items' executed quantity equals planned quantity,
 * the execution status should be "COMPLETED"; when partially executed, status should be "PARTIAL"
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { 
  calculateExecutionStatus, 
  calculateDeliveryStatus, 
  calculateShipmentStatus,
  ExecutionStatus 
} from '../types';

describe('Contract Execution Status - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 3: 合同执行状态自动计算**
   * **Validates: Requirements 1.4, 1.5, 3.4**
   * 
   * *For any* contract with all lines fully executed, status should be COMPLETED
   */
  it('Property 3a: fully executed contract should have COMPLETED status', () => {
    fc.assert(
      fc.property(
        // Generate 1-10 contract lines where executed_quantity >= quantity
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 1, max: 100 }),
          }).chain(({ quantity }) => 
            fc.record({
              quantity: fc.constant(quantity),
              // executed_quantity is at least equal to quantity (fully executed)
              executed_quantity: fc.integer({ min: quantity, max: quantity + 50 }),
            })
          ),
          { minLength: 1, maxLength: 10 }
        ),
        (lines) => {
          const status = calculateExecutionStatus(lines);
          expect(status).toBe('COMPLETED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 3: 合同执行状态自动计算**
   * **Validates: Requirements 1.4, 1.5, 3.4**
   * 
   * *For any* contract with some but not all items executed, status should be PARTIAL
   */
  it('Property 3b: partially executed contract should have PARTIAL status', () => {
    fc.assert(
      fc.property(
        // Generate 1-10 contract lines where total executed > 0 but < total planned
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 2, max: 100 }),
          }).chain(({ quantity }) => 
            fc.record({
              quantity: fc.constant(quantity),
              // executed_quantity is between 1 and quantity-1 (partially executed)
              executed_quantity: fc.integer({ min: 0, max: quantity - 1 }),
            })
          ),
          { minLength: 1, maxLength: 10 }
        ).filter(lines => {
          // Ensure at least some execution happened
          const totalExecuted = lines.reduce((sum, l) => sum + l.executed_quantity, 0);
          const totalPlanned = lines.reduce((sum, l) => sum + l.quantity, 0);
          return totalExecuted > 0 && totalExecuted < totalPlanned;
        }),
        (lines) => {
          const status = calculateExecutionStatus(lines);
          expect(status).toBe('PARTIAL');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 3: 合同执行状态自动计算**
   * **Validates: Requirements 1.4, 1.5, 3.4**
   * 
   * *For any* contract with no execution, status should be NOT_STARTED
   */
  it('Property 3c: contract with no execution should have NOT_STARTED status', () => {
    fc.assert(
      fc.property(
        // Generate 1-10 contract lines where executed_quantity is 0
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 1, max: 100 }),
            executed_quantity: fc.constant(0),
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (lines) => {
          const status = calculateExecutionStatus(lines);
          expect(status).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 (delivery status): Purchase contract delivery status calculation
   */
  it('Property 3d: delivery status should match execution status for purchase contracts', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 1, max: 100 }),
            delivered_quantity: fc.integer({ min: 0, max: 150 }),
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (lines) => {
          const deliveryStatus = calculateDeliveryStatus(lines);
          const expectedStatus = calculateExecutionStatus(
            lines.map(l => ({ quantity: l.quantity, executed_quantity: l.delivered_quantity }))
          );
          expect(deliveryStatus).toBe(expectedStatus);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3 (shipment status): Sales contract shipment status calculation
   */
  it('Property 3e: shipment status should match execution status for sales contracts', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 1, max: 100 }),
            shipped_quantity: fc.integer({ min: 0, max: 150 }),
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (lines) => {
          const shipmentStatus = calculateShipmentStatus(lines);
          const expectedStatus = calculateExecutionStatus(
            lines.map(l => ({ quantity: l.quantity, executed_quantity: l.shipped_quantity }))
          );
          expect(shipmentStatus).toBe(expectedStatus);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Empty lines array should return NOT_STARTED
   */
  it('Property 3 (edge case): empty lines should return NOT_STARTED', () => {
    const status = calculateExecutionStatus([]);
    expect(status).toBe('NOT_STARTED');
  });

  /**
   * Edge case: Lines with zero planned quantity should return NOT_STARTED
   */
  it('Property 3 (edge case): zero planned quantity should return NOT_STARTED', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            quantity: fc.constant(0),
            executed_quantity: fc.integer({ min: 0, max: 10 }),
          }),
          { minLength: 1, maxLength: 5 }
        ),
        (lines) => {
          const status = calculateExecutionStatus(lines);
          expect(status).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });
});
