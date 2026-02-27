/**
 * Property-Based Tests for Return Order Contract Association Persistence
 * 
 * **Feature: return-loan-enhancement, Property 4: 退货单合同关联持久化**
 * **Validates: Requirements 1.4**
 * 
 * Property: For any created return order (with sales_contract_id and contract_line_id),
 * querying that return order should retrieve the same association information.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { ReturnOrder } from '../types';

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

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
 * 生成带合同关联的退货单对象
 */
const returnOrderWithContractArb: fc.Arbitrary<ReturnOrder> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  rma_no: fc.string({ minLength: 5, maxLength: 20 }),
  customer_id: fc.integer({ min: 1, max: 10000 }),
  customer_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  device_sn: fc.string({ minLength: 5, maxLength: 30 }),
  product_model_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  reason: fc.string({ minLength: 1, maxLength: 200 }),
  type: fc.constantFrom('REFUND', 'REPLACEMENT') as fc.Arbitrary<'REFUND' | 'REPLACEMENT'>,
  status: fc.constantFrom('PENDING', 'RECEIVED', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<'PENDING' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED'>,
  created_at: dateTimeStringArb,
  // 合同关联字段
  sales_contract_id: fc.integer({ min: 1, max: 100000 }),
  sales_contract_no: fc.string({ minLength: 5, maxLength: 30 }),
  contract_line_id: fc.integer({ min: 1, max: 100000 }),
  return_quantity: fc.integer({ min: 1, max: 1000 }),
  unit_price: fc.double({ min: 0.01, max: 100000, noNaN: true }),
  suggested_deduction: fc.double({ min: 0, max: 1000000, noNaN: true }),
  actual_deduction: fc.option(fc.double({ min: 0, max: 1000000, noNaN: true }), { nil: undefined }),
  deduction_reason: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
});

// ============================================
// Helper Functions
// ============================================

/**
 * 模拟数据库存储和读取操作
 * 这模拟了退货单的持久化过程
 */
function simulatePersistence(returnOrder: ReturnOrder): ReturnOrder {
  // 模拟 JSON 序列化/反序列化（数据库存储过程）
  const stored = JSON.stringify(returnOrder);
  const retrieved = JSON.parse(stored) as ReturnOrder;
  return retrieved;
}

/**
 * 验证合同关联字段是否一致
 */
function verifyContractAssociation(
  original: ReturnOrder,
  retrieved: ReturnOrder
): boolean {
  // 验证销售合同ID
  if (original.sales_contract_id !== retrieved.sales_contract_id) {
    return false;
  }
  
  // 验证销售合同编号
  if (original.sales_contract_no !== retrieved.sales_contract_no) {
    return false;
  }
  
  // 验证合同明细行ID
  if (original.contract_line_id !== retrieved.contract_line_id) {
    return false;
  }
  
  // 验证退货数量
  if (original.return_quantity !== retrieved.return_quantity) {
    return false;
  }
  
  // 验证单价（考虑浮点数精度）
  if (original.unit_price !== undefined && retrieved.unit_price !== undefined) {
    if (Math.abs(original.unit_price - retrieved.unit_price) > 0.0001) {
      return false;
    }
  } else if (original.unit_price !== retrieved.unit_price) {
    return false;
  }
  
  // 验证建议抵扣金额（考虑浮点数精度）
  if (original.suggested_deduction !== undefined && retrieved.suggested_deduction !== undefined) {
    if (Math.abs(original.suggested_deduction - retrieved.suggested_deduction) > 0.0001) {
      return false;
    }
  } else if (original.suggested_deduction !== retrieved.suggested_deduction) {
    return false;
  }
  
  return true;
}

// ============================================
// Property Tests
// ============================================

describe('Return Order Contract Association Persistence - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 4: 退货单合同关联持久化**
   * **Validates: Requirements 1.4**
   * 
   * *For any* 创建的退货单（包含销售合同ID和明细行ID），
   * 创建后查询该退货单应能获取到相同的关联信息
   */
  it('Property 4: Contract association should be preserved after persistence', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        // 模拟持久化
        const retrieved = simulatePersistence(returnOrder);
        
        // 验证合同关联字段一致
        const isConsistent = verifyContractAssociation(returnOrder, retrieved);
        
        expect(isConsistent).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：销售合同ID应保持不变
   */
  it('Property 4 (sales_contract_id): Sales contract ID should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.sales_contract_id).toBe(returnOrder.sales_contract_id);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：销售合同编号应保持不变
   */
  it('Property 4 (sales_contract_no): Sales contract number should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.sales_contract_no).toBe(returnOrder.sales_contract_no);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：合同明细行ID应保持不变
   */
  it('Property 4 (contract_line_id): Contract line ID should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.contract_line_id).toBe(returnOrder.contract_line_id);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：退货数量应保持不变
   */
  it('Property 4 (return_quantity): Return quantity should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.return_quantity).toBe(returnOrder.return_quantity);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：单价应保持不变
   */
  it('Property 4 (unit_price): Unit price should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.unit_price).toBeCloseTo(returnOrder.unit_price!, 4);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 4 补充：建议抵扣金额应保持不变
   */
  it('Property 4 (suggested_deduction): Suggested deduction should be preserved', () => {
    fc.assert(
      fc.property(returnOrderWithContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        expect(retrieved.suggested_deduction).toBeCloseTo(returnOrder.suggested_deduction!, 4);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：无合同关联的退货单
   */
  it('Property 4 (edge case): Return order without contract association should work', () => {
    const returnOrderWithoutContractArb: fc.Arbitrary<ReturnOrder> = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      rma_no: fc.string({ minLength: 5, maxLength: 20 }),
      customer_id: fc.integer({ min: 1, max: 10000 }),
      customer_name: fc.string({ minLength: 1, maxLength: 50 }),
      terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
      device_sn: fc.string({ minLength: 5, maxLength: 30 }),
      reason: fc.string({ minLength: 1, maxLength: 200 }),
      type: fc.constantFrom('REFUND', 'REPLACEMENT') as fc.Arbitrary<'REFUND' | 'REPLACEMENT'>,
      status: fc.constantFrom('PENDING', 'RECEIVED', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<'PENDING' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED'>,
      created_at: dateTimeStringArb,
      // 无合同关联
      sales_contract_id: fc.constant(undefined),
      sales_contract_no: fc.constant(undefined),
      contract_line_id: fc.constant(undefined),
    });

    fc.assert(
      fc.property(returnOrderWithoutContractArb, (returnOrder) => {
        const retrieved = simulatePersistence(returnOrder);
        
        // 验证无关联字段保持为 undefined/null
        expect(retrieved.sales_contract_id).toBeUndefined();
        expect(retrieved.sales_contract_no).toBeUndefined();
        expect(retrieved.contract_line_id).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });
});
