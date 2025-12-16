/**
 * 基础字段条件显示属性测试
 * **Feature: custom-field-enhancement-fix, Property 3: 基础字段条件显示正确性**
 * 
 * *For any* 配置了基础字段作为条件字段的字段定义和数据记录，
 * shouldShowField 应从 record 的基础字段获取值进行判断
 * 
 * **Validates: Requirements 5.1, 5.4**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { shouldShowField } from '../types';

// 合同基础字段名
const CONTRACT_BASE_FIELDS = [
  'total_amount',
  'paid_amount',
  'received_amount',
  'invoiced_amount',
  'contract_no',
  'supplier_id',
  'customer_id',
  'project_name',
  'signed_date',
  'warranty_start_date',
  'warranty_end_date',
  'status'
];

// 数值类型的基础字段
const NUMERIC_BASE_FIELDS = [
  'total_amount',
  'paid_amount',
  'received_amount',
  'invoiced_amount',
  'supplier_id',
  'customer_id'
];

// 字符串类型的基础字段
const STRING_BASE_FIELDS = [
  'contract_no',
  'project_name',
  'signed_date',
  'warranty_start_date',
  'warranty_end_date',
  'status'
];

describe('基础字段条件显示属性测试', () => {
  /**
   * Property 3.1: 无条件配置时始终显示
   * 当字段没有配置条件显示规则时，应始终显示
   */
  it('无条件配置时始终显示', () => {
    fc.assert(
      fc.property(
        fc.record({
          total_amount: fc.integer({ min: 0, max: 100000 }),
          paid_amount: fc.integer({ min: 0, max: 100000 }),
          status: fc.constantFrom('active', 'pending', 'completed')
        }),
        (record) => {
          // 没有配置条件字段
          const fieldDef = {
            condition_field: undefined,
            condition_value: undefined
          };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.2: 空条件字段时始终显示
   * 当条件字段为空字符串时，应始终显示
   */
  it('空条件字段时始终显示', () => {
    fc.assert(
      fc.property(
        fc.record({
          total_amount: fc.integer({ min: 0, max: 100000 }),
          status: fc.constantFrom('active', 'pending', 'completed')
        }),
        (record) => {
          const fieldDef = {
            condition_field: '',
            condition_value: 'any_value'
          };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 3.3: 基础字段字符串等于条件时显示
   * 当基础字段值等于条件值时，字段应显示
   */
  it('基础字段字符串等于条件时显示', () => {
    // 过滤掉 JavaScript 保留属性名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'];
    const safeStringArb = fc.string({ minLength: 1, maxLength: 20 })
      .filter(s => !reservedProps.includes(s) && s.trim().length > 0);
    
    fc.assert(
      fc.property(
        fc.constantFrom(...STRING_BASE_FIELDS),
        safeStringArb,
        (fieldName, fieldValue) => {
          const fieldDef = {
            condition_field: fieldName,
            condition_value: fieldValue
          };
          
          // 基础字段值等于条件值
          const record = { [fieldName]: fieldValue };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.4: 基础字段字符串不等于条件时隐藏
   * 当基础字段值不等于条件值时，字段应隐藏
   */
  it('基础字段字符串不等于条件时隐藏', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STRING_BASE_FIELDS),
        fc.string({ minLength: 1, maxLength: 10 }),
        fc.string({ minLength: 1, maxLength: 10 }),
        (fieldName, fieldValue, conditionValue) => {
          // 确保两个值不相等
          fc.pre(fieldValue !== conditionValue);
          
          const fieldDef = {
            condition_field: fieldName,
            condition_value: conditionValue
          };
          
          // 基础字段值不等于条件值
          const record = { [fieldName]: fieldValue };
          
          expect(shouldShowField(fieldDef, record)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.5: 基础字段数值等于条件时显示
   * 当数值类型基础字段值等于条件值时，字段应显示
   */
  it('基础字段数值等于条件时显示', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NUMERIC_BASE_FIELDS),
        fc.integer({ min: 0, max: 100000 }),
        (fieldName, fieldValue) => {
          const fieldDef = {
            condition_field: fieldName,
            condition_value: String(fieldValue)
          };
          
          // 基础字段值等于条件值
          const record = { [fieldName]: fieldValue };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.6: 基础字段优先于 custom_fields
   * 当 record 中同时存在基础字段和 custom_fields 中的同名字段时，应优先使用基础字段
   */
  it('基础字段优先于 custom_fields', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('status', 'project_name'),
        fc.constantFrom('active', 'pending', 'completed'),
        fc.constantFrom('inactive', 'cancelled', 'draft'),
        (fieldName, baseFieldValue, customFieldValue) => {
          // 确保两个值不相等
          fc.pre(baseFieldValue !== customFieldValue);
          
          const fieldDef = {
            condition_field: fieldName,
            condition_value: baseFieldValue
          };
          
          // 同时存在基础字段和 custom_fields 中的同名字段
          const record = {
            [fieldName]: baseFieldValue,
            custom_fields: {
              [fieldName]: customFieldValue
            }
          };
          
          // 应该使用基础字段的值，所以应该显示
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.7: 基础字段不存在时回退到 custom_fields
   * 当 record 中不存在基础字段但 custom_fields 中存在时，应使用 custom_fields 的值
   */
  it('基础字段不存在时回退到 custom_fields', () => {
    // 过滤掉 JavaScript 保留属性名和基础字段名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__', 'toLocaleString', 'isPrototypeOf', 'propertyIsEnumerable'];
    const safeCustomFieldArb = fc.string({ minLength: 1, maxLength: 20 })
      .filter(s => !CONTRACT_BASE_FIELDS.includes(s) && !reservedProps.includes(s) && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s));
    
    fc.assert(
      fc.property(
        safeCustomFieldArb,
        fc.constantFrom('value1', 'value2', 'value3'),
        (customFieldName, fieldValue) => {
          const fieldDef = {
            condition_field: customFieldName,
            condition_value: fieldValue
          };
          
          // 只在 custom_fields 中存在
          const record = {
            custom_fields: {
              [customFieldName]: fieldValue
            }
          };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.8: 条件字段不存在时隐藏
   * 当条件字段在 record 和 custom_fields 中都不存在时，字段应隐藏
   */
  it('条件字段不存在时隐藏', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        (conditionValue) => {
          const fieldDef = {
            condition_field: 'non_existent_field',
            condition_value: conditionValue
          };
          
          // 条件字段不存在
          const record = {
            total_amount: 1000,
            custom_fields: {
              other_field: 'value'
            }
          };
          
          expect(shouldShowField(fieldDef, record)).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 3.9: 空条件值时检查字段是否有值
   * 当条件值为空时，只要条件字段有值就显示
   */
  it('空条件值时检查字段是否有值', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...CONTRACT_BASE_FIELDS),
        fc.oneof(
          fc.integer({ min: 1, max: 100000 }),
          fc.string({ minLength: 1, maxLength: 20 })
        ),
        (fieldName, fieldValue) => {
          const fieldDef = {
            condition_field: fieldName,
            condition_value: '' // 空条件值
          };
          
          // 基础字段有值
          const record = { [fieldName]: fieldValue };
          
          expect(shouldShowField(fieldDef, record)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 3.10: 空条件值且字段为空时隐藏
   * 当条件值为空且条件字段也为空时，字段应隐藏
   */
  it('空条件值且字段为空时隐藏', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...CONTRACT_BASE_FIELDS),
        fc.constantFrom(null, undefined, ''),
        (fieldName, emptyValue) => {
          const fieldDef = {
            condition_field: fieldName,
            condition_value: '' // 空条件值
          };
          
          // 基础字段为空
          const record = { [fieldName]: emptyValue };
          
          expect(shouldShowField(fieldDef, record)).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 3.11: 实际业务场景 - 根据合同状态显示字段
   * 模拟实际业务场景：只有当合同状态为"已签约"时才显示某些字段
   */
  it('实际业务场景 - 根据合同状态显示字段', () => {
    const fieldDef = {
      condition_field: 'status',
      condition_value: 'signed'
    };
    
    // 状态为"已签约"时显示
    const signedRecord = {
      contract_no: 'PO-001',
      total_amount: 10000,
      status: 'signed'
    };
    expect(shouldShowField(fieldDef, signedRecord)).toBe(true);
    
    // 状态为"草稿"时隐藏
    const draftRecord = {
      contract_no: 'PO-002',
      total_amount: 5000,
      status: 'draft'
    };
    expect(shouldShowField(fieldDef, draftRecord)).toBe(false);
  });

  /**
   * Property 3.12: 实际业务场景 - 根据金额显示字段
   * 模拟实际业务场景：只有当合同金额达到某个值时才显示某些字段
   */
  it('实际业务场景 - 根据金额显示字段', () => {
    const fieldDef = {
      condition_field: 'total_amount',
      condition_value: '10000'
    };
    
    // 金额等于条件值时显示
    const matchRecord = {
      contract_no: 'PO-001',
      total_amount: 10000
    };
    expect(shouldShowField(fieldDef, matchRecord)).toBe(true);
    
    // 金额不等于条件值时隐藏
    const noMatchRecord = {
      contract_no: 'PO-002',
      total_amount: 5000
    };
    expect(shouldShowField(fieldDef, noMatchRecord)).toBe(false);
  });
});
