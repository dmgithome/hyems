/**
 * Property-Based Tests for Terminal Customer Link Requirement
 * 
 * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
 * **Validates: Requirements 2.1, 2.2, 2.5**
 * 
 * Property: For any terminal customer creation or update operation,
 * when the linked_customer_ids list is empty, the system should reject
 * the operation and return an error.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// Types
// ============================================

interface TerminalCustomerCreateRequest {
  name: string;
  type_code: 'TERMINAL_CUSTOMER';
  contact_name?: string;
  contact_phone?: string;
  address?: string;
  linked_customer_ids: number[];
  primary_customer_id?: number;
}

interface TerminalCustomerUpdateRequest {
  name?: string;
  contact_name?: string;
  contact_phone?: string;
  address?: string;
  linked_customer_ids: number[];
  primary_customer_id?: number;
}

interface ValidationResult {
  valid: boolean;
  error?: string;
}

// ============================================
// Validation Functions
// ============================================

/**
 * 验证终端客户创建请求
 * 
 * @param request - 创建请求
 * @returns 验证结果
 */
export function validateTerminalCustomerCreate(
  request: TerminalCustomerCreateRequest
): ValidationResult {
  // 验证名称
  if (!request.name || request.name.trim().length === 0) {
    return { valid: false, error: '终端客户名称必填' };
  }

  // 验证关联客户列表 - Requirements 2.1, 2.2
  if (!request.linked_customer_ids || 
      !Array.isArray(request.linked_customer_ids) || 
      request.linked_customer_ids.length === 0) {
    return { valid: false, error: '请至少选择一个关联客户' };
  }

  // 验证主关联客户 - Requirements 2.4
  if (request.primary_customer_id !== undefined) {
    if (!request.linked_customer_ids.includes(request.primary_customer_id)) {
      return { valid: false, error: '主关联客户必须在关联客户列表中' };
    }
  }

  return { valid: true };
}

/**
 * 验证终端客户更新请求
 * 
 * @param request - 更新请求
 * @returns 验证结果
 */
export function validateTerminalCustomerUpdate(
  request: TerminalCustomerUpdateRequest
): ValidationResult {
  // 验证关联客户列表 - Requirements 2.5
  if (!request.linked_customer_ids || 
      !Array.isArray(request.linked_customer_ids) || 
      request.linked_customer_ids.length === 0) {
    return { valid: false, error: '终端客户必须保留至少一个关联客户' };
  }

  // 验证主关联客户
  if (request.primary_customer_id !== undefined) {
    if (!request.linked_customer_ids.includes(request.primary_customer_id)) {
      return { valid: false, error: '主关联客户必须在关联客户列表中' };
    }
  }

  return { valid: true };
}

/**
 * 验证删除关联客户操作
 * 
 * @param currentLinkedIds - 当前关联客户ID列表
 * @param customerIdToRemove - 要删除的客户ID
 * @returns 验证结果
 */
