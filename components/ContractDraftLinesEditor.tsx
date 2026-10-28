import React, { useMemo, useState } from 'react';
import { ProductModel } from '../types';
import type { ContractLineDraftInput } from '../shared/schemas/contract';

export interface ContractDraftLineItem extends ContractLineDraftInput {
  client_key: string;
  amount: number;
  delivered_quantity?: number;
  shipped_quantity?: number;
}

interface ContractDraftLinesEditorProps {
  type: 'purchase' | 'sales';
  lines: ContractDraftLineItem[];
  products: ProductModel[];
  productsLoading?: boolean;
  onChange: (lines: ContractDraftLineItem[]) => void;
}

const createClientKey = () => `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const getLineExecutedQuantity = (type: 'purchase' | 'sales', line: ContractDraftLineItem) =>
  type === 'purchase' ? Number(line.delivered_quantity || 0) : Number(line.shipped_quantity || 0);

const createEmptyLine = (type: 'purchase' | 'sales'): ContractDraftLineItem => ({
  client_key: createClientKey(),
  product_model_id: 0,
  product_name: '',
  quantity: 1,
  unit_price: 0,
  amount: 0,
  delivered_quantity: type === 'purchase' ? 0 : undefined,
  shipped_quantity: type === 'sales' ? 0 : undefined,
});

export const applyValidatedLinePatch = (
  line: ContractDraftLineItem,
  patch: Partial<ContractDraftLineItem>
): ContractDraftLineItem => {
  const next = { ...line, ...patch };
  const quantity = Number(next.quantity || 0);
  const unitPrice = Number(next.unit_price || 0);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return line;
  }

  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    return line;
  }

  next.quantity = quantity;
  next.unit_price = unitPrice;
  next.amount = Number((quantity * unitPrice).toFixed(2));
  return next;
};

export const toDraftContractLine = (
  type: 'purchase' | 'sales',
  line?: Partial<ContractDraftLineItem> & Partial<{ id: number; product_model_id: number; product_name: string; quantity: number; unit_price: number; amount: number; delivered_quantity: number; shipped_quantity: number }>
): ContractDraftLineItem => ({
  client_key: line?.client_key || createClientKey(),
  id: line?.id,
  product_model_id: Number(line?.product_model_id || 0),
  product_name: line?.product_name || '',
  quantity: Number(line?.quantity || 1),
  unit_price: Number(line?.unit_price || 0),
  amount: Number(line?.amount || 0),
  delivered_quantity: type === 'purchase' ? Number(line?.delivered_quantity || 0) : undefined,
  shipped_quantity: type === 'sales' ? Number(line?.shipped_quantity || 0) : undefined,
});

export const calculateDraftLinesAmount = (lines: ContractDraftLineItem[]) =>
  lines.reduce((sum, line) => sum + Number(line.amount || 0), 0);

export const ContractDraftLinesEditor: React.FC<ContractDraftLinesEditorProps> = ({
  type,
  lines,
  products,
  productsLoading,
  onChange,
}) => {
  const [pendingLine, setPendingLine] = useState<ContractDraftLineItem>(() => createEmptyLine(type));

  const totalQuantity = useMemo(() => lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0), [lines]);
  const totalExecuted = useMemo(
    () => lines.reduce((sum, line) => sum + getLineExecutedQuantity(type, line), 0),
    [lines, type]
  );
  const totalAmount = useMemo(() => calculateDraftLinesAmount(lines), [lines]);

  const handleExistingChange = (lineKey: string, patch: Partial<ContractDraftLineItem>) => {
    onChange(lines.map((line) => {
      if (line.client_key !== lineKey) return line;
      return applyValidatedLinePatch(line, patch);
    }));
  };

  const handleExistingProductChange = (lineKey: string, productId: number) => {
    const product = products.find((item) => item.id === productId);
    handleExistingChange(lineKey, {
      product_model_id: productId,
      product_name: product?.model_name || '',
      unit_price: product?.standard_price ?? 0,
    });
  };

  const handlePendingChange = (patch: Partial<ContractDraftLineItem>) => {
    setPendingLine((prev) => updateLine(prev, patch));
  };

  const handlePendingProductChange = (productId: number) => {
    const product = products.find((item) => item.id === productId);
    handlePendingChange({
      product_model_id: productId,
      product_name: product?.model_name || '',
      unit_price: product?.standard_price ?? 0,
    });
  };

  const handleDelete = (lineKey: string) => {
    onChange(lines.filter((line) => line.client_key !== lineKey));
  };

  const canAddPendingLine = pendingLine.product_model_id > 0 && pendingLine.quantity > 0 && pendingLine.unit_price >= 0;

  const appendPendingLine = () => {
    if (!canAddPendingLine) return;
    onChange([
      ...lines,
      {
        ...pendingLine,
        client_key: pendingLine.client_key || createClientKey(),
      },
    ]);
    setPendingLine(createEmptyLine(type));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">inline editor</div>
          <p className="text-sm text-[var(--ew-text-muted)]">
            {type === 'purchase' ? '采购合同在这里直接维护明细并联动总额。' : '销售合同在这里直接维护明细并联动总额。'}
          </p>
        </div>
        <button type="button" onClick={appendPendingLine} disabled={!canAddPendingLine} className={canAddPendingLine ? 'ew-btn-primary' : 'ew-btn-outline opacity-50 cursor-not-allowed'}>
          添加明细行
        </button>
      </div>

      <div className="ew-inline-table-shell overflow-x-auto">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th>产品</th>
              <th className="text-right">数量</th>
              <th className="text-right">{type === 'purchase' ? '已入库' : '已出库'}</th>
              <th className="text-right">单价</th>
              <th className="text-right">金额</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[var(--ew-text-muted)]">
                  暂无合同明细，请先在下方新增至少一条记录。
                </td>
              </tr>
            )}
            {lines.map((line) => {
              const executed = getLineExecutedQuantity(type, line);
              const locked = executed > 0;
              const productLocked = Boolean(line.id);
              return (
                <tr key={line.client_key} className={locked ? 'ew-row-accent-warning' : undefined}>
                  <td className="min-w-[240px] px-4 py-3">
                    <select
                      value={line.product_model_id}
                      onChange={(e) => handleExistingProductChange(line.client_key, Number(e.target.value))}
                      disabled={locked || productLocked}
                      className="ew-input"
                    >
                      <option value={0}>{productsLoading ? '加载中...' : '选择产品...'}</option>
                      {products.map((product) => (
                        <option key={product.id} value={product.id}>{product.model_name} ({product.model_code})</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <input
                      type="number"
                      min="1"
                      value={line.quantity}
                      disabled={locked}
                      onChange={(e) => handleExistingChange(line.client_key, { quantity: Number(e.target.value) })}
                      className="ew-input text-right"
                    />
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-[var(--ew-text-primary)]">{executed}</td>
                  <td className="px-4 py-3 text-right">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={line.unit_price}
                      disabled={locked}
                      onChange={(e) => handleExistingChange(line.client_key, { unit_price: Number(e.target.value) })}
                      className="ew-input text-right"
                    />
                  </td>
                  <td className="px-4 py-3 text-right font-semibold">¥{Number(line.amount || 0).toLocaleString()}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => handleDelete(line.client_key)} disabled={locked} className={locked ? 'ew-btn-outline opacity-40 cursor-not-allowed' : 'ew-btn-outline'}>
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            <tr className="ew-row-accent-success">
              <td className="min-w-[240px] px-4 py-3">
                <select
                  value={pendingLine.product_model_id}
                  onChange={(e) => handlePendingProductChange(Number(e.target.value))}
                  className="ew-input"
                >
                  <option value={0}>{productsLoading ? '加载中...' : '选择产品...'}</option>
                  {products.map((product) => (
                    <option key={product.id} value={product.id}>{product.model_name} ({product.model_code})</option>
                  ))}
                </select>
              </td>
              <td className="px-4 py-3 text-right">
                <input
                  type="number"
                  min="1"
                  value={pendingLine.quantity}
                  onChange={(e) => handlePendingChange({ quantity: Number(e.target.value) })}
                  className="ew-input text-right"
                />
              </td>
              <td className="px-4 py-3 text-right text-[var(--ew-text-muted)]">-</td>
              <td className="px-4 py-3 text-right">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={pendingLine.unit_price}
                  onChange={(e) => handlePendingChange({ unit_price: Number(e.target.value) })}
                  className="ew-input text-right"
                />
              </td>
              <td className="px-4 py-3 text-right font-semibold">¥{Number(pendingLine.amount || 0).toLocaleString()}</td>
              <td className="px-4 py-3">
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={appendPendingLine} disabled={!canAddPendingLine} className={canAddPendingLine ? 'ew-btn-secondary' : 'ew-btn-outline opacity-40 cursor-not-allowed'}>
                    新增
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td className="px-4 py-3 font-semibold">合计</td>
              <td className="px-4 py-3 text-right font-semibold">{totalQuantity}</td>
              <td className="px-4 py-3 text-right font-semibold">{totalExecuted}</td>
              <td className="px-4 py-3" />
              <td className="px-4 py-3 text-right font-semibold">¥{Number(totalAmount || 0).toLocaleString()}</td>
              <td className="px-4 py-3" />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};
