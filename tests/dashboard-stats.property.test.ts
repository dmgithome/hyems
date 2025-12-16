/**
 * Property-Based Tests for Dashboard Statistics Consistency
 * 
 * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
 * **Validates: Requirements 7.1, 7.2**
 * 
 * Property: For any Dashboard statistics query, pending payment amount should equal
 * the sum of (total_amount - paid_amount) for all purchase contracts
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// Dashboard 统计计算逻辑
// ============================================

interface PurchaseContract {
  id: number;
  contract_no: string;
  total_amount: number;
  paid_amount: number;
  invoiced_amount: number;
}

interface SalesContract {
  id: number;
  contract_no: string;
  total_amount: number;
  received_amount: number;
  invoiced_amount: number;
}

interface ContractLine {
  contract_id: number;
  quantity: number;
  delivered_quantity?: number;  // For purchase
  shipped_quantity?: number;    // For sales
}

interface DashboardPurchaseStats {
  pendingDeliveryCount: number;
  pendingPaymentAmount: number;
  pendingInvoiceAmount: number;
}

interface DashboardSalesStats {
  pendingShipmentCount: number;
  pendingReceiptAmount: number;
  pendingInvoiceAmount: number;
}

/**
 * 计算采购执行概览统计
 * Property 10: Dashboard 统计数据一致性
 * *For any* Dashboard 统计查询，待付款金额应等于所有采购合同的(合同总额 - 已付款金额)之和
 */
export function calculatePurchaseStats(
  contracts: PurchaseContract[],
  lines: ContractLine[]
): DashboardPurchaseStats {
  // 待付款金额：所有采购合同的 (合同总额 - 已付款金额) 之和
  const pendingPaymentAmount = contracts
    .filter(c => c.total_amount > (c.paid_amount || 0))
    .reduce((sum, c) => sum + (c.total_amount - (c.paid_amount || 0)), 0);
  
  // 待到票金额：所有采购合同的 (合同总额 - 已到票金额) 之和
  const pendingInvoiceAmount = contracts
    .filter(c => c.total_amount > (c.invoiced_amount || 0))
    .reduce((sum, c) => sum + (c.total_amount - (c.invoiced_amount || 0)), 0);
  
  // 待入库合同数：有明细行但未全部入库的采购合同数
  const contractsWithLines = new Set(lines.map(l => l.contract_id));
  const pendingDeliveryCount = contracts.filter(c => {
    if (!contractsWithLines.has(c.id)) return false;
    const contractLines = lines.filter(l => l.contract_id === c.id);
    const totalQuantity = contractLines.reduce((sum, l) => sum + l.quantity, 0);
    const deliveredQuantity = contractLines.reduce((sum, l) => sum + (l.delivered_quantity || 0), 0);
    return totalQuantity > deliveredQuantity;
  }).length;
  
  return {
    pendingDeliveryCount,
    pendingPaymentAmount,
    pendingInvoiceAmount
  };
}

/**
 * 计算销售执行概览统计
 * Property 10: Dashboard 统计数据一致性
 */
export function calculateSalesStats(
  contracts: SalesContract[],
  lines: ContractLine[]
): DashboardSalesStats {
  // 待收款金额：所有销售合同的 (合同总额 - 已收款金额) 之和
  const pendingReceiptAmount = contracts
    .filter(c => c.total_amount > (c.received_amount || 0))
    .reduce((sum, c) => sum + (c.total_amount - (c.received_amount || 0)), 0);
  
  // 待开票金额：所有销售合同的 (合同总额 - 已开票金额) 之和
  const pendingInvoiceAmount = contracts
    .filter(c => c.total_amount > (c.invoiced_amount || 0))
    .reduce((sum, c) => sum + (c.total_amount - (c.invoiced_amount || 0)), 0);
  
  // 待发货合同数：有明细行但未全部发货的销售合同数
  const contractsWithLines = new Set(lines.map(l => l.contract_id));
  const pendingShipmentCount = contracts.filter(c => {
    if (!contractsWithLines.has(c.id)) return false;
    const contractLines = lines.filter(l => l.contract_id === c.id);
    const totalQuantity = contractLines.reduce((sum, l) => sum + l.quantity, 0);
    const shippedQuantity = contractLines.reduce((sum, l) => sum + (l.shipped_quantity || 0), 0);
    return totalQuantity > shippedQuantity;
  }).length;
  
  return {
    pendingShipmentCount,
    pendingReceiptAmount,
    pendingInvoiceAmount
  };
}

