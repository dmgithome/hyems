/**
 * Property-Based Tests for SELECT Field Enum Label Display
 * 
 * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
 * **Validates: Requirements 2.3**
 * 
 * Property: For any SELECT type field and enum code value, the formatted result
 * should display the corresponding enum label instead of the code
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatFieldValue, EnumItem } from '../types';

// 生成枚举项的 Arbitrary
const enumItemArb = fc.record({
  id: fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0),
  label: fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0),
  color: fc.option(fc.constantFrom('#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff'), { nil: undefined })
});

// 生成枚举项列表的 Arbitrary（确保 id 唯一）
const enumItemsArb = fc.array(enumItemArb, { minLength: 1, maxLength: 10 })
  .map(items => {
    const seen = new Set<string>();
    return items.filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  })
  .filter(items => items.length > 0);

describe('SELECT Field Enum Label Display - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
   * **Validates: Requirements 2.3**
   * 
   * *For any* SELECT field with a valid enum code, formatFieldValue should return the label
   */
  it('Property 4a: SELECT field should display enum label for valid code', () => {
    fc.assert(
      fc.property(
        enumItemsArb,
        (enumItems) => {
          // 随机选择一个枚举项
          const selectedItem = enumItems[Math.floor(Math.random() * enumItems.length)];
          
          const result = formatFieldValue(selectedItem.id, 'SELECT', enumItems);
          expect(result).toBe(selectedItem.label);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
   * **Validates: Requirements 2.3**
   * 
   * *For any* SELECT field with an unknown code, formatFieldValue should return the code itself
   */
  it('Property 4b: SELECT field should display code when label not found', () => {
    fc.assert(
      fc.property(
        enumItemsArb,
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0),
        (enumItems, unknownCode) => {
          // 确保 unknownCode 不在枚举列表中
          const isKnown = enumItems.some(item => item.id === unknownCode);
          if (isKnown) return true; // 跳过这个测试用例
          
          const result = formatFieldValue(unknownCode, 'SELECT', enumItems);
          expect(result).toBe(unknownCode);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
   * **Validates: Requirements 2.3**
   * 
   * *For any* SELECT field with empty enum list, formatFieldValue should return the code
   */
  it('Property 4c: SELECT field should display code when enum list is empty', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0),
        (code) => {
          const result = formatFieldValue(code, 'SELECT', []);
          expect(result).toBe(code);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
   * **Validates: Requirements 2.3**
   * 
   * *For any* SELECT field with undefined enum list, formatFieldValue should return the code
   */
  it('Property 4d: SELECT field should display code when enum list is undefined', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0),
        (code) => {
          const result = formatFieldValue(code, 'SELECT', undefined);
          expect(result).toBe(code);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 4: SELECT字段枚举标签显示**
   * **Validates: Requirements 2.3**
   * 
   * *For any* SELECT field, the label returned should exactly match the enum item's label
   */
  it('Property 4e: SELECT field label should exactly match enum definition', () => {
    fc.assert(
      fc.property(
        enumItemsArb,
        fc.nat({ max: 100 }),
        (enumItems, index) => {
          const selectedIndex = index % enumItems.length;
          const selectedItem = enumItems[selectedIndex];
          
          const result = formatFieldValue(selectedItem.id, 'SELECT', enumItems);
          
          // 验证返回的 label 与枚举定义完全一致
          expect(result).toBe(selectedItem.label);
          // 验证不是返回 id
          if (selectedItem.id !== selectedItem.label) {
            expect(result).not.toBe(selectedItem.id);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
