import React, { useState, useEffect } from 'react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { toast } from 'sonner';
import { TermSelect } from './finance/PaymentTerms';
import { localDate } from '../shared/domain/workCalendar';

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  contractId: number;
  contractTotal: number;
  paidAmount: number;
  onSuccess: () => void;
}

/**
 * 付款登记弹窗组件
 * Requirements: 2.2, 8.2
 * - 付款登记表单
 * - 金额、日期、方式、备注字段
 * - 使用弹窗表单而非跳转页面
 */
export const PaymentModal: React.FC<PaymentModalProps> = ({
  isOpen,
  onClose,
  contractId,
  contractTotal,
  paidAmount,
  onSuccess,
}) => {
  const [form, setForm] = useState({
    amount: 0,
    payment_date: localDate(Date.now()),
    payment_method: '银行转账',
    bank_info: '',
    remarks: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [termId, setTermId] = useState<number | ''>('');

  // 计算剩余应付金额
  const remainingAmount = contractTotal - paidAmount;

  // 重置表单
  const resetForm = () => {
    setForm({
      amount: 0,
      payment_date: localDate(Date.now()),
      payment_method: '银行转账',
      bank_info: '',
      remarks: '',
    });
  };

  // 弹窗关闭时重置表单
  useEffect(() => {
    if (!isOpen) {
      resetForm();
      setTermId('');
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
      await api.createPaymentRecord(contractId, {
        ...form,
        term_id: termId || undefined,
      });
      toast.success('付款登记成功');
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || '付款登记失败');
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
    <Modal isOpen={isOpen} onClose={handleClose} title="登记付款">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* 金额 */}
        <div>
          <label className="ew-label">
            金额 <span className="text-[var(--ew-error)]">*</span>
          </label>
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={form.amount || ''}
            onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
            placeholder={`剩余应付: ¥${remainingAmount.toLocaleString()}`}
            className="ew-input"
            disabled={submitting}
          />
          {remainingAmount > 0 && (
            <p className="mt-1 text-xs text-[var(--ew-text-muted)]">
              合同总额: ¥{contractTotal.toLocaleString()} | 已付: ¥{paidAmount.toLocaleString()} | 剩余: ¥{remainingAmount.toLocaleString()}
            </p>
          )}
        </div>

        {/* 日期和方式 */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="ew-label">
              付款日期 <span className="text-[var(--ew-error)]">*</span>
            </label>
            <input
              type="date"
              value={form.payment_date}
              onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
              className="ew-input"
              disabled={submitting}
            />
          </div>
          <div>
            <label className="ew-label">
              付款方式 <span className="text-[var(--ew-error)]">*</span>
            </label>
            <select
              value={form.payment_method}
              onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
              className="ew-input"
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
          <label className="ew-label">银行流水号</label>
          <input
            type="text"
            value={form.bank_info}
            onChange={(e) => setForm({ ...form, bank_info: e.target.value })}
            placeholder="可选，填写银行流水号便于对账"
            className="ew-input"
            disabled={submitting}
          />
        </div>

        <TermSelect type={'purchase'} contractId={contractId} mode='settle' value={termId} onChange={setTermId} disabled={submitting} />

        {/* 备注 */}
        <div>
          <label className="ew-label">备注</label>
          <textarea
            value={form.remarks}
            onChange={(e) => setForm({ ...form, remarks: e.target.value })}
            rows={2}
            placeholder="可选，填写付款相关备注"
            className="ew-input resize-none"
            disabled={submitting}
          />
        </div>

        {/* 按钮 */}
        <div className="flex justify-end gap-3 pt-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="ew-btn-outline disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="ew-btn-primary disabled:opacity-50"
          >
            {submitting ? '提交中...' : '确认付款'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
