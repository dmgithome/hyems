import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDownToLine, ArrowUpFromLine, ListChecks, Search } from 'lucide-react';
import { api, type ContractStockTask } from '../../services/api';
import { Modal } from '../Modal';
import { openLabelWindow } from '../deviceLabels';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from '../SerialInput';
import { DevicePickerDialog } from '../DevicePickerDialog';
import { errMsg, fmtQty, useProducts } from './common';
import { InboundPlaceFields, QuantityOutboundFields, useArrivalInspection } from './StockExecFields';

// --------------------------------------------
// 整单入库 / 出库（WP4）：选一次合同（只列已审核且未执行完的，可搜索），列出所有未执行完的行，
// 每行录序列号（扫码枪 / 粘贴 / 从库存中选）或数量，没填的行跳过，一次提交生成一张多行单据。
// 合同详情里点某行的“入库 / 出库”时预选该合同并突出该行。
// --------------------------------------------

interface LineState {
  serials: string[];
  validity: SerialEntryState | null;
  quantity: string;
  warehouse_id: number | null;
  bin_id: number | null;
}

const emptyLine = (): LineState => ({ serials: [], validity: null, quantity: '', warehouse_id: null, bin_id: null });

export const ContractExecModal: React.FC<{
  direction: 'IN' | 'OUT';
  open: boolean;
  onClose: () => void;
  /** 预选的合同（合同详情页） */
  contractId?: number | null;
  /** 突出显示的明细行 */
  focusLineId?: number | null;
  onDone?: () => void;
}> = ({ direction, open, onClose, contractId: presetContractId, focusLineId, onDone }) => {
  const inbound = direction === 'IN';
  const [tasks, setTasks] = useState<ContractStockTask[] | null>(null);
  const [contractId, setContractId] = useState<number | null>(presetContractId ?? null);
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Record<number, LineState>>({});
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [binId, setBinId] = useState<number | null>(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [pickerLine, setPickerLine] = useState<number | null>(null);
  const inspectionOn = useArrivalInspection();
  const products = useProducts();
  const focusRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setTasks(null);
    setContractId(presetContractId ?? null);
    setLines({});
    setRemarks('');
    setSearch('');
    setBinId(null);
    api.getContractStockTasks(direction)
      .then((r) => { if (!cancelled) setTasks(r.contracts); })
      .catch((e) => { if (!cancelled) { setTasks([]); toast.error(errMsg(e, '加载待执行合同失败')); } });
    return () => { cancelled = true; };
  }, [open, direction, presetContractId]);

  const contract = useMemo(() => tasks?.find((c) => c.contract_id === contractId) ?? null, [tasks, contractId]);
  const productOf = (id: number) => products.find((p) => p.id === id);
  const isQty = (productId: number) => productOf(productId)?.track_mode === 'QUANTITY';
  const unitOf = (productId: number) => (isQty(productId) ? productOf(productId)?.unit || '' : '台');

  useEffect(() => {
    if (contract && focusLineId) window.setTimeout(() => focusRef.current?.scrollIntoView({ block: 'nearest' }), 50);
  }, [contract, focusLineId]);

  const filteredContracts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = tasks ?? [];
    if (!q) return list;
    return list.filter((c) => [c.contract_no, c.partner_name, c.terminal_customer_name, ...c.lines.map((l) => l.product_name)].some((x) => String(x || '').toLowerCase().includes(q)));
  }, [tasks, search]);

  const lineState = (id: number) => lines[id] ?? emptyLine();
  const patchLine = (id: number, patch: Partial<LineState>) => setLines((prev) => ({ ...prev, [id]: { ...(prev[id] ?? emptyLine()), ...patch } }));

  const filledCount = contract ? contract.lines.filter((l) => {
    const s = lineState(l.id);
    return isQty(l.product_model_id) ? Number(s.quantity) > 0 : s.serials.length > 0;
  }).length : 0;

  const submit = async () => {
    if (!contract) return toast.error('请先选择合同');
    if (inbound && !warehouseId) return toast.error('请选择入库仓库');
    const payload: Array<{ contract_line_id: number; serial_numbers?: string[]; quantity?: number; warehouse_id?: number | null; bin_id?: number | null }> = [];
    for (const [i, l] of contract.lines.entries()) {
      const s = lineState(l.id);
      const label = `第 ${i + 1} 行 ${l.product_name}`;
      if (isQty(l.product_model_id)) {
        if (!s.quantity.trim()) continue;
        const qty = Number(s.quantity);
        if (!(qty > 0)) return toast.error(`${label}：数量必须大于 0`);
        if (qty > l.remaining) return toast.error(`${label}：超过剩余数量 ${fmtQty(l.remaining)}`);
        if (!inbound && !s.warehouse_id) return toast.error(`${label}：请选择出库仓库`);
        payload.push(inbound
          ? { contract_line_id: l.id, quantity: qty, warehouse_id: warehouseId, bin_id: binId }
          : { contract_line_id: l.id, quantity: qty, warehouse_id: s.warehouse_id, bin_id: s.bin_id });
      } else {
        const block = serialEntryBlockMessage(s.validity);
        if (block) return toast.error(`${label}：${block}`);
        if (s.serials.length === 0) continue;
        payload.push(inbound
          ? { contract_line_id: l.id, serial_numbers: s.serials, warehouse_id: warehouseId, bin_id: binId }
          : { contract_line_id: l.id, serial_numbers: s.serials });
      }
    }
    if (payload.length === 0) return toast.error(`请至少在一行填写序列号或数量`);
    setBusy(true);
    try {
      const data = { lines: payload, remarks: remarks.trim() || undefined };
      if (inbound) {
        const r = await api.purchaseContractInboundBatch(contract.contract_id, data);
        const serials = r.lines.flatMap((l) => l.serial_numbers);
        toast.success(`入库成功：${r.lines.length} 行，共 ${fmtQty(r.count)}（${r.doc_no}）`, {
          description: r.inspection ? '已进入待检区，验收后才能出库' : undefined,
          duration: serials.length ? 10000 : undefined,
          // 入库完成提示打印本批设备标签（S4 需求 12.4）
          action: serials.length ? {
            label: '打印本批标签',
            onClick: () => {
              api.printDeviceLabels({ serial_numbers: serials })
                .then((x) => openLabelWindow(x.html))
                .catch((e: any) => toast.error(e?.message || '生成标签失败'));
            },
          } : undefined,
        });
      } else {
        const r = await api.salesContractOutboundBatch(contract.contract_id, data);
        toast.success(`出库成功：${r.lines.length} 行，共 ${fmtQty(r.count)}（${r.doc_no}）`);
      }
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(errMsg(e, inbound ? '入库失败' : '出库失败'));
    } finally {
      setBusy(false);
    }
  };

  const pickerTarget = contract?.lines.find((l) => l.id === pickerLine) ?? null;
  const otherSerials = (lineId: number) => (Object.entries(lines) as Array<[string, LineState]>).filter(([id]) => Number(id) !== lineId).flatMap(([, s]) => s.serials);

  return (
    <Modal
      isOpen={open}
      wide
      onClose={() => !busy && onClose()}
      title={inbound ? '采购入库（整单）' : '销售出库（整单）'}
      footer={
        <>
          {contract && <span className="mr-auto self-center text-sm" style={{ color: 'var(--ew-text-secondary)' }}>已填 {filledCount} / {contract.lines.length} 行，没填的行跳过</span>}
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy || !contract}>
            {inbound ? <ArrowDownToLine size={16} /> : <ArrowUpFromLine size={16} />}
            {busy ? '提交中…' : inbound ? '确认入库' : '确认出库'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {/* 1) 合同 */}
        {tasks === null ? (
          <div className="py-6 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
        ) : !contract ? (
          presetContractId ? (
            <div className="ew-banner ew-banner-warning text-sm">该合同还没审核通过，或已全部{inbound ? '入库' : '出库'}。</div>
          ) : (
            <div className="space-y-2">
              <div className="text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>选择{inbound ? '采购' : '销售'}合同（只列已审核且未{inbound ? '入库' : '出库'}完的）</div>
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
                <input className="ew-input w-full pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={inbound ? '合同号、供应商、物料' : '合同号、客户、医院、物料'} autoFocus />
              </div>
              <div className="max-h-80 overflow-y-auto rounded-lg border" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                {filteredContracts.length === 0 ? (
                  <div className="p-4 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>没有待{inbound ? '入库' : '出库'}的合同</div>
                ) : filteredContracts.map((c) => (
                  <button
                    key={c.contract_id}
                    type="button"
                    onClick={() => setContractId(c.contract_id)}
                    className="w-full border-b px-3 py-2 text-left text-sm hover:bg-[var(--ew-surface-low)]"
                    style={{ borderColor: 'var(--ew-outline-soft)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono" style={{ color: 'var(--ew-text-primary)' }}>{c.contract_no}</span>
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{c.lines.length} 行未完成{c.delivery_deadline ? ` · 交货期 ${c.delivery_deadline}` : ''}</span>
                    </div>
                    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                      {c.partner_name || '—'}{c.terminal_customer_name ? ` · ${c.terminal_customer_name}` : ''} · {c.lines.map((l) => `${l.product_name} 剩 ${fmtQty(l.remaining)}`).join('，')}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <span className="font-mono font-medium" style={{ color: 'var(--ew-text-primary)' }}>{contract.contract_no}</span>
              <span style={{ color: 'var(--ew-text-secondary)' }}>{contract.partner_name || '—'}{contract.terminal_customer_name ? ` · ${contract.terminal_customer_name}` : ''}</span>
              <span className="flex-1" />
              {!presetContractId && <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => { setContractId(null); setLines({}); }} disabled={busy}>换一个合同</button>}
            </div>

            {inbound && (
              <InboundPlaceFields warehouseId={warehouseId} binId={binId} onWarehouseChange={setWarehouseId} onBinChange={setBinId} inspectionOn={inspectionOn} />
            )}

            {/* 2) 各行 */}
            <div className="space-y-3">
              {contract.lines.map((l, i) => {
                const s = lineState(l.id);
                const qty = isQty(l.product_model_id);
                const unit = unitOf(l.product_model_id);
                const focused = focusLineId === l.id;
                return (
                  <div
                    key={l.id}
                    ref={focused ? focusRef : undefined}
                    className="space-y-2 rounded-lg border p-3"
                    style={{ borderColor: focused ? 'var(--ew-secondary)' : 'var(--ew-outline-soft)', boxShadow: focused ? '0 0 0 1px var(--ew-secondary)' : undefined }}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>第 {i + 1} 行</span>
                      <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{l.product_name}{l.model_code ? `（${l.model_code}）` : ''}</span>
                      {qty && <span className="ew-pill ew-pill-neutral">按数量管理</span>}
                      <span className="flex-1" />
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                        计划 {fmtQty(l.quantity)} · 已{inbound ? '入库' : '出库'} {fmtQty(l.done)} · 剩余 <b style={{ color: 'var(--ew-text-primary)' }}>{fmtQty(l.remaining)}</b> {unit}
                      </span>
                    </div>
                    {qty ? (
                      inbound ? (
                        <div className="flex items-center gap-2">
                          <input type="number" min={0} step="any" max={l.remaining} className="ew-input w-40" value={s.quantity} onChange={(e) => patchLine(l.id, { quantity: e.target.value })} placeholder="本次入库数量" />
                          <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => patchLine(l.id, { quantity: String(l.remaining) })}>填入剩余</button>
                        </div>
                      ) : (
                        <QuantityOutboundFields
                          productId={l.product_model_id}
                          unit={productOf(l.product_model_id)?.unit}
                          remaining={l.remaining}
                          warehouseId={s.warehouse_id}
                          binId={s.bin_id}
                          quantity={s.quantity}
                          onWarehouseChange={(id) => patchLine(l.id, { warehouse_id: id })}
                          onBinChange={(id) => patchLine(l.id, { bin_id: id })}
                          onQuantityChange={(v) => patchLine(l.id, { quantity: v })}
                        />
                      )
                    ) : (
                      <SerialInput
                        value={s.serials}
                        onChange={(sns) => patchLine(l.id, { serials: sns })}
                        onValidityChange={(v) => patchLine(l.id, { validity: v })}
                        context={inbound
                          ? { mode: 'in' }
                          : { mode: 'out', product_id: l.product_model_id, product_name: l.product_name, contract_id: contract.contract_id }}
                        max={l.remaining}
                        autoFocus={focused}
                        listHeight={180}
                        placeholder={inbound ? '扫码枪扫描、输入后回车，或粘贴多行序列号（新到货的设备）' : '扫码枪扫描、输入后回车，或粘贴多行序列号'}
                        actions={!inbound ? (
                          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setPickerLine(l.id)}><ListChecks size={13} />从库存中选</button>
                        ) : undefined}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <label className="ew-field">
              <span>备注</span>
              <input className="ew-input" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="可选，如：第一批到货、物流单号" maxLength={500} />
            </label>
            {!inbound && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>待检、不合格、维修、在途仓库的设备及预留给其他合同的设备不能出库；本合同预留的设备优先。</div>}
          </>
        )}
      </div>

      {pickerTarget && contract && (
        <DevicePickerDialog
          open
          onClose={() => setPickerLine(null)}
          title={`从库存中选 · ${pickerTarget.product_name}`}
          mode="out"
          productId={pickerTarget.product_model_id}
          productName={pickerTarget.product_name}
          lockProduct
          contractId={contract.contract_id}
          max={pickerTarget.remaining}
          initialSelected={lineState(pickerTarget.id).serials}
          excludeSerials={otherSerials(pickerTarget.id)}
          onConfirm={(devices) => patchLine(pickerTarget.id, { serials: devices.map((d) => d.serial_number) })}
        />
      )}
    </Modal>
  );
};
