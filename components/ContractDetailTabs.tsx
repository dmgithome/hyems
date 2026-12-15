import React, { useEffect, useState } from 'react';
import {
  PurchaseContract,
  SalesContract,
  PurchaseContractLine,
  SalesContractLine,
  PaymentRecord,
  ReceiptRecord,
  InvoiceRecord,
  OperationLog,
  StockDocument,
  StockDocumentDetail,
  EntityType,
  ReturnOrder,
  ContractVersion,
  ContractVersionDiffChange,
} from '../types';
import { api } from '../services/api';
import { ContractLinesTable } from './ContractLinesTable';
import { FinancialRecordsPanel } from './FinancialRecordsPanel';
import { OperationLogsPanel } from './OperationLogsPanel';
import { DetailCustomFields } from './DetailCustomFields';
import { FileText, Package, CreditCard, History, ClipboardList, ChevronDown, ChevronRight, Route, CalendarClock, Paperclip, Undo2, Lock } from 'lucide-react';
import { FlowPanel } from './flow/FlowPanel';
import { useCan, useCanViewAmounts } from '../store/useStore';
import { AttachmentPanel } from './AttachmentPanel';
import { PaymentTermsPanel } from './finance/PaymentTerms';
import { docTypeLabel, REVERSIBLE_DOC_TYPES, StockReversalModal } from './finance/StockReversalModal';
import { ReservationPanel } from './warehouse/ReservationPanel';

type TabKey = 'flow' | 'basic' | 'lines' | 'reservations' | 'terms' | 'financial' | 'docs' | 'attachments' | 'versions' | 'logs';

interface ContractDetailTabsProps {
  contract: PurchaseContract | SalesContract;
  type: 'purchase' | 'sales';
  onUpdate?: () => void;
}

const tabToneClass = (active: boolean) => active ? 'ew-btn-primary px-4 py-2' : 'ew-btn-outline px-4 py-2';

