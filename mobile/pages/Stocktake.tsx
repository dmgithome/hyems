// 扫码盘点：我的盘点任务；扫库位码切换当前库位、扫设备码 / 序列号记一台、扫物料码录数量、手动输入。
// 未启用库位管理（默认）时只选仓库：不显示库位，扫到库位码只切换到它所在的仓库。
// 扫码先进本机队列（键：用户 + 盘点单，断网不丢），联网后每 20 条一批上传，服务端按 client_scan_id 去重；
// 服务端对这一条有结果（含“已上传过”“已盘过”）就移出队列。未知序列号补选型号、拍照；提交前提示本人范围内未盘的数量。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cloud, CloudOff, MapPin, RefreshCw } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { DIFF_TYPE_LABELS, STOCKTAKE_KIND_LABELS, STOCKTAKE_STATUS_LABELS, type StocktakeDiffType } from '../../shared/domain/stocktake';
import { getCached, http, loadJson, loadProducts, newId, productByCode, removeJson, saveJson, shortTime, uploadAttachment, useBinManagement, type ProductLite } from '../lib';
import { Card, Empty, Field, Item, Page, PhotoPicker, ProductSelect, Sheet, useApp } from '../ui';
import { ScanInput } from './Scan';

const BATCH = 20;
const RETRY_MS = 15_000;

type Tone = 'ok' | 'warn' | 'bad' | 'info';
/** 服务端反馈 → 短标签与颜色 */
const FEEDBACK: Record<string, { label: string; tone: Tone }> = {
  OK: { label: '已记录', tone: 'ok' },
  DUPLICATE: { label: '已盘过', tone: 'info' },
  ALREADY_UPLOADED: { label: '已上传过', tone: 'info' },
  LOCATION_MISMATCH: { label: '位置不符', tone: 'warn' },
  STATUS_MISMATCH: { label: '状态不符', tone: 'warn' },
  UNKNOWN: { label: '未知序列号', tone: 'bad' },
  OUT_OF_SCOPE: { label: '不在范围', tone: 'bad' },
  UNKNOWN_PRODUCT: { label: '无此物料', tone: 'bad' },
  SERIAL_PRODUCT: { label: '须逐台扫', tone: 'bad' },
  BAD_QUANTITY: { label: '数量不对', tone: 'bad' },
  EMPTY: { label: '未识别', tone: 'bad' },
};
const TONE_RANK: Record<Tone, number> = { ok: 0, info: 1, warn: 2, bad: 3 };
const STATUS_TONE: Record<string, string> = { DRAFT: '', COUNTING: 'warn', REVIEWING: 'warn', CONFIRMING: 'warn', DONE: 'ok', VOID: 'bad' };
const pill = (tone: Tone | string) => `m-pill ${tone === 'info' ? '' : tone}`;

/** 本机队列里的一条扫码（label、place 只在本机显示，上传前去掉） */
interface QueuedScan {
  client_scan_id: string;
  scanned_at: string;
  warehouse_id: number;
  bin_id: number;
  raw_text: string;
  product_id?: number;
  quantity?: number;
  label: string;
  place: string;
}
const toWire = ({ label: _l, place: _p, ...rest }: QueuedScan) => rest;
const queueKey = (id: number) => `stocktake-queue:${id}`;

interface WarehouseDetail { id: number; code: string; name: string; bins: Array<{ id: number; code: string; status: string }> }

