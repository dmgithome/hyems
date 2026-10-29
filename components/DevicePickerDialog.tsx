import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { ClipboardPaste, Search, Wand2 } from 'lucide-react';
import { api } from '../services/api';
import { Modal } from './Modal';
import { BinSelect, ProductSelect, WarehouseSelect, fmtDate, useWarehouses } from './warehouse/common';
import { useBinManagement } from '../hooks/useBinManagement';
import {
  missingSerialFacts,
  parseSerialEntry,
  serialVerdict,
  type SerialFacts,
  type SerialLookupContext,
} from '../shared/domain/serialEntry';
import type { Device } from '../types';

// --------------------------------------------
// 从库存中选设备（WP4）：按物料 / 仓库 / 库位（启用库位管理时）/ 文字筛选（服务端筛选，按入库先后），默认只列可用的设备；
// 全选、按入库先后自动选 N 台（本合同预留的优先）、粘贴一串 SN 自动勾选。出库、借出、领用、预留、调拨、报废、换货共用。
// --------------------------------------------

export interface PickedDevice {
  id: number | null;
  serial_number: string;
  product_id: number | null;
  product_name: string | null;
  warehouse_id: number | null;
  warehouse_name: string | null;
  bin_id: number | null;
  bin_code: string | null;
  inbound_at: string | null;
  reserved_for: number | null;
}

export interface DevicePickerDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (devices: PickedDevice[]) => void;
  title?: string;
  /** out：出库、借出、领用、预留（仓库须计入可用、未预留给其他合同）；stock：调拨、报废（在库即可，可在不可用仓库） */
  mode?: 'out' | 'stock';
  productId?: number | null;
  lockProduct?: boolean;
  productName?: string | null;
  warehouseId?: number | null;
  lockWarehouse?: boolean;
  /** 出库所属销售合同：本合同预留的设备可选，自动选择时优先 */
  contractId?: number | null;
  /** stock 场景允许已预留的设备 */
  allowReserved?: boolean;
  /** 最多选几台（如剩余数量） */
  max?: number | null;
  /** 打开时已勾选的 SN */
  initialSelected?: string[];
  /** 已在别处选用、不能再选的 SN */
  excludeSerials?: string[];
}

const PAGE = 300;

const factsOfDevice = (d: Device): SerialFacts => ({
  ...missingSerialFacts(d.serial_number),
  found: true, device_id: d.id, product_id: d.product_model_id, product_name: d.model_name, model_code: d.model_code ?? null,
  status_id: d.status_id ?? null, status_name: d.status_name ?? null, warehouse_id: d.warehouse_id ?? null, warehouse_name: d.warehouse_name ?? null,
  warehouse_type: d.warehouse_type ?? null, warehouse_counts_available: d.warehouse_counts_available ?? true, bin_id: d.bin_id ?? null, bin_code: d.bin_code ?? null,
  location: d.location ?? null, inbound_at: d.inbound_at ?? null, reserved_for: d.reserved_for ?? null, reserved_contract_no: d.reserved_contract_no ?? null,
});

const pickedOf = (f: SerialFacts): PickedDevice => ({
  id: f.device_id, serial_number: f.serial_number, product_id: f.product_id, product_name: f.product_name, warehouse_id: f.warehouse_id,
  warehouse_name: f.warehouse_name, bin_id: f.bin_id, bin_code: f.bin_code, inbound_at: f.inbound_at, reserved_for: f.reserved_for,
});

export const DevicePickerDialog: React.FC<DevicePickerDialogProps> = (props) => {
  if (!props.open) return null;
  // 挂到 body：避免嵌在其他弹窗（带变换动画）里时定位错乱
  return createPortal(<PickerBody {...props} />, document.body);
};

