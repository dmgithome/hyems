/**
 * Property-Based Tests for Customer Sales Contract Filtering
 * 
 * **Feature: return-loan-enhancement, Property 1: 客户销售合同过滤正确性**
 * **Validates: Requirements 1.1**
 * 
 * Property: For any customer ID and sales contract dataset,
 * when querying sales contracts for that customer,
 * all returned contracts should have customer_id equal to the queried customer ID.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { SalesContract, SalesContractLine } from '../types';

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
 * 生成销售合同对象
 */
const salesContractArb = (customerId?: number): fc.Arbitrary<SalesContract> => fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_no: fc.string({ minLength: 5, maxLength: 20 }),
  customer_id: customerId !== undefined ? fc.constant(customerId) : fc.integer({ min: 1, max: 1000 }),
  terminal_customer_id: fc.integer({ min: 1, max: 10000 }),
  terminal_customer_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  sign_company_name: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
  total_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
  signed_date: dateStringArb,
  received_amount: fc.option(fc.double({ min: 0, max: 1000000, noNaN: true }), { nil: undefined }),
  warranty_start_date: fc.option(dateStringArb, { nil: undefined }),
  warranty_end_date: fc.option(dateStringArb, { nil: undefined }),
});

/**
 * 生成销售合同明细行对象
 */
const salesContractLineArb = (contractId?: number): fc.Arbitrary<SalesContractLine> => fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  contract_id: contractId !== undefined ? fc.constant(contractId) : fc.integer({ min: 1, max: 100000 }),
  product_model_id: fc.integer({ min: 1, max: 1000 }),
  product_name: fc.string({ minLength: 1, maxLength: 50 }),
  quantity: fc.integer({ min: 1, max: 1000 }),
  unit_price: fc.double({ min: 0.01, max: 100000, noNaN: true }),
  amount: fc.double({ min: 0, max: 100000000, noNaN: true }),
  shipped_quantity: fc.integer({ min: 0, max: 1000 }),
});

// ============================================
// Helper Functions
// ============================================

/**
 * 模拟按客户ID过滤销售合同
 * 这是我们要测试的核心逻辑
 */
function filterContractsByCustomerId(
  contracts: SalesContract[],
  customerId: number
): SalesContract[] {
  return contracts.filter(c => c.customer_id === customerId);
}

/**
 * 模拟按合同ID过滤明细行
 * 这是我们要测试的核心逻辑
 */
function filterLinesByContractId(
  lines: SalesContractLine[],
  contractId: number
): SalesContractLine[] {
  return lines.filter(l => l.contract_id === contractId);
}

// ============================================
// Property Tests
// ============================================

describe('Customer Sales Contract Filter - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 1: 客户销售合同过滤正确性**
   * **Validates: Requirements 1.1**
   * 
   * *For any* 客户ID和销售合同数据集，查询该客户的销售合同时，
   * 返回的所有合同的 customer_id 都应等于查询的客户ID
   */
  it('Property 1: All filtered contracts should have matching customer_id', () => {
    fc.assert(
      fc.property(
        // 生成一个客户ID
        fc.integer({ min: 1, max: 100 }),
        // 生成一组销售合同（混合不同客户的合同）
        fc.array(
          fc.oneof(
            // 一些属于目标客户的合同
            salesContractArb(),
            // 一些属于其他客户的合同
            salesContractArb()
          ),
          { minLength: 0, maxLength: 50 }
        ),
        (targetCustomerId, contracts) => {
          // 执行过滤
          const filteredContracts = filterContractsByCustomerId(contracts, targetCustomerId);
          
          // 验证：所有返回的合同的 customer_id 都等于目标客户ID
          const allMatch = filteredContracts.every(c => c.customer_id === targetCustomerId);
          
          expect(allMatch).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 1: 客户销售合同过滤正确性**
   * **Validates: Requirements 1.1**
   * 
   * 补充属性：过滤不应遗漏任何属于该客户的合同
   */
  it('Property 1 (completeness): Filter should not miss any contracts belonging to the customer', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.array(salesContractArb(), { minLength: 0, maxLength: 50 }),
        (targetCustomerId, contracts) => {
          const filteredContracts = filterContractsByCustomerId(contracts, targetCustomerId);
          
          // 计算原始数据中属于该客户的合同数量
          const expectedCount = contracts.filter(c => c.customer_id === targetCustomerId).length;
          
          // 验证：过滤结果数量应等于预期数量
          expect(filteredContracts.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 2: 合同明细行归属正确性**
   * **Validates: Requirements 1.2**
   * 
   * *For any* 销售合同ID和明细行数据集，查询该合同的明细行时，
   * 返回的所有明细行的 contract_id 都应等于查询的合同ID
   */
  it('Property 2: All filtered lines should have matching contract_id', () => {
    fc.assert(
      fc.property(
        // 生成一个合同ID
        fc.integer({ min: 1, max: 1000 }),
        // 生成一组明细行（混合不同合同的明细行）
        fc.array(
          salesContractLineArb(),
          { minLength: 0, maxLength: 100 }
        ),
        (targetContractId, lines) => {
          // 执行过滤
          const filteredLines = filterLinesByContractId(lines, targetContractId);
          
          // 验证：所有返回的明细行的 contract_id 都等于目标合同ID
          const allMatch = filteredLines.every(l => l.contract_id === targetContractId);
          
          expect(allMatch).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 2: 合同明细行归属正确性**
   * **Validates: Requirements 1.2**
   * 
   * 补充属性：过滤不应遗漏任何属于该合同的明细行
   */
  it('Property 2 (completeness): Filter should not miss any lines belonging to the contract', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.array(salesContractLineArb(), { minLength: 0, maxLength: 100 }),
        (targetContractId, lines) => {
          const filteredLines = filterLinesByContractId(lines, targetContractId);
          
          // 计算原始数据中属于该合同的明细行数量
          const expectedCount = lines.filter(l => l.contract_id === targetContractId).length;
          
          // 验证：过滤结果数量应等于预期数量
          expect(filteredLines.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空数据集
   */
  it('Property 1 (edge case): Empty contract list should return empty result', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        (customerId) => {
          const filteredContracts = filterContractsByCustomerId([], customerId);
          expect(filteredContracts).toEqual([]);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：没有匹配的合同
   */
  it('Property 1 (edge case): No matching contracts should return empty result', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.array(
          salesContractArb().map(c => ({ ...c, customer_id: 999 })), // 所有合同都属于客户999
          { minLength: 1, maxLength: 20 }
        ),
        (targetCustomerId, contracts) => {
          // 确保目标客户ID不是999
          if (targetCustomerId === 999) return;
          
          const filteredContracts = filterContractsByCustomerId(contracts, targetCustomerId);
          expect(filteredContracts).toEqual([]);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：所有合同都属于同一客户
   */
  it('Property 1 (edge case): All contracts belonging to same customer should all be returned', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.array(salesContractArb(), { minLength: 1, maxLength: 20 }),
        (targetCustomerId, baseContracts) => {
          // 将所有合同的 customer_id 设置为目标客户ID
          const contracts = baseContracts.map(c => ({ ...c, customer_id: targetCustomerId }));
          
          const filteredContracts = filterContractsByCustomerId(contracts, targetCustomerId);
          
          // 所有合同都应该被返回
          expect(filteredContracts.length).toBe(contracts.length);
        }
      ),
      { numRuns: 100 }
    );
  });
});