export function validateRemoveLinkedCustomer(
  currentLinkedIds: number[],
  customerIdToRemove: number
): ValidationResult {
  // 检查是否是最后一个关联客户 - Requirements 2.5
  if (currentLinkedIds.length <= 1) {
    return { valid: false, error: '终端客户必须保留至少一个关联客户' };
  }

  // 检查要删除的客户是否在列表中
  if (!currentLinkedIds.includes(customerIdToRemove)) {
    return { valid: false, error: '要删除的客户不在关联列表中' };
  }

  return { valid: true };
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的客户ID
 */
const customerIdArb = fc.integer({ min: 1, max: 100000 });

/**
 * 生成有效的名称
 */
const validNameArb = fc.string({ minLength: 1, maxLength: 50 })
  .filter(s => s.trim().length > 0);

/**
 * 生成非空的关联客户ID列表
 */
const nonEmptyLinkedIdsArb = fc.array(customerIdArb, { minLength: 1, maxLength: 10 })
  .map(ids => [...new Set(ids)]); // 去重

/**
 * 生成空的关联客户ID列表（用于测试失败场景）
 */
const emptyLinkedIdsArb = fc.constant([] as number[]);

/**
 * 生成有效的终端客户创建请求
 */
const validCreateRequestArb: fc.Arbitrary<TerminalCustomerCreateRequest> = fc.record({
  name: validNameArb,
  type_code: fc.constant('TERMINAL_CUSTOMER' as const),
  contact_name: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  contact_phone: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  address: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
  linked_customer_ids: nonEmptyLinkedIdsArb,
  primary_customer_id: fc.constant(undefined)
}).map(req => {
  // 确保 primary_customer_id 在 linked_customer_ids 中
  if (req.linked_customer_ids.length > 0) {
    req.primary_customer_id = req.linked_customer_ids[0];
  }
  return req;
});

/**
 * 生成无效的终端客户创建请求（空关联列表）
 */
const invalidCreateRequestArb: fc.Arbitrary<TerminalCustomerCreateRequest> = fc.record({
  name: validNameArb,
  type_code: fc.constant('TERMINAL_CUSTOMER' as const),
  contact_name: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  contact_phone: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  address: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
  linked_customer_ids: emptyLinkedIdsArb,
  primary_customer_id: fc.constant(undefined)
});

// ============================================
// Property Tests
// ============================================

describe('Terminal Customer Link Required - Property Tests', () => {
  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.1, 2.2**
   * 
   * *For any* terminal customer creation request with non-empty linked_customer_ids,
   * validation should pass
   */
  it('Property 1: Valid create request with linked customers should pass', () => {
    fc.assert(
      fc.property(validCreateRequestArb, (request) => {
        const result = validateTerminalCustomerCreate(request);
        
        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.1, 2.2**
   * 
   * *For any* terminal customer creation request with empty linked_customer_ids,
   * validation should fail with appropriate error message
   */
  it('Property 1: Create request with empty linked customers should fail', () => {
    fc.assert(
      fc.property(invalidCreateRequestArb, (request) => {
        const result = validateTerminalCustomerCreate(request);
        
        expect(result.valid).toBe(false);
        expect(result.error).toBe('请至少选择一个关联客户');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.5**
   * 
   * *For any* terminal customer update request with empty linked_customer_ids,
   * validation should fail
   */
  it('Property 1: Update request with empty linked customers should fail', () => {
    fc.assert(
      fc.property(
        fc.record({
          name: fc.option(validNameArb, { nil: undefined }),
          linked_customer_ids: emptyLinkedIdsArb,
          primary_customer_id: fc.constant(undefined)
        }),
        (request) => {
          const result = validateTerminalCustomerUpdate(request);
          
          expect(result.valid).toBe(false);
          expect(result.error).toBe('终端客户必须保留至少一个关联客户');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.5**
   * 
   * *For any* terminal customer with only one linked customer,
   * removing that customer should fail
   */
  it('Property 1: Removing last linked customer should fail', () => {
    fc.assert(
      fc.property(customerIdArb, (customerId) => {
        const currentLinkedIds = [customerId];
        const result = validateRemoveLinkedCustomer(currentLinkedIds, customerId);
        
        expect(result.valid).toBe(false);
        expect(result.error).toBe('终端客户必须保留至少一个关联客户');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.5**
   * 
   * *For any* terminal customer with multiple linked customers,
   * removing one customer should succeed
   */
  it('Property 1: Removing non-last linked customer should succeed', () => {
    fc.assert(
      fc.property(
        fc.array(customerIdArb, { minLength: 2, maxLength: 10 })
          .map(ids => [...new Set(ids)])
          .filter(ids => ids.length >= 2),
        fc.nat(),
        (linkedIds, indexSeed) => {
          const index = indexSeed % linkedIds.length;
          const customerIdToRemove = linkedIds[index];
          
          const result = validateRemoveLinkedCustomer(linkedIds, customerIdToRemove);
          
          expect(result.valid).toBe(true);
          expect(result.error).toBeUndefined();
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 1: 终端客户必须至少关联一个客户**
   * **Validates: Requirements 2.4**
   * 
   * *For any* create request where primary_customer_id is not in linked_customer_ids,
   * validation should fail
   */
  it('Property 1: Primary customer must be in linked list', () => {
    fc.assert(
      fc.property(
        nonEmptyLinkedIdsArb,
        customerIdArb,
        validNameArb,
        (linkedIds, primaryId, name) => {
          // 确保 primaryId 不在 linkedIds 中
          if (linkedIds.includes(primaryId)) {
            return; // 跳过这个测试用例
          }
          
          const request: TerminalCustomerCreateRequest = {
            name,
            type_code: 'TERMINAL_CUSTOMER',
            linked_customer_ids: linkedIds,
            primary_customer_id: primaryId
          };
          
          const result = validateTerminalCustomerCreate(request);
          
          expect(result.valid).toBe(false);
          expect(result.error).toBe('主关联客户必须在关联客户列表中');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：null 或 undefined 的 linked_customer_ids
   */
  it('Property 1 (edge case): null/undefined linked_customer_ids should fail', () => {
    const testCases = [
      { linked_customer_ids: null as any },
      { linked_customer_ids: undefined as any },
    ];

    for (const testCase of testCases) {
      const request: TerminalCustomerCreateRequest = {
        name: '测试终端客户',
        type_code: 'TERMINAL_CUSTOMER',
        ...testCase
      };
      
      const result = validateTerminalCustomerCreate(request);
      
      expect(result.valid).toBe(false);
      expect(result.error).toBe('请至少选择一个关联客户');
    }
  });

  /**
   * 边界情况：空名称
   */
  it('Property 1 (edge case): Empty name should fail', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', '   ', '\t', '\n'),
        nonEmptyLinkedIdsArb,
        (name, linkedIds) => {
          const request: TerminalCustomerCreateRequest = {
            name,
            type_code: 'TERMINAL_CUSTOMER',
            linked_customer_ids: linkedIds
          };
          
          const result = validateTerminalCustomerCreate(request);
          
          expect(result.valid).toBe(false);
          expect(result.error).toBe('终端客户名称必填');
        }
      ),
      { numRuns: 20 }
    );
  });
});
