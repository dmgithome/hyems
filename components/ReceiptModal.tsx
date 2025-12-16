import React, { useState, useEffect } from 'react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { toast } from 'sonner';

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  contractId: number;
  contractTotal: number;
  receivedAmount: number;
  onSuccess: () => void;
}

/**
 * 收款登记弹窗组件
 * Requirements: 4.2, 8.2
 * - 收款登记表单
 * - 金额、日期、方式、备注字段
 * - 使用弹窗表单而非跳转页面
 */
export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  isOpen,
  onClose,
  contractId,
  contractTotal,
  receivedAmount,
  onSuccess,
}) => {
  const [form, setForm] = useState({
    amount: 0,
    receipt_date: new Date().toISOString().split('T')[0],
    receipt_method: '银行转账',
    bank_info: '',
    remarks: '',
  });
  const [submitting, setSubmitting] = useState(false);

  // 计算剩余应收金额
  const remainingAmount = contractTotal - receivedAmount;

  // 重置表单
  const resetForm = () => {
    setForm({
      amount: 0,
      receipt_date: new Date().toISOString().split('T')[0],
      receipt_method: '银行转账',
      bank_info: '',
      remarks: '',
    });
  };

  // 弹窗关闭时重置表单
  useEffect(() => {
    if (!isOpen) {
      resetForm();
    }
  }, [isOpen]);


  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // 验证金额
    if (form.amount <= 0) {
      toast.error('金额必须大于0');
      return;
    }

    setSubmitting(true);
    try {
      await api.createReceiptRecord(contractId, {
        ...form,
        operator: '当前用户',
      });
      toast.success('收款登记成功');
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || '收款登记失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    if (!submitting) {
      onClose();
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="登记收款">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* 金额 */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            金额 <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={form.amount || ''}
            onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
            placeholder={`剩余应收: ¥${remainingAmount.toLocaleString()}`}
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
            disabled={submitting}
          />
          {remainingAmount > 0 && (
            <p className="mt-1 text-xs text-slate-500">
              合同总额: ¥{contractTotal.toLocaleString()} | 已收: ¥{receivedAmount.toLocaleString()} | 剩余: ¥{remainingAmount.toLocaleString()}
            </p>
          )}
        </div>

        {/* 日期和方式 */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              收款日期 <span className="text-red-500">*</span>
            </label>
            <input
              type="date"
              value={form.receipt_date}
              onChange={(e) => setForm({ ...form, receipt_date: e.target.value })}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
              disabled={submitting}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              收款方式 <span className="text-red-500">*</span>
            </label>
            <select
              value={form.receipt_method}
              onChange={(e) => setForm({ ...form, receipt_method: e.target.value })}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
              disabled={submitting}
            >
              <option value="银行转账">银行转账</option>
              <option value="支票">支票</option>
              <option value="现金">现金</option>
            </select>
          </div>
        </div>

        {/* 银行流水号 */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">银行流水号</label>
          <input
            type="text"
            value={form.bank_info}
            onChange={(e) => setForm({ ...form, bank_info: e.target.value })}
            placeholder="可选，填写银行流水号便于对账"
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
            disabled={submitting}
          />
        </div>

        {/* 备注 */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">备注</label>
          <textarea
            value={form.remarks}
            onChange={(e) => setForm({ ...form, remarks: e.target.value })}
            rows={2}
            placeholder="可选，填写收款相关备注"
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none resize-none"
            disabled={submitting}
          />
        </div>

        {/* 按钮 */}
        <div className="flex justify-end gap-3 pt-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="px-4 py-2 text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting ? '提交中...' : '确认收款'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
