/**
 * 比较运算符属性测试
 * **Feature: custom-field-enhancement, Property 3: 比较运算符正确性**
 * 
 * *For any* 两个值和比较运算符，compareValues 函数应返回正确的比较结果
 * 
 * **Validates: Requirements 4.2**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { compareValues, CompareOperator } from '../types';

// 所有比较运算符
const ALL_OPERATORS: CompareOperator[] = ['=', '!=', '>', '<', '>=', '<=', 'contains'];

describe('比较运算符属性测试', () => {
  /**
   * Property 3.1: 等于运算符 - 相同值应返回 true
   */
  it('等于运算符：相同数值应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        (num) => {
          expect(compareValues(num, '=', String(num))).toBe(true);
          expect(compareValues(String(num), '=', String(num))).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.2: 不等于运算符 - 不同值应返回 true
   */
  it('不等于运算符：不同数值应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 1, max: 100 }),
        (num, diff) => {
          const otherNum = num + diff;
          expect(compareValues(num, '!=', String(otherNum))).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.3: 大于运算符 - 数值比较正确性
   */
  it('大于运算符：较大数值应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 1, max: 100 }),
        (num, diff) => {
          const larger = num + diff;
          expect(compareValues(larger, '>', String(num))).toBe(true);
          expect(compareValues(num, '>', String(larger))).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.4: 小于运算符 - 数值比较正确性
   */
  it('小于运算符：较小数值应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 1, max: 100 }),
        (num, diff) => {
          const smaller = num - diff;
          expect(compareValues(smaller, '<', String(num))).toBe(true);
          expect(compareValues(num, '<', String(smaller))).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.5: 大于等于运算符 - 数值比较正确性
   */
  it('大于等于运算符：大于或等于应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 0, max: 100 }),
        (num, diff) => {
          const largerOrEqual = num + diff;
          expect(compareValues(largerOrEqual, '>=', String(num))).toBe(true);
          expect(compareValues(num, '>=', String(num))).toBe(true); // 等于情况
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.6: 小于等于运算符 - 数值比较正确性
   */
  it('小于等于运算符：小于或等于应返回 true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 0, max: 100 }),
        (num, diff) => {
          const smallerOrEqual = num - diff;
          expect(compareValues(smallerOrEqual, '<=', String(num))).toBe(true);
          expect(compareValues(num, '<=', String(num))).toBe(true); // 等于情况
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.7: 包含运算符 - 字符串包含正确性
   */
  it('包含运算符：子字符串应返回 true', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 0, maxLength: 10 }),
        fc.string({ minLength: 0, maxLength: 10 }),
        (middle, prefix, suffix) => {
          const fullString = prefix + middle + suffix;
          expect(compareValues(fullString, 'contains', middle)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.8: 包含运算符 - 不区分大小写
   */
  it('包含运算符：不区分大小写', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => /[a-zA-Z]/.test(s)),
        (str) => {
          const upper = str.toUpperCase();
          const lower = str.toLowerCase();
          expect(compareValues(upper, 'contains', lower)).toBe(true);
          expect(compareValues(lower, 'contains', upper)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.9: 空值处理 - null/undefined 与空字符串相等
   */
  it('空值处理：null 与空字符串相等', () => {
    expect(compareValues(null, '=', '')).toBe(true);
    expect(compareValues(undefined, '=', '')).toBe(true);
    expect(compareValues(null, '!=', 'something')).toBe(true);
    expect(compareValues(undefined, '!=', 'something')).toBe(true);
  });

  /**
   * Property 3.10: 等于和不等于互斥
   */
  it('等于和不等于运算符应互斥', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.integer(), fc.string()),
        fc.string(),
        (fieldValue, conditionValue) => {
          const equalResult = compareValues(fieldValue, '=', conditionValue);
          const notEqualResult = compareValues(fieldValue, '!=', conditionValue);
          
          // 等于和不等于应该互斥（除了空值特殊情况）
          if (fieldValue !== null && fieldValue !== undefined) {
            expect(equalResult).not.toBe(notEqualResult);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
