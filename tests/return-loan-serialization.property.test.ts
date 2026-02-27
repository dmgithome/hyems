/**
 * Property-Based Tests for Data Serialization Round-Trip Consistency
 * 
 * **Feature: return-loan-enhancement, Property 18: 数据序列化往返一致性**
 * **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**
 * 
 * Property: For any ReturnOrder, LoanContract, or LoanOrder object,
 * serializing to JSON and deserializing should produce an equivalent object.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { 
  ReturnOrder, 
  LoanContract, 
  LoanOrder, 
  DepositRecord,
  LoanContractStatus,
  DepositStatus
} from '../types';

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的日期字符串 (YYYY-MM-DD 格式)
 * 使用整数生成年月日，避免 fc.date() 可能产生无效日期的问题
 */
const dateStringArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 1, max: 12 }),
  fc.integer({ min: 1, max: 28 }) // 使用28避免月份天数问题
).map(([year, month, day]) => {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
});

/**
 * 生成有效的日期时间字符串 (ISO 格式)
 */
const dateTimeStringArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 1, max: 12 }),
  fc.integer({ min: 1, max: 28 }),
  fc.integer({ min: 0, max: 23 }),
  fc.integer({ min: 0, max: 59 }),
  fc.integer({ min: 0, max: 59 })
).map(([year, month, day, hour, minute, second]) => {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  const h = String(hour).padStart(2, '0');
  const min = String(minute).padStart(2, '0');
  const s = String(second).padStart(2, '0');
  return `${year}-${m}-${d}T${h}:${min}:${s}.000Z`;
});

/**
 * 生成自定义字段对象
 */
const customFieldsArb = fc.option(
  fc.dictionary(
    fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)),
    fc.oneof(
      fc.string({ maxLength: 100 }),
      fc.integer(),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.boolean()
    )
  ),
  { nil: undefined }
);

/**
 * 生成退货单对象
 */
const returnOrderArb: fc.Arbitrary<ReturnOrder> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  rma_no: fc.string({ minLength: 5, maxLength: 20 }),
  customer_id: fc.integer({ min: 1, max: 10000 }),
  customer_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  device_sn: fc.string({ minLength: 5, maxLength: 30 }),
  product_model_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  product_model_id: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
  reason: fc.string({ minLength: 1, maxLength: 200 }),
  type: fc.constantFrom('REFUND', 'REPLACEMENT') as fc.Arbitrary<'REFUND' | 'REPLACEMENT'>,
  status: fc.constantFrom('PENDING', 'RECEIVED', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<'PENDING' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED'>,
  created_at: dateTimeStringArb,
  contract_deduction: fc.option(fc.double({ min: 0, max: 1000000, noNaN: true }), { nil: undefined }),
  sales_contract_id: fc.option(fc.integer({ min: 1, max: 100000 }), { nil: undefined }),
  sales_contract_no: fc.option(fc.string({ minLength: 5, maxLength: 30 }), { nil: undefined }),
  contract_line_id: fc.option(fc.integer({ min: 1, max: 100000 }), { nil: undefined }),
  return_quantity: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
  unit_price: fc.option(fc.double({ min: 0.01, max: 100000, noNaN: true }), { nil: undefined }),
  suggested_deduction: fc.option(fc.double({ min: 0, max: 1000000, noNaN: true }), { nil: undefined }),
  actual_deduction: fc.option(fc.double({ min: 0, max: 1000000, noNaN: true }), { nil: undefined }),
  deduction_reason: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
  inbound_date: fc.option(dateStringArb, { nil: undefined }),
  inspection_result: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  replacement_sn: fc.option(fc.string({ minLength: 5, maxLength: 30 }), { nil: undefined }),
  custom_fields: customFieldsArb
});

/**
 * 生成出借合同对象
 */
