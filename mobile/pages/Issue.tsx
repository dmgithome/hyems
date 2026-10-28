// 维修领用：默认终端客户的现场备件仓；扫配件序列号或选数量物料；每个序列号配件可登记旧件（序列号、去向）。
// 领用单详情：退料（未使用的退回原仓库）、旧件交回（入维修区）。填写内容存本机草稿，断网不丢。
import React, { useEffect, useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { ISSUE_STATUS_LABELS, OLD_PART_DISPOSAL_LABELS, type OldPartDisposal } from '../../shared/domain/inventory';
import { go, http, loadProducts, productByCode, shortTime, shouldRenewRequestId, useDraft, useRequestId, type ProductLite } from '../lib';
import { Card, Empty, Field, Item, Page, ProductSelect, Sheet, useApp } from '../ui';
import { ScanField, ScanInput } from './Scan';

const DISPOSALS = Object.entries(OLD_PART_DISPOSAL_LABELS) as Array<[OldPartDisposal, string]>;
const STATUS_TONE: Record<string, string> = { ISSUED: 'warn', PARTIAL_RETURNED: 'warn', RETURNED: 'ok', REVERSED: '' };
const fmt = (n: number) => String(Math.round(Number(n) * 1000) / 1000);
const left = (l: any) => Number(l.quantity) - Number(l.returned_quantity);
const oldPartPending = (l: any) => l.old_part_disposal && l.old_part_disposal !== 'NONE' && !l.old_part_received_at;

interface SerialLine { serial_number: string; old_part_sn: string; old_part_disposal: OldPartDisposal }
interface QtyLine { product_id: number; name: string; unit: string | null; quantity: string }

// ==========================================================
// 我的领用
// ==========================================================
export function IssueListPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any[]>('/material-issues?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="我的领用">
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>还没有领用记录</Empty> : rows && (
        <Card>
          <div className="m-list">
            {rows.map((i) => {
              const pending = i.lines.filter(oldPartPending).length;
              return (
                <Item
                  key={i.id}
                  href={`#/issue/${i.id}`}
                  title={<>{i.issue_no} {pending > 0 && <span className="m-pill warn">旧件待交回 {pending}</span>}</>}
                  sub={`${i.repair_ticket ? `维修 ${i.repair_ticket.ticket_no}` : i.purpose_text ?? ''} · ${i.warehouse_name} · ${i.lines.map((l: any) => l.serial_number ?? `${l.model_name}×${fmt(l.quantity)}`).join('、')}`}
                  right={<span className={`m-pill ${STATUS_TONE[i.status] ?? ''}`}>{ISSUE_STATUS_LABELS[i.status] ?? i.status}</span>}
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
// 新建领用（维修领用 / 其他领用）
// ==========================================================
export function IssueNewPage({ repairId }: { repairId: number | null }) {
  const { toast } = useApp();
  const [ticket, setTicket] = useState<any>(null);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [draft, setDraft, clearDraft] = useDraft(`issue-new:${repairId ?? 'other'}`, { warehouse_id: 0, purpose_text: '', serials: [] as SerialLine[], qty: [] as QtyLine[] });
  const [hint, setHint] = useState<{ tone: string; text: string } | null>(null);
  const [qtySheet, setQtySheet] = useState<{ product: ProductLite | null; quantity: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    if (repairId) http<any>(`/repairs/${repairId}`).then(setTicket).catch(() => undefined);
    http<any[]>('/warehouses').then((rows) => setWarehouses(rows.filter((w) => w.counts_available))).catch((e) => toast(e.message));
    http<any>(`/material-issues/default-warehouse${repairId ? `?repair_ticket_id=${repairId}` : ''}`)
      .then((w) => setDraft((d) => (d.warehouse_id ? d : { ...d, warehouse_id: Number(w.id) })))
      .catch(() => undefined);
    loadProducts().then(setProducts).catch(() => undefined);
  }, [repairId]);

  const quantityProducts = useMemo(() => products.filter((p) => p.track_mode === 'QUANTITY'), [products]);
  const warehouseName = warehouses.find((w) => w.id === draft.warehouse_id)?.name;

  const onCode = (text: string) => {
    const parsed = parseScanText(text);
    const value = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim();
    if (!value) return;
    if (parsed.kind === 'RAW') {
      const p = productByCode(products, value);
      if (p && p.track_mode === 'QUANTITY') return setQtySheet({ product: p, quantity: String(draft.qty.find((q) => q.product_id === p.id)?.quantity ?? '1') });
    }
    if (draft.serials.some((s) => s.serial_number.toUpperCase() === value.toUpperCase())) return setHint({ tone: 'info', text: `${value} 已在列表中` });
    setDraft((d) => ({ ...d, serials: [...d.serials, { serial_number: value, old_part_sn: '', old_part_disposal: 'NONE' }] }));
    setHint({ tone: 'ok', text: `已加入 ${value}` });
  };

  const setSerial = (i: number, patch: Partial<SerialLine>) => setDraft((d) => ({ ...d, serials: d.serials.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));

  const saveQty = () => {
    if (!qtySheet?.product) return toast('请选择物料');
    const q = Number(qtySheet.quantity);
    if (!(q > 0)) return toast('数量必须大于 0');
    const p = qtySheet.product;
    setDraft((d) => ({
      ...d,
      qty: d.qty.some((x) => x.product_id === p.id)
        ? d.qty.map((x) => (x.product_id === p.id ? { ...x, quantity: String(q) } : x))
        : [...d.qty, { product_id: p.id, name: p.model_name, unit: p.unit, quantity: String(q) }],
    }));
    setQtySheet(null);
  };

  const submit = async () => {
    if (!draft.warehouse_id) return toast('请选择领用仓库');
    if (!repairId && !draft.purpose_text.trim()) return toast('请填写用途');
    if (draft.serials.length + draft.qty.length === 0) return toast('请扫码或选择要领用的配件');
    const lines = [
      ...draft.serials.map((s) => ({
        serial_number: s.serial_number,
        old_part_disposal: repairId ? s.old_part_disposal : 'NONE',
        old_part_sn: repairId && s.old_part_disposal !== 'NONE' && s.old_part_sn.trim() ? s.old_part_sn.trim() : undefined,
      })),
      ...draft.qty.map((q) => ({ product_id: q.product_id, quantity: Number(q.quantity) })),
    ];
    setBusy(true);
    try {
      const r = await http<any>('/material-issues', {
        method: 'POST', requestId,
        body: repairId
          ? { purpose: 'REPAIR', repair_ticket_id: repairId, warehouse_id: draft.warehouse_id, lines }
          : { purpose: 'OTHER', purpose_text: draft.purpose_text.trim(), warehouse_id: draft.warehouse_id, lines },
      });
      clearDraft();
      reset();
      toast(`已领用 ${r.issue_no}`);
      go(`#/issue/${r.id}`);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(`${e.message}（内容已保留，可修改后重试）`);
    } finally {
      setBusy(false);
    }
  };

  const count = draft.serials.length + draft.qty.reduce((s, q) => s + (Number(q.quantity) || 0), 0);
  return (
    <Page
      title={repairId ? '维修领用' : '领用'}
      actions={<button className="m-btn primary block" disabled={busy || count === 0} onClick={() => void submit()}>{busy ? '提交中…' : `确认领用 ${fmt(count)} 件`}</button>}
    >
      <Card>
        {repairId ? (
          ticket ? (
            <>
              <div className="m-strong">{ticket.ticket_no} · {ticket.product_name}</div>
              <div className="m-muted">序列号 <span className="m-mono">{ticket.device_sn}</span> · {ticket.terminal_customer_name || ticket.customer_name || '—'}</div>
            </>
          ) : <div className="m-muted">维修工单 #{repairId}</div>
        ) : (
          <Field label="用途（必填）"><input className="m-input" value={draft.purpose_text} onChange={(e) => setDraft({ ...draft, purpose_text: e.target.value })} placeholder="如：展会样机配件" /></Field>
        )}
        <Field label="领用仓库">
          <select className="m-input" value={draft.warehouse_id} onChange={(e) => setDraft({ ...draft, warehouse_id: Number(e.target.value) })}>
            {!draft.warehouse_id && <option value={0}>请选择</option>}
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}{w.terminal_customer_name ? `（${w.terminal_customer_name}）` : ''}</option>)}
          </select>
        </Field>
      </Card>

      <ScanInput onCode={onCode} label="扫配件序列号" placeholder="配件序列号或物料编码" continuous />
      <button className="m-btn block" onClick={() => setQtySheet({ product: null, quantity: '1' })}>选择数量物料（螺丝、线缆等）</button>
      {hint && <div className={`m-banner m-hint ${hint.tone}`} role="status">{hint.text}</div>}

      {draft.serials.length > 0 && (
        <Card title="序列号配件" count={draft.serials.length}>
          <div className="m-list">
            {draft.serials.map((s, i) => (
              <div key={s.serial_number} className="m-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div className="m-row">
                  <span className="m-mono m-grow m-strong">{s.serial_number}</span>
                  <button className="m-icon-btn" aria-label="移除" onClick={() => setDraft((d) => ({ ...d, serials: d.serials.filter((_, j) => j !== i) }))}><Trash2 size={16} /></button>
                </div>
                {repairId && (
                  <>
                    <div className="m-muted m-small">换下的旧件</div>
                    <div className="m-chips">
                      {DISPOSALS.map(([code, label]) => (
                        <button type="button" key={code} className={`m-chip ${s.old_part_disposal === code ? 'on' : ''}`} onClick={() => setSerial(i, { old_part_disposal: code })}>{label}</button>
                      ))}
                    </div>
                    {s.old_part_disposal !== 'NONE' && <ScanField value={s.old_part_sn} onChange={(v) => setSerial(i, { old_part_sn: v })} placeholder="旧件序列号（如有）" />}
                  </>
                )}
              </div>
            ))}
          </div>
          {repairId && <div className="m-muted m-small" style={{ marginTop: 6 }}>登记了旧件的，领用后请把旧件交回（入维修区），5 个工作日内未交回会提醒。</div>}
        </Card>
      )}

      {draft.qty.length > 0 && (
        <Card title="数量物料" count={draft.qty.length}>
          <div className="m-list">
            {draft.qty.map((q) => (
              <div key={q.product_id} className="m-item">
                <span className="m-grow">{q.name}</span>
                <input className="m-input" style={{ width: 90 }} inputMode="decimal" value={q.quantity} onChange={(e) => setDraft((d) => ({ ...d, qty: d.qty.map((x) => (x.product_id === q.product_id ? { ...x, quantity: e.target.value } : x)) }))} />
                <span className="m-muted">{q.unit ?? ''}</span>
                <button className="m-icon-btn" aria-label="移除" onClick={() => setDraft((d) => ({ ...d, qty: d.qty.filter((x) => x.product_id !== q.product_id) }))}><Trash2 size={16} /></button>
              </div>
            ))}
          </div>
        </Card>
      )}
      {count === 0 && <Empty>扫配件上的序列号，或选择按数量管理的物料{warehouseName ? `（从 ${warehouseName} 领用）` : ''}</Empty>}

      <Sheet open={Boolean(qtySheet)} title="数量物料" onClose={() => setQtySheet(null)}>
        {qtySheet && (
          <>
            <Field label="物料"><ProductSelect products={quantityProducts} value={qtySheet.product} onChange={(p) => setQtySheet({ ...qtySheet, product: p })} placeholder="搜索按数量管理的物料" /></Field>
            <Field label={`数量${qtySheet.product?.unit ? `（${qtySheet.product.unit}）` : ''}`}>
              <input className="m-input" inputMode="decimal" value={qtySheet.quantity} onChange={(e) => setQtySheet({ ...qtySheet, quantity: e.target.value })} />
            </Field>
            <button className="m-btn primary block" onClick={saveQty}>加入</button>
          </>
        )}
      </Sheet>
    </Page>
  );
}

// ==========================================================
// 领用单详情：退料、旧件交回
// ==========================================================
export function IssuePage({ id }: { id: number }) {
  const { toast } = useApp();
  const [i, setI] = useState<any>(null);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState<'return' | 'old' | null>(null);
  const [form, setForm] = useState<Record<number, { on: boolean; value: string }>>({});
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const load = async () => {
    try {
      setI(await http<any>(`/material-issues/${id}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <Page title="领用单"><div className="m-banner bad">{error}</div></Page>;
  if (!i) return <Page title="领用单"><Empty>加载中…</Empty></Page>;

  const returnable: any[] = i.status === 'REVERSED' ? [] : i.lines.filter((l: any) => left(l) > 0);
  const oldPending: any[] = i.lines.filter(oldPartPending);

  const openSheet = (kind: 'return' | 'old') => {
    const rows = kind === 'return' ? returnable : oldPending;
    setForm(Object.fromEntries(rows.map((l: any) => [l.id, kind === 'return' ? { on: false, value: l.serial_number ? '1' : fmt(left(l)) } : { on: true, value: l.old_part_sn ?? '' }])));
    reset();
    setSheet(kind);
  };

  const submit = async () => {
    const rows = sheet === 'return' ? returnable : oldPending;
    const picked = rows.filter((l) => form[l.id]?.on);
    if (picked.length === 0) return toast(sheet === 'return' ? '请选择要退的物料' : '请选择交回的旧件');
    let body: any;
    if (sheet === 'return') {
      for (const l of picked) {
        const q = Number(form[l.id].value);
        if (!l.serial_number && !(q > 0 && q <= left(l))) return toast(`${l.model_name}：退料数量需在 0～${fmt(left(l))} 之间`);
      }
      body = { lines: picked.map((l) => ({ id: l.id, quantity: l.serial_number ? 1 : Number(form[l.id].value) })) };
    } else {
      for (const l of picked) if (l.track_mode === 'SERIAL' && !form[l.id].value.trim()) return toast(`${l.serial_number ?? l.model_name}：请填写旧件序列号`);
      body = { lines: picked.map((l) => ({ id: l.id, old_part_sn: form[l.id].value.trim() || undefined })) };
    }
    setBusy(true);
    try {
      setI(await http<any>(`/material-issues/${id}/${sheet === 'return' ? 'return' : 'old-parts'}`, { method: 'POST', requestId, body }));
      reset();
      toast(sheet === 'return' ? '已退料' : '旧件已交回维修区');
      setSheet(null);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={i.issue_no}>
      <Card>
        <div className="m-row between">
          <div className="m-strong">{i.repair_ticket ? '维修领用' : '领用'} · {i.warehouse_name}</div>
          <span className={`m-pill ${STATUS_TONE[i.status] ?? ''}`}>{ISSUE_STATUS_LABELS[i.status] ?? i.status}</span>
        </div>
        {i.repair_ticket
          ? <a className="m-muted" href={`#/repair/${i.repair_ticket.id}`}>工单 {i.repair_ticket.ticket_no} · {i.repair_ticket.terminal_customer_name ?? ''} ›</a>
          : <div className="m-muted">用途：{i.purpose_text}</div>}
        <div className="m-muted m-small">{i.created_by_name} · {shortTime(i.created_at)}{i.out_doc ? ` · 出库单 ${i.out_doc.doc_no}${i.out_doc.reversed ? '（已冲红）' : ''}` : ''}</div>
      </Card>

      {oldPending.length > 0 && <div className="m-banner">有 {oldPending.length} 件旧件待交回，交回后入维修区。</div>}

      <Card title="明细" count={i.lines.length}>
        <div className="m-list">
          {i.lines.map((l: any) => (
            <div key={l.id} className="m-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2 }}>
              <div className="m-row between">
                <span className={l.serial_number ? 'm-mono m-strong' : 'm-strong'}>{l.serial_number ?? `${l.model_name} × ${fmt(l.quantity)}`}</span>
                {Number(l.returned_quantity) > 0 && <span className="m-pill">已退 {fmt(l.returned_quantity)}</span>}
              </div>
              {l.serial_number && <div className="m-muted m-small">{l.model_name}</div>}
              {l.old_part_disposal && l.old_part_disposal !== 'NONE' && (
                <div className="m-row m-small">
                  <span className="m-muted">旧件{l.old_part_sn ? ` ${l.old_part_sn}` : ''} · {OLD_PART_DISPOSAL_LABELS[l.old_part_disposal as OldPartDisposal] ?? l.old_part_disposal}</span>
                  <span className={`m-pill ${l.old_part_received_at ? 'ok' : 'warn'}`}>{l.old_part_received_at ? `已交回 ${shortTime(l.old_part_received_at)}` : '待交回'}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      <div className="m-actions">
        {returnable.length > 0 && <button className="m-btn" onClick={() => openSheet('return')}>退料</button>}
        {oldPending.length > 0 && <button className="m-btn primary" onClick={() => openSheet('old')}>旧件交回</button>}
      </div>

      <Sheet open={sheet !== null} title={sheet === 'return' ? '退料（未使用的退回原仓库）' : '旧件交回'} onClose={() => setSheet(null)}>
        <div className="m-list">
          {(sheet === 'return' ? returnable : oldPending).map((l: any) => {
            const f = form[l.id] ?? { on: false, value: '' };
            const set = (patch: Partial<typeof f>) => setForm((x) => ({ ...x, [l.id]: { ...f, ...patch } }));
            return (
              <div key={l.id} className="m-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <label className="m-check">
                  <input type="checkbox" checked={f.on} onChange={(e) => set({ on: e.target.checked })} />
                  <span className="m-grow">
                    <span className={l.serial_number ? 'm-mono' : ''}>{l.serial_number ?? l.model_name}</span>
                    <span className="m-muted m-small" style={{ display: 'block' }}>
                      {sheet === 'return' ? (l.serial_number ? l.model_name : `可退 ${fmt(left(l))}`) : `${OLD_PART_DISPOSAL_LABELS[l.old_part_disposal as OldPartDisposal] ?? ''}${l.serial_number ? ` · 换上 ${l.model_name}` : ''}`}
                    </span>
                  </span>
                </label>
                {f.on && sheet === 'return' && !l.serial_number && (
                  <Field label="退料数量"><input className="m-input" inputMode="decimal" value={f.value} onChange={(e) => set({ value: e.target.value })} /></Field>
                )}
                {f.on && sheet === 'old' && (
                  l.track_mode === 'SERIAL'
                    ? <ScanField value={f.value} onChange={(v) => set({ value: v })} placeholder="旧件序列号（必填）" />
                    : <div className="m-muted m-small">按数量交回 {fmt(l.quantity)}</div>
                )}
              </div>
            );
          })}
        </div>
        <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : sheet === 'return' ? '确认退料' : '确认交回'}</button>
      </Sheet>
    </Page>
  );
}
