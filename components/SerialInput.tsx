import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ScanLine, Trash2, X, XCircle } from 'lucide-react';
import { api } from '../services/api';
import {
  parseSerialEntry,
  serialPlaceText,
  serialStatusLabel,
  SERIAL_LOOKUP_MAX,
  type SerialLookupContext,
  type SerialLookupRow,
} from '../shared/domain/serialEntry';

// --------------------------------------------
// 序列号录入框（WP4）：粘贴多行 / 逗号 / 空格；USB 扫码枪（快速输入后回车，系统打印的设备二维码网址自动取出 SN）；
// 去重；实时查询每个 SN 的物料、状态、位置，并按场景（入库、出库、调拨、退货…）当场标红；可删一个或全部清空。
// value / onChange 只含可用的 SN；onValidityChange 报告有问题、查询中的个数，表单据此拦住提交。
// 单个模式（single）用于退货、报修：输入或扫一个 SN，查到后 onResolved 带出设备信息。
// --------------------------------------------

export interface SerialEntryState {
  total: number;
  valid: number;
  invalid: number;
  pending: number;
}

interface Entry {
  sn: string;
  raw: string;
  /** pending：待查询；done：已查询；unchecked：查询失败（网络、权限），提交时由服务端校验 */
  state: 'pending' | 'done' | 'unchecked';
  row?: SerialLookupRow;
  error?: string;
}

