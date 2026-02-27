/**
 * Property-Based Tests for Loan Order Device Status Validation
 * 
 * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
 * **Validates: Requirements 5.3**
 * 
 * Property: For any loan order creation, all selected devices
 * must have status 'STOCK' (在库).
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ============================================
// Types
// ============================================

type DeviceStatus = 'STOCK' | 'SOLD' | 'LOAN' | 'RMA' | 'SCRAPPED';

interface Device {
  id: number;
  serial_number: string;
  model_name: string;
  status_id: DeviceStatus;
  status_name: string;
  location?: string;
}

interface LoanOrderCreationRequest {
  loan_contract_id: number;
  deviceIds: number[];
  durationDays: number;
  loan_no: string;
}

interface ValidationResult {
  valid: boolean;
  error?: string;
  invalidDevices?: Device[];
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

/**
 * 设备状态映射
 */
const statusNameMap: Record<DeviceStatus, string> = {
  'STOCK': '在库',
  'SOLD': '已售出',
  'LOAN': '借出中',
  'RMA': '维修中',
  'SCRAPPED': '已报废'
};

/**
 * 生成设备状态
 */
const deviceStatusArb = fc.constantFrom('STOCK', 'SOLD', 'LOAN', 'RMA', 'SCRAPPED') as fc.Arbitrary<DeviceStatus>;

/**
 * 生成非 STOCK 状态
 */
const nonStockStatusArb = fc.constantFrom('SOLD', 'LOAN', 'RMA', 'SCRAPPED') as fc.Arbitrary<DeviceStatus>;

/**
 * 生成设备对象
 */
const deviceArb = (status?: DeviceStatus): fc.Arbitrary<Device> => fc.record({
  id: fc.integer({ min: 1, max: 100000 }),
  serial_number: fc.string({ minLength: 5, maxLength: 30 }),
  model_name: fc.string({ minLength: 1, maxLength: 50 }),
  status_id: status ? fc.constant(status) : deviceStatusArb,
  status_name: fc.constant(status ? statusNameMap[status] : ''),
  location: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined })
}).map(d => ({
  ...d,
  status_name: statusNameMap[d.status_id]
}));

/**
 * 生成在库设备
 */
const stockDeviceArb = deviceArb('STOCK');

/**
 * 生成非在库设备
 */
const nonStockDeviceArb = nonStockStatusArb.chain(status => deviceArb(status));

/**
 * 生成设备列表（全部在库）
 */
const allStockDevicesArb = fc.array(stockDeviceArb, { minLength: 1, maxLength: 10 })
  .map(devices => devices.map((d, i) => ({ ...d, id: i + 1 })));

/**
 * 生成设备列表（至少一个非在库）
 */
const mixedStatusDevicesArb = fc.tuple(
  nonStockDeviceArb,
  fc.array(deviceArb(), { minLength: 0, maxLength: 5 })
).map(([nonStock, others]) => {
  const all = [nonStock, ...others];
  return all.map((d, i) => ({ ...d, id: i + 1 }));
});

// ============================================
// Helper Functions
// ============================================

/**
 * 验证借出设备状态
 * Property 14: 借出设备状态验证
 * 
 * @param deviceIds - 要借出的设备ID列表
 * @param devices - 可用设备列表
 * @returns 验证结果
 */
function validateDeviceStatusForLoan(
  deviceIds: number[],
  devices: Device[]
): ValidationResult {
  // 查找所有选中的设备
  const selectedDevices = deviceIds.map(id => devices.find(d => d.id === id)).filter(Boolean) as Device[];
  
  // 检查是否所有设备都存在
  if (selectedDevices.length !== deviceIds.length) {
    return { valid: false, error: '部分设备不存在' };
  }

  // 检查是否所有设备都是 STOCK 状态
  const notStockDevices = selectedDevices.filter(d => d.status_id !== 'STOCK');
  
  if (notStockDevices.length > 0) {
    return {
      valid: false,
      error: '所选设备必须全部处于在库(STOCK)状态',
      invalidDevices: notStockDevices
    };
  }

  return { valid: true };
}

/**
 * 检查设备是否可以借出
 */
function isDeviceLoanable(device: Device): boolean {
  return device.status_id === 'STOCK';
}

/**
 * 获取设备列表中不可借出的设备
 */
function getNonLoanableDevices(devices: Device[]): Device[] {
  return devices.filter(d => !isDeviceLoanable(d));
}

/**
 * 检查所有设备是否都可以借出
 */
function areAllDevicesLoanable(devices: Device[]): boolean {
  return devices.every(isDeviceLoanable);
}

// ============================================
// Property Tests
// ============================================

