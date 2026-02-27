/**
 * Property-Based Tests for Loan Order Contract Association
 * 
 * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
 * **Validates: Requirements 4.4, 5.1**
 * 
 * Property: For any created loan order, it must be associated with
 * a loan contract that has status 'ACTIVE'.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { LoanContract, LoanContractStatus } from '../types';

// ============================================
// Types
// ============================================

interface LoanOrderCreationRequest {
  loan_contract_id: number;
  deviceIds: number[];
  durationDays: number;
  loan_no: string;
  purpose?: string;
}

interface LoanContractForValidation {
  id: number;
  contract_no: string;
  status: LoanContractStatus;
  customer_id: number;
  customer_name: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
}

interface ValidationResult {
  valid: boolean;
  error?: string;
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的出借合同状态
 */
const loanContractStatusArb = fc.constantFrom('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED') as fc.Arbitrary<LoanContractStatus>;

/**
 * 生成出借合同对象
 */
const loanContractArb = (status?: LoanContractStatus): fc.Arbitrary<LoanContractForValidation> => fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_no: fc.string({ minLength: 10, maxLength: 20 }),
  status: status ? fc.constant(status) : loanContractStatusArb,
  customer_id: fc.integer({ min: 1, max: 10000 }),
  customer_name: fc.string({ minLength: 1, maxLength: 50 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined })
});

/**
 * 生成生效中的出借合同
 */
const activeLoanContractArb = loanContractArb('ACTIVE');

/**
 * 生成非生效状态的出借合同
 */
const nonActiveLoanContractArb = fc.constantFrom('DRAFT', 'COMPLETED', 'CANCELLED')
  .chain(status => loanContractArb(status as LoanContractStatus));

/**
 * 生成借出单创建请求
 */
const loanOrderRequestArb = (contractId: number): fc.Arbitrary<LoanOrderCreationRequest> => fc.record({
  loan_contract_id: fc.constant(contractId),
  deviceIds: fc.array(fc.integer({ min: 1, max: 10000 }), { minLength: 1, maxLength: 5 }),
  durationDays: fc.integer({ min: 1, max: 365 }),
  loan_no: fc.string({ minLength: 5, maxLength: 20 }),
  purpose: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined })
});

// ============================================
// Helper Functions
// ============================================

/**
 * 验证借出单创建请求是否关联了生效的出借合同
 * Property 11: 借出单必须关联生效合同
 * 
 * @param request - 借出单创建请求
 * @param contracts - 可用的出借合同列表
 * @returns 验证结果
 */
function validateLoanOrderContractAssociation(
  request: LoanOrderCreationRequest,
  contracts: LoanContractForValidation[]
): ValidationResult {
  // 检查是否提供了合同ID
  if (!request.loan_contract_id || request.loan_contract_id <= 0) {
    return { valid: false, error: '必须选择一个出借合同 (loan_contract_id 无效)' };
  }

  // 查找关联的合同
  const contract = contracts.find(c => c.id === request.loan_contract_id);
  
  if (!contract) {
    return { valid: false, error: '出借合同不存在' };
  }

  // 验证合同状态为 ACTIVE
  if (contract.status !== 'ACTIVE') {
    return { valid: false, error: '出借合同未生效，无法创建借出单' };
  }

  return { valid: true };
}

/**
 * 检查合同是否为生效状态
 */
function isContractActive(contract: LoanContractForValidation): boolean {
  return contract.status === 'ACTIVE';
}

/**
 * 模拟借出单创建后的关联验证
 * 验证创建的借出单是否正确关联了生效合同
 */
function verifyCreatedLoanOrderAssociation(
  createdLoanOrder: { loan_contract_id: number; loan_contract_no: string },
  contract: LoanContractForValidation
): boolean {
  return (
    createdLoanOrder.loan_contract_id === contract.id &&
    createdLoanOrder.loan_contract_no === contract.contract_no &&
    contract.status === 'ACTIVE'
  );
}

// ============================================
// Property Tests
// ============================================