export interface SerialInputProps {
  /** 可用的 SN（受控）；父组件清空或追加时录入框同步 */
  value: string[];
  onChange: (serials: string[], rows: SerialLookupRow[]) => void;
  /** 查询场景：入库 in、出库 out、调拨 / 报废 stock、退货 returned、任意 any；可限定物料、仓库、合同 */
  context: SerialLookupContext;
  /** 只录一个 SN */
  single?: boolean;
  /** 最多可用个数（如明细剩余数量）；超出的标为“超出剩余数量” */
  max?: number | null;
  onValidityChange?: (state: SerialEntryState) => void;
  /** 单个模式：查到（或清空）当前 SN 时回调，用于带出客户、医院等 */
  onResolved?: (row: SerialLookupRow | null) => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** 汇总行右侧的额外按钮（如“从库存中选”） */
  actions?: React.ReactNode;
  /** 列表最大高度（px） */
  listHeight?: number;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const ctxKeyOf = (c: SerialLookupContext) =>
  JSON.stringify([c.mode, c.product_id ?? null, c.warehouse_id ?? null, c.contract_id ?? null, Boolean(c.allow_reserved)]);

/** 判断一个录入项：可用 / 有问题 / 查询中 */
const entryStatus = (e: Entry): 'ok' | 'bad' | 'pending' =>
  e.state === 'pending' ? 'pending' : e.state === 'unchecked' ? 'ok' : e.row?.verdict.ok ? 'ok' : 'bad';

export const SerialInput: React.FC<SerialInputProps> = ({
  value, onChange, context, single, max, onValidityChange, onResolved, placeholder, disabled, autoFocus, actions, listHeight = 240,
}) => {
  const [entries, setEntries] = useState<Entry[]>(() => value.map((sn) => ({ sn, raw: sn, state: 'pending' as const })));
  const [text, setText] = useState(single ? value[0] ?? '' : '');
  const [message, setMessage] = useState<string | null>(null);
  const lastEmitted = useRef<string[]>(value);
  const ctxKey = ctxKeyOf(context);
  const ctxRef = useRef(context);
  ctxRef.current = context;
  const ctxKeyRef = useRef(ctxKey);
  /** 正在查询的 SN → 查询时的场景 */
  const inflight = useRef(new Map<string, string>());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onValidityRef = useRef(onValidityChange);
  onValidityRef.current = onValidityChange;
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;

  // 场景变化（换了物料、仓库、合同）：全部重新查询
  useEffect(() => {
    if (ctxKeyRef.current === ctxKey) return;
    ctxKeyRef.current = ctxKey;
    inflight.current.clear();
    setEntries((prev) => prev.map((e) => ({ ...e, state: 'pending', row: undefined, error: undefined })));
  }, [ctxKey]);

  // 父组件改了 value（清空、从库存中选追加、移除）：同步录入项
  useEffect(() => {
    if (sameList(value, lastEmitted.current)) return;
    const want = new Set(value);
    const emitted = new Set(lastEmitted.current);
    lastEmitted.current = value;
    setEntries((prev) => {
      if (value.length === 0) return [];
      const have = new Set(prev.map((e) => e.sn));
      const kept = prev.filter((e) => !(emitted.has(e.sn) && !want.has(e.sn)));
      const added = value.filter((sn) => !have.has(sn)).map((sn) => ({ sn, raw: sn, state: 'pending' as const }));
      return single ? [...kept, ...added].slice(-1) : [...kept, ...added];
    });
    if (single) setText(value[0] ?? '');
  }, [value, single]);

  // 待查询的项：防抖后批量查询
  useEffect(() => {
    const key = ctxKey;
    const pending = entries.filter((e) => e.state === 'pending' && inflight.current.get(e.sn) !== key).map((e) => e.sn);
    if (pending.length === 0) return;
    const timer = window.setTimeout(() => {
      pending.forEach((sn) => inflight.current.set(sn, key));
      const chunks: string[][] = [];
      for (let i = 0; i < pending.length; i += SERIAL_LOOKUP_MAX) chunks.push(pending.slice(i, i + SERIAL_LOOKUP_MAX));
      Promise.all(chunks.map((c) => api.lookupDevices(c, ctxRef.current)))
        .then((parts) => {
          if (ctxKeyRef.current !== key) return;
          const map = new Map(parts.flatMap((p) => p.results).map((r) => [r.serial_number, r]));
          setEntries((prev) => prev.map((e) => (e.state === 'pending' && map.has(e.sn) ? { ...e, state: 'done', row: map.get(e.sn) } : e)));
        })
        .catch((err: any) => {
          if (ctxKeyRef.current !== key) return;
          const set = new Set(pending);
          setEntries((prev) => prev.map((e) => (e.state === 'pending' && set.has(e.sn) ? { ...e, state: 'unchecked', error: err?.message || '查询失败' } : e)));
        })
        .finally(() => pending.forEach((sn) => inflight.current.get(sn) === key && inflight.current.delete(sn)));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [entries, ctxKey]);

  // 可用列表（超出 max 的不算）、统计
  const { validSerials, validRows, overSet, stats } = useMemo(() => {
    const ok = entries.filter((e) => entryStatus(e) === 'ok');
    const limit = max != null && max >= 0 ? max : Infinity;
    const kept = ok.slice(0, limit);
    const over = new Set(ok.slice(limit).map((e) => e.sn));
    const pending = entries.filter((e) => e.state === 'pending').length;
    return {
      validSerials: kept.map((e) => e.sn),
      validRows: kept.map((e) => e.row).filter(Boolean) as SerialLookupRow[],
      overSet: over,
      stats: { total: entries.length, valid: kept.length, invalid: entries.length - kept.length - pending, pending },
    };
  }, [entries, max]);

  useEffect(() => {
    if (!sameList(validSerials, lastEmitted.current)) {
      lastEmitted.current = validSerials;
      onChangeRef.current(validSerials, validRows);
    }
  }, [validSerials, validRows]);

  const statsKey = `${stats.total}:${stats.valid}:${stats.invalid}:${stats.pending}`;
  useEffect(() => {
    onValidityRef.current?.(stats);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statsKey]);

  // 单个模式：查到后回调
  const singleRow = single ? entries[0]?.row ?? null : null;
  const singleDoneKey = single ? `${entries[0]?.sn ?? ''}:${entries[0]?.state ?? ''}:${ctxKey}` : '';
  useEffect(() => {
    if (!single) return;
    if (entries.length === 0) onResolvedRef.current?.(null);
    else if (entries[0].state === 'done') onResolvedRef.current?.(singleRow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleDoneKey]);

  // ---------------- 录入 ----------------
  const addText = (raw: string) => {
    if (single) {
      const sn = parseSerialEntry(raw).serials[0]?.sn ?? '';
      setText(sn);
      setEntries((prev) => (prev[0]?.sn === sn ? prev : sn ? [{ sn, raw, state: 'pending' }] : []));
      return;
    }
    const { serials, duplicates } = parseSerialEntry(raw, entries.map((e) => e.sn));
    if (serials.length) setEntries((prev) => [...prev, ...serials.map((s) => ({ sn: s.sn, raw: s.raw, state: 'pending' as const }))]);
    setText('');
    if (serials.length || duplicates.length) {
      setMessage(`${serials.length ? `已添加 ${serials.length} 个` : '没有新的序列号'}${duplicates.length ? `，忽略重复 ${duplicates.length} 个（${duplicates.slice(0, 3).join('、')}${duplicates.length > 3 ? '…' : ''}）` : ''}`);
    }
  };

  // 单个模式：停止输入后自动查询
  const singleTimer = useRef<number | null>(null);
  const onSingleType = (v: string) => {
    setText(v);
    if (singleTimer.current) window.clearTimeout(singleTimer.current);
    singleTimer.current = window.setTimeout(() => addText(v), 500);
  };
  useEffect(() => () => { if (singleTimer.current) window.clearTimeout(singleTimer.current); }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // 扫码枪：快速输入后回车（部分扫码枪以 Tab 结尾）
    if (e.key === 'Enter' || (e.key === 'Tab' && text.trim())) {
      e.preventDefault();
      if (singleTimer.current) window.clearTimeout(singleTimer.current);
      addText(text);
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (single || /[\s,，;；]/.test(pasted.trim())) {
      e.preventDefault();
      if (singleTimer.current) window.clearTimeout(singleTimer.current);
      addText(single ? pasted : `${text}${pasted}`);
    }
  };

  const remove = (sn: string) => setEntries((prev) => prev.filter((e) => e.sn !== sn));
  const clearAll = () => {
    setEntries([]);
    setText('');
    setMessage(null);
  };
  const clearBad = () => setEntries((prev) => prev.filter((e) => entryStatus(e) !== 'bad'));

  // ---------------- 显示 ----------------
  const rowInfo = (e: Entry) => {
    const r = e.row;
    if (e.state === 'pending') return { product: '', status: '', place: '', tone: 'pending' as const, text: '查询中…' };
    if (e.state === 'unchecked') return { product: '', status: '', place: '', tone: 'warn' as const, text: `未能实时校验，提交时由系统校验（${e.error}）` };
    if (!r) return { product: '', status: '', place: '', tone: 'pending' as const, text: '' };
    const over = overSet.has(e.sn);
    return {
      product: r.found ? `${r.product_name ?? ''}${r.model_code ? `（${r.model_code}）` : ''}` : '',
      status: r.found ? serialStatusLabel(r) : '',
      place: r.found ? serialPlaceText(r) : '',
      tone: over || !r.verdict.ok ? ('bad' as const) : ('ok' as const),
      text: over ? `超出剩余数量（最多 ${max}）` : r.verdict.ok ? r.verdict.note ?? '' : r.verdict.reason ?? '',
    };
  };

  if (single) {
    const e = entries[0];
    const info = e ? rowInfo(e) : null;
    return (
      <div className="space-y-1.5">
        <div className="relative">
          <ScanLine size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input
            className="ew-input w-full pl-8 font-mono"
            value={text}
            disabled={disabled}
            autoFocus={autoFocus}
            onChange={(ev) => onSingleType(ev.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => { if (text.trim() !== (e?.sn ?? '')) addText(text); }}
            placeholder={placeholder ?? '扫码或输入序列号'}
          />
        </div>
        {e && info && (
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: info.tone === 'bad' ? 'var(--ew-error)' : 'var(--ew-outline-soft)',
              background: info.tone === 'bad' ? 'var(--ew-error-tint)' : 'var(--ew-surface-low)',
            }}
          >
            <VerdictIcon tone={info.tone} />
            {info.product && <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{info.product}</span>}
            {info.status && <span style={{ color: 'var(--ew-text-secondary)' }}>{info.status}</span>}
            {info.place && <span style={{ color: 'var(--ew-text-muted)' }}>{info.place}</span>}
            {info.text && <span style={{ color: info.tone === 'bad' ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>{info.text}</span>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <ScanLine size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input
            className="ew-input w-full pl-8 font-mono"
            value={text}
            disabled={disabled}
            autoFocus={autoFocus}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder ?? '扫码枪扫描、输入后回车，或粘贴多行序列号'}
          />
        </div>
        <button type="button" className="ew-btn-outline ew-btn-sm" disabled={disabled || !text.trim()} onClick={() => addText(text)}>添加</button>
      </div>
      {message && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{message}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
        <span>共 {stats.total} 个</span>
        <span style={{ color: 'var(--ew-primary)' }}>可用 {stats.valid}{max != null ? ` / 最多 ${max}` : ''}</span>
        {stats.invalid > 0 && <span style={{ color: 'var(--ew-error)' }}>有问题 {stats.invalid}</span>}
        {stats.pending > 0 && <span style={{ color: 'var(--ew-text-muted)' }}>查询中 {stats.pending}</span>}
        <span className="flex-1" />
        {actions}
        {stats.invalid > 0 && <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={clearBad} disabled={disabled}>移除有问题的</button>}
        {stats.total > 0 && <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={clearAll} disabled={disabled}><Trash2 size={13} />全部清空</button>}
      </div>
      {entries.length > 0 && (
        <div className="overflow-y-auto rounded-lg border" style={{ maxHeight: listHeight, borderColor: 'var(--ew-outline-soft)' }}>
          <table className="w-full text-xs">
            <tbody>
              {entries.map((e) => {
                const info = rowInfo(e);
                return (
                  <tr key={e.sn} style={{ background: info.tone === 'bad' ? 'var(--ew-error-tint)' : undefined, borderBottom: '1px solid var(--ew-outline-soft)' }}>
                    <td className="w-6 py-1.5 pl-2"><VerdictIcon tone={info.tone} /></td>
                    <td className="px-2 py-1.5 font-mono" style={{ color: 'var(--ew-text-primary)' }} title={e.raw !== e.sn ? `扫码内容：${e.raw}` : undefined}>{e.sn}</td>
                    <td className="px-2 py-1.5" style={{ color: 'var(--ew-text-secondary)' }}>{info.product}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap" style={{ color: 'var(--ew-text-secondary)' }}>{info.status}</td>
                    <td className="px-2 py-1.5" style={{ color: 'var(--ew-text-muted)' }}>{info.place}</td>
                    <td className="px-2 py-1.5" style={{ color: info.tone === 'bad' ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>{info.text}</td>
                    <td className="w-8 py-1.5 pr-2 text-right">
                      <button type="button" className="ew-btn-icon-sm" onClick={() => remove(e.sn)} disabled={disabled} aria-label={`移除 ${e.sn}`}><X size={13} /></button>
                    </td>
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

const VerdictIcon: React.FC<{ tone: 'ok' | 'bad' | 'pending' | 'warn' }> = ({ tone }) =>
  tone === 'pending' ? <Loader2 size={13} className="animate-spin" style={{ color: 'var(--ew-text-muted)' }} />
    : tone === 'bad' ? <XCircle size={13} style={{ color: 'var(--ew-error)' }} />
      : tone === 'warn' ? <CheckCircle2 size={13} style={{ color: 'var(--ew-tertiary)' }} />
        : <CheckCircle2 size={13} style={{ color: 'var(--ew-primary)' }} />;

/** 表单提交前的检查文字：有问题或查询中的序列号时返回提示，否则 null */
export const serialEntryBlockMessage = (s: SerialEntryState | null | undefined, label = '序列号'): string | null => {
  if (!s) return null;
  if (s.pending > 0) return `正在校验${label}，请稍候`;
  if (s.invalid > 0) return `有 ${s.invalid} 个${label}不能使用（已标红），请移除或更正后再提交`;
  return null;
};
