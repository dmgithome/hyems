import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, ListTree, RefreshCw, Search } from 'lucide-react';
import { api } from '../services/api';
import { Company, StockSerialRow, StockSummary, StockSummaryProduct, TerminalCustomer } from '../types';
import { useStore } from '../store/useStore';
import { useBinManagement } from '../hooks/useBinManagement';
import { useZoneManagement } from '../hooks/useZoneManagement';
import { Modal } from './Modal';
import { TRACK_MODE_LABELS, visibleZoneColumns, WAREHOUSE_TYPE_LABELS } from '../shared/domain/inventory';
import { EmptyRow, Pill, WarehouseSelect, errMsg, fmtAmount, fmtDate, fmtQty, useProducts, useWarehouses } from './warehouse/common';

// --------------------------------------------
// 库存总览（S5 需求 3）：按产品、仓库显示在库、已预留、可用、待检、不合格、维修区、调拨在途、采购在途；
// 序列号物料可展开到每台设备；金额按金额权限显示。
// --------------------------------------------

type CustomerTerminalInventoryRow = {
  company_id: number;
  company_name?: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
  product_model_id: number;
  model_name?: string;
  quantity: number;
};

const NumCell: React.FC<{ value: number | null | undefined; strong?: boolean; tone?: string }> = ({ value, strong, tone }) => (
  <td className="px-3 py-2.5 text-right font-mono" style={{ color: tone ?? (value ? 'var(--ew-text-secondary)' : 'var(--ew-text-muted)'), fontWeight: strong ? 700 : 400 }}>
    {value ? fmtQty(value) : value === 0 ? '0' : '—'}
  </td>
);