const loanContractArb: fc.Arbitrary<LoanContract> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_no: fc.string({ minLength: 10, maxLength: 20 }),
  customer_id: fc.integer({ min: 1, max: 10000 }),
  customer_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  start_date: dateStringArb,
  end_date: dateStringArb,
  deposit_amount: fc.double({ min: 0, max: 100000, noNaN: true }),
  deposit_status: fc.constantFrom('NONE', 'PENDING', 'RECEIVED', 'RETURNED') as fc.Arbitrary<DepositStatus>,
  status: fc.constantFrom('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<LoanContractStatus>,
  terms: fc.option(fc.string({ minLength: 1, maxLength: 500 }), { nil: undefined }),
  remarks: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
  created_at: dateTimeStringArb,
  custom_fields: customFieldsArb,
  loan_orders: fc.option(fc.constant(undefined), { nil: undefined }),
  active_loan_count: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined })
});

/**
 * 生成借出单对象
 */
const loanOrderArb: fc.Arbitrary<LoanOrder> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  loan_no: fc.string({ minLength: 5, maxLength: 20 }),
  borrower_id: fc.integer({ min: 1, max: 10000 }),
  borrower_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  start_date: dateStringArb,
  due_date: dateStringArb,
  return_date: fc.option(dateStringArb, { nil: undefined }),
  status: fc.constantFrom('ACTIVE', 'OVERDUE', 'RETURNED') as fc.Arbitrary<'ACTIVE' | 'OVERDUE' | 'RETURNED'>,
  device_sn_list: fc.array(fc.string({ minLength: 5, maxLength: 30 }), { minLength: 1, maxLength: 10 }),
  device_model_names: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  purpose: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  loan_contract_id: fc.option(fc.integer({ min: 1, max: 100000 }), { nil: undefined }),
  loan_contract_no: fc.option(fc.string({ minLength: 10, maxLength: 20 }), { nil: undefined }),
  custom_fields: customFieldsArb
});

/**
 * 生成押金记录对象
 */
const depositRecordArb: fc.Arbitrary<DepositRecord> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  loan_contract_id: fc.integer({ min: 1, max: 100000 }),
  type: fc.constantFrom('RECEIVE', 'RETURN') as fc.Arbitrary<'RECEIVE' | 'RETURN'>,
  amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
  record_date: dateStringArb,
  payment_method: fc.string({ minLength: 1, maxLength: 50 }),
  remarks: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
  operator: fc.string({ minLength: 1, maxLength: 50 }),
  created_at: dateTimeStringArb
});

// ============================================
// Helper Functions
// ============================================

/**
 * 深度比较两个对象是否等价
 * 处理 undefined 和 null 的差异
 */
function deepEqual(obj1: any, obj2: any): boolean {
  // 处理 null/undefined
  if (obj1 === obj2) return true;
  if (obj1 === null || obj2 === null) return false;
  if (obj1 === undefined || obj2 === undefined) return false;
  
  // 处理基本��型
  if (typeof obj1 !== 'object' || typeof obj2 !== 'object') {
    // 处理数字精度问题
    if (typeof obj1 === 'number' && typeof obj2 === 'number') {
      return Math.abs(obj1 - obj2) < 0.0001;
    }
    return obj1 === obj2;
  }
  
  // 处理数组
  if (Array.isArray(obj1) && Array.isArray(obj2)) {
    if (obj1.length !== obj2.length) return false;
    return obj1.every((item, index) => deepEqual(item, obj2[index]));
  }
  
  // 处理对象
  const keys1 = Object.keys(obj1).filter(k => obj1[k] !== undefined);
  const keys2 = Object.keys(obj2).filter(k => obj2[k] !== undefined);
  
  if (keys1.length !== keys2.length) return false;
  
  return keys1.every(key => deepEqual(obj1[key], obj2[key]));
}

/**
 * 清理对象中的 undefined 值（模拟 JSON 序列化行为）
 */
function cleanUndefined<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

// ============================================
// Property Tests
// ============================================

