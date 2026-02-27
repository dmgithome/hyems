/**
 * Property-Based Tests for Loan Contract Number Format
 * 
 * **Feature: return-loan-enhancement, Property 10: 出借合同编号格式正确性**
 * **Validates: Requirements 4.3**
 * 
 * Property: For any created loan contract, the contract number should follow
 * the format LC-YYYYMMDD-XXX (LC-date-sequence).
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { generateLoanContractNo, isValidLoanContractNo } from '../types';

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 生成有效的日期对象
 */
const validDateArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 0, max: 11 }), // JavaScript months are 0-indexed
  fc.integer({ min: 1, max: 28 })
).map(([year, month, day]) => new Date(year, month, day));

/**
 * 生成有效的序号
 */
const sequenceArb = fc.integer({ min: 1, max: 999 });

/**
 * 生成符合格式的合同编号
 */
const validContractNoArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 1, max: 12 }),
  fc.integer({ min: 1, max: 28 }),
  fc.integer({ min: 1, max: 999 })
).map(([year, month, day, seq]) => {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  const s = String(seq).padStart(3, '0');
  return `LC-${year}${m}${d}-${s}`;
});

/**
 * 生成不符合格式的合同编号
 */
const invalidContractNoArb = fc.oneof(
  // 缺少前缀
  fc.constant('20240101-001'),
  // 错误前缀
  fc.constant('LO-20240101-001'),
  fc.constant('LC20240101-001'),
  // 日期格式错误
  fc.constant('LC-2024-01-01-001'),
  fc.constant('LC-240101-001'),
  // 序号格式错误
  fc.constant('LC-20240101-01'),
  fc.constant('LC-20240101-1'),
  fc.constant('LC-20240101-1234'),
  // 缺少分隔符
  fc.constant('LC20240101001'),
  // 空字符串
  fc.constant(''),
  // 随机字符串
  fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.startsWith('LC-'))
);

// ============================================
// Property Tests
// ============================================

describe('Loan Contract Number Format - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 10: 出借合同编号格式正确性**
   * **Validates: Requirements 4.3**
   * 
   * *For any* date and sequence, generateLoanContractNo should produce
   * a contract number matching the format LC-YYYYMMDD-XXX
   */
  it('Property 10: Generated contract numbers should match format LC-YYYYMMDD-XXX', () => {
    fc.assert(
      fc.property(validDateArb, sequenceArb, (date, sequence) => {
        const contractNo = generateLoanContractNo(date, sequence);
        
        // 验证格式
        const pattern = /^LC-\d{8}-\d{3}$/;
        expect(pattern.test(contractNo)).toBe(true);
        
        // 验证日期部分
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const expectedDatePart = `${year}${month}${day}`;
        
        expect(contractNo).toContain(expectedDatePart);
        
        // 验证序号部分
        const expectedSeq = String(sequence).padStart(3, '0');
        expect(contractNo.endsWith(`-${expectedSeq}`)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 10: 出借合同编号格式正确性**
   * **Validates: Requirements 4.3**
   * 
   * *For any* valid contract number, isValidLoanContractNo should return true
   */
  it('Property 10: Valid contract numbers should pass validation', () => {
    fc.assert(
      fc.property(validContractNoArb, (contractNo) => {
        expect(isValidLoanContractNo(contractNo)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 10: 出借合同编号格式正确性**
   * **Validates: Requirements 4.3**
   * 
   * *For any* invalid contract number, isValidLoanContractNo should return false
   */
  it('Property 10: Invalid contract numbers should fail validation', () => {
    fc.assert(
      fc.property(invalidContractNoArb, (contractNo) => {
        expect(isValidLoanContractNo(contractNo)).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 10: 出借合同编号格式正确性**
   * **Validates: Requirements 4.3**
   * 
   * Round-trip: Generated contract numbers should always pass validation
   */
  it('Property 10: Generated contract numbers should always be valid', () => {
    fc.assert(
      fc.property(validDateArb, sequenceArb, (date, sequence) => {
        const contractNo = generateLoanContractNo(date, sequence);
        expect(isValidLoanContractNo(contractNo)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：序号边界值
   */
  it('Property 10 (edge case): Sequence boundary values should be handled correctly', () => {
    const boundarySequences = [1, 10, 100, 999];
    const testDate = new Date(2024, 0, 15); // 2024-01-15
    
    boundarySequences.forEach(seq => {
      const contractNo = generateLoanContractNo(testDate, seq);
      expect(isValidLoanContractNo(contractNo)).toBe(true);
      
      // 验证序号格式化为3位
      const seqPart = contractNo.split('-')[2];
      expect(seqPart.length).toBe(3);
    });
  });

  /**
   * 边界情况：年末年初日期
   */
  it('Property 10 (edge case): Year boundary dates should be handled correctly', () => {
    const boundaryDates = [
      new Date(2024, 0, 1),   // 2024-01-01
      new Date(2024, 11, 31), // 2024-12-31
      new Date(2025, 0, 1),   // 2025-01-01
    ];
    
    boundaryDates.forEach(date => {
      const contractNo = generateLoanContractNo(date, 1);
      expect(isValidLoanContractNo(contractNo)).toBe(true);
      
      // 验证日期部分
      const datePart = contractNo.split('-')[1];
      expect(datePart.length).toBe(8);
    });
  });

  /**
   * 边界情况：月份边界
   */
  it('Property 10 (edge case): Month boundaries should be formatted correctly', () => {
    // 测试所有月份
    for (let month = 0; month < 12; month++) {
      const date = new Date(2024, month, 15);
      const contractNo = generateLoanContractNo(date, 1);
      
      expect(isValidLoanContractNo(contractNo)).toBe(true);
      
      // 验证月份格式化为2位
      const datePart = contractNo.split('-')[1];
      const monthPart = datePart.substring(4, 6);
      expect(monthPart).toBe(String(month + 1).padStart(2, '0'));
    }
  });
});
