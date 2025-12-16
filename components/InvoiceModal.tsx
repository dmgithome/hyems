import React, { useState, useEffect } from 'react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { toast } from 'sonner';

interface InvoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  contractId: number;
  contractType: 'PURCHASE' | 'SALES';
  contractTotal: number;
  invoicedAmount: number;
  onSuccess: () => void;
}

/**
 * 发票登记弹窗组件
 * Requirements: 2.1, 4.1, 8.2
 * - 发票登记表单
 * - 支持采购到票和销售开票
 * - 发票号、金额、日期、类型、备注字段
 * - 使用弹窗表单而非跳转页面
 */
export const InvoiceModal: React.FC<InvoiceModalProps> = ({
  isOpen,
  onClose,
  contractId,
  contractType,
  contractTotal,
  invoicedAmount,
  onSuccess,
}) => {
  const [form, setForm] = useState({
    invoice_no: '',
    amount: 0,
    invoice_date: new Date().toISOString().split('T')[0],
    invoice_type: '增值税专用发票',
    remarks: '',
  });
  const [submitting, setSubmitting] = useState(false);

  // 判断是采购还是销售
  const isPurchase = contractType === 'PURCHASE';
  const title = isPurchase ? '登记到票' : '登记开票';
  const actionLabel = isPurchase ? '到票' : '开票';

  // 计算剩余待开票金额
  const remainingAmount = contractTotal - invoicedAmount;

  // 重置表单
  const resetForm = () => {
    setForm({
      invoice_no: '',
      amount: 0,
      invoice_date: new Date().toISOString().split('T')[0],
      invoice_type: '增值税专用发票',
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
    
    // 验证发票号
    if (!form.invoice_no.trim()) {
      toast.error('请输入发票号');
      return;
    }

    // 验证金额
    if (form.amount <= 0) {
      toast.error('金额必须大于0');
      return;
    }

    setSubmitting(true);
    try {
      await api.createInvoiceRecord(contractId, {
        ...form,
        contract_type: contractType,
        operator: '当前用户',
      });
      toast.success(`${actionLabel}登记成功`);
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || `${actionLabel}登记失败`);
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
    <Modal isOpen={isOpen} onClose={handleClose} title={title}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* 发票号 */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            发票号 <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            value={form.invoice_no}
            onChange={(e) => setForm({ ...form, invoice_no: e.target.value })}
            placeholder="请输入发票号码"
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
            disabled={submitting}
          />
        </div>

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
            placeholder={`剩余待${actionLabel}: ¥${remainingAmount.toLocaleString()}`}
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
            disabled={submitting}
          />
          {remainingAmount > 0 && (
            <p className="mt-1 text-xs text-slate-500">
              合同总额: ¥{contractTotal.toLocaleString()} | 已{actionLabel}: ¥{invoicedAmount.toLocaleString()} | 剩余: ¥{remainingAmount.toLocaleString()}
            </p>
          )}
        </div>

        {/* 日期和类型 */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              发票日期 <span className="text-red-500">*</span>
            </label>
            <input
              type="date"
              value={form.invoice_date}
              onChange={(e) => setForm({ ...form, invoice_date: e.target.value })}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
              disabled={submitting}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              发票类型 <span className="text-red-500">*</span>
            </label>
            <select
              value={form.invoice_type}
              onChange={(e) => setForm({ ...form, invoice_type: e.target.value })}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
              disabled={submitting}
            >
              <option value="增值税专用发票">增值税专用发票</option>
              <option value="增值税普通发票">增值税普通发票</option>
            </select>
          </div>
        </div>

        {/* 备注 */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">备注</label>
          <textarea
            value={form.remarks}
            onChange={(e) => setForm({ ...form, remarks: e.target.value })}
            rows={2}
            placeholder="可选，填写发票相关备注"
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none resize-none"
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
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting ? '提交中...' : `确认${actionLabel}`}
          </button>
        </div>
      </form>
    </Modal>
  );
};
