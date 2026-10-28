import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, generateCode } from '../services/api';
import { SalesContract, SalesContractLine, StockDocument } from '../types';
import { Modal } from './Modal';
import { ArrowUpFromLine, ChevronDown, ChevronRight, FileText, Search, Undo2 } from 'lucide-react';
import { useCan } from '../store/useStore';
import { StockReversalModal } from './finance/StockReversalModal';
import { useProducts } from './warehouse/common';
import { OutboundDevicePicker, QuantityOutboundFields } from './warehouse/StockExecFields';

type CreateStep = 'SELECT_CONTRACT' | 'SELECT_LINE' | 'SELECT_DEVICES';

export const SalesOutboundList: React.FC = () => {
  const [isLoading, setIsLoading] = useState(true);
  const [docs, setDocs] = useState<StockDocument[]>([]);
  const [reversingDocId, setReversingDocId] = useState<number | null>(null);
  const canReverse = useCan('stock.reverse');
  const [contracts, setContracts] = useState<SalesContract[]>([]);

  const [search, setSearch] = useState('');

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createStep, setCreateStep] = useState<CreateStep>('SELECT_CONTRACT');
  const [selectedContract, setSelectedContract] = useState<SalesContract | null>(null);
  const [lines, setLines] = useState<SalesContractLine[]>([]);
  const [isLoadingLines, setIsLoadingLines] = useState(false);
  const [selectedLine, setSelectedLine] = useState<SalesContractLine | null>(null);

  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  // S5：数量物料按仓库 + 数量出库
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [binId, setBinId] = useState<number | null>(null);
  const [quantityInput, setQuantityInput] = useState('');
  const products = useProducts();
  const selectedProduct = selectedLine ? products.find((p) => p.id === selectedLine.product_model_id) : undefined;
  const byQuantity = selectedProduct?.track_mode === 'QUANTITY';
  const unit = byQuantity ? selectedProduct?.unit || '' : '台';

  const [expandedDocIds, setExpandedDocIds] = useState<Set<number>>(() => new Set());
  const [docDetailsMap, setDocDetailsMap] = useState<Record<number, any>>({});
  const [docDetailsLoadingMap, setDocDetailsLoadingMap] = useState<Record<number, boolean>>({});

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [normalDocs, reversalDocs, contractList] = await Promise.all([
        api.getStockDocumentsByFilters({ direction: 'OUT', businessType: 'SALES_OUT' }),
        api.getStockDocumentsByFilters({ businessType: 'SALES_OUT_REVERSAL' }),
        api.getSalesContracts(),
      ]);
      // 冲红单与原单一起按时间倒序显示
      setDocs([...normalDocs, ...reversalDocs].sort((a, b) => b.id - a.id));
      setContracts(contractList);
    } catch (err: any) {
      toast.error(err?.message || '加载销售出库数据失败');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const contractMap = useMemo(() => {
    const map: Record<number, SalesContract> = {};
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
        String(c?.contract_no || '').toLowerCase().includes(q) ||
        String(c?.sign_company_name || '').toLowerCase().includes(q) ||
        String(c?.project_name || '').toLowerCase().includes(q);
    });
  }, [docs, search, contractMap]);

  const openCreate = () => {
    setCreateModalOpen(true);
    setCreateStep('SELECT_CONTRACT');
    setSelectedContract(null);
    setLines([]);
    setSelectedLine(null);
    setSelectedSerials([]);
    setWarehouseId(null);
    setBinId(null);
    setQuantityInput('');
  };

  const getRemaining = (line: SalesContractLine): number => {
    return Math.max(0, (line.quantity || 0) - (line.shipped_quantity || 0));
  };

  const loadLines = async (contract: SalesContract) => {
    setIsLoadingLines(true);
    try {
      const data = await api.getSalesContractLines(contract.id);
      setLines(data);
    } catch (err: any) {
      toast.error(err?.message || '加载合同明细失败');
      setLines([]);
    } finally {
      setIsLoadingLines(false);
    }
  };

  const selectContract = async (contract: SalesContract) => {
    setSelectedContract(contract);
    setSelectedLine(null);
    setSelectedSerials([]);
    setCreateStep('SELECT_LINE');
    await loadLines(contract);
  };

  const selectLine = (line: SalesContractLine) => {
    setSelectedLine(line);
    setSelectedSerials([]);
    setWarehouseId(null);
    setBinId(null);
    setQuantityInput(String(getRemaining(line)));
    setCreateStep('SELECT_DEVICES');
  };

  const submitOutbound = async () => {
    if (!selectedContract) {
      toast.error('请先选择销售合同');
      return;
    }
    if (!selectedLine) {
      toast.error('请先选择合同明细行');
      return;
    }
    if (byQuantity) {
      const qty = Number(quantityInput);
      const left = getRemaining(selectedLine);
      if (!warehouseId) {
        toast.error('请选择出库仓库');
        return;
      }
      if (!(qty > 0)) {
        toast.error('请填写出库数量');
        return;
      }
      if (qty > left) {
        toast.error(`出库数量超过剩余数量（剩余 ${left}）`);
        return;
      }
      try {
        await api.salesContractOutbound(selectedContract.id, {
          contract_line_id: selectedLine.id,
          quantity: qty,
          warehouse_id: warehouseId,
          ...(binId ? { bin_id: binId } : {}),
        });
        toast.success(`出库成功：${qty}${unit}`);
        setCreateModalOpen(false);
        await loadData();
      } catch (err: any) {
        toast.error(err?.message || '出库失败');
      }
      return;
    }
    if (selectedSerials.length === 0) {
      toast.error('请至少选择一个要出库的设备');
      return;
    }
    const remaining = getRemaining(selectedLine);
    if (selectedSerials.length > remaining) {
      toast.error(`出库数量超过剩余数量（剩余 ${remaining} 台）`);
      return;
    }

    try {
      await api.salesContractOutbound(selectedContract.id, {
        contract_line_id: selectedLine.id,
        serial_numbers: selectedSerials,
      });
      toast.success(`出库成功：${selectedSerials.length} 台`);
      setCreateModalOpen(false);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || '出库失败');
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
          <div className="ew-kicker">sales outbound</div>
          <h1 className="ew-page-title">销售出库</h1>
          <p className="ew-page-subtitle">独立录入销售出库单（必须关联合同）。</p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={openCreate}
            className="ew-btn-primary text-sm"
          >
            <ArrowUpFromLine size={16} />
            新建出库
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
              placeholder="搜索单号/日期/合同号/客户/项目"
            />
          </div>
        </div>

        <table className="ew-table w-full text-sm text-left">
          <thead>
            <tr>
              <th className="px-6 py-4">单号</th>
              <th className="px-6 py-4">关联合同</th>
              <th className="px-6 py-4">客户/签约方</th>
              <th className="px-6 py-4">日期</th>
              <th className="px-6 py-4 text-right">数量</th>
              <th className="px-6 py-4">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
            {isLoading ? (
              <tr><td colSpan={6} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载中...</td></tr>
            ) : filteredDocs.length === 0 ? (
              <tr><td colSpan={6} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无出库单据</td></tr>
            ) : (
              filteredDocs.map(doc => {
                const c = doc.contract_id ? contractMap[doc.contract_id] : undefined;
                return (
                  <React.Fragment key={doc.id}>
                    <tr>
                      <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{doc.doc_no}
                          {doc.reversal_of_doc_id ? <span className="ew-pill ew-pill-danger ml-2">冲红单</span> : null}
                          {doc.reversed ? <span className="ew-pill ew-pill-neutral ml-2">已冲红</span> : null}
                          {doc.reversal_reason ? <div className="mt-1 text-xs text-[var(--ew-text-muted)]">原因：{doc.reversal_reason}</div> : null}
                        </td>
                      <td className="px-6 py-4 text-[var(--ew-text-secondary)] font-mono text-xs">{c?.contract_no || '-'}</td>
                      <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{c?.sign_company_name || '-'}</td>
                      <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{doc.movement_date}</td>
                      <td className="px-6 py-4 text-right font-mono font-bold" style={{ color: doc.reversal_of_doc_id ? 'var(--ew-primary)' : 'var(--ew-tertiary)' }}>{doc.reversal_of_doc_id ? '+' : '-'}{doc.total_quantity ?? '-'}</td>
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

                    {expandedDocIds.has(doc.id) && (
                      <tr>
                        <td colSpan={6} className="px-6 py-3 bg-[var(--ew-surface-low)]">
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
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Modal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="新建销售出库"
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateModalOpen(false)}
              className="ew-btn-outline"
            >
              取消
            </button>
            <button
              type="button"
              onClick={submitOutbound}
              disabled={createStep !== 'SELECT_DEVICES'}
              className="ew-btn-primary disabled:opacity-40"
            >
              确认出库
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-secondary)] space-y-1">
            <div className="flex items-center justify-between">
              <div className="font-medium">出库单号</div>
              <div className="font-mono text-xs text-[var(--ew-text-muted)]">{generateCode('SO')}</div>
            </div>
            <div className="text-xs text-[var(--ew-text-muted)]">说明：销售出库必须关联合同与合同明细行，确认后立即影响库存。</div>
          </div>

          {/* Step 1: Select contract */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">1) 选择销售合同</div>
            <div className="max-h-40 overflow-y-auto border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface)]">
              {contracts.length === 0 ? (
                <div className="p-3 text-sm text-[var(--ew-text-muted)]">暂无销售合同</div>
              ) : (
                contracts.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectContract(c)}
                    className={`w-full text-left px-3 py-2 border-b border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)] text-sm ${selectedContract?.id === c.id ? 'bg-[var(--ew-secondary-tint)]' : ''}`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-[var(--ew-text-primary)]">{c.contract_no}</div>
                      <div className="text-xs text-[var(--ew-text-muted)]">{c.signed_date}</div>
                    </div>
                    <div className="text-xs text-[var(--ew-text-muted)]">客户：{c.sign_company_name || '-'} · 项目：{c.project_name || '-'}</div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Step 2: Select line */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">2) 选择合同明细行</div>
            {!selectedContract ? (
              <div className="p-3 text-sm text-[var(--ew-text-muted)] border border-dashed border-[var(--ew-outline-soft)] rounded-lg">请先选择销售合同</div>
            ) : isLoadingLines ? (
              <div className="p-3 text-sm text-[var(--ew-text-muted)]">加载明细中...</div>
            ) : (
              <div className="max-h-40 overflow-y-auto border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface)]">
                {lines.length === 0 ? (
                  <div className="p-3 text-sm text-[var(--ew-text-muted)]">该合同暂无明细</div>
                ) : (
                  lines.map(l => {
                    const remaining = getRemaining(l);
                    return (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => selectLine(l)}
                        className={`w-full text-left px-3 py-2 border-b border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)] text-sm ${selectedLine?.id === l.id ? 'bg-[var(--ew-secondary-tint)]' : ''}`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="font-medium text-[var(--ew-text-primary)]">{l.product_name}</div>
                          <div className="text-xs text-[var(--ew-text-muted)]">剩余 {remaining} / {l.quantity}</div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Step 3: Select devices */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">3) {byQuantity ? '选择出库仓库与数量' : '选择出库设备 SN'}</div>
            {!selectedLine || !selectedContract ? (
              <div className="p-3 text-sm text-[var(--ew-text-muted)] border border-dashed border-[var(--ew-outline-soft)] rounded-lg">请先选择合同明细行</div>
            ) : (
              <>
                <div className="p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-secondary)] space-y-1">
                  <div>产品：<span className="font-medium">{selectedLine.product_name}</span>{byQuantity && <span className="ew-pill ew-pill-neutral ml-2">按数量管理</span>}</div>
                  <div>计划 {selectedLine.quantity}{unit} · 已出库 {selectedLine.shipped_quantity || 0}{unit} · 剩余 {getRemaining(selectedLine)}{unit}</div>
                </div>

                {byQuantity ? (
                  <QuantityOutboundFields
                    key={selectedLine.id}
                    productId={selectedLine.product_model_id}
                    unit={selectedProduct?.unit}
                    remaining={getRemaining(selectedLine)}
                    warehouseId={warehouseId}
                    binId={binId}
                    quantity={quantityInput}
                    onWarehouseChange={setWarehouseId}
                    onBinChange={setBinId}
                    onQuantityChange={setQuantityInput}
                  />
                ) : (
                  <OutboundDevicePicker
                    key={selectedLine.id}
                    productId={selectedLine.product_model_id}
                    contractId={selectedContract.id}
                    remaining={getRemaining(selectedLine)}
                    selected={selectedSerials}
                    onChange={setSelectedSerials}
                  />
                )}

                <div className="flex justify-end items-center text-xs text-[var(--ew-text-muted)]">
                  <span className="flex items-center gap-1">
                    <FileText size={12} />
                    待检、不合格、维修、在途仓库的设备及预留给其他合同的设备不能出库
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </Modal>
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

