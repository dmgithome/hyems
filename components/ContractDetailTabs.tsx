import React, { useState, useEffect } from 'react';
import { PurchaseContract, SalesContract, PurchaseContractLine, SalesContractLine, PaymentRecord, ReceiptRecord, InvoiceRecord, OperationLog, StockDocument, StockDocumentDetail, EntityType } from '../types';
import { api } from '../services/api';
import { ContractLinesTable } from './ContractLinesTable';
import { FinancialRecordsPanel } from './FinancialRecordsPanel';
import { OperationLogsPanel } from './OperationLogsPanel';
import { DetailCustomFields } from './DetailCustomFields';
import { FileText, Package, CreditCard, History, ClipboardList, ChevronDown, ChevronRight } from 'lucide-react';

interface ContractDetailTabsProps {
  contract: PurchaseContract | SalesContract;
  type: 'purchase' | 'sales';
  onUpdate?: () => void;
}

type TabKey = 'basic' | 'lines' | 'financial' | 'docs' | 'logs';

export const ContractDetailTabs: React.FC<ContractDetailTabsProps> = ({ contract, type, onUpdate }) => {
  const [activeTab, setActiveTab] = useState<TabKey>('basic');
  
  // 数据状态
  const [lines, setLines] = useState<(PurchaseContractLine | SalesContractLine)[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [documents, setDocuments] = useState<StockDocument[]>([]);
  const [expandedDocIds, setExpandedDocIds] = useState<Set<number>>(() => new Set());
  const [docDetailsMap, setDocDetailsMap] = useState<Record<number, StockDocumentDetail>>({});
  const [docDetailsLoadingMap, setDocDetailsLoadingMap] = useState<Record<number, boolean>>({});
  const [isLoading, setIsLoading] = useState(false);

  // 加载明细行数据
  const loadLines = async () => {
    try {
      if (type === 'purchase') {
        const data = await api.getPurchaseContractLines(contract.id);
        setLines(data);
      } else {
        const data = await api.getSalesContractLines(contract.id);
        setLines(data);
      }
    } catch (err) {
      console.error('加载明细行失败:', err);
    }
  };

  // 加载财务记录
  const loadFinancialRecords = async () => {
    try {
      const contractType = type === 'purchase' ? 'PURCHASE' : 'SALES';
      const invoiceData = await api.getInvoiceRecords(contract.id, contractType);
      setInvoices(invoiceData);

      if (type === 'purchase') {
        const paymentData = await api.getPaymentRecords(contract.id);
        setPayments(paymentData);
      } else {
        const receiptData = await api.getReceiptRecords(contract.id);
        setReceipts(receiptData);
      }
    } catch (err) {
      console.error('加载财务记录失败:', err);
    }
  };

  // 加载操作日志
  const loadLogs = async () => {
    try {
      const entityType = type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
      const data = await api.getOperationLogs({ entityType, entityId: contract.id });
      setLogs(data);
    } catch (err) {
      console.error('加载操作日志失败:', err);
    }
  };

  // 加载出入库单据
  const loadDocuments = async () => {
    try {
      const contractType = type === 'purchase' ? 'PURCHASE' : 'SALES';
      const data = await api.getStockDocuments(contract.id, contractType);
      setDocuments(data);
    } catch (err) {
      console.error('加载出入库单据失败:', err);
    }
  };

  const loadDocumentDetail = async (docId: number) => {
    if (!docId) return;
    setDocDetailsLoadingMap(prev => ({ ...prev, [docId]: true }));
    try {
      const detail = await api.getStockDocumentDetail(docId);
      setDocDetailsMap(prev => ({ ...prev, [docId]: detail }));
    } catch (err) {
      console.error('加载单据详情失败:', err);
    } finally {
      setDocDetailsLoadingMap(prev => ({ ...prev, [docId]: false }));
    }
  };

  const toggleDocDetail = async (docId: number) => {
    const isExpanded = expandedDocIds.has(docId);
    setExpandedDocIds(prev => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
    if (!isExpanded && !docDetailsMap[docId] && !docDetailsLoadingMap[docId]) {
      await loadDocumentDetail(docId);
    }
  };

  // 切换标签时加载数据
  useEffect(() => {
    setIsLoading(true);
    const loadData = async () => {
      switch (activeTab) {
        case 'lines':
          await loadLines();
          break;
        case 'financial':
          await loadFinancialRecords();
          break;
        case 'docs':
          await loadDocuments();
          setExpandedDocIds(new Set());
          break;
        case 'logs':
          await loadLogs();
          break;
      }
      setIsLoading(false);
    };
    loadData();
  }, [activeTab, contract.id]);

  // 刷新数据
  const handleRefresh = async () => {
    setIsLoading(true);
    await Promise.all([loadLines(), loadFinancialRecords(), loadDocuments(), loadLogs()]);
    setIsLoading(false);
    onUpdate?.();
  };

  const tabs: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    { key: 'basic', label: '基本信息', icon: <FileText size={16} /> },
    { key: 'lines', label: '合同明细', icon: <Package size={16} /> },
    { key: 'financial', label: '财务记录', icon: <CreditCard size={16} /> },
    { key: 'docs', label: '出入库单据', icon: <ClipboardList size={16} /> },
    { key: 'logs', label: '操作日志', icon: <History size={16} /> },
  ];

  return (
    <div className="space-y-4">
      {/* 标签页导航 */}
      <div className="flex border-b border-slate-200">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors ${
              activeTab === tab.key
                ? 'border-b-2 border-blue-600 text-blue-600'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* 标签页内容 */}
      <div className="min-h-[300px]">
        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-slate-400">加载中...</div>
          </div>
        ) : (
          <>
            {/* 基本信息 */}
            {activeTab === 'basic' && (
              <BasicInfoPanel contract={contract} type={type} />
            )}

            {/* 合同明细 */}
            {activeTab === 'lines' && (
              <ContractLinesTable
                contractId={contract.id}
                type={type}
                lines={lines as any}
                onRefresh={handleRefresh}
              />
            )}

            {/* 财务记录 */}
            {activeTab === 'financial' && (
              <FinancialRecordsPanel
                contractId={contract.id}
                type={type}
                totalAmount={contract.total_amount}
                paidAmount={type === 'purchase' ? (contract as PurchaseContract).paid_amount || 0 : 0}
                receivedAmount={type === 'sales' ? (contract as SalesContract).received_amount || 0 : 0}
                invoicedAmount={contract.invoiced_amount || 0}
                payments={payments}
                receipts={receipts}
                invoices={invoices}
                onRefresh={handleRefresh}
                entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'}
                record={contract}
              />
            )}

            {/* 出入库单据 */}
            {activeTab === 'docs' && (
              <div className="space-y-4">
                {documents.length === 0 ? (
                  <div className="text-center py-8 text-slate-400 text-sm">暂无出入库单据</div>
                ) : (
                  <div className="space-y-2">
                    {documents.map(doc => (
                      <div key={doc.id} className="px-3 py-2 bg-slate-50 rounded-lg border border-slate-100 text-sm">
                        <div className="flex justify-between items-center">
                          <div className="space-y-1">
                            <div className="font-mono text-slate-700">{doc.doc_no}</div>
                            <div className="text-xs text-slate-500">
                              {doc.direction === 'IN' ? '入库单' : '出库单'} · {doc.business_type} · {doc.warehouse || '多仓位/未指定'}
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right text-xs text-slate-500">
                              <div>{doc.movement_date}</div>
                              <div>数量: {doc.total_quantity ?? '-'}</div>
                            </div>
                            <button
                              onClick={() => toggleDocDetail(doc.id)}
                              className="px-2 py-1 text-xs rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 flex items-center gap-1"
                            >
                              {expandedDocIds.has(doc.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              明细
                            </button>
                          </div>
                        </div>

                        {expandedDocIds.has(doc.id) && (
                          <div className="mt-3 pl-3 border-l border-slate-200 space-y-2">
                            {docDetailsLoadingMap[doc.id] ? (
                              <div className="text-xs text-slate-400">加载单据明细中...</div>
                            ) : (
                              <>
                                {(docDetailsMap[doc.id]?.lines || []).length === 0 ? (
                                  <div className="text-xs text-slate-400">暂无单据行</div>
                                ) : (
                                  (docDetailsMap[doc.id]?.lines || []).map(line => (
                                    <div key={line.id} className="p-2 bg-white border border-slate-100 rounded">
                                      <div className="flex justify-between text-xs text-slate-600">
                                        <div className="font-medium text-slate-800">{line.product_name || `型号#${line.product_model_id}`}</div>
                                        <div>仓位: {line.warehouse || '-'} · 数量: {line.quantity}</div>
                                      </div>
                                      <div className="mt-1 text-[11px] text-slate-500">
                                        SN（{line.serial_numbers?.length || 0}）:{' '}
                                        <span className="font-mono break-all">
                                          {(line.serial_numbers || []).join(', ') || '-'}
                                        </span>
                                      </div>
                                    </div>
                                  ))
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 操作日志 */}
            {activeTab === 'logs' && (
              <OperationLogsPanel logs={logs} />
            )}
          </>
        )}
      </div>
    </div>
  );
};

// 基本信息面板
interface BasicInfoPanelProps {
  contract: PurchaseContract | SalesContract;
  type: 'purchase' | 'sales';
}

const BasicInfoPanel: React.FC<BasicInfoPanelProps> = ({ contract, type }) => {
  const isPurchase = type === 'purchase';
  const pc = contract as PurchaseContract;
  const sc = contract as SalesContract;
  
  // 获取实体类型 - Requirements: 8.2
  const entityType: EntityType = isPurchase ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';

  return (
    <div className="space-y-6">
      {/* 基本信息 */}
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div className="space-y-1">
          <span className="text-slate-500">合同编号</span>
          <p className="font-mono font-medium">{contract.contract_no}</p>
        </div>
        <div className="space-y-1">
          <span className="text-slate-500">{isPurchase ? '供应商' : '客户'}</span>
          <p className="font-medium">{isPurchase ? pc.supplier_name : sc.sign_company_name}</p>
        </div>
        {!isPurchase && sc.project_name && (
          <div className="space-y-1">
            <span className="text-slate-500">项目名称</span>
            <p className="font-medium">{sc.project_name}</p>
          </div>
        )}
        <div className="space-y-1">
          <span className="text-slate-500">签订日期</span>
          <p className="font-medium">{isPurchase ? pc.created_at : sc.signed_date}</p>
        </div>
      </div>
      
      {/* 自定义字段 - 基本信息区块 - Requirements: 8.2 */}
      <DetailCustomFields
        entityType={entityType}
        record={contract}
        location="DETAIL_BASIC"
      />

      {/* 金额信息 */}
      <div className="p-4 bg-slate-50 rounded-lg border border-slate-200">
        <h4 className="text-sm font-bold text-slate-800 mb-3">金额信息</h4>
        <div className="grid grid-cols-3 gap-4 text-sm">
          <div className="space-y-1">
            <span className="text-slate-500">合同总额</span>
            <p className="text-lg font-bold text-slate-900">¥{contract.total_amount?.toLocaleString()}</p>
          </div>
          <div className="space-y-1">
            <span className="text-slate-500">{isPurchase ? '已付款' : '已收款'}</span>
            <p className={`text-lg font-bold ${isPurchase ? 'text-red-600' : 'text-emerald-600'}`}>
              ¥{(isPurchase ? pc.paid_amount : sc.received_amount)?.toLocaleString() || 0}
            </p>
          </div>
          <div className="space-y-1">
            <span className="text-slate-500">{isPurchase ? '已到票' : '已开票'}</span>
            <p className="text-lg font-bold text-blue-600">
              ¥{contract.invoiced_amount?.toLocaleString() || 0}
            </p>
          </div>
        </div>
      </div>

      {/* 维保信息（销售合同） */}
      {!isPurchase && (sc.operation_start_date || sc.operation_end_date) && (
        <div className="p-4 bg-amber-50 rounded-lg border border-amber-200">
          <h4 className="text-sm font-bold text-amber-800 mb-3">维保信息</h4>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div className="space-y-1">
              <span className="text-amber-600">维保开始</span>
              <p className="font-medium text-amber-900">{sc.operation_start_date || '-'}</p>
            </div>
            <div className="space-y-1">
              <span className="text-amber-600">维保结束</span>
              <p className="font-medium text-amber-900">{sc.operation_end_date || '-'}</p>
            </div>
          </div>
        </div>
      )}

      {/* 备注 */}
      {(isPurchase ? pc.notes : sc.remarks) && (
        <div className="space-y-1">
          <span className="text-sm text-slate-500">备注</span>
          <p className="text-sm text-slate-700 bg-slate-50 p-3 rounded-lg">
            {isPurchase ? pc.notes : sc.remarks}
          </p>
        </div>
      )}
      
      {/* 扩展信息区块 - Requirements: 8.3 */}
      <ExtendedInfoSection
        entityType={entityType}
        record={contract}
      />
    </div>
  );
};

// 扩展信息区块组件 - Requirements: 8.3
interface ExtendedInfoSectionProps {
  entityType: EntityType;
  record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
  // 使用 ref 来检测 DetailCustomFields 是否渲染了内容
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  
  // 检测子组件是否有内容
  useEffect(() => {
    // 延迟检测，等待子组件渲染完成
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const content = containerRef.current.querySelector('.grid');
        setHasContent(content !== null && content.children.length > 0);
      }
    }, 100);
    
    return () => clearTimeout(timer);
  }, [entityType, record]);
  
  // 如果确定没有内容，不渲染整个区块
  if (hasContent === false) {
    return null;
  }
  
  return (
    <div 
      ref={containerRef}
      className={`p-4 bg-slate-50 rounded-lg border border-slate-200 ${hasContent === null ? 'opacity-0' : ''}`}
    >
      <h4 className="text-sm font-bold text-slate-800 mb-3">扩展信息</h4>
      <DetailCustomFields
        entityType={entityType}
        record={record}
        location="DETAIL_EXTENDED"
      />
    </div>
  );
};
