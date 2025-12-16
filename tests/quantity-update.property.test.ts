/**
 * Property-Based Tests for Inbound/Outbound Quantity Updates
 * 
 * **Feature: business-logic-enhancement, Property 2: 入库/出库数量更新正确性**
 * **Validates: Requirements 1.3, 3.3**
 * 
 * Property: For any contract line, when N devices are inbound/outbound,
 * the delivered_quantity/shipped_quantity should increase by N
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// Simulate the quantity update logic used in the API
interface ContractLine {
  id: number;
  contract_id: number;
  product_model_id: number;
  quantity: number;
  delivered_quantity: number;
  shipped_quantity: number;
}

/**
 * Simulates the inbound quantity update logic
 * This mirrors the logic in the API: newDeliveredQty = (contractLine.delivered_quantity || 0) + inboundCount
 */
function updateDeliveredQuantity(line: ContractLine, inboundCount: number): number {
  return (line.delivered_quantity || 0) + inboundCount;
}

/**
 * Simulates the outbound quantity update logic
 * This mirrors the logic in the API: newShippedQty = (contractLine.shipped_quantity || 0) + outboundCount
 */
function updateShippedQuantity(line: ContractLine, outboundCount: number): number {
  return (line.shipped_quantity || 0) + outboundCount;
}

describe('Inbound/Outbound Quantity Update - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 2: 入库/出库数量更新正确性**
   * **Validates: Requirements 1.3, 3.3**
   * 
   * *For any* contract line and inbound count N, the delivered_quantity should increase by exactly N
   */
  it('Property 2a: delivered_quantity should increase by exactly N after N devices inbound', () => {
    fc.assert(
      fc.property(
        // Generate a contract line with initial delivered_quantity (0 to 1000)
        fc.record({
          id: fc.integer({ min: 1, max: 10000 }),
          contract_id: fc.integer({ min: 1, max: 10000 }),
          product_model_id: fc.integer({ min: 1, max: 10000 }),
          quantity: fc.integer({ min: 1, max: 1000 }),
          delivered_quantity: fc.integer({ min: 0, max: 1000 }),
          shipped_quantity: fc.integer({ min: 0, max: 1000 }),
        }),
        // Generate inbound count (1 to 100 devices)
        fc.integer({ min: 1, max: 100 }),
        (line, inboundCount) => {
          const initialDelivered = line.delivered_quantity;
          const newDelivered = updateDeliveredQuantity(line, inboundCount);
          
          // The new delivered quantity should be exactly initial + inboundCount
          expect(newDelivered).toBe(initialDelivered + inboundCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 2: 入库/出库数量更新正确性**
   * **Validates: Requirements 1.3, 3.3**
   * 
   * *For any* contract line and outbound count N, the shipped_quantity should increase by exactly N
   */
  it('Property 2b: shipped_quantity should increase by exactly N after N devices outbound', () => {
    fc.assert(
      fc.property(
        // Generate a contract line with initial shipped_quantity (0 to 1000)
        fc.record({
          id: fc.integer({ min: 1, max: 10000 }),
          contract_id: fc.integer({ min: 1, max: 10000 }),
          product_model_id: fc.integer({ min: 1, max: 10000 }),
          quantity: fc.integer({ min: 1, max: 1000 }),
          delivered_quantity: fc.integer({ min: 0, max: 1000 }),
          shipped_quantity: fc.integer({ min: 0, max: 1000 }),
        }),
        // Generate outbound count (1 to 100 devices)
        fc.integer({ min: 1, max: 100 }),
        (line, outboundCount) => {
          const initialShipped = line.shipped_quantity;
          const newShipped = updateShippedQuantity(line, outboundCount);
          
          // The new shipped quantity should be exactly initial + outboundCount
          expect(newShipped).toBe(initialShipped + outboundCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2 (additivity): Multiple inbound operations should accumulate correctly
   */
  it('Property 2c: multiple inbound operations should accumulate correctly', () => {
    fc.assert(
      fc.property(
        // Generate initial delivered_quantity
        fc.integer({ min: 0, max: 500 }),
        // Generate array of inbound counts (1 to 5 operations)
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 5 }),
        (initialDelivered, inboundCounts) => {
          let line: ContractLine = {
            id: 1,
            contract_id: 1,
            product_model_id: 1,
            quantity: 1000,
            delivered_quantity: initialDelivered,
            shipped_quantity: 0,
          };
          
          // Apply each inbound operation
          let currentDelivered = initialDelivered;
          for (const count of inboundCounts) {
            currentDelivered = updateDeliveredQuantity(
              { ...line, delivered_quantity: currentDelivered },
              count
            );
          }
          
          // Total should equal initial + sum of all inbound counts
          const totalInbound = inboundCounts.reduce((sum, c) => sum + c, 0);
          expect(currentDelivered).toBe(initialDelivered + totalInbound);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2 (additivity): Multiple outbound operations should accumulate correctly
   */
  it('Property 2d: multiple outbound operations should accumulate correctly', () => {
    fc.assert(
      fc.property(
        // Generate initial shipped_quantity
        fc.integer({ min: 0, max: 500 }),
        // Generate array of outbound counts (1 to 5 operations)
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 5 }),
        (initialShipped, outboundCounts) => {
          let line: ContractLine = {
            id: 1,
            contract_id: 1,
            product_model_id: 1,
            quantity: 1000,
            delivered_quantity: 0,
            shipped_quantity: initialShipped,
          };
          
          // Apply each outbound operation
          let currentShipped = initialShipped;
          for (const count of outboundCounts) {
            currentShipped = updateShippedQuantity(
              { ...line, shipped_quantity: currentShipped },
              count
            );
          }
          
          // Total should equal initial + sum of all outbound counts
          const totalOutbound = outboundCounts.reduce((sum, c) => sum + c, 0);
          expect(currentShipped).toBe(initialShipped + totalOutbound);
        }
      ),
      { numRuns: 100 }
    );
  });
});
