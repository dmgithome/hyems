/**
 * Property-Based Tests for Terminal Customer Primary Link Uniqueness
 * 
 * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
 * **Validates: Requirements 2.3, 2.4**
 * 
 * Property: For any terminal customer, there should be exactly one customer
 * marked as primary (is_primary=1) in the linked_customers list.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { type LinkedCustomer } from '../types';

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的客户ID
 */
const customerIdArb = fc.integer({ min: 1, max: 100000 });

/**
 * 生成有效的客户名称
 */
const customerNameArb = fc.string({ minLength: 1, maxLength: 50 })
  .filter(s => s.trim().length > 0);

/**
 * 生成单个关联客户记录
 */
const linkedCustomerArb: fc.Arbitrary<LinkedCustomer> = fc.record({
  customer_id: customerIdArb,
  customer_name: customerNameArb,
  is_primary: fc.boolean()
});

/**
 * 生成有效的关联客户列表（至少一个，且有且仅有一个主关联）
 * 这是符合业务规则的有效数据
 */
const validLinkedCustomersArb: fc.Arbitrary<LinkedCustomer[]> = fc
  .tuple(
    // 主关联客户
    fc.record({
      customer_id: customerIdArb,
      customer_name: customerNameArb,
      is_primary: fc.constant(true)
    }),
    // 其他关联客户（非主关联）
    fc.array(
      fc.record({
        customer_id: customerIdArb,
        customer_name: customerNameArb,
        is_primary: fc.constant(false)
      }),
      { minLength: 0, maxLength: 5 }
    )
  )
  .map(([primary, others]) => {
    // 确保客户ID唯一
    const usedIds = new Set([primary.customer_id]);
    const uniqueOthers = others.filter(c => {
      if (usedIds.has(c.customer_id)) return false;
      usedIds.add(c.customer_id);
      return true;
    });
    // 随机打乱顺序
    const all = [primary, ...uniqueOthers];
    return all.sort(() => Math.random() - 0.5);
  });

// ============================================
// Validation Functions
// ============================================

/**
 * 验证关联客户列表是否有且仅有一个主关联
 * 
 * @param linkedCustomers - 关联客户列表
 * @returns 验证结果
 */
export function validatePrimaryCustomerUniqueness(
  linkedCustomers: LinkedCustomer[]
): { valid: boolean; primaryCount: number; error?: string } {
  if (!linkedCustomers || linkedCustomers.length === 0) {
    return {
      valid: false,
      primaryCount: 0,
      error: '关联客户列表不能为空'
    };
  }

  const primaryCount = linkedCustomers.filter(c => c.is_primary).length;

  if (primaryCount === 0) {
    return {
      valid: false,
      primaryCount: 0,
      error: '必须设置一个主关联客户'
    };
  }

  if (primaryCount > 1) {
    return {
      valid: false,
      primaryCount,
      error: '只能有一个主关联客户'
    };
  }

  return {
    valid: true,
    primaryCount: 1
  };
}

/**
 * 获取主关联客户
 * 
 * @param linkedCustomers - 关联客户列表
 * @returns 主关联客户或 undefined
 */
export function getPrimaryCustomer(
  linkedCustomers: LinkedCustomer[]
): LinkedCustomer | undefined {
  return linkedCustomers.find(c => c.is_primary);
}

/**
 * 设置主关联客户（确保唯一性）
 * 
 * @param linkedCustomers - 关联客户列表
 * @param customerId - 要设置为主关联的客户ID
 * @returns 更新后的关联客户列表
 */
export function setPrimaryCustomer(
  linkedCustomers: LinkedCustomer[],
  customerId: number
): LinkedCustomer[] {
  return linkedCustomers.map(c => ({
    ...c,
    is_primary: c.customer_id === customerId
  }));
}

// ============================================
// Property Tests
// ============================================

