/**
 * Property-Based Tests for Deposit Status Calculation
 * 
 * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
 * **Validates: Requirements 6.1, 6.2, 6.3, 6.5**
 * 
 * Property: For any loan contract:
 * - If deposit_amount = 0, deposit status should be 'NONE'
 * - If deposit_amount > 0 and no receive record, status should be 'PENDING'
 * - If has receive record but no return record, status should be 'RECEIVED'
 * - If has return record, status should be 'RETURNED'
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { 
  calculateDepositStatus, 
  type DepositRecord, 
  type DepositStatus 
} from '../types';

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
 * 生成有效的日期时间字符串 (ISO 格式)
 */
const dateTimeStringArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }),
  fc.integer({ min: 1, max: 12 }),
  fc.integer({ min: 1, max: 28 }),
  fc.integer({ min: 0, max: 23 }),
  fc.integer({ min: 0, max: 59 }),
  fc.integer({ min: 0, max: 59 })
).map(([year, month, day, hour, minute, second]) => {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  const h = String(hour).padStart(2, '0');
  const min = String(minute).padStart(2, '0');
  const s = String(second).padStart(2, '0');
  return `${year}-${m}-${d}T${h}:${min}:${s}.000Z`;
});

/**
 * 生成押金收取记录
 */
const receiveRecordArb: fc.Arbitrary<DepositRecord> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  loan_contract_id: fc.integer({ min: 1, max: 100000 }),
  type: fc.constant('RECEIVE' as const),
  amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
  record_date: dateStringArb,
  payment_method: fc.string({ minLength: 1, maxLength: 50 }),
  remarks: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
  operator: fc.string({ minLength: 1, maxLength: 50 }),
  created_at: dateTimeStringArb
});

/**
 * 生成押金退还记录
 */
const returnRecordArb: fc.Arbitrary<DepositRecord> = fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  loan_contract_id: fc.integer({ min: 1, max: 100000 }),
  type: fc.constant('RETURN' as const),
  amount: fc.double({ min: 0.01, max: 100000, noNaN: true }),
  record_date: dateStringArb,
  payment_method: fc.string({ minLength: 1, maxLength: 50 }),
  remarks: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: undefined }),
  operator: fc.string({ minLength: 1, maxLength: 50 }),
  created_at: dateTimeStringArb
});

/**
 * 生成正数押金金额
 */
const positiveDepositAmountArb = fc.double({ min: 0.01, max: 100000, noNaN: true });

/**
 * 生成零或负数押金金额（免押金情况）
 */
const zeroOrNegativeDepositAmountArb = fc.oneof(
  fc.constant(0),
  fc.double({ min: -1000, max: 0, noNaN: true })
);

// ============================================
// Property Tests
// ============================================

