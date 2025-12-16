/**
 * Property-Based Tests for Dynamic Column Field Value Formatting
 * 
 * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
 * **Validates: Requirements 2.1, 2.2, 2.4**
 * 
 * Property: For any field type and corresponding value, the format function
 * should return a string conforming to the rules (TEXT direct display, 
 * NUMBER with thousands separator, DATE as YYYY-MM-DD, BOOLEAN as 是/否, empty as "-")
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatFieldValue, FieldType } from '../types';

describe('Dynamic Column Field Value Formatting - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.1**
   * 
   * *For any* TEXT field value, formatFieldValue should return the string representation
   */
  it('Property 3a: TEXT field values should be displayed directly as strings', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        (value) => {
          const result = formatFieldValue(value, 'TEXT');
          expect(result).toBe(String(value));
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.1**
   * 
   * *For any* NUMBER field value, formatFieldValue should return a formatted number string
   */
  it('Property 3b: NUMBER field values should be formatted with locale', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1000000, max: 1000000, noNaN: true, noDefaultInfinity: true }),
        (value) => {
          const result = formatFieldValue(value, 'NUMBER');
          // 结果应该是有效的数字格式化字符串
          expect(typeof result).toBe('string');
          // 不应该是 "-"（因为值不为空）
          expect(result).not.toBe('-');
          // 应该包含数字字符
          expect(/[\d,.-]/.test(result)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.4**
   * 
   * *For any* valid DATE string, formatFieldValue should return YYYY-MM-DD format
   */
  it('Property 3c: DATE field values should be formatted as YYYY-MM-DD', () => {
    fc.assert(
      fc.property(
        // 生成有效的日期组件
        fc.integer({ min: 1970, max: 2099 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }), // 使用28避免月份天数问题
        (year, month, day) => {
          const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const result = formatFieldValue(dateStr, 'DATE');
          // 结果应该匹配 YYYY-MM-DD 格式
          expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.1**
   * 
   * *For any* BOOLEAN field value, formatFieldValue should return "是" or "否"
   */
  it('Property 3d: BOOLEAN field values should be displayed as 是/否', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        (value) => {
          const result = formatFieldValue(value, 'BOOLEAN');
          expect(['是', '否']).toContain(result);
          expect(result).toBe(value ? '是' : '否');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.2**
   * 
   * *For any* null, undefined, or empty string value, formatFieldValue should return "-"
   */
  it('Property 3e: Empty values should display as "-"', () => {
    const emptyValues = [null, undefined, ''];
    const fieldTypes: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'];

    fc.assert(
      fc.property(
        fc.constantFrom(...emptyValues),
        fc.constantFrom(...fieldTypes),
        (value, fieldType) => {
          const result = formatFieldValue(value, fieldType);
          expect(result).toBe('-');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 3: 字段值格式化正确性**
   * **Validates: Requirements 2.1**
   * 
   * *For any* invalid NUMBER value (NaN), formatFieldValue should return "-"
   */
  it('Property 3f: Invalid NUMBER values should display as "-"', () => {
    const invalidNumbers = ['abc', 'not a number', '12.34.56'];
    
    fc.assert(
      fc.property(
        fc.constantFrom(...invalidNumbers),
        (value) => {
          const result = formatFieldValue(value, 'NUMBER');
          expect(result).toBe('-');
        }
      ),
      { numRuns: 100 }
    );
  });
});
