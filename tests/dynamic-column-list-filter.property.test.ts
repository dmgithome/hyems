/**
 * Property-Based Tests for Dynamic Column List Display Filtering
 * 
 * **Feature: dynamic-column-enhancement, Property 1: 列表显示字段过滤**
 * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
 * **Validates: Requirements 1.2, 2.1, 2.2**
 * 
 * *For any* 自定义字段定义集合，获取列表显示字段时：
 * - 优先使用 display_locations，如果包含 'LIST' 则显示
 * - 兼容旧配置：如果 display_locations 为空，则使用 show_in_list 字段
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { CustomFieldDefinition, EntityType, FieldType, DisplayLocation } from '../types';

/**
 * 模拟过滤列表显示字段的函数（与后端 API 逻辑一致）
 * 优先使用 display_locations，兼容旧的 show_in_list 配置
 * Requirements: 1.2, 2.1, 2.2
 */
function filterListColumns(fields: CustomFieldDefinition[]): CustomFieldDefinition[] {
  return fields.filter(f => {
    // 优先检查 display_locations
    if (f.display_locations && f.display_locations.length > 0) {
      return f.display_locations.includes('LIST');
    }
    // 兼容旧配置
    return f.show_in_list === true;
  });
}

// 生成随机的 EntityType
const entityTypeArb = fc.constantFrom<EntityType>(
  'PURCHASE_CONTRACT', 'SALES_CONTRACT', 'DEVICE', 'COMPANY', 'REPAIR', 'RETURN', 'LOAN'
);

// 生成随机的 FieldType
const fieldTypeArb = fc.constantFrom<FieldType>('TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT');

// 生成随机的 DisplayLocation 数组
const displayLocationArb = fc.constantFrom<DisplayLocation>(
  'LIST', 'DETAIL_BASIC', 'DETAIL_FINANCIAL', 'DETAIL_EXTENDED', 'FORM_CREATE', 'FORM_EDIT'
);

const displayLocationsArb = fc.array(displayLocationArb, { minLength: 0, maxLength: 6 })
  .map(arr => [...new Set(arr)]); // 去重

// 生成随机的 CustomFieldDefinition（包含 display_locations）
const customFieldDefArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  entity_type: entityTypeArb,
  key: fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z_][a-z0-9_]*$/i.test(s)),
  label: fc.string({ minLength: 1, maxLength: 50 }),
  field_type: fieldTypeArb,
  options_code: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  required: fc.boolean(),
  show_in_list: fc.boolean(),
  display_order: fc.integer({ min: 0, max: 100 }),
  sortable: fc.boolean(),
  filterable: fc.boolean(),
  condition_field: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  condition_value: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  column_width: fc.option(fc.integer({ min: 50, max: 500 }), { nil: undefined }),
  // 新增 display_locations 字段
  display_locations: fc.option(displayLocationsArb, { nil: undefined })
});

describe('Dynamic Column List Display Filtering - Property Tests', () => {
  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 1.2, 2.1**
   * 
   * *For any* set of custom field definitions, filtering for list columns
   * should return only fields where display_locations includes 'LIST' or show_in_list is true (fallback)
   */
  it('Property 1a: Filtered results should only contain list-displayable fields', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 0, maxLength: 20 }),
        (fields) => {
          const filtered = filterListColumns(fields);
          
          // 验证所有返回的字段都应该在列表显示
          filtered.forEach(field => {
            const hasDisplayLocations = field.display_locations && field.display_locations.length > 0;
            if (hasDisplayLocations) {
              expect(field.display_locations).toContain('LIST');
            } else {
              expect(field.show_in_list).toBe(true);
            }
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 1.2, 2.1**
   * 
   * *For any* set of custom field definitions, all fields that should be in list
   * should be included in the filtered results
   */
  it('Property 1b: All list-displayable fields should be in results', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 0, maxLength: 20 }),
        (fields) => {
          const filtered = filterListColumns(fields);
          
          // 计算原始数据中应该在列表显示的数量
          const expectedCount = fields.filter(f => {
            if (f.display_locations && f.display_locations.length > 0) {
              return f.display_locations.includes('LIST');
            }
            return f.show_in_list === true;
          }).length;
          
          // 验证返回数量与预期一致
          expect(filtered.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 1.2, 2.2**
   * 
   * *For any* set of custom field definitions, fields that should NOT be in list
   * should be excluded from the filtered results
   */
  it('Property 1c: Non-list fields should be excluded', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 20 }),
        (fields) => {
          // 确保 id 唯一
          const uniqueFields = fields.map((field, index) => ({ ...field, id: index + 1 }));
          
          const filtered = filterListColumns(uniqueFields);
          const filteredIds = new Set(filtered.map(f => f.id));
          
          // 验证所有不应该在列表显示的字段都不在结果中
          uniqueFields.filter(f => {
            if (f.display_locations && f.display_locations.length > 0) {
              return !f.display_locations.includes('LIST');
            }
            return f.show_in_list !== true;
          }).forEach(field => {
            expect(filteredIds.has(field.id)).toBe(false);
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 1.2**
   * 
   * Edge case: Empty input should return empty result
   */
  it('Property 1d: Empty input should return empty result', () => {
    const filtered = filterListColumns([]);
    expect(filtered).toEqual([]);
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 2.2**
   * 
   * Edge case: display_locations takes priority over show_in_list
   * When display_locations is set but doesn't include 'LIST', field should be excluded
   * even if show_in_list is true
   */
  it('Property 1e: display_locations takes priority over show_in_list', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 10 }),
        (fields) => {
          // 设置 display_locations 不包含 LIST，但 show_in_list=true
          const testFields = fields.map(f => ({
            ...f,
            display_locations: ['DETAIL_BASIC', 'FORM_EDIT'] as DisplayLocation[],
            show_in_list: true
          }));
          const filtered = filterListColumns(testFields);
          
          // 由于 display_locations 优先且不包含 LIST，应该返回空
          expect(filtered.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 2.2**
   * 
   * Edge case: Fallback to show_in_list when display_locations is empty
   */
  it('Property 1f: Fallback to show_in_list when display_locations is empty', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 10 }),
        (fields) => {
          // 设置 display_locations 为空，show_in_list=true
          const testFields = fields.map(f => ({
            ...f,
            display_locations: [] as DisplayLocation[],
            show_in_list: true
          }));
          const filtered = filterListColumns(testFields);
          
          // 由于 display_locations 为空，应该使用 show_in_list，返回所有字段
          expect(filtered.length).toBe(testFields.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
   * **Validates: Requirements 1.2**
   * 
   * Filtering should preserve field data integrity
   */
  it('Property 1g: Filtering should preserve field data integrity', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 10 }),
        (fields) => {
          // 确保 id 唯一
          const uniqueFields = fields.map((field, index) => ({ ...field, id: index + 1 }));
          const filtered = filterListColumns(uniqueFields);
          
          // 验证返回的字段数据完整性
          filtered.forEach(filteredField => {
            const original = uniqueFields.find(f => f.id === filteredField.id);
            expect(original).toBeDefined();
            expect(filteredField.key).toBe(original!.key);
            expect(filteredField.label).toBe(original!.label);
            expect(filteredField.field_type).toBe(original!.field_type);
          });
        }
      ),
      { numRuns: 100 }
    );
  });
});
