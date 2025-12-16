/**
 * 表单字段可编辑性和必填验证属性测试
 * **Feature: custom-field-enhancement, Property 6 & 7: 表单字段可编辑性 & 必填字段验证**
 * 
 * Property 6: *For any* 字段定义，当 value_source 为 INPUT 时字段可编辑，否则为只读
 * Property 7: *For any* 配置为必填的字段，当值为空时验证应失败
 * 
 * **Validates: Requirements 7.2, 7.3, 7.4**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  CustomFieldDefinition,
  ValueSource,
  validateRequiredFields,
  validateSingleField,
  isEmptyValue,
  EntityType,
  FieldType
} from '../types';

// 所有可能的取值方式
const ALL_VALUE_SOURCES: ValueSource[] = ['INPUT', 'CONDITION', 'FORMULA'];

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

// 生成字段定义
const customFieldDefArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  entity_type: fc.constantFrom(...ALL_ENTITY_TYPES),
  key: fc.constantFrom('field_a', 'field_b', 'field_c', 'custom_field'),
  label: fc.string({ minLength: 1, maxLength: 20 }),
  field_type: fc.constantFrom(...ALL_FIELD_TYPES),
  required: fc.boolean(),
  value_source: fc.constantFrom(...ALL_VALUE_SOURCES)
});

describe('表单字段可编辑性属性测试 (Property 6)', () => {
  /**
   * Property 6.1: INPUT 类型字段应可编辑
   */
  it('INPUT 类型字段应可编辑', () => {
    fc.assert(
      fc.property(
        customFieldDefArb,
        (fieldDef) => {
          const field = { ...fieldDef, value_source: 'INPUT' as ValueSource };
          // INPUT 类型应该可编辑（验证逻辑：validateSingleField 会检查必填）
          // 这里我们验证 INPUT 类型的字段会被验证
          if (field.required) {
            const error = validateSingleField(field as CustomFieldDefinition, '');
            expect(error).toBeDefined(); // 必填字段空值应有错误
          } else {
            const error = validateSingleField(field as CustomFieldDefinition, '');
            expect(error).toBeUndefined(); // 非必填字段空值无错误
          }
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 6.2: CONDITION 类型字段应为只读（不验证必填）
   */
  it('CONDITION 类型字段不应验证必填', () => {
    fc.assert(
      fc.property(
        customFieldDefArb,
        (fieldDef) => {
          const field = { 
            ...fieldDef, 
            value_source: 'CONDITION' as ValueSource,
            required: true // 即使设置为必填
          };
          // CONDITION 类型不应验证必填
          const error = validateSingleField(field as CustomFieldDefinition, '');
          expect(error).toBeUndefined();
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 6.3: FORMULA 类型字段应为只读（不验证必填）
   */
  it('FORMULA 类型字段不应验证必填', () => {
    fc.assert(
      fc.property(
        customFieldDefArb,
        (fieldDef) => {
          const field = { 
            ...fieldDef, 
            value_source: 'FORMULA' as ValueSource,
            required: true // 即使设置为必填
          };
          // FORMULA 类型不应验证必填
          const error = validateSingleField(field as CustomFieldDefinition, '');
          expect(error).toBeUndefined();
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('必填字段验证属性测试 (Property 7)', () => {
  /**
   * Property 7.1: 必填字段空值应验证失败
   */
  it('必填字段空值应验证失败', () => {
    const emptyValues = [null, undefined, '', '   '];
    
    emptyValues.forEach(emptyValue => {
      const field: CustomFieldDefinition = {
        id: 1,
        entity_type: 'SALES_CONTRACT',
        key: 'test_field',
        label: '测试字段',
        field_type: 'TEXT',
        required: true,
        value_source: 'INPUT'
      };
      
      const error = validateSingleField(field, emptyValue);
      expect(error).toBeDefined();
      expect(error).toContain('测试字段');
    });
  });

  /**
   * Property 7.2: 必填字段有值应验证通过
   */
  it('必填字段有值应验证通过', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 100 }).filter(s => s.trim().length > 0),
        (value) => {
          const field: CustomFieldDefinition = {
            id: 1,
            entity_type: 'SALES_CONTRACT',
            key: 'test_field',
            label: '测试字段',
            field_type: 'TEXT',
            required: true,
            value_source: 'INPUT'
          };
          
          const error = validateSingleField(field, value);
          expect(error).toBeUndefined();
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 7.3: 非必填字段空值应验证通过
   */
  it('非必填字段空值应验证通过', () => {
    const emptyValues = [null, undefined, '', '   '];
    
    emptyValues.forEach(emptyValue => {
      const field: CustomFieldDefinition = {
        id: 1,
        entity_type: 'SALES_CONTRACT',
        key: 'test_field',
        label: '测试字段',
        field_type: 'TEXT',
        required: false,
        value_source: 'INPUT'
      };
      
      const error = validateSingleField(field, emptyValue);
      expect(error).toBeUndefined();
    });
  });

  /**
   * Property 7.4: validateRequiredFields 应返回所有必填空值字段的错误
   */
  it('validateRequiredFields 应返回所有必填空值字段的错误', () => {
    const fields: CustomFieldDefinition[] = [
      {
        id: 1,
        entity_type: 'SALES_CONTRACT',
        key: 'field_a',
        label: '字段A',
        field_type: 'TEXT',
        required: true,
        value_source: 'INPUT'
      },
      {
        id: 2,
        entity_type: 'SALES_CONTRACT',
        key: 'field_b',
        label: '字段B',
        field_type: 'TEXT',
        required: true,
        value_source: 'INPUT'
      },
      {
        id: 3,
        entity_type: 'SALES_CONTRACT',
        key: 'field_c',
        label: '字段C',
        field_type: 'TEXT',
        required: false,
        value_source: 'INPUT'
      }
    ];
    
    // 所有字段都为空
    const result = validateRequiredFields(fields, {});
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(2); // 只有两个必填字段
    expect(result.errors.map(e => e.key)).toContain('field_a');
    expect(result.errors.map(e => e.key)).toContain('field_b');
  });

  /**
   * Property 7.5: validateRequiredFields 应跳过 CONDITION/FORMULA 类型字段
   */
  it('validateRequiredFields 应跳过 CONDITION/FORMULA 类型字段', () => {
    const fields: CustomFieldDefinition[] = [
      {
        id: 1,
        entity_type: 'SALES_CONTRACT',
        key: 'input_field',
        label: '输入字段',
        field_type: 'TEXT',
        required: true,
        value_source: 'INPUT'
      },
      {
        id: 2,
        entity_type: 'SALES_CONTRACT',
        key: 'condition_field',
        label: '条件字段',
        field_type: 'TEXT',
        required: true,
        value_source: 'CONDITION'
      },
      {
        id: 3,
        entity_type: 'SALES_CONTRACT',
        key: 'formula_field',
        label: '公式字段',
        field_type: 'NUMBER',
        required: true,
        value_source: 'FORMULA'
      }
    ];
    
    // 所有字段都为空
    const result = validateRequiredFields(fields, {});
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(1); // 只有 INPUT 类型的必填字段
    expect(result.errors[0].key).toBe('input_field');
  });
});

describe('空值判断属性测试', () => {
  /**
   * isEmptyValue 应正确判断空值
   */
  it('isEmptyValue 应正确判断空值', () => {
    // 空值
    expect(isEmptyValue(null)).toBe(true);
    expect(isEmptyValue(undefined)).toBe(true);
    expect(isEmptyValue('')).toBe(true);
    expect(isEmptyValue('   ')).toBe(true);
    
    // 非空值
    expect(isEmptyValue('a')).toBe(false);
    expect(isEmptyValue(0)).toBe(false);
    expect(isEmptyValue(false)).toBe(false);
    expect(isEmptyValue('  a  ')).toBe(false);
  });
});