// ==========================================================
// 我的盘点任务
// ==========================================================
export function StocktakeListPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any[]>('/stocktakes?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="盘点任务">
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>没有需要你参与的盘点</Empty> : rows && (
        <Card>
          <div className="m-list">
            {rows.map((s) => {
              const pending = loadJson<QueuedScan[]>(queueKey(s.id), []).length;
              return (
                <Item
                  key={s.id}
                  href={`#/stocktake/${s.id}`}
                  title={<>{s.stocktake_no} <span className="m-muted">{STOCKTAKE_KIND_LABELS[s.kind as keyof typeof STOCKTAKE_KIND_LABELS] ?? ''}</span></>}
                  sub={`${(s.warehouse_names ?? []).join('、')} · 计划 ${s.planned_date} · ${s.my_role === 'REVIEWER' ? '我是复核人' : `已提交 ${s.submitted}/${s.counters}`}${pending ? ` · 本机未上传 ${pending} 条` : ''}`}
                  right={<span className={pill(STATUS_TONE[s.status] ?? '')}>{STOCKTAKE_STATUS_LABELS[s.status as keyof typeof STOCKTAKE_STATUS_LABELS] ?? s.status}</span>}
                />
              );
            })}
          </div>
        </Card>
      )}
    </Page>
  );
}