/**
 * 直接计算待付款金额（用于验证）
 */
export function calculatePendingPaymentDirect(contracts: PurchaseContract[]): number {
  return contracts.reduce((sum, c) => {
    const pending = c.total_amount - (c.paid_amount || 0);
    return sum + (pending > 0 ? pending : 0);
  }, 0);
}

/**
 * 直接计算待收款金额（用于验证）
 */
export function calculatePendingReceiptDirect(contracts: SalesContract[]): number {
  return contracts.reduce((sum, c) => {
    const pending = c.total_amount - (c.received_amount || 0);
    return sum + (pending > 0 ? pending : 0);
  }, 0);
}

describe('Dashboard Statistics Consistency - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.1**
   * 
   * *For any* set of purchase contracts, pending payment amount should equal
   * sum of (total_amount - paid_amount) for contracts where total > paid
   */
  it('Property 10a: pending payment amount equals sum of unpaid amounts', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            total_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
            paid_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
            invoiced_amount: fc.double({ min: 0, max: 1000000, noNaN: true })
          }),
          { minLength: 0, maxLength: 50 }
        ),
        (contracts) => {
          const stats = calculatePurchaseStats(contracts, []);
          const directCalculation = calculatePendingPaymentDirect(contracts);
          
          // Allow small floating point differences
          expect(Math.abs(stats.pendingPaymentAmount - directCalculation)).toBeLessThan(0.01);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.2**
   * 
   * *For any* set of sales contracts, pending receipt amount should equal
   * sum of (total_amount - received_amount) for contracts where total > received
   */
  it('Property 10b: pending receipt amount equals sum of unreceived amounts', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 10000 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            total_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
            received_amount: fc.double({ min: 0, max: 1000000, noNaN: true }),
            invoiced_amount: fc.double({ min: 0, max: 1000000, noNaN: true })
          }),
          { minLength: 0, maxLength: 50 }
        ),
        (contracts) => {
          const stats = calculateSalesStats(contracts, []);
          const directCalculation = calculatePendingReceiptDirect(contracts);
          
          // Allow small floating point differences
          expect(Math.abs(stats.pendingReceiptAmount - directCalculation)).toBeLessThan(0.01);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.1**
   * 
   * *For any* fully paid contracts, they should not contribute to pending payment
   */
  it('Property 10c: fully paid contracts should not contribute to pending payment', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.double({ min: 0.01, max: 1000000, noNaN: true }).map(total => ({
            id: Math.floor(Math.random() * 10000),
            contract_no: `PO-${Math.floor(Math.random() * 1000)}`,
            total_amount: total,
            paid_amount: total + Math.random() * 100, // Paid >= total
            invoiced_amount: 0
          })),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const stats = calculatePurchaseStats(contracts, []);
          
          // All contracts are fully paid, so pending should be 0
          expect(stats.pendingPaymentAmount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.2**
   * 
   * *For any* fully received contracts, they should not contribute to pending receipt
   */
  it('Property 10d: fully received contracts should not contribute to pending receipt', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.double({ min: 0.01, max: 1000000, noNaN: true }).map(total => ({
            id: Math.floor(Math.random() * 10000),
            contract_no: `SO-${Math.floor(Math.random() * 1000)}`,
            total_amount: total,
            received_amount: total + Math.random() * 100, // Received >= total
            invoiced_amount: 0
          })),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const stats = calculateSalesStats(contracts, []);
          
          // All contracts are fully received, so pending should be 0
          expect(stats.pendingReceiptAmount).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.1**
   * 
   * *For any* contracts with no payment, pending amount should equal total amount
   */
  it('Property 10e: unpaid contracts should have full amount as pending', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.double({ min: 0.01, max: 1000000, noNaN: true }).map(total => ({
            id: Math.floor(Math.random() * 10000),
            contract_no: `PO-${Math.floor(Math.random() * 1000)}`,
            total_amount: total,
            paid_amount: 0,
            invoiced_amount: 0
          })),
          { minLength: 1, maxLength: 20 }
        ),
        (contracts) => {
          const stats = calculatePurchaseStats(contracts, []);
          const totalSum = contracts.reduce((sum, c) => sum + c.total_amount, 0);
          
          // All contracts are unpaid, so pending should equal total
          expect(Math.abs(stats.pendingPaymentAmount - totalSum)).toBeLessThan(0.01);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.1**
   * 
   * *For any* contracts with lines, pending delivery count should be correct
   */
  it('Property 10f: pending delivery count should match contracts with incomplete delivery', () => {
    fc.assert(
      fc.property(
        // Generate contracts
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 100 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            total_amount: fc.double({ min: 100, max: 10000, noNaN: true }),
            paid_amount: fc.double({ min: 0, max: 10000, noNaN: true }),
            invoiced_amount: fc.double({ min: 0, max: 10000, noNaN: true })
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (contracts) => {
          // Generate lines for each contract
          const lines: ContractLine[] = contracts.flatMap(c => [{
            contract_id: c.id,
            quantity: 10,
            delivered_quantity: Math.floor(Math.random() * 11) // 0-10
          }]);
          
          const stats = calculatePurchaseStats(contracts, lines);
          
          // Count contracts with incomplete delivery manually
          const expectedCount = contracts.filter(c => {
            const contractLines = lines.filter(l => l.contract_id === c.id);
            const totalQty = contractLines.reduce((sum, l) => sum + l.quantity, 0);
            const deliveredQty = contractLines.reduce((sum, l) => sum + (l.delivered_quantity || 0), 0);
            return totalQty > deliveredQty;
          }).length;
          
          expect(stats.pendingDeliveryCount).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 10: Dashboard 统计数据一致性**
   * **Validates: Requirements 7.2**
   * 
   * *For any* contracts with lines, pending shipment count should be correct
   */
  it('Property 10g: pending shipment count should match contracts with incomplete shipment', () => {
    fc.assert(
      fc.property(
        // Generate contracts
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 100 }),
            contract_no: fc.string({ minLength: 1, maxLength: 20 }),
            total_amount: fc.double({ min: 100, max: 10000, noNaN: true }),
            received_amount: fc.double({ min: 0, max: 10000, noNaN: true }),
            invoiced_amount: fc.double({ min: 0, max: 10000, noNaN: true })
          }),
          { minLength: 1, maxLength: 10 }
        ),
        (contracts) => {
          // Generate lines for each contract
          const lines: ContractLine[] = contracts.flatMap(c => [{
            contract_id: c.id,
            quantity: 10,
            shipped_quantity: Math.floor(Math.random() * 11) // 0-10
          }]);
          
          const stats = calculateSalesStats(contracts, lines);
          
          // Count contracts with incomplete shipment manually
          const expectedCount = contracts.filter(c => {
            const contractLines = lines.filter(l => l.contract_id === c.id);
            const totalQty = contractLines.reduce((sum, l) => sum + l.quantity, 0);
            const shippedQty = contractLines.reduce((sum, l) => sum + (l.shipped_quantity || 0), 0);
            return totalQty > shippedQty;
          }).length;
          
          expect(stats.pendingShipmentCount).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * Edge case: Empty contracts array
   */
  it('Property 10 (edge case): empty contracts should return zero stats', () => {
    const purchaseStats = calculatePurchaseStats([], []);
    const salesStats = calculateSalesStats([], []);
    
    expect(purchaseStats.pendingDeliveryCount).toBe(0);
    expect(purchaseStats.pendingPaymentAmount).toBe(0);
    expect(purchaseStats.pendingInvoiceAmount).toBe(0);
    
    expect(salesStats.pendingShipmentCount).toBe(0);
    expect(salesStats.pendingReceiptAmount).toBe(0);
    expect(salesStats.pendingInvoiceAmount).toBe(0);
  });

  /**
   * Edge case: Contracts with zero total amount
   */
  it('Property 10 (edge case): contracts with zero total should not contribute to pending', () => {
    const contracts: PurchaseContract[] = [
      { id: 1, contract_no: 'PO-001', total_amount: 0, paid_amount: 0, invoiced_amount: 0 }
    ];
    
    const stats = calculatePurchaseStats(contracts, []);
    
    expect(stats.pendingPaymentAmount).toBe(0);
    expect(stats.pendingInvoiceAmount).toBe(0);
  });
});
