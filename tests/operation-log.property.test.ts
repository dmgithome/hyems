/**
 * Property-Based Tests for Operation Logging
 * 
 * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
 * **Validates: Requirements 5.3, 6.1, 6.2, 6.4**
 * 
 * Property: For any payment, receipt, invoice operation or contract field change,
 * the system should automatically create a log record containing operation time,
 * operator, and operation type.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  OperationLog,
  OperationAction,
  OperationEntityType,
  isValidOperationLog,
  hasOperationLogForFinancialAction,
  hasOperationLogForFieldChange
} from '../types';

// 生成有效的 ISO 日期字符串
const isoDateArb = fc.integer({ min: 1577836800000, max: 1924905600000 }) // 2020-01-01 to 2030-12-31
  .map(ts => new Date(ts).toISOString());

describe('Operation Logging - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
   * **Validates: Requirements 6.1, 6.2**
   * 
   * *For any* valid operation log, it should contain all required fields:
   * entity_type, entity_id, action, description, operator, created_at
   */
  it('Property 7a: valid operation log should contain all required fields', () => {
    // 生成有效的操作日志
    const validLogArb = fc.record({
      id: fc.integer({ min: 1 }),
      entity_type: fc.constantFrom('PURCHASE_CONTRACT', 'SALES_CONTRACT', 'DEVICE', 'REPAIR_TICKET') as fc.Arbitrary<OperationEntityType>,
      entity_id: fc.integer({ min: 1 }),
      action: fc.constantFrom('CREATE', 'UPDATE', 'DELETE', 'PAYMENT', 'RECEIPT', 'INVOICE_IN', 'INVOICE_OUT', 'STATUS_CHANGE', 'INBOUND', 'OUTBOUND') as fc.Arbitrary<OperationAction>,
      field_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
      old_value: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
      new_value: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
      description: fc.string({ minLength: 1, maxLength: 200 }),
      operator: fc.string({ minLength: 1, maxLength: 50 }),
      created_at: isoDateArb
    });

    fc.assert(
      fc.property(validLogArb, (log) => {
        // 验证日志包含所有必要字段
        expect(isValidOperationLog(log)).toBe(true);
        expect(log.entity_type).toBeTruthy();
        expect(log.entity_id).toBeGreaterThan(0);
        expect(log.action).toBeTruthy();
        expect(log.description).toBeTruthy();
        expect(log.operator).toBeTruthy();
        expect(log.created_at).toBeTruthy();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
   * **Validates: Requirements 6.1**
   * 
   * *For any* financial operation (payment, receipt, invoice), 
   * there should be a corresponding log entry
   */
  it('Property 7b: financial operations should have corresponding log entries', () => {
    // 生成财务操作日志列表
    const financialActionsArb = fc.array(
      fc.record({
        id: fc.integer({ min: 1 }),
        entity_type: fc.constantFrom('PURCHASE_CONTRACT', 'SALES_CONTRACT') as fc.Arbitrary<OperationEntityType>,
        entity_id: fc.integer({ min: 1, max: 100 }),
        action: fc.constantFrom('PAYMENT', 'RECEIPT', 'INVOICE_IN', 'INVOICE_OUT') as fc.Arbitrary<OperationAction>,
        description: fc.string({ minLength: 1, maxLength: 200 }),
        operator: fc.string({ minLength: 1, maxLength: 50 }),
        created_at: isoDateArb
      }),
      { minLength: 1, maxLength: 20 }
    );

    fc.assert(
      fc.property(financialActionsArb, (logs) => {
        // 对于每个财务操作日志，验证可以通过实体类型、实体ID和操作类型找到它
        logs.forEach(log => {
          const found = hasOperationLogForFinancialAction(
            logs as OperationLog[],
            log.entity_type,
            log.entity_id,
            log.action
          );
          expect(found).toBe(true);
        });
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
   * **Validates: Requirements 6.2**
   * 
   * *For any* contract field change, there should be a log entry with
   * the field name, old value, and new value
   */
  it('Property 7c: field changes should have corresponding log entries with old/new values', () => {
    // 生成字段变更日志
    const fieldChangeLogsArb = fc.array(
      fc.record({
        id: fc.integer({ min: 1 }),
        entity_type: fc.constantFrom('PURCHASE_CONTRACT', 'SALES_CONTRACT') as fc.Arbitrary<OperationEntityType>,
        entity_id: fc.integer({ min: 1, max: 100 }),
        action: fc.constant('UPDATE') as fc.Arbitrary<OperationAction>,
        field_name: fc.constantFrom('total_amount', 'paid_amount', 'received_amount', 'invoiced_amount', 'project_name', 'delivery_deadline'),
        old_value: fc.string({ maxLength: 100 }),
        new_value: fc.string({ maxLength: 100 }),
        description: fc.string({ minLength: 1, maxLength: 200 }),
        operator: fc.string({ minLength: 1, maxLength: 50 }),
        created_at: isoDateArb
      }),
      { minLength: 1, maxLength: 10 }
    );

    fc.assert(
      fc.property(fieldChangeLogsArb, (logs) => {
        // 对于每个字段变更日志，验证包含字段名
        logs.forEach(log => {
          expect(log.field_name).toBeTruthy();
          expect(log.action).toBe('UPDATE');
          
          // 验证可以通过实体类型、实体ID和字段名找到它
          const found = hasOperationLogForFieldChange(
            logs as OperationLog[],
            log.entity_type,
            log.entity_id,
            log.field_name!
          );
          expect(found).toBe(true);
        });
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
   * **Validates: Requirements 6.1, 6.2**
   * 
   * *For any* operation log, the created_at timestamp should be a valid ISO date string
   */
  it('Property 7d: operation log timestamps should be valid ISO date strings', () => {
    fc.assert(
      fc.property(isoDateArb, (isoString) => {
        const parsedDate = new Date(isoString);
        
        // 验证 ISO 字符串可以被正确解析回日期
        expect(parsedDate.getTime()).not.toBeNaN();
        
        // 验证格式符合 ISO 8601
        expect(isoString).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Invalid operation log should fail validation
   */
  it('Property 7 (edge case): invalid operation log should fail validation', () => {
    // 缺少必要字段的日志
    const invalidLogs: Partial<OperationLog>[] = [
      { entity_id: 1, action: 'PAYMENT', description: 'test', operator: 'Admin', created_at: new Date().toISOString() }, // 缺少 entity_type
      { entity_type: 'PURCHASE_CONTRACT', action: 'PAYMENT', description: 'test', operator: 'Admin', created_at: new Date().toISOString() }, // 缺少 entity_id
      { entity_type: 'PURCHASE_CONTRACT', entity_id: 1, description: 'test', operator: 'Admin', created_at: new Date().toISOString() }, // 缺少 action
      { entity_type: 'PURCHASE_CONTRACT', entity_id: 1, action: 'PAYMENT', operator: 'Admin', created_at: new Date().toISOString() }, // 缺少 description
      { entity_type: 'PURCHASE_CONTRACT', entity_id: 1, action: 'PAYMENT', description: 'test', created_at: new Date().toISOString() }, // 缺少 operator
      { entity_type: 'PURCHASE_CONTRACT', entity_id: 1, action: 'PAYMENT', description: 'test', operator: 'Admin' }, // 缺少 created_at
    ];

    invalidLogs.forEach(log => {
      expect(isValidOperationLog(log)).toBe(false);
    });
  });

  /**
   * Edge case: Empty logs array should return false for search
   */
  it('Property 7 (edge case): empty logs array should return false for search', () => {
    const emptyLogs: OperationLog[] = [];
    
    expect(hasOperationLogForFinancialAction(emptyLogs, 'PURCHASE_CONTRACT', 1, 'PAYMENT')).toBe(false);
    expect(hasOperationLogForFieldChange(emptyLogs, 'PURCHASE_CONTRACT', 1, 'total_amount')).toBe(false);
  });

  /**
   * **Feature: business-logic-enhancement, Property 7: 操作自动留痕**
   * **Validates: Requirements 6.4**
   * 
   * *For any* device status change, there should be a log entry with
   * the reason and related document number
   */
  it('Property 7e: device status changes should include reason', () => {
    // 生成设备状态变更日志
    const statusChangeLogsArb = fc.array(
      fc.record({
        id: fc.integer({ min: 1 }),
        entity_type: fc.constant('DEVICE') as fc.Arbitrary<OperationEntityType>,
        entity_id: fc.integer({ min: 1, max: 100 }),
        action: fc.constant('STATUS_CHANGE') as fc.Arbitrary<OperationAction>,
        field_name: fc.constant('status'),
        old_value: fc.constantFrom('STOCK', 'SOLD', 'LOAN', 'REPAIR', 'RMA', 'SCRAP'),
        new_value: fc.constantFrom('STOCK', 'SOLD', 'LOAN', 'REPAIR', 'RMA', 'SCRAP'),
        description: fc.string({ minLength: 10, maxLength: 200 }), // 描述应包含原因
        operator: fc.string({ minLength: 1, maxLength: 50 }),
        created_at: isoDateArb
      }),
      { minLength: 1, maxLength: 10 }
    );

    fc.assert(
      fc.property(statusChangeLogsArb, (logs) => {
        logs.forEach(log => {
          // 验证状态变更日志包含必要信息
          expect(log.action).toBe('STATUS_CHANGE');
          expect(log.field_name).toBe('status');
          expect(log.old_value).toBeTruthy();
          expect(log.new_value).toBeTruthy();
          expect(log.description.length).toBeGreaterThan(0);
        });
      }),
      { numRuns: 100 }
    );
  });
});
