import React, { useState } from 'react';
import { Can } from './Can';
import { PaymentRecord, ReceiptRecord, InvoiceRecord, EntityType } from '../types';
import { CreditCard, FileText, Receipt } from 'lucide-react';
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
      <div className="rounded-[1rem] px-4 py-8 text-center text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-muted)' }}>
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
  const isPurchase = type === 'purchase';
  const financialAmount = isPurchase ? paidAmount : receivedAmount;

  const handleModalClose = () => {
    setActiveModal(null);
  };

  const handleSuccess = () => {
    onRefresh();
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
            <div key={record.id} className="rounded-[1rem] border px-4 py-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold" style={{ color: 'var(--ew-text-primary)' }}>¥{record.amount.toLocaleString()}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                    {'payment_method' in record ? record.payment_method : record.receipt_method} · {'payment_date' in record ? record.payment_date : record.receipt_date}
                  </p>
                </div>
                <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{record.operator}</span>
              </div>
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
            <div key={invoice.id} className="rounded-[1rem] border px-4 py-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{invoice.invoice_no}</p>
                  <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--ew-secondary)' }}>¥{invoice.amount.toLocaleString()}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{invoice.invoice_type} · {invoice.invoice_date}</p>
                </div>
                <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{invoice.operator}</span>
              </div>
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