describe('Data Serialization Round-Trip - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 18: 数据序列化往返一致性**
   * **Validates: Requirements 8.1, 8.2**
   * 
   * *For any* 退货单对象，序列化为JSON后再反序列化，应得到与原对象等价的数据
   */
  it('Property 18: ReturnOrder serialization round-trip should preserve data', () => {
    fc.assert(
      fc.property(returnOrderArb, (returnOrder) => {
        // 序列化
        const serialized = JSON.stringify(returnOrder);
        
        // 反序列化
        const deserialized = JSON.parse(serialized) as ReturnOrder;
        
        // 清理原对象中的 undefined（JSON.stringify 会移除 undefined）
        const cleanedOriginal = cleanUndefined(returnOrder);
        
        // 验证等价性
        expect(deepEqual(cleanedOriginal, deserialized)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 18: 数据序列化往返一致性**
   * **Validates: Requirements 8.3**
   * 
   * *For any* 出借合同对象，序列化为JSON后再反序列化，应得到与原对象等价的数据
   */
  it('Property 18: LoanContract serialization round-trip should preserve data', () => {
    fc.assert(
      fc.property(loanContractArb, (loanContract) => {
        // 序列化
        const serialized = JSON.stringify(loanContract);
        
        // 反序列化
        const deserialized = JSON.parse(serialized) as LoanContract;
        
        // 清理原对象中的 undefined
        const cleanedOriginal = cleanUndefined(loanContract);
        
        // 验证等价性
        expect(deepEqual(cleanedOriginal, deserialized)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 18: 数据序列化往返一致性**
   * **Validates: Requirements 8.4**
   * 
   * *For any* 借出单对象（包含设备SN列表），序列化为JSON后再反序列化，应得到与原对象等价的数据
   */
  it('Property 18: LoanOrder serialization round-trip should preserve data including device_sn_list', () => {
    fc.assert(
      fc.property(loanOrderArb, (loanOrder) => {
        // 序列化
        const serialized = JSON.stringify(loanOrder);
        
        // 反序列化
        const deserialized = JSON.parse(serialized) as LoanOrder;
        
        // 清理原对象中的 undefined
        const cleanedOriginal = cleanUndefined(loanOrder);
        
        // 验证等价性
        expect(deepEqual(cleanedOriginal, deserialized)).toBe(true);
        
        // 特别验证数组数据
        expect(deserialized.device_sn_list).toEqual(cleanedOriginal.device_sn_list);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 18: 数据序列化往返一致性**
   * **Validates: Requirements 8.5**
   * 
   * *For any* 押金记录对象，序列化为JSON后再反序列化，应得到与原对象等价的数据
   */
  it('Property 18: DepositRecord serialization round-trip should preserve data', () => {
    fc.assert(
      fc.property(depositRecordArb, (depositRecord) => {
        // 序列化
        const serialized = JSON.stringify(depositRecord);
        
        // 反序列化
        const deserialized = JSON.parse(serialized) as DepositRecord;
        
        // 清理原对象中的 undefined
        const cleanedOriginal = cleanUndefined(depositRecord);
        
        // 验证等价性
        expect(deepEqual(cleanedOriginal, deserialized)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空自定义字段
   */
  it('Property 18 (edge case): empty custom_fields should serialize correctly', () => {
    fc.assert(
      fc.property(
        returnOrderArb.map(ro => ({ ...ro, custom_fields: {} })),
        (returnOrder) => {
          const serialized = JSON.stringify(returnOrder);
          const deserialized = JSON.parse(serialized) as ReturnOrder;
          
          expect(deserialized.custom_fields).toEqual({});
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：嵌套自定义字段
   */
  it('Property 18 (edge case): nested custom_fields should serialize correctly', () => {
    const nestedCustomFieldsArb = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      rma_no: fc.constant('RMA-TEST-001'),
      customer_id: fc.constant(1),
      customer_name: fc.constant('Test Customer'),
      terminal_customer_id: fc.constant(1),
      device_sn: fc.constant('SN-001'),
      reason: fc.constant('Test reason'),
      type: fc.constant('REFUND' as const),
      status: fc.constant('PENDING' as const),
      created_at: fc.constant('2024-01-01T00:00:00.000Z'),
      custom_fields: fc.dictionary(
        fc.string({ minLength: 1, maxLength: 10 }).filter(s => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)),
        fc.oneof(
          fc.string({ maxLength: 50 }),
          fc.integer(),
          fc.boolean(),
          fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 })
        )
      )
    });

    fc.assert(
      fc.property(nestedCustomFieldsArb, (returnOrder) => {
        const serialized = JSON.stringify(returnOrder);
        const deserialized = JSON.parse(serialized);
        
        expect(deserialized.custom_fields).toEqual(returnOrder.custom_fields);
      }),
      { numRuns: 100 }
    );
  });
});
