import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Search } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import type { AssetCheck } from '../../types';
import { EmptyRow, FilterChips, PageHeader, Pill, errMsg, fmtDate, fmtTime } from './common';

// --------------------------------------------
// 年度在用设备核对（S5 需求 13）：每年 12 月 1 日列出全年未扫到的在用设备，按终端客户分给运维工程师核对
// 结果：找到（扫码确认）、位置更正、确认丢失（转报废或追责）、已撤回（补录撤回单据）
// --------------------------------------------

type CheckStatus = AssetCheck['status'];

const STATUS_LABELS: Record<CheckStatus, string> = {
  PENDING: '待核对',
  FOUND: '已找到',
  LOCATION_FIXED: '位置已更正',
  LOST: '确认丢失',
  WITHDRAWN: '已撤回',
};

const STATUS_TONE: Record<CheckStatus, 'info' | 'success' | 'warning' | 'danger'> = {
  PENDING: 'info',
  FOUND: 'success',
  LOCATION_FIXED: 'success',
  LOST: 'danger',
  WITHDRAWN: 'warning',
};

const REASON_LABELS: Record<AssetCheck['reason'], string> = {
  NOT_SEEN: '全年未扫到',
  LOCATION_MISMATCH: '位置不符',
};

const RESULT_HINT: Record<Exclude<CheckStatus, 'PENDING'>, string> = {
  FOUND: '到现场看到了设备。手机扫设备码会自动记为“已见”。',
  LOCATION_FIXED: '设备在，但位置与台账不同：填写正确位置，台账随之更正。',
  LOST: '确认设备丢失，设备状态改为“盘亏”。需要报废的到「报废」页面申请，需要追责的在说明中写明。',
  WITHDRAWN: '设备已撤回（如合同终止拉回、退货）：说明中写明撤回单据，并到对应业务补录单据。',
};