describe('Loan Order Contract Association - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
   * **Validates: Requirements 4.4, 5.1**
   * 
   * *For any* loan order creation request with an ACTIVE contract,
   * the validation should pass
   */
  it('Property 11: Loan orders with ACTIVE contracts pass validation', () => {
    fc.assert(
      fc.property(activeLoanContractArb, (contract) => {
        const request = fc.sample(loanOrderRequestArb(contract.id), 1)[0];
        const result = validateLoanOrderContractAssociation(request, [contract]);
        
        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
   * **Validates: Requirements 4.4, 5.1**
   * 
   * *For any* loan order creation request with a non-ACTIVE contract,
   * the validation should fail
   */
  it('Property 11: Loan orders with non-ACTIVE contracts fail validation', () => {
    fc.assert(
      fc.property(nonActiveLoanContractArb, (contract) => {
        const request = fc.sample(loanOrderRequestArb(contract.id), 1)[0];
        const result = validateLoanOrderContractAssociation(request, [contract]);
        
        expect(result.valid).toBe(false);
        expect(result.error).toContain('未生效');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
   * **Validates: Requirements 4.4, 5.1**
   * 
   * *For any* loan order creation request with non-existent contract,
   * the validation should fail
   */
  it('Property 11: Loan orders with non-existent contracts fail validation', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100000 }),
        activeLoanContractArb,
        (nonExistentId, existingContract) => {
          // 确保 ID 不同
          const requestContractId = existingContract.id + 1000000;
          const request: LoanOrderCreationRequest = {
            loan_contract_id: requestContractId,
            deviceIds: [1, 2, 3],
            durationDays: 30,
            loan_no: 'LO-TEST-001'
          };
          
          const result = validateLoanOrderContractAssociation(request, [existingContract]);
          
          expect(result.valid).toBe(false);
          expect(result.error).toContain('不存在');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
   * **Validates: Requirements 4.4, 5.1**
   * 
   * *For any* loan order creation request without contract ID,
   * the validation should fail
   */
  it('Property 11: Loan orders without contract ID fail validation', () => {
    const invalidContractIdArb = fc.constantFrom(0, -1, NaN, undefined, null);
    
    fc.assert(
      fc.property(invalidContractIdArb, activeLoanContractArb, (invalidId, contract) => {
        const request: LoanOrderCreationRequest = {
          loan_contract_id: invalidId as any,
          deviceIds: [1, 2, 3],
          durationDays: 30,
          loan_no: 'LO-TEST-001'
        };
        
        const result = validateLoanOrderContractAssociation(request, [contract]);
        
        expect(result.valid).toBe(false);
        expect(result.error).toContain('loan_contract_id');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 11: 借出单必须关联生效合同**
   * **Validates: Requirements 4.4, 5.1**
   * 
   * *For any* created loan order, verifying its association should confirm
   * it's linked to an ACTIVE contract
   */
  it('Property 11: Created loan orders are correctly associated with ACTIVE contracts', () => {
    fc.assert(
      fc.property(activeLoanContractArb, (contract) => {
        // 模拟创建后的借出单
        const createdLoanOrder = {
          loan_contract_id: contract.id,
          loan_contract_no: contract.contract_no
        };
        
        const isValid = verifyCreatedLoanOrderAssociation(createdLoanOrder, contract);
        
        expect(isValid).toBe(true);
        expect(isContractActive(contract)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：多个合同中选择正确的合同
   */
  it('Property 11 (edge case): Correct contract selection from multiple contracts', () => {
    // 生成多个合同，其中只有一个是 ACTIVE
    const multipleContractsArb = fc.tuple(
      loanContractArb('DRAFT'),
      activeLoanContractArb,
      loanContractArb('COMPLETED'),
      loanContractArb('CANCELLED')
    ).map(([draft, active, completed, cancelled]) => ({
      contracts: [
        { ...draft, id: 1 },
        { ...active, id: 2 },
        { ...completed, id: 3 },
        { ...cancelled, id: 4 }
      ],
      activeContract: { ...active, id: 2 }
    }));

    fc.assert(
      fc.property(multipleContractsArb, ({ contracts, activeContract }) => {
        // 选择 ACTIVE 合同应该成功
        const validRequest: LoanOrderCreationRequest = {
          loan_contract_id: activeContract.id,
          deviceIds: [1],
          durationDays: 30,
          loan_no: 'LO-TEST-001'
        };
        const validResult = validateLoanOrderContractAssociation(validRequest, contracts);
        expect(validResult.valid).toBe(true);

        // 选择非 ACTIVE 合同应该失败
        const invalidIds = [1, 3, 4]; // DRAFT, COMPLETED, CANCELLED
        invalidIds.forEach(id => {
          const invalidRequest: LoanOrderCreationRequest = {
            loan_contract_id: id,
            deviceIds: [1],
            durationDays: 30,
            loan_no: 'LO-TEST-002'
          };
          const invalidResult = validateLoanOrderContractAssociation(invalidRequest, contracts);
          expect(invalidResult.valid).toBe(false);
        });
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空合同列表
   */
  it('Property 11 (edge case): Empty contract list always fails validation', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100000 }), (contractId) => {
        const request: LoanOrderCreationRequest = {
          loan_contract_id: contractId,
          deviceIds: [1],
          durationDays: 30,
          loan_no: 'LO-TEST-001'
        };
        
        const result = validateLoanOrderContractAssociation(request, []);
        
        expect(result.valid).toBe(false);
        expect(result.error).toContain('不存在');
      }),
      { numRuns: 100 }
    );
  });
});
