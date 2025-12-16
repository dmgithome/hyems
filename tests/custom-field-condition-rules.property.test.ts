/**
 * 条件规则评估属性测试
 * **Feature: custom-field-enhancement, Property 2: 条件规则评估正确性**
 * 
 * *For any* 条件规则数组和数据记录，当记录满足某条规则时，evaluateConditionRules 应返回该规则的 result_value
 * 
 * **Validates: Requirements 4.4**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evaluateConditionRules, ConditionRule, CompareOperator } from '../types';

// 所有比较运算符
const ALL_OPERATORS: CompareOperator[] = ['=', '!=', '>', '<', '>=', '<=', 'contains'];

// 生成条件规则
const conditionRuleArb = fc.record({
  condition_field: fc.constantFrom('status', 'amount', 'type', 'category'),
  operator: fc.constantFrom(...ALL_OPERATORS),
  condition_value: fc.oneof(
    fc.integer({ min: 0, max: 1000 }).map(String),
    fc.constantFrom('active', 'pending', 'completed', 'A', 'B', 'C')
  ),
  result_value: fc.string({ minLength: 1, maxLength: 20 })
});

// 生成条件规则数组
const conditionRulesArb = fc.array(conditionRuleArb, { minLength: 0, maxLength: 5 });

describe('条件规则评估属性测试', () => {
  /**
   * Property 2.1: 空规则数组应返回默认值
   */
  it('空规则数组应返回默认值', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        (defaultValue) => {
          const result = evaluateConditionRules([], {}, defaultValue);
          expect(result).toBe(defaultValue);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 2.2: 匹配等于规则时应返回对应结果值
   */
  it('匹配等于规则时应返回对应结果值', () => {
    // 过滤掉 JavaScript 保留属性名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'];
    const safeStringArb = fc.string({ minLength: 1, maxLength: 20 })
      .filter(s => !reservedProps.includes(s) && s.trim().length > 0);
    
    fc.assert(
      fc.property(
        safeStringArb,
        safeStringArb,
        (fieldValue, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: 'status',
            operator: '=',
            condition_value: fieldValue,
            result_value: resultValue
          }];
          
          const record = { status: fieldValue };
          const result = evaluateConditionRules(rules, record, 'default');
          
          expect(result).toBe(resultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.3: 不匹配任何规则时应返回默认值
   */
  it('不匹配任何规则时应返回默认值', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        (defaultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: 'status',
            operator: '=',
            condition_value: 'active',
            result_value: '结果1'
          }];
          
          // 记录值与条件值不匹配
          const record = { status: 'inactive' };
          const result = evaluateConditionRules(rules, record, defaultValue);
          
          expect(result).toBe(defaultValue);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 2.4: 多条规则按顺序评估，返回第一个匹配的结果
   */
  it('多条规则按顺序评估，返回第一个匹配的结果', () => {
    const rules: ConditionRule[] = [
      { condition_field: 'amount', operator: '>=', condition_value: '1000', result_value: '高额' },
      { condition_field: 'amount', operator: '>=', condition_value: '500', result_value: '中额' },
      { condition_field: 'amount', operator: '>=', condition_value: '0', result_value: '低额' }
    ];
    
    // 测试高额
    expect(evaluateConditionRules(rules, { amount: 1500 }, '默认')).toBe('高额');
    // 测试中额
    expect(evaluateConditionRules(rules, { amount: 700 }, '默认')).toBe('中额');
    // 测试低额
    expect(evaluateConditionRules(rules, { amount: 100 }, '默认')).toBe('低额');
  });

  /**
   * Property 2.5: 支持从 custom_fields 获取条件字段值
   */
  it('支持从 custom_fields 获取条件字段值', () => {
    // 过滤掉 JavaScript 保留属性名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'];
    const safeStringArb = fc.string({ minLength: 1, maxLength: 20 })
      .filter(s => !reservedProps.includes(s) && s.trim().length > 0);
    
    fc.assert(
      fc.property(
        safeStringArb,
        safeStringArb,
        (fieldValue, resultValue) => {
          const rules: ConditionRule[] = [{
            condition_field: 'custom_status',
            operator: '=',
            condition_value: fieldValue,
            result_value: resultValue
          }];
          
          // 值在 custom_fields 中
          const record = { custom_fields: { custom_status: fieldValue } };
          const result = evaluateConditionRules(rules, record, 'default');
          
          expect(result).toBe(resultValue);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.6: 数值比较运算符正确工作
   */
  it('数值比较运算符正确工作', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10000 }),
        fc.integer({ min: 1, max: 100 }),
        (baseValue, diff) => {
          const rules: ConditionRule[] = [{
            condition_field: 'amount',
            operator: '>',
            condition_value: String(baseValue),
            result_value: '大于'
          }];
          
          // 大于情况
          const recordGreater = { amount: baseValue + diff };
          expect(evaluateConditionRules(rules, recordGreater, '默认')).toBe('大于');
          
          // 不大于情况
          const recordLessOrEqual = { amount: baseValue };
          expect(evaluateConditionRules(rules, recordLessOrEqual, '默认')).toBe('默认');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.7: 包含运算符正确工作
   */
  it('包含运算符正确工作', () => {
    // 过滤掉 JavaScript 保留属性名
    const reservedProps = ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'];
    const safeStringArb = fc.string({ minLength: 1, maxLength: 10 })
      .filter(s => !reservedProps.includes(s) && s.trim().length > 0);
    
    fc.assert(
      fc.property(
        safeStringArb,
        fc.string({ minLength: 0, maxLength: 5 }),
        fc.string({ minLength: 0, maxLength: 5 }),
        (middle, prefix, suffix) => {
          const fullString = prefix + middle + suffix;
          
          const rules: ConditionRule[] = [{
            condition_field: 'description',
            operator: 'contains',
            condition_value: middle,
            result_value: '包含'
          }];
          
          const record = { description: fullString };
          expect(evaluateConditionRules(rules, record, '默认')).toBe('包含');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.8: 条件值可以引用其他字段
   */
  it('条件值可以引用其他字段', () => {
    const rules: ConditionRule[] = [{
      condition_field: 'paid_amount',
      operator: '>=',
      condition_value: 'total_amount', // 引用另一个字段
      result_value: '已结清'
    }];
    
    // 已付款 >= 总额
    expect(evaluateConditionRules(rules, { paid_amount: 1000, total_amount: 1000 }, '未结清')).toBe('已结清');
    expect(evaluateConditionRules(rules, { paid_amount: 1200, total_amount: 1000 }, '未结清')).toBe('已结清');
    
    // 已付款 < 总额
    expect(evaluateConditionRules(rules, { paid_amount: 500, total_amount: 1000 }, '未结清')).toBe('未结清');
  });
});
