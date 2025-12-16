/**
 * 基础字段条件规则属性测试
 * **Feature: custom-field-enhancement-fix, Property 1: 基础字段条件规则评估正确性**
 * 
 * *For any* 条件规则和包含基础字段的数据记录，当条件字段为基础字段时，
 * evaluateConditionRules 应从 record 的基础字段获取值进行比较
 * 
 * **Validates: Requirements 3.1**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evaluateConditionRules, ConditionRule, CompareOperator } from '../types';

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
  'warranty_end_date'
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
  'warranty_end_date'
];

// 数值比较运算符
const NUMERIC_OPERATORS: CompareOperator[] = ['=', '!=', '>', '<', '>=', '<='];

// 字符串比较运算符
const STRING_OPERATORS: CompareOperator[] = ['=', '!=', 'contains'];

describe('基础字段条件规则属性测试', () => {
  /**
   * Property 1.1: 基础字段数值等于比较正确性
   * 当条件字段为数值类型基础字段时，等于运算符应正确比较
   */
  it('基础字段数值等于比较正确性', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NUMERIC_BASE_FIELDS),
        fc.integer({ min: 0, max: 100000 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (fieldName, fieldValue, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: fieldName,
            operator: '=',
            condition_value: String(fieldValue),
            result_value: resultValue
          }];
          
          // 创建包含基础字段的记录（不在 custom_fields 中）
          const record = { [fieldName]: fieldValue };
          const result = evaluateConditionRules(rules, record, 'default');
          
          expect(result).toBe(resultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.2: 基础字段数值大于比较正确性
   * 当条件字段为数值类型基础字段时，大于运算符应正确比较
   */
  it('基础字段数值大于比较正确性', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NUMERIC_BASE_FIELDS),
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 1, max: 50000 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (fieldName, baseValue, diff, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: fieldName,
            operator: '>',
            condition_value: String(baseValue),
            result_value: resultValue
          }];
          
          // 基础字段值大于条件值时应匹配
          const recordGreater = { [fieldName]: baseValue + diff };
          expect(evaluateConditionRules(rules, recordGreater, 'default')).toBe(resultValue);
          
          // 基础字段值等于条件值时不应匹配
          const recordEqual = { [fieldName]: baseValue };
          expect(evaluateConditionRules(rules, recordEqual, 'default')).toBe('default');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.3: 基础字段数值小于比较正确性
   * 当条件字段为数值类型基础字段时，小于运算符应正确比较
   */
  it('基础字段数值小于比较正确性', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NUMERIC_BASE_FIELDS),
        fc.integer({ min: 1, max: 50000 }),
        fc.integer({ min: 1, max: 50000 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (fieldName, baseValue, diff, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: fieldName,
            operator: '<',
            condition_value: String(baseValue + diff),
            result_value: resultValue
          }];
          
          // 基础字段值小于条件值时应匹配
          const recordLess = { [fieldName]: baseValue };
          expect(evaluateConditionRules(rules, recordLess, 'default')).toBe(resultValue);
          
          // 基础字段值等于条件值时不应匹配
          const recordEqual = { [fieldName]: baseValue + diff };
          expect(evaluateConditionRules(rules, recordEqual, 'default')).toBe('default');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.4: 基础字段字符串等于比较正确性
   * 当条件字段为字符串类型基础字段时，等于运算符应正确比较
   */
  it('基础字段字符串等于比较正确性', () => {
    // 过滤掉 JavaScript 保留属性名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'];
    const safeStringArb = fc.string({ minLength: 1, maxLength: 20 })
      .filter(s => !reservedProps.includes(s) && s.trim().length > 0);
    
    fc.assert(
      fc.property(
        fc.constantFrom(...STRING_BASE_FIELDS),
        safeStringArb,
        safeStringArb,
        (fieldName, fieldValue, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: fieldName,
            operator: '=',
            condition_value: fieldValue,
            result_value: resultValue
          }];
          
          // 创建包含基础字段的记录
          const record = { [fieldName]: fieldValue };
          const result = evaluateConditionRules(rules, record, 'default');
          
          expect(result).toBe(resultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.5: 基础字段优先于 custom_fields
   * 当 record 中同时存在基础字段和 custom_fields 中的同名字段时，应优先使用基础字段
   */
  it('基础字段优先于 custom_fields', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NUMERIC_BASE_FIELDS),
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 50001, max: 100000 }),
        (fieldName, baseFieldValue, customFieldValue) => {
          const rules: ConditionRule[] = [{
            condition_field: fieldName,
            operator: '=',
            condition_value: String(baseFieldValue),
            result_value: '匹配基础字段'
          }];
          
          // 同时存在基础字段和 custom_fields 中的同名字段
          const record = {
            [fieldName]: baseFieldValue,
            custom_fields: {
              [fieldName]: customFieldValue
            }
          };
          
          // 应该匹配基础字段的值
          const result = evaluateConditionRules(rules, record, 'default');
          expect(result).toBe('匹配基础字段');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.6: 基础字段不存在时回退到 custom_fields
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
        fc.integer({ min: 0, max: 100000 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (customFieldName, fieldValue, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: customFieldName,
            operator: '=',
            condition_value: String(fieldValue),
            result_value: resultValue
          }];
          
          // 只在 custom_fields 中存在
          const record = {
            custom_fields: {
              [customFieldName]: fieldValue
            }
          };
          
          const result = evaluateConditionRules(rules, record, 'default');
          expect(result).toBe(resultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.7: 基础字段引用其他基础字段作为条件值
   * 条件值可以引用另一个基础字段的值进行比较
   */
  it('基础字段引用其他基础字段作为条件值', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 0, max: 100000 }),
        (paidAmount, totalAmount) => {
          const rules: ConditionRule[] = [{
            condition_field: 'paid_amount',
            operator: '>=',
            condition_value: 'total_amount', // 引用另一个基础字段
            result_value: '已结清'
          }];
          
          const record = {
            paid_amount: paidAmount,
            total_amount: totalAmount
          };
          
          const result = evaluateConditionRules(rules, record, '未结清');
          
          if (paidAmount >= totalAmount) {
            expect(result).toBe('已结清');
          } else {
            expect(result).toBe('未结清');
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 1.8: 多条规则按顺序评估基础字段
   * 多条规则应按顺序评估，返回第一个匹配的结果
   */
  it('多条规则按顺序评估基础字段', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        (amount) => {
          const rules: ConditionRule[] = [
            { condition_field: 'total_amount', operator: '>=', condition_value: '10000', result_value: '大额' },
            { condition_field: 'total_amount', operator: '>=', condition_value: '5000', result_value: '中额' },
            { condition_field: 'total_amount', operator: '>=', condition_value: '0', result_value: '小额' }
          ];
          
          const record = { total_amount: amount };
          const result = evaluateConditionRules(rules, record, '默认');
          
          if (amount >= 10000) {
            expect(result).toBe('大额');
          } else if (amount >= 5000) {
            expect(result).toBe('中额');
          } else {
            expect(result).toBe('小额');
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
