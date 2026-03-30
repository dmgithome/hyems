import React, { useMemo, useState } from 'react';
import { Plus, Edit, Trash2, Package } from 'lucide-react';
import { ProductModel } from '../types';
import { Modal } from './Modal';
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
  const [lineModalOpen, setLineModalOpen] = useState(false);
  const [editingLineKey, setEditingLineKey] = useState<string | null>(null);
  const [formData, setFormData] = useState<ContractDraftLineItem>(() => toDraftContractLine(type));

  const totalQuantity = useMemo(() => lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0), [lines]);
  const totalExecuted = useMemo(
    () => lines.reduce((sum, line) => sum + getLineExecutedQuantity(type, line), 0),
    [lines, type]
  );
  const totalAmount = useMemo(() => calculateDraftLinesAmount(lines), [lines]);

  const openCreate = () => {
    setEditingLineKey(null);
    setFormData(toDraftContractLine(type));
    setLineModalOpen(true);
  };

  const openEdit = (line: ContractDraftLineItem) => {
    setEditingLineKey(line.client_key);
    setFormData(toDraftContractLine(type, line));
    setLineModalOpen(true);
  };

  const handleDelete = (lineKey: string) => {
    onChange(lines.filter((line) => line.client_key !== lineKey));
  };

  const submitLine = () => {
    if (!formData.product_model_id) return;
    if (formData.quantity <= 0) return;
    if (formData.unit_price < 0) return;

    const product = products.find((item) => item.id === formData.product_model_id);
    const nextLine: ContractDraftLineItem = {
      ...formData,
      product_name: product?.model_name || formData.product_name || '',
      amount: Number((formData.quantity * formData.unit_price).toFixed(2)),
      client_key: editingLineKey || formData.client_key || createClientKey(),
    };

    if (editingLineKey) {
      onChange(lines.map((line) => (line.client_key === editingLineKey ? nextLine : line)));
    } else {
      onChange([...lines, nextLine]);
    }
    setLineModalOpen(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-bold text-slate-800">合同明细</h4>
          <p className="text-xs text-slate-500">
            {type === 'purchase' ? '新增采购合同时先录入明细，总额会按明细与调整项自动汇总。' : '销售合同也在这里统一维护明细，总额会按明细与调整项自动汇总。'}
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700"
        >
          <Plus size={14} /> 添加明细
        </button>
      </div>

      {lines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center text-slate-400">
          <Package size={36} className="mx-auto mb-3 opacity-50" />
          <div className="text-sm">暂无合同明细</div>
          <div className="mt-1 text-xs">请先添加至少一条明细。</div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">产品</th>
                <th className="px-4 py-3 text-right">数量</th>
                <th className="px-4 py-3 text-right">{type === 'purchase' ? '已入库' : '已出库'}</th>
                <th className="px-4 py-3 text-right">单价</th>
                <th className="px-4 py-3 text-right">金额</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {lines.map((line) => {
                const executed = getLineExecutedQuantity(type, line);
                const blocked = executed > 0;
                return (
                  <tr key={line.client_key}>
                    <td className="px-4 py-3 font-medium text-slate-800">{line.product_name || '-'}</td>
                    <td className="px-4 py-3 text-right">{line.quantity}</td>
                    <td className="px-4 py-3 text-right">{executed}</td>
                    <td className="px-4 py-3 text-right">¥{Number(line.unit_price || 0).toLocaleString()}</td>
                    <td className="px-4 py-3 text-right font-medium">¥{Number(line.amount || 0).toLocaleString()}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(line)}
                          disabled={blocked}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Edit size={12} /> 编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(line.client_key)}
                          disabled={blocked}
                          className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 size={12} /> 删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="bg-slate-50 font-medium text-slate-700">
              <tr>
                <td className="px-4 py-3">合计</td>
                <td className="px-4 py-3 text-right">{totalQuantity}</td>
                <td className="px-4 py-3 text-right">{totalExecuted}</td>
                <td className="px-4 py-3" />
                <td className="px-4 py-3 text-right">¥{Number(totalAmount || 0).toLocaleString()}</td>
                <td className="px-4 py-3" />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <Modal
        isOpen={lineModalOpen}
        onClose={() => setLineModalOpen(false)}
        title={editingLineKey ? '编辑合同明细' : '添加合同明细'}
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">产品</label>
            <select
              value={formData.product_model_id}
              onChange={(e) => {
                const productId = Number(e.target.value);
                const product = products.find((item) => item.id === productId);
                setFormData((prev) => ({
                  ...prev,
                  product_model_id: productId,
                  product_name: product?.model_name || '',
                  unit_price: product?.standard_price ?? prev.unit_price,
                }));
              }}
              disabled={Boolean(editingLineKey && formData.id)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
            >
              <option value={0}>选择产品...</option>
              {productsLoading ? (
                <option disabled>加载中...</option>
              ) : (
                products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.model_name} ({product.model_code})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">数量</label>
              <input
                type="number"
                min="1"
                value={formData.quantity}
                onChange={(e) => setFormData((prev) => ({ ...prev, quantity: Number(e.target.value) }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">单价</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={formData.unit_price}
                onChange={(e) => setFormData((prev) => ({ ...prev, unit_price: Number(e.target.value) }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">小计</span>
              <span className="font-bold text-slate-900">¥{Number(formData.quantity * formData.unit_price).toLocaleString()}</span>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setLineModalOpen(false)}
              className="rounded-lg bg-slate-100 px-4 py-2 text-slate-600 hover:bg-slate-200"
            >
              取消
            </button>
            <button
              type="button"
              onClick={submitLine}
              disabled={!formData.product_model_id || formData.quantity <= 0 || formData.unit_price < 0}
              className="rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {editingLineKey ? '保存' : '添加'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