describe('Terminal Customer Primary Link Uniqueness - Property Tests', () => {
  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.3, 2.4**
   * 
   * *For any* valid linked customers list,
   * there should be exactly one customer marked as primary
   */
  it('Property 3: Valid linked customers list should have exactly one primary', () => {
    fc.assert(
      fc.property(validLinkedCustomersArb, (linkedCustomers) => {
        const result = validatePrimaryCustomerUniqueness(linkedCustomers);
        
        expect(result.valid).toBe(true);
        expect(result.primaryCount).toBe(1);
        expect(result.error).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.3**
   * 
   * *For any* linked customers list with no primary,
   * validation should fail
   */
  it('Property 3: List with no primary should fail validation', () => {
    const noPrimaryListArb = fc.array(
      fc.record({
        customer_id: customerIdArb,
        customer_name: customerNameArb,
        is_primary: fc.constant(false)
      }),
      { minLength: 1, maxLength: 5 }
    );

    fc.assert(
      fc.property(noPrimaryListArb, (linkedCustomers) => {
        const result = validatePrimaryCustomerUniqueness(linkedCustomers);
        
        expect(result.valid).toBe(false);
        expect(result.primaryCount).toBe(0);
        expect(result.error).toBe('必须设置一个主关联客户');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.4**
   * 
   * *For any* linked customers list with multiple primaries,
   * validation should fail
   */
  it('Property 3: List with multiple primaries should fail validation', () => {
    const multiplePrimaryListArb = fc.array(
      fc.record({
        customer_id: customerIdArb,
        customer_name: customerNameArb,
        is_primary: fc.constant(true)
      }),
      { minLength: 2, maxLength: 5 }
    );

    fc.assert(
      fc.property(multiplePrimaryListArb, (linkedCustomers) => {
        const result = validatePrimaryCustomerUniqueness(linkedCustomers);
        
        expect(result.valid).toBe(false);
        expect(result.primaryCount).toBeGreaterThan(1);
        expect(result.error).toBe('只能有一个主关联客户');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.3**
   * 
   * *For any* empty linked customers list,
   * validation should fail
   */
  it('Property 3: Empty list should fail validation', () => {
    const result = validatePrimaryCustomerUniqueness([]);
    
    expect(result.valid).toBe(false);
    expect(result.primaryCount).toBe(0);
    expect(result.error).toBe('关联客户列表不能为空');
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.4**
   * 
   * *For any* valid linked customers list,
   * getPrimaryCustomer should return the primary customer
   */
  it('Property 3: getPrimaryCustomer should return the primary customer', () => {
    fc.assert(
      fc.property(validLinkedCustomersArb, (linkedCustomers) => {
        const primary = getPrimaryCustomer(linkedCustomers);
        
        expect(primary).toBeDefined();
        expect(primary!.is_primary).toBe(true);
        
        // 验证只有一个主关联
        const allPrimaries = linkedCustomers.filter(c => c.is_primary);
        expect(allPrimaries.length).toBe(1);
        expect(allPrimaries[0]).toEqual(primary);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.4**
   * 
   * *For any* linked customers list and any customer ID in the list,
   * setPrimaryCustomer should result in exactly one primary
   */
  it('Property 3: setPrimaryCustomer should maintain uniqueness', () => {
    fc.assert(
      fc.property(
        validLinkedCustomersArb,
        fc.nat(),
        (linkedCustomers, indexSeed) => {
          // 选择一个客户设置为主关联
          const index = indexSeed % linkedCustomers.length;
          const targetCustomerId = linkedCustomers[index].customer_id;
          
          const updated = setPrimaryCustomer(linkedCustomers, targetCustomerId);
          
          // 验证更新后仍然只有一个主关联
          const result = validatePrimaryCustomerUniqueness(updated);
          expect(result.valid).toBe(true);
          expect(result.primaryCount).toBe(1);
          
          // 验证正确的客户被设置为主关联
          const primary = getPrimaryCustomer(updated);
          expect(primary).toBeDefined();
          expect(primary!.customer_id).toBe(targetCustomerId);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.3, 2.4**
   * 
   * *For any* linked customers list,
   * setting any customer as primary should not change the list length
   */
  it('Property 3: setPrimaryCustomer should preserve list length', () => {
    fc.assert(
      fc.property(
        validLinkedCustomersArb,
        fc.nat(),
        (linkedCustomers, indexSeed) => {
          const index = indexSeed % linkedCustomers.length;
          const targetCustomerId = linkedCustomers[index].customer_id;
          
          const updated = setPrimaryCustomer(linkedCustomers, targetCustomerId);
          
          expect(updated.length).toBe(linkedCustomers.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 3: 主关联客户唯一性**
   * **Validates: Requirements 2.3, 2.4**
   * 
   * *For any* linked customers list,
   * setting a non-existent customer as primary should not change any primary
   */
  it('Property 3: setPrimaryCustomer with non-existent ID should clear all primaries', () => {
    fc.assert(
      fc.property(
        validLinkedCustomersArb,
        customerIdArb,
        (linkedCustomers, nonExistentId) => {
          // 确保ID不在列表中
          const existingIds = new Set(linkedCustomers.map(c => c.customer_id));
          if (existingIds.has(nonExistentId)) {
            return; // 跳过这个测试用例
          }
          
          const updated = setPrimaryCustomer(linkedCustomers, nonExistentId);
          
          // 所有客户都不应该是主关联
          const primaryCount = updated.filter(c => c.is_primary).length;
          expect(primaryCount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：只有一个关联客户
   */
  it('Property 3 (edge case): Single customer should be primary', () => {
    fc.assert(
      fc.property(
        fc.record({
          customer_id: customerIdArb,
          customer_name: customerNameArb,
          is_primary: fc.constant(true)
        }),
        (customer) => {
          const linkedCustomers = [customer];
          const result = validatePrimaryCustomerUniqueness(linkedCustomers);
          
          expect(result.valid).toBe(true);
          expect(result.primaryCount).toBe(1);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：单个非主关联客户
   */
  it('Property 3 (edge case): Single non-primary customer should fail', () => {
    fc.assert(
      fc.property(
        fc.record({
          customer_id: customerIdArb,
          customer_name: customerNameArb,
          is_primary: fc.constant(false)
        }),
        (customer) => {
          const linkedCustomers = [customer];
          const result = validatePrimaryCustomerUniqueness(linkedCustomers);
          
          expect(result.valid).toBe(false);
          expect(result.primaryCount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });
});
