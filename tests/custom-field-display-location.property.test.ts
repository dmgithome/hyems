/**
 * 展示位置过滤属性测试
 * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
 * 
 * *For any* 字段定义和展示位置，filterFieldsByLocation 函数应仅返回 display_locations 包含该位置的字段
 * 
 * **Validates: Requirements 1.2, 1.3, 1.4, 1.5**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  CustomFieldDefinition,
  DisplayLocation,
  shouldDisplayAt,
  filterFieldsByLocation,
  EntityType,
  FieldType
} from '../types';

// 所有可能的展示位置
const ALL_DISPLAY_LOCATIONS: DisplayLocation[] = [
  'LIST',
  'DETAIL_BASIC',
  'DETAIL_FINANCIAL',
  'DETAIL_EXTENDED',
  'FORM_CREATE',
  'FORM_EDIT'
];

// 所有可能的实体类型
const ALL_ENTITY_TYPES: EntityType[] = [
  'PURCHASE_CONTRACT',
  'SALES_CONTRACT',
  'DEVICE',
  'COMPANY',
  'REPAIR',
  'RETURN',
  'LOAN'
];

// 所有可能的字段类型
const ALL_FIELD_TYPES: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'];

// 生成随机展示位置数组
const displayLocationsArb = fc.subarray(ALL_DISPLAY_LOCATIONS, { minLength: 0 });

// 生成随机字段定义
const customFieldDefArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  entity_type: fc.constantFrom(...ALL_ENTITY_TYPES),
  key: fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-z_][a-z0-9_]*$/.test(s)),
  label: fc.string({ minLength: 1, maxLength: 50 }),
  field_type: fc.constantFrom(...ALL_FIELD_TYPES),
  display_locations: displayLocationsArb,
  show_in_list: fc.boolean()
});

// 生成字段定义数组
const customFieldDefsArb = fc.array(customFieldDefArb, { minLength: 0, maxLength: 20 });

describe('展示位置过滤属性测试', () => {
  /**
   * Property 1.1: shouldDisplayAt 返回 true 当且仅当 display_locations 包含目标位置
   */
  it('shouldDisplayAt 应正确判断字段是否包含指定展示位置', () => {
    fc.assert(
      fc.property(
        customFieldDefArb,
        fc.constantFrom(...ALL_DISPLAY_LOCATIONS),
        (field, location) => {
          const result = shouldDisplayAt(field as CustomFieldDefinition, location);
          
          // 如果 display_locations 存在且非空
          if (field.display_locations && field.display_locations.length > 0) {
            // 结果应该等于 display_locations 是否包含该位置
            expect(result).toBe(field.display_locations.includes(location));
          } else {
            // 兼容逻辑：没有配置 display_locations 时
            if (location === 'LIST') {
              expect(result).toBe(field.show_in_list === true);
            } else if (location === 'FORM_CREATE' || location === 'FORM_EDIT') {
              expect(result).toBe(true);
            } else {
              expect(result).toBe(false);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.2: filterFieldsByLocation 返回的字段都应该包含目标位置
   */
  it('filterFieldsByLocation 返回的所有字段都应包含目标展示位置', () => {
    fc.assert(
      fc.property(
        customFieldDefsArb,
        fc.constantFrom(...ALL_DISPLAY_LOCATIONS),
        (fields, location) => {
          const filtered = filterFieldsByLocation(fields as CustomFieldDefinition[], location);
          
          // 所有返回的字段都应该通过 shouldDisplayAt 检查
          filtered.forEach(field => {
            expect(shouldDisplayAt(field, location)).toBe(true);
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.3: filterFieldsByLocation 不应遗漏任何应该显示的字段
   */
  it('filterFieldsByLocation 不应遗漏任何应该显示的字段', () => {
    fc.assert(
      fc.property(
        customFieldDefsArb,
        fc.constantFrom(...ALL_DISPLAY_LOCATIONS),
        (fields, location) => {
          const filtered = filterFieldsByLocation(fields as CustomFieldDefinition[], location);
          
          // 检查所有应该显示的字段都在结果中
          fields.forEach(field => {
            if (shouldDisplayAt(field as CustomFieldDefinition, location)) {
              expect(filtered).toContainEqual(field);
            }
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.4: filterFieldsByLocation 返回的字段数量应等于应显示字段的数量
   */
  it('filterFieldsByLocation 返回的字段数量应正确', () => {
    fc.assert(
      fc.property(
        customFieldDefsArb,
        fc.constantFrom(...ALL_DISPLAY_LOCATIONS),
        (fields, location) => {
          const filtered = filterFieldsByLocation(fields as CustomFieldDefinition[], location);
          const expectedCount = fields.filter(f => 
            shouldDisplayAt(f as CustomFieldDefinition, location)
          ).length;
          
          expect(filtered.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.5: 空 display_locations 的字段不应出现在 LIST/DETAIL 位置
   */
  it('空 display_locations 的字段不应出现在详情页位置', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('DETAIL_BASIC', 'DETAIL_FINANCIAL', 'DETAIL_EXTENDED') as fc.Arbitrary<DisplayLocation>,
        (location) => {
          const fieldWithEmptyLocations: CustomFieldDefinition = {
            id: 1,
            entity_type: 'SALES_CONTRACT',
            key: 'test_field',
            label: '测试字段',
            field_type: 'TEXT',
            display_locations: [],
            show_in_list: false
          };
          
          expect(shouldDisplayAt(fieldWithEmptyLocations, location)).toBe(false);
        }
      ),
      { numRuns: 10 }
    );
  });
});
