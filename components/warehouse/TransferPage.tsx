import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeftRight, ListChecks, MoveRight, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useFocusTarget } from '../../store/navFocus';
import { useCan, useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from '../SerialInput';
import { DevicePickerDialog } from '../DevicePickerDialog';
import { TRANSFER_STATUS_LABELS, type TransferStatus } from '../../shared/domain/inventory';
import { localDate } from '../../shared/domain/workCalendar';
import type { TransferCreateInput, TransferOrder } from '../../types';
import {
  BinSelect, EmptyRow, errMsg, FilterChips, fmtDate, fmtQty, fmtTime, PageHeader, Pill, ProductSelect,
  PromptModal, statusTone, usePrompt, useProducts, useWarehouses, WarehouseSelect,
} from './common';

// --------------------------------------------
// 调拨（S5 需求 6）：源仓库 → 在途 → 目标仓库；目标负责人签收（可部分签收、拒收），
// 不在时可转交签收，超过 7 天库管负责人可代签；签收后发现问题走反向调拨。
// 简化（WP4）：发出人本身是目标仓库负责人时发出即签收；同一仓库内换库位用“移库”，一步完成。
// 未启用库位管理（默认）时不显示库位，也没有“移库”。
// --------------------------------------------

type Filter = 'ALL' | 'MINE' | TransferStatus;

const today = () => localDate(Date.now());
const addDays = (date: string, n: number) => {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isOpen = (t: TransferOrder) => t.status === 'IN_TRANSIT' || t.status === 'PARTIAL';
/** 在途超过预计到达日 + 2 天 */
const isOverdue = (t: TransferOrder) => isOpen(t) && Boolean(t.eta) && addDays(String(t.eta), 2) < today();
const lineTotal = (t: TransferOrder) => t.lines.reduce((s, l) => s + Number(l.quantity), 0);

export const TransferPage: React.FC = () => {
  const [rows, setRows] = useState<TransferOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  useFocusTarget('transfers', (t) => { if (t.id) setOpenId(t.id); });
  const canTransfer = useCan('stock.transfer');
  const binsOn = useBinManagement();
  const version = useStore((s) => s.refreshVersions.warehouse);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getTransfers()
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载调拨单失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows
      .filter((t) => (filter === 'ALL' ? true : filter === 'MINE' ? t.can_receive && isOpen(t) : t.status === filter))
      .filter((t) => !kw || [t.transfer_no, t.from_warehouse_name, t.to_warehouse_name, t.reason, ...t.lines.map((l) => l.serial_number || l.model_name)]
        .some((s) => String(s || '').toLowerCase().includes(kw)));
  }, [rows, filter, q]);

  const count = (f: Filter) => rows.filter((t) => (f === 'ALL' ? true : f === 'MINE' ? t.can_receive && isOpen(t) : t.status === f)).length;
  const chipOptions: Array<{ value: Filter; label: string; count?: number }> = [
    { value: 'ALL', label: '全部', count: count('ALL') },
    { value: 'MINE', label: '待我签收', count: count('MINE') },
    ...(Object.keys(TRANSFER_STATUS_LABELS) as TransferStatus[]).map((s) => ({ value: s as Filter, label: TRANSFER_STATUS_LABELS[s], count: count(s) })),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="仓间调拨"
        title="调拨"
        subtitle={`发出后库存转入“在途”，目标仓库负责人签收后入库；可部分签收或拒收（拒收退回源仓库）。发出人本身是目标仓库负责人时发出即签收。${binsOn ? '同一仓库内换库位用“移库”，一步完成。' : ''}手机端可扫码签收。`}
        actions={canTransfer && (
          <>
            {binsOn && <button type="button" className="ew-btn-outline" onClick={() => setMoving(true)}><MoveRight size={16} />移库</button>}
            <button type="button" className="ew-btn-primary" onClick={() => setCreating(true)}><Plus size={16} />新建调拨</button>
          </>
        )}
      />

      <div className="ew-card space-y-3 p-4">
        <FilterChips value={filter} onChange={setFilter} options={chipOptions} />
        <div className="relative max-w-md">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索单号、仓库、序列号、原因" />
        </div>
      </div>

      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">单号</th>
              <th className="text-left">源仓库 → 目标仓库</th>
              <th className="text-left">状态</th>
              <th className="text-right">数量</th>
              <th className="text-left">原因</th>
              <th className="text-left">预计到达</th>
              <th className="text-left">签收人</th>
              <th className="text-left">创建人</th>
              <th className="text-left">发出时间</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={10} loading={loading} text="暂无调拨单" />
            ) : (
              filtered.map((t) => (
                <tr key={t.id} className="cursor-pointer" onClick={() => setOpenId(t.id)}>
                  <td className="font-mono">
                    {t.transfer_no}
                    {t.reverse_of_id ? <span className="ml-1"><Pill tone="warning">反向</Pill></span> : null}
                  </td>
                  <td>{t.from_warehouse_name} → {t.to_warehouse_name}</td>
                  <td><Pill tone={statusTone(t.status)}>{TRANSFER_STATUS_LABELS[t.status] ?? t.status}</Pill></td>
                  <td className="text-right font-mono">{fmtQty(lineTotal(t))}</td>
                  <td className="max-w-[16rem] truncate" title={t.reason}>{t.reason}</td>
                  <td>
                    {t.eta ? fmtDate(t.eta) : '—'}
                    {isOverdue(t) && <span className="ml-1"><Pill tone="danger">超期</Pill></span>}
                  </td>
                  <td className="text-xs">{t.receiver_names.join('、') || '—'}</td>
                  <td>{t.created_by_name}</td>
                  <td className="text-xs">{fmtTime(t.sent_at)}</td>
                  <td className="text-right">
                    {t.can_receive && isOpen(t) ? <Pill tone="info">待签收</Pill> : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {creating && <TransferCreateModal onClose={() => setCreating(false)} onCreated={(t) => { setCreating(false); setOpenId(t.id); }} />}
      {moving && binsOn && <BinMoveModal onClose={() => setMoving(false)} />}
      {openId != null && <TransferDetailModal id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />}
    </div>
  );
};

// --------------------------------------------
// 新建调拨
// --------------------------------------------

interface QtyRow {
  key: number;
  product_id: number | null;
  quantity: string;
  from_bin_id: number | null;
}

const TransferCreateModal: React.FC<{ onClose: () => void; onCreated: (t: TransferOrder) => void }> = ({ onClose, onCreated }) => {
  const { warehouses } = useWarehouses(false);
  const binsOn = useBinManagement();
  const products = useProducts();
  const [fromId, setFromId] = useState<number | null>(null);
  const [toId, setToId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [eta, setEta] = useState('');
  // 序列号：扫码枪 / 粘贴 / 从库存中选，实时校验须在源仓库、在库、未预留（WP4）
  const [serials, setSerials] = useState<string[]>([]);
  const [serialState, setSerialState] = useState<SerialEntryState | null>(null);
  const [picking, setPicking] = useState(false);
  const [qtyRows, setQtyRows] = useState<QtyRow[]>([]);
  const [busy, setBusy] = useState(false);

  const updateRow = (key: number, patch: Partial<QtyRow>) => setQtyRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async (send: boolean) => {
    if (!fromId) return toast.error('请选择源仓库');
    if (!toId) return toast.error('请选择目标仓库');
    if (fromId === toId) return toast.error('源仓库与目标仓库不能相同');
    if (!reason.trim()) return toast.error('请填写调拨原因');
    const qtyLines = qtyRows.filter((r) => r.product_id || r.quantity);
    const bad = qtyLines.find((r) => !r.product_id || !(Number(r.quantity) > 0));
    if (bad) return toast.error('按数量调拨的物料请选择物料并填写大于 0 的数量');
    const block = serialEntryBlockMessage(serialState);
    if (block) return toast.error(block);
    const lines: TransferCreateInput['lines'] = [
      ...serials.map((sn) => ({ serial_number: sn })),
      ...qtyLines.map((r) => ({ product_id: r.product_id!, quantity: Number(r.quantity), from_bin_id: binsOn ? r.from_bin_id : null })),
    ];
    if (lines.length === 0) return toast.error('请添加调拨物料');
    setBusy(true);
    try {
      const t = await api.createTransfer({ from_warehouse_id: fromId, to_warehouse_id: toId, reason: reason.trim(), eta: eta || null, lines, send });
      toast.success(!send ? `已保存调拨草稿 ${t.transfer_no}` : t.auto_received ? `调拨单 ${t.transfer_no} 已发出并签收（你是目标仓库负责人）` : `调拨单 ${t.transfer_no} 已发出，等待目标仓库签收`);
      onCreated(t);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title="新建调拨"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-outline" onClick={() => void submit(false)} disabled={busy}>保存草稿</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit(true)} disabled={busy}><ArrowLeftRight size={16} />保存并发出</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="ew-field">
            <span>源仓库 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect scope="all" warehouses={warehouses} value={fromId} onChange={(id) => { setFromId(id); setQtyRows((prev) => prev.map((r) => ({ ...r, from_bin_id: null }))); }} />
          </label>
          <label className="ew-field">
            <span>目标仓库 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect scope="all" warehouses={warehouses} value={toId} onChange={setToId} excludeIds={fromId ? [fromId] : []} />
          </label>
          <label className="ew-field">
            <span>调拨原因 <span className="text-[var(--ew-error)]">*</span></span>
            <input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：补充现场备件、维修件返回总仓" />
          </label>
          <label className="ew-field">
            <span>预计到达日期</span>
            <input type="date" className="ew-input" value={eta} onChange={(e) => setEta(e.target.value)} />
          </label>
        </div>

        <div className="ew-field">
          <span>序列号物料（扫码枪、粘贴或从库存中选；设备须在源仓库、在库且未被预留）</span>
          <SerialInput
            value={serials}
            onChange={setSerials}
            onValidityChange={setSerialState}
            context={{ mode: 'stock', warehouse_id: fromId }}
            actions={<button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => (fromId ? setPicking(true) : toast.error('请先选择源仓库'))}><ListChecks size={13} />从库存中选</button>}
          />
        </div>
        {picking && fromId && (
          <DevicePickerDialog
            open
            onClose={() => setPicking(false)}
            title="从源仓库选设备"
            mode="stock"
            warehouseId={fromId}
            lockWarehouse
            initialSelected={serials}
            onConfirm={(devices) => setSerials(devices.map((d) => d.serial_number))}
          />
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>按数量管理的物料</span>
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setQtyRows((prev) => [...prev, { key: Date.now(), product_id: null, quantity: '', from_bin_id: null }])}>
              <Plus size={14} />添加物料
            </button>
          </div>
          {qtyRows.length === 0 ? (
            <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>螺丝、线缆等按数量管理的配件在这里填写数量</div>
          ) : (
            <table className="ew-table w-full text-sm">
              <thead>
                <tr><th className="text-left">物料</th>{binsOn && <th className="text-left">源库位</th>}<th className="text-right">数量</th><th /></tr>
              </thead>
              <tbody>
                {qtyRows.map((r) => (
                  <tr key={r.key}>
                    <td><ProductSelect products={products} trackMode="QUANTITY" value={r.product_id} onChange={(id) => updateRow(r.key, { product_id: id })} /></td>
                    {binsOn && <td><BinSelect warehouseId={fromId} value={r.from_bin_id} onChange={(id) => updateRow(r.key, { from_bin_id: id })} /></td>}
                    <td className="text-right"><input type="number" min={0} step="any" className="ew-input w-28 text-right" value={r.quantity} onChange={(e) => updateRow(r.key, { quantity: e.target.value })} /></td>
                    <td className="text-right">
                      <button type="button" className="ew-btn-icon-sm" onClick={() => setQtyRows((prev) => prev.filter((x) => x.key !== r.key))} aria-label="删除"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 移库：同一仓库内换库位，一步完成（不经在途、不需要签收），经库存账留痕，移错了可在单据上冲红
// --------------------------------------------

const BinMoveModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { warehouses } = useWarehouses(false);
  const products = useProducts();
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [toBin, setToBin] = useState<number | null>(null);
  const [serials, setSerials] = useState<string[]>([]);
  const [serialState, setSerialState] = useState<SerialEntryState | null>(null);
  const [picking, setPicking] = useState(false);
  const [qtyRows, setQtyRows] = useState<QtyRow[]>([]);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const updateRow = (key: number, patch: Partial<QtyRow>) => setQtyRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async () => {
    if (!warehouseId) return toast.error('请选择仓库');
    const qtyLines = qtyRows.filter((r) => r.product_id || r.quantity);
    if (qtyLines.some((r) => !r.product_id || !(Number(r.quantity) > 0))) return toast.error('按数量移库的物料请选择物料并填写大于 0 的数量');
    if (qtyLines.some((r) => (r.from_bin_id ?? null) === (toBin ?? null))) return toast.error('原库位与目标库位相同');
    const block = serialEntryBlockMessage(serialState);
    if (block) return toast.error(block);
    if (serials.length === 0 && qtyLines.length === 0) return toast.error('请添加要移库的物料');
    setBusy(true);
    try {
      const r = await api.moveStockBins({
        warehouse_id: warehouseId, to_bin_id: toBin, serial_numbers: serials,
        lines: qtyLines.map((x) => ({ product_id: x.product_id!, quantity: Number(x.quantity), from_bin_id: x.from_bin_id })),
        remarks: remarks.trim() || undefined,
      });
      toast.success(`已移库 ${fmtQty(r.count)} 件（${r.doc_no}）`);
      onClose();
    } catch (e) {
      toast.error(errMsg(e, '移库失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title="移库（同一仓库内换库位）"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}><MoveRight size={16} />{busy ? '提交中…' : '移库'}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="ew-banner ew-banner-warning text-xs">一步完成，不经在途、不需要签收；生成“移库”单留痕，移错了可在库存单据上冲红。换到别的仓库请用“新建调拨”。</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="ew-field">
            <span>仓库 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect scope="all" warehouses={warehouses} value={warehouseId} onChange={(id) => { setWarehouseId(id); setToBin(null); setQtyRows((prev) => prev.map((r) => ({ ...r, from_bin_id: null }))); }} />
          </label>
          <label className="ew-field">
            <span>移到库位</span>
            <BinSelect warehouseId={warehouseId} value={toBin} onChange={setToBin} />
          </label>
        </div>
        <div className="ew-field">
          <span>序列号物料（扫码枪、粘贴或从库存中选；原库位按设备当前所在自动带出，已预留的也可以换库位）</span>
          <SerialInput
            value={serials}
            onChange={setSerials}
            onValidityChange={setSerialState}
            context={{ mode: 'stock', warehouse_id: warehouseId, allow_reserved: true }}
            actions={<button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => (warehouseId ? setPicking(true) : toast.error('请先选择仓库'))}><ListChecks size={13} />从库存中选</button>}
          />
        </div>
        {picking && warehouseId && (
          <DevicePickerDialog
            open
            onClose={() => setPicking(false)}
            title="从仓库选设备"
            mode="stock"
            allowReserved
            warehouseId={warehouseId}
            lockWarehouse
            initialSelected={serials}
            onConfirm={(devices) => setSerials(devices.map((d) => d.serial_number))}
          />
        )}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>按数量管理的物料</span>
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setQtyRows((prev) => [...prev, { key: Date.now(), product_id: null, quantity: '', from_bin_id: null }])}>
              <Plus size={14} />添加物料
            </button>
          </div>
          {qtyRows.length > 0 && (
            <table className="ew-table w-full text-sm">
              <thead>
                <tr><th className="text-left">物料</th><th className="text-left">原库位</th><th className="text-right">数量</th><th /></tr>
              </thead>
              <tbody>
                {qtyRows.map((r) => (
                  <tr key={r.key}>
                    <td><ProductSelect products={products} trackMode="QUANTITY" value={r.product_id} onChange={(id) => updateRow(r.key, { product_id: id })} /></td>
                    <td><BinSelect warehouseId={warehouseId} value={r.from_bin_id} onChange={(id) => updateRow(r.key, { from_bin_id: id })} /></td>
                    <td className="text-right"><input type="number" min={0} step="any" className="ew-input w-28 text-right" value={r.quantity} onChange={(e) => updateRow(r.key, { quantity: e.target.value })} /></td>
                    <td className="text-right">
                      <button type="button" className="ew-btn-icon-sm" onClick={() => setQtyRows((prev) => prev.filter((x) => x.key !== r.key))} aria-label="删除"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <label className="ew-field">
          <span>备注</span>
          <input className="ew-input" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="如：整理货架、按型号归位" />
        </label>
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 调拨详情：发出、撤销、签收 / 拒收、代签、转交签收、反向调拨
// --------------------------------------------

interface ReceiveRow {
  received: string;
  rejected: string;
  reason: string;
  /** 序列号行：签收 / 拒收 / 暂不处理 */
  mode: 'RECEIVE' | 'REJECT' | 'SKIP';
}

const TransferDetailModal: React.FC<{ id: number; onClose: () => void; onOpen: (id: number) => void }> = ({ id, onClose, onOpen }) => {
  const [t, setT] = useState<TransferOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [form, setForm] = useState<Record<number, ReceiveRow>>({});
  const [toBin, setToBin] = useState<number | null>(null);
  const [proxyReason, setProxyReason] = useState('');
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignTo, setReassignTo] = useState<number | null>(null);
  const [reassignReason, setReassignReason] = useState('');
  const [prompt, ask] = usePrompt();
  const canTransfer = useCan('stock.transfer');
  const binsOn = useBinManagement();
  const version = useStore((s) => s.refreshVersions.warehouse);

  useEffect(() => {
    api.getTransfer(id).then(setT).catch((e) => { toast.error(errMsg(e, '加载调拨单失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  const openLines = useMemo(() => (t ? t.lines.filter((l) => Number(l.quantity) - Number(l.received_quantity) - Number(l.rejected_quantity) > 0) : []), [t]);
  const remainingOf = (l: TransferOrder['lines'][number]) => Number(l.quantity) - Number(l.received_quantity) - Number(l.rejected_quantity);

  const fillAll = () => {
    setForm(Object.fromEntries(openLines.map((l) => [l.id, { received: String(remainingOf(l)), rejected: '0', reason: '', mode: 'RECEIVE' as const }])));
  };

  const startReceive = () => {
    fillAll();
    setToBin(null);
    setProxyReason('');
    setReceiving(true);
  };

  const run = async (fn: () => Promise<TransferOrder>, ok: string) => {
    setBusy(true);
    try {
      setT(await fn());
      toast.success(ok);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!t) {
    return (
      <Modal isOpen onClose={onClose} title="调拨单" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const proxyOnly = !t.can_receive && t.can_proxy_receive;
  const canReceiveNow = isOpen(t) && (t.can_receive || t.can_proxy_receive);

  const submitReceive = async () => {
    const lines: Array<{ id: number; received: number; rejected: number; reason?: string; to_bin_id?: number | null }> = [];
    for (const l of openLines) {
      const f = form[l.id];
      if (!f) continue;
      const remaining = remainingOf(l);
      const label = l.serial_number || l.model_name;
      let received = 0;
      let rejected = 0;
      if (l.serial_number) {
        if (f.mode === 'SKIP') continue;
        received = f.mode === 'RECEIVE' ? 1 : 0;
        rejected = f.mode === 'REJECT' ? 1 : 0;
        if (rejected && !f.reason.trim()) return toast.error(`${label}：拒收请填写原因`);
      } else {
        received = Number(f.received || 0);
        rejected = Number(f.rejected || 0);
        if (received < 0 || rejected < 0) return toast.error(`${label}：数量不能为负`);
        if (received + rejected === 0) continue;
        if (received + rejected > remaining) return toast.error(`${label}：签收与拒收合计不能超过 ${remaining}`);
        if ((rejected > 0 || received + rejected < remaining) && !f.reason.trim()) return toast.error(`${label}：有拒收或少收，请填写差异原因`);
      }
      lines.push({ id: l.id, received, rejected, reason: f.reason.trim() || undefined, to_bin_id: binsOn ? toBin : null });
    }
    if (lines.length === 0) return toast.error('请填写签收或拒收数量');
    if (proxyOnly && !proxyReason.trim()) return toast.error('代签请填写原因');
    setBusy(true);
    try {
      const next = await api.receiveTransfer(t.id, { lines, proxy_reason: proxyOnly ? proxyReason.trim() : undefined });
      setT(next);
      setReceiving(false);
      toast.success(next.status === 'RECEIVED' ? '已全部签收' : next.status === 'REJECTED' ? '已拒收，库存退回源仓库' : '已签收，剩余部分仍在途');
    } catch (e) {
      toast.error(errMsg(e, '签收失败'));
    } finally {
      setBusy(false);
    }
  };

  const submitReassign = async () => {
    if (!reassignTo) return toast.error('请选择接手签收的人');
    if (!reassignReason.trim()) return toast.error('请填写转交原因');
    await run(() => api.reassignTransferReceiver(t.id, reassignTo, reassignReason.trim()), '已转交签收');
    setReassignOpen(false);
  };

  const info: Array<[string, React.ReactNode]> = [
    ['状态', <Pill tone={statusTone(t.status)}>{TRANSFER_STATUS_LABELS[t.status] ?? t.status}</Pill>],
    ['源仓库 → 目标仓库', `${t.from_warehouse_name} → ${t.to_warehouse_name}`],
    ['调拨原因', t.reason],
    ['预计到达', <span>{t.eta ? fmtDate(t.eta) : '—'}{isOverdue(t) && <span className="ml-1"><Pill tone="danger">超期</Pill></span>}</span>],
    ['签收人', t.receiver_names.join('、') || '—'],
    ['创建', `${t.created_by_name} · ${fmtTime(t.created_at)}`],
    ['发出时间', fmtTime(t.sent_at)],
    ['完成时间', fmtTime(t.finished_at)],
  ];
  if (t.cancel_reason) info.push(['撤销原因', t.cancel_reason]);
  if (t.proxy_reason) info.push(['代签原因', t.proxy_reason]);
  if (t.auto_received) info.push(['签收方式', '发出即签收（发出人为目标仓库负责人）']);

  return (
    <>
      <Modal isOpen onClose={() => !busy && onClose()} title={`调拨单 ${t.transfer_no}`} wide>
        <div className="space-y-4">
          {t.reverse_of_id ? (
            <div className="ew-banner ew-banner-warning text-sm">
              这是反向调拨单。<button type="button" className="underline" onClick={() => onOpen(t.reverse_of_id!)}>查看原调拨单</button>
            </div>
          ) : null}
          <div className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {info.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <span className="w-28 shrink-0" style={{ color: 'var(--ew-text-muted)' }}>{k}</span>
                <span style={{ color: 'var(--ew-text-primary)' }}>{v}</span>
              </div>
            ))}
          </div>

          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">物料</th>
                <th className="text-left">序列号</th>
                {binsOn && <th className="text-left">源库位</th>}
                <th className="text-right">发出</th>
                <th className="text-right">已签收</th>
                <th className="text-right">已拒收</th>
                <th className="text-left">差异说明</th>
              </tr>
            </thead>
            <tbody>
              {t.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.model_name}</td>
                  <td className="font-mono">{l.serial_number || '—'}</td>
                  {binsOn && <td>{l.from_bin_code || '—'}</td>}
                  <td className="text-right font-mono">{fmtQty(l.quantity)}</td>
                  <td className="text-right font-mono">{fmtQty(l.received_quantity)}</td>
                  <td className="text-right font-mono" style={{ color: Number(l.rejected_quantity) > 0 ? 'var(--ew-error)' : undefined }}>{fmtQty(l.rejected_quantity)}</td>
                  <td className="text-xs">{l.diff_reason || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {receiving && canReceiveNow && (
            <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-sm" style={{ color: 'var(--ew-text-primary)' }}>签收</span>
                <div className="flex items-center gap-2 text-sm">
                  {binsOn && (
                    <>
                      <span style={{ color: 'var(--ew-text-muted)' }}>签收到库位</span>
                      <BinSelect warehouseId={t.to_warehouse_id} value={toBin} onChange={setToBin} className="ew-input w-44" />
                    </>
                  )}
                  <button type="button" className="ew-btn-outline ew-btn-sm" onClick={fillAll}>全部签收</button>
                </div>
              </div>
              {proxyOnly && (
                <div className="ew-banner ew-banner-warning text-sm">超过 7 天未签收，你以库管负责人身份代签。请写明原因（如：电话确认现场已收到）。</div>
              )}
              <table className="ew-table w-full text-sm">
                <thead>
                  <tr>
                    <th className="text-left">物料 / 序列号</th>
                    <th className="text-right">待处理</th>
                    <th className="text-left">签收</th>
                    <th className="text-left">拒收</th>
                    <th className="text-left">差异原因</th>
                  </tr>
                </thead>
                <tbody>
                  {openLines.map((l) => {
                    const f = form[l.id] ?? { received: '0', rejected: '0', reason: '', mode: 'SKIP' as const };
                    const set = (patch: Partial<ReceiveRow>) => setForm((prev) => ({ ...prev, [l.id]: { ...f, ...patch } }));
                    return (
                      <tr key={l.id}>
                        <td>{l.serial_number ? <span className="font-mono">{l.serial_number}</span> : l.model_name}{l.serial_number && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{l.model_name}</div>}</td>
                        <td className="text-right font-mono">{fmtQty(remainingOf(l))}</td>
                        {l.serial_number ? (
                          <td colSpan={2}>
                            <select className="ew-input w-36" value={f.mode} onChange={(e) => set({ mode: e.target.value as ReceiveRow['mode'] })}>
                              <option value="RECEIVE">签收</option>
                              <option value="REJECT">拒收</option>
                              <option value="SKIP">暂不处理</option>
                            </select>
                          </td>
                        ) : (
                          <>
                            <td><input type="number" min={0} step="any" className="ew-input w-24 text-right" value={f.received} onChange={(e) => set({ received: e.target.value })} /></td>
                            <td><input type="number" min={0} step="any" className="ew-input w-24 text-right" value={f.rejected} onChange={(e) => set({ rejected: e.target.value })} /></td>
                          </>
                        )}
                        <td><input className="ew-input" value={f.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="拒收或少收时必填" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {proxyOnly && (
                <label className="ew-field">
                  <span>代签原因 <span className="text-[var(--ew-error)]">*</span></span>
                  <input className="ew-input" value={proxyReason} onChange={(e) => setProxyReason(e.target.value)} />
                </label>
              )}
              <div className="flex justify-end gap-2">
                <button type="button" className="ew-btn-outline" onClick={() => setReceiving(false)} disabled={busy}>取消</button>
                <button type="button" className="ew-btn-primary" onClick={() => void submitReceive()} disabled={busy}>{busy ? '提交中…' : proxyOnly ? '确认代签' : '确认签收'}</button>
              </div>
            </div>
          )}

          {reassignOpen && (
            <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <div className="font-semibold text-sm" style={{ color: 'var(--ew-text-primary)' }}>转交签收（目标负责人不在时，交给现场其他人签收）</div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="ew-field"><span>接手人 <span className="text-[var(--ew-error)]">*</span></span><UserPicker value={reassignTo} onChange={setReassignTo} /></label>
                <label className="ew-field"><span>原因 <span className="text-[var(--ew-error)]">*</span></span><input className="ew-input" value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} placeholder="如：负责人出差" /></label>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className="ew-btn-outline" onClick={() => setReassignOpen(false)} disabled={busy}>取消</button>
                <button type="button" className="ew-btn-primary" onClick={() => void submitReassign()} disabled={busy}>确认转交</button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {t.status === 'DRAFT' && canTransfer && (
              <>
                <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => ask({
                  title: '撤销调拨', label: '撤销原因', danger: true, confirmText: '撤销',
                  onSubmit: async (reason) => { setT(await api.cancelTransfer(t.id, reason)); toast.success('已撤销'); },
                })}>撤销</button>
                <button type="button" className="ew-btn-primary" disabled={busy} onClick={() => void run(async () => {
                  const next = await api.sendTransfer(t.id);
                  if (next.auto_received) toast.info('你是目标仓库负责人，已同时签收');
                  return next;
                }, '已发出')}><ArrowLeftRight size={16} />发出</button>
              </>
            )}
            {isOpen(t) && t.can_reassign && !reassignOpen && (
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => { setReassignTo(null); setReassignReason(''); setReassignOpen(true); }}>转交签收</button>
            )}
            {canReceiveNow && !receiving && (
              <button type="button" className="ew-btn-primary" disabled={busy} onClick={startReceive}>{proxyOnly ? '代签' : '签收'}</button>
            )}
            {(t.status === 'RECEIVED' || t.status === 'PARTIAL') && canTransfer && (
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => ask({
                title: '反向调拨',
                label: '原因',
                hint: '把已签收的物料从目标仓库调回源仓库：生成一张反向调拨草稿，确认后再发出。',
                confirmText: '生成反向调拨',
                onSubmit: async (reason) => {
                  const r = await api.reverseTransfer(t.id, reason);
                  toast.success(`已生成反向调拨草稿 ${r.transfer_no}`);
                  onOpen(r.id);
                },
              })}>反向调拨</button>
            )}
            <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>关闭</button>
          </div>
        </div>
      </Modal>
      {/* 放在弹窗外：弹窗容器有 backdrop-filter，内部的 fixed 定位会失效 */}
      <PromptModal state={prompt} onClose={() => ask(null)} />
    </>
  );
};
