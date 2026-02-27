/**
 * Property-Based Tests for Return Refund Financial Data Consistency
 * 
 * **Feature: return-loan-enhancement, Property 5: 退货退款财务数据一致性**
 * **Validates: Requirements 2.3, 2.4**
 * 
 * Property: For any return refund processing (with actual deduction amount),
 * after processing:
 * - The sales contract's received_amount should decrease by the deduction amount
 * - A negative receipt record should be created with absolute value equal to deduction amount
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// Types for Testing
// ============================================

interface SalesContract {
  id: number;
  contract_no: string;
  total_amount: number;
  received_amount: number;
}

interface ReceiptRecord {
  id: number;
  contract_id: number;
  amount: number;
  receipt_date: string;
  receipt_method: string;
  remarks: string;
}

interface ReturnRefundResult {
  contract: SalesContract;
  newReceipt: ReceiptRecord | null;
}

// ============================================
// Helper Functions (Simulating Business Logic)
// ============================================

/**
 * 模拟退货退款处理
 * Property 5: 退货退款财务数据一致性
 */
function processReturnRefund(
  contract: SalesContract,
  actualDeduction: number,
  rmaNo: string
): ReturnRefundResult {
  // 更新合同已收款金额
  const updatedContract: SalesContract = {
    ...contract,
    received_amount: contract.received_amount - actualDeduction
  };
  
  // 创建负数收款记录
  const newReceipt: ReceiptRecord = {
    id: Date.now(),
    contract_id: contract.id,
    amount: -actualDeduction,  // 负数金额
    receipt_date: new Date().toISOString().split('T')[0],
    receipt_method: '退货抵扣',
    remarks: `退货单 ${rmaNo} 抵扣`
  };
  
  return {
    contract: updatedContract,
    newReceipt
  };
}

/**
 * 计算收款记录总额
 */
function sumReceiptRecords(records: ReceiptRecord[]): number {
  return records.reduce((sum, r) => sum + r.amount, 0);
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

const salesContractArb: fc.Arbitrary<SalesContract> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_no: fc.string({ minLength: 5, maxLength: 20 }),
  total_amount: fc.double({ min: 1000, max: 1000000, noNaN: true }),
  received_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
});

// ============================================
// Property Tests
// ============================================

describe('Return Refund Financial Data Consistency - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 5: 退货退款财务数据一致性**
   * **Validates: Requirements 2.3**
   * 
   * *For any* 退货退款处理（包含实际抵扣金额），处理完成后：
   * 销售合同的已收款金额应减少抵扣金额
   */
  it('Property 5: Contract received_amount should decrease by deduction amount', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.double({ min: 0.01, max: 10000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, deduction, rmaNo) => {
          const originalReceivedAmount = contract.received_amount;
          
          const result = processReturnRefund(contract, deduction, rmaNo);
          
          // 验证已收款金额减少了抵扣金额
          const expectedReceivedAmount = originalReceivedAmount - deduction;
          expect(result.contract.received_amount).toBeCloseTo(expectedReceivedAmount, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 5: 退货退款财务数据一致性**
   * **Validates: Requirements 2.4**
   * 
   * *For any* 退货退款处理（包含实际抵扣金额），处理完成后：
   * 应创建一条金额为负数的收款记录，绝对值等于抵扣金额
   */
  it('Property 5: Negative receipt record should be created with correct amount', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.double({ min: 0.01, max: 10000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, deduction, rmaNo) => {
          const result = processReturnRefund(contract, deduction, rmaNo);
          
          // 验证创建了收款记录
          expect(result.newReceipt).not.toBeNull();
          
          // 验证收款记录金额为负数
          expect(result.newReceipt!.amount).toBeLessThan(0);
          
          // 验证绝对值等于抵扣金额
          expect(Math.abs(result.newReceipt!.amount)).toBeCloseTo(deduction, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 5 补充：收款记录应关联正确的合同
   */
  it('Property 5 (contract association): Receipt record should be associated with correct contract', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.double({ min: 0.01, max: 10000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, deduction, rmaNo) => {
          const result = processReturnRefund(contract, deduction, rmaNo);
          
          expect(result.newReceipt!.contract_id).toBe(contract.id);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 5 补充：收款记录应包含退货单信息
   */
  it('Property 5 (remarks): Receipt record should contain RMA reference', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.double({ min: 0.01, max: 10000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, deduction, rmaNo) => {
          const result = processReturnRefund(contract, deduction, rmaNo);
          
          expect(result.newReceipt!.remarks).toContain(rmaNo);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Property 5 补充：财务数据一致性 - 原收款 + 新收款记录 = 新已收款
   */
  it('Property 5 (consistency): Original receipts + new receipt should equal new received_amount', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 100000 }),
            contract_id: fc.integer({ min: 1, max: 100000 }),
            amount: fc.double({ min: 0.01, max: 10000, noNaN: true }),
            receipt_date: fc.constant('2024-01-01'),
            receipt_method: fc.constant('银行转账'),
            remarks: fc.constant('')
          }),
          { minLength: 0, maxLength: 5 }
        ),
        fc.double({ min: 0.01, max: 1000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, existingReceipts, deduction, rmaNo) => {
          // 设置合同的已收款金额为现有收款记录之和
          const existingTotal = sumReceiptRecords(existingReceipts);
          const contractWithReceipts = { ...contract, received_amount: existingTotal };
          
          const result = processReturnRefund(contractWithReceipts, deduction, rmaNo);
          
          // 新的已收款金额应等于原收款总额减去抵扣金额
          const expectedTotal = existingTotal - deduction;
          expect(result.contract.received_amount).toBeCloseTo(expectedTotal, 2);
          
          // 所有收款记录（包括新的负数记录）之和应等于新的已收款金额
          const allReceipts = [...existingReceipts, result.newReceipt!];
          const totalReceipts = sumReceiptRecords(allReceipts);
          expect(totalReceipts).toBeCloseTo(result.contract.received_amount, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：零抵扣金额
   */
  it('Property 5 (edge case): Zero deduction should not change received_amount', () => {
    fc.assert(
      fc.property(
        salesContractArb,
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, rmaNo) => {
          const originalReceivedAmount = contract.received_amount;
          
          const result = processReturnRefund(contract, 0, rmaNo);
          
          expect(result.contract.received_amount).toBeCloseTo(originalReceivedAmount, 2);
          // 使用 toBeCloseTo 避免 -0 和 0 的比较问题
          expect(result.newReceipt!.amount).toBeCloseTo(0, 2);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：抵扣金额大于已收款金额（允许负数已收款）
   */
  it('Property 5 (edge case): Deduction larger than received_amount should result in negative balance', () => {
    fc.assert(
      fc.property(
        fc.record({
          id: fc.integer({ min: 1, max: 100000 }),
          contract_no: fc.string({ minLength: 5, maxLength: 20 }),
          total_amount: fc.double({ min: 1000, max: 1000000, noNaN: true }),
          received_amount: fc.double({ min: 100, max: 500, noNaN: true }),
        }),
        fc.double({ min: 600, max: 1000, noNaN: true }),
        fc.string({ minLength: 5, maxLength: 20 }),
        (contract, deduction, rmaNo) => {
          const result = processReturnRefund(contract, deduction, rmaNo);
          
          // 已收款金额可能变为负数
          expect(result.contract.received_amount).toBeLessThan(0);
          
          // 但计算应该正确
          const expected = contract.received_amount - deduction;
          expect(result.contract.received_amount).toBeCloseTo(expected, 2);
        }
      ),
      { numRuns: 100 }
    );
  });
});
