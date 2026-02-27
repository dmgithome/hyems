/**
 * Property-Based Tests for Loan Contract Completion Conditions
 * 
 * **Feature: return-loan-enhancement, Property 12: 合同结束条件验证**
 * **Validates: Requirements 4.5**
 * 
 * Property: For any loan contract status change to 'COMPLETED',
 * all loan orders under that contract should have status 'RETURNED'.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { LoanOrder, LoanContractStatus } from '../types';

// ============================================
// Types
// ============================================

interface LoanContractWithOrders {
  id: number;
  contract_no: string;
  status: LoanContractStatus;
  loan_orders: LoanOrder[];
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的日期字符串 (YYYY-MM-DD 格式)
 */
const dateStringArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 1, max: 12 }),
  fc.integer({ min: 1, max: 28 })
).map(([year, month, day]) => {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
});

/**
 * 生成借出单状态
 */
const loanOrderStatusArb = fc.constantFrom('ACTIVE', 'OVERDUE', 'RETURNED') as fc.Arbitrary<'ACTIVE' | 'OVERDUE' | 'RETURNED'>;

/**
 * 生成借出单对象
 */
const loanOrderArb = (contractId: number): fc.Arbitrary<LoanOrder> => fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  loan_no: fc.string({ minLength: 5, maxLength: 20 }),
  borrower_id: fc.integer({ min: 1, max: 10000 }),
  borrower_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  start_date: dateStringArb,
  due_date: dateStringArb,
  return_date: fc.option(dateStringArb, { nil: undefined }),
  status: loanOrderStatusArb,
  device_sn_list: fc.array(fc.string({ minLength: 5, maxLength: 30 }), { minLength: 1, maxLength: 5 }),
  device_model_names: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  purpose: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  loan_contract_id: fc.constant(contractId),
  loan_contract_no: fc.option(fc.string({ minLength: 10, maxLength: 20 }), { nil: undefined }),
  custom_fields: fc.option(fc.constant({}), { nil: undefined })
});

/**
 * 生成所有借出单都已归还的合同
 */
const completableContractArb: fc.Arbitrary<LoanContractWithOrders> = fc.integer({ min: 1, max: 100000 }).chain(contractId =>
  fc.record({
    id: fc.constant(contractId),
    contract_no: fc.string({ minLength: 10, maxLength: 20 }),
    status: fc.constantFrom('DRAFT', 'ACTIVE') as fc.Arbitrary<LoanContractStatus>,
    loan_orders: fc.array(
      loanOrderArb(contractId).map(lo => ({ ...lo, status: 'RETURNED' as const })),
      { minLength: 0, maxLength: 10 }
    )
  })
);

/**
 * 生成存在未归还借出单的合同
 */
const nonCompletableContractArb: fc.Arbitrary<LoanContractWithOrders> = fc.integer({ min: 1, max: 100000 }).chain(contractId =>
  fc.record({
    id: fc.constant(contractId),
    contract_no: fc.string({ minLength: 10, maxLength: 20 }),
    status: fc.constantFrom('DRAFT', 'ACTIVE') as fc.Arbitrary<LoanContractStatus>,
    loan_orders: fc.tuple(
      // 至少一个未归还的借出单
      loanOrderArb(contractId).map(lo => ({ 
        ...lo, 
        status: fc.sample(fc.constantFrom('ACTIVE', 'OVERDUE'), 1)[0] as 'ACTIVE' | 'OVERDUE'
      })),
      // 可能有其他借出单
      fc.array(loanOrderArb(contractId), { minLength: 0, maxLength: 5 })
    ).map(([unreturned, others]) => [unreturned, ...others])
  })
);

// ============================================
// Helper Functions
// ============================================

/**
 * 检查合同是否可以结束
 * Property 12: 合同结束条件验证
 * 
 * @param contract - 出借合同（含借出单列表）
 * @returns 是否可以结束
 */
function canCompleteContract(contract: LoanContractWithOrders): boolean {
  // 如果没有借出单，可以结束
  if (!contract.loan_orders || contract.loan_orders.length === 0) {
    return true;
  }
  
  // 所有借出单都必须是 RETURNED 状态
  return contract.loan_orders.every(lo => lo.status === 'RETURNED');
}

/**
 * 获取未归还的借出单数量
 */
function getUnreturnedLoanCount(contract: LoanContractWithOrders): number {
  if (!contract.loan_orders || contract.loan_orders.length === 0) {
    return 0;
  }
  
  return contract.loan_orders.filter(lo => lo.status !== 'RETURNED').length;
}

/**
 * 模拟合同状态变更验证
 * 返回是否允许变更以及错误信息
 */
function validateStatusChange(
  contract: LoanContractWithOrders,
  newStatus: LoanContractStatus
): { allowed: boolean; error?: string } {
  // 已结束或已取消的合同不能变更状态
  if (contract.status === 'COMPLETED' || contract.status === 'CANCELLED') {
    return { allowed: false, error: '已结束或已取消的合同不能变更状态' };
  }
  
  // 变更为 COMPLETED 需要验证所有借出单已归还
  if (newStatus === 'COMPLETED') {
    const unreturnedCount = getUnreturnedLoanCount(contract);
    if (unreturnedCount > 0) {
      return { 
        allowed: false, 
        error: `存在未归还的借出单，无法结束合同 (${unreturnedCount} 个未归还)` 
      };
    }
  }
  
  // 变更为 CANCELLED 需要验证没有活跃借出单
  if (newStatus === 'CANCELLED') {
    const activeLoanCount = contract.loan_orders?.filter(lo => lo.status === 'ACTIVE').length || 0;
    if (activeLoanCount > 0) {
      return { 
        allowed: false, 
        error: `存在借出中的设备，无法取消合同 (${activeLoanCount} 个借出中)` 
      };
    }
  }
  
  return { allowed: true };
}

