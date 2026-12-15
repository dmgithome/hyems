import { describe, expect, it } from 'vitest';
import * as DraftLinesEditor from '../components/ContractDraftLinesEditor';
import type { ContractDraftLineItem } from '../components/ContractDraftLinesEditor';

const baseLine: ContractDraftLineItem = {
  client_key: 'draft-1',
  product_model_id: 1,
  product_name: 'Test Product',
  quantity: 2,
  unit_price: 10,
  amount: 20,
  delivered_quantity: 0,
};

describe('ContractDraftLinesEditor patch validation', () => {
  it('keeps existing line unchanged when quantity becomes zero', () => {
    const result = (DraftLinesEditor as any).applyValidatedLinePatch(baseLine, { quantity: 0 });

    expect(result).toEqual(baseLine);
  });

  it('keeps existing line unchanged when unit price becomes negative', () => {
    const result = (DraftLinesEditor as any).applyValidatedLinePatch(baseLine, { unit_price: -1 });

    expect(result).toEqual(baseLine);
  });

  it('recalculates amount when patch is valid', () => {
    const result = (DraftLinesEditor as any).applyValidatedLinePatch(baseLine, { quantity: 3, unit_price: 12.5 });

    expect(result).toMatchObject({
      quantity: 3,
      unit_price: 12.5,
      amount: 37.5,
    });
  });

  it('ignores blank placeholder rows when calculating total draft amount', () => {
    const emptyRow = DraftLinesEditor.createEmptyDraftLine('purchase');
    const total = DraftLinesEditor.calculateDraftLinesAmount([baseLine, { ...emptyRow, unit_price: 999, amount: 999 }]);

    expect(total).toBe(20);
  });
});