// ==========================================================
// 扫码盘点
// ==========================================================
export function StocktakePage({ id }: { id: number }) {
  const { me, toast } = useApp();
  const [view, setView] = useState<any>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<any>(null);
  const [whs, setWhs] = useState<Map<number, WarehouseDetail>>(new Map());
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [loc, setLocState] = useState<{ warehouse_id: number; bin_id: number } | null>(() => loadJson(`stocktake-loc:${id}`, null));
  const [queue, setQueueState] = useState<QueuedScan[]>(() => loadJson(queueKey(id), []));
  const queueRef = useRef(queue);
  const [online, setOnline] = useState(navigator.onLine !== false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const blocked = useRef(false);
  const flushing = useRef(false);
  const [hint, setHint] = useState<{ tone: Tone; text: string } | null>(null);
  const [qtySheet, setQtySheet] = useState<{ product: ProductLite | null; quantity: string } | null>(null);
  const [unknownScan, setUnknownScan] = useState<any>(null);
  const [showUncounted, setShowUncounted] = useState(false);
  const [needConfirm, setNeedConfirm] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const binsOn = useBinManagement();

  const setQueue = (next: QueuedScan[]) => {
    queueRef.current = next;
    setQueueState(next);
    if (next.length) saveJson(queueKey(id), next);
    else removeJson(queueKey(id));
  };
  const applyProgress = (p: any) => {
    setProgress(p);
    saveJson(`cache:stocktake-progress:${id}`, p);
  };

  const load = useCallback(async () => {
    try {
      const v = await getCached<any>(`/stocktakes/${id}`, `stocktake:${id}`);
      setView(v.data);
      setStale(v.stale);
      if (v.data.status === 'COUNTING') blocked.current = false;
      const p = await getCached<any>(`/stocktakes/${id}/progress`, `stocktake-progress:${id}`).catch(() => null);
      if (p) setProgress(p.data);
      const details = await Promise.all((v.data.scope?.warehouse_ids ?? []).map((w: number) => getCached<any>(`/warehouses/${w}`, `warehouse:${w}`).then((r) => r.data).catch(() => null)));
      setWhs(new Map(details.filter(Boolean).map((w: any) => [w.id, { id: w.id, code: w.code, name: w.name, bins: w.bins ?? [] }])));
    } catch (e: any) {
      setError(e.message);
    }
  }, [id]);

  // 上传：每次最多 20 条，直到队列清空；断网停下等重试，业务错误（如盘点已提交）停止自动重试
  const flush = useCallback(async () => {
    if (flushing.current || queueRef.current.length === 0) return;
    flushing.current = true;
    setSyncing(true);
    try {
      while (queueRef.current.length > 0) {
        const batch = queueRef.current.slice(0, BATCH);
        const r = await http<{ results: any[]; progress: any }>(`/stocktakes/${id}/scans`, { method: 'POST', body: batch.map(toWire) });
        const answered = new Map<string, any>(r.results.map((x) => [x.client_scan_id, x]));
        setQueue(queueRef.current.filter((q) => !answered.has(q.client_scan_id)));
        applyProgress(r.progress);
        setOnline(true);
        setSyncError('');
        blocked.current = false;
        // 即时提示：本批最需要注意的一条
        const worst = r.results.reduce<any>((acc, x) => {
          const t = FEEDBACK[x.feedback]?.tone ?? (x.accepted ? 'ok' : 'bad');
          return !acc || TONE_RANK[t as Tone] >= TONE_RANK[acc.tone as Tone] ? { ...x, tone: t } : acc;
        }, null);
        if (worst) {
          const label = batch.find((b) => b.client_scan_id === worst.client_scan_id)?.label;
          const text = worst.feedback === 'ALREADY_UPLOADED' ? `${label ?? ''} 已上传过` : worst.message;
          setHint({ tone: worst.tone, text: r.results.length > 1 ? `${text}（本批 ${r.results.length} 条）` : text });
          if (worst.tone === 'warn' || worst.tone === 'bad') navigator.vibrate?.([80, 60, 80]);
        }
        if (answered.size === 0) break;
      }
    } catch (e: any) {
      if (e.status === 0) setOnline(false);
      else {
        setSyncError(e.message);
        if (e.status >= 400 && e.status < 500) blocked.current = true;
      }
    } finally {
      flushing.current = false;
      setSyncing(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    loadProducts().then(setProducts).catch(() => undefined);
  }, [load]);

  // 联网、回到页面、定时：自动补传
  useEffect(() => {
    const retry = () => {
      if (!blocked.current && queueRef.current.length) void flush();
    };
    const onOnline = () => {
      setOnline(true);
      retry();
    };
    const onOffline = () => setOnline(false);
    const onVisible = () => document.visibilityState === 'visible' && retry();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(retry, RETRY_MS);
    retry();
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [flush]);

  // 当前位置：默认第一个盘点仓库、不分库位；切换后记在本机。未启用库位管理时库位一律 0（范围里的库位也不看）
  const scope = view?.scope ?? { warehouse_ids: [] };
  const scopeWarehouses: number[] = scope.warehouse_ids ?? [];
  const scopeBinIds: number[] = binsOn ? scope.bin_ids ?? [] : [];
  const defaultBin = (w: number) => (scopeBinIds.length ? binsOf(w)[0]?.id ?? scopeBinIds[0] : 0);
  useEffect(() => {
    if (!view || binsOn === null) return;
    const valid = loc && scopeWarehouses.includes(loc.warehouse_id) && (binsOn ? !scopeBinIds.length || scopeBinIds.includes(loc.bin_id) : loc.bin_id === 0);
    if (!valid) {
      const w = loc && scopeWarehouses.includes(loc.warehouse_id) ? loc.warehouse_id : scopeWarehouses[0] ?? 0;
      setLocation(w, defaultBin(w), false);
    }
  }, [view, whs, binsOn]);

  const whName = (w: number) => whs.get(w)?.name ?? view?.warehouse_names?.[scopeWarehouses.indexOf(w)] ?? `仓库#${w}`;
  const binCode = (w: number, b: number) => (b ? whs.get(w)?.bins.find((x) => x.id === b)?.code ?? `库位#${b}` : '不分库位');
  const placeOf = (w: number, b: number) => (binsOn ? `${whName(w)} / ${binCode(w, b)}` : whName(w));
  const placeText = loc ? placeOf(loc.warehouse_id, loc.bin_id) : '';
  const binsOf = (w: number) => (binsOn ? (whs.get(w)?.bins ?? []).filter((b) => b.status !== 'DISABLED' && (!scopeBinIds.length || scopeBinIds.includes(b.id))) : []);

  function setLocation(warehouseId: number, binId: number, announce = true) {
    const next = { warehouse_id: warehouseId, bin_id: binsOn ? binId : 0 };
    setLocState(next);
    saveJson(`stocktake-loc:${id}`, next);
    if (announce) {
      setHint({ tone: 'ok', text: `当前位置：${placeOf(next.warehouse_id, next.bin_id)}` });
      navigator.vibrate?.(40);
    }
  }

  const myAssignment = view?.assignments?.find((a: any) => a.user_id === me.id);
  const submitted = Boolean(progress?.my_submitted_at);
  const canScan = view?.status === 'COUNTING' && Boolean(view?.me?.is_counter || view?.me?.can_manage) && !submitted;
  const canSubmit = view?.status === 'COUNTING' && Boolean(view?.me?.is_counter) && !submitted;
  const quantityProducts = useMemo(
    () => products.filter((p) => p.track_mode === 'QUANTITY' && (!scope.product_ids?.length || scope.product_ids.includes(p.id))),
    [products, view]
  );

  const enqueue = (item: Pick<QueuedScan, 'raw_text' | 'label' | 'product_id' | 'quantity'>) => {
    if (!loc) return;
    setQueue([...queueRef.current, { client_scan_id: newId(), scanned_at: new Date().toISOString(), warehouse_id: loc.warehouse_id, bin_id: loc.bin_id, place: placeText, ...item }]);
    if (navigator.onLine === false) setHint({ tone: 'warn', text: `${item.label} 已暂存本机（网络不通），联网后自动上传` });
    else setHint({ tone: 'info', text: `${item.label} 上传中…` });
    blocked.current = false;
    void flush();
  };

  /** 库位码：先用本机的库位清单解析，没有再问服务端；未启用库位管理时只切换仓库 */
  const switchBin = async (raw: string) => {
    const m = /^EMS-BIN:([^:]+):(.+)$/i.exec(raw.trim());
    if (!binsOn) {
      const w = m ? [...whs.values()].find((x) => x.code === m[1]) : null;
      if (!w || !scopeWarehouses.includes(w.id)) return setHint({ tone: 'bad', text: '未启用库位管理，库位码只用来切换仓库；这个仓库不在本次盘点范围' });
      return setLocation(w.id, 0);
    }
    if (m) {
      for (const w of whs.values()) {
        if (w.code !== m[1]) continue;
        const bin = w.bins.find((b) => b.code === m[2]);
        if (!bin) return setHint({ tone: 'bad', text: `${w.name} 没有库位 ${m[2]}` });
        if (scopeBinIds.length && !scopeBinIds.includes(bin.id)) return setHint({ tone: 'bad', text: `库位 ${bin.code} 不在本次盘点范围` });
        return setLocation(w.id, bin.id);
      }
    }
    try {
      const r = await http<{ warehouse_id: number; warehouse_name: string; bin_id: number; bin_code: string }>(`/bin-code/resolve?text=${encodeURIComponent(raw.trim())}`);
      if (!scopeWarehouses.includes(r.warehouse_id)) return setHint({ tone: 'bad', text: `${r.warehouse_name} 不在本次盘点范围` });
      if (scopeBinIds.length && !scopeBinIds.includes(r.bin_id)) return setHint({ tone: 'bad', text: `库位 ${r.bin_code} 不在本次盘点范围` });
      setLocation(r.warehouse_id, r.bin_id);
    } catch (e: any) {
      setHint({ tone: 'bad', text: e.status === 0 ? '网络不通，无法识别这个库位码，请在上方手动选择库位' : e.message });
    }
  };

  const onCode = async (text: string) => {
    const raw = text.trim();
    if (!raw) return;
    if (!canScan) return toast(view?.status === 'DRAFT' ? '请先开始盘点' : '当前不能扫码');
    if (/^EMS-BIN:/i.test(raw)) return switchBin(raw);
    const parsed = parseScanText(raw);
    const value = parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value;
    if (!value) return;
    // 物料码（数量管理的产品编码）→ 录数量
    if (parsed.kind === 'RAW') {
      const p = productByCode(products, value);
      if (p && p.track_mode === 'QUANTITY') return setQtySheet({ product: p, quantity: '' });
    }
    if (queueRef.current.some((q) => q.quantity == null && q.label.toUpperCase() === value.toUpperCase())) {
      return setHint({ tone: 'info', text: `${value} 已在待上传队列中` });
    }
    enqueue({ raw_text: raw, label: value });
  };

  const saveQuantity = () => {
    if (!qtySheet?.product) return toast('请选择物料');
    const q = Number(qtySheet.quantity);
    if (qtySheet.quantity.trim() === '' || !Number.isFinite(q) || q < 0) return toast('请填写实盘数量（不小于 0）');
    const p = qtySheet.product;
    enqueue({ raw_text: p.model_code || p.model_name, product_id: p.id, quantity: q, label: `${p.model_name} × ${q}${p.unit ?? ''}` });
    setQtySheet(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const start = () => run(async () => {
    await http(`/stocktakes/${id}/start`, { method: 'POST', body: {} });
    toast('已开始盘点');
    await load();
  });

  const submit = (confirm: boolean) => run(async () => {
    if (queueRef.current.length) {
      toast(`还有 ${queueRef.current.length} 条扫码没上传，请联网等上传完再提交`);
      void flush();
      return;
    }
    const r = await http<any>(`/stocktakes/${id}/submit`, { method: 'POST', body: confirm ? { confirm: true } : {} });
    if (r.need_confirm) {
      setNeedConfirm(r);
      return;
    }
    setNeedConfirm(null);
    toast('已提交');
    await load();
  });

  const discardQueue = () => {
    if (!window.confirm(`本机还有 ${queueRef.current.length} 条扫码未上传，清除后不能恢复。确定清除？`)) return;
    setQueue([]);
    setSyncError('');
    blocked.current = false;
  };

  if (error && !view) return <Page title="盘点"><div className="m-banner bad">{error}</div></Page>;
  if (!view) return <Page title="盘点"><Empty>加载中…</Empty></Page>;

  const unknowns = (progress?.recent ?? []).filter((r: any) => r.feedback === 'UNKNOWN' && !r.product_name && !r.superseded);
  const breakdown = Object.entries(progress?.diff_breakdown ?? {}).filter(([, n]) => Number(n) > 0).map(([t, n]) => `${DIFF_TYPE_LABELS[t as StocktakeDiffType] ?? t} ${n}`).join('、');
  const statusLabel = STOCKTAKE_STATUS_LABELS[view.status as keyof typeof STOCKTAKE_STATUS_LABELS] ?? view.status;

  return (
    <Page
      title={`盘点 ${view.stocktake_no}`}
      right={<button className="m-icon-btn" aria-label="刷新" onClick={() => void load()}><RefreshCw size={18} /></button>}
      actions={canSubmit ? (
        <button className="m-btn primary block" disabled={busy || queue.length > 0} onClick={() => void submit(false)}>
          {queue.length > 0 ? `等待上传 ${queue.length} 条…` : busy ? '提交中…' : '提交盘点'}
        </button>
      ) : undefined}
    >
      {stale && <div className="m-banner">网络不通，显示的是上次打开时的内容；扫码会先存在本机。</div>}
      <Card>
        <div className="m-row between">
          <div className="m-strong">{STOCKTAKE_KIND_LABELS[view.kind as keyof typeof STOCKTAKE_KIND_LABELS] ?? ''} · 计划 {view.planned_date}</div>
          <span className={pill(STATUS_TONE[view.status] ?? '')}>{statusLabel}</span>
        </div>
        <div className="m-muted">{(view.warehouse_names ?? []).join('、')}</div>
        <div className="m-muted m-small">
          盘点人 {(view.assignments ?? []).map((a: any) => `${a.user_name}${a.submitted_at ? '（已提交）' : ''}`).join('、')} · 复核人 {view.reviewer_name}
        </div>
        {binsOn && myAssignment?.bin_ids?.length > 0 && (
          <div className="m-muted m-small">你负责的库位：{myAssignment.bin_ids.map((b: number) => scopeWarehouses.map((w) => whs.get(w)?.bins.find((x) => x.id === b)?.code).find(Boolean) ?? `#${b}`).join('、')}</div>
        )}
      </Card>

      {view.status === 'DRAFT' && (
        view.me?.is_counter || view.me?.can_manage
          ? <button className="m-btn primary block" disabled={busy} onClick={() => void start()}>开始盘点</button>
          : <div className="m-banner">盘点还没开始，等盘点人开始后再来。</div>
      )}
      {view.status === 'COUNTING' && submitted && <div className="m-banner ok">你已于 {shortTime(progress.my_submitted_at)} 提交，等待其他盘点人提交后由 {view.reviewer_name} 复核。</div>}
      {view.status === 'COUNTING' && !view.me?.is_counter && !view.me?.can_manage && <div className="m-banner">你不是本次盘点的盘点人，只能查看进度。</div>}
      {view.status === 'REVIEWING' && <div className="m-banner">已全部提交，等待 {view.reviewer_name} 复核。{view.me?.is_reviewer ? '差异处理与复核确认请在电脑端操作。' : ''}</div>}
      {view.status === 'CONFIRMING' && <div className="m-banner">差异确认中。</div>}
      {view.status === 'DONE' && <div className="m-banner ok">盘点已完成{view.finished_at ? `（${shortTime(view.finished_at)}）` : ''}。</div>}
      {view.status === 'VOID' && <div className="m-banner bad">盘点已作废：{view.void_reason}</div>}

      {/* 上传状态：已上传 / 未上传 */}
      {(view.status !== 'DRAFT' || queue.length > 0) && (
        <div className={`m-banner ${queue.length === 0 ? 'ok' : online ? '' : 'bad'}`}>
          <div className="m-row between">
            <span className="m-row">
              {online ? <Cloud size={16} /> : <CloudOff size={16} />}
              已上传 {progress?.my_scans ?? 0} 条 · 未上传 {queue.length} 条{syncing ? ' · 上传中…' : !online && queue.length ? ' · 网络不通，联网后自动上传' : ''}
            </span>
            {queue.length > 0 && !syncing && <button className="m-btn sm" onClick={() => { blocked.current = false; void flush(); }}>立即上传</button>}
          </div>
          {syncError && queue.length > 0 && (
            <div className="m-stack" style={{ marginTop: 6 }}>
              <div>上传失败：{syncError}</div>
              {(view.status !== 'COUNTING' || blocked.current) && <button className="m-btn sm danger" onClick={discardQueue}>清除本机未上传的 {queue.length} 条</button>}
            </div>
          )}
        </div>
      )}

      {canScan && loc && (
        <Card>
          <div className="m-place"><MapPin size={18} />{placeText}</div>
          <div className={binsOn ? 'm-grid2' : undefined} style={{ marginTop: 8 }}>
            <Field label="仓库">
              <select className="m-input" value={loc.warehouse_id} onChange={(e) => setLocation(Number(e.target.value), defaultBin(Number(e.target.value)))}>
                {scopeWarehouses.map((w) => <option key={w} value={w}>{whName(w)}</option>)}
              </select>
            </Field>
            {binsOn && (
              <Field label="库位">
                <select className="m-input" value={loc.bin_id} onChange={(e) => setLocation(loc.warehouse_id, Number(e.target.value))}>
                  {!scopeBinIds.length && <option value={0}>不分库位</option>}
                  {binsOf(loc.warehouse_id).map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
                </select>
              </Field>
            )}
          </div>
          {binsOn && <div className="m-muted m-small" style={{ marginTop: 4 }}>扫库位码可直接切换库位</div>}
        </Card>
      )}

      {canScan && (
        <>
          <ScanInput onCode={onCode} label="扫码盘点" placeholder={binsOn ? '序列号、物料编码或库位码' : '序列号或物料编码'} continuous />
          <button className="m-btn block" onClick={() => setQtySheet({ product: null, quantity: '' })}>录入数量（配件、辅材）</button>
        </>
      )}
      {hint && <div className={`m-banner m-hint ${hint.tone}`} role="status">{hint.text}</div>}

      {view.status !== 'DRAFT' && (
        <Card title="进度" count={progress ? '' : '加载中…'}>
          <div className="m-stats">
            <div className="m-stat"><b>{progress?.counted ?? '—'}</b>已盘</div>
            <button type="button" className={`m-stat ${progress?.uncounted ? 'warn' : ''}`} onClick={() => setShowUncounted(true)}><b>{progress?.uncounted ?? '—'}</b>未盘 ›</button>
            <div className={`m-stat ${progress?.diffs ? 'bad' : ''}`}><b>{progress?.diffs ?? '—'}</b>差异</div>
          </div>
          {breakdown && <div className="m-muted m-small" style={{ marginTop: 6 }}>差异：{breakdown}</div>}
          {binsOn && myAssignment?.bin_ids?.length > 0 && <div className="m-muted m-small">未盘只统计你负责的库位</div>}
        </Card>
      )}

      {unknowns.length > 0 && (
        <Card title="未知序列号待补登" count={unknowns.length}>
          <div className="m-muted m-small">系统中没有这些序列号，请选型号、拍铭牌照片，复核时按盘盈处理。</div>
          <div className="m-list">
            {unknowns.map((u: any) => (
              <Item key={u.id} onClick={() => setUnknownScan(u)} title={<span className="m-mono">{u.serial_number}</span>} sub={`${u.warehouse_name ?? ''}${u.bin_code ? ` / ${u.bin_code}` : ''} · ${shortTime(u.scanned_at)}`} right={<span className="m-pill bad">补登</span>} />
            ))}
          </div>
        </Card>
      )}

      {(queue.length > 0 || progress?.recent?.length > 0) && (
        <Card title="最近扫码">
          <div className="m-list m-scan-list">
            {[...queue].reverse().map((q) => (
              <div className="m-item" key={q.client_scan_id}>
                <div className="m-grow">
                  <div className="m-mono m-ellipsis">{q.label}</div>
                  <div className="m-muted m-small">{q.place} · {shortTime(q.scanned_at)}</div>
                </div>
                <span className="m-pill">待上传</span>
              </div>
            ))}
            {(progress?.recent ?? []).map((r: any) => {
              const f = FEEDBACK[r.feedback] ?? { label: r.feedback, tone: 'info' as Tone };
              return (
                <div className={`m-item ${r.superseded ? 'done' : ''}`} key={r.id}>
                  <div className="m-grow">
                    <div className="m-mono m-ellipsis">{r.serial_number ?? `${r.product_name ?? ''} × ${r.quantity}`}</div>
                    <div className="m-muted m-small">{r.serial_number && r.product_name ? `${r.product_name} · ` : ''}{r.warehouse_name}{r.bin_code ? ` / ${r.bin_code}` : ''} · {shortTime(r.scanned_at)}{r.superseded && r.feedback !== 'DUPLICATE' ? ' · 已被重录' : ''}</div>
                  </div>
                  <span className={pill(f.tone)}>{f.label}</span>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* 录入数量 */}
      <Sheet open={Boolean(qtySheet)} title="录入数量" onClose={() => setQtySheet(null)}>
        {qtySheet && (
          <>
            <div className="m-muted">记在：{placeText}</div>
            <Field label="物料">
              <ProductSelect products={quantityProducts} value={qtySheet.product} onChange={(p) => setQtySheet({ ...qtySheet, product: p })} placeholder="搜索按数量管理的物料" />
            </Field>
            <Field label={`实盘数量${qtySheet.product?.unit ? `（${qtySheet.product.unit}）` : ''}`}>
              <input className="m-input" inputMode="decimal" value={qtySheet.quantity} onChange={(e) => setQtySheet({ ...qtySheet, quantity: e.target.value })} placeholder="数一数，填实际数量" autoFocus />
            </Field>
            <div className="m-muted m-small">同一{binsOn ? '库位' : '仓库'}同一物料重复录入，以最后一次为准。</div>
            <button className="m-btn primary block" onClick={saveQuantity}>记录</button>
          </>
        )}
      </Sheet>

      <UnknownSheet stocktakeId={id} scan={unknownScan} products={products} onClose={() => setUnknownScan(null)} onDone={async () => {
        setUnknownScan(null);
        const p = await http<any>(`/stocktakes/${id}/progress`).catch(() => null);
        if (p) applyProgress(p);
      }} />

      {/* 未盘清单 */}
      <Sheet open={showUncounted} title={`未盘 ${progress?.uncounted ?? 0} 项`} onClose={() => setShowUncounted(false)}>
        <UncountedList list={progress?.uncounted_list ?? []} total={progress?.uncounted ?? 0} />
      </Sheet>

      {/* 提交时还有未盘 */}
      <Sheet open={Boolean(needConfirm)} title="还有未盘到的" onClose={() => setNeedConfirm(null)}>
        {needConfirm && (
          <>
            <div className="m-banner bad">{needConfirm.message}</div>
            <UncountedList list={needConfirm.uncounted_list ?? []} total={needConfirm.uncounted ?? 0} />
            <div className="m-actions">
              <button className="m-btn" onClick={() => setNeedConfirm(null)}>继续盘点</button>
              <button className="m-btn danger" disabled={busy} onClick={() => void submit(true)}>确认提交（计为差异）</button>
            </div>
          </>
        )}
      </Sheet>
    </Page>
  );
}

function UncountedList({ list, total }: { list: any[]; total: number }) {
  if (list.length === 0) return <Empty>都盘到了</Empty>;
  return (
    <div className="m-list m-scan-list">
      {list.map((u, i) => (
        <div className="m-item" key={i}>
          <div className="m-grow">
            <div className={u.serial_number ? 'm-mono' : ''}>{u.serial_number ?? u.product_name}</div>
            <div className="m-muted m-small">{u.serial_number ? `${u.product_name} · ` : `账存 ${u.book_quantity} · `}{u.warehouse_name}{u.bin_code ? ` / ${u.bin_code}` : ''}</div>
          </div>
        </div>
      ))}
      {total > list.length && <div className="m-muted m-small">只显示前 {list.length} 项</div>}
    </div>
  );
}

/** 未知序列号：选型号、拍照（照片挂在盘点单上，第一张关联到这条扫码） */
function UnknownSheet({ stocktakeId, scan, products, onClose, onDone }: { stocktakeId: number; scan: any; products: ProductLite[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { toast } = useApp();
  const [product, setProduct] = useState<ProductLite | null>(null);
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef(new Map<File, number>());
  useEffect(() => {
    setProduct(null);
    setPhotos([]);
    uploaded.current = new Map();
  }, [scan]);
  const serialProducts = useMemo(() => products.filter((p) => p.track_mode === 'SERIAL'), [products]);

  const save = async () => {
    if (!product) return toast('请选择型号');
    setBusy(true);
    try {
      for (const f of photos) {
        if (!uploaded.current.has(f)) uploaded.current.set(f, (await uploadAttachment('STOCKTAKE', stocktakeId, 'SITE_PHOTO', f)).id);
      }
      const photoId = photos.map((f) => uploaded.current.get(f)).find((x) => x != null);
      await http(`/stocktakes/${stocktakeId}/scans/${scan.id}`, { method: 'PUT', body: { product_id: product.id, photo_attachment_id: photoId } });
      toast('已补登');
      await onDone();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={Boolean(scan)} title="补登未知序列号" onClose={onClose}>
      {scan && (
        <>
          <div><span className="m-muted">序列号 </span><span className="m-mono m-strong">{scan.serial_number}</span></div>
          <Field label="型号（必选）"><ProductSelect products={serialProducts} value={product} onChange={setProduct} /></Field>
          <Field label="铭牌 / 外观照片"><PhotoPicker files={photos} onChange={setPhotos} max={2} /></Field>
          <button className="m-btn primary block" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
        </>
      )}
    </Sheet>
  );
}