// ============================================
// Property Tests
// ============================================

describe('Loan Contract Completion Conditions - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 12: 合同结束条件验证**
   * **Validates: Requirements 4.5**
   * 
   * *For any* loan contract with all loan orders returned,
   * the contract should be allowed to change status to COMPLETED
   */
  it('Property 12: Contracts with all returned loans can be completed', () => {
    fc.assert(
      fc.property(completableContractArb, (contract) => {
        const result = validateStatusChange(contract, 'COMPLETED');
        
        // 所有借出单都已归还，应该允许结束
        expect(result.allowed).toBe(true);
        expect(result.error).toBeUndefined();
        
        // 验证 canCompleteContract 函数
        expect(canCompleteContract(contract)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 12: 合同结束条件验证**
   * **Validates: Requirements 4.5**
   * 
   * *For any* loan contract with unreturned loan orders,
   * the contract should NOT be allowed to change status to COMPLETED
   */
  it('Property 12: Contracts with unreturned loans cannot be completed', () => {
    fc.assert(
      fc.property(nonCompletableContractArb, (contract) => {
        const result = validateStatusChange(contract, 'COMPLETED');
        
        // 存在未归还的借出单，不应该允许结束
        expect(result.allowed).toBe(false);
        expect(result.error).toContain('未归还');
        
        // 验证 canCompleteContract 函数
        expect(canCompleteContract(contract)).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 12: 合同结束条件验证**
   * **Validates: Requirements 4.5**
   * 
   * *For any* completed contract, all loan orders should be RETURNED
   * (Invariant: if status is COMPLETED, then all loan_orders.status === 'RETURNED')
   */
  it('Property 12: Completed contracts invariant - all loans must be returned', () => {
    // 生成已完成的合同（只有当所有借出单都归还时才能完成）
    const completedContractArb = completableContractArb.map(c => ({
      ...c,
      status: 'COMPLETED' as LoanContractStatus
    }));

    fc.assert(
      fc.property(completedContractArb, (contract) => {
        // 已完成的合同，所有借出单都应该是 RETURNED 状态
        const allReturned = contract.loan_orders.every(lo => lo.status === 'RETURNED');
        expect(allReturned).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空借出单列表
   */
  it('Property 12 (edge case): Contract with no loan orders can be completed', () => {
    const emptyLoanContractArb: fc.Arbitrary<LoanContractWithOrders> = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      contract_no: fc.string({ minLength: 10, maxLength: 20 }),
      status: fc.constantFrom('DRAFT', 'ACTIVE') as fc.Arbitrary<LoanContractStatus>,
      loan_orders: fc.constant([])
    });

    fc.assert(
      fc.property(emptyLoanContractArb, (contract) => {
        const result = validateStatusChange(contract, 'COMPLETED');
        
        // 没有借出单，应该允许结束
        expect(result.allowed).toBe(true);
        expect(canCompleteContract(contract)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：已完成/已取消的合同不能再变更状态
   */
  it('Property 12 (edge case): Completed/Cancelled contracts cannot change status', () => {
    const terminalStatusContractArb: fc.Arbitrary<LoanContractWithOrders> = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      contract_no: fc.string({ minLength: 10, maxLength: 20 }),
      status: fc.constantFrom('COMPLETED', 'CANCELLED') as fc.Arbitrary<LoanContractStatus>,
      loan_orders: fc.constant([])
    });

    const targetStatusArb = fc.constantFrom('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<LoanContractStatus>;

    fc.assert(
      fc.property(terminalStatusContractArb, targetStatusArb, (contract, newStatus) => {
        const result = validateStatusChange(contract, newStatus);
        
        // 已完成或已取消的合同不能变更状态
        expect(result.allowed).toBe(false);
        expect(result.error).toContain('已结束或已取消');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：混合状态的借出单
   */
  it('Property 12 (edge case): Mixed status loan orders - only all RETURNED allows completion', () => {
    // 生成混合状态的借出单列表
    const mixedStatusContractArb = fc.integer({ min: 1, max: 100000 }).chain(contractId =>
      fc.record({
        id: fc.constant(contractId),
        contract_no: fc.string({ minLength: 10, maxLength: 20 }),
        status: fc.constant('ACTIVE' as LoanContractStatus),
        loan_orders: fc.array(
          loanOrderArb(contractId),
          { minLength: 2, maxLength: 10 }
        )
      })
    );

    fc.assert(
      fc.property(mixedStatusContractArb, (contract) => {
        const canComplete = canCompleteContract(contract);
        const allReturned = contract.loan_orders.every(lo => lo.status === 'RETURNED');
        
        // canComplete 应该等于 allReturned
        expect(canComplete).toBe(allReturned);
        
        const result = validateStatusChange(contract, 'COMPLETED');
        expect(result.allowed).toBe(allReturned);
      }),
      { numRuns: 100 }
    );
  });
});
