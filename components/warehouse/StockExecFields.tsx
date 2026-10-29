import React, { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { BinSelect, WarehouseSelect, fmtQty, useWarehouses } from './common';
import type { StockSummaryWarehouseRow, Warehouse } from '../../types';

// --------------------------------------------
// 采购入库 / 销售出库表单共用（S5）：仓库与库位、数量物料（序列号设备的选择见 components/DevicePickerDialog.tsx、SerialInput.tsx）
// 未启用库位管理（默认）时不显示库位，只选仓库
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
  const binsOn = useBinManagement();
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
        {binsOn && (
          <label className="ew-field">
            <span>库位（可选）</span>
            <BinSelect warehouseId={warehouseId} value={binId} onChange={onBinChange} disabled={Boolean(inspectionOn)} emptyLabel={inspectionOn ? '验收时再选库位' : '不分库位'} />
          </label>
        )}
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
  const binsOn = useBinManagement();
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
      <div className={`grid grid-cols-1 gap-3 ${binsOn ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
        <label className="ew-field">
          <span>出库仓库 <span className="text-[var(--ew-error)]">*</span></span>
          <WarehouseSelect value={warehouseId} onChange={(id) => { onWarehouseChange(id); onBinChange(null); }} warehouses={warehouses} required />
        </label>
        {binsOn && (
          <label className="ew-field">
            <span>库位（可选）</span>
            <BinSelect warehouseId={warehouseId} value={binId} onChange={onBinChange} />
          </label>
        )}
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