export const AssetCheckPage: React.FC = () => {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [rows, setRows] = useState<AssetCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<'ALL' | CheckStatus>('PENDING');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<AssetCheck | null>(null);
  const me = useStore((s) => s.currentUser);
  const canEditAny = useCan('device.edit');
  const version = useStore((s) => s.refreshVersions.devices);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getAssetChecks(year)
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => { if (!cancelled) toast.error(errMsg(e, '加载核对清单失败')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [year, version]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { ALL: rows.length };
    rows.forEach((r) => { c[r.status] = (c[r.status] ?? 0) + 1; });
    return c;
  }, [rows]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows.filter((r) =>
      (status === 'ALL' || r.status === status) &&
      (!kw || [r.serial_number, r.model_name, r.terminal_customer_name, r.location, r.current_company_name, r.handler_name].some((v) => String(v ?? '').toLowerCase().includes(kw)))
    );
  }, [rows, status, q]);

  const canEdit = (r: AssetCheck) => canEditAny || !r.handler_id || r.handler_id === me?.id;

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="asset check"
        title="在用设备核对"
        subtitle="放在医院的设备每年核对一次：巡查、养护、维修中扫到的设备自动记为当年已见；每年 12 月 1 日把全年未扫到的设备按终端客户分给运维工程师核对。"
        actions={
          <select className="ew-input w-32" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y} 年</option>)}
          </select>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FilterChips
          value={status}
          onChange={setStatus}
          options={[
            { value: 'PENDING', label: '待核对', count: counts.PENDING ?? 0 },
            { value: 'FOUND', label: '已找到', count: counts.FOUND ?? 0 },
            { value: 'LOCATION_FIXED', label: '位置已更正', count: counts.LOCATION_FIXED ?? 0 },
            { value: 'LOST', label: '确认丢失', count: counts.LOST ?? 0 },
            { value: 'WITHDRAWN', label: '已撤回', count: counts.WITHDRAWN ?? 0 },
            { value: 'ALL', label: '全部', count: counts.ALL },
          ]}
        />
        <div className="relative w-72">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="序列号 / 型号 / 终端客户 / 核对人" />
        </div>
      </div>
      <div className="ew-card overflow-hidden p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="px-4 py-3 text-left">序列号</th>
              <th className="px-4 py-3 text-left">型号</th>
              <th className="px-4 py-3 text-left">终端客户</th>
              <th className="px-4 py-3 text-left">台账位置</th>
              <th className="px-4 py-3 text-left">最近看见</th>
              <th className="px-4 py-3 text-left">原因</th>
              <th className="px-4 py-3 text-left">核对人</th>
              <th className="px-4 py-3 text-left">结果</th>
              <th className="px-4 py-3 text-left">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={9} loading={loading} text={rows.length === 0 ? `${year} 年还没有核对任务（每年 12 月 1 日生成）` : '没有符合条件的设备'} />
            ) : (
              filtered.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 font-mono">{r.serial_number}</td>
                  <td className="px-4 py-3">{r.model_name || '—'}</td>
                  <td className="px-4 py-3">
                    {r.terminal_customer_name || '—'}
                    {r.current_company_name && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{r.current_company_name}</div>}
                  </td>
                  <td className="px-4 py-3">{r.location || '—'}</td>
                  <td className="px-4 py-3 text-xs">{r.last_seen_at ? fmtDate(r.last_seen_at) : '从未扫到'}</td>
                  <td className="px-4 py-3"><Pill tone={r.reason === 'LOCATION_MISMATCH' ? 'warning' : 'neutral'}>{REASON_LABELS[r.reason] ?? r.reason}</Pill></td>
                  <td className="px-4 py-3">{r.handler_name || '—'}</td>
                  <td className="px-4 py-3">
                    <Pill tone={STATUS_TONE[r.status]}>{STATUS_LABELS[r.status] ?? r.status}</Pill>
                    {r.result_note && <div className="mt-1 max-w-xs text-xs" style={{ color: 'var(--ew-text-secondary)' }}>{r.result_note}</div>}
                    {r.result_at && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{fmtTime(r.result_at)}</div>}
                  </td>
                  <td className="px-4 py-3">
                    {canEdit(r) && (
                      <button type="button" className={r.status === 'PENDING' ? 'ew-btn-primary ew-btn-sm text-xs' : 'ew-btn-outline ew-btn-sm text-xs'} onClick={() => setEditing(r)}>
                        {r.status === 'PENDING' ? '登记结果' : '修改结果'}
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {editing && (
        <ResultDialog
          check={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
};

const ResultDialog: React.FC<{ check: AssetCheck; onClose: () => void; onSaved: (c: AssetCheck) => void }> = ({ check, onClose, onSaved }) => {
  const [status, setStatus] = useState<Exclude<CheckStatus, 'PENDING'>>(check.status === 'PENDING' ? 'FOUND' : check.status);
  const [note, setNote] = useState(check.result_note ?? '');
  const [location, setLocation] = useState(check.location ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (status === 'LOCATION_FIXED' && !location.trim()) return toast.error('请填写正确位置');
    if ((status === 'LOST' || status === 'WITHDRAWN') && !note.trim()) return toast.error('请填写说明');
    setBusy(true);
    try {
      const saved = await api.saveAssetCheckResult(check.id, { status, note: note.trim() || undefined, location: status === 'LOCATION_FIXED' ? location.trim() : undefined });
      toast.success('已登记核对结果');
      onSaved(saved);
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
      title={`核对结果 · ${check.serial_number}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className={status === 'LOST' ? 'ew-btn-danger' : 'ew-btn-primary'} onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '保存'}</button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div style={{ color: 'var(--ew-text-secondary)' }}>
          {check.model_name} · {check.terminal_customer_name || '—'} · 台账位置：{check.location || '—'}
        </div>
        <div className="flex flex-wrap gap-2">
          {(['FOUND', 'LOCATION_FIXED', 'LOST', 'WITHDRAWN'] as const).map((s) => (
            <button key={s} type="button" className={`ew-chip ${status === s ? 'ew-chip-active' : ''}`} onClick={() => setStatus(s)}>{STATUS_LABELS[s]}</button>
          ))}
        </div>
        <div className="ew-banner ew-banner-warning text-xs">{RESULT_HINT[status]}</div>
        {status === 'LOCATION_FIXED' && (
          <label className="ew-field">
            <span>正确位置 <span className="text-[var(--ew-error)]">*</span></span>
            <input className="ew-input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="如：住院部 3 楼护士站" />
          </label>
        )}
        <label className="ew-field">
          <span>说明{(status === 'LOST' || status === 'WITHDRAWN') && <span className="text-[var(--ew-error)]"> *</span>}</span>
          <textarea className="ew-input ew-textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={status === 'WITHDRAWN' ? '撤回单据号、撤回原因' : status === 'LOST' ? '丢失经过、是否追责、是否申请报废' : '可不填'} />
        </label>
      </div>
    </Modal>
  );
};
