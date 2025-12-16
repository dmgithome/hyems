/**
 * 基础字段公式计算属性测试
 * **Feature: custom-field-enhancement-fix, Property 2: 基础字段公式计算正确性**
 * 
 * *For any* 引用基础字段的公式和数据记录，evaluateFormula 应从 record 的基础字段获取值参与计算
 * 
 * **Validates: Requirements 4.1**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { evaluateFormula, parseFormulaFields } from '../types';

// 合同基础字段名（数值类型）
const NUMERIC_BASE_FIELDS = [
  'total_amount',
  'paid_amount',
  'received_amount',
  'invoiced_amount'
];

describe('基础字段公式计算属性测试', () => {
  /**
   * Property 2.1: 基础字段加法公式计算正确性
   * 公式引用两个基础字段进行加法运算时应返回正确结果
   */
  it('基础字段加法公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 0, max: 50000 }),
        (totalAmount, paidAmount) => {
          const formula = 'total_amount + paid_amount';
          const record = {
            total_amount: totalAmount,
            paid_amount: paidAmount
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(totalAmount + paidAmount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.2: 基础字段减法公式计算正确性
   * 公式引用两个基础字段进行减法运算时应返回正确结果
   */
  it('基础字段减法公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 0, max: 100000 }),
        (totalAmount, paidAmount) => {
          const formula = 'total_amount - paid_amount';
          const record = {
            total_amount: totalAmount,
            paid_amount: paidAmount
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(totalAmount - paidAmount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.3: 基础字段乘法公式计算正确性
   * 公式引用基础字段进行乘法运算时应返回正确结果
   */
  it('基础字段乘法公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1000 }),
        fc.integer({ min: 0, max: 100 }),
        (quantity, unitPrice) => {
          const formula = 'quantity * unit_price';
          const record = {
            quantity: quantity,
            unit_price: unitPrice
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(quantity * unitPrice);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.4: 基础字段除法公式计算正确性
   * 公式引用基础字段进行除法运算时应返回正确结果（保留两位小数）
   */
  it('基础字段除法公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 1, max: 1000 }), // 除数不能为0
        (paidAmount, totalAmount) => {
          const formula = 'paid_amount / total_amount';
          const record = {
            paid_amount: paidAmount,
            total_amount: totalAmount
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          // 结果保留两位小数
          const expected = Math.round((paidAmount / totalAmount) * 100) / 100;
          expect(result.value).toBe(expected);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.5: 复合公式计算正确性
   * 公式包含多个运算符时应按正确的优先级计算
   */
  it('复合公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 0, max: 50000 }),
        (totalAmount, paidAmount, invoicedAmount) => {
          // 计算：总额 - 已付款 - 已开票
          const formula = 'total_amount - paid_amount - invoiced_amount';
          const record = {
            total_amount: totalAmount,
            paid_amount: paidAmount,
            invoiced_amount: invoicedAmount
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(totalAmount - paidAmount - invoicedAmount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.6: 基础字段优先于 custom_fields
   * 当 record 中同时存在基础字段和 custom_fields 中的同名字段时，公式应优先使用基础字段
   */
  it('基础字段优先于 custom_fields', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 50001, max: 100000 }),
        (baseFieldValue, customFieldValue) => {
          const formula = 'total_amount * 2';
          const record = {
            total_amount: baseFieldValue,
            custom_fields: {
              total_amount: customFieldValue
            }
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          // 应该使用基础字段的值
          expect(result.value).toBe(baseFieldValue * 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.7: 基础字段不存在时回退到 custom_fields
   * 当 record 中不存在基础字段但 custom_fields 中存在时，公式应使用 custom_fields 的值
   */
  it('基础字段不存在时回退到 custom_fields', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        (customFieldValue) => {
          const formula = 'custom_amount * 2';
          const record = {
            custom_fields: {
              custom_amount: customFieldValue
            }
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(customFieldValue * 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.8: 混合基础字段和自定义字段的公式计算
   * 公式可以同时引用基础字段和自定义字段
   */
  it('混合基础字段和自定义字段的公式计算', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50000 }),
        fc.integer({ min: 0, max: 50000 }),
        (totalAmount, customDiscount) => {
          const formula = 'total_amount - custom_discount';
          const record = {
            total_amount: totalAmount,
            custom_fields: {
              custom_discount: customDiscount
            }
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(totalAmount - customDiscount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.9: 字段不存在时返回错误
   * 当公式引用的字段在 record 和 custom_fields 中都不存在时，应返回错误
   */
  it('字段不存在时返回错误', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        (totalAmount) => {
          const formula = 'total_amount + non_existent_field';
          const record = {
            total_amount: totalAmount
          };
          
          const result = evaluateFormula(formula, record);
          
          expect(result.value).toBeNull();
          expect(result.error).toContain('non_existent_field');
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 2.10: 带括号的公式计算正确性
   * 公式包含括号时应按正确的优先级计算
   */
  it('带括号的公式计算正确性', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 10 }),
        (a, b, c) => {
          // (a + b) * c 与 a + b * c 结果不同
          const formulaWithParens = '(field_a + field_b) * field_c';
          const formulaWithoutParens = 'field_a + field_b * field_c';
          
          const record = {
            field_a: a,
            field_b: b,
            field_c: c
          };
          
          const resultWithParens = evaluateFormula(formulaWithParens, record);
          const resultWithoutParens = evaluateFormula(formulaWithoutParens, record);
          
          expect(resultWithParens.error).toBeUndefined();
          expect(resultWithoutParens.error).toBeUndefined();
          
          expect(resultWithParens.value).toBe((a + b) * c);
          expect(resultWithoutParens.value).toBe(a + b * c);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 2.11: 除以零时返回错误
   * 当公式中除数为零时，应返回错误
   */
  it('除以零时返回错误', () => {
    const formula = 'total_amount / paid_amount';
    const record = {
      total_amount: 1000,
      paid_amount: 0
    };
    
    const result = evaluateFormula(formula, record);
    
    expect(result.value).toBeNull();
    expect(result.error).toBeDefined();
  });
});
