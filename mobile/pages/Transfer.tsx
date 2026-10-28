// 调拨签收：待我签收的调拨；逐台扫码或勾选签收、数量物料填签收 / 拒收数（拒收写原因），可选放入库位；
// 目标负责人不在时转交他人签收；超过 7 天未签收库管负责人可代签（原因必填）。勾选内容存本机草稿，断网不丢。
import React, { useEffect, useState } from 'react';
import { CheckSquare } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { TRANSFER_STATUS_LABELS, type TransferStatus } from '../../shared/domain/inventory';
import { go, http, shortTime, shouldRenewRequestId, useDraft, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, Sheet, UserSelect, useApp } from '../ui';
import { ScanInput } from './Scan';

const STATUS_TONE: Record<string, string> = { IN_TRANSIT: 'warn', PARTIAL: 'warn', RECEIVED: 'ok', REJECTED: 'bad', CANCELLED: '' };
const statusLabel = (s: string) => TRANSFER_STATUS_LABELS[s as TransferStatus] ?? s;
const remainingOf = (l: any) => Number(l.quantity) - Number(l.received_quantity) - Number(l.rejected_quantity);
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

export function TransferListPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any[]>('/transfers?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="调拨签收">
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>没有待你签收的调拨</Empty> : rows && (
        <Card>
          <div className="m-list">
            {rows.map((t) => (
              <Item
                key={t.id}
                href={`#/transfer/receive/${t.id}`}
                title={`${t.from_warehouse_name} → ${t.to_warehouse_name}`}
                sub={`${t.transfer_no} · ${t.lines.length} 行 · ${t.lines.reduce((s: number, l: any) => s + remainingOf(l), 0)} 件待签${t.eta ? ` · 预计 ${t.eta}` : ''}`}
                right={<span className={`m-pill ${STATUS_TONE[t.status] ?? ''}`}>{statusLabel(t.status)}</span>}
              />
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}

interface Mark { received: string; rejected: string; reason: string }

export function TransferReceivePage({ id }: { id: number }) {
  const { toast } = useApp();
  const [t, setT] = useState<any>(null);
  const [error, setError] = useState('');
  const [bins, setBins] = useState<Array<{ id: number; code: string; status: string }>>([]);
  const [draft, setDraft, clearDraft] = useDraft(`transfer-receive:${id}`, { marks: {} as Record<string, Mark>, bin_id: 0, proxy_reason: '' });
  const [hint, setHint] = useState<{ tone: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reassign, setReassign] = useState(false);
  const [to, setTo] = useState<{ id: number; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const { requestId, reset } = useRequestId();

  const load = async () => {
    try {
      const v = await http<any>(`/transfers/${id}`);
      setT(v);
      const w = await http<any>(`/warehouses/${v.to_warehouse_id}`).catch(() => null);
      setBins((w?.bins ?? []).filter((b: any) => b.status !== 'DISABLED'));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <Page title="调拨签收"><div className="m-banner bad">{error}</div></Page>;
  if (!t) return <Page title="调拨签收"><Empty>加载中…</Empty></Page>;

  const open = ['IN_TRANSIT', 'PARTIAL'].includes(t.status);
  const proxy = !t.can_receive && t.can_proxy_receive;
  const canAct = open && (t.can_receive || t.can_proxy_receive);
  const openLines: any[] = t.lines.filter((l: any) => remainingOf(l) > 0);
  const doneLines: any[] = t.lines.filter((l: any) => remainingOf(l) <= 0);
  const serialLines = openLines.filter((l) => l.serial_number);
  const qtyLines = openLines.filter((l) => !l.serial_number);
  // 序列号默认未勾选（扫码或点选）；数量默认全部签收
  const markOf = (l: any): Mark => draft.marks[l.id] ?? (l.serial_number ? { received: '0', rejected: '0', reason: '' } : { received: fmt(remainingOf(l)), rejected: '0', reason: '' });
  const setMark = (l: any, patch: Partial<Mark>) => setDraft((d) => ({ ...d, marks: { ...d.marks, [l.id]: { ...(d.marks[l.id] ?? markOf(l)), ...patch } } }));

  const onCode = (text: string) => {
    const parsed = parseScanText(text);
    const sn = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim().toUpperCase();
    if (!sn) return;
    const line = t.lines.find((l: any) => String(l.serial_number ?? '').toUpperCase() === sn);
    if (!line) {
      navigator.vibrate?.([80, 60, 80]);
      return setHint({ tone: 'bad', text: `${sn} 不在本调拨单中` });
    }
    if (remainingOf(line) <= 0) return setHint({ tone: 'info', text: `${line.serial_number} 之前已${Number(line.received_quantity) > 0 ? '签收' : '拒收'}` });
    if (markOf(line).received === '1') return setHint({ tone: 'info', text: `${line.serial_number} 已勾选` });
    setMark(line, { received: '1', rejected: '0', reason: '' });
    setHint({ tone: 'ok', text: `${line.serial_number} 已勾选签收` });
  };

  const tickAll = () => setDraft((d) => {
    const marks = { ...d.marks };
    for (const l of openLines) marks[l.id] = { received: l.serial_number ? '1' : fmt(remainingOf(l)), rejected: '0', reason: '' };
    return { ...d, marks };
  });

  const payload = openLines.map((l) => {
    const m = markOf(l);
    return { line: l, id: l.id, received: Number(m.received) || 0, rejected: Number(m.rejected) || 0, reason: m.reason.trim() };
  }).filter((x) => x.received > 0 || x.rejected > 0);
  const receivedCount = payload.reduce((s, x) => s + x.received, 0);
  const rejectedCount = payload.reduce((s, x) => s + x.rejected, 0);
  const leftCount = openLines.reduce((s, l) => s + remainingOf(l), 0) - receivedCount - rejectedCount;

  const submit = async () => {
    if (payload.length === 0) return toast('请扫码或勾选要签收的物料');
    for (const x of payload) {
      const name = x.line.serial_number || x.line.model_name;
      if (x.received < 0 || x.rejected < 0) return toast(`${name}：数量不能为负`);
      if (x.received + x.rejected > remainingOf(x.line)) return toast(`${name}：签收与拒收合计不能超过待签 ${fmt(remainingOf(x.line))}`);
      if (x.rejected > 0 && !x.reason) return toast(`${name}：请填写拒收原因`);
    }
    if (proxy && !draft.proxy_reason.trim()) return toast('代签请填写原因');
    setBusy(true);
    try {
      const r = await http<any>(`/transfers/${id}/receive`, {
        method: 'POST', requestId,
        body: {
          lines: payload.map((x) => ({ id: x.id, received: x.received, rejected: x.rejected, reason: x.reason || undefined, to_bin_id: draft.bin_id || undefined })),
          proxy_reason: proxy ? draft.proxy_reason.trim() : undefined,
        },
      });
      clearDraft();
      reset();
      setT(r);
      setHint(null);
      toast(r.status === 'RECEIVED' ? '已全部签收' : r.status === 'REJECTED' ? '已拒收，物料退回源仓库' : `已签收 ${receivedCount} 件，其余仍在途`);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(`${e.message}${e.status === 0 ? '（勾选已保留，可重试）' : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const doReassign = async () => {
    if (!to) return toast('请选择转交给谁');
    if (!reason.trim()) return toast('请填写转交原因');
    setBusy(true);
    try {
      await http(`/transfers/${id}/reassign-receiver`, { method: 'POST', body: { to_user_id: to.id, reason: reason.trim() } });
      toast(`已转交给 ${to.name} 签收`);
      setReassign(false);
      setTo(null);
      setReason('');
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title={`签收 ${t.transfer_no}`}
      actions={canAct && openLines.length > 0 ? (
        <button className="m-btn primary block" disabled={busy || payload.length === 0} onClick={() => void submit()}>
          {busy ? '提交中…' : `${proxy ? '代签' : '确认签收'} ${fmt(receivedCount)} 件${rejectedCount ? `、拒收 ${fmt(rejectedCount)} 件` : ''}`}
        </button>
      ) : undefined}
    >
      <Card>
        <div className="m-row between">
          <div className="m-strong">{t.from_warehouse_name} → {t.to_warehouse_name}</div>
          <span className={`m-pill ${STATUS_TONE[t.status] ?? ''}`}>{statusLabel(t.status)}</span>
        </div>
        <div className="m-muted">{t.reason}</div>
        <div className="m-muted m-small">
          {t.created_by_name} 发起{t.sent_at ? ` · ${shortTime(t.sent_at)} 发出` : ''}{t.eta ? ` · 预计 ${t.eta} 到` : ''} · 签收人 {(t.receiver_names ?? []).join('、') || '—'}
        </div>
        {t.can_reassign && open && <button className="m-btn sm" style={{ marginTop: 8 }} onClick={() => setReassign(true)}>转交签收</button>}
      </Card>

      {open && !canAct && <div className="m-banner">只有签收人（{(t.receiver_names ?? []).join('、')}）可以签收。</div>}
      {proxy && <div className="m-banner">已超过 7 天未签收，你可以代为签收（原因必填）。</div>}

      {canAct && openLines.length > 0 && (
        <>
          <ScanInput onCode={onCode} label="扫码签收" placeholder="序列号" continuous />
          {hint && <div className={`m-banner m-hint ${hint.tone}`} role="status">{hint.text}</div>}
          <Card>
            <div className="m-row between">
              <span className="m-muted">本次签收 {fmt(receivedCount)}、拒收 {fmt(rejectedCount)}{leftCount > 0 ? `，${fmt(leftCount)} 件未处理（仍在途）` : ''}</span>
              <button className="m-btn sm" onClick={tickAll}><CheckSquare size={14} />全部签收</button>
            </div>
            {bins.length > 0 && (
              <Field label="放入库位（可选）">
                <select className="m-input" value={draft.bin_id} onChange={(e) => setDraft({ ...draft, bin_id: Number(e.target.value) })}>
                  <option value={0}>不指定</option>
                  {bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
                </select>
              </Field>
            )}
            {proxy && (
              <Field label="代签原因（必填）">
                <input className="m-input" value={draft.proxy_reason} onChange={(e) => setDraft({ ...draft, proxy_reason: e.target.value })} placeholder="如：负责人休假，现场已收到" />
              </Field>
            )}
          </Card>
        </>
      )}

      {serialLines.length > 0 && (
        <Card title="逐台签收" count={`${serialLines.filter((l) => markOf(l).received === '1').length}/${serialLines.length}`}>
          <div className="m-list">
            {serialLines.map((l) => {
              const m = markOf(l);
              const state = m.received === '1' ? 'RECEIVE' : m.rejected === '1' ? 'REJECT' : '';
              return (
                <div key={l.id} className="m-item" style={{ flexWrap: 'wrap' }}>
                  <label className="m-check m-grow">
                    <input type="checkbox" disabled={!canAct} checked={state === 'RECEIVE'} onChange={(e) => setMark(l, { received: e.target.checked ? '1' : '0', rejected: '0' })} />
                    <span className="m-grow" style={{ minWidth: 0 }}>
                      <span className="m-mono">{l.serial_number}</span>
                      <span className="m-muted m-small" style={{ display: 'block' }}>{l.model_name}</span>
                    </span>
                  </label>
                  {canAct && (
                    <button type="button" className={`m-btn sm ${state === 'REJECT' ? 'danger' : ''}`} onClick={() => setMark(l, state === 'REJECT' ? { rejected: '0' } : { rejected: '1', received: '0' })}>
                      {state === 'REJECT' ? '取消拒收' : '拒收'}
                    </button>
                  )}
                  {state === 'REJECT' && (
                    <input className="m-input" style={{ flexBasis: '100%' }} value={m.reason} onChange={(e) => setMark(l, { reason: e.target.value })} placeholder="拒收原因（必填），如：外壳破损" />
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {qtyLines.length > 0 && (
        <Card title="按数量签收">
          <div className="m-list">
            {qtyLines.map((l) => {
              const m = markOf(l);
              return (
                <div key={l.id} className="m-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <div className="m-strong">{l.model_name}</div>
                  <div className="m-muted m-small">发出 {fmt(Number(l.quantity))} · 已签 {fmt(Number(l.received_quantity))} · 已拒 {fmt(Number(l.rejected_quantity))} · 待签 {fmt(remainingOf(l))}</div>
                  <div className="m-grid2">
                    <Field label="签收"><input className="m-input" inputMode="decimal" disabled={!canAct} value={m.received} onChange={(e) => setMark(l, { received: e.target.value })} /></Field>
                    <Field label="拒收"><input className="m-input" inputMode="decimal" disabled={!canAct} value={m.rejected} onChange={(e) => setMark(l, { rejected: e.target.value })} /></Field>
                  </div>
                  {(Number(m.rejected) > 0 || Number(m.received) + Number(m.rejected) < remainingOf(l)) && (
                    <input className="m-input" value={m.reason} onChange={(e) => setMark(l, { reason: e.target.value })} placeholder={Number(m.rejected) > 0 ? '拒收原因（必填）' : '差异说明（少收时填写）'} />
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {doneLines.length > 0 && (
        <Card title="已处理" count={doneLines.length}>
          <div className="m-list m-scan-list">
            {doneLines.map((l) => (
              <div key={l.id} className="m-item">
                <div className="m-grow">
                  <div className={l.serial_number ? 'm-mono' : ''}>{l.serial_number ?? `${l.model_name} × ${fmt(Number(l.quantity))}`}</div>
                  <div className="m-muted m-small">{l.serial_number ? l.model_name : ''}{l.diff_reason ? ` 原因：${l.diff_reason}` : ''}</div>
                </div>
                <span className={`m-pill ${Number(l.rejected_quantity) > 0 ? 'bad' : 'ok'}`}>
                  {Number(l.rejected_quantity) > 0 ? `拒收 ${fmt(Number(l.rejected_quantity))}` : '已签收'}{l.serial_number || Number(l.rejected_quantity) === 0 ? '' : ` · 签 ${fmt(Number(l.received_quantity))}`}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {!open && <button className="m-btn block" onClick={() => go('#/transfer')}>返回待签收列表</button>}

      <Sheet open={reassign} title="转交签收" onClose={() => setReassign(false)}>
        <Field label="转交给"><UserSelect value={to} onChange={setTo} /></Field>
        <Field label="原因（必填）"><input className="m-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：本周出差，由同事代收" /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => void doReassign()}>确认转交</button>
      </Sheet>
    </Page>
  );
}
