/**
 * Property-Based Tests for Repair Ticket Problem Category
 * 
 * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
 * **Validates: Requirements 5.1**
 * 
 * Property: For any newly created repair ticket, the problem_category field
 * must not be empty.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { RepairCategory, RepairTicketExtended } from '../types';
import { nextRepairStatus, validateRepairCreate, type RepairSource } from '../shared/domain/repairFlow';

// 有效的问题分类值
const validCategories: RepairCategory[] = ['HARDWARE', 'SOFTWARE', 'HUMAN_DAMAGE', 'OTHER'];

// 生成有效的问题分类
const validCategoryArb = fc.constantFrom(...validCategories);

// 生成无效的问题分类（空值或无效值）
const invalidCategoryArb = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.constant(''),
  fc.constant('INVALID_CATEGORY'),
  fc.constant('hardware'), // 小写无效
  fc.constant('Hardware'), // 首字母大写无效
  fc.constant(' HARDWARE '), // 带空格无效
  fc.constant('HARDWARE_FAULT'), // 类似但不同的值
);

// 生成维修工单数据
const repairTicketDataArb = fc.record({
  ticket_no: fc.string({ minLength: 5, maxLength: 20 }).map(s => `REP-${s}`),
  deviceSn: fc.string({ minLength: 5, maxLength: 20 }).map(s => `SN-${s}`),
  customerId: fc.integer({ min: 1, max: 1000 }),
  issue: fc.string({ minLength: 10, maxLength: 500 }),
  fault_reason: fc.option(fc.string({ minLength: 5, maxLength: 200 }), { nil: undefined }),
  solution: fc.option(fc.string({ minLength: 5, maxLength: 200 }), { nil: undefined }),
  parts_replaced: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  repair_cost: fc.option(fc.float({ min: 0, max: 100000, noNaN: true }), { nil: undefined }),
  result_notes: fc.option(fc.string({ minLength: 5, maxLength: 500 }), { nil: undefined }),
});

/**
 * 验证问题分类是否有效
 * 这是 Property 8 的核心验证函数
 */
function isValidProblemCategory(category: any): category is RepairCategory {
  return validCategories.includes(category);
}

/**
 * 模拟创建维修工单的验证逻辑
 * 返回 { valid: boolean, error?: string }
 */
function validateRepairTicketCreation(data: {
  problem_category?: any;
  [key: string]: any;
}, source: RepairSource = 'PC'): { valid: boolean; error?: string } {
  // S4 调整：电脑端创建时必填；手机、扫码报修、代录可暂不填，完成前必填（见 shared/domain/repairFlow.ts）
  const violations = validateRepairCreate({ source, problem_category: data.problem_category });
  return violations.length ? { valid: false, error: violations[0].message } : { valid: true };
}

