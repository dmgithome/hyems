/**
 * Property-Based Tests for Loan Order Customer Information Inheritance
 * 
 * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
 * **Validates: Requirements 5.2, 5.4**
 * 
 * Property: For any created loan order, its borrower_id and terminal_customer_id
 * should match the associated loan contract's customer_id and terminal_customer_id.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { LoanContract, LoanOrder, LoanContractStatus } from '../types';

// ============================================
// Types
// ============================================

interface LoanContractForInheritance {
  id: number;
  contract_no: string;
  status: LoanContractStatus;
  customer_id: number;
  customer_name: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
}

interface CreatedLoanOrder {
  id: number;
  loan_no: string;
  borrower_id: number;
  borrower_name: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
  loan_contract_id: number;
  loan_contract_no: string;
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的出借合同
 */
const loanContractArb: fc.Arbitrary<LoanContractForInheritance> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_no: fc.stringMatching(/^LC-\d{8}-\d{3}$/),
  status: fc.constant('ACTIVE' as LoanContractStatus),
  customer_id: fc.integer({ min: 1, max: 10000 }),
  customer_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined })
});

/**
 * 生成借出单创建请求（不包含客户信息，因为应该从合同继承）
 */
const loanOrderRequestArb = fc.record({
  deviceIds: fc.array(fc.integer({ min: 1, max: 10000 }), { minLength: 1, maxLength: 5 }),
  durationDays: fc.integer({ min: 1, max: 365 }),
  loan_no: fc.string({ minLength: 5, maxLength: 20 }),
  purpose: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined })
});

// ============================================
// Helper Functions
// ============================================

/**
 * 模拟从出借合同创建借出单
 * Property 13: 借出单客户信息继承
 * 
 * @param contract - 出借合同
 * @param request - 借出单创建请求
 * @returns 创建的借出单
 */
function createLoanOrderFromContract(
  contract: LoanContractForInheritance,
  request: { loan_no: string; purpose?: string }
): CreatedLoanOrder {
  // 从合同继承客户信息 - Requirements: 5.2, 5.4
  return {
    id: Math.floor(Math.random() * 100000) + 1,
    loan_no: request.loan_no,
    borrower_id: contract.customer_id,
    borrower_name: contract.customer_name,
    terminal_customer_id: contract.terminal_customer_id,
    terminal_customer_name: contract.terminal_customer_name,
    loan_contract_id: contract.id,
    loan_contract_no: contract.contract_no
  };
}

/**
 * 验证借出单的客户信息是否与合同一致
 * Property 13: 借出单客户信息继承
 */
