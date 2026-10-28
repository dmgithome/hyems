import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api } from '../services/api';
import { PurchaseContract, StockDocument } from '../types';
import { ArrowDownToLine, ChevronDown, ChevronRight, Search, Undo2 } from 'lucide-react';
import { useCan } from '../store/useStore';
import { StockReversalModal } from './finance/StockReversalModal';
import { ContractExecModal } from './warehouse/ContractExecModal';

export const PurchaseInboundList: React.FC = () => {
  const [isLoading, setIsLoading] = useState(true);
  const [docs, setDocs] = useState<StockDocument[]>([]);
  const [reversingDocId, setReversingDocId] = useState<number | null>(null);
  const canReverse = useCan('stock.reverse');
  const [contracts, setContracts] = useState<PurchaseContract[]>([]);

  const [search, setSearch] = useState('');

  // 新建入库：选一次合同，整单多行一次提交（WP4）
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const [expandedDocIds, setExpandedDocIds] = useState<Set<number>>(() => new Set());
  const [docDetailsMap, setDocDetailsMap] = useState<Record<number, any>>({});
  const [docDetailsLoadingMap, setDocDetailsLoadingMap] = useState<Record<number, boolean>>({});

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [normalDocs, reversalDocs, contractList] = await Promise.all([
        api.getStockDocumentsByFilters({ direction: 'IN', businessType: 'PURCHASE_IN' }),
        api.getStockDocumentsByFilters({ businessType: 'PURCHASE_IN_REVERSAL' }),
        api.getPurchaseContracts(),
      ]);
      // 冲红单与原单一起按时间倒序显示
      setDocs([...normalDocs, ...reversalDocs].sort((a, b) => b.id - a.id));
      setContracts(contractList);
    } catch (err: any) {
      toast.error(err?.message || '加载采购入库数据失败');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const contractMap = useMemo(() => {
    const map: Record<number, PurchaseContract> = {};
    contracts.forEach(c => { map[c.id] = c; });
    return map;
  }, [contracts]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(d => {
      const c = d.contract_id ? contractMap[d.contract_id] : undefined;
      return String(d.doc_no || '').toLowerCase().includes(q) ||
        String(d.movement_date || '').toLowerCase().includes(q) ||
        String(d.warehouse || '').toLowerCase().includes(q) ||
        String(c?.contract_no || '').toLowerCase().includes(q) ||
        String(c?.supplier_name || '').toLowerCase().includes(q);
    });
  }, [docs, search, contractMap]);

  const openCreate = () => setCreateModalOpen(true);

  const toggleDocDetail = async (docId: number) => {
    const isExpanded = expandedDocIds.has(docId);
    setExpandedDocIds(prev => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });

    if (!isExpanded && !docDetailsMap[docId] && !docDetailsLoadingMap[docId]) {
      setDocDetailsLoadingMap(prev => ({ ...prev, [docId]: true }));
      try {
        const detail = await api.getStockDocumentDetail(docId);
        setDocDetailsMap(prev => ({ ...prev, [docId]: detail }));
      } catch {
        toast.error('加载单据明细失败');
      } finally {
        setDocDetailsLoadingMap(prev => ({ ...prev, [docId]: false }));
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <div className="ew-kicker">purchase inbound</div>
          <h1 className="ew-page-title">采购入库</h1>
          <p className="ew-page-subtitle">选一次采购合同，各行扫码或填数量，一次提交（必须关联已审核合同）。</p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={openCreate}
            className="ew-btn-primary text-sm"
          >
            <ArrowDownToLine size={16} />
            新建入库
          </button>
        </div>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="p-4 border-b" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full ew-input pl-9"
              placeholder="搜索单号/日期/仓库"
            />
          </div>
        </div>

        <table className="ew-table w-full text-sm text-left">
          <thead>
            <tr>
              <th className="px-6 py-4">单号</th>
              <th className="px-6 py-4">关联合同</th>
              <th className="px-6 py-4">供应商</th>
              <th className="px-6 py-4">日期</th>
              <th className="px-6 py-4">仓库</th>
              <th className="px-6 py-4 text-right">数量</th>
              <th className="px-6 py-4">操作</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载中...</td></tr>
            ) : filteredDocs.length === 0 ? (
              <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无入库单据</td></tr>
            ) : (
              filteredDocs.map(doc => (
                <React.Fragment key={doc.id}>
                  {(() => {
                    const c = doc.contract_id ? contractMap[doc.contract_id] : undefined;
                    return (
                  <tr>
                    <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{doc.doc_no}
                        {doc.reversal_of_doc_id ? <span className="ew-pill ew-pill-danger ml-2">冲红单</span> : null}
                        {doc.reversed ? <span className="ew-pill ew-pill-neutral ml-2">已冲红</span> : null}
                        {doc.reversal_reason ? <div className="mt-1 text-xs text-[var(--ew-text-muted)]">原因：{doc.reversal_reason}</div> : null}
                      </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)] font-mono text-xs">{c?.contract_no || '-'}</td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{c?.supplier_name || '-'}</td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{doc.movement_date}</td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{doc.warehouse || '-'}</td>
                    <td className="px-6 py-4 text-right font-mono font-bold" style={{ color: doc.reversal_of_doc_id ? 'var(--ew-error)' : 'var(--ew-primary)' }}>{doc.reversal_of_doc_id ? '-' : '+'}{doc.total_quantity ?? '-'}</td>
                    <td className="px-6 py-4">
                      <button
                        onClick={() => toggleDocDetail(doc.id)}
                        className="ew-btn-outline ew-btn-sm text-xs"
                      >
                        {expandedDocIds.has(doc.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        明细
                      </button>
                      {canReverse && !doc.reversal_of_doc_id && (
                        <button onClick={() => setReversingDocId(doc.id)} className="ew-btn-outline ew-btn-sm text-xs ml-2">
                          <Undo2 size={14} />冲红
                        </button>
                      )}
                    </td>
                  </tr>

                    );
                  })()}

                  {expandedDocIds.has(doc.id) && (
                    <tr>
                      <td colSpan={7} className="px-6 py-3 bg-[var(--ew-surface-low)]">
                        {docDetailsLoadingMap[doc.id] ? (
                          <div className="text-xs text-[var(--ew-text-muted)]">加载单据明细中...</div>
                        ) : (
                          <div className="space-y-2">
                            {(docDetailsMap[doc.id]?.lines || []).length === 0 ? (
                              <div className="text-xs text-[var(--ew-text-muted)]">暂无单据行</div>
                            ) : (
                              (docDetailsMap[doc.id]?.lines || []).map((line: any) => (
                                <div key={line.id} className="p-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded">
                                  <div className="flex justify-between text-xs text-[var(--ew-text-secondary)]">
                                    <div className="font-medium text-[var(--ew-text-primary)]">{line.product_name || `型号#${line.product_model_id}`}</div>
                                    <div>仓位: {line.warehouse || '-'} · 数量: {line.quantity}</div>
                                  </div>
                                  <div className="mt-1 text-[11px] text-[var(--ew-text-muted)]">
                                    SN（{line.serial_numbers?.length || 0}）: <span className="font-mono break-all">{(line.serial_numbers || []).join(', ') || '-'}</span>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>

      <ContractExecModal direction="IN" open={createModalOpen} onClose={() => setCreateModalOpen(false)} onDone={() => void loadData()} />
      <StockReversalModal
        docId={reversingDocId}
        onClose={() => setReversingDocId(null)}
        onDone={() => {
          setDocDetailsMap({});
          void loadData();
        }}
      />
    </div>
  );
};