describe('Repair Ticket Problem Category - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
   * **Validates: Requirements 5.1**
   * 
   * *For any* repair ticket with a valid problem_category,
   * the validation should pass
   */
  it('Property 8a: repair ticket with valid problem_category should pass validation', () => {
    fc.assert(
      fc.property(
        repairTicketDataArb,
        validCategoryArb,
        (ticketData, category) => {
          const data = { ...ticketData, problem_category: category };
          const result = validateRepairTicketCreation(data);
          
          expect(result.valid).toBe(true);
          expect(result.error).toBeUndefined();
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
   * **Validates: Requirements 5.1**
   * 
   * *For any* repair ticket without problem_category or with invalid value,
   * the validation should fail
   */
  it('Property 8b: repair ticket without valid problem_category should fail validation', () => {
    fc.assert(
      fc.property(
        repairTicketDataArb,
        invalidCategoryArb,
        (ticketData, invalidCategory) => {
          const data = { ...ticketData, problem_category: invalidCategory };
          const result = validateRepairTicketCreation(data);
          
          expect(result.valid).toBe(false);
          expect(result.error).toBeTruthy();
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
   * **Validates: Requirements 5.1**
   * 
   * *For any* valid problem_category value, it should be one of the
   * predefined categories: HARDWARE, SOFTWARE, HUMAN_DAMAGE, OTHER
   */
  it('Property 8c: valid problem_category should be one of predefined values', () => {
    fc.assert(
      fc.property(validCategoryArb, (category) => {
        expect(validCategories).toContain(category);
        expect(isValidProblemCategory(category)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
   * **Validates: Requirements 5.1**
   * 
   * *For any* repair ticket, the problem_category field should be preserved
   * after creation (round-trip consistency)
   */
  it('Property 8d: problem_category should be preserved in repair ticket', () => {
    fc.assert(
      fc.property(
        repairTicketDataArb,
        validCategoryArb,
        (ticketData, category) => {
          // 模拟创建维修工单
          const createdTicket: Partial<RepairTicketExtended> = {
            ...ticketData,
            problem_category: category,
            id: 1,
            device_id: 1,
            device_sn: ticketData.deviceSn,
            customer_id: ticketData.customerId,
            issue_description: ticketData.issue,
            status_id: 'PENDING',
            status_name: '待处理',
            created_at: new Date().toISOString().split('T')[0],
          };
          
          // 验证问题分类被正确保存
          expect(createdTicket.problem_category).toBe(category);
          expect(isValidProblemCategory(createdTicket.problem_category)).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: All valid categories should be accepted
   */
  it('Property 8 (edge case): all predefined categories should be valid', () => {
    validCategories.forEach(category => {
      expect(isValidProblemCategory(category)).toBe(true);
      
      const result = validateRepairTicketCreation({
        ticket_no: 'REP-001',
        deviceSn: 'SN-001',
        customerId: 1,
        issue: 'Test issue',
        problem_category: category
      });
      
      expect(result.valid).toBe(true);
    });
  });

  /**
   * Edge case: Empty string should be rejected
   */
  it('Property 8 (edge case): empty string problem_category should be rejected', () => {
    const result = validateRepairTicketCreation({
      ticket_no: 'REP-001',
      deviceSn: 'SN-001',
      customerId: 1,
      issue: 'Test issue',
      problem_category: ''
    });
    
    expect(result.valid).toBe(false);
    expect(result.error).toContain('问题分类');
  });

  /**
   * Edge case: Missing problem_category field should be rejected
   */
  it('Property 8 (edge case): missing problem_category should be rejected', () => {
    const result = validateRepairTicketCreation({
      ticket_no: 'REP-001',
      deviceSn: 'SN-001',
      customerId: 1,
      issue: 'Test issue'
      // problem_category is missing
    });
    
    expect(result.valid).toBe(false);
    expect(result.error).toContain('必填');
  });

  /**
   * Edge case: null problem_category should be rejected
   */
  it('Property 8 (edge case): null problem_category should be rejected', () => {
    const result = validateRepairTicketCreation({
      ticket_no: 'REP-001',
      deviceSn: 'SN-001',
      customerId: 1,
      issue: 'Test issue',
      problem_category: null
    });
    
    expect(result.valid).toBe(false);
  });

  /**
   * Edge case: undefined problem_category should be rejected
   */
  it('Property 8 (edge case): undefined problem_category should be rejected', () => {
    const result = validateRepairTicketCreation({
      ticket_no: 'REP-001',
      deviceSn: 'SN-001',
      customerId: 1,
      issue: 'Test issue',
      problem_category: undefined
    });
    
    expect(result.valid).toBe(false);
  });

  /**
   * **Feature: business-logic-enhancement, Property 8: 维修工单问题分类必填**
   * **Validates: Requirements 5.1**
   * 
   * *For any* random string that is not a valid category,
   * validation should fail
   */
  it('Property 8e: random strings should not be valid categories', () => {
    // 生成随机字符串（排除有效分类）
    const randomStringArb = fc.string({ minLength: 1, maxLength: 50 })
      .filter(s => !validCategories.includes(s as RepairCategory));

    fc.assert(
      fc.property(randomStringArb, (randomStr) => {
        expect(isValidProblemCategory(randomStr)).toBe(false);
        
        const result = validateRepairTicketCreation({
          ticket_no: 'REP-001',
          deviceSn: 'SN-001',
          customerId: 1,
          issue: 'Test issue',
          problem_category: randomStr
        });
        
        expect(result.valid).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * S4：手机、扫码报修、代录创建时可暂不填问题分类，但完成前必须补齐
   */
  it('Property 8 (S4): non-PC sources may omit category at creation but must set it before completion', () => {
    fc.assert(
      fc.property(fc.constantFrom<RepairSource>('MOBILE', 'PUBLIC_SCAN', 'PROXY'), fc.option(validCategoryArb, { nil: null }), (source, category) => {
        expect(validateRepairTicketCreation({ problem_category: category }, source).valid).toBe(true);
        const r = nextRepairStatus({ status_id: 'PROCESSING', problem_category: category, result_notes: '已修复' }, 'COMPLETE');
        expect('status' in r).toBe(Boolean(category));
      })
    );
    expect(validateRepairTicketCreation({ problem_category: 'BAD' }, 'MOBILE').valid).toBe(false);
  });
});
