import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, generateCode } from '../services/api';
import { PurchaseContract, PurchaseContractLine, StockDocument } from '../types';
import { Modal } from './Modal';
import { ArrowDownToLine, ChevronDown, ChevronRight, FileText, Search, Undo2 } from 'lucide-react';
import { useCan } from '../store/useStore';
import { StockReversalModal } from './finance/StockReversalModal';
import { openLabelWindow } from './deviceLabels';
import { useProducts } from './warehouse/common';
import { InboundPlaceFields, useArrivalInspection } from './warehouse/StockExecFields';

type CreateStep = 'SELECT_CONTRACT' | 'SELECT_LINE' | 'FILL_SN';

export const PurchaseInboundList: React.FC = () => {
  const [isLoading, setIsLoading] = useState(true);
  const [docs, setDocs] = useState<StockDocument[]>([]);
  const [reversingDocId, setReversingDocId] = useState<number | null>(null);
  const canReverse = useCan('stock.reverse');
  const [contracts, setContracts] = useState<PurchaseContract[]>([]);

  const [search, setSearch] = useState('');

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createStep, setCreateStep] = useState<CreateStep>('SELECT_CONTRACT');
  const [selectedContract, setSelectedContract] = useState<PurchaseContract | null>(null);
  const [lines, setLines] = useState<PurchaseContractLine[]>([]);
  const [isLoadingLines, setIsLoadingLines] = useState(false);
  const [selectedLine, setSelectedLine] = useState<PurchaseContractLine | null>(null);

  // S5：仓库为主数据；数量物料录入数量
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [binId, setBinId] = useState<number | null>(null);
  const [serialInput, setSerialInput] = useState('');
  const [quantityInput, setQuantityInput] = useState('');
  const inspectionOn = useArrivalInspection();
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

  const openCreate = () => {
    setCreateModalOpen(true);
    setCreateStep('SELECT_CONTRACT');
    setSelectedContract(null);
    setLines([]);
    setSelectedLine(null);
    setBinId(null);
    setSerialInput('');
    setQuantityInput('');
  };

  const parseSerialInput = (raw: string): string[] => {
    return raw
      .split(/\r?\n/)
      .flatMap(l => l.split(/[,\s]+/))
      .map(sn => sn.trim())
      .filter(Boolean);
  };

  const getRemaining = (line: PurchaseContractLine): number => {
    return Math.max(0, (line.quantity || 0) - (line.delivered_quantity || 0));
  };

  const loadLines = async (contract: PurchaseContract) => {
    setIsLoadingLines(true);
    try {
      const data = await api.getPurchaseContractLines(contract.id);
      setLines(data);
    } catch (err: any) {
      toast.error(err?.message || '加载合同明细失败');
      setLines([]);
    } finally {
      setIsLoadingLines(false);
    }
  };

  const selectContract = async (contract: PurchaseContract) => {
    setSelectedContract(contract);
    setSelectedLine(null);
    setCreateStep('SELECT_LINE');
    await loadLines(contract);
  };

  const selectLine = (line: PurchaseContractLine) => {
    setSelectedLine(line);
    setQuantityInput(String(getRemaining(line)));
    setCreateStep('FILL_SN');
  };

  const submitInbound = async () => {
    if (!selectedContract) {
      toast.error('请先选择采购合同');
      return;
    }
    if (!selectedLine) {
      toast.error('请先选择合同明细行');
      return;
    }
    if (!warehouseId) {
      toast.error('请选择入库仓库');
      return;
    }
    const remaining = getRemaining(selectedLine);
    const place = { warehouse_id: warehouseId, ...(binId ? { bin_id: binId } : {}) };

    if (byQuantity) {
      const qty = Number(quantityInput);
      if (!(qty > 0)) {
        toast.error('请填写入库数量');
        return;
      }
      if (qty > remaining) {
        toast.error(`入库数量超过剩余数量（剩余 ${remaining}）`);
        return;
      }
      try {
        const res = await api.purchaseContractInbound(selectedContract.id, { contract_line_id: selectedLine.id, ...place, quantity: qty });
        toast.success(`入库成功：${qty}${unit}`, { description: res?.inspection ? '已进入待检区，验收后才能出库' : undefined });
        setCreateModalOpen(false);
        await loadData();
      } catch (err: any) {
        toast.error(err?.message || '入库失败');
      }
      return;
    }

    const sns = parseSerialInput(serialInput);
    if (sns.length === 0) {
      toast.error('请至少输入一个设备 SN');
      return;
    }
    const unique = Array.from(new Set(sns));
    if (unique.length !== sns.length) {
      toast.error('SN 列表中存在重复值，请检查');
      return;
    }
    if (unique.length > remaining) {
      toast.error(`入库数量超过剩余数量（剩余 ${remaining} 台）`);
      return;
    }

    try {
      const res = await api.purchaseContractInbound(selectedContract.id, {
        contract_line_id: selectedLine.id,
        ...place,
        serial_numbers: unique,
      });
      // 入库完成提示打印本批设备标签（S4 需求 12.4）
      toast.success(`入库成功：${unique.length} 台`, {
        description: res?.inspection ? '已进入待检区，验收后才能出库' : undefined,
        duration: 10000,
        action: {
          label: '打印本批标签',
          onClick: () => {
            api.printDeviceLabels({ serial_numbers: unique })
              .then((r) => openLabelWindow(r.html))
              .catch((e: any) => toast.error(e?.message || '生成标签失败'));
          },
        },
      });
      setCreateModalOpen(false);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || '入库失败');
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
          <div className="ew-kicker">purchase inbound</div>
          <h1 className="ew-page-title">采购入库</h1>
          <p className="ew-page-subtitle">独立录入采购入库单（必须关联合同）。</p>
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

      <Modal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="新建采购入库"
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
              onClick={submitInbound}
              disabled={createStep !== 'FILL_SN'}
              className="ew-btn-primary disabled:opacity-40"
            >
              确认入库
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-secondary)] space-y-1">
            <div className="flex items-center justify-between">
              <div className="font-medium">入库单号</div>
              <div className="font-mono text-xs text-[var(--ew-text-muted)]">{generateCode('PI')}</div>
            </div>
            <div className="text-xs text-[var(--ew-text-muted)]">说明：采购入库必须关联合同与合同明细行，确认后立即影响库存。</div>
          </div>

          {/* Step 1: Select contract */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">1) 选择采购合同</div>
            <div className="max-h-40 overflow-y-auto border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface)]">
              {contracts.length === 0 ? (
                <div className="p-3 text-sm text-[var(--ew-text-muted)]">暂无采购合同</div>
              ) : (
                contracts.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectContract(c)}
                    className={`w-full text-left px-3 py-2 border-b border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)] text-sm ${selectedContract?.id === c.id ? 'bg-[var(--ew-primary-tint)]' : ''}`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-mono text-[var(--ew-text-primary)]">{c.contract_no}</div>
                      <div className="text-xs text-[var(--ew-text-muted)]">{c.created_at}</div>
                    </div>
                    <div className="text-xs text-[var(--ew-text-muted)]">供应商：{c.supplier_name || '-'}</div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Step 2: Select line */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">2) 选择合同明细行</div>
            {!selectedContract ? (
              <div className="p-3 text-sm text-[var(--ew-text-muted)] border border-dashed border-[var(--ew-outline-soft)] rounded-lg">请先选择采购合同</div>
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
                        className={`w-full text-left px-3 py-2 border-b border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)] text-sm ${selectedLine?.id === l.id ? 'bg-[var(--ew-primary-tint)]' : ''}`}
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

          {/* Step 3: Fill SN */}
          <div className="space-y-2">
            <div className="text-sm font-bold text-[var(--ew-text-primary)]">3) 录入仓库与{byQuantity ? '数量' : ' SN'}</div>
            {!selectedLine ? (
              <div className="p-3 text-sm text-[var(--ew-text-muted)] border border-dashed border-[var(--ew-outline-soft)] rounded-lg">请先选择合同明细行</div>
            ) : (
              <>
                <InboundPlaceFields
                  warehouseId={warehouseId}
                  binId={binId}
                  onWarehouseChange={setWarehouseId}
                  onBinChange={setBinId}
                  inspectionOn={inspectionOn}
                />
                {byQuantity ? (
                  <label className="ew-field">
                    <span>入库数量{unit ? `（${unit}）` : ''} · 剩余 {getRemaining(selectedLine)}</span>
                    <input type="number" min={0} step="any" max={getRemaining(selectedLine)} className="ew-input" value={quantityInput} onChange={(e) => setQuantityInput(e.target.value)} />
                  </label>
                ) : (
                <div>
                  <label className="ew-label">设备 SN（每行一个，或用逗号/空格分隔）</label>
                  <textarea
                    value={serialInput}
                    onChange={(e) => setSerialInput(e.target.value)}
                    className="w-full h-28 px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-primary)] font-mono"
                    placeholder="SN001\nSN002\nSN003"
                  />
                  <div className="mt-1 text-xs text-[var(--ew-text-muted)] flex items-center gap-2">
                    <FileText size={12} />
                    预计入库 {Array.from(new Set(parseSerialInput(serialInput))).length} 台
                  </div>
                </div>
                )}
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
