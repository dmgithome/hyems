/**
 * Property-Based Tests for Dynamic Column Filtering
 * 
 * **Feature: dynamic-column-enhancement, Property 6: 文本筛选模糊匹配**
 * **Feature: dynamic-column-enhancement, Property 7: 筛选结果完整性**
 * **Validates: Requirements 4.3, 4.5**
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { filterByDynamicFields } from '../types';

// 测试数据项接口
interface TestItem {
  id: number;
  custom_fields: Record<string, any>;
}

describe('Dynamic Column Filtering - Property Tests', () => {
  /**
   * **Feature: dynamic-column-enhancement, Property 6: 文本筛选模糊匹配**
   * **Validates: Requirements 4.3**
   * 
   * *For any* dataset and text filter, all results should contain the filter keyword (case-insensitive)
   */
  it('Property 6a: TEXT filter results should contain the keyword (case-insensitive)', () => {
    fc.assert(
      fc.property(
        // 使用简单的字母数字关键词
        fc.constantFrom('test', 'abc', 'hello', 'data', 'item'),
        (keyword) => {
          const data: TestItem[] = [
            { id: 0, custom_fields: { testField: `prefix${keyword}suffix` } },
            { id: 1, custom_fields: { testField: keyword.toUpperCase() } },
            { id: 2, custom_fields: { testField: 'nomatch' } },
            { id: 3, custom_fields: { testField: 'other' } },
          ];

          const filtered = filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: keyword
          }]);

          // 验证所有结果都包含关键词（不区分大小写）
          filtered.forEach(item => {
            const fieldValue = String(item.custom_fields?.testField || '').toLowerCase();
            expect(fieldValue).toContain(keyword.toLowerCase());
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 6: 文本筛选模糊匹配**
   * **Validates: Requirements 4.3**
   * 
   * *For any* TEXT filter, case should not affect matching
   */
  it('Property 6b: TEXT filter should be case-insensitive', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('Test', 'Hello', 'World', 'Data'),
        (keyword) => {
          const data: TestItem[] = [
            { id: 0, custom_fields: { testField: keyword.toLowerCase() } },
            { id: 1, custom_fields: { testField: keyword.toUpperCase() } },
            { id: 2, custom_fields: { testField: 'nomatch' } }
          ];

          const filteredLower = filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: keyword.toLowerCase()
          }]);

          const filteredUpper = filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: keyword.toUpperCase()
          }]);

          // 大小写不同的筛选应该返回相同结果
          expect(filteredLower.map(i => i.id).sort()).toEqual(filteredUpper.map(i => i.id).sort());
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 7: 筛选结果完整性**
   * **Validates: Requirements 4.5**
   * 
   * *For any* dataset and filter, results should contain all and only matching records
   */
  it('Property 7a: Filter results should contain all matching records', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('match', 'test', 'find'),
        fc.array(fc.boolean(), { minLength: 3, maxLength: 10 }),
        (keyword, containsKeyword) => {
          const data: TestItem[] = containsKeyword.map((contains, i) => ({
            id: i,
            custom_fields: { 
              testField: contains ? `data_${keyword}_${i}` : `data_other_${i}` 
            }
          }));

          const filtered = filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: keyword
          }]);

          // 验证所有应该匹配的记录都在结果中
          const expectedIds = containsKeyword
            .map((contains, i) => contains ? i : -1)
            .filter(id => id >= 0);
          
          const resultIds = filtered.map(item => item.id);
          
          expectedIds.forEach(id => {
            expect(resultIds).toContain(id);
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 7: 筛选结果完整性**
   * **Validates: Requirements 4.5**
   * 
   * *For any* SELECT filter, results should exactly match the filter value
   */
  it('Property 7b: SELECT filter should match exactly', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('ACTIVE', 'INACTIVE', 'PENDING', 'COMPLETED'),
        fc.array(fc.constantFrom('ACTIVE', 'INACTIVE', 'PENDING', 'COMPLETED'), { minLength: 5, maxLength: 20 }),
        (filterValue, values) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { status: v }
          }));

          const filtered = filterByDynamicFields(data, [{
            key: 'status',
            field_type: 'SELECT',
            value: filterValue
          }]);

          // 验证所有结果都精确匹配筛选值
          filtered.forEach(item => {
            expect(item.custom_fields?.status).toBe(filterValue);
          });

          // 验证所有匹配的记录都在结果中
          const expectedCount = values.filter(v => v === filterValue).length;
          expect(filtered.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 7: 筛选结果完整性**
   * **Validates: Requirements 4.5**
   * 
   * *For any* empty filter value, all records should be returned
   */
  it('Property 7c: Empty filter value should return all records', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 1, maxLength: 20 }),
        (values) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          // 空筛选值
          const filtered = filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: ''
          }]);

          expect(filtered.length).toBe(data.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: dynamic-column-enhancement, Property 7: 筛选结果完整性**
   * **Validates: Requirements 4.5**
   * 
   * *For any* dataset, filtering should not mutate original data
   */
  it('Property 7d: Filtering should not mutate original data', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 2, maxLength: 10 }),
        (values) => {
          const data: TestItem[] = values.map((v, i) => ({
            id: i,
            custom_fields: { testField: v }
          }));

          const originalLength = data.length;
          const originalIds = data.map(d => d.id);

          filterByDynamicFields(data, [{
            key: 'testField',
            field_type: 'TEXT',
            value: 'test'
          }]);

          expect(data.length).toBe(originalLength);
          expect(data.map(d => d.id)).toEqual(originalIds);
        }
      ),
      { numRuns: 100 }
    );
  });
});
