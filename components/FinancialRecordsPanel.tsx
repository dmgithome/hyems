import React, { useState } from 'react';
import { PaymentRecord, ReceiptRecord, InvoiceRecord, calculateProgress, getProgressColor, EntityType } from '../types';
import { CreditCard, FileText, Receipt } from 'lucide-react';
import { PaymentModal } from './PaymentModal';
import { ReceiptModal } from './ReceiptModal';
import { InvoiceModal } from './InvoiceModal';
import { DetailCustomFields } from './DetailCustomFields';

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
  /** 实体类型 - 用于加载自定义字段 */
  entityType?: EntityType;
  /** 完整的合同记录 - 用于自定义字段的条件/公式计算 */
  record?: Record<string, any>;
}

type ModalType = 'payment' | 'receipt' | 'invoice' | null;

/**
 * 财务记录面板组件
 * Requirements: 2.3, 2.5, 4.3, 4.5, 8.2, 8.3
 * - 显示付款/收款进度和发票进度
 * - 提供登记付款/收款/发票的入口
 * - 显示财务记录列表
 */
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

  // 计算进度
  const financialAmount = isPurchase ? paidAmount : receivedAmount;

  // 进度条组件
  const ProgressBar: React.FC<{ current: number; total: number; label: string }> = ({
    current, total, label
  }) => {
    const progress = calculateProgress(current, total);
    const progressColor = getProgressColor(progress);
    
    return (
      <div className="space-y-2">
        <div className="flex justify-between text-sm">
          <span className="text-slate-600">{label}</span>
          <span className="font-medium">
            ¥{current.toLocaleString()} / ¥{total.toLocaleString()}
          </span>
        </div>
        <div className="h-3 bg-slate-200 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all ${
              progressColor === 'green' ? 'bg-emerald-500' :
              progressColor === 'yellow' ? 'bg-amber-500' : 'bg-slate-300'
            }`}
            style={{ width: `${progress}%` }}
          />
        </div>
        <div className="flex justify-between text-xs text-slate-500">
          <span>{progress}%</span>
          <span>
            {progressColor === 'green' ? '已完成' :
             progressColor === 'yellow' ? '进行中' : '未开始'}
          </span>
        </div>
      </div>
    );
  };

  const handleModalClose = () => {
    setActiveModal(null);
  };

  const handleSuccess = () => {
    onRefresh();
  };

  return (
    <div className="space-y-6">
      {/* 进度概览 */}
      <div className="grid grid-cols-2 gap-6 p-4 bg-slate-50 rounded-lg">
        <ProgressBar
          current={financialAmount}
          total={totalAmount}
          label={isPurchase ? '付款进度' : '收款进度'}
        />
        <ProgressBar
          current={invoicedAmount}
          total={totalAmount}
          label={isPurchase ? '到票进度' : '开票进度'}
        />
      </div>

      {/* 操作按钮 */}
      <div className="flex gap-3">
        <button
          onClick={() => setActiveModal(isPurchase ? 'payment' : 'receipt')}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          <CreditCard size={16} />
          {isPurchase ? '登记付款' : '登记收款'}
        </button>
        <button
          onClick={() => setActiveModal('invoice')}
          className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
        >
          <FileText size={16} />
          {isPurchase ? '登记到票' : '登记开票'}
        </button>
      </div>

      {/* 记录列表 */}
      <div className="grid grid-cols-2 gap-6">
        {/* 付款/收款记录 */}
        <div className="space-y-3">
          <h4 className="font-medium text-slate-800 flex items-center gap-2">
            <Receipt size={16} />
            {isPurchase ? '付款记录' : '收款记录'}
          </h4>
          {(isPurchase ? payments : receipts).length === 0 ? (
            <div className="text-center py-8 text-slate-400 text-sm bg-slate-50 rounded-lg">
              暂无{isPurchase ? '付款' : '收款'}记录
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {(isPurchase ? payments : receipts).map((record: PaymentRecord | ReceiptRecord) => (
                <div key={record.id} className="p-3 bg-white border border-slate-200 rounded-lg">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="font-medium text-slate-900">
                        ¥{record.amount.toLocaleString()}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        {'payment_method' in record ? record.payment_method : record.receipt_method} · {'payment_date' in record ? record.payment_date : record.receipt_date}
                      </p>
                    </div>
                    <span className="text-xs text-slate-400">{record.operator}</span>
                  </div>
                  {record.remarks && (
                    <p className="text-xs text-slate-500 mt-2 pt-2 border-t border-slate-100">
                      {record.remarks}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>


        {/* 发票记录 */}
        <div className="space-y-3">
          <h4 className="font-medium text-slate-800 flex items-center gap-2">
            <FileText size={16} />
            {isPurchase ? '到票记录' : '开票记录'}
          </h4>
          {invoices.length === 0 ? (
            <div className="text-center py-8 text-slate-400 text-sm bg-slate-50 rounded-lg">
              暂无发票记录
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {invoices.map((invoice: InvoiceRecord) => (
                <div key={invoice.id} className="p-3 bg-white border border-slate-200 rounded-lg">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="font-mono text-sm font-medium text-slate-900">
                        {invoice.invoice_no}
                      </p>
                      <p className="text-sm font-medium text-blue-600 mt-1">
                        ¥{invoice.amount.toLocaleString()}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        {invoice.invoice_type} · {invoice.invoice_date}
                      </p>
                    </div>
                    <span className="text-xs text-slate-400">{invoice.operator}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 付款弹窗 - 采购合同 */}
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

      {/* 收款弹窗 - 销售合同 */}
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

      {/* 发票弹窗 - 采购到票/销售开票 */}
      <InvoiceModal
        isOpen={activeModal === 'invoice'}
        onClose={handleModalClose}
        contractId={contractId}
        contractType={isPurchase ? 'PURCHASE' : 'SALES'}
        contractTotal={totalAmount}
        invoicedAmount={invoicedAmount}
        onSuccess={handleSuccess}
      />

      {/* 财务记录区块自定义字段 - Requirements: 1.2 */}
      {entityType && record && (
        <DetailCustomFields
          entityType={entityType}
          record={record}
          location="DETAIL_FINANCIAL"
          className="mt-4 pt-4 border-t border-slate-200"
        />
      )}
    </div>
  );
};
