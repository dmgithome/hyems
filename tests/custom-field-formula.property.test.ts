/**
 * 公式解析和计算属性测试
 * **Feature: custom-field-enhancement, Property 4 & 5: 公式计算正确性 & 公式字段引用解析正确性**
 * 
 * Property 4: *For any* 包含加减乘除运算的公式和数据记录，evaluateFormula 应返回正确的计算结果
 * Property 5: *For any* 公式字符串，parseFormulaFields 应正确提取所有引用的字段名
 * 
 * **Validates: Requirements 5.2, 5.3**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseFormulaFields, evaluateFormula } from '../types';

describe('公式字段解析属性测试 (Property 5)', () => {
  /**
   * Property 5.1: 解析简单字段引用
   */
  it('应正确解析单个字段引用', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('total_amount', 'paid_amount', 'quantity', 'unit_price', 'discount'),
        (fieldName) => {
          const fields = parseFormulaFields(fieldName);
          expect(fields).toContain(fieldName);
          expect(fields.length).toBe(1);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Property 5.2: 解析加法公式中的字段
   */
  it('应正确解析加法公式中的字段', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('a', 'b', 'field1', 'field2'),
        fc.constantFrom('c', 'd', 'field3', 'field4'),
        (field1, field2) => {
          const formula = `${field1} + ${field2}`;
          const fields = parseFormulaFields(formula);
          expect(fields).toContain(field1);
          expect(fields).toContain(field2);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Property 5.3: 解析复杂公式中的字段
   */
  it('应正确解析复杂公式中的所有字段', () => {
    const formula = 'total_amount - paid_amount + discount * tax_rate / 100';
    const fields = parseFormulaFields(formula);
    
    expect(fields).toContain('total_amount');
    expect(fields).toContain('paid_amount');
    expect(fields).toContain('discount');
    expect(fields).toContain('tax_rate');
  });

  /**
   * Property 5.4: 不应将纯数字识别为字段
   */
  it('不应将纯数字识别为字段', () => {
    const formula = '100 + 200 * 0.5';
    const fields = parseFormulaFields(formula);
    expect(fields.length).toBe(0);
  });

  /**
   * Property 5.5: 空公式应返回空数组
   */
  it('空公式应返回空数组', () => {
    expect(parseFormulaFields('')).toEqual([]);
    expect(parseFormulaFields('   ')).toEqual([]);
    expect(parseFormulaFields(null as any)).toEqual([]);
    expect(parseFormulaFields(undefined as any)).toEqual([]);
  });

  /**
   * Property 5.6: 字段名去重
   */
  it('重复的字段名应去重', () => {
    const formula = 'amount + amount - amount';
    const fields = parseFormulaFields(formula);
    expect(fields.length).toBe(1);
    expect(fields).toContain('amount');
  });
});

describe('公式计算属性测试 (Property 4)', () => {
  /**
   * Property 4.1: 加法计算正确性
   */
  it('加法计算应正确', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: -10000, max: 10000 }),
        (a, b) => {
          const record = { field_a: a, field_b: b };
          const result = evaluateFormula('field_a + field_b', record);
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(a + b);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.2: 减法计算正确性
   */
  it('减法计算应正确', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: -10000, max: 10000 }),
        (a, b) => {
          const record = { field_a: a, field_b: b };
          const result = evaluateFormula('field_a - field_b', record);
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(a - b);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.3: 乘法计算正确性
   */
  it('乘法计算应正确', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -100, max: 100 }),
        fc.integer({ min: -100, max: 100 }),
        (a, b) => {
          const record = { field_a: a, field_b: b };
          const result = evaluateFormula('field_a * field_b', record);
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(a * b);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.4: 除法计算正确性（非零除数）
   */
  it('除法计算应正确（非零除数）', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10000, max: 10000 }),
        fc.integer({ min: 1, max: 100 }),
        (a, b) => {
          const record = { field_a: a, field_b: b };
          const result = evaluateFormula('field_a / field_b', record);
          expect(result.error).toBeUndefined();
          // 保留两位小数
          expect(result.value).toBe(Math.round((a / b) * 100) / 100);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.5: 除以零应返回错误
   */
  it('除以零应返回错误', () => {
    const record = { field_a: 100, field_b: 0 };
    const result = evaluateFormula('field_a / field_b', record);
    expect(result.value).toBeNull();
    expect(result.error).toBeDefined();
  });

  /**
   * Property 4.6: 复合运算正确性
   */
  it('复合运算应正确（遵循运算优先级）', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 100 }),
        (a, b, c) => {
          const record = { a, b, c };
          const result = evaluateFormula('a + b * c', record);
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(a + b * c);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.7: 支持从 custom_fields 获取值
   */
  it('应支持从 custom_fields 获取字段值', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 1, max: 1000 }),
        (a, b) => {
          const record = { custom_fields: { custom_a: a, custom_b: b } };
          const result = evaluateFormula('custom_a + custom_b', record);
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(a + b);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4.8: 字段不存在应返回错误
   */
  it('字段不存在应返回错误', () => {
    const record = { field_a: 100 };
    const result = evaluateFormula('field_a + field_b', record);
    expect(result.value).toBeNull();
    expect(result.error).toContain('field_b');
  });

  /**
   * Property 4.9: 空公式应返回错误
   */
  it('空公式应返回错误', () => {
    const result = evaluateFormula('', {});
    expect(result.value).toBeNull();
    expect(result.error).toBeDefined();
  });

  /**
   * Property 4.10: 混合基础字段和自定义字段
   */
  it('应支持混合基础字段和自定义字段', () => {
    const record = {
      total_amount: 1000,
      custom_fields: { discount: 100 }
    };
    const result = evaluateFormula('total_amount - discount', record);
    expect(result.error).toBeUndefined();
    expect(result.value).toBe(900);
  });
});
