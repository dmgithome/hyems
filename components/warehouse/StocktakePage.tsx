import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ClipboardList, Download, Keyboard, Pencil, Play, Plus, RotateCcw, Send, Smartphone, Trash2, Undo2, Wand2, X } from 'lucide-react';
import { api } from '../../services/api';
import { useFocusTarget } from '../../store/navFocus';
import { useCan, useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { useZoneManagement } from '../../hooks/useZoneManagement';
import { Modal } from '../Modal';
import { ConfirmDialog } from '../ConfirmDialog';
import { UserPicker } from '../UserPicker';
import { StockReversalModal, docTypeLabel } from '../finance/StockReversalModal';
import {
  DIFF_ACTION_LABELS, DIFF_REASON_LABELS, DIFF_TYPE_LABELS, STOCKTAKE_KIND_LABELS, STOCKTAKE_STATUS_LABELS,
  type DiffAction, type DiffReasonCode, type StocktakeKind, type StocktakeStatus,
} from '../../shared/domain/stocktake';
import { WAREHOUSE_TYPE_LABELS } from '../../shared/domain/inventory';
import { localDate } from '../../shared/domain/workCalendar';
import type {
  ProductModel, StocktakeDetail, StocktakeDiff, StocktakeDiffsView, StocktakeListItem, StocktakeProgress, StocktakeScanInput, StocktakeScanResult,
  StocktakeSchedule, StocktakeScope, Warehouse, WarehouseBin,
} from '../../types';
import {
  ConfirmProgress, EmptyRow, FilterChips, PageHeader, Pill, PromptModal, ProductSelect, UserMultiPicker,
  errMsg, fmtAmount, fmtDate, fmtQty, fmtTime, parseScannedSerials, statusTone, usePrompt, useProducts, useUserMap, useWarehouses,
} from './common';

// --------------------------------------------
// 盘点（S5 需求 9–12）：盘点单（全盘 / 循环 / 抽盘）、开始（记账存快照，不冻结出入库）、进度、提交 / 代提交、
// 差异复核（原因、处理方式、全部按建议处理、退回重盘）、复核确认（有调整库存或报损时走确认环节，环节全部关闭时直接生效）、
// 调整单冲红、报告；盘点计划自动生成。
// 一人也能盘：复核人可不填（由创建人复核）、可以是盘点人；电脑端可用扫码枪 / 粘贴录入，手机端：我的 → 盘点任务
// 未启用库位管理（默认）时只分仓库：不显示库位范围、按库位分工、库位选择与库位列
// --------------------------------------------

const PERIOD_LABELS: Record<StocktakeSchedule['period'], string> = { MONTHLY: '每月', QUARTERLY: '每季度', YEARLY: '每年' };
const mobileHint = (binsOn: boolean) =>
  `录入盘点结果：电脑端在盘点单里用扫码枪或粘贴序列号、按表填数量物料；手机端 → 我的 → 盘点任务（${binsOn ? '扫库位码切换库位，' : ''}扫设备码记一台，离线也能扫，联网后自动上传）。`;
const today = () => localDate(Date.now());

/** 多个仓库的库位（盘点范围、按库位分配盘点人用）；未启用库位管理时为空 */
function useScopeBins(warehouseIds: number[]) {
  const [bins, setBins] = useState<Map<number, WarehouseBin[]>>(new Map());
  const binsOn = useBinManagement();
  const key = binsOn ? [...warehouseIds].sort((a, b) => a - b).join(',') : '';
  useEffect(() => {
    let cancelled = false;
    const ids = key ? key.split(',').map(Number) : [];
    Promise.all(ids.map((id) => api.getWarehouse(id).then((w) => [id, w.bins] as const).catch(() => [id, [] as WarehouseBin[]] as const)))
      .then((pairs) => { if (!cancelled) setBins(new Map(pairs)); });
    return () => { cancelled = true; };
  }, [key]);
  return bins;
}

const binLabelMap = (bins: Map<number, WarehouseBin[]>, warehouses: Warehouse[]) => {
  const names = new Map(warehouses.map((w) => [w.id, w.name]));
  const m = new Map<number, string>();
  bins.forEach((list, wid) => list.forEach((b) => m.set(b.id, `${names.get(wid) ?? ''} / ${b.code}`)));
  return m;
};

const scopeText = (scope: StocktakeScope, warehouseNames: string[], products: ProductModel[], binLabels?: Map<number, string>, binsOn = true) => {
  const parts = [warehouseNames.join('、') || '—'];
  if (binsOn && scope.bin_ids?.length) parts.push(binLabels ? `库位：${scope.bin_ids.map((b) => binLabels.get(b) ?? `#${b}`).join('、')}` : `${scope.bin_ids.length} 个库位`);
  if (scope.product_ids?.length) {
    const names = scope.product_ids.map((p) => products.find((x) => x.id === p)?.model_name ?? `#${p}`);
    parts.push(`物料：${names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 种` : names.join('、')}`);
  }
  return parts.join('；');
};

export const StocktakePage: React.FC = () => {
  const canManage = useCan('stock.stocktake.manage');
  const binsOn = useBinManagement();
  const [tab, setTab] = useState<'orders' | 'schedules'>('orders');
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="库存盘点"
        title="盘点"
        subtitle={`盘点不冻结出入库：开始时记下账存，盘点期间正常业务不会变成差异。一人或多人${binsOn ? '分库位' : ''}扫码（电脑端扫码枪 / 粘贴、手机端扫码），全部提交后由复核人处理差异（可一键按建议处理）；有调整库存或报损的差异经确认后自动生成调整单，调错了可对调整单冲红。`}
      />
      {canManage && (
        <FilterChips value={tab} onChange={setTab} options={[{ value: 'orders', label: '盘点单' }, { value: 'schedules', label: '盘点计划' }]} />
      )}
      {tab === 'orders' || !canManage ? <StocktakeList canManage={canManage} /> : <ScheduleList />}
    </div>
  );
};

// ==========================================================
// 盘点单列表
// ==========================================================

type ListFilter = 'ALL' | 'MINE' | StocktakeStatus;

const StocktakeList: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const binsOn = useBinManagement();
  const [rows, setRows] = useState<StocktakeListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ListFilter>('ALL');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  useFocusTarget('stocktakes', (t) => { if (t.id) setOpenId(t.id); });
  const products = useProducts();
  const version = useStore((s) => s.refreshVersions.stocktake);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await api.getStocktakes());
    } catch (e) {
      toast.error(errMsg(e, '加载盘点单失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, version]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { ALL: rows.length, MINE: rows.filter((r) => r.my_role && !['DONE', 'VOID'].includes(r.status)).length };
    rows.forEach((r) => { c[r.status] = (c[r.status] ?? 0) + 1; });
    return c;
  }, [rows]);

  const filtered = rows.filter((r) =>
    filter === 'ALL' ? true : filter === 'MINE' ? Boolean(r.my_role) && !['DONE', 'VOID'].includes(r.status) : r.status === filter
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FilterChips<ListFilter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'ALL', label: '全部', count: counts.ALL },
            { value: 'MINE', label: '与我相关', count: counts.MINE },
            ...(['DRAFT', 'COUNTING', 'REVIEWING', 'CONFIRMING', 'DONE', 'VOID'] as StocktakeStatus[]).map((s) => ({ value: s as ListFilter, label: STOCKTAKE_STATUS_LABELS[s], count: counts[s] ?? 0 })),
          ]}
        />
        {canManage && (
          <button type="button" className="ew-btn-primary text-sm" onClick={() => setCreating(true)}>
            <Plus size={16} />新建盘点单
          </button>
        )}
      </div>
      <div className="ew-banner ew-banner-warning flex items-center gap-2 text-sm"><Smartphone size={16} />{mobileHint(binsOn)}</div>
      <div className="ew-card overflow-hidden p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="px-4 py-3 text-left">盘点单号</th>
              <th className="px-4 py-3 text-left">类型</th>
              <th className="px-4 py-3 text-left">范围</th>
              <th className="px-4 py-3 text-left">计划日期</th>
              <th className="px-4 py-3 text-left">盘点人（已提交）</th>
              <th className="px-4 py-3 text-left">复核人</th>
              <th className="px-4 py-3 text-left">状态</th>
              <th className="px-4 py-3 text-left">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="暂无盘点单" />
            ) : (
              filtered.map((r) => {
                const late = r.status === 'DRAFT' && r.planned_date < today();
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-mono">
                      {r.stocktake_no}
                      {r.schedule_id ? <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>计划自动生成</div> : null}
                    </td>
                    <td className="px-4 py-3">{STOCKTAKE_KIND_LABELS[r.kind] ?? r.kind}</td>
                    <td className="max-w-xs px-4 py-3 text-xs">{scopeText(r.scope, r.warehouse_names, products, undefined, binsOn)}</td>
                    <td className="px-4 py-3" style={{ color: late ? 'var(--ew-error)' : undefined }}>{r.planned_date}{late ? '（未开始）' : ''}</td>
                    <td className="px-4 py-3 text-xs">
                      {r.counter_names.join('、') || '—'}
                      <div style={{ color: 'var(--ew-text-muted)' }}>{r.submitted}/{r.counters} 已提交</div>
                    </td>
                    <td className="px-4 py-3">{r.reviewer_name}</td>
                    <td className="px-4 py-3">
                      <Pill tone={statusTone(r.status)}>{STOCKTAKE_STATUS_LABELS[r.status] ?? r.status}</Pill>
                      {r.my_role && <div className="mt-1 text-xs" style={{ color: 'var(--ew-secondary)' }}>{r.my_role === 'COUNTER' ? '我是盘点人' : '我是复核人'}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setOpenId(r.id)}>查看</button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {creating && <StocktakeCreateModal onClose={() => setCreating(false)} onCreated={(s) => { setCreating(false); setOpenId(s.id); }} />}
      {openId != null && <StocktakeDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
};

// ==========================================================
// 范围编辑（盘点单、盘点计划共用）
// ==========================================================

const ScopeEditor: React.FC<{ value: StocktakeScope; onChange: (s: StocktakeScope) => void; warehouses: Warehouse[]; bins: Map<number, WarehouseBin[]>; products: ProductModel[] }> = ({ value, onChange, warehouses, bins, products }) => {
  const zonesOn = useZoneManagement();
  const usable = warehouses.filter((w) =>
    w.status === 'ACTIVE' && w.type !== 'IN_TRANSIT' && (zonesOn || w.counts_available || value.warehouse_ids.includes(w.id))
  );
  const toggleWarehouse = (id: number) => {
    const on = value.warehouse_ids.includes(id);
    const warehouseIds = on ? value.warehouse_ids.filter((x) => x !== id) : [...value.warehouse_ids, id];
    // 取消仓库时一并去掉其库位
    const removedBins = on ? new Set((bins.get(id) ?? []).map((b) => b.id)) : new Set<number>();
    onChange({ ...value, warehouse_ids: warehouseIds, bin_ids: (value.bin_ids ?? []).filter((b) => !removedBins.has(b)) });
  };
  const toggleBin = (id: number) => {
    const list = value.bin_ids ?? [];
    onChange({ ...value, bin_ids: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] });
  };
  const productIds = value.product_ids ?? [];
  return (
    <div className="space-y-3">
      <div>
        <div className="ew-label">仓库 <span className="text-[var(--ew-error)]">*</span></div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          {usable.map((w) => (
            <label key={w.id} className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={value.warehouse_ids.includes(w.id)} onChange={() => toggleWarehouse(w.id)} />
              {w.name}<span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>（{WAREHOUSE_TYPE_LABELS[w.type]}）</span>
            </label>
          ))}
        </div>
      </div>
      {value.warehouse_ids.some((w) => (bins.get(w) ?? []).length > 0) && (
        <div>
          <div className="ew-label">库位（不选 = 所选仓库的全部库位）</div>
          <div className="space-y-1">
            {value.warehouse_ids.map((wid) => {
              const list = (bins.get(wid) ?? []).filter((b) => b.status === 'ACTIVE');
              if (list.length === 0) return null;
              return (
                <div key={wid} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="text-xs font-medium" style={{ color: 'var(--ew-text-secondary)' }}>{warehouses.find((w) => w.id === wid)?.name}：</span>
                  {list.map((b) => (
                    <label key={b.id} className="inline-flex items-center gap-1">
                      <input type="checkbox" checked={(value.bin_ids ?? []).includes(b.id)} onChange={() => toggleBin(b.id)} />
                      <span className="font-mono text-xs">{b.code}</span>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div>
        <div className="ew-label">物料（不选 = 全部物料；循环盘点常只盘关键备件）</div>
        <div className="mb-1.5 flex flex-wrap gap-1">
          {productIds.map((id) => (
            <span key={id} className="ew-pill ew-pill-info">
              {products.find((p) => p.id === id)?.model_name ?? `#${id}`}
              <button type="button" className="ml-1" onClick={() => onChange({ ...value, product_ids: productIds.filter((x) => x !== id) })} aria-label="移除"><X size={11} /></button>
            </span>
          ))}
        </div>
        <ProductSelect value={null} products={products.filter((p) => !productIds.includes(p.id))} onChange={(id) => id && onChange({ ...value, product_ids: [...productIds, id] })} placeholder="添加物料" />
      </div>
    </div>
  );
};

