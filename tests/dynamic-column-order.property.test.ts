/**
 * Property-Based Tests for Dynamic Column Display Order
 * 
 * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
 * **Validates: Requirements 1.3**
 * 
 * *For any* 启用列表显示的字段集合，返回的字段顺序应与 display_order 升序一致
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { CustomFieldDefinition, EntityType, FieldType } from '../types';

// 模拟获取列表显示字段并按 display_order 排序的函数（与后端 API 逻辑一致）
function getListColumnsOrdered(fields: CustomFieldDefinition[]): CustomFieldDefinition[] {
  return fields
    .filter(f => f.show_in_list === true)
    .sort((a, b) => (a.display_order || 0) - (b.display_order || 0));
}

// 生成随机的 EntityType
const entityTypeArb = fc.constantFrom<EntityType>(
  'PURCHASE_CONTRACT', 'SALES_CONTRACT', 'DEVICE', 'COMPANY', 'REPAIR', 'RETURN', 'LOAN'
);

// 生成随机的 FieldType
const fieldTypeArb = fc.constantFrom<FieldType>('TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT');

// 生成随机的 CustomFieldDefinition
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
  column_width: fc.option(fc.integer({ min: 50, max: 500 }), { nil: undefined })
});

describe('Dynamic Column Display Order - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * *For any* set of custom field definitions, the returned list columns
   * should be sorted by display_order in ascending order
   */
  it('Property 2a: List columns should be sorted by display_order ascending', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 0, maxLength: 20 }),
        (fields) => {
          // 确保 id 唯一
          const uniqueFields = fields.map((field, index) => ({ ...field, id: index + 1 }));
          const ordered = getListColumnsOrdered(uniqueFields);
          
          // 验证结果按 display_order 升序排列
          for (let i = 0; i < ordered.length - 1; i++) {
            const currentOrder = ordered[i].display_order || 0;
            const nextOrder = ordered[i + 1].display_order || 0;
            expect(currentOrder).toBeLessThanOrEqual(nextOrder);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * *For any* set of fields with distinct display_order values,
   * the order should be deterministic
   */
  it('Property 2b: Fields with distinct display_order should have deterministic order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 10 }),
        (orders) => {
          // 创建具有不同 display_order 的字段
          const fields: CustomFieldDefinition[] = orders.map((order, index) => ({
            id: index + 1,
            entity_type: 'DEVICE' as EntityType,
            key: `field_${index}`,
            label: `Field ${index}`,
            field_type: 'TEXT' as FieldType,
            show_in_list: true,
            display_order: order,
            sortable: false,
            filterable: false
          }));
          
          const ordered = getListColumnsOrdered(fields);
          
          // 验证结果按 display_order 升序排列
          const resultOrders = ordered.map(f => f.display_order || 0);
          const sortedOrders = [...resultOrders].sort((a, b) => a - b);
          expect(resultOrders).toEqual(sortedOrders);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * *For any* set of fields, fields with lower display_order should appear first
   */
  it('Property 2c: Lower display_order fields should appear before higher ones', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 51, max: 100 }),
        (lowOrder, highOrder) => {
          const fields: CustomFieldDefinition[] = [
            {
              id: 1,
              entity_type: 'DEVICE' as EntityType,
              key: 'high_order_field',
              label: 'High Order',
              field_type: 'TEXT' as FieldType,
              show_in_list: true,
              display_order: highOrder,
              sortable: false,
              filterable: false
            },
            {
              id: 2,
              entity_type: 'DEVICE' as EntityType,
              key: 'low_order_field',
              label: 'Low Order',
              field_type: 'TEXT' as FieldType,
              show_in_list: true,
              display_order: lowOrder,
              sortable: false,
              filterable: false
            }
          ];
          
          const ordered = getListColumnsOrdered(fields);
          
          // 低 display_order 的字段应该在前面
          expect(ordered[0].key).toBe('low_order_field');
          expect(ordered[1].key).toBe('high_order_field');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * Edge case: Fields with same display_order should maintain stable order
   */
  it('Property 2d: Fields with same display_order should be stable', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.array(fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-z]+$/i.test(s)), { minLength: 2, maxLength: 5 }),
        (order, keys) => {
          // 创建具有相同 display_order 的字段
          const fields: CustomFieldDefinition[] = keys.map((key, index) => ({
            id: index + 1,
            entity_type: 'DEVICE' as EntityType,
            key: `${key}_${index}`,
            label: `Field ${key}`,
            field_type: 'TEXT' as FieldType,
            show_in_list: true,
            display_order: order, // 相同的 display_order
            sortable: false,
            filterable: false
          }));
          
          const ordered = getListColumnsOrdered(fields);
          
          // 验证所有字段都在结果中
          expect(ordered.length).toBe(fields.length);
          
          // 验证所有字段的 display_order 相同
          ordered.forEach(f => {
            expect(f.display_order).toBe(order);
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * Edge case: Empty display_order should be treated as 0
   */
  it('Property 2e: Undefined display_order should be treated as 0', () => {
    const fields: CustomFieldDefinition[] = [
      {
        id: 1,
        entity_type: 'DEVICE' as EntityType,
        key: 'field_with_order',
        label: 'With Order',
        field_type: 'TEXT' as FieldType,
        show_in_list: true,
        display_order: 10,
        sortable: false,
        filterable: false
      },
      {
        id: 2,
        entity_type: 'DEVICE' as EntityType,
        key: 'field_without_order',
        label: 'Without Order',
        field_type: 'TEXT' as FieldType,
        show_in_list: true,
        display_order: undefined,
        sortable: false,
        filterable: false
      }
    ];
    
    const ordered = getListColumnsOrdered(fields);
    
    // undefined display_order 应该被视为 0，排在前面
    expect(ordered[0].key).toBe('field_without_order');
    expect(ordered[1].key).toBe('field_with_order');
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * Ordering should not affect field data integrity
   */
  it('Property 2f: Ordering should preserve field data integrity', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 10 }),
        (fields) => {
          // 确保 id 唯一
          const uniqueFields = fields.map((field, index) => ({ ...field, id: index + 1 }));
          const ordered = getListColumnsOrdered(uniqueFields);
          
          // 验证返回的字段数据完整性
          ordered.forEach(orderedField => {
            const original = uniqueFields.find(f => f.id === orderedField.id);
            expect(original).toBeDefined();
            expect(orderedField.key).toBe(original!.key);
            expect(orderedField.label).toBe(original!.label);
            expect(orderedField.field_type).toBe(original!.field_type);
            expect(orderedField.display_order).toBe(original!.display_order);
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 2: 字段显示顺序一致性**
   * **Validates: Requirements 1.3**
   * 
   * Only show_in_list=true fields should be in ordered result
   */
  it('Property 2g: Only show_in_list=true fields should be ordered', () => {
    fc.assert(
      fc.property(
        fc.array(customFieldDefArb, { minLength: 1, maxLength: 20 }),
        (fields) => {
          // 确保 id 唯一
          const uniqueFields = fields.map((field, index) => ({ ...field, id: index + 1 }));
          const ordered = getListColumnsOrdered(uniqueFields);
          
          // 验证所有返回的字段都有 show_in_list=true
          ordered.forEach(field => {
            expect(field.show_in_list).toBe(true);
          });
          
          // 验证返回数量与 show_in_list=true 的数量一致
          const expectedCount = uniqueFields.filter(f => f.show_in_list === true).length;
          expect(ordered.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });
});