export const ContractDetailTabs: React.FC<ContractDetailTabsProps> = ({ contract, type, onUpdate }) => {
  // 合同跟踪的核心是流程：详情默认打开“流程”页签
  const [activeTab, setActiveTab] = useState<TabKey>('flow');
  const canViewAmounts = useCanViewAmounts();
  const [lines, setLines] = useState<(PurchaseContractLine | SalesContractLine)[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [versions, setVersions] = useState<ContractVersion[]>([]);
  const [documents, setDocuments] = useState<StockDocument[]>([]);
  const [expandedDocIds, setExpandedDocIds] = useState<Set<number>>(() => new Set());
  const [docDetailsMap, setDocDetailsMap] = useState<Record<number, StockDocumentDetail>>({});
  const [docDetailsLoadingMap, setDocDetailsLoadingMap] = useState<Record<number, boolean>>({});
  const [returnOrders, setReturnOrders] = useState<ReturnOrder[]>([]);
  const [returnOrdersLoading, setReturnOrdersLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [reversingDocId, setReversingDocId] = useState<number | null>(null);
  const canReverseStock = useCan('stock.reverse');

  const loadLines = async () => {
    try {
      const data = type === 'purchase'
        ? await api.getPurchaseContractLines(contract.id)
        : await api.getSalesContractLines(contract.id);
      setLines(data);
    } catch (err) {
      console.error('加载明细行失败:', err);
    }
  };

  const loadFinancialRecords = async () => {
    try {
      const contractType = type === 'purchase' ? 'PURCHASE' : 'SALES';
      const invoiceData = await api.getInvoiceRecords(contract.id, contractType);
      setInvoices(invoiceData);
      if (type === 'purchase') setPayments(await api.getPaymentRecords(contract.id));
      else setReceipts(await api.getReceiptRecords(contract.id));
    } catch (err) {
      console.error('加载财务记录失败:', err);
    }
  };

  const loadReturnOrders = async () => {
    if (type !== 'sales') return;
    setReturnOrdersLoading(true);
    try {
      setReturnOrders(await api.getReturnOrdersBySalesContract(contract.id));
    } catch (err) {
      console.error('加载退货记录失败:', err);
    } finally {
      setReturnOrdersLoading(false);
    }
  };

  const loadLogs = async () => {
    try {
      const entityType = type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
      setLogs(await api.getOperationLogs({ entityType, entityId: contract.id }));
    } catch (err) {
      console.error('加载操作日志失败:', err);
    }
  };

  const loadVersions = async () => {
    try {
      setVersions(type === 'purchase' ? await api.getPurchaseContractVersions(contract.id) : await api.getSalesContractVersions(contract.id));
    } catch (err) {
      console.error('加载合同版本失败:', err);
    }
  };

  const loadDocuments = async () => {
    try {
      const contractType = type === 'purchase' ? 'PURCHASE' : 'SALES';
      setDocuments(await api.getStockDocuments(contract.id, contractType));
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

  useEffect(() => {
    setIsLoading(true);
    const loadData = async () => {
      switch (activeTab) {
        case 'lines':
          await loadLines();
          break;
        case 'financial':
          await loadFinancialRecords();
          await loadReturnOrders();
          break;
        case 'docs':
          await loadDocuments();
          setExpandedDocIds(new Set());
          break;
        case 'versions':
          await loadVersions();
          break;
        case 'logs':
          await loadLogs();
          break;
      }
      setIsLoading(false);
    };
    void loadData();
  }, [activeTab, contract.id]);

  const handleRefresh = async () => {
    setIsLoading(true);
    await Promise.all([loadLines(), loadFinancialRecords(), loadReturnOrders(), loadDocuments(), loadVersions(), loadLogs()]);
    setIsLoading(false);
    onUpdate?.();
  };

  const tabs: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    { key: 'flow', label: '流程', icon: <Route size={16} /> },
    { key: 'basic', label: '基本信息', icon: <FileText size={16} /> },
    { key: 'lines', label: '合同明细', icon: <Package size={16} /> },
    // S5：销售合同库存预留
    ...(type === 'sales' ? [{ key: 'reservations' as TabKey, label: '预留', icon: <Lock size={16} /> }] : []),
    // 无金额权限时不显示款项与财务记录（后端同样置空金额）
    ...(canViewAmounts ? [
      { key: 'terms' as TabKey, label: '款项', icon: <CalendarClock size={16} /> },
      { key: 'financial' as TabKey, label: '财务记录', icon: <CreditCard size={16} /> },
    ] : []),
    { key: 'docs', label: '出入库单据', icon: <ClipboardList size={16} /> },
    { key: 'attachments', label: '附件', icon: <Paperclip size={16} /> },
    { key: 'versions', label: '版本历史', icon: <History size={16} /> },
    { key: 'logs', label: '操作日志', icon: <History size={16} /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <button key={tab.key} type="button" onClick={() => setActiveTab(tab.key)} className={tabToneClass(activeTab === tab.key)}>
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      <div className="min-h-[300px]">
        {isLoading ? (
          <div className="ew-card text-center" style={{ color: 'var(--ew-text-muted)' }}>加载中...</div>
        ) : (
          <>
            {activeTab === 'flow' && <FlowPanel type={type} contractId={contract.id} onChanged={onUpdate} />}
            {activeTab === 'basic' && <BasicInfoPanel contract={contract} type={type} />}

            {activeTab === 'lines' && (
              <ContractLinesTable contractId={contract.id} type={type} lines={lines as any} auditStatus={contract.audit_status} onRefresh={handleRefresh} />
            )}

            {activeTab === 'reservations' && type === 'sales' && <ReservationPanel contractId={contract.id} auditStatus={contract.audit_status} />}

            {activeTab === 'terms' && <PaymentTermsPanel type={type} contractId={contract.id} />}

            {activeTab === 'attachments' && (
              <AttachmentPanel
                entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'}
                entityId={contract.id}
                title="合同附件"
                hint={(contract.audit_status || 'DRAFT') === 'DRAFT' ? '草稿阶段可删除自己上传的附件；提交审批后附件只能新增。' : '合同已提交审批，附件只能新增。'}
                onChanged={onUpdate}
              />
            )}

            {activeTab === 'financial' && (
              <div className="space-y-6">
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

                {type === 'sales' && (
                  <div className="ew-card">
                    <div className="mb-4 flex items-center justify-between">
                      <h4 className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
                        <History size={16} />退货抵扣
                      </h4>
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>共 {returnOrders.length} 单</span>
                    </div>

                    {returnOrdersLoading ? (
                      <div className="py-6 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载退货记录中...</div>
                    ) : returnOrders.length === 0 ? (
                      <div className="py-6 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>暂无退货记录</div>
                    ) : (
                      <>
                        <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3 text-sm">
                          <div className="ew-card p-4" style={{ background: 'var(--ew-surface-low)' }}>
                            <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>实际抵扣汇总</div>
                            <div className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-primary)' }}>¥{returnOrders.reduce((sum, r) => sum + (r.actual_deduction || 0), 0).toLocaleString()}</div>
                          </div>
                          <div className="ew-card p-4" style={{ background: 'var(--ew-surface-low)' }}>
                            <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>待处理建议抵扣</div>
                            <div className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-tertiary)' }}>¥{returnOrders.filter(r => r.actual_deduction === undefined || r.actual_deduction === null).reduce((sum, r) => sum + (r.suggested_deduction || 0), 0).toLocaleString()}</div>
                          </div>
                          <div className="ew-card p-4" style={{ background: 'var(--ew-surface-low)' }}>
                            <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>待处理退货</div>
                            <div className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-secondary)' }}>{returnOrders.filter(r => r.status !== 'COMPLETED').length} 单</div>
                          </div>
                        </div>

                        <div className="overflow-x-auto rounded-xl" style={{ background: 'var(--ew-surface)' }}>
                          <table className="ew-table w-full text-sm">
                            <thead>
                              <tr>
                                <th className="text-left">退货单号</th>
                                <th className="text-left">类型</th>
                                <th className="text-left">状态</th>
                                <th className="text-right">数量</th>
                                <th className="text-right">抵扣金额</th>
                              </tr>
                            </thead>
                            <tbody>
                              {returnOrders.map(order => {
                                const deduction = order.actual_deduction ?? order.suggested_deduction ?? 0;
                                return (
                                  <tr key={order.id}>
                                    <td className="font-mono" style={{ color: 'var(--ew-text-primary)' }}>{order.rma_no}</td>
                                    <td style={{ color: 'var(--ew-text-secondary)' }}>{order.type === 'REFUND' ? '退款' : '换货'}</td>
                                    <td style={{ color: 'var(--ew-text-muted)' }}>{order.status}</td>
                                    <td className="text-right">{order.return_quantity || 1}</td>
                                    <td className="text-right font-semibold" style={{ color: 'var(--ew-primary)' }}>¥{deduction.toLocaleString()}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'docs' && (
              <div className="space-y-4">
                {documents.length === 0 ? (
                  <div className="ew-card text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>暂无出入库单据</div>
                ) : (
                  <div className="space-y-3">
                    {documents.map(doc => (
                      <div key={doc.id} className="ew-card p-4" style={{ background: 'var(--ew-surface-low)' }}>
                        <div className="flex items-center justify-between gap-4">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 font-mono" style={{ color: 'var(--ew-text-primary)' }}>
                              {doc.doc_no}
                              {doc.reversal_of_doc_id && <span className="ew-pill ew-pill-danger">冲红单</span>}
                              {!!doc.reversed && <span className="ew-pill ew-pill-neutral">已冲红</span>}
                            </div>
                            <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                              {doc.direction === 'IN' ? '入库单' : doc.direction === 'OUT' ? '出库单' : '移库单'} · {docTypeLabel(doc.business_type)} · {doc.warehouse || '多仓位/未指定'}
                              {doc.reversal_reason ? ` · 原因：${doc.reversal_reason}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                              <div>{doc.movement_date}</div>
                              <div>数量: {doc.total_quantity ?? '-'}</div>
                            </div>
                            <button type="button" onClick={() => toggleDocDetail(doc.id)} className="ew-btn-outline ew-btn-sm text-xs">
                              {expandedDocIds.has(doc.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}明细
                            </button>
                            {canReverseStock && REVERSIBLE_DOC_TYPES.includes(doc.business_type || '') && (
                              <button type="button" onClick={() => setReversingDocId(doc.id)} className="ew-btn-outline ew-btn-sm text-xs">
                                <Undo2 size={14} />冲红
                              </button>
                            )}
                          </div>
                        </div>

                        {expandedDocIds.has(doc.id) && (
                          <div className="mt-3 space-y-2 border-l pl-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                            {docDetailsLoadingMap[doc.id] ? (
                              <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>加载单据明细中...</div>
                            ) : (docDetailsMap[doc.id]?.lines || []).length === 0 ? (
                              <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>暂无单据行</div>
                            ) : (
                              (docDetailsMap[doc.id]?.lines || []).map(line => (
                                <div key={line.id} className="rounded-lg border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
                                  <div className="flex justify-between text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
                                    <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{line.product_name || `型号#${line.product_model_id}`}</div>
                                    <div>仓位: {line.warehouse || '-'} · 数量: {line.quantity}</div>
                                  </div>
                                  <div className="mt-1 text-[11px]" style={{ color: 'var(--ew-text-muted)' }}>
                                    SN（{line.serial_numbers?.length || 0}）: <span className="font-mono break-all">{(line.serial_numbers || []).join(', ') || '-'}</span>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <StockReversalModal
              docId={reversingDocId}
              onClose={() => setReversingDocId(null)}
              onDone={() => {
                setDocDetailsMap({});
                void handleRefresh();
              }}
            />

            {activeTab === 'versions' && <VersionHistoryPanel versions={versions} />}
            {activeTab === 'logs' && <OperationLogsPanel logs={logs} />}
          </>
        )}
      </div>
    </div>
  );
};

const versionActionLabels: Record<string, string> = {
  CREATE: '创建',
  UPDATE: '编辑',
  LINE_ADD: '新增明细',
  LINE_UPDATE: '修改明细',
  LINE_DELETE: '删除明细',
  AUDIT_STATUS: '审核状态变更',
  CHANGE: '发起变更',
};

const formatVersionValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return '空';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
};

const ChangeList: React.FC<{ items: ContractVersionDiffChange[] }> = ({ items }) => (
  <div className="space-y-2">
    {items.map((change, index) => (
      <div key={`${change.field}-${index}`} className="rounded-lg border px-3 py-3 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)', color: 'var(--ew-text-secondary)' }}>
        <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{change.field}</div>
        <div className="mt-1 break-all">旧值：{formatVersionValue(change.before)}</div>
        <div className="mt-1 break-all">新值：{formatVersionValue(change.after)}</div>
      </div>
    ))}
  </div>
);

const VersionHistoryPanel: React.FC<{ versions: ContractVersion[] }> = ({ versions }) => {
  if (versions.length === 0) {
    return <div className="ew-card text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>暂无版本记录</div>;
  }

  return (
    <div className="space-y-4">
      {versions.map((version) => {
        const contractChanges = version.diff?.contract_changes || [];
        const lineChanges = version.diff?.line_changes;
        const termChanges = version.diff?.term_changes;
        const termCount = (termChanges?.added?.length || 0) + (termChanges?.removed?.length || 0) + (termChanges?.updated?.length || 0);
        return (
          <div key={version.id} className="ew-card">
            <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="ew-pill ew-pill-info">V{version.version_no}</span>
                  <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>{versionActionLabels[version.action] || version.action}</span>
                </div>
                <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>操作人：{version.operator || 'Admin'} · 时间：{version.created_at}</div>
              </div>
              {version.reason && <div className="ew-pill ew-pill-warning">变更原因：{version.reason}</div>}
            </div>

            <div className="mt-3 rounded-lg px-3 py-3 text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-secondary)' }}>
              {version.diff?.summary || '本次版本无差异摘要'}
            </div>

            {contractChanges.length > 0 && (
              <div className="mt-4">
                <div className="mb-2 text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>主单字段变更</div>
                <ChangeList items={contractChanges} />
              </div>
            )}

            {!!lineChanges && (
              <div className="mt-4 space-y-3">
                <div className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>明细变更</div>

                {(lineChanges.added || []).length > 0 && (
                  <div>
                    <div className="mb-2 text-xs font-medium" style={{ color: 'var(--ew-primary)' }}>新增明细</div>
                    <div className="space-y-2">
                      {(lineChanges.added || []).map((line: Record<string, any>, index: number) => (
                        <div key={`added-${line.id || index}`} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'color-mix(in srgb, var(--ew-primary) 18%, transparent)', background: 'var(--ew-primary-tint)', color: 'var(--ew-primary)' }}>
                          {line.product_name || `明细#${line.id || index}`} · 数量 {line.quantity || 0} · 金额 ¥{Number(line.amount || 0).toLocaleString()}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(lineChanges.removed || []).length > 0 && (
                  <div>
                    <div className="mb-2 text-xs font-medium" style={{ color: 'var(--ew-error)' }}>删除明细</div>
                    <div className="space-y-2">
                      {(lineChanges.removed || []).map((line: Record<string, any>, index: number) => (
                        <div key={`removed-${line.id || index}`} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'color-mix(in srgb, var(--ew-error) 18%, transparent)', background: 'var(--ew-error-tint)', color: 'var(--ew-error)' }}>
                          {line.product_name || `明细#${line.id || index}`} · 数量 {line.quantity || 0} · 金额 ¥{Number(line.amount || 0).toLocaleString()}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(lineChanges.updated || []).length > 0 && (
                  <div className="space-y-3">
                    <div className="text-xs font-medium" style={{ color: 'var(--ew-text-secondary)' }}>修改明细</div>
                    {(lineChanges.updated || []).map((line) => (
                      <div key={`updated-${line.line_id}`} className="rounded-lg border p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                        <div className="mb-2 text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>{line.product_name || `明细#${line.line_id}`}</div>
                        <ChangeList items={line.changes || []} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {termCount > 0 && termChanges && (
              <div className="mt-4 space-y-2">
                <div className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>款项变更</div>
                {(termChanges.added || []).map((t, index) => (
                  <div key={`term-added-${t.id || index}`} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-primary)' }}>
                    新增 {t.name} · ¥{Number(t.amount || 0).toLocaleString()}
                  </div>
                ))}
                {(termChanges.removed || []).map((t, index) => (
                  <div key={`term-removed-${t.id || index}`} className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-error)' }}>
                    删除 {t.name} · ¥{Number(t.amount || 0).toLocaleString()}
                  </div>
                ))}
                {(termChanges.updated || []).map((t) => (
                  <div key={`term-updated-${t.term_id}`} className="rounded-lg border p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                    <div className="mb-2 text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>{t.name || `款项#${t.term_id}`}</div>
                    <ChangeList items={t.changes || []} />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

interface BasicInfoPanelProps {
  contract: PurchaseContract | SalesContract;
  type: 'purchase' | 'sales';
}

const BasicInfoPanel: React.FC<BasicInfoPanelProps> = ({ contract, type }) => {
  const isPurchase = type === 'purchase';
  const canViewAmounts = useCanViewAmounts();
  const pc = contract as PurchaseContract;
  const sc = contract as SalesContract;
  const entityType: EntityType = isPurchase ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';

  return (
    <div className="space-y-6">
      <div className="ew-card">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-sm">
          <InfoField label="合同编号" value={<span className="font-mono font-medium">{contract.contract_no}</span>} />
          <InfoField label={isPurchase ? '供应商' : '客户'} value={<span className="font-medium">{isPurchase ? pc.supplier_name : sc.sign_company_name}</span>} />
          {!isPurchase && sc.project_name && <InfoField label="项目名称" value={<span className="font-medium">{sc.project_name}</span>} />}
          <InfoField label="签订日期" value={<span className="font-medium">{isPurchase ? pc.created_at : sc.signed_date}</span>} />
          <InfoField label="合同负责人" value={<span className="font-medium">{contract.owner_name || '-'}</span>} />
          <InfoField label="发起人" value={<span className="font-medium">{contract.created_by_name || '-'}</span>} />
          {contract.approved_by && <InfoField label="审核人" value={<span className="font-medium">{contract.approved_by}</span>} />}
        </div>
      </div>

      <DetailCustomFields entityType={entityType} record={contract} location="DETAIL_BASIC" />

      {canViewAmounts && <div className="ew-card" style={{ background: 'var(--ew-surface-low)' }}>
        <h4 className="mb-3 text-sm font-bold" style={{ color: 'var(--ew-text-primary)' }}>金额信息</h4>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-sm">
          <InfoField label="合同总额" value={<span className="text-lg font-bold">¥{contract.total_amount?.toLocaleString()}</span>} />
          <InfoField label={isPurchase ? '已付款' : '已收款'} value={<span className="text-lg font-bold" style={{ color: isPurchase ? 'var(--ew-error)' : 'var(--ew-primary)' }}>¥{(isPurchase ? pc.paid_amount : sc.received_amount)?.toLocaleString() || 0}</span>} />
          <InfoField label={isPurchase ? '已到票' : '已开票'} value={<span className="text-lg font-bold" style={{ color: 'var(--ew-secondary)' }}>¥{contract.invoiced_amount?.toLocaleString() || 0}</span>} />
        </div>
      </div>}

      {(contract.warranty_years != null || contract.warranty_start_date || contract.warranty_end_date || (!isPurchase && (sc.operation_start_date || sc.operation_end_date))) && (
        <div className="ew-card" style={{ background: 'var(--ew-tertiary-tint)' }}>
          <h4 className="mb-3 text-sm font-bold" style={{ color: 'var(--ew-tertiary)' }}>维保信息</h4>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-sm">
            <InfoField
              label="维保期限"
              value={<span className="font-medium">{contract.warranty_years != null && Number(contract.warranty_years) > 0 ? `${contract.warranty_years} 年（自验收合格起算）` : '—'}</span>}
            />
            <InfoField
              label="维保开始"
              value={<span className="font-medium font-mono">{contract.warranty_start_date || (!isPurchase ? sc.operation_start_date : null) || '待验收合格后自动起算'}</span>}
            />
            <InfoField
              label="维保结束"
              value={<span className="font-medium font-mono">{contract.warranty_end_date || (!isPurchase ? sc.operation_end_date : null) || '待验收合格后自动起算'}</span>}
            />
          </div>
        </div>
      )}

      {(isPurchase ? pc.notes : sc.remarks) && (
        <div className="ew-card">
          <span className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>备注</span>
          <p className="mt-2 rounded-lg p-3 text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-secondary)' }}>{isPurchase ? pc.notes : sc.remarks}</p>
        </div>
      )}

      <ExtendedInfoSection entityType={entityType} record={contract} />
    </div>
  );
};

const InfoField: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="space-y-1">
    <span className="text-xs uppercase tracking-[0.12em]" style={{ color: 'var(--ew-text-muted)' }}>{label}</span>
    <div style={{ color: 'var(--ew-text-primary)' }}>{value}</div>
  </div>
);

interface ExtendedInfoSectionProps {
  entityType: EntityType;
  record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const content = containerRef.current.querySelector('.grid');
        setHasContent(content !== null && content.children.length > 0);
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [entityType, record]);

  if (hasContent === false) return null;

  return (
    <div ref={containerRef} className={`ew-card ${hasContent === null ? 'opacity-0' : ''}`} style={{ background: 'var(--ew-surface-low)' }}>
      <h4 className="mb-3 text-sm font-bold" style={{ color: 'var(--ew-text-primary)' }}>扩展信息</h4>
      <DetailCustomFields entityType={entityType} record={record} location="DETAIL_EXTENDED" />
    </div>
  );
};
