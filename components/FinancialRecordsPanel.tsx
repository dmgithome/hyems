import React, { useState } from 'react';
import { toast } from 'sonner';
import { Can } from './Can';
import { PaymentRecord, ReceiptRecord, InvoiceRecord, EntityType } from '../types';
import { CreditCard, FileText, Receipt } from 'lucide-react';
import { api } from '../services/api';
import { useCan } from '../store/useStore';
import { RECORD_KIND_LABELS } from '../shared/domain/reversal';
import { Modal } from './Modal';
import { PaymentModal } from './PaymentModal';
import { ReceiptModal } from './ReceiptModal';
import { InvoiceModal } from './InvoiceModal';
import { DetailCustomFields } from './DetailCustomFields';
import { ProgressBar } from './ProgressBar';

interface FinancialRecordsPanelProps {
  contractId: number;
  type: 'purchase' | 'sales';
  totalAmount: number;
  paidAmount: number;
  receivedAmount: number;
  invoicedAmount: number;
  payments: PaymentRecord[];
  receipts: ReceiptRecord[];
  invoices: InvoiceRecord[];
  onRefresh: () => void;
  entityType?: EntityType;
  record?: Record<string, any>;
}

type ModalType = 'payment' | 'receipt' | 'invoice' | null;

type FinanceKind = 'payments' | 'receipts' | 'invoices';
type FinanceRecord = PaymentRecord | ReceiptRecord | InvoiceRecord;
/** 冲销 / 红冲 / 收款退回 共用的原因弹窗 */
type ActionState = { mode: 'reverse' | 'return'; kind: FinanceKind; record: FinanceRecord } | null;

const CONFIRM_LABELS: Record<string, { label: string; tone: string }> = {
  PENDING: { label: '待财务确认', tone: 'ew-pill-warning' },
  RETURNED: { label: '已退回', tone: 'ew-pill-danger' },
};

/** 记录类型与冲销状态标签 */
const RecordTags: React.FC<{ record: FinanceRecord; isInvoice?: boolean }> = ({ record, isInvoice }) => {
  const kind = record.record_kind || 'NORMAL';
  const confirm = (record as ReceiptRecord).confirm_status;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {kind !== 'NORMAL' && <span className={`ew-pill ${kind === 'REVERSAL' ? 'ew-pill-danger' : 'ew-pill-neutral'}`}>{kind === 'REVERSAL' && isInvoice ? '红字发票' : RECORD_KIND_LABELS[kind]}</span>}
      {record.reversed_by_id && <span className="ew-pill ew-pill-neutral">已{isInvoice ? '红冲' : '冲销'}</span>}
      {confirm && CONFIRM_LABELS[confirm] && <span className={`ew-pill ${CONFIRM_LABELS[confirm].tone}`}>{CONFIRM_LABELS[confirm].label}</span>}
    </span>
  );
};

const canReverseRecord = (r: FinanceRecord) =>
  ['NORMAL', 'OPENING'].includes(r.record_kind || 'NORMAL') && !r.reversed_by_id && r.amount > 0 && ((r as ReceiptRecord).confirm_status ?? 'CONFIRMED') === 'CONFIRMED';

const RecordCard: React.FC<{
  title: string;
  icon: React.ReactNode;
  emptyText: string;
  children: React.ReactNode;
  hasData: boolean;
}> = ({ title, icon, emptyText, children, hasData }) => (
  <div className="ew-card space-y-3">
    <h4 className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
      {icon}
      {title}
    </h4>
    {!hasData ? (
      <div className="rounded-lg px-4 py-8 text-center text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-muted)' }}>
        {emptyText}
      </div>
    ) : (
      <div className="max-h-80 space-y-2 overflow-y-auto">{children}</div>
    )}
  </div>
);