/** 序列号明细：每台设备的仓库、库位（启用库位管理时）、入库日期、库龄、预留合同 */
const SerialDetailModal: React.FC<{ product: StockSummaryProduct | null; warehouseId: number | null; onClose: () => void }> = ({ product, warehouseId, onClose }) => {
  const binsOn = useBinManagement();
  const [rows, setRows] = useState<StockSerialRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    setRows([]);
    setFilter('');
    if (!product) return;
    setLoading(true);
    api.getStockSerials({ product_id: product.product_id, warehouse_id: warehouseId })
      .then(setRows)
      .catch((e) => toast.error(errMsg(e, '加载序列号明细失败')))
      .finally(() => setLoading(false));
  }, [product, warehouseId]);
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.serial_number, r.warehouse_name, r.bin_code, r.reserved_contract_no].some((v) => String(v || '').toLowerCase().includes(q)));
  }, [rows, filter]);
  return (
    <Modal isOpen={product != null} onClose={onClose} title={product ? `序列号明细 · ${product.model_name}` : '序列号明细'} wide>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" placeholder={binsOn ? '序列号 / 仓库 / 库位 / 合同号' : '序列号 / 仓库 / 合同号'} value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <span className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>共 {rows.length} 台在库{shown.length !== rows.length ? `，筛选出 ${shown.length} 台` : ''}</span>
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th>序列号</th>
                <th>仓库</th>
                {binsOn && <th>库位</th>}
                <th>入库日期</th>
                <th className="text-right">库龄（天）</th>
                <th>预留合同</th>
              </tr>
            </thead>
            <tbody>
              {loading || shown.length === 0 ? (
                <EmptyRow colSpan={binsOn ? 6 : 5} loading={loading} text="没有在库设备" />
              ) : (
                shown.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2 font-mono">{r.serial_number}</td>
                    <td className="px-3 py-2">
                      {r.warehouse_name ?? '—'}
                      {r.warehouse_type && r.warehouse_type !== 'HQ' && r.warehouse_type !== 'SITE_SPARE' && r.warehouse_name !== WAREHOUSE_TYPE_LABELS[r.warehouse_type] && (
                        <span className="ml-1"><Pill tone="warning">{WAREHOUSE_TYPE_LABELS[r.warehouse_type]}</Pill></span>
                      )}
                    </td>
                    {binsOn && <td className="px-3 py-2">{r.bin_code || '—'}</td>}
                    <td className="px-3 py-2">{fmtDate(r.inbound_at)}</td>
                    <td className="px-3 py-2 text-right font-mono" style={{ color: (r.age_days ?? 0) > 180 ? 'var(--ew-error)' : 'var(--ew-text-secondary)' }}>
                      {r.age_days ?? '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{r.reserved_contract_no || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>库龄超过 180 天标红（呆滞库存）。</div>
      </div>
    </Modal>
  );
};

export const InventoryTable: React.FC = () => {
  const [summary, setSummary] = useState<StockSummary>({ products: [], amount_visible: false });
  const [isLoading, setIsLoading] = useState(true);
  const inventoryRefreshVersion = useStore((state) => state.refreshVersions.inventory);
  const warehouseRefreshVersion = useStore((state) => state.refreshVersions.warehouse);
  const { warehouses } = useWarehouses(false);
  const allProducts = useProducts();

  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [onlyBelow, setOnlyBelow] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [serialProduct, setSerialProduct] = useState<StockSummaryProduct | null>(null);
  const [serialWarehouseId, setSerialWarehouseId] = useState<number | null>(null);

  const [companies, setCompanies] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState(0);
  const [selectedTerminalCustomerId, setSelectedTerminalCustomerId] = useState(0);
  const [ctInventory, setCtInventory] = useState<CustomerTerminalInventoryRow[]>([]);
  const [ctLoading, setCtLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    api.getStockSummary({ q: appliedQ || undefined, warehouse_id: warehouseId })
      .then((res) => { if (!cancelled) setSummary(res); })
      .catch((e) => { if (!cancelled) toast.error(errMsg(e, '加载库存失败')); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [appliedQ, warehouseId, reloadKey, inventoryRefreshVersion, warehouseRefreshVersion]);

  useEffect(() => {
    api.getCompanies().then(list => {
      setCompanies(list.filter((c: Company) => c.type_code === 'CUSTOMER'));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedCompanyId) {
      setTerminalCustomers([]);
      setSelectedTerminalCustomerId(0);
      return;
    }
    api.getTerminalCustomers(selectedCompanyId)
      .then(list => setTerminalCustomers(list))
      .catch(() => setTerminalCustomers([]));
  }, [selectedCompanyId]);

  useEffect(() => {
    if (!selectedCompanyId || !selectedTerminalCustomerId) {
      setCtInventory([]);
      return;
    }
    setCtLoading(true);
    api.getCustomerTerminalConsumableInventory({ companyId: selectedCompanyId, terminalCustomerId: selectedTerminalCustomerId })
      .then(rows => setCtInventory(rows as any))
      .catch(() => setCtInventory([]))
      .finally(() => setCtLoading(false));
  }, [selectedCompanyId, selectedTerminalCustomerId, inventoryRefreshVersion]);

  const ctTotalQty = useMemo(() => ctInventory.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0), [ctInventory]);

  // 库存汇总只返回有库存或采购在途的物料；设了安全库存但库存为 0 的物料在这里补一行，避免“缺货”反而看不到
  const allRows = useMemo(() => {
    if (warehouseId) return summary.products;
    const have = new Set(summary.products.map((p) => p.product_id));
    const keyword = appliedQ.toLowerCase();
    const missing: StockSummaryProduct[] = allProducts
      .filter((p) => !have.has(p.id) && Number(p.safety_qty || 0) > 0)
      .filter((p) => !keyword || String(p.model_name || '').toLowerCase().includes(keyword) || String(p.model_code || '').toLowerCase().includes(keyword))
      .map((p) => ({
        product_id: p.id, model_name: p.model_name, model_code: p.model_code, track_mode: p.track_mode || 'SERIAL', unit: p.unit ?? null,
        on_hand: 0, reserved: 0, available: 0, inspecting: 0, nonconforming: 0, in_repair: 0, in_transit: 0, purchase_on_way: 0,
        safety_qty: p.safety_qty ?? null, max_qty: p.max_qty ?? null, below_safety: true, above_max: false,
        amount: summary.amount_visible ? 0 : null, warehouses: [],
      }));
    return [...missing, ...summary.products];
  }, [summary, allProducts, warehouseId, appliedQ]);
  const rows = useMemo(() => (onlyBelow ? allRows.filter((p) => p.below_safety) : allRows), [allRows, onlyBelow]);
  const zonesOn = useZoneManagement();
  const totals = useMemo(() => ({
    below: allRows.filter((p) => p.below_safety).length,
    inspecting: summary.products.reduce((s, p) => s + p.inspecting, 0),
    nonconforming: summary.products.reduce((s, p) => s + p.nonconforming, 0),
    inRepair: summary.products.reduce((s, p) => s + p.in_repair, 0),
    inTransit: summary.products.reduce((s, p) => s + p.in_transit, 0),
    amount: summary.products.reduce((s, p) => s + Number(p.amount || 0), 0),
  }), [summary, allRows]);
  const zoneCols = useMemo(() => visibleZoneColumns(totals, zonesOn), [totals, zonesOn]);
  const zoneColCount = Number(zoneCols.inspecting) + Number(zoneCols.nonconforming) + Number(zoneCols.inRepair) + Number(zoneCols.inTransit);
  const showAmount = summary.amount_visible;
  const colCount = 8 + zoneColCount + (showAmount ? 1 : 0);
  const statGridCols = zoneCols.inspecting && zoneCols.inTransit ? 'lg:grid-cols-5' : zoneCols.inspecting || zoneCols.inTransit ? 'lg:grid-cols-4' : 'lg:grid-cols-3';

  const toggle = (id: number) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const openSerials = (p: StockSummaryProduct, wId: number | null) => {
    setSerialWarehouseId(wId);
    setSerialProduct(p);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="ew-kicker">库存管理</div>
          <h1 className="ew-page-title">库存总览</h1>
          <p className="ew-page-subtitle">
            {zonesOn || zoneColCount > 0
              ? '在库、可用只计常规仓与现场备件仓；可用 = 在库 − 已预留。待检、不合格、维修区、调拨在途单独列出，不能出库或预留。'
              : '按常规仓与现场备件仓汇总库存；可用 = 在库 − 已预留。'}
          </p>
        </div>
      </div>

      <div className={`grid grid-cols-2 gap-3 ${statGridCols}`}>
        <div className="ew-stat-card"><div className="ew-stat-label">物料</div><div className="ew-stat-value">{allRows.length}</div></div>
        <div className="ew-stat-card"><div className="ew-stat-label">低于安全库存</div><div className="ew-stat-value" style={{ color: totals.below ? 'var(--ew-error)' : undefined }}>{totals.below}</div></div>
        {zoneCols.inspecting && <div className="ew-stat-card"><div className="ew-stat-label">待检</div><div className="ew-stat-value">{fmtQty(totals.inspecting)}</div></div>}
        {zoneCols.inTransit && <div className="ew-stat-card"><div className="ew-stat-label">调拨在途</div><div className="ew-stat-value">{fmtQty(totals.inTransit)}</div></div>}
        <div className="ew-stat-card"><div className="ew-stat-label">库存金额</div><div className="ew-stat-value">{showAmount ? fmtAmount(totals.amount) : '—'}</div></div>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <form
            className="relative w-72"
            onSubmit={(e) => { e.preventDefault(); setAppliedQ(q.trim()); }}
          >
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" placeholder="型号名称 / 编码，回车查询" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => setAppliedQ(q.trim())} />
          </form>
          <div className="w-64">
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} scope="all" warehouses={warehouses} placeholder="全部仓库" />
          </div>
          <label className="flex items-center gap-1.5 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
            <input type="checkbox" checked={onlyBelow} onChange={(e) => setOnlyBelow(e.target.checked)} />
            只看低于安全库存
          </label>
          <button type="button" className="ew-btn-outline ew-btn-sm ml-auto" onClick={() => { setAppliedQ(q.trim()); setReloadKey((k) => k + 1); }} title="刷新">
            <RefreshCw size={14} />刷新
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th className="w-8" />
                <th className="whitespace-nowrap px-3">物料</th>
                <th className="whitespace-nowrap px-3 text-right" title="常规仓 + 现场备件仓">在库</th>
                <th className="whitespace-nowrap px-3 text-right">已预留</th>
                <th className="whitespace-nowrap px-3 text-right">可用</th>
                {zoneCols.inspecting && <th className="whitespace-nowrap px-3 text-right">待检</th>}
                {zoneCols.nonconforming && <th className="whitespace-nowrap px-3 text-right">不合格</th>}
                {zoneCols.inRepair && <th className="whitespace-nowrap px-3 text-right">维修区</th>}
                {zoneCols.inTransit && <th className="whitespace-nowrap px-3 text-right">调拨在途</th>}
                <th className="whitespace-nowrap px-3 text-right" title="已审核采购合同未入库数量">采购在途</th>
                <th className="whitespace-nowrap px-3 text-right">安全 / 最高</th>
                {showAmount && <th className="whitespace-nowrap px-3 text-right">金额</th>}
                <th className="whitespace-nowrap px-3">操作</th>
              </tr>
            </thead>
            <tbody>
              {isLoading || rows.length === 0 ? (
                <EmptyRow colSpan={colCount} loading={isLoading} text={onlyBelow ? '没有低于安全库存的物料' : '暂无库存。入库后在这里按仓库汇总。'} />
              ) : (
                rows.map((p) => {
                  const open = expanded.has(p.product_id);
                  return (
                    <React.Fragment key={p.product_id}>
                      <tr style={p.below_safety ? { background: 'color-mix(in srgb, var(--ew-error) 7%, transparent)' } : undefined}>
                        <td className="px-2 py-2.5">
                          {p.warehouses.length > 0 && (
                            <button type="button" className="ew-btn-icon-sm" onClick={() => toggle(p.product_id)} aria-label="按仓库展开">
                              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{p.model_name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                            {p.model_code && <span className="font-mono">{p.model_code}</span>}
                            <span>{TRACK_MODE_LABELS[p.track_mode] ?? p.track_mode}管理{p.unit ? ` · ${p.unit}` : ''}</span>
                            {p.below_safety && <Pill tone="danger">低于安全库存</Pill>}
                            {p.above_max && <Pill tone="warning">超过最高库存</Pill>}
                          </div>
                        </td>
                        <NumCell value={p.on_hand} strong />
                        <NumCell value={p.reserved} />
                        <NumCell value={p.available} strong tone={p.available > 0 ? 'var(--ew-primary)' : 'var(--ew-text-muted)'} />
                        {zoneCols.inspecting && <NumCell value={p.inspecting} />}
                        {zoneCols.nonconforming && <NumCell value={p.nonconforming} tone={p.nonconforming ? 'var(--ew-error)' : undefined} />}
                        {zoneCols.inRepair && <NumCell value={p.in_repair} />}
                        {zoneCols.inTransit && <NumCell value={p.in_transit} />}
                        <NumCell value={p.purchase_on_way} />
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                          {p.safety_qty != null || p.max_qty != null ? `${p.safety_qty != null ? fmtQty(p.safety_qty) : '—'} / ${p.max_qty != null ? fmtQty(p.max_qty) : '—'}` : '—'}
                        </td>
                        {showAmount && <td className="px-3 py-2.5 text-right font-mono">{fmtAmount(p.amount)}</td>}
                        <td className="px-3 py-2.5">
                          {p.track_mode === 'SERIAL' && (
                            <button type="button" className="ew-btn-outline ew-btn-sm whitespace-nowrap text-xs" onClick={() => openSerials(p, warehouseId)}>
                              <ListTree size={14} />序列号明细
                            </button>
                          )}
                        </td>
                      </tr>
                      {open && p.warehouses.map((w) => (
                        <tr key={`${p.product_id}-${w.warehouse_id}`} style={{ background: 'var(--ew-surface-low)' }}>
                          <td />
                          <td className="px-3 py-2 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
                            <span className="pl-3">└ {w.warehouse_name}</span>
                            {w.warehouse_name !== WAREHOUSE_TYPE_LABELS[w.warehouse_type] && (
                              <span className="ml-2"><Pill tone={w.counts_available ? 'info' : 'warning'}>{WAREHOUSE_TYPE_LABELS[w.warehouse_type] ?? w.warehouse_type}</Pill></span>
                            )}
                          </td>
                          {w.counts_available ? (
                            <>
                              <NumCell value={w.on_hand} />
                              <NumCell value={w.reserved} />
                              <NumCell value={w.available} />
                              <td colSpan={zoneColCount + 1} />
                            </>
                          ) : (
                            <>
                              <td colSpan={3} className="px-3 py-2 text-right text-xs" style={{ color: 'var(--ew-text-muted)' }}>不计入可用</td>
                              {zoneCols.inspecting && <NumCell value={w.warehouse_type === 'INSPECTION' ? w.on_hand : null} />}
                              {zoneCols.nonconforming && <NumCell value={w.warehouse_type === 'NONCONFORMING' ? w.on_hand : null} />}
                              {zoneCols.inRepair && <NumCell value={w.warehouse_type === 'REPAIR' ? w.on_hand : null} />}
                              {zoneCols.inTransit && <NumCell value={w.warehouse_type === 'IN_TRANSIT' ? w.on_hand : null} />}
                              <td />
                            </>
                          )}
                          <td />
                          {showAmount && <td />}
                          <td className="px-3 py-2">
                            {p.track_mode === 'SERIAL' && (
                              <button type="button" className="text-xs" style={{ color: 'var(--ew-secondary)' }} onClick={() => openSerials(p, w.warehouse_id)}>本仓明细</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {!showAmount && !isLoading && (
          <div className="border-t px-4 py-2 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-text-muted)' }}>库存金额只对有金额权限的人显示。</div>
        )}
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="border-b px-5 py-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <div className="ew-kicker">客户现场库存</div>
              <h2 className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-text-primary)' }}>客户现场耗材库存</h2>
              <p className="mt-1 text-sm" style={{ color: 'var(--ew-text-muted)' }}>按客户 + 终端客户 + 耗材明细汇总，由出库/退库/借出/维修出库流水推算。</p>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="ew-field min-w-[220px]">
                <span>客户</span>
                <select
                  className="ew-input"
                  value={selectedCompanyId}
                  onChange={e => {
                    setSelectedCompanyId(Number(e.target.value));
                    setSelectedTerminalCustomerId(0);
                  }}
                >
                  <option value={0}>选择客户...</option>
                  {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="ew-field min-w-[220px]">
                <span>终端客户</span>
                <select
                  className="ew-input"
                  value={selectedTerminalCustomerId}
                  disabled={!selectedCompanyId}
                  onChange={e => setSelectedTerminalCustomerId(Number(e.target.value))}
                >
                  <option value={0}>{selectedCompanyId ? '选择终端客户...' : '请先选择客户'}</option>
                  {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
              </label>
            </div>
          </div>
        </div>

        <div className="p-5">
          {!selectedCompanyId || !selectedTerminalCustomerId ? (
            <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>请选择客户与终端客户后查看库存。</div>
          ) : ctLoading ? (
            <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载库存中...</div>
          ) : (
            <>
              <div className="mb-3 text-xs" style={{ color: 'var(--ew-text-muted)' }}>当前汇总数量：<span className="font-mono font-bold" style={{ color: 'var(--ew-text-secondary)' }}>{ctTotalQty}</span></div>
              <div className="overflow-x-auto rounded-xl" style={{ background: 'var(--ew-surface)' }}>
                <table className="ew-table w-full text-sm text-left">
                  <thead>
                    <tr>
                      <th>耗材/型号</th>
                      <th className="text-right">数量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ctInventory.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="px-4 py-8 text-center" style={{ color: 'var(--ew-text-muted)' }}>暂无库存流水</td>
                      </tr>
                    ) : (
                      ctInventory.map((row, idx) => (
                        <tr key={idx}>
                          <td className="px-4 py-3" style={{ color: 'var(--ew-text-primary)' }}>{row.model_name || `#${row.product_model_id}`}</td>
                          <td className="px-4 py-3 text-right font-mono font-bold" style={{ color: 'var(--ew-text-secondary)' }}>{row.quantity}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
      <SerialDetailModal product={serialProduct} warehouseId={serialWarehouseId} onClose={() => setSerialProduct(null)} />
    </div>
  );
};