describe('Deposit Status Calculation - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
   * **Validates: Requirements 6.1**
   * 
   * *For any* loan contract with deposit_amount <= 0,
   * the deposit status should be 'NONE'
   */
  it('Property 15: Zero or negative deposit amount should result in NONE status', () => {
    fc.assert(
      fc.property(
        zeroOrNegativeDepositAmountArb,
        fc.array(fc.oneof(receiveRecordArb, returnRecordArb), { maxLength: 5 }),
        (depositAmount, records) => {
          const status = calculateDepositStatus(depositAmount, records);
          
          // 免押金情况，无论有什么记录，状态都应该是 NONE
          expect(status).toBe('NONE');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
   * **Validates: Requirements 6.2**
   * 
   * *For any* loan contract with deposit_amount > 0 and no deposit records,
   * the deposit status should be 'PENDING'
   */
  it('Property 15: Positive deposit with no records should result in PENDING status', () => {
    fc.assert(
      fc.property(positiveDepositAmountArb, (depositAmount) => {
        const status = calculateDepositStatus(depositAmount, []);
        
        // 有押金但没有记录，状态应该是 PENDING
        expect(status).toBe('PENDING');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
   * **Validates: Requirements 6.3**
   * 
   * *For any* loan contract with deposit_amount > 0 and only receive records,
   * the deposit status should be 'RECEIVED'
   */
  it('Property 15: Positive deposit with only receive records should result in RECEIVED status', () => {
    fc.assert(
      fc.property(
        positiveDepositAmountArb,
        fc.array(receiveRecordArb, { minLength: 1, maxLength: 3 }),
        (depositAmount, receiveRecords) => {
          const status = calculateDepositStatus(depositAmount, receiveRecords);
          
          // 有押金且有收取记录但没有退还记录，状态应该是 RECEIVED
          expect(status).toBe('RECEIVED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
   * **Validates: Requirements 6.5**
   * 
   * *For any* loan contract with deposit_amount > 0 and has return record,
   * the deposit status should be 'RETURNED'
   */
  it('Property 15: Positive deposit with return record should result in RETURNED status', () => {
    fc.assert(
      fc.property(
        positiveDepositAmountArb,
        fc.array(receiveRecordArb, { minLength: 0, maxLength: 2 }),
        returnRecordArb,
        (depositAmount, receiveRecords, returnRecord) => {
          // 组合记录：可能有收取记录，一定有退还记录
          const allRecords = [...receiveRecords, returnRecord];
          const status = calculateDepositStatus(depositAmount, allRecords);
          
          // 有退还记录，状态应该是 RETURNED
          expect(status).toBe('RETURNED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 15: 押金状态计算正确性**
   * **Validates: Requirements 6.1, 6.2, 6.3, 6.5**
   * 
   * Comprehensive test: status should follow the priority order
   * NONE > RETURNED > RECEIVED > PENDING
   */
  it('Property 15: Status priority - NONE > RETURNED > RECEIVED > PENDING', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -100, max: 100000, noNaN: true }),
        fc.array(fc.oneof(receiveRecordArb, returnRecordArb), { maxLength: 5 }),
        (depositAmount, records) => {
          const status = calculateDepositStatus(depositAmount, records);
          
          // 验证状态是有效值
          const validStatuses: DepositStatus[] = ['NONE', 'PENDING', 'RECEIVED', 'RETURNED'];
          expect(validStatuses).toContain(status);
          
          // 验证状态逻辑
          if (depositAmount <= 0) {
            expect(status).toBe('NONE');
          } else {
            const hasReturn = records.some(r => r.type === 'RETURN');
            const hasReceive = records.some(r => r.type === 'RECEIVE');
            
            if (hasReturn) {
              expect(status).toBe('RETURNED');
            } else if (hasReceive) {
              expect(status).toBe('RECEIVED');
            } else {
              expect(status).toBe('PENDING');
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：押金金额为0
   */
  it('Property 15 (edge case): Exactly zero deposit amount should be NONE', () => {
    const status = calculateDepositStatus(0, []);
    expect(status).toBe('NONE');
    
    // 即使有记录也应该是 NONE
    const statusWithRecords = calculateDepositStatus(0, [
      {
        id: 1,
        loan_contract_id: 1,
        type: 'RECEIVE',
        amount: 100,
        record_date: '2024-01-01',
        payment_method: '银行转账',
        operator: 'Admin',
        created_at: '2024-01-01T00:00:00.000Z'
      }
    ]);
    expect(statusWithRecords).toBe('NONE');
  });

  /**
   * 边界情况：多个收取记录
   */
  it('Property 15 (edge case): Multiple receive records should still be RECEIVED', () => {
    fc.assert(
      fc.property(
        positiveDepositAmountArb,
        fc.array(receiveRecordArb, { minLength: 2, maxLength: 5 }),
        (depositAmount, receiveRecords) => {
          const status = calculateDepositStatus(depositAmount, receiveRecords);
          expect(status).toBe('RECEIVED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：多个退还记录
   */
  it('Property 15 (edge case): Multiple return records should still be RETURNED', () => {
    fc.assert(
      fc.property(
        positiveDepositAmountArb,
        fc.array(returnRecordArb, { minLength: 2, maxLength: 5 }),
        (depositAmount, returnRecords) => {
          const status = calculateDepositStatus(depositAmount, returnRecords);
          expect(status).toBe('RETURNED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：记录顺序不影响结果
   */
  it('Property 15 (edge case): Record order should not affect status', () => {
    fc.assert(
      fc.property(
        positiveDepositAmountArb,
        receiveRecordArb,
        returnRecordArb,
        (depositAmount, receiveRecord, returnRecord) => {
          // 先收取后退还
          const status1 = calculateDepositStatus(depositAmount, [receiveRecord, returnRecord]);
          // 先退还后收取（虽然业务上不合理，但函数应该能处理）
          const status2 = calculateDepositStatus(depositAmount, [returnRecord, receiveRecord]);
          
          // 只要有退还记录，状态就应该是 RETURNED
          expect(status1).toBe('RETURNED');
          expect(status2).toBe('RETURNED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：非常小的正数押金
   */
  it('Property 15 (edge case): Very small positive deposit should be PENDING without records', () => {
    const smallAmounts = [0.01, 0.001, 0.0001, 1e-10];
    
    smallAmounts.forEach(amount => {
      const status = calculateDepositStatus(amount, []);
      expect(status).toBe('PENDING');
    });
  });

  /**
   * 边界情况：非常大的押金金额
   */
  it('Property 15 (edge case): Very large deposit amount should work correctly', () => {
    const largeAmount = 1e15;
    
    expect(calculateDepositStatus(largeAmount, [])).toBe('PENDING');
    
    const receiveRecord: DepositRecord = {
      id: 1,
      loan_contract_id: 1,
      type: 'RECEIVE',
      amount: largeAmount,
      record_date: '2024-01-01',
      payment_method: '银行转账',
      operator: 'Admin',
      created_at: '2024-01-01T00:00:00.000Z'
    };
    
    expect(calculateDepositStatus(largeAmount, [receiveRecord])).toBe('RECEIVED');
  });
});