export const FinancialRecordsPanel: React.FC<FinancialRecordsPanelProps> = ({
  contractId,
  type,
  totalAmount,
  paidAmount,
  receivedAmount,
  invoicedAmount,
  payments,
  receipts,
  invoices,
  onRefresh,
  entityType,
  record,
}) => {
  const [activeModal, setActiveModal] = useState<ModalType>(null);
  const [action, setAction] = useState<ActionState>(null);
  const [actionForm, setActionForm] = useState({ reason: '', red_invoice_no: '' });
  const [actionBusy, setActionBusy] = useState(false);
  const canReverse = useCan('finance.reverse');
  const canConfirm = useCan('finance.confirm');
  const isPurchase = type === 'purchase';
  const financialAmount = isPurchase ? paidAmount : receivedAmount;

  const handleModalClose = () => {
    setActiveModal(null);
  };

  const handleSuccess = () => {
    onRefresh();
  };

  const openAction = (next: NonNullable<ActionState>) => {
    setActionForm({ reason: '', red_invoice_no: '' });
    setAction(next);
  };

  const submitAction = async () => {
    if (!action) return;
    if (!actionForm.reason.trim()) return toast.error(action.mode === 'return' ? '请填写退回原因' : '请填写原因');
    const isInvoice = action.kind === 'invoices';
    if (action.mode === 'reverse' && isInvoice && !actionForm.red_invoice_no.trim()) return toast.error('请填写红字发票号');
    setActionBusy(true);
    try {
      if (action.mode === 'return') {
        await api.confirmReceipt(action.record.id, 'RETURN', actionForm.reason.trim());
        toast.success('已退回给登记人');
      } else {
        await api.reverseFinanceRecord(action.kind, action.record.id, {
          reason: actionForm.reason.trim(),
          ...(isInvoice ? { red_invoice_no: actionForm.red_invoice_no.trim() } : {}),
        });
        toast.success(isInvoice ? '已登记红字发票' : '已冲销');
      }
      setAction(null);
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  const confirmReceipt = async (record: ReceiptRecord) => {
    try {
      await api.confirmReceipt(record.id, 'CONFIRM');
      toast.success('已确认到账');
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || '确认失败');
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="ew-card">
          <div className="mb-4">
            <div className="ew-kicker">financial progress</div>
            <h4 className="mt-1 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
              {isPurchase ? '付款进度' : '收款进度'}
            </h4>
          </div>
          <ProgressBar current={financialAmount} total={totalAmount} label={isPurchase ? '付款累计' : '收款累计'} />
        </div>
        <div className="ew-card">
          <div className="mb-4">
            <div className="ew-kicker">invoice progress</div>
            <h4 className="mt-1 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
              {isPurchase ? '到票进度' : '开票进度'}
            </h4>
          </div>
          <ProgressBar current={invoicedAmount} total={totalAmount} label={isPurchase ? '到票累计' : '开票累计'} />
        </div>
      </div>

      <div className="ew-toolbar">
        <Can perm={isPurchase ? 'finance.payment.register' : 'finance.receipt.register'}>
          <button type="button" onClick={() => setActiveModal(isPurchase ? 'payment' : 'receipt')} className="ew-btn-primary">
            <CreditCard size={16} />
            {isPurchase ? '登记付款' : '登记收款'}
          </button>
        </Can>
        <Can perm="finance.invoice.register">
          <button type="button" onClick={() => setActiveModal('invoice')} className="ew-btn-secondary">
            <FileText size={16} />
            {isPurchase ? '登记到票' : '登记开票'}
          </button>
        </Can>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <RecordCard
          title={isPurchase ? '付款记录' : '收款记录'}
          icon={<Receipt size={16} />}
          emptyText={`暂无${isPurchase ? '付款' : '收款'}记录`}
          hasData={(isPurchase ? payments : receipts).length > 0}
        >
          {(isPurchase ? payments : receipts).map((record: PaymentRecord | ReceiptRecord) => (
            <div key={record.id} className="rounded-lg border px-4 py-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold" style={{ color: 'var(--ew-text-primary)' }}>¥{record.amount.toLocaleString()}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                    {'payment_method' in record ? record.payment_method : record.receipt_method} · {'payment_date' in record ? record.payment_date : record.receipt_date}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{record.operator}</span>
                  <RecordTags record={record} />
                </div>
              </div>
              {(canReverse && canReverseRecord(record)) || (canConfirm && (record as ReceiptRecord).confirm_status === 'PENDING') ? (
                <div className="mt-2 flex justify-end gap-2">
                  {canConfirm && (record as ReceiptRecord).confirm_status === 'PENDING' && (
                    <>
                      <button type="button" className="ew-btn-primary ew-btn-sm text-xs" onClick={() => void confirmReceipt(record as ReceiptRecord)}>确认到账</button>
                      <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => openAction({ mode: 'return', kind: 'receipts', record })}>退回</button>
                    </>
                  )}
                  {canReverse && canReverseRecord(record) && (
                    <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => openAction({ mode: 'reverse', kind: isPurchase ? 'payments' : 'receipts', record })}>冲销</button>
                  )}
                </div>
              ) : null}
              {(record as ReceiptRecord).confirm_comment && (
                <p className="mt-2 text-xs" style={{ color: 'var(--ew-error)' }}>退回原因：{(record as ReceiptRecord).confirm_comment}</p>
              )}
              {record.remarks && (
                <p className="mt-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-text-secondary)' }}>
                  {record.remarks}
                </p>
              )}
            </div>
          ))}
        </RecordCard>

        <RecordCard
          title={isPurchase ? '到票记录' : '开票记录'}
          icon={<FileText size={16} />}
          emptyText="暂无发票记录"
          hasData={invoices.length > 0}
        >
          {invoices.map((invoice: InvoiceRecord) => (
            <div key={invoice.id} className="rounded-lg border px-4 py-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{invoice.invoice_no}</p>
                  <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--ew-secondary)' }}>¥{invoice.amount.toLocaleString()}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{invoice.invoice_type} · {invoice.invoice_date}</p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{invoice.operator}</span>
                  <RecordTags record={invoice} isInvoice />
                </div>
              </div>
              {invoice.reversal_reason && invoice.record_kind === 'REVERSAL' && (
                <p className="mt-2 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>原因：{invoice.reversal_reason}</p>
              )}
              {canReverse && canReverseRecord(invoice) && (
                <div className="mt-2 flex justify-end">
                  <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => openAction({ mode: 'reverse', kind: 'invoices', record: invoice })}>红冲</button>
                </div>
              )}
            </div>
          ))}
        </RecordCard>
      </div>

      {isPurchase && (
        <PaymentModal
          isOpen={activeModal === 'payment'}
          onClose={handleModalClose}
          contractId={contractId}
          contractTotal={totalAmount}
          paidAmount={paidAmount}
          onSuccess={handleSuccess}
        />
      )}

      {!isPurchase && (
        <ReceiptModal
          isOpen={activeModal === 'receipt'}
          onClose={handleModalClose}
          contractId={contractId}
          contractTotal={totalAmount}
          receivedAmount={receivedAmount}
          onSuccess={handleSuccess}
        />
      )}

      <InvoiceModal
        isOpen={activeModal === 'invoice'}
        onClose={handleModalClose}
        contractId={contractId}
        contractType={isPurchase ? 'PURCHASE' : 'SALES'}
        contractTotal={totalAmount}
        invoicedAmount={invoicedAmount}
        onSuccess={handleSuccess}
      />

      <Modal
        isOpen={action != null}
        onClose={() => !actionBusy && setAction(null)}
        title={action?.mode === 'return' ? '退回收款' : action?.kind === 'invoices' ? '发票红冲' : '冲销记录'}
      >
        {action && (
          <div className="space-y-4">
            <p className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
              {action.mode === 'return'
                ? `退回 ¥${action.record.amount.toLocaleString()} 的收款登记，登记人会收到通知。`
                : action.kind === 'invoices'
                  ? `为发票 ${(action.record as InvoiceRecord).invoice_no}（¥${action.record.amount.toLocaleString()}）登记红字发票，原记录保留。`
                  : `追加一笔 -¥${action.record.amount.toLocaleString()} 的冲销记录，原记录保留；合同进度与流程按冲销后重新计算。`}
            </p>
            {action.mode === 'reverse' && action.kind === 'invoices' && (
              <label className="ew-field">
                <span>红字发票号 <span className="text-[var(--ew-error)]">*</span></span>
                <input className="ew-input" value={actionForm.red_invoice_no} onChange={(e) => setActionForm({ ...actionForm, red_invoice_no: e.target.value })} disabled={actionBusy} />
              </label>
            )}
            <label className="ew-field">
              <span>{action.mode === 'return' ? '退回原因' : '原因'} <span className="text-[var(--ew-error)]">*</span></span>
              <textarea className="ew-input ew-textarea" rows={2} value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} disabled={actionBusy}
                placeholder={action.mode === 'return' ? '如：银行流水查无此笔' : '如：重复登记、银行退回、金额录错'} />
            </label>
            <div className="flex justify-end gap-3">
              <button type="button" className="ew-btn-outline" onClick={() => setAction(null)} disabled={actionBusy}>取消</button>
              <button type="button" className={action.mode === 'return' ? 'ew-btn-primary' : 'ew-btn-danger'} onClick={() => void submitAction()} disabled={actionBusy}>
                {actionBusy ? '提交中…' : '确认'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {entityType && record && (
        <DetailCustomFields
          entityType={entityType}
          record={record}
          location="DETAIL_FINANCIAL"
          className="mt-4 border-t pt-4"
        />
      )}
    </div>
  );
};
