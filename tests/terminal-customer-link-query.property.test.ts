/**
 * Property-Based Tests for Terminal Customer Link Query Completeness
 * 
 * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
 * **Validates: Requirements 3.1, 3.4, 4.1, 4.2, 4.3, 4.4, 5.1**
 * 
 * Property: For any customer ID, when querying the terminal customers linked to that customer,
 * all returned terminal customers should have a corresponding link record in the association table.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// Types
// ============================================

interface TerminalCustomerLink {
  terminal_customer_id: number;
  customer_id: number;
  is_primary: boolean;
}

interface TerminalCustomer {
  id: number;
  name: string;
  contact_name?: string;
  contact_phone?: string;
  address?: string;
  is_primary?: boolean;
  company_id?: number;
}

interface LinkQueryResult {
  terminalCustomers: TerminalCustomer[];
  links: TerminalCustomerLink[];
}

// ============================================
// Query Functions (模拟查询逻辑)
// ============================================

/**
 * 根据关联表查询客户关联的终端客户
 * 模拟后端 API 的查询逻辑
 * 
 * @param customerId - 客户ID
 * @param allLinks - 所有关联记录
 * @param allTerminalCustomers - 所有终端客户
 * @returns 该客户关联的终端客户列表
 */
export function queryTerminalCustomersByCustomerId(
  customerId: number,
  allLinks: TerminalCustomerLink[],
  allTerminalCustomers: TerminalCustomer[]
): TerminalCustomer[] {
  // 找出该客户的所有关联记录
  const customerLinks = allLinks.filter(link => link.customer_id === customerId);
  
  // 根据关联记录获取终端客户
  const linkedTerminalCustomerIds = new Set(customerLinks.map(link => link.terminal_customer_id));
  
  // 返回关联的终端客户，附带 is_primary 信息
  return allTerminalCustomers
    .filter(tc => linkedTerminalCustomerIds.has(tc.id))
    .map(tc => {
      const link = customerLinks.find(l => l.terminal_customer_id === tc.id);
      return {
        ...tc,
        is_primary: link?.is_primary ?? false,
        company_id: customerId
      };
    })
    .sort((a, b) => {
      // 主关联优先
      if (a.is_primary && !b.is_primary) return -1;
      if (!a.is_primary && b.is_primary) return 1;
      return b.id - a.id; // 按 ID 降序
    });
}

/**
 * 验证查询结果的完整性
 * 确保返回的每个终端客户都在关联表中有记录
 * 
 * @param customerId - 客户ID
 * @param queryResult - 查询结果
 * @param allLinks - 所有关联记录
 * @returns 是否完整
 */
export function validateQueryCompleteness(
  customerId: number,
  queryResult: TerminalCustomer[],
  allLinks: TerminalCustomerLink[]
): { valid: boolean; error?: string } {
  // 获取该客户的所有关联记录
  const customerLinks = allLinks.filter(link => link.customer_id === customerId);
  const linkedTerminalCustomerIds = new Set(customerLinks.map(link => link.terminal_customer_id));
  
  // 验证每个返回的终端客户都在关联表中
  for (const tc of queryResult) {
    if (!linkedTerminalCustomerIds.has(tc.id)) {
      return {
        valid: false,
        error: `终端客户 ${tc.id} 不在客户 ${customerId} 的关联表中`
      };
    }
  }
  
  // 验证关联表中的每个终端客户都在返回结果中
  const returnedIds = new Set(queryResult.map(tc => tc.id));
  for (const link of customerLinks) {
    if (!returnedIds.has(link.terminal_customer_id)) {
      return {
        valid: false,
        error: `关联表中的终端客户 ${link.terminal_customer_id} 未在查询结果中返回`
      };
    }
  }
  
  return { valid: true };
}

/**
 * 验证终端客户可被多个客户关联
 * Requirements 3.4: 终端客户与多个客户关联时，在任一关联客户的合同中都能选择该终端客户
 * 
 * @param terminalCustomerId - 终���客户ID
 * @param allLinks - 所有关联记录
 * @returns 关联的客户ID列表
 */