const PickerBody: React.FC<DevicePickerDialogProps> = ({
  onClose, onConfirm, title = '从库存中选设备', mode = 'out', productId, lockProduct, productName, warehouseId, lockWarehouse,
  contractId, allowReserved, max, initialSelected = [], excludeSerials = [],
}) => {
  const { warehouses } = useWarehouses(false);
  const [product, setProduct] = useState<number | null>(productId ?? null);
  const [warehouse, setWarehouse] = useState<number | null>(warehouseId ?? null);
  const [bin, setBin] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [onlyUsable, setOnlyUsable] = useState(true);
  const [rows, setRows] = useState<Device[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Map<string, PickedDevice>>(() => new Map(initialSelected.map((sn) => [sn, { ...pickedOf(missingSerialFacts(sn)) }])));
  const [autoN, setAutoN] = useState(String(max ?? ''));
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteResult, setPasteResult] = useState<string[] | null>(null);
  const excluded = useMemo(() => new Set(excludeSerials), [excludeSerials]);
  // 未启用库位管理（默认）：不按库位筛选、只显示仓库
  const binsOn = useBinManagement();

  const ctx: SerialLookupContext = useMemo(() => ({
    mode, product_id: lockProduct ? productId ?? null : product, product_name: lockProduct ? productName ?? null : null,
    warehouse_id: lockWarehouse ? warehouseId ?? null : null, contract_id: contractId ?? null, allow_reserved: Boolean(allowReserved),
  }), [mode, lockProduct, productId, product, productName, lockWarehouse, warehouseId, contractId, allowReserved]);

  // 文字筛选防抖
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getDevices({
      status: 'STOCK', limit: PAGE, order: 'fifo', q: query || undefined,
      product_model_id: product ?? undefined, warehouse_id: warehouse, bin_id: binsOn && warehouse && bin != null ? bin : undefined,
      available: onlyUsable && mode === 'out', unreserved: onlyUsable && !allowReserved, for_contract_id: contractId ?? null,
    })
      .then((r) => { if (!cancelled) { setRows(r.data); setTotal(r.total); } })
      .catch((e: any) => { if (!cancelled) { setRows([]); setTotal(0); toast.error(e?.message || '加载库存设备失败'); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [product, warehouse, bin, binsOn, query, onlyUsable, mode, allowReserved, contractId]);

  // 打开时已勾选（只有 SN）的设备，列表里出现时补全信息
  useEffect(() => {
    setSelected((prev) => {
      let changed = false;
      const next = new Map<string, PickedDevice>(prev);
      for (const d of rows) {
        const cur = next.get(d.serial_number);
        if (cur && cur.id == null) {
          next.set(d.serial_number, pickedOf(factsOfDevice(d)));
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [rows]);

  const view = useMemo(() => rows.map((d, order) => {
    const facts = factsOfDevice(d);
    const v = serialVerdict(facts, ctx);
    const taken = excluded.has(d.serial_number) && !selected.has(d.serial_number);
    return { d, facts, order, ok: v.ok && !taken, text: taken ? '已在其他行选用' : v.ok ? v.note : v.reason, mine: contractId != null && d.reserved_for === contractId };
  }), [rows, ctx, excluded, selected, contractId]);

  const limit = max != null && max >= 0 ? max : Infinity;
  const toggle = (row: (typeof view)[number]) => {
    setSelected((prev) => {
      const next = new Map<string, PickedDevice>(prev);
      if (next.has(row.d.serial_number)) next.delete(row.d.serial_number);
      else {
        if (next.size >= limit) {
          toast.error(`最多选 ${max} 台`);
          return prev;
        }
        next.set(row.d.serial_number, pickedOf(row.facts));
      }
      return next;
    });
  };
  const usableRows = view.filter((r) => r.ok);
  const allPageSelected = usableRows.length > 0 && usableRows.every((r) => selected.has(r.d.serial_number));
  const selectPage = () => {
    setSelected((prev) => {
      const next = new Map<string, PickedDevice>(prev);
      if (allPageSelected) {
        usableRows.forEach((r) => next.delete(r.d.serial_number));
        return next;
      }
      for (const r of usableRows) {
        if (next.size >= limit) break;
        next.set(r.d.serial_number, pickedOf(r.facts));
      }
      return next;
    });
  };
  /** 按入库先后自动选 N 台：本合同预留的优先 */
  const autoSelect = () => {
    const n = Math.min(Number(autoN) || 0, limit);
    if (!(n > 0)) return toast.error('请填写要选的台数');
    const picked = [...usableRows].sort((a, b) => Number(b.mine) - Number(a.mine) || a.order - b.order).slice(0, n);
    setSelected(new Map(picked.map((r) => [r.d.serial_number, pickedOf(r.facts)])));
    if (picked.length < n) toast.warning(`符合条件的只有 ${picked.length} 台`);
  };

  const applyPaste = async () => {
    const sns = parseSerialEntry(pasteText).serials.map((s) => s.sn);
    if (sns.length === 0) return toast.error('请粘贴序列号');
    try {
      const { results } = await api.lookupDevices(sns, ctx);
      const problems: string[] = [];
      const next = new Map<string, PickedDevice>(selected);
      for (const r of results) {
        if (!r.verdict.ok) problems.push(`${r.serial_number}：${r.verdict.reason}`);
        else if (excluded.has(r.serial_number) && !selected.has(r.serial_number)) problems.push(`${r.serial_number}：已在其他行选用`);
        else if (!next.has(r.serial_number) && next.size >= limit) problems.push(`${r.serial_number}：超出最多 ${max} 台`);
        else next.set(r.serial_number, pickedOf(r));
      }
      setSelected(next);
      setPasteResult(problems);
      if (problems.length === 0) {
        setPasteOpen(false);
        setPasteText('');
        toast.success(`已勾选 ${results.length} 台`);
      }
    } catch (e: any) {
      toast.error(e?.message || '查询失败');
    }
  };

  const confirm = () => {
    onConfirm(Array.from(selected.values()));
    onClose();
  };

  const fixedProductText = lockProduct ? productName || rows[0]?.model_name || '' : '';
  const fixedWarehouseText = lockWarehouse ? warehouses.find((w) => w.id === warehouseId)?.name ?? '' : '';

  return (
    <Modal
      isOpen
      wide
      onClose={onClose}
      title={title}
      footer={
        <>
          <span className="mr-auto self-center text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
            已选 {selected.size} 台{max != null ? ` / 最多 ${max}` : ''}
          </span>
          <button type="button" className="ew-btn-outline" onClick={onClose}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={confirm}>确定</button>
        </>
      }
    >
      <div className="space-y-3">
        <div className={`grid grid-cols-1 gap-2 ${binsOn ? 'md:grid-cols-4' : 'md:grid-cols-3'}`}>
          <label className="ew-field">
            <span>物料</span>
            {lockProduct ? <div className="ew-input ew-input-readonly">{fixedProductText || '—'}</div> : (
              <ProductSelect value={product} onChange={setProduct} trackMode="SERIAL" placeholder="全部物料" />
            )}
          </label>
          <label className="ew-field">
            <span>仓库</span>
            {lockWarehouse ? <div className="ew-input ew-input-readonly">{fixedWarehouseText || '—'}</div> : (
              <WarehouseSelect value={warehouse} onChange={(id) => { setWarehouse(id); setBin(null); }} warehouses={warehouses} scope={mode === 'out' && onlyUsable ? 'available' : 'all'} placeholder="全部仓库" />
            )}
          </label>
          {binsOn && (
            <label className="ew-field">
              <span>库位</span>
              <BinSelect warehouseId={warehouse} value={bin} onChange={setBin} emptyLabel="全部库位" />
            </label>
          )}
          <label className="ew-field">
            <span>搜索</span>
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
              <input className="ew-input w-full pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder={binsOn ? 'SN、型号、仓库、库位' : 'SN、型号、仓库'} />
            </div>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5" style={{ color: 'var(--ew-text-secondary)' }}>
            <input type="checkbox" checked={onlyUsable} onChange={(e) => setOnlyUsable(e.target.checked)} />
            只看可用的
          </label>
          <span className="flex-1" />
          <input type="number" min={1} className="ew-input w-20 py-1 text-right" value={autoN} onChange={(e) => setAutoN(e.target.value)} placeholder="台数" />
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={autoSelect}><Wand2 size={13} />按入库先后自动选</button>
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => { setPasteOpen((v) => !v); setPasteResult(null); }}><ClipboardPaste size={13} />粘贴 SN 勾选</button>
          <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => setSelected(new Map())}>清空</button>
        </div>

        {pasteOpen && (
          <div className="space-y-2 rounded-lg border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
            <textarea className="ew-input ew-textarea w-full font-mono" rows={4} value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder="粘贴或扫码一串序列号（换行、逗号、空格分隔；设备二维码网址也可以）" autoFocus />
            <div className="flex justify-end gap-2">
              <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => { setPasteOpen(false); setPasteResult(null); }}>收起</button>
              <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => void applyPaste()}>勾选这些设备</button>
            </div>
            {pasteResult && pasteResult.length > 0 && (
              <div className="text-xs" style={{ color: 'var(--ew-error)' }}>
                <div>以下序列号没有勾选：</div>
                {pasteResult.map((p) => <div key={p}>{p}</div>)}
              </div>
            )}
          </div>
        )}

        <div className="max-h-[50vh] overflow-y-auto rounded-lg border" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <table className="w-full text-xs">
            <thead className="sticky top-0" style={{ background: 'var(--ew-surface-container)', color: 'var(--ew-text-muted)' }}>
              <tr>
                <th className="w-10 px-3 py-2 text-center">
                  <input type="checkbox" checked={allPageSelected} disabled={usableRows.length === 0} onChange={selectPage} aria-label="全选" />
                </th>
                <th className="px-3 py-2 text-left">SN</th>
                <th className="px-3 py-2 text-left">物料</th>
                <th className="px-3 py-2 text-left">{binsOn ? '仓库 / 库位' : '仓库'}</th>
                <th className="px-3 py-2 text-left">入库日期</th>
                <th className="px-3 py-2 text-left">说明</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} className="py-6 text-center" style={{ color: 'var(--ew-text-muted)' }}>加载中…</td></tr>
              ) : view.length === 0 ? (
                <tr><td colSpan={6} className="py-6 text-center" style={{ color: 'var(--ew-text-muted)' }}>{onlyUsable ? '没有可用的在库设备（可取消“只看可用的”查看全部）' : '没有在库设备'}</td></tr>
              ) : view.map((r) => (
                <tr
                  key={r.d.serial_number}
                  className="cursor-pointer"
                  style={{ opacity: r.ok ? 1 : 0.55, borderBottom: '1px solid var(--ew-outline-soft)', background: selected.has(r.d.serial_number) ? 'var(--ew-primary-tint)' : undefined }}
                  onClick={() => r.ok && toggle(r)}
                >
                  <td className="px-3 py-1.5 text-center">
                    <input type="checkbox" disabled={!r.ok} checked={selected.has(r.d.serial_number)} onChange={() => toggle(r)} onClick={(e) => e.stopPropagation()} />
                  </td>
                  <td className="px-3 py-1.5 font-mono" style={{ color: 'var(--ew-text-primary)' }}>{r.d.serial_number}</td>
                  <td className="px-3 py-1.5" style={{ color: 'var(--ew-text-secondary)' }}>{r.d.model_name}</td>
                  <td className="px-3 py-1.5" style={{ color: 'var(--ew-text-muted)' }}>{[r.d.warehouse_name, binsOn ? r.d.bin_code : null].filter(Boolean).join(' / ') || r.d.location || '—'}</td>
                  <td className="px-3 py-1.5" style={{ color: 'var(--ew-text-muted)' }}>{fmtDate(r.d.inbound_at)}</td>
                  <td className="px-3 py-1.5" style={{ color: r.mine ? 'var(--ew-secondary)' : r.ok ? 'var(--ew-text-muted)' : 'var(--ew-error)' }}>{r.mine ? '本合同预留' : r.text ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {total > rows.length && (
          <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>共 {total} 台，只显示按入库先后的前 {rows.length} 台；请用物料、仓库{binsOn ? '、库位' : ''}或搜索缩小范围，或用“粘贴 SN 勾选”。</div>
        )}
      </div>
    </Modal>
  );
};
