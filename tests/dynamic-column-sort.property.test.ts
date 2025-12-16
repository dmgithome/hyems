/**
 * Property-Based Tests for Dynamic Column Sorting
 * 
 * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
 * **Validates: Requirements 3.2, 3.3, 3.4, 3.5**
 * 
 * Property: For any dataset and sort field, sorted data should satisfy:
 * adjacent elements are ordered in the specified direction
 * (ascending: prev <= next, descending: prev >= next)
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { sortByDynamicField, FieldType } from '../types';

// 生成带有 custom_fields 的数据项
interface TestItem {
  id: number;
  custom_fields: Record<string, any>;
}

describe('Dynamic Column Sorting - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
   * **Validates: Requirements 3.3**
   * 
   * *For any* TEXT field, sorted data should be in lexicographic order
   */
  it('Property 5a: TEXT field sorting should be lexicographically ordered', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 20 }), { minLength: 2, maxLength: 20 }),
        fc.constantFrom('asc', 'desc') as fc.Arbitrary<'asc' | 'desc'>,
        (values, direction) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          const sorted = sortByDynamicField(data, 'testField', 'TEXT', direction);

          // 验证相邻元素有序
          for (let i = 0; i < sorted.length - 1; i++) {
            const a = sorted[i].custom_fields?.testField ?? '';
            const b = sorted[i + 1].custom_fields?.testField ?? '';
            
            // 空值排在最后
            if (a === '' || a === null || a === undefined) continue;
            if (b === '' || b === null || b === undefined) continue;
            
            const comparison = String(a).localeCompare(String(b), 'zh-CN');
            if (direction === 'asc') {
              expect(comparison).toBeLessThanOrEqual(0);
            } else {
              expect(comparison).toBeGreaterThanOrEqual(0);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
   * **Validates: Requirements 3.4**
   * 
   * *For any* NUMBER field, sorted data should be numerically ordered
   */
  it('Property 5b: NUMBER field sorting should be numerically ordered', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -10000, max: 10000, noNaN: true, noDefaultInfinity: true }), { minLength: 2, maxLength: 20 }),
        fc.constantFrom('asc', 'desc') as fc.Arbitrary<'asc' | 'desc'>,
        (values, direction) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          const sorted = sortByDynamicField(data, 'testField', 'NUMBER', direction);

          // 验证相邻元素有序
          for (let i = 0; i < sorted.length - 1; i++) {
            const a = Number(sorted[i].custom_fields?.testField);
            const b = Number(sorted[i + 1].custom_fields?.testField);
            
            if (direction === 'asc') {
              expect(a).toBeLessThanOrEqual(b);
            } else {
              expect(a).toBeGreaterThanOrEqual(b);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
   * **Validates: Requirements 3.5**
   * 
   * *For any* DATE field, sorted data should be chronologically ordered
   */
  it('Property 5c: DATE field sorting should be chronologically ordered', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.integer({ min: 2000, max: 2030 }),
            fc.integer({ min: 1, max: 12 }),
            fc.integer({ min: 1, max: 28 })
          ).map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`),
          { minLength: 2, maxLength: 20 }
        ),
        fc.constantFrom('asc', 'desc') as fc.Arbitrary<'asc' | 'desc'>,
        (values, direction) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          const sorted = sortByDynamicField(data, 'testField', 'DATE', direction);

          // 验证相邻元素有序
          for (let i = 0; i < sorted.length - 1; i++) {
            const a = new Date(sorted[i].custom_fields?.testField).getTime();
            const b = new Date(sorted[i + 1].custom_fields?.testField).getTime();
            
            if (direction === 'asc') {
              expect(a).toBeLessThanOrEqual(b);
            } else {
              expect(a).toBeGreaterThanOrEqual(b);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
   * **Validates: Requirements 3.2**
   * 
   * *For any* sorted data, the length should remain unchanged
   */
  it('Property 5d: Sorting should preserve data length', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 0, maxLength: 50 }),
        fc.constantFrom('TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT') as fc.Arbitrary<FieldType>,
        fc.constantFrom('asc', 'desc') as fc.Arbitrary<'asc' | 'desc'>,
        (values, fieldType, direction) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          const sorted = sortByDynamicField(data, 'testField', fieldType, direction);
          expect(sorted.length).toBe(data.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 5: 动态列排序正确性**
   * **Validates: Requirements 3.2**
   * 
   * *For any* sorted data, original data should not be mutated
   */
  it('Property 5e: Sorting should not mutate original data', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 2, maxLength: 20 }),
        (values) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));
          
          const originalOrder = data.map(d => d.id);
          sortByDynamicField(data, 'testField', 'NUMBER', 'asc');
          const afterOrder = data.map(d => d.id);
          
          expect(afterOrder).toEqual(originalOrder);
        }
      ),
      { numRuns: 100 }
    );
  });
});
