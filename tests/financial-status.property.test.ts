/**
 * Property-Based Tests for Financial Status Auto-Calculation
 * 
 * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
 * **Validates: Requirements 2.4, 4.4**
 * 
 * Property: For any contract, when paid/received amount equals total amount,
 * the financial status should be "COMPLETED" (已结清/已收齐)
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { calculatePaymentStatus, calculateReceiptStatus, FinancialStatus } from '../types';

describe('Financial Status Auto-Calculation - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract where paid amount >= total amount, payment status should be COMPLETED
   */
  it('Property 5a: fully paid contract should have COMPLETED payment status', () => {
    fc.assert(
      fc.property(
        // Generate total amount (positive)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (totalAmount) => {
          // Generate paid amount >= total amount
          const paidAmount = totalAmount + Math.random() * 1000; // At least equal or more
          
          const status = calculatePaymentStatus(paidAmount, totalAmount);
          expect(status).toBe('COMPLETED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract where received amount >= total amount, receipt status should be COMPLETED
   */
  it('Property 5b: fully received contract should have COMPLETED receipt status', () => {
    fc.assert(
      fc.property(
        // Generate total amount (positive)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (totalAmount) => {
          // Generate received amount >= total amount
          const receivedAmount = totalAmount + Math.random() * 1000;
          
          const status = calculateReceiptStatus(receivedAmount, totalAmount);
          expect(status).toBe('COMPLETED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract where paid amount is between 0 and total, status should be PARTIAL
   */
  it('Property 5c: partially paid contract should have PARTIAL payment status', () => {
    fc.assert(
      fc.property(
        // Generate total amount (at least 2 to allow partial)
        fc.double({ min: 2, max: 1000000, noNaN: true }),
        (totalAmount) => {
          // Generate paid amount between 0.01 and totalAmount - 0.01
          const paidAmount = 0.01 + Math.random() * (totalAmount - 0.02);
          
          const status = calculatePaymentStatus(paidAmount, totalAmount);
          expect(status).toBe('PARTIAL');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract where received amount is between 0 and total, status should be PARTIAL
   */
  it('Property 5d: partially received contract should have PARTIAL receipt status', () => {
    fc.assert(
      fc.property(
        // Generate total amount (at least 2 to allow partial)
        fc.double({ min: 2, max: 1000000, noNaN: true }),
        (totalAmount) => {
          // Generate received amount between 0.01 and totalAmount - 0.01
          const receivedAmount = 0.01 + Math.random() * (totalAmount - 0.02);
          
          const status = calculateReceiptStatus(receivedAmount, totalAmount);
          expect(status).toBe('PARTIAL');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract with no payment, status should be NOT_STARTED
   */
  it('Property 5e: unpaid contract should have NOT_STARTED payment status', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (totalAmount) => {
          const status = calculatePaymentStatus(0, totalAmount);
          expect(status).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 5: 财务状态自动计算**
   * **Validates: Requirements 2.4, 4.4**
   * 
   * *For any* contract with no receipt, status should be NOT_STARTED
   */
  it('Property 5f: unreceived contract should have NOT_STARTED receipt status', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (totalAmount) => {
          const status = calculateReceiptStatus(0, totalAmount);
          expect(status).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Zero total amount should return NOT_STARTED
   */
  it('Property 5 (edge case): zero total amount should return NOT_STARTED', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1000000, noNaN: true }),
        (paidAmount) => {
          const paymentStatus = calculatePaymentStatus(paidAmount, 0);
          const receiptStatus = calculateReceiptStatus(paidAmount, 0);
          
          expect(paymentStatus).toBe('NOT_STARTED');
          expect(receiptStatus).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Negative total amount should return NOT_STARTED
   */
  it('Property 5 (edge case): negative total amount should return NOT_STARTED', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1000000, max: -0.01, noNaN: true }),
        (totalAmount) => {
          const paymentStatus = calculatePaymentStatus(100, totalAmount);
          const receiptStatus = calculateReceiptStatus(100, totalAmount);
          
          expect(paymentStatus).toBe('NOT_STARTED');
          expect(receiptStatus).toBe('NOT_STARTED');
        }
      ),
      { numRuns: 100 }
    );
  });
});
