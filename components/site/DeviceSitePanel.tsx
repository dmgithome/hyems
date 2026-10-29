import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Search } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { CHECK_KIND_LABELS, DEVICE_CATEGORY_LABELS, SUSPEND_SPECIAL_CHECK_DAYS } from '../../shared/domain/siteOps';
import type { Device, DeviceSiteView, SiteLocation } from '../../types';
import {
  Dialog, EmptyRow, errMsg, Field, fmtDate, fmtTime, InfoGrid, Pill, PhotoField, PLAN_STATUS_LABELS, RECORD_OUTCOME_LABELS, RECORD_STATUS_LABELS,
  Section, StatusPill, todayStr, useSiteVersion,
} from './common';

// --------------------------------------------
// 设备运维（S6 需求 3、13）：运行状态（独立于库存状态）、安装位置、“维修中”标记；
// 停用（原因、预计恢复日期，期间不生成计划）、恢复（停用满 30 天须先做专项检查）、搬迁（写入设备时间线）、撤出（未完成计划取消）
// --------------------------------------------

type Action = 'SUSPEND' | 'RESUME' | 'WITHDRAW' | 'MOVE' | 'SPECIAL';

/** 按序列号查设备，再显示运维信息 */
export const DeviceSiteLookup: React.FC = () => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Device[] | null>(null);
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const search = async () => {
    const kw = q.trim();
    if (!kw) return;
    try {
      const res = await api.getDevices({ q: kw, limit: 20 });
      setResults(res.data);
      if (res.data.length === 1) setDeviceId(res.data[0].id);
    } catch (e) {
      toast.error(errMsg(e, '查找设备失败'));
    }
  };
  return (
    <div className="space-y-4">
      <div className="ew-card space-y-3">
        <div className="flex max-w-xl gap-2">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9 font-mono" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search()} placeholder="输入设备序列号或型号" />
          </div>
          <button type="button" className="ew-btn-primary" onClick={() => void search()}>查找</button>
        </div>
        {results && results.length !== 1 && (
          <table className="ew-table w-full text-sm">
            <thead><tr><th className="text-left">序列号</th><th className="text-left">型号</th><th className="text-left">库存状态</th><th className="text-left">位置</th></tr></thead>
            <tbody>
              {results.length === 0 ? <EmptyRow colSpan={4} text="没有找到设备" /> : results.map((d) => (
                <tr key={d.id} className="cursor-pointer" onClick={() => setDeviceId(d.id)} style={d.id === deviceId ? { background: 'var(--ew-primary-tint)' } : undefined}>
                  <td className="font-mono">{d.serial_number}</td><td>{d.model_name}</td><td>{d.status_name ?? d.status_id ?? '—'}</td><td>{d.location ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {deviceId && <DeviceSitePanel deviceId={deviceId} />}
    </div>
  );
};

export const DeviceSitePanel: React.FC<{ deviceId: number }> = ({ deviceId }) => {
  const [v, setV] = useState<DeviceSiteView | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const canInspect = useCan(['site.inspect', 'site.manage']);
  const canManage = useCan('site.manage');
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    api.getDeviceSite(deviceId)
      .then((x) => { if (!cancelled) setV(x); })
      .catch((e) => { if (!cancelled) { setV(null); toast.error(errMsg(e, '加载设备运维信息失败')); } });
    return () => { cancelled = true; };
  }, [deviceId, version]);

  if (!v) return <div className="ew-card text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>;
  const st = v.operation_status;
  const suspendedDays = v.suspended_at ? Math.floor((Date.now() - Date.parse(v.suspended_at)) / 86_400_000) : 0;

  return (
    <div className="ew-card space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-base font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{v.serial_number}</span>
        {st ? <StatusPill status={st} text={v.operation_status_label ?? st} /> : <Pill>未投用</Pill>}
        {v.repairing && <Pill tone="danger" title={v.open_repair?.ticket_no}>维修中 {v.open_repair?.ticket_no}</Pill>}
        {canInspect && (
          <div className="ml-auto flex flex-wrap gap-2">
            {(st === 'IN_USE' || st === 'TRIAL') && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('SUSPEND')}>停用登记</button>}
            {st === 'SUSPENDED' && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('RESUME')}>恢复使用</button>}
            {st && st !== 'WITHDRAWN' && v.terminal_customer_id && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('MOVE')}>搬迁</button>}
            {st && st !== 'WITHDRAWN' && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('SPECIAL')}>安排专项检查</button>}
            {canManage && st && st !== 'WITHDRAWN' && <button type="button" className="ew-btn-danger ew-btn-sm" onClick={() => setAction('WITHDRAW')}>撤出</button>}
          </div>
        )}
      </div>
      <InfoGrid
        cols={3}
        items={[
          ['医院', v.terminal_customer_name || '—'],
          ['安装位置', v.location_text ?? '未登记'],
          ['设备类别', DEVICE_CATEGORY_LABELS[v.category] ?? v.category],
          ['投用日期', fmtDate(v.commissioned_at)],
          ...(st === 'SUSPENDED' ? [
            ['停用时间', `${fmtTime(v.suspended_at)}（${suspendedDays} 天）`] as [string, React.ReactNode],
            ['停用原因', v.suspend_reason ?? '—'] as [string, React.ReactNode],
            ['预计恢复', fmtDate(v.expected_resume_at)] as [string, React.ReactNode],
          ] : []),
        ]}
      />
      {st === 'SUSPENDED' && suspendedDays >= SUSPEND_SPECIAL_CHECK_DAYS && (
        <div className="ew-banner ew-banner-warning text-sm">停用已满 {SUSPEND_SPECIAL_CHECK_DAYS} 天，恢复使用前须先完成一次专项检查（手机端扫码执行）。</div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        <Section title="未完成计划">
          <table className="ew-table w-full text-xs">
            <tbody>
              {v.pending_plans.length === 0 ? <EmptyRow colSpan={4} text="无" /> : v.pending_plans.map((p) => (
                <tr key={p.id}><td className="font-mono">{p.plan_no}</td><td>{CHECK_KIND_LABELS[p.kind] ?? p.kind}</td><td>截止 {p.due_date}</td><td><StatusPill status={p.status} labels={PLAN_STATUS_LABELS} /></td></tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title="最近巡查养护记录">
          <table className="ew-table w-full text-xs">
            <tbody>
              {v.recent_records.length === 0 ? <EmptyRow colSpan={4} text="无" /> : v.recent_records.map((r) => (
                <tr key={r.id}>
                  <td className="font-mono">{r.record_no}</td>
                  <td>{CHECK_KIND_LABELS[r.kind] ?? r.kind}</td>
                  <td>{fmtDate(r.submitted_at)} {r.outcome ? RECORD_OUTCOME_LABELS[r.outcome] ?? '' : ''}</td>
                  <td><StatusPill status={r.status} labels={RECORD_STATUS_LABELS} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
      {action && <DeviceActionDialog view={v} action={action} onClose={() => setAction(null)} onDone={(x) => { if (x) setV(x); setAction(null); }} />}
    </div>
  );
};

const ACTION_TITLE: Record<Action, string> = { SUSPEND: '停用登记', RESUME: '恢复使用', WITHDRAW: '设备撤出', MOVE: '设备搬迁', SPECIAL: '安排专项检查' };

const DeviceActionDialog: React.FC<{ view: DeviceSiteView; action: Action; onClose: () => void; onDone: (v: DeviceSiteView | null) => void }> = ({ view, action, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [ref, setRef] = useState('');
  const [locationId, setLocationId] = useState<number | null>(null);
  const [photos, setPhotos] = useState<number[]>([]);
  const [locations, setLocations] = useState<SiteLocation[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (action === 'MOVE' && view.terminal_customer_id) api.getSiteLocations(view.terminal_customer_id).then(setLocations).catch(() => setLocations([]));
  }, [action, view.terminal_customer_id]);

  const submit = async () => {
    const needReason = action !== 'RESUME' && action !== 'MOVE';
    if (needReason && !reason.trim()) return toast.error('请填写原因');
    if (action === 'MOVE' && !locationId) return toast.error('请选择新的安装位置');
    setBusy(true);
    try {
      let next: DeviceSiteView | null = null;
      if (action === 'SUSPEND') next = await api.suspendDevice(view.device_id, { reason: reason.trim(), expected_resume_at: date || undefined });
      else if (action === 'RESUME') next = await api.resumeDevice(view.device_id);
      else if (action === 'WITHDRAW') next = await api.withdrawDevice(view.device_id, { reason: reason.trim(), ref: ref.trim() || undefined });
      else if (action === 'MOVE') next = await api.moveDeviceSite(view.device_id, { site_location_id: locationId!, note: reason.trim() || undefined, photo_ids: photos });
      else {
        const p = await api.createSpecialPlan({ device_id: view.device_id, reason: reason.trim(), due_date: date || undefined });
        toast.success(`已生成专项检查计划 ${p.plan_no}，截止 ${p.due_date}`);
        next = await api.getDeviceSite(view.device_id);
      }
      if (action !== 'SPECIAL') toast.success(`${ACTION_TITLE[action]}已完成`);
      onDone(next);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={() => !busy && onClose()}
      title={`${ACTION_TITLE[action]} · ${view.serial_number}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className={action === 'WITHDRAW' ? 'ew-btn-danger' : 'ew-btn-primary'} onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确定'}</button>
        </>
      }
    >
      <div className="space-y-3">
        {action === 'SUSPEND' && (
          <>
            <div className="ew-hint">停用后未完成的巡查养护计划自动取消，停用期间不生成计划；停用满 {SUSPEND_SPECIAL_CHECK_DAYS} 天恢复前须先做专项检查。</div>
            <Field label="停用原因" required><textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：科室装修" /></Field>
            <Field label="预计恢复日期"><input type="date" className="ew-input" min={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </>
        )}
        {action === 'RESUME' && <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>确认设备恢复使用？运行状态改为“在用”，下个周期起重新生成巡查计划。</div>}
        {action === 'WITHDRAW' && (
          <>
            <div className="ew-banner ew-banner-warning text-sm">撤出后设备运行状态为“已撤出”，未完成计划取消。投放收回入库、退货时系统会自动撤出，这里用于其他情况。</div>
            <Field label="撤出原因" required><textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <Field label="关联单据" hint="投放收回或退货单号"><input className="ew-input" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          </>
        )}
        {action === 'MOVE' && (
          <>
            <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>当前位置：{view.location_text ?? '未登记'}</div>
            <Field label="新的安装位置" required>
              <select className="ew-input" value={locationId ?? ''} onChange={(e) => setLocationId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">请选择</option>
                {locations.filter((l) => l.id !== view.site_location_id).map((l) => <option key={l.id} value={l.id}>{l.text ?? l.dept_name}（{l.dept_type_label}）</option>)}
              </select>
            </Field>
            <Field label="说明"><input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：科室调整" /></Field>
            <Field label="现场照片"><PhotoField entityType="DEVICE" entityId={view.device_id} value={photos} onChange={setPhotos} /></Field>
          </>
        )}
        {action === 'SPECIAL' && (
          <>
            <div className="ew-hint">搬迁、重大维修、停用满 {SUSPEND_SPECIAL_CHECK_DAYS} 天恢复前等情况安排一次专项检查，执行人优先为该院驻场人员，没有驻场时为默认工程师。</div>
            <Field label="原因" required><input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：停用满 30 天恢复前检查" /></Field>
            <Field label="截止日期" hint="不填为 7 天后"><input type="date" className="ew-input" min={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </>
        )}
      </div>
    </Dialog>
  );
};