// ==========================================================
// 新建盘点单
// ==========================================================

interface CounterRow { user_id: number | null; bin_ids: number[] }

const StocktakeCreateModal: React.FC<{ onClose: () => void; onCreated: (s: StocktakeDetail) => void }> = ({ onClose, onCreated }) => {
  const { warehouses } = useWarehouses();
  const products = useProducts();
  const me = useStore((s) => s.currentUser);
  const [kind, setKind] = useState<StocktakeKind>('CYCLE');
  const [scope, setScope] = useState<StocktakeScope>({ warehouse_ids: [], bin_ids: [], product_ids: [] });
  const [plannedDate, setPlannedDate] = useState(today());
  const [reviewer, setReviewer] = useState<number | null>(null);
  // 默认本人盘点（小仓库一个人盘完、复核完）
  const [counters, setCounters] = useState<CounterRow[]>([{ user_id: me?.id && me.id > 0 ? me.id : null, bin_ids: [] }]);
  const [busy, setBusy] = useState(false);
  const binsOn = useBinManagement();
  const bins = useScopeBins(scope.warehouse_ids);

  // 可分配给盘点人的库位：范围指定了库位用指定的，否则所选仓库的全部库位
  const assignableBins = useMemo(() => {
    const all = scope.warehouse_ids.flatMap((w) => (bins.get(w) ?? []).filter((b) => b.status === 'ACTIVE'));
    return scope.bin_ids?.length ? all.filter((b) => scope.bin_ids!.includes(b.id)) : all;
  }, [scope, bins]);

  const updateCounter = (i: number, patch: Partial<CounterRow>) => setCounters((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));

  const submit = async () => {
    if (scope.warehouse_ids.length === 0) return toast.error('请选择盘点仓库');
    if (!plannedDate) return toast.error('请选择计划日期');
    const rows = counters.filter((c) => c.user_id);
    if (rows.length === 0) return toast.error('请至少指定一名盘点人');
    if (new Set(rows.map((c) => c.user_id)).size !== rows.length) return toast.error('盘点人重复');
    setBusy(true);
    try {
      const created = await api.createStocktake({
        kind,
        scope: { warehouse_ids: scope.warehouse_ids, bin_ids: binsOn && scope.bin_ids?.length ? scope.bin_ids : null, product_ids: scope.product_ids?.length ? scope.product_ids : null },
        planned_date: plannedDate,
        reviewer_id: reviewer ?? undefined,
        assignments: rows.map((c) => ({ user_id: c.user_id!, bin_ids: c.bin_ids.filter((b) => assignableBins.some((x) => x.id === b)) })),
      });
      toast.success(`已创建盘点单 ${created.stocktake_no}`);
      onCreated(created);
    } catch (e) {
      toast.error(errMsg(e, '创建失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title="新建盘点单"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '创建'}</button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="ew-field">
            <span>类型</span>
            <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value as StocktakeKind)}>
              {(Object.keys(STOCKTAKE_KIND_LABELS) as StocktakeKind[]).map((k) => <option key={k} value={k}>{STOCKTAKE_KIND_LABELS[k]}</option>)}
            </select>
          </label>
          <label className="ew-field">
            <span>计划日期 <span className="text-[var(--ew-error)]">*</span></span>
            <input type="date" className="ew-input" value={plannedDate} onChange={(e) => setPlannedDate(e.target.value)} />
          </label>
          <label className="ew-field">
            <span>复核人（不填 = 我来复核；可以是盘点人）</span>
            <UserPicker value={reviewer} onChange={setReviewer} placeholder="我来复核" />
          </label>
        </div>
        <ScopeEditor value={scope} onChange={setScope} warehouses={warehouses} bins={bins} products={products} />
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="ew-label">{binsOn ? '盘点人（可多人；不分库位 = 负责全部范围）' : '盘点人（可多人，都负责全部范围）'}</span>
            <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setCounters((prev) => [...prev, { user_id: null, bin_ids: [] }])}><Plus size={13} />添加盘点人</button>
          </div>
          {counters.map((c, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border p-2" style={{ borderColor: 'var(--ew-outline-soft)' }}>
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <UserPicker value={c.user_id} onChange={(id) => updateCounter(i, { user_id: id })} excludeIds={counters.filter((_, idx) => idx !== i).map((x) => x.user_id).filter((x): x is number => Boolean(x))} placeholder="选择盘点人" />
                </div>
                {counters.length > 1 && (
                  <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setCounters((prev) => prev.filter((_, idx) => idx !== i))}>移除</button>
                )}
              </div>
              {assignableBins.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span style={{ color: 'var(--ew-text-muted)' }}>负责库位：</span>
                  {assignableBins.map((b) => (
                    <label key={b.id} className="inline-flex items-center gap-1">
                      <input type="checkbox" checked={c.bin_ids.includes(b.id)} onChange={() => updateCounter(i, { bin_ids: c.bin_ids.includes(b.id) ? c.bin_ids.filter((x) => x !== b.id) : [...c.bin_ids, b.id] })} />
                      <span className="font-mono">{b.code}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
};

// ==========================================================
// 盘点单详情
// ==========================================================

const StocktakeDetailModal: React.FC<{ id: number; onClose: () => void }> = ({ id, onClose }) => {
  const [st, setSt] = useState<StocktakeDetail | null>(null);
  const [progress, setProgress] = useState<StocktakeProgress | null>(null);
  const [diffs, setDiffs] = useState<StocktakeDiffsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [prompt, ask] = usePrompt();
  const [submitConfirm, setSubmitConfirm] = useState<{ userId?: number; name: string; message: string } | null>(null);
  const [recounting, setRecounting] = useState(false);
  const [reversingDoc, setReversingDoc] = useState<number | null>(null);
  const [showUncounted, setShowUncounted] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const canReverse = useCan('stock.reverse');
  const me = useStore((s) => s.currentUser);
  const { warehouses } = useWarehouses(true);
  const products = useProducts();
  const binsOn = useBinManagement();
  const scopeBins = useScopeBins(st?.scope.warehouse_ids ?? []);
  const binLabels = useMemo(() => binLabelMap(scopeBins, warehouses), [scopeBins, warehouses]);

  const load = useCallback(async () => {
    try {
      const detail = await api.getStocktake(id);
      setSt(detail);
      if (['COUNTING', 'REVIEWING'].includes(detail.status)) setProgress(await api.getStocktakeProgress(id).catch(() => null));
      else setProgress(null);
      if (['REVIEWING', 'CONFIRMING', 'DONE'].includes(detail.status) || (detail.status === 'VOID' && detail.submitted_at)) {
        setDiffs(await api.getStocktakeDiffs(id).catch(() => null));
      } else setDiffs(null);
    } catch (e) {
      toast.error(errMsg(e, '加载盘点单失败'));
      onClose();
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await load();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  /** 提交（本人或代提交）：有未盘时后端先返回提示，确认后再提交 */
  const submit = async (userId: number | undefined, name: string) => {
    setBusy(true);
    try {
      const res = await api.submitStocktake(id, { user_id: userId });
      if (res.need_confirm) {
        setSubmitConfirm({ userId, name, message: res.message || `还有 ${res.uncounted} 项未盘，确认提交将计为差异` });
      } else {
        toast.success('已提交');
        await load();
      }
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!st) {
    return (
      <Modal isOpen onClose={onClose} title="盘点单" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const my = st.me ?? { is_counter: false, is_reviewer: false, can_manage: false };
  const canVoid = my.can_manage && !['DONE', 'VOID'].includes(st.status);
  const myAssignment = me ? st.assignments.find((a) => a.user_id === me.id) : undefined;
  const editableDiffs = st.status === 'REVIEWING' && my.is_reviewer;
  // 电脑端录入：本人是盘点人且未提交，或盘点管理员
  const canPcCount = st.status === 'COUNTING' && ((my.is_counter && !myAssignment?.submitted_at) || my.can_manage);

  return (
    <Modal isOpen wide onClose={() => !busy && onClose()} title={`盘点单 · ${st.stocktake_no}`}>
      <div className="space-y-4 text-sm">
        {/* 基本信息 */}
        <div className="grid gap-x-6 gap-y-1 sm:grid-cols-3">
          <div><span style={{ color: 'var(--ew-text-muted)' }}>状态：</span><Pill tone={statusTone(st.status)}>{STOCKTAKE_STATUS_LABELS[st.status]}</Pill></div>
          <div><span style={{ color: 'var(--ew-text-muted)' }}>类型：</span>{STOCKTAKE_KIND_LABELS[st.kind]}{st.schedule_id ? '（计划生成）' : ''}</div>
          <div><span style={{ color: 'var(--ew-text-muted)' }}>计划日期：</span>{st.planned_date}</div>
          <div className="sm:col-span-3"><span style={{ color: 'var(--ew-text-muted)' }}>范围：</span>{scopeText(st.scope, st.warehouse_names, products, binLabels, binsOn)}</div>
          <div><span style={{ color: 'var(--ew-text-muted)' }}>复核人：</span>{st.reviewer_name}</div>
          <div><span style={{ color: 'var(--ew-text-muted)' }}>创建：</span>{st.created_by_name || '系统'} · {fmtDate(st.created_at)}</div>
          <div><span style={{ color: 'var(--ew-text-muted)' }}>开始（账存快照）：</span>{fmtTime(st.snapshot_at)}</div>
          {st.submitted_at && <div><span style={{ color: 'var(--ew-text-muted)' }}>全部提交：</span>{fmtTime(st.submitted_at)}</div>}
          {st.finished_at && <div><span style={{ color: 'var(--ew-text-muted)' }}>结束：</span>{fmtTime(st.finished_at)}</div>}
          {diffs?.amount_visible && st.diff_amount != null && <div><span style={{ color: 'var(--ew-text-muted)' }}>调整 / 报损金额：</span>{fmtAmount(st.diff_amount)}</div>}
        </div>
        {st.void_reason && <div className="ew-banner ew-banner-warning">已作废：{st.void_reason}</div>}
        {st.status === 'DRAFT' && (
          <div className="ew-banner ew-banner-warning flex items-center gap-2"><Smartphone size={16} />{mobileHint(binsOn)}</div>
        )}
        {st.status === 'COUNTING' && !canPcCount && (
          <div className="ew-banner ew-banner-warning flex items-center gap-2"><Smartphone size={16} />手机扫码：手机端 → 我的 → 盘点任务。</div>
        )}

        {/* 盘点人与提交情况 */}
        <div>
          <div className="ew-section-title mb-2">盘点人</div>
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">盘点人</th>
                {binsOn && <th className="text-left">负责库位</th>}
                <th className="text-left">提交</th>
                <th className="text-left">操作</th>
              </tr>
            </thead>
            <tbody>
              {st.assignments.map((a) => (
                <tr key={a.user_id}>
                  <td>{a.user_name}</td>
                  {binsOn && <td className="text-xs">{a.bin_ids.length ? a.bin_ids.map((b) => binLabels.get(b) ?? `#${b}`).join('、') : '全部范围'}</td>}
                  <td className="text-xs">
                    {a.submitted_at ? (
                      <>
                        <Pill tone="success">已提交</Pill> {fmtTime(a.submitted_at)}
                        {a.submitted_by && a.submitted_by !== a.user_id ? `（${a.submitted_by_name} 代提交）` : ''}
                      </>
                    ) : st.status === 'COUNTING' ? <Pill tone="info">盘点中</Pill> : '—'}
                  </td>
                  <td>
                    {st.status === 'COUNTING' && !a.submitted_at && (me?.id === a.user_id ? (
                      <button type="button" className="ew-btn-primary ew-btn-sm text-xs" disabled={busy} onClick={() => void submit(undefined, a.user_name)}><Send size={13} />提交我的盘点</button>
                    ) : my.can_manage ? (
                      <button type="button" className="ew-btn-outline ew-btn-sm text-xs" disabled={busy} onClick={() => void submit(a.user_id, a.user_name)}>代提交</button>
                    ) : null)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 电脑端录入 */}
        {canPcCount && (
          <PcCountPanel stocktake={st} scopeBins={scopeBins} warehouses={warehouses} products={products} progress={progress} onUploaded={() => void load()} />
        )}

        {/* 进度 */}
        {progress && (
          <div className="space-y-2">
            <div className="ew-section-title">盘点进度{binsOn && myAssignment && myAssignment.bin_ids.length ? '（未盘清单为本人负责的库位）' : ''}</div>
            <div className="flex flex-wrap gap-3">
              <Stat label="已盘" value={progress.counted} />
              <Stat label="未盘" value={progress.uncounted} tone={progress.uncounted > 0 ? 'warning' : undefined} />
              <Stat label="当前差异" value={progress.diffs} tone={progress.diffs > 0 ? 'danger' : undefined} />
              {Object.entries(progress.diff_breakdown).filter(([, n]) => Number(n) > 0).map(([t, n]) => (
                <Stat key={t} label={DIFF_TYPE_LABELS[t as keyof typeof DIFF_TYPE_LABELS] ?? t} value={Number(n)} />
              ))}
            </div>
            {progress.uncounted_list.length > 0 && (
              <div>
                <button type="button" className="text-xs" style={{ color: 'var(--ew-secondary)' }} onClick={() => setShowUncounted((v) => !v)}>
                  {showUncounted ? '收起未盘清单' : `查看未盘清单（${progress.uncounted}）`}
                </button>
                {showUncounted && (
                  <div className="mt-1 max-h-60 overflow-y-auto">
                    <table className="ew-table w-full text-xs">
                      <thead><tr><th className="text-left">物料</th><th className="text-left">序列号</th><th className="text-left">{binsOn ? '仓库 / 库位' : '仓库'}</th><th className="text-right">账存</th></tr></thead>
                      <tbody>
                        {progress.uncounted_list.map((u, i) => (
                          <tr key={i}>
                            <td>{u.product_name}</td>
                            <td className="font-mono">{u.serial_number || '—'}</td>
                            <td>{[u.warehouse_name, u.bin_code].filter(Boolean).join(' / ') || '—'}</td>
                            <td className="text-right">{fmtQty(u.book_quantity)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
            {progress.recent.length > 0 && (
              <div>
                <button type="button" className="text-xs" style={{ color: 'var(--ew-secondary)' }} onClick={() => setShowRecent((v) => !v)}>
                  {showRecent ? '收起最近扫码' : `最近扫码（${progress.recent.length}）`}
                </button>
                {showRecent && (
                  <div className="mt-1 max-h-60 overflow-y-auto">
                    <table className="ew-table w-full text-xs">
                      <thead><tr><th className="text-left">时间</th><th className="text-left">序列号 / 物料</th><th className="text-right">数量</th><th className="text-left">位置</th><th className="text-left">结果</th></tr></thead>
                      <tbody>
                        {progress.recent.map((r) => (
                          <tr key={r.id} style={{ opacity: r.superseded ? 0.5 : 1 }}>
                            <td>{fmtTime(r.scanned_at)}</td>
                            <td><span className="font-mono">{r.serial_number || ''}</span> {r.product_name || ''}</td>
                            <td className="text-right">{r.quantity != null ? fmtQty(r.quantity) : ''}</td>
                            <td>{[r.warehouse_name, r.bin_code].filter(Boolean).join(' / ')}</td>
                            <td>{SCAN_FEEDBACK[r.feedback ?? ''] ?? r.feedback}{r.superseded ? '（已作废）' : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 差异 */}
        {diffs && (
          <DiffTable
            stocktakeId={st.id}
            view={diffs}
            editable={editableDiffs}
            products={products}
            onChange={setDiffs}
          />
        )}

        {/* 确认环节 */}
        {st.confirm && <ConfirmProgress flow={st.confirm} title="差异确认" onChanged={() => void load()} />}

        {/* 调整单 */}
        {st.status === 'DONE' && (
          <div className="space-y-1.5">
            <div className="ew-section-title">调整单</div>
            {st.partially_reversed && <div className="ew-banner ew-banner-warning text-xs">调整已部分冲红。</div>}
            {st.adjust_docs.length === 0 ? (
              <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>无需调整（没有差异，或差异均为补录单据已消除 / 报损已转报废单）。</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {st.adjust_docs.map((d) => (
                  <span key={d.id} className="inline-flex items-center gap-2 rounded-lg border px-2 py-1 text-xs" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                    <span className="font-mono">{d.doc_no}</span>
                    <span>{docTypeLabel(d.business_type)}</span>
                    {d.reversed ? <Pill tone="neutral">已冲红</Pill> : null}
                    {canReverse && (
                      <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setReversingDoc(d.id)}><Undo2 size={12} />冲红</button>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 操作 */}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          {st.status !== 'DRAFT' && (
            <button type="button" className="ew-btn-outline text-sm" onClick={() => api.downloadStocktakeReport(st.id).catch((e) => toast.error(errMsg(e, '下载失败')))}>
              <Download size={15} />下载报告
            </button>
          )}
          {canVoid && (
            <button
              type="button"
              className="ew-btn-danger text-sm"
              disabled={busy}
              onClick={() => ask({
                title: '作废盘点单', label: '作废原因', danger: true, confirmText: '作废',
                hint: '作废后不产生任何调整；已扫码记录保留在盘点单中。',
                onSubmit: async (reason) => { await api.voidStocktake(st.id, reason); toast.success('已作废'); await load(); },
              })}
            >
              作废
            </button>
          )}
          {st.status === 'DRAFT' && (my.can_manage || my.is_counter) && (
            <button type="button" className="ew-btn-primary text-sm" disabled={busy} onClick={() => void run(() => api.startStocktake(st.id), '已开始盘点，账存已快照')}>
              <Play size={15} />开始盘点
            </button>
          )}
          {st.status === 'REVIEWING' && my.is_reviewer && (
            <>
              <button type="button" className="ew-btn-outline text-sm" disabled={busy} onClick={() => setRecounting(true)}><RotateCcw size={15} />退回重盘</button>
              <button type="button" className="ew-btn-primary text-sm" disabled={busy} onClick={() => void run(() => api.reviewConfirmStocktake(st.id), '复核已确认')}>
                <ClipboardList size={15} />复核确认
              </button>
            </>
          )}
          {st.status === 'CONFIRMING' && my.is_reviewer && st.confirm?.status === 'RUNNING' && (
            <button type="button" className="ew-btn-outline text-sm" disabled={busy} onClick={() => void run(() => api.withdrawStocktakeConfirm(st.id), '已撤回确认，回到待复核')}>
              <Undo2 size={15} />撤回确认
            </button>
          )}
          <button type="button" className="ew-btn-outline text-sm" onClick={onClose}>关闭</button>
        </div>
        {st.status === 'REVIEWING' && my.is_reviewer && (
          <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
            复核确认：每条差异须选原因与处理方式（可“全部按建议处理”一次填好）；选“补录单据”的须先到对应业务补录（确认时自动复算消除）；有“调整库存”或“报损”时进入确认环节（未配置确认环节则直接生效），否则直接完成。
          </div>
        )}
      </div>

      <PromptModal state={prompt} onClose={() => ask(null)} />
      <ConfirmDialog
        isOpen={submitConfirm != null}
        onClose={() => setSubmitConfirm(null)}
        title={`提交盘点 · ${submitConfirm?.name ?? ''}`}
        message={submitConfirm?.message ?? ''}
        confirmText="确认提交"
        isDestructive
        onConfirm={async () => {
          if (!submitConfirm) return;
          try {
            await api.submitStocktake(id, { user_id: submitConfirm.userId, confirm: true });
            toast.success('已提交');
            await load();
          } catch (e) {
            toast.error(errMsg(e));
          }
        }}
      />
      {recounting && (
        <RecountModal
          stocktake={st}
          diffs={diffs?.diffs ?? []}
          binLabels={binLabels}
          scopeBins={scopeBins}
          onClose={() => setRecounting(false)}
          onDone={() => { setRecounting(false); void load(); }}
        />
      )}
      <StockReversalModal docId={reversingDoc} onClose={() => setReversingDoc(null)} onDone={() => void load()} />
    </Modal>
  );
};

const SCAN_FEEDBACK: Record<string, string> = {
  OK: '正常',
  DUPLICATE: '已盘过',
  LOCATION_MISMATCH: '位置不符',
  STATUS_MISMATCH: '状态不符',
  UNKNOWN: '未知序列号',
  OUT_OF_SCOPE: '不在范围',
};

const Stat: React.FC<{ label: string; value: number; tone?: 'warning' | 'danger' }> = ({ label, value, tone }) => (
  <div className="rounded-lg border px-3 py-1.5" style={{ borderColor: 'var(--ew-outline-soft)' }}>
    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{label}</div>
    <div className="font-mono text-lg font-semibold" style={{ color: tone === 'danger' ? 'var(--ew-error)' : tone === 'warning' ? 'var(--ew-tertiary)' : 'var(--ew-text-primary)' }}>{value}</div>
  </div>
);

// ==========================================================
// 电脑端录入盘点结果：扫码枪 / 粘贴序列号（系统设备二维码网址自动取出序列号）、数量物料按表填实盘数。
// 与手机端同一接口（按 client_scan_id 去重）；录完后在“盘点人”表里提交。
// ==========================================================

interface QtyCountRow { key: number; product_id: number | null; quantity: string }

const newScanId = () =>
  typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function'
    ? `pc-${(crypto as any).randomUUID()}`
    : `pc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const PC_FEEDBACK: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'info' }> = {
  OK: { label: '正常', tone: 'success' },
  DUPLICATE: { label: '已盘过', tone: 'info' },
  ALREADY_UPLOADED: { label: '已录过', tone: 'info' },
  LOCATION_MISMATCH: { label: '位置不符', tone: 'warning' },
  STATUS_MISMATCH: { label: '状态不符', tone: 'warning' },
  UNKNOWN: { label: '未知序列号', tone: 'warning' },
  OUT_OF_SCOPE: { label: '不在范围', tone: 'danger' },
  UNKNOWN_PRODUCT: { label: '无此物料', tone: 'danger' },
  SERIAL_PRODUCT: { label: '须逐台录序列号', tone: 'danger' },
  BAD_QUANTITY: { label: '数量不对', tone: 'danger' },
  EMPTY: { label: '未识别', tone: 'danger' },
};

const PcCountPanel: React.FC<{
  stocktake: StocktakeDetail;
  scopeBins: Map<number, WarehouseBin[]>;
  warehouses: Warehouse[];
  products: ProductModel[];
  progress: StocktakeProgress | null;
  onUploaded: () => void;
}> = ({ stocktake, scopeBins, warehouses, products, progress, onUploaded }) => {
  const scope = stocktake.scope;
  // 未启用库位管理：只选仓库，一律记“不分库位”
  const binsOn = useBinManagement();
  const allowNoBin = !binsOn || !scope.bin_ids?.length;
  const [warehouseId, setWarehouseId] = useState<number>(scope.warehouse_ids[0] ?? 0);
  const binOptions = useMemo(
    () => (scopeBins.get(warehouseId) ?? []).filter((b) => b.status === 'ACTIVE' && (allowNoBin || scope.bin_ids!.includes(b.id))),
    [scopeBins, warehouseId, allowNoBin, scope.bin_ids]
  );
  const [binId, setBinId] = useState<number>(0);
  const [serialText, setSerialText] = useState('');
  const [qtyRows, setQtyRows] = useState<QtyCountRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<StocktakeScanResult & { label: string }> | null>(null);
  const serials = useMemo(() => parseScannedSerials(serialText), [serialText]);
  const qtyProducts = useMemo(
    () => products.filter((p) => p.track_mode === 'QUANTITY' && (!scope.product_ids?.length || scope.product_ids.includes(p.id))),
    [products, scope.product_ids]
  );

  // 库位须在范围内：范围限定了库位时不能选“不分库位”
  useEffect(() => {
    if (allowNoBin ? binId !== 0 && !binOptions.some((b) => b.id === binId) : !binOptions.some((b) => b.id === binId)) {
      setBinId(allowNoBin ? 0 : binOptions[0]?.id ?? 0);
    }
  }, [binOptions, allowNoBin, binId]);

  const whName = (id: number) => warehouses.find((w) => w.id === id)?.name ?? stocktake.warehouse_names[scope.warehouse_ids.indexOf(id)] ?? `仓库#${id}`;
  const updateRow = (key: number, patch: Partial<QtyCountRow>) => setQtyRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** 本库位还没录的数量物料（来自未盘清单），列出来填实盘数 */
  const uncountedQty = (progress?.uncounted_list ?? []).filter((u) => !u.serial_number && u.warehouse_id === warehouseId && (u.bin_id ?? 0) === binId);
  const fillUncounted = () => {
    setQtyRows((prev) => {
      const have = new Set(prev.map((r) => r.product_id));
      return [...prev, ...uncountedQty.filter((u) => !have.has(u.product_id)).map((u, i) => ({ key: Date.now() + i, product_id: u.product_id, quantity: '' }))];
    });
  };

  const submit = async () => {
    if (!warehouseId) return toast.error('请选择仓库');
    if (!allowNoBin && !binId) return toast.error('请选择库位');
    const qtyLines = qtyRows.filter((r) => r.product_id || r.quantity !== '');
    if (qtyLines.some((r) => !r.product_id || r.quantity === '' || !(Number(r.quantity) >= 0))) return toast.error('数量物料请选择物料并填写实盘数量（没有就填 0）');
    if (serials.length === 0 && qtyLines.length === 0) return toast.error('请扫码或粘贴序列号，或填写数量物料');
    const at = new Date().toISOString();
    const scans: Array<StocktakeScanInput & { label: string; rowKey?: number }> = [
      ...serials.map((x) => ({ client_scan_id: newScanId(), scanned_at: at, warehouse_id: warehouseId, bin_id: binId, serial_number: x.sn, raw_text: x.raw, label: x.sn })),
      ...qtyLines.map((r) => ({
        client_scan_id: newScanId(), scanned_at: at, warehouse_id: warehouseId, bin_id: binId, product_id: r.product_id!, quantity: Number(r.quantity),
        label: `${products.find((p) => p.id === r.product_id)?.model_name ?? `#${r.product_id}`} × ${r.quantity}`, rowKey: r.key,
      })),
    ];
    setBusy(true);
    try {
      const out: StocktakeScanResult[] = [];
      for (let i = 0; i < scans.length; i += 200) {
        const batch = scans.slice(i, i + 200).map(({ label: _l, rowKey: _k, ...wire }) => wire);
        out.push(...(await api.uploadStocktakeScans(stocktake.id, batch)).results);
      }
      const byId = new Map(scans.map((x) => [x.client_scan_id, x]));
      setResults(out.map((r) => ({ ...r, label: byId.get(r.client_scan_id)?.label ?? '' })));
      // 没被接受的留在输入框 / 表格里，改正后可重录
      const rejected = new Set(out.filter((r) => !r.accepted).map((r) => r.client_scan_id));
      setSerialText(scans.filter((x) => x.serial_number && rejected.has(x.client_scan_id)).map((x) => x.raw_text || x.serial_number).join('\n'));
      const keepRows = new Set(scans.filter((x) => x.rowKey != null && rejected.has(x.client_scan_id)).map((x) => x.rowKey));
      setQtyRows((prev) => prev.filter((r) => keepRows.has(r.key)));
      const ok = out.filter((r) => r.accepted).length;
      if (rejected.size) toast.warning(`已记录 ${ok} 条，${rejected.size} 条未记录，请查看下方结果`);
      else toast.success(`已记录 ${ok} 条`);
      onUploaded();
    } catch (e) {
      toast.error(errMsg(e, '录入失败'));
    } finally {
      setBusy(false);
    }
  };

  const attention = (results ?? []).filter((r) => !r.accepted || !['OK', 'ALREADY_UPLOADED'].includes(r.feedback));
  return (
    <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <Keyboard size={16} style={{ color: 'var(--ew-secondary)' }} />
        <span className="ew-section-title">电脑端录入</span>
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>先选位置，再用扫码枪逐个扫（每扫一个自动换行）或整列粘贴；系统打印的设备二维码会自动取出序列号。</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="ew-field">
          <span>仓库</span>
          <select className="ew-input" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
            {scope.warehouse_ids.map((w) => <option key={w} value={w}>{whName(w)}</option>)}
          </select>
        </label>
        {binsOn && (
          <label className="ew-field">
            <span>库位</span>
            <select className="ew-input" value={binId} onChange={(e) => setBinId(Number(e.target.value))}>
              {allowNoBin && <option value={0}>不分库位</option>}
              {binOptions.map((b) => <option key={b.id} value={b.id}>{b.code}{b.remark ? ` · ${b.remark}` : ''}</option>)}
            </select>
          </label>
        )}
      </div>
      <label className="ew-field">
        <span>序列号（扫码枪 / 粘贴，每行一个）</span>
        <textarea
          className="ew-input ew-textarea font-mono"
          rows={5}
          value={serialText}
          onChange={(e) => setSerialText(e.target.value)}
          placeholder={'SN001\nSN002\nhttps://…/mobile.html#/d/SN003?k=…'}
        />
        <span className="ew-hint">已识别 {serials.length} 个序列号（重复的只算一次）</span>
      </label>
      {qtyProducts.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>数量物料（填实盘数，重录覆盖上一次）</span>
            <div className="flex gap-2">
              {uncountedQty.length > 0 && (
                <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={fillUncounted}>{binsOn ? '列出本库位未盘的' : '列出本仓库未盘的'}（{uncountedQty.length}）</button>
              )}
              <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setQtyRows((prev) => [...prev, { key: Date.now(), product_id: null, quantity: '' }])}>
                <Plus size={13} />添加物料
              </button>
            </div>
          </div>
          {qtyRows.length > 0 && (
            <table className="ew-table w-full text-sm">
              <thead><tr><th className="text-left">物料</th><th className="text-right">实盘数量</th><th /></tr></thead>
              <tbody>
                {qtyRows.map((r) => (
                  <tr key={r.key}>
                    <td><ProductSelect products={qtyProducts} trackMode="QUANTITY" value={r.product_id} onChange={(id) => updateRow(r.key, { product_id: id })} /></td>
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
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>记到：{whName(warehouseId)}{binsOn ? ` / ${binId ? binOptions.find((b) => b.id === binId)?.code ?? `库位#${binId}` : '不分库位'}` : ''}</span>
        <button type="button" className="ew-btn-primary text-sm" disabled={busy} onClick={() => void submit()}>{busy ? '录入中…' : '记录盘点结果'}</button>
      </div>
      {results && (
        <div className="space-y-1 text-xs">
          <div style={{ color: 'var(--ew-text-secondary)' }}>
            本次 {results.length} 条：
            {Object.entries(results.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.feedback]: (acc[r.feedback] ?? 0) + 1 }), {})).map(([k, n]) => (
              <span key={k} className="ml-1"><Pill tone={PC_FEEDBACK[k]?.tone ?? 'info'}>{PC_FEEDBACK[k]?.label ?? k} {n}</Pill></span>
            ))}
          </div>
          {attention.length > 0 && (
            <div className="max-h-40 overflow-y-auto">
              {attention.map((r) => (
                <div key={r.client_scan_id} style={{ color: r.accepted ? 'var(--ew-tertiary)' : 'var(--ew-error)' }}>
                  <span className="font-mono">{r.label}</span>：{r.message}
                </div>
              ))}
            </div>
          )}
          {attention.some((r) => r.feedback === 'UNKNOWN') && (
            <div style={{ color: 'var(--ew-text-muted)' }}>未知序列号在复核时选型号后可盘盈入账。</div>
          )}
        </div>
      )}
    </div>
  );
};

// ==========================================================
// 差异表（复核人可编辑原因、处理方式、备注、未知序列号的型号）
// ==========================================================

const DiffTable: React.FC<{ stocktakeId: number; view: StocktakeDiffsView; editable: boolean; products: ProductModel[]; onChange: (v: StocktakeDiffsView) => void }> = ({ stocktakeId, view, editable, products, onChange }) => {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [onlyOpen, setOnlyOpen] = useState(true);
  useEffect(() => setNotes(Object.fromEntries(view.diffs.map((d) => [d.id, d.note ?? '']))), [view]);

  const save = async (d: StocktakeDiff, patch: { reason_code?: string; action?: string; note?: string; product_id?: number }) => {
    try {
      onChange(await api.updateStocktakeDiff(stocktakeId, d.id, patch));
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    }
  };

  const open = view.diffs.filter((d) => !d.auto_resolved);
  const resolved = view.diffs.length - open.length;
  const rows = onlyOpen ? open : view.diffs;
  const pending = editable ? open.filter((d) => !d.reason_code || !d.action || (d.diff_type === 'GAIN' && d.action === 'ADJUST' && !d.product_id)).length : 0;
  const unhandled = editable ? open.filter((d) => !d.recount_requested && (!d.reason_code || !d.action)).length : 0;
  const place = (w: string | null, b: string | null) => [w, b].filter(Boolean).join(' / ') || '—';
  const [applying, setApplying] = useState(false);

  /** 全部按建议处理：盘亏 / 盘盈 / 数量差异 → 调整库存，位置不符 → 更正位置，备注“按实盘调整”；已填的不改 */
  const applySuggestions = async () => {
    setApplying(true);
    try {
      const r = await api.applyStocktakeSuggestions(stocktakeId);
      onChange(r);
      toast.success(`已按建议处理 ${r.applied} 条差异，请检查后复核确认`);
    } catch (e) {
      toast.error(errMsg(e, '处理失败'));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="ew-section-title">差异（{open.length} 条{resolved ? `，已自动消除 ${resolved} 条` : ''}）</span>
        {editable && pending > 0 && <Pill tone="warning">还有 {pending} 条未处理</Pill>}
        {editable && unhandled > 0 && (
          <button
            type="button"
            className="ew-btn-primary ew-btn-sm text-xs"
            disabled={applying}
            onClick={() => void applySuggestions()}
            title="盘亏、盘盈、数量差异 → 调整库存；位置不符 → 更正位置；账面已售出 / 借出的状态不符 → 补录单据。原因与备注（按实盘调整）一并填好，已填的不改。"
          >
            <Wand2 size={13} />{applying ? '处理中…' : `全部按建议处理（${unhandled} 条）`}
          </button>
        )}
        {resolved > 0 && (
          <label className="inline-flex items-center gap-1 text-xs">
            <input type="checkbox" checked={!onlyOpen} onChange={(e) => setOnlyOpen(!e.target.checked)} />显示已自动消除的
          </label>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>没有差异，账实相符。</div>
      ) : (
        <div className="max-h-[28rem] overflow-auto">
          <table className="ew-table w-full text-xs">
            <thead>
              <tr>
                <th className="text-left">类型</th>
                <th className="text-left">物料</th>
                <th className="text-left">序列号</th>
                <th className="text-left">账面位置</th>
                <th className="text-left">实盘位置</th>
                <th className="text-right">账存</th>
                <th className="text-right">实盘</th>
                <th className="text-right">盈亏</th>
                {view.amount_visible && <th className="text-right">金额</th>}
                <th className="text-left">原因</th>
                <th className="text-left">处理方式</th>
                <th className="text-left">备注</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const delta = Number(d.count_quantity) - Number(d.book_quantity);
                const muted = d.auto_resolved;
                return (
                  <tr key={d.id} style={{ opacity: muted ? 0.55 : 1 }}>
                    <td>
                      <Pill tone={d.diff_type === 'LOSS' ? 'danger' : d.diff_type === 'GAIN' ? 'success' : 'warning'}>{d.type_label}</Pill>
                      {d.recount_requested && <div className="mt-0.5" style={{ color: 'var(--ew-tertiary)' }}>已退回重盘</div>}
                    </td>
                    <td>
                      {editable && d.diff_type === 'GAIN' && !muted ? (
                        <ProductSelect
                          value={d.product_id}
                          products={products}
                          trackMode={d.serial_number ? 'SERIAL' : undefined}
                          onChange={(pid) => pid && void save(d, { product_id: pid })}
                          placeholder="选择型号（盘盈建档用）"
                          className="ew-input min-w-[9rem] py-1 text-xs"
                        />
                      ) : (
                        d.model_name || <span style={{ color: 'var(--ew-error)' }}>未选型号</span>
                      )}
                    </td>
                    <td className="font-mono">{d.serial_number || '—'}</td>
                    <td>
                      {place(d.book_warehouse_name, d.book_bin_code)}
                      {d.book_status_name && d.diff_type === 'STATUS' && <div style={{ color: 'var(--ew-text-muted)' }}>账面“{d.book_status_name}”</div>}
                    </td>
                    <td>{d.diff_type === 'LOSS' ? '未找到' : place(d.found_warehouse_name, d.found_bin_code)}</td>
                    <td className="text-right">{fmtQty(d.book_quantity)}</td>
                    <td className="text-right">{fmtQty(d.count_quantity)}</td>
                    <td className="text-right font-mono" style={{ color: delta < 0 ? 'var(--ew-error)' : delta > 0 ? 'var(--ew-primary)' : undefined }}>{delta > 0 ? `+${fmtQty(delta)}` : fmtQty(delta)}</td>
                    {view.amount_visible && <td className="text-right">{fmtAmount(d.amount)}</td>}
                    {muted ? (
                      <td colSpan={3} style={{ color: 'var(--ew-text-muted)' }}>已由单据 {d.resolved_by_doc || ''} 自动消除</td>
                    ) : editable ? (
                      <>
                        <td>
                          <select className="ew-input min-w-[8rem] py-1 text-xs" value={d.reason_code ?? ''} onChange={(e) => e.target.value && void save(d, { reason_code: e.target.value })}>
                            <option value="">请选择</option>
                            {(Object.keys(DIFF_REASON_LABELS) as DiffReasonCode[]).map((r) => <option key={r} value={r}>{DIFF_REASON_LABELS[r]}</option>)}
                          </select>
                        </td>
                        <td>
                          <select className="ew-input min-w-[8rem] py-1 text-xs" value={d.action ?? ''} onChange={(e) => e.target.value && void save(d, { action: e.target.value })}>
                            <option value="">请选择</option>
                            {d.allowed_actions.map((a) => <option key={a} value={a}>{DIFF_ACTION_LABELS[a]}</option>)}
                          </select>
                          {d.action === 'ADD_DOC' && <div className="mt-0.5" style={{ color: 'var(--ew-text-muted)' }}>去对应业务补录后确认时自动消除</div>}
                          {!d.action && d.suggestion && <div className="mt-0.5" style={{ color: 'var(--ew-text-muted)' }}>建议：{DIFF_ACTION_LABELS[d.suggestion.action]}</div>}
                        </td>
                        <td>
                          <input
                            className="ew-input min-w-[8rem] py-1 text-xs"
                            value={notes[d.id] ?? ''}
                            onChange={(e) => setNotes((prev) => ({ ...prev, [d.id]: e.target.value }))}
                            onBlur={() => (notes[d.id] ?? '') !== (d.note ?? '') && void save(d, { note: notes[d.id] ?? '' })}
                            placeholder="备注"
                          />
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{d.reason_code ? DIFF_REASON_LABELS[d.reason_code].split('（')[0] : '—'}</td>
                        <td>{d.action ? DIFF_ACTION_LABELS[d.action as DiffAction] : '—'}</td>
                        <td>{d.note || ''}</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ==========================================================
// 退回重盘
// ==========================================================

const RecountModal: React.FC<{
  stocktake: StocktakeDetail;
  diffs: StocktakeDiff[];
  binLabels: Map<number, string>;
  scopeBins: Map<number, WarehouseBin[]>;
  onClose: () => void;
  onDone: () => void;
}> = ({ stocktake, diffs, binLabels, scopeBins, onClose, onDone }) => {
  const binsOn = useBinManagement();
  const [bins, setBins] = useState<number[]>([]);
  const [productIds, setProductIds] = useState<number[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  // 可选库位：范围指定的库位，否则范围仓库的全部库位；可选物料：有差异的物料
  const binOptions = !binsOn ? [] : stocktake.scope.bin_ids?.length
    ? stocktake.scope.bin_ids
    : stocktake.scope.warehouse_ids.flatMap((w) => (scopeBins.get(w) ?? []).map((b) => b.id));
  const productOptions = Array.from(new Map<number, string>(diffs.filter((d) => d.product_id && !d.auto_resolved).map((d) => [d.product_id!, d.model_name ?? `#${d.product_id}`] as [number, string])).entries());

  const toggle = (list: number[], set: (v: number[]) => void, id: number) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const submit = async () => {
    if (!reason.trim()) return toast.error('请填写退回原因');
    setBusy(true);
    try {
      await api.recountStocktake(stocktake.id, { bin_ids: bins.length ? bins : undefined, product_ids: productIds.length ? productIds : undefined, reason: reason.trim() });
      toast.success('已退回重盘，相关盘点人需重新扫码并提交');
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title="退回重盘"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '退回重盘'}</button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="ew-banner ew-banner-warning text-xs">
          {binsOn ? '所选库位 / 物料的扫码作废，负责这些库位的盘点人（未分库位的全部）重新扫码并提交。都不选 = 整单重盘。' : '所选物料的扫码作废，盘点人重新扫码并提交。都不选 = 整单重盘。'}
        </div>
        {binOptions.length > 0 && (
          <div>
            <div className="ew-label">库位</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {binOptions.map((b) => (
                <label key={b} className="inline-flex items-center gap-1 text-xs">
                  <input type="checkbox" checked={bins.includes(b)} onChange={() => toggle(bins, setBins, b)} />{binLabels.get(b) ?? `#${b}`}
                </label>
              ))}
            </div>
          </div>
        )}
        {productOptions.length > 0 && (
          <div>
            <div className="ew-label">物料</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {productOptions.map(([id, name]) => (
                <label key={id} className="inline-flex items-center gap-1 text-xs">
                  <input type="checkbox" checked={productIds.includes(id)} onChange={() => toggle(productIds, setProductIds, id)} />{name}
                </label>
              ))}
            </div>
          </div>
        )}
        <label className="ew-field">
          <span>退回原因 <span className="text-[var(--ew-error)]">*</span></span>
          <textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={binsOn ? '如：A-01 库位抽查数量不符' : '如：抽查数量不符'} />
        </label>
      </div>
    </Modal>
  );
};

// ==========================================================
// 盘点计划（周期自动生成）
// ==========================================================

const ScheduleList: React.FC = () => {
  const [rows, setRows] = useState<StocktakeSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<StocktakeSchedule | 'new' | null>(null);
  const binsOn = useBinManagement();
  const { warehouses } = useWarehouses(true);
  const products = useProducts();
  const users = useUserMap();
  const version = useStore((s) => s.refreshVersions.stocktake);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getStocktakeSchedules()
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => { if (!cancelled) toast.error(errMsg(e, '加载盘点计划失败')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  const whNames = (ids: number[]) => ids.map((id) => warehouses.find((w) => w.id === id)?.name ?? `#${id}`);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          到了周期日系统自动生成盘点单（计划日期为当天），并提醒盘点人与复核人。只需配置范围、周期、盘点人、复核人。
        </div>
        <button type="button" className="ew-btn-primary text-sm" onClick={() => setEditing('new')}><Plus size={16} />新建计划</button>
      </div>
      <div className="ew-card overflow-hidden p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="px-4 py-3 text-left">名称</th>
              <th className="px-4 py-3 text-left">类型</th>
              <th className="px-4 py-3 text-left">周期</th>
              <th className="px-4 py-3 text-left">范围</th>
              <th className="px-4 py-3 text-left">盘点人</th>
              <th className="px-4 py-3 text-left">复核人</th>
              <th className="px-4 py-3 text-left">状态</th>
              <th className="px-4 py-3 text-left">上次生成</th>
              <th className="px-4 py-3 text-left">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={9} loading={loading} text="还没有盘点计划" />
            ) : (
              rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3">{r.name}</td>
                  <td className="px-4 py-3">{STOCKTAKE_KIND_LABELS[r.kind] ?? r.kind}</td>
                  <td className="px-4 py-3">{PERIOD_LABELS[r.period]}第 {r.day_of_period} 天</td>
                  <td className="max-w-xs px-4 py-3 text-xs">{scopeText(r.scope, whNames(r.scope.warehouse_ids ?? []), products, undefined, binsOn)}</td>
                  <td className="px-4 py-3 text-xs">{r.counter_ids.map((id) => users.get(id)?.display_name ?? `#${id}`).join('、')}</td>
                  <td className="px-4 py-3">{r.reviewer_name}</td>
                  <td className="px-4 py-3"><Pill tone={r.enabled ? 'success' : 'neutral'}>{r.enabled ? '启用' : '停用'}</Pill></td>
                  <td className="px-4 py-3 text-xs">{fmtDate(r.last_generated_at)}</td>
                  <td className="px-4 py-3">
                    <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setEditing(r)}><Pencil size={13} />编辑</button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {editing && (
        <ScheduleModal
          schedule={editing === 'new' ? null : editing}
          warehouses={warehouses}
          products={products}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            setRows((prev) => (prev.some((x) => x.id === s.id) ? prev.map((x) => (x.id === s.id ? s : x)) : [...prev, s]));
            setEditing(null);
          }}
        />
      )}
    </>
  );
};

const ScheduleModal: React.FC<{
  schedule: StocktakeSchedule | null;
  warehouses: Warehouse[];
  products: ProductModel[];
  onClose: () => void;
  onSaved: (s: StocktakeSchedule) => void;
}> = ({ schedule, warehouses, products, onClose, onSaved }) => {
  const [name, setName] = useState(schedule?.name ?? '');
  const [kind, setKind] = useState<StocktakeKind>(schedule?.kind ?? 'CYCLE');
  const [scope, setScope] = useState<StocktakeScope>(schedule?.scope ?? { warehouse_ids: [], bin_ids: [], product_ids: [] });
  const [period, setPeriod] = useState<StocktakeSchedule['period']>(schedule?.period ?? 'MONTHLY');
  const [day, setDay] = useState(schedule?.day_of_period ?? 1);
  const [counterIds, setCounterIds] = useState<number[]>(schedule?.counter_ids ?? []);
  const [reviewer, setReviewer] = useState<number | null>(schedule?.reviewer_id ?? null);
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const binsOn = useBinManagement();
  const bins = useScopeBins(scope.warehouse_ids ?? []);

  const submit = async () => {
    if (!name.trim()) return toast.error('请填写名称');
    if (!scope.warehouse_ids?.length) return toast.error('请选择盘点仓库');
    if (counterIds.length === 0) return toast.error('请选择盘点人');
    const data = {
      name: name.trim(), kind, period, day_of_period: Math.min(28, Math.max(1, Number(day) || 1)), counter_ids: counterIds, reviewer_id: reviewer ?? undefined, enabled,
      scope: { warehouse_ids: scope.warehouse_ids, bin_ids: binsOn && scope.bin_ids?.length ? scope.bin_ids : null, product_ids: scope.product_ids?.length ? scope.product_ids : null },
    };
    setBusy(true);
    try {
      const saved = schedule ? await api.updateStocktakeSchedule(schedule.id, data) : await api.createStocktakeSchedule(data);
      toast.success('已保存盘点计划');
      onSaved(saved);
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
      title={schedule ? `编辑盘点计划 · ${schedule.name}` : '新建盘点计划'}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="ew-field sm:col-span-2">
            <span>名称 <span className="text-[var(--ew-error)]">*</span></span>
            <input className="ew-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：关键备件月度循环盘点" />
          </label>
          <label className="ew-field">
            <span>类型</span>
            <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value as StocktakeKind)}>
              {(Object.keys(STOCKTAKE_KIND_LABELS) as StocktakeKind[]).map((k) => <option key={k} value={k}>{STOCKTAKE_KIND_LABELS[k]}</option>)}
            </select>
          </label>
          <label className="ew-field">
            <span>状态</span>
            <label className="inline-flex items-center gap-1.5 py-2"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />启用</label>
          </label>
          <label className="ew-field">
            <span>周期</span>
            <select className="ew-input" value={period} onChange={(e) => setPeriod(e.target.value as StocktakeSchedule['period'])}>
              {(Object.keys(PERIOD_LABELS) as Array<StocktakeSchedule['period']>).map((p) => <option key={p} value={p}>{PERIOD_LABELS[p]}</option>)}
            </select>
          </label>
          <label className="ew-field">
            <span>第几天生成（1–28）</span>
            <input type="number" min={1} max={28} className="ew-input" value={day} onChange={(e) => setDay(Number(e.target.value))} />
          </label>
          <label className="ew-field sm:col-span-2">
            <span>复核人（不填 = 我来复核；可以是盘点人）</span>
            <UserPicker value={reviewer} onChange={setReviewer} placeholder="我来复核" />
          </label>
        </div>
        <div>
          <div className="ew-label">盘点人 <span className="text-[var(--ew-error)]">*</span></div>
          <UserMultiPicker value={counterIds} onChange={setCounterIds} placeholder="添加盘点人" />
        </div>
        <ScopeEditor value={scope} onChange={setScope} warehouses={warehouses} bins={bins} products={products} />
      </div>
    </Modal>
  );
};
