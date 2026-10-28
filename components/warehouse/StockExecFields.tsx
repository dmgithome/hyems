import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Search, Wand2 } from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { BinSelect, WarehouseSelect, fmtQty, useWarehouses } from './common';
import type { Device, StockSerialRow, StockSummaryWarehouseRow, Warehouse } from '../../types';

// --------------------------------------------
// 采购入库 / 销售出库表单共用（S5）：仓库与库位、数量物料、出库设备选择（显示所在仓库与预留）
// --------------------------------------------

/** 默认入库 / 出库仓库：第一个启用的总仓，没有则第一个计入可用的仓库 */
export const defaultWarehouseId = (list: Warehouse[]): number | null =>
  (list.find((w) => w.type === 'HQ' && w.status === 'ACTIVE') ?? list.find((w) => w.counts_available && w.status === 'ACTIVE'))?.id ?? null;

/** “到货需验收”开关；未加载时为 null */
export function useArrivalInspection(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  const version = useStore((s) => s.refreshVersions.warehouse);
  useEffect(() => {
    let cancelled = false;
    api.getArrivalInspectionSetting()
      .then((r) => { if (!cancelled) setOn(Boolean(r.enabled)); })
      .catch(() => { if (!cancelled) setOn(false); });
    return () => { cancelled = true; };
  }, [version]);
  return on;
}

