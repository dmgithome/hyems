/**
 * Property-Based Tests for Default Column Width
 * 
 * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
 * **Validates: Requirements 6.1**
 * 
 * Property: For any field type, getting default column width should return
 * the preset width value for that type
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { getDefaultColumnWidth, FieldType } from '../types';

// 根据设计文档定义的默认列宽
const EXPECTED_WIDTHS: Record<FieldType, number> = {
  TEXT: 150,
  NUMBER: 100,
  DATE: 120,
  BOOLEAN: 80,
  SELECT: 120
};

describe('Default Column Width - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
   * **Validates: Requirements 6.1**
   * 
   * *For any* field type, getDefaultColumnWidth should return the expected width
   */
  it('Property 9a: Each field type should have correct default width', () => {
    const fieldTypes: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'];
    
    fc.assert(
      fc.property(
        fc.constantFrom(...fieldTypes),
        (fieldType) => {
          const width = getDefaultColumnWidth(fieldType);
          expect(width).toBe(EXPECTED_WIDTHS[fieldType]);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
   * **Validates: Requirements 6.1**
   * 
   * *For any* field type, width should be a positive number
   */
  it('Property 9b: Default width should always be positive', () => {
    const fieldTypes: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'];
    
    fc.assert(
      fc.property(
        fc.constantFrom(...fieldTypes),
        (fieldType) => {
          const width = getDefaultColumnWidth(fieldType);
          expect(width).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
   * **Validates: Requirements 6.1**
   * 
   * *For any* field type, width should be within reasonable range (50-500px)
   */
  it('Property 9c: Default width should be within reasonable range', () => {
    const fieldTypes: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'];
    
    fc.assert(
      fc.property(
        fc.constantFrom(...fieldTypes),
        (fieldType) => {
          const width = getDefaultColumnWidth(fieldType);
          expect(width).toBeGreaterThanOrEqual(50);
          expect(width).toBeLessThanOrEqual(500);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
   * **Validates: Requirements 6.1**
   * 
   * TEXT type should have wider default width than NUMBER type
   */
  it('Property 9d: TEXT should be wider than NUMBER', () => {
    const textWidth = getDefaultColumnWidth('TEXT');
    const numberWidth = getDefaultColumnWidth('NUMBER');
    expect(textWidth).toBeGreaterThan(numberWidth);
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 9: 默认列宽类型映射**
   * **Validates: Requirements 6.1**
   * 
   * BOOLEAN type should have the narrowest default width
   */
  it('Property 9e: BOOLEAN should have the narrowest width', () => {
    const fieldTypes: FieldType[] = ['TEXT', 'NUMBER', 'DATE', 'SELECT'];
    const booleanWidth = getDefaultColumnWidth('BOOLEAN');
    
    fieldTypes.forEach(fieldType => {
      const width = getDefaultColumnWidth(fieldType);
      expect(booleanWidth).toBeLessThanOrEqual(width);
    });
  });
});
