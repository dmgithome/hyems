/**
 * Property-Based Tests for Financial Record Accumulation Consistency
 * 
 * **Feature: business-logic-enhancement, Property 4: 财务记录累加一致性**
 * **Validates: Requirements 2.1, 2.2, 4.1, 4.2**
 * 
 * Property: For any contract, the paid/received/invoiced amount should equal
 * the sum of all corresponding records for that contract
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { sumFinancialRecords, PaymentRecord, ReceiptRecord, InvoiceRecord } from '../types';

describe('Financial Record Accumulation - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 4: 财务记录累加一致性**
   * **Validates: Requirements 2.1, 2.2, 4.1, 4.2**
   * 
   * *For any* set of payment records, the sum should equal the total of all individual amounts
   */
  it('Property 4a: sum of payment records should equal total paid amount', () => {
    fc.assert(
      fc.property(
        // Generate 1-20 payment records with positive amounts
        fc.array(
          fc.record({
            amount: fc.double({ min: 0.01, max: 1000000, noNaN: true }),
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (records) => {
          const calculatedSum = sumFinancialRecords(records);
          const expectedSum = records.reduce((sum, r) => sum + r.amount, 0);
          
          // The calculated sum should equal the manual sum
          expect(calculatedSum).toBeCloseTo(expectedSum, 10);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 4: 财务记录累加一致性**
   * **Validates: Requirements 2.1, 2.2, 4.1, 4.2**
   * 
   * *For any* set of receipt records, the sum should equal the total of all individual amounts
   */
  it('Property 4b: sum of receipt records should equal total received amount', () => {
    fc.assert(
      fc.property(
        // Generate 1-20 receipt records with positive amounts
        fc.array(
          fc.record({
            amount: fc.double({ min: 0.01, max: 1000000, noNaN: true }),
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (records) => {
          const calculatedSum = sumFinancialRecords(records);
          const expectedSum = records.reduce((sum, r) => sum + r.amount, 0);
          
          expect(calculatedSum).toBeCloseTo(expectedSum, 10);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 4: 财务记录累加一致性**
   * **Validates: Requirements 2.1, 2.2, 4.1, 4.2**
   * 
   * *For any* set of invoice records, the sum should equal the total of all individual amounts
   */
  it('Property 4c: sum of invoice records should equal total invoiced amount', () => {
    fc.assert(
      fc.property(
        // Generate 1-20 invoice records with positive amounts
        fc.array(
          fc.record({
            amount: fc.double({ min: 0.01, max: 1000000, noNaN: true }),
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (records) => {
          const calculatedSum = sumFinancialRecords(records);
          const expectedSum = records.reduce((sum, r) => sum + r.amount, 0);
          
          expect(calculatedSum).toBeCloseTo(expectedSum, 10);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 (additivity): Adding a new record should increase total by exactly that amount
   */
  it('Property 4d: adding a new record should increase total by exactly that amount', () => {
    fc.assert(
      fc.property(
        // Generate initial records
        fc.array(
          fc.record({
            amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
          }),
          { minLength: 0, maxLength: 10 }
        ),
        // Generate new record amount
        fc.double({ min: 0.01, max: 100000, noNaN: true }),
        (existingRecords, newAmount) => {
          const initialSum = sumFinancialRecords(existingRecords);
          const newRecords = [...existingRecords, { amount: newAmount }];
          const newSum = sumFinancialRecords(newRecords);
          
          // New sum should equal initial sum + new amount
          expect(newSum).toBeCloseTo(initialSum + newAmount, 10);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Empty records array should return 0
   */
  it('Property 4 (edge case): empty records should return 0', () => {
    const sum = sumFinancialRecords([]);
    expect(sum).toBe(0);
  });

  /**
   * Edge case: Single record should return that record's amount
   */
  it('Property 4 (edge case): single record should return its amount', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (amount) => {
          const sum = sumFinancialRecords([{ amount }]);
          expect(sum).toBe(amount);
        }
      ),
      { numRuns: 100 }
    );
  });
});