/** 入库仓库 + 库位；开启到货验收时提示先进待检区 */
export const InboundPlaceFields: React.FC<{
  warehouseId: number | null;
  binId: number | null;
  onWarehouseChange: (id: number | null) => void;
  onBinChange: (id: number | null) => void;
  inspectionOn: boolean | null;
}> = ({ warehouseId, binId, onWarehouseChange, onBinChange, inspectionOn }) => {
  const { warehouses } = useWarehouses();
  useEffect(() => {
    if (!warehouseId) {
      const id = defaultWarehouseId(warehouses);
      if (id) onWarehouseChange(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouses, warehouseId]);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="ew-field">
          <span>{inspectionOn ? '验收合格后放入' : '入库仓库'} <span className="text-[var(--ew-error)]">*</span></span>
          <WarehouseSelect value={warehouseId} onChange={(id) => { onWarehouseChange(id); onBinChange(null); }} warehouses={warehouses} required />
        </label>
        <label className="ew-field">
          <span>库位（可选）</span>
          <BinSelect warehouseId={warehouseId} value={binId} onChange={onBinChange} disabled={Boolean(inspectionOn)} emptyLabel={inspectionOn ? '验收时再选库位' : '不分库位'} />
        </label>
      </div>
      {inspectionOn && (
        <div className="ew-banner ew-banner-warning text-xs">已开启“到货需验收”：本次入库先进入待检区，验收合格后才能出库、预留、领用。</div>
      )}
    </div>
  );
};

/** 数量物料出库：仓库（计入可用）+ 库位 + 数量，显示该仓库可用量 */
export const QuantityOutboundFields: React.FC<{
  productId: number;
  unit?: string | null;
  remaining: number;
  warehouseId: number | null;
  binId: number | null;
  quantity: string;
  onWarehouseChange: (id: number | null) => void;
  onBinChange: (id: number | null) => void;
  onQuantityChange: (v: string) => void;
}> = ({ productId, unit, remaining, warehouseId, binId, quantity, onWarehouseChange, onBinChange, onQuantityChange }) => {
  const { warehouses } = useWarehouses();
  const [loadedRows, setRows] = useState<StockSummaryWarehouseRow[] | null>(null);
  const rows = loadedRows ?? [];
  useEffect(() => {
    let cancelled = false;
    setRows(null);
    api.getStockSummary({ product_id: productId })
      .then((s) => { if (!cancelled) setRows(s.products.find((p) => p.product_id === productId)?.warehouses ?? []); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [productId]);
  useEffect(() => {
    if (warehouseId || warehouses.length === 0 || loadedRows === null) return;
    // 默认选可用最多的仓库，没有库存时选默认总仓
    const best = loadedRows.filter((r) => r.counts_available && r.on_hand > 0).sort((a, b) => b.available - a.available)[0];
    onWarehouseChange(best?.warehouse_id ?? defaultWarehouseId(warehouses));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedRows, warehouses, warehouseId]);
  const current = rows.find((r) => r.warehouse_id === warehouseId);
  const stockText = rows.filter((r) => r.counts_available && r.on_hand > 0).map((r) => `${r.warehouse_name} 可用 ${fmtQty(r.available)}`).join('；');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label className="ew-field">
          <span>出库仓库 <span className="text-[var(--ew-error)]">*</span></span>
          <WarehouseSelect value={warehouseId} onChange={(id) => { onWarehouseChange(id); onBinChange(null); }} warehouses={warehouses} required />
        </label>
        <label className="ew-field">
          <span>库位（可选）</span>
          <BinSelect warehouseId={warehouseId} value={binId} onChange={onBinChange} />
        </label>
        <label className="ew-field">
          <span>出库数量{unit ? `（${unit}）` : ''} <span className="text-[var(--ew-error)]">*</span></span>
          <input type="number" min={0} step="any" max={remaining} className="ew-input" value={quantity} onChange={(e) => onQuantityChange(e.target.value)} />
        </label>
      </div>
      <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
        {current
          ? `${current.warehouse_name}：在库 ${fmtQty(current.on_hand)}，已预留 ${fmtQty(current.reserved)}，可用 ${fmtQty(current.available)}（本合同预留的数量也可出库）`
          : '所选仓库暂无库存'}
        {stockText && <div className="mt-0.5">各仓可用：{stockText}</div>}
      </div>
    </div>
  );
};

interface Candidate {
  serial_number: string;
  place: string;
  usable: boolean;
  note: string | null;
  reservedForThis: boolean;
  order: number;
}

/**
 * 序列号出库设备选择：列出该型号在库设备，显示所在仓库 / 库位 / 预留；
 * 待检、不合格、维修、在途仓库的设备及预留给其他合同的设备不可选；自动选择时本合同预留的优先，其余按入库先后。
 */
export const OutboundDevicePicker: React.FC<{
  productId: number;
  contractId: number;
  remaining: number;
  selected: string[];
  onChange: (sns: string[]) => void;
}> = ({ productId, contractId, remaining, selected, onChange }) => {
  const { warehouses } = useWarehouses();
  const [devices, setDevices] = useState<Device[]>([]);
  const [serials, setSerials] = useState<StockSerialRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.getDevices({ status: 'STOCK', limit: 1000, product_model_id: productId }).then((r) => r.data),
      // 序列号明细（含库位、预留合同）需要库存查看权限，没有时只按设备台账显示
      api.getStockSerials({ product_id: productId }).catch(() => [] as StockSerialRow[]),
    ])
      .then(([d, s]) => { if (!cancelled) { setDevices(d); setSerials(s); } })
      .catch(() => { if (!cancelled) toast.error('加载可出库设备失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productId]);

  const candidates = useMemo<Candidate[]>(() => {
    const whMap = new Map<number, Warehouse>(warehouses.map((w) => [w.id, w]));
    const snMap = new Map<string, StockSerialRow & { order: number }>(serials.map((s, i) => [s.serial_number, { ...s, order: i }]));
    return devices
      .map((d, i) => {
        const s = snMap.get(d.serial_number);
        const w = d.warehouse_id ? whMap.get(d.warehouse_id) : undefined;
        const usableWarehouse = w ? w.counts_available : true;
        const reservedOther = s?.reserved_contract_id != null && s.reserved_contract_id !== contractId;
        const reservedForThis = s?.reserved_contract_id === contractId;
        const place = s ? [s.warehouse_name, s.bin_code].filter(Boolean).join(' / ') : w?.name ?? d.location ?? '未指定';
        let note: string | null = null;
        if (!usableWarehouse) note = `在${w?.name ?? '不可用仓库'}，暂不可用`;
        else if (reservedOther) note = `已预留给合同 ${s?.reserved_contract_no ?? ''}`;
        else if (reservedForThis) note = '本合同预留';
        return { serial_number: d.serial_number, place, usable: usableWarehouse && !reservedOther, note, reservedForThis, order: s ? s.order : 100000 + i };
      })
      .sort((a, b) => Number(b.reservedForThis) - Number(a.reservedForThis) || Number(b.usable) - Number(a.usable) || a.order - b.order);
  }, [devices, serials, warehouses, contractId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? candidates.filter((c) => c.serial_number.toLowerCase().includes(q) || c.place.toLowerCase().includes(q)) : candidates;
  }, [candidates, search]);

  const toggle = (sn: string) => onChange(selected.includes(sn) ? selected.filter((x) => x !== sn) : [...selected, sn]);
  const autoSelect = () => onChange(filtered.filter((c) => c.usable).slice(0, remaining).map((c) => c.serial_number));
  const reservedCount = candidates.filter((c) => c.reservedForThis).length;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <label className="ew-label">搜索 SN / 仓库</label>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} className="w-full ew-input pl-8" placeholder="输入 SN 或仓库关键字" />
          </div>
        </div>
        <div className="flex items-end gap-2">
          <button type="button" onClick={autoSelect} className="ew-btn-outline ew-btn-sm">
            <Wand2 size={14} />
            自动选择剩余数量
          </button>
          <button type="button" onClick={() => onChange([])} className="ew-btn-subtle ew-btn-sm">清空</button>
        </div>
      </div>
      {reservedCount > 0 && <div className="text-xs" style={{ color: 'var(--ew-secondary)' }}>本合同已预留 {reservedCount} 台，自动选择时优先使用。</div>}
      <div className="max-h-64 overflow-y-auto rounded-lg border border-[var(--ew-outline-soft)] bg-[var(--ew-surface-low)]">
        {loading ? (
          <div className="py-6 text-center text-sm text-[var(--ew-text-muted)]">加载可出库设备中...</div>
        ) : filtered.length === 0 ? (
          <div className="py-6 text-center text-sm text-[var(--ew-text-muted)]">当前条件下没有在库设备。</div>
        ) : (
          <table className="w-full text-xs">
            <thead className="border-b border-[var(--ew-outline-soft)] bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)]">
              <tr>
                <th className="w-10 px-3 py-2"></th>
                <th className="px-3 py-2 text-left">SN</th>
                <th className="px-3 py-2 text-left">仓库 / 库位</th>
                <th className="px-3 py-2 text-left">说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
              {filtered.map((c) => (
                <tr key={c.serial_number} className="hover:bg-[var(--ew-surface-low)]" style={c.usable ? undefined : { opacity: 0.55 }}>
                  <td className="px-3 py-1.5 text-center">
                    <input type="checkbox" disabled={!c.usable} checked={selected.includes(c.serial_number)} onChange={() => toggle(c.serial_number)} />
                  </td>
                  <td className="px-3 py-1.5 font-mono text-[var(--ew-text-secondary)]">{c.serial_number}</td>
                  <td className="px-3 py-1.5 text-[var(--ew-text-muted)]">{c.place}</td>
                  <td className="px-3 py-1.5" style={{ color: c.reservedForThis ? 'var(--ew-secondary)' : c.usable ? 'var(--ew-text-muted)' : 'var(--ew-error)' }}>{c.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="text-xs text-[var(--ew-text-muted)]">已选择 {selected.length} 台设备</div>
    </div>
  );
};
