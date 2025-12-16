/**
 * Property-Based Tests for Progress Status Color Mapping
 * 
 * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
 * **Validates: Requirements 8.4**
 * 
 * Property: For any progress value:
 * - 100% should return "green"
 * - 0% should return "gray"
 * - Other values should return "yellow"
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { calculateProgress, getProgressColor, ProgressColor } from '../types';
import { getColorClass, getStatusText } from '../components/ProgressBar';

describe('Progress Status Color Mapping - Property Tests', () => {
  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* progress value of 100%, the color should be "green"
   */
  it('Property 11a: 100% progress should return green color', () => {
    fc.assert(
      fc.property(
        // Generate total amount (positive)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (total) => {
          // Current equals or exceeds total (100%+)
          const current = total + Math.random() * 100;
          const progress = calculateProgress(current, total);
          const color = getProgressColor(progress);
          
          expect(progress).toBeGreaterThanOrEqual(100);
          expect(color).toBe('green');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* progress value of exactly 100%, the color should be "green"
   */
  it('Property 11b: exactly 100% progress should return green color', () => {
    fc.assert(
      fc.property(
        // Generate total amount (positive)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (total) => {
          // Current equals total (exactly 100%)
          const progress = calculateProgress(total, total);
          const color = getProgressColor(progress);
          
          expect(progress).toBe(100);
          expect(color).toBe('green');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* progress value of 0%, the color should be "gray"
   */
  it('Property 11c: 0% progress should return gray color', () => {
    fc.assert(
      fc.property(
        // Generate total amount (positive)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (total) => {
          // Current is 0
          const progress = calculateProgress(0, total);
          const color = getProgressColor(progress);
          
          expect(progress).toBe(0);
          expect(color).toBe('gray');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* progress value between 1% and 99%, the color should be "yellow"
   */
  it('Property 11d: partial progress (1-99%) should return yellow color', () => {
    fc.assert(
      fc.property(
        // Generate total amount (at least 100 to ensure we can get 1-99%)
        fc.double({ min: 100, max: 1000000, noNaN: true }),
        (total) => {
          // Generate current between 1% and 99% of total
          const minCurrent = total * 0.01;
          const maxCurrent = total * 0.99;
          const current = minCurrent + Math.random() * (maxCurrent - minCurrent);
          
          const progress = calculateProgress(current, total);
          const color = getProgressColor(progress);
          
          // Progress should be between 1 and 99 (inclusive)
          expect(progress).toBeGreaterThanOrEqual(1);
          expect(progress).toBeLessThan(100);
          expect(color).toBe('yellow');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* color, getColorClass should return a valid CSS class
   */
  it('Property 11e: getColorClass should return valid CSS class for all colors', () => {
    const colors: ProgressColor[] = ['green', 'yellow', 'gray'];
    
    colors.forEach(color => {
      const cssClass = getColorClass(color);
      expect(cssClass).toBeTruthy();
      expect(typeof cssClass).toBe('string');
      expect(cssClass.startsWith('bg-')).toBe(true);
    });
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * *For any* color, getStatusText should return appropriate status text
   */
  it('Property 11f: getStatusText should return correct status text for all colors', () => {
    expect(getStatusText('green')).toBe('已完成');
    expect(getStatusText('yellow')).toBe('进行中');
    expect(getStatusText('gray')).toBe('未开始');
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * Edge case: Zero total should return 0% progress and gray color
   */
  it('Property 11 (edge case): zero total should return gray color', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1000000, noNaN: true }),
        (current) => {
          const progress = calculateProgress(current, 0);
          const color = getProgressColor(progress);
          
          expect(progress).toBe(0);
          expect(color).toBe('gray');
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * Property: calculateProgress should always return a value between 0 and 100
   * for valid business inputs (non-negative current and positive total)
   */
  it('Property 11g: calculateProgress should always return value between 0 and 100', () => {
    fc.assert(
      fc.property(
        // Current should be non-negative (valid business value)
        fc.double({ min: 0, max: 1000000, noNaN: true }),
        // Total should be positive (valid business value)
        fc.double({ min: 0.01, max: 1000000, noNaN: true }),
        (current, total) => {
          const progress = calculateProgress(current, total);
          
          expect(progress).toBeGreaterThanOrEqual(0);
          expect(progress).toBeLessThanOrEqual(100);
        }
      ),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: business-logic-enhancement, Property 11: 进度状态颜色映射**
   * **Validates: Requirements 8.4**
   * 
   * Property: getProgressColor should always return a valid ProgressColor
   */
  it('Property 11h: getProgressColor should always return valid ProgressColor', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        (progress) => {
          const color = getProgressColor(progress);
          
          expect(['green', 'yellow', 'gray']).toContain(color);
        }
      ),
      { numRuns: 100 }
    );
  });
});
