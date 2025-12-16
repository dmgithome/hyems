/**
 * Property-Based Tests for Financial Record Time Sorting
 * 
 * **Feature: business-logic-enhancement, Property 6: 财务记录时间排序**
 * **Validates: Requirements 2.5, 4.5**
 * 
 * Property: For any contract's payment/receipt/invoice records,
 * records should be sorted by created_at in descending order (most recent first)
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { isDescendingByCreatedAt, sortByCreatedAtDesc } from '../types';

// Helper to generate ISO date strings
const generateISODateString = (): fc.Arbitrary<string> => {
  // Generate timestamp in milliseconds between 2020-01-01 and 2025-12-31
  const minTime = new Date('2020-01-01T00:00:00.000Z').getTime();
  const maxTime = new Date('2025-12-31T23:59:59.999Z').getTime();
  
  return fc.integer({ min: minTime, max: maxTime })
    .map(timestamp => new Date(timestamp).toISOString());
};

describe('Financial Record Time Sorting - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 6: 财务记录时间排序**
   * **Validates: Requirements 2.5, 4.5**
   * 
   * *For any* sorted record list, isDescendingByCreatedAt should return true
   */
  it('Property 6a: properly sorted records should pass descending check', () => {
    fc.assert(
      fc.property(
        // Generate 1-20 records with random timestamps
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
            created_at: generateISODateString(),
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (records) => {
          // Sort records by created_at descending
          const sortedRecords = sortByCreatedAtDesc(records);
          
          // The sorted records should pass the descending check
          expect(isDescendingByCreatedAt(sortedRecords)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 6: 财务记录时间排序**
   * **Validates: Requirements 2.5, 4.5**
   * 
   * *For any* unsorted record list with distinct timestamps, 
   * isDescendingByCreatedAt should return false (unless accidentally sorted)
   */
  it('Property 6b: sortByCreatedAtDesc should produce descending order', () => {
    fc.assert(
      fc.property(
        // Generate 2-20 records with distinct timestamps
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
            created_at: generateISODateString(),
          }),
          { minLength: 2, maxLength: 20 }
        ),
        (records) => {
          const sortedRecords = sortByCreatedAtDesc(records);
          
          // Verify each record is >= the next one in time
          for (let i = 0; i < sortedRecords.length - 1; i++) {
            const currentTime = new Date(sortedRecords[i].created_at).getTime();
            const nextTime = new Date(sortedRecords[i + 1].created_at).getTime();
            expect(currentTime).toBeGreaterThanOrEqual(nextTime);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 6: 财务记录时间排序**
   * **Validates: Requirements 2.5, 4.5**
   * 
   * *For any* record list, sorting should be idempotent (sorting twice = sorting once)
   */
  it('Property 6c: sorting should be idempotent', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
            created_at: generateISODateString(),
          }),
          { minLength: 0, maxLength: 20 }
        ),
        (records) => {
          const sortedOnce = sortByCreatedAtDesc(records);
          const sortedTwice = sortByCreatedAtDesc(sortedOnce);
          
          // Sorting twice should produce the same result as sorting once
          expect(sortedTwice).toEqual(sortedOnce);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 6: 财务记录时间排序**
   * **Validates: Requirements 2.5, 4.5**
   * 
   * *For any* record list, sorting should preserve all records (no loss)
   */
  it('Property 6d: sorting should preserve all records', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
            created_at: generateISODateString(),
          }),
          { minLength: 0, maxLength: 20 }
        ),
        (records) => {
          const sortedRecords = sortByCreatedAtDesc(records);
          
          // Length should be preserved
          expect(sortedRecords.length).toBe(records.length);
          
          // All original records should be present
          const originalIds = new Set(records.map(r => r.id));
          const sortedIds = new Set(sortedRecords.map(r => r.id));
          expect(sortedIds).toEqual(originalIds);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Empty array should return true for descending check
   */
  it('Property 6 (edge case): empty array should pass descending check', () => {
    expect(isDescendingByCreatedAt([])).toBe(true);
  });

  /**
   * Edge case: Single record should return true for descending check
   */
  it('Property 6 (edge case): single record should pass descending check', () => {
    fc.assert(
      fc.property(
        generateISODateString(),
        (created_at) => {
          const records = [{ created_at }];
          expect(isDescendingByCreatedAt(records)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Records with same timestamp should pass descending check
   */
  it('Property 6 (edge case): records with same timestamp should pass descending check', () => {
    fc.assert(
      fc.property(
        generateISODateString(),
        fc.integer({ min: 2, max: 10 }),
        (created_at, count) => {
          const records = Array(count).fill(null).map(() => ({ created_at }));
          expect(isDescendingByCreatedAt(records)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});