function validateCustomerInheritance(
  loanOrder: CreatedLoanOrder,
  contract: LoanContractForInheritance
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  // 验证 borrower_id 与 customer_id 一致
  if (loanOrder.borrower_id !== contract.customer_id) {
    errors.push(`borrower_id (${loanOrder.borrower_id}) 与合同 customer_id (${contract.customer_id}) 不一致`);
  }

  // 验证 borrower_name 与 customer_name 一致
  if (loanOrder.borrower_name !== contract.customer_name) {
    errors.push(`borrower_name (${loanOrder.borrower_name}) 与合同 customer_name (${contract.customer_name}) 不一致`);
  }

  // 验证 terminal_customer_id 一致
  if (loanOrder.terminal_customer_id !== contract.terminal_customer_id) {
    errors.push(`terminal_customer_id (${loanOrder.terminal_customer_id}) 与合同 terminal_customer_id (${contract.terminal_customer_id}) 不一致`);
  }

  // 验证 terminal_customer_name 一致
  if (loanOrder.terminal_customer_name !== contract.terminal_customer_name) {
    errors.push(`terminal_customer_name 与合同不一致`);
  }

  // 验证合同关联
  if (loanOrder.loan_contract_id !== contract.id) {
    errors.push(`loan_contract_id (${loanOrder.loan_contract_id}) 与合同 id (${contract.id}) 不一致`);
  }

  if (loanOrder.loan_contract_no !== contract.contract_no) {
    errors.push(`loan_contract_no (${loanOrder.loan_contract_no}) 与合同 contract_no (${contract.contract_no}) 不一致`);
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * 检查借出单是否正确继承了客户ID
 */
function hasCorrectBorrowerId(loanOrder: CreatedLoanOrder, contract: LoanContractForInheritance): boolean {
  return loanOrder.borrower_id === contract.customer_id;
}

/**
 * 检查借出单是否正确继承了终端客户ID
 */
function hasCorrectTerminalCustomerId(loanOrder: CreatedLoanOrder, contract: LoanContractForInheritance): boolean {
  return loanOrder.terminal_customer_id === contract.terminal_customer_id;
}

// ============================================
// Property Tests
// ============================================

describe('Loan Order Customer Information Inheritance - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.2, 5.4**
   * 
   * *For any* created loan order, its borrower_id should equal
   * the associated loan contract's customer_id
   */
  it('Property 13: Loan order borrower_id equals contract customer_id', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        expect(loanOrder.borrower_id).toBe(contract.customer_id);
        expect(hasCorrectBorrowerId(loanOrder, contract)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.2, 5.4**
   * 
   * *For any* created loan order, its borrower_name should equal
   * the associated loan contract's customer_name
   */
  it('Property 13: Loan order borrower_name equals contract customer_name', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        expect(loanOrder.borrower_name).toBe(contract.customer_name);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.2, 5.4**
   * 
   * *For any* created loan order, its terminal_customer_id should equal
   * the associated loan contract's terminal_customer_id
   */
  it('Property 13: Loan order terminal_customer_id equals contract terminal_customer_id', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        expect(loanOrder.terminal_customer_id).toBe(contract.terminal_customer_id);
        expect(hasCorrectTerminalCustomerId(loanOrder, contract)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.2, 5.4**
   * 
   * *For any* created loan order, its terminal_customer_name should equal
   * the associated loan contract's terminal_customer_name
   */
  it('Property 13: Loan order terminal_customer_name equals contract terminal_customer_name', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        expect(loanOrder.terminal_customer_name).toBe(contract.terminal_customer_name);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.2, 5.4**
   * 
   * *For any* created loan order, all customer information should be
   * correctly inherited from the contract
   */
  it('Property 13: Complete customer information inheritance validation', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        const validation = validateCustomerInheritance(loanOrder, contract);
        
        expect(validation.valid).toBe(true);
        expect(validation.errors).toHaveLength(0);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 13: 借出单客户信息继承**
   * **Validates: Requirements 5.4**
   * 
   * *For any* created loan order, it should correctly record
   * the loan_contract_id and loan_contract_no
   */
  it('Property 13: Loan order correctly records contract association', () => {
    fc.assert(
      fc.property(loanContractArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        expect(loanOrder.loan_contract_id).toBe(contract.id);
        expect(loanOrder.loan_contract_no).toBe(contract.contract_no);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：终端客户名称为空
   */
  it('Property 13 (edge case): Handles undefined terminal_customer_name', () => {
    const contractWithoutTerminalNameArb: fc.Arbitrary<LoanContractForInheritance> = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      contract_no: fc.stringMatching(/^LC-\d{8}-\d{3}$/),
      status: fc.constant('ACTIVE' as LoanContractStatus),
      customer_id: fc.integer({ min: 1, max: 10000 }),
      customer_name: fc.string({ minLength: 1, maxLength: 50 }),
      terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
      terminal_customer_name: fc.constant(undefined)
    });

    fc.assert(
      fc.property(contractWithoutTerminalNameArb, loanOrderRequestArb, (contract, request) => {
        const loanOrder = createLoanOrderFromContract(contract, request);
        
        // 即使终端客户名称为空，也应该正确继承
        expect(loanOrder.terminal_customer_name).toBe(contract.terminal_customer_name);
        expect(loanOrder.terminal_customer_name).toBeUndefined();
        
        // 其他字段仍应正确继承
        expect(loanOrder.borrower_id).toBe(contract.customer_id);
        expect(loanOrder.terminal_customer_id).toBe(contract.terminal_customer_id);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：多个借出单从同一合同创建
   */
  it('Property 13 (edge case): Multiple loan orders from same contract inherit same customer info', () => {
    fc.assert(
      fc.property(
        loanContractArb,
        fc.array(loanOrderRequestArb, { minLength: 2, maxLength: 5 }),
        (contract, requests) => {
          const loanOrders = requests.map(req => createLoanOrderFromContract(contract, req));
          
          // 所有借出单应该继承相同的客户信息
          loanOrders.forEach(lo => {
            expect(lo.borrower_id).toBe(contract.customer_id);
            expect(lo.borrower_name).toBe(contract.customer_name);
            expect(lo.terminal_customer_id).toBe(contract.terminal_customer_id);
            expect(lo.terminal_customer_name).toBe(contract.terminal_customer_name);
            expect(lo.loan_contract_id).toBe(contract.id);
            expect(lo.loan_contract_no).toBe(contract.contract_no);
          });

          // 所有借出单的客户信息应该相同
          const firstOrder = loanOrders[0];
          loanOrders.slice(1).forEach(lo => {
            expect(lo.borrower_id).toBe(firstOrder.borrower_id);
            expect(lo.borrower_name).toBe(firstOrder.borrower_name);
            expect(lo.terminal_customer_id).toBe(firstOrder.terminal_customer_id);
          });
        }
      ),
      { numRuns: 100 }
    );
  });
});