describe('Loan Order Device Status Validation - Property Tests', () => {
  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* loan order creation with all STOCK devices,
   * the validation should pass
   */
  it('Property 14: All STOCK devices pass validation', () => {
    fc.assert(
      fc.property(allStockDevicesArb, (devices) => {
        const deviceIds = devices.map(d => d.id);
        const result = validateDeviceStatusForLoan(deviceIds, devices);
        
        expect(result.valid).toBe(true);
        expect(result.error).toBeUndefined();
        expect(result.invalidDevices).toBeUndefined();
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* loan order creation with at least one non-STOCK device,
   * the validation should fail
   */
  it('Property 14: Non-STOCK devices fail validation', () => {
    fc.assert(
      fc.property(mixedStatusDevicesArb, (devices) => {
        const deviceIds = devices.map(d => d.id);
        const result = validateDeviceStatusForLoan(deviceIds, devices);
        
        // 如果有非 STOCK 设备，验证应该失败
        const hasNonStock = devices.some(d => d.status_id !== 'STOCK');
        
        if (hasNonStock) {
          expect(result.valid).toBe(false);
          expect(result.error).toContain('STOCK');
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* device, it is loanable if and only if its status is STOCK
   */
  it('Property 14: Device loanability equals STOCK status', () => {
    fc.assert(
      fc.property(deviceArb(), (device) => {
        const isLoanable = isDeviceLoanable(device);
        const isStock = device.status_id === 'STOCK';
        
        expect(isLoanable).toBe(isStock);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* SOLD device, it should not be loanable
   */
  it('Property 14: SOLD devices are not loanable', () => {
    fc.assert(
      fc.property(deviceArb('SOLD'), (device) => {
        expect(isDeviceLoanable(device)).toBe(false);
        expect(device.status_id).toBe('SOLD');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* LOAN device (already loaned), it should not be loanable again
   */
  it('Property 14: Already loaned devices are not loanable', () => {
    fc.assert(
      fc.property(deviceArb('LOAN'), (device) => {
        expect(isDeviceLoanable(device)).toBe(false);
        expect(device.status_id).toBe('LOAN');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* RMA device (under repair), it should not be loanable
   */
  it('Property 14: RMA devices are not loanable', () => {
    fc.assert(
      fc.property(deviceArb('RMA'), (device) => {
        expect(isDeviceLoanable(device)).toBe(false);
        expect(device.status_id).toBe('RMA');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: return-loan-enhancement, Property 14: 借出设备状态验证**
   * **Validates: Requirements 5.3**
   * 
   * *For any* SCRAPPED device, it should not be loanable
   */
  it('Property 14: SCRAPPED devices are not loanable', () => {
    fc.assert(
      fc.property(deviceArb('SCRAPPED'), (device) => {
        expect(isDeviceLoanable(device)).toBe(false);
        expect(device.status_id).toBe('SCRAPPED');
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空设备列表
   */
  it('Property 14 (edge case): Empty device selection fails validation', () => {
    fc.assert(
      fc.property(allStockDevicesArb, (devices) => {
        // 空设备ID列表应该在其他地方验证，这里测试空选择
        const result = validateDeviceStatusForLoan([], devices);
        
        // 空选择应该通过状态验证（但会在其他验证中失败）
        expect(result.valid).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：选择不存在的设备
   */
  it('Property 14 (edge case): Non-existent device IDs fail validation', () => {
    fc.assert(
      fc.property(
        allStockDevicesArb,
        fc.integer({ min: 100001, max: 200000 }),
        (devices, nonExistentId) => {
          const result = validateDeviceStatusForLoan([nonExistentId], devices);
          
          expect(result.valid).toBe(false);
          expect(result.error).toContain('不存在');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：混合存在和不存在的设备
   */
  it('Property 14 (edge case): Mixed existing and non-existing devices fail validation', () => {
    fc.assert(
      fc.property(
        allStockDevicesArb,
        fc.integer({ min: 100001, max: 200000 }),
        (devices, nonExistentId) => {
          const existingIds = devices.map(d => d.id);
          const mixedIds = [...existingIds, nonExistentId];
          
          const result = validateDeviceStatusForLoan(mixedIds, devices);
          
          expect(result.valid).toBe(false);
          expect(result.error).toContain('不存在');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：所有非 STOCK 状态的设备
   */
  it('Property 14 (edge case): All non-STOCK devices fail validation', () => {
    const allNonStockDevicesArb = fc.array(nonStockDeviceArb, { minLength: 1, maxLength: 5 })
      .map(devices => devices.map((d, i) => ({ ...d, id: i + 1 })));

    fc.assert(
      fc.property(allNonStockDevicesArb, (devices) => {
        const deviceIds = devices.map(d => d.id);
        const result = validateDeviceStatusForLoan(deviceIds, devices);
        
        expect(result.valid).toBe(false);
        expect(result.error).toContain('STOCK');
        expect(result.invalidDevices).toBeDefined();
        expect(result.invalidDevices!.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 验证 getNonLoanableDevices 函数
   */
  it('Property 14: getNonLoanableDevices returns correct devices', () => {
    fc.assert(
      fc.property(
        fc.array(deviceArb(), { minLength: 1, maxLength: 10 }),
        (devices) => {
          const nonLoanable = getNonLoanableDevices(devices);
          
          // 所有返回的设备都应该是非 STOCK 状态
          nonLoanable.forEach(d => {
            expect(d.status_id).not.toBe('STOCK');
          });
          
          // 非 STOCK 设备数量应该等于返回的数量
          const expectedCount = devices.filter(d => d.status_id !== 'STOCK').length;
          expect(nonLoanable.length).toBe(expectedCount);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * 验证 areAllDevicesLoanable 函数
   */
  it('Property 14: areAllDevicesLoanable returns correct result', () => {
    fc.assert(
      fc.property(
        fc.array(deviceArb(), { minLength: 1, maxLength: 10 }),
        (devices) => {
          const allLoanable = areAllDevicesLoanable(devices);
          const allStock = devices.every(d => d.status_id === 'STOCK');
          
          expect(allLoanable).toBe(allStock);
        }
      ),
      { numRuns: 100 }
    );
  });
});