export function getLinkedCustomerIds(
  terminalCustomerId: number,
  allLinks: TerminalCustomerLink[]
): number[] {
  return allLinks
    .filter(link => link.terminal_customer_id === terminalCustomerId)
    .map(link => link.customer_id);
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的ID
 */
const idArb = fc.integer({ min: 1, max: 10000 });

/**
 * 生成有效的名称
 */
const nameArb = fc.string({ minLength: 1, maxLength: 30 })
  .filter(s => s.trim().length > 0);

/**
 * 生成终端客户
 */
const terminalCustomerArb: fc.Arbitrary<TerminalCustomer> = fc.record({
  id: idArb,
  name: nameArb,
  contact_name: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  contact_phone: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
  address: fc.option(fc.string({ maxLength: 100 }), { nil: undefined })
});

/**
 * 生成关联记录
 */
const linkArb = (terminalCustomerIds: number[], customerIds: number[]): fc.Arbitrary<TerminalCustomerLink> => {
  if (terminalCustomerIds.length === 0 || customerIds.length === 0) {
    return fc.constant({ terminal_customer_id: 1, customer_id: 1, is_primary: true });
  }
  return fc.record({
    terminal_customer_id: fc.constantFrom(...terminalCustomerIds),
    customer_id: fc.constantFrom(...customerIds),
    is_primary: fc.boolean()
  });
};

/**
 * 生成测试数据集
 */
const testDataArb: fc.Arbitrary<{
  terminalCustomers: TerminalCustomer[];
  customerIds: number[];
  links: TerminalCustomerLink[];
}> = fc.tuple(
  fc.array(terminalCustomerArb, { minLength: 1, maxLength: 10 }),
  fc.array(idArb, { minLength: 1, maxLength: 5 })
).chain(([tcs, customerIds]) => {
  // 确保终端客户ID唯一
  const uniqueTcs = tcs.reduce((acc, tc, idx) => {
    const uniqueId = idx + 1;
    acc.push({ ...tc, id: uniqueId });
    return acc;
  }, [] as TerminalCustomer[]);
  
  // 确保客户ID唯一
  const uniqueCustomerIds = [...new Set(customerIds)].slice(0, 5);
  if (uniqueCustomerIds.length === 0) {
    uniqueCustomerIds.push(1);
  }
  
  const tcIds = uniqueTcs.map(tc => tc.id);
  
  // 生成关联记录
  return fc.array(
    linkArb(tcIds, uniqueCustomerIds),
    { minLength: 1, maxLength: 20 }
  ).map(links => {
    // 去重关联记录
    const uniqueLinks = links.reduce((acc, link) => {
      const key = `${link.terminal_customer_id}-${link.customer_id}`;
      if (!acc.seen.has(key)) {
        acc.seen.add(key);
        acc.links.push(link);
      }
      return acc;
    }, { seen: new Set<string>(), links: [] as TerminalCustomerLink[] }).links;
    
    return {
      terminalCustomers: uniqueTcs,
      customerIds: uniqueCustomerIds,
      links: uniqueLinks
    };
  });
});

// ============================================
// Property Tests
// ============================================

describe('Terminal Customer Link Query Completeness - Property Tests', () => {
  /**
   * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
   * **Validates: Requirements 3.1, 5.1**
   * 
   * *For any* customer ID, querying terminal customers should return exactly
   * those terminal customers that have link records with that customer
   */
  it('Property 2: Query returns exactly linked terminal customers', () => {
    fc.assert(
      fc.property(testDataArb, ({ terminalCustomers, customerIds, links }) => {
        for (const customerId of customerIds) {
          const result = queryTerminalCustomersByCustomerId(
            customerId,
            links,
            terminalCustomers
          );
          
          const validation = validateQueryCompleteness(customerId, result, links);
          
          expect(validation.valid).toBe(true);
          if (!validation.valid) {
            expect(validation.error).toBeUndefined();
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
   * **Validates: Requirements 3.4**
   * 
   * *For any* terminal customer linked to multiple customers,
   * querying from any of those customers should return that terminal customer
   */
  it('Property 2: Terminal customer appears in all linked customer queries', () => {
    fc.assert(
      fc.property(testDataArb, ({ terminalCustomers, links }) => {
        for (const tc of terminalCustomers) {
          const linkedCustomerIds = getLinkedCustomerIds(tc.id, links);
          
          // 对于每个关联的客户，查询结果应包含该终端客户
          for (const customerId of linkedCustomerIds) {
            const result = queryTerminalCustomersByCustomerId(
              customerId,
              links,
              terminalCustomers
            );
            
            const found = result.some(r => r.id === tc.id);
            expect(found).toBe(true);
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
   * **Validates: Requirements 4.1, 4.2, 4.3, 4.4**
   * 
   * *For any* customer without links, query should return empty array
   */
  it('Property 2: Customer without links returns empty result', () => {
    fc.assert(
      fc.property(
        testDataArb,
        idArb,
        ({ terminalCustomers, links }, unlinkedCustomerId) => {
          // 确保这个客户ID没有任何关联
          const hasLinks = links.some(l => l.customer_id === unlinkedCustomerId);
          if (hasLinks) {
            return; // 跳过有关联的情况
          }
          
          const result = queryTerminalCustomersByCustomerId(
            unlinkedCustomerId,
            links,
            terminalCustomers
          );
          
          expect(result).toHaveLength(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
   * **Validates: Requirements 3.1**
   * 
   * *For any* query result, is_primary flag should match the link record
   */
  it('Property 2: is_primary flag matches link record', () => {
    fc.assert(
      fc.property(testDataArb, ({ terminalCustomers, customerIds, links }) => {
        for (const customerId of customerIds) {
          const result = queryTerminalCustomersByCustomerId(
            customerId,
            links,
            terminalCustomers
          );
          
          for (const tc of result) {
            const link = links.find(
              l => l.terminal_customer_id === tc.id && l.customer_id === customerId
            );
            
            if (link) {
              expect(tc.is_primary).toBe(link.is_primary);
            }
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 2: 关联客户查询完整性**
   * **Validates: Requirements 3.1**
   * 
   * *For any* query result, primary terminal customers should be sorted first
   */
  it('Property 2: Primary terminal customers sorted first', () => {
    fc.assert(
      fc.property(testDataArb, ({ terminalCustomers, customerIds, links }) => {
        for (const customerId of customerIds) {
          const result = queryTerminalCustomersByCustomerId(
            customerId,
            links,
            terminalCustomers
          );
          
          if (result.length <= 1) continue;
          
          // 检查排序：主关联应该在前面
          let foundNonPrimary = false;
          for (const tc of result) {
            if (!tc.is_primary) {
              foundNonPrimary = true;
            } else if (foundNonPrimary) {
              // 如果已经遇到非主关联，不应该再遇到主关联
              expect(tc.is_primary).toBe(false);
            }
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空关联表
   */
  it('Property 2 (edge case): Empty links table returns empty for all customers', () => {
    fc.assert(
      fc.property(
        fc.array(terminalCustomerArb, { minLength: 1, maxLength: 5 }),
        idArb,
        (terminalCustomers, customerId) => {
          const result = queryTerminalCustomersByCustomerId(
            customerId,
            [], // 空关联表
            terminalCustomers
          );
          
          expect(result).toHaveLength(0);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * 边界情况：空终端客户表
   */
  it('Property 2 (edge case): Empty terminal customers returns empty', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            terminal_customer_id: idArb,
            customer_id: idArb,
            is_primary: fc.boolean()
          }),
          { minLength: 1, maxLength: 5 }
        ),
        idArb,
        (links, customerId) => {
          const result = queryTerminalCustomersByCustomerId(
            customerId,
            links,
            [] // 空终端客户表
          );
          
          expect(result).toHaveLength(0);
        }
      ),
      { numRuns: 50 }
    );
  });
});
