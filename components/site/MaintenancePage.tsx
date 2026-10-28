import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Printer, Search } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { CHECK_KIND_LABELS, evaluateCheckItem, type CheckKind, type CheckResultInput } from '../../shared/domain/siteOps';
import type { Device, InspectionItemResult, InspectionRecord, InspectionRecordRow, MaintenancePlan } from '../../types';
import { DeviceSiteLookup } from './DeviceSitePanel';
import {
  ConfirmationList, Dialog, EmptyRow, errMsg, Field, FilterChips, fmtDate, fmtTime, InfoGrid, PageHeader, PhotoField, PLAN_STATUS_LABELS, PromptModal,
  RECORD_OUTCOME_LABELS, RECORD_STATUS_LABELS, Section, StatusPill, TerminalSelect, todayStr, usePrompt, useSiteVersion, useTerminals,
} from './common';

// --------------------------------------------
// 巡查养护（S6 需求 6、7、8、13）：计划总览（改派、调整日期，原因必填；专项检查）；
// 记录（明细、打印、院方确认、追加更正、运维负责人作废后重做）；设备运维（停用、恢复、搬迁、撤出）。
// 执行在手机端扫码完成。
// --------------------------------------------

type Tab = 'PLANS' | 'RECORDS' | 'DEVICES';
const KIND_KEYS = Object.keys(CHECK_KIND_LABELS) as CheckKind[];

export const MaintenancePage: React.FC = () => {
  const [tab, setTab] = useState<Tab>('PLANS');
  const [recordId, setRecordId] = useState<number | null>(null);
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="inspection & maintenance"
        title="巡查养护"
        subtitle="计划按设备类别自动生成（每天 0:30），执行人为运维档案的默认工程师；工程师在手机端扫设备码执行，默认正常、只点异常，院方现场签名或短信确认。"
      />
      <div className="ew-card p-4">
        <FilterChips value={tab} onChange={setTab} options={[{ value: 'PLANS', label: '计划' }, { value: 'RECORDS', label: '记录' }, { value: 'DEVICES', label: '设备运维' }]} />
      </div>
      {tab === 'PLANS' && <PlansPanel onOpenRecord={setRecordId} />}
      {tab === 'RECORDS' && <RecordsPanel onOpenRecord={setRecordId} />}
      {tab === 'DEVICES' && <DeviceSiteLookup />}
      {recordId != null && <RecordDetailModal id={recordId} onClose={() => setRecordId(null)} onOpen={setRecordId} />}
    </div>
  );
};

// --------------------------------------------
// 计划
// --------------------------------------------

type PlanFilter = 'OPEN' | 'PENDING' | 'OVERDUE' | 'DONE' | 'CANCELLED' | 'ALL';

const PlansPanel: React.FC<{ onOpenRecord: (id: number) => void }> = ({ onOpenRecord }) => {
  const [rows, setRows] = useState<MaintenancePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<PlanFilter>('OPEN');
  const [kind, setKind] = useState('');
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [engineerId, setEngineerId] = useState<number | null>(null);
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [reassign, setReassign] = useState<MaintenancePlan | null>(null);
  const [adjust, setAdjust] = useState<MaintenancePlan | null>(null);
  const [special, setSpecial] = useState(false);
  const canEdit = useCan(['site.inspect', 'site.manage']);
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getMaintenancePlans({ status: status === 'ALL' ? undefined : status, kind: kind || undefined, terminal_customer_id: terminalId, engineer_id: engineerId, mine })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载计划失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [status, kind, terminalId, engineerId, mine, version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return !kw ? rows : rows.filter((p) => [p.plan_no, p.device_sn, p.model_name, p.location, p.terminal_customer_name, p.engineer_name].some((x) => String(x ?? '').toLowerCase().includes(kw)));
  }, [rows, q]);

  const today = todayStr();

  return (
    <>
      <div className="ew-card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <FilterChips
            value={status}
            onChange={setStatus}
            options={[
              { value: 'OPEN', label: '未完成' }, { value: 'PENDING', label: '待执行' }, { value: 'OVERDUE', label: '已逾期' },
              { value: 'DONE', label: '已完成' }, { value: 'CANCELLED', label: '已取消' }, { value: 'ALL', label: '全部' },
            ]}
          />
          {canEdit && <button type="button" className="ew-btn-outline ew-btn-sm ml-auto" onClick={() => setSpecial(true)}><Plus size={14} />专项检查计划</button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">全部检查类别</option>
            {KIND_KEYS.map((k) => <option key={k} value={k}>{CHECK_KIND_LABELS[k]}</option>)}
          </select>
          <TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} />
          <UserPicker value={engineerId} onChange={setEngineerId} placeholder="全部执行人" disabled={mine} />
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="计划号、序列号、科室" />
          </div>
          <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我的</label>
        </div>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">计划号</th>
              <th className="text-left">医院 / 位置</th>
              <th className="text-left">设备</th>
              <th className="text-left">检查类别</th>
              <th className="text-left">计划日</th>
              <th className="text-left">截止日</th>
              <th className="text-left">执行人</th>
              <th className="text-left">状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={9} loading={loading} text="没有计划" />
            ) : (
              filtered.map((p) => {
                const open = p.status === 'PENDING' || p.status === 'OVERDUE';
                return (
                  <tr key={p.id}>
                    <td className="font-mono text-xs">{p.plan_no}</td>
                    <td>{p.terminal_customer_name ?? '—'}<div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{p.location ?? '未登记位置'}</div></td>
                    <td className="font-mono text-xs">{p.device_sn}<div style={{ color: 'var(--ew-text-muted)' }}>{p.model_name ?? ''}</div></td>
                    <td>{p.kind_label}</td>
                    <td className="text-xs">{p.plan_date}</td>
                    <td className="text-xs" style={open && p.due_date < today ? { color: 'var(--ew-error)' } : undefined}>{p.due_date}</td>
                    <td>{p.engineer_name ?? '—'}</td>
                    <td>
                      <StatusPill status={p.status} labels={PLAN_STATUS_LABELS} />
                      {(p.cancel_reason || p.adjust_reason) && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{p.cancel_reason ?? p.adjust_reason}</div>}
                    </td>
                    <td className="whitespace-nowrap text-right text-xs">
                      {p.record_id && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => onOpenRecord(p.record_id!)}>记录</button>}
                      {open && canEdit && (
                        <>
                          <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setReassign(p)}>改派</button>
                          <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setAdjust(p)}>调整日期</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {reassign && <ReassignPlanDialog plan={reassign} onClose={() => setReassign(null)} />}
      {adjust && <AdjustPlanDialog plan={adjust} onClose={() => setAdjust(null)} />}
      {special && <SpecialPlanDialog onClose={() => setSpecial(false)} />}
    </>
  );
};

const ReassignPlanDialog: React.FC<{ plan: MaintenancePlan; onClose: () => void }> = ({ plan, onClose }) => {
  const [to, setTo] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!to) return toast.error('请选择新的执行人');
    if (!reason.trim()) return toast.error('请填写改派原因');
    setBusy(true);
    try {
      await api.reassignPlan(plan.id, to, reason.trim());
      toast.success('计划已改派');
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`改派计划 ${plan.plan_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>改派</button></>}>
      <div className="space-y-3">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>{plan.kind_label} · {plan.device_sn} · 当前执行人 {plan.engineer_name ?? '—'}</div>
        <Field label="新的执行人" required><UserPicker value={to} onChange={setTo} excludeIds={plan.engineer_id ? [plan.engineer_id] : []} /></Field>
        <Field label="改派原因" required><textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
};

const AdjustPlanDialog: React.FC<{ plan: MaintenancePlan; onClose: () => void }> = ({ plan, onClose }) => {
  const [planDate, setPlanDate] = useState(plan.plan_date);
  const [due, setDue] = useState(plan.due_date);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!reason.trim()) return toast.error('请填写调整原因');
    if (due < planDate) return toast.error('截止日不能早于计划日');
    setBusy(true);
    try {
      await api.adjustPlan(plan.id, { plan_date: planDate, due_date: due, reason: reason.trim() });
      toast.success('计划日期已调整');
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`调整计划 ${plan.plan_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>保存</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="计划日"><input type="date" className="ew-input" value={planDate} onChange={(e) => setPlanDate(e.target.value)} /></Field>
        <Field label="截止日"><input type="date" className="ew-input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="调整原因" required className="sm:col-span-2"><textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
};

const SpecialPlanDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [sn, setSn] = useState('');
  const [device, setDevice] = useState<Device | null>(null);
  const [reason, setReason] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const find = async () => {
    try {
      const res = await api.getDevices({ q: sn.trim(), limit: 5 });
      const d = res.data.find((x) => x.serial_number.toUpperCase() === sn.trim().toUpperCase()) ?? res.data[0] ?? null;
      setDevice(d);
      if (!d) toast.error('没有找到设备');
    } catch (e) {
      toast.error(errMsg(e, '查找失败'));
    }
  };
  const submit = async () => {
    if (!device) return toast.error('请先查找设备');
    if (!reason.trim()) return toast.error('请填写专项检查原因');
    setBusy(true);
    try {
      const p = await api.createSpecialPlan({ device_id: device.id, reason: reason.trim(), due_date: due || undefined });
      toast.success(`已生成专项检查计划 ${p.plan_no}`);
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title="专项检查计划"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>生成计划</button></>}>
      <div className="space-y-3">
        <Field label="设备序列号" required>
          <div className="flex gap-2">
            <input className="ew-input font-mono" value={sn} onChange={(e) => { setSn(e.target.value); setDevice(null); }} onKeyDown={(e) => e.key === 'Enter' && void find()} />
            <button type="button" className="ew-btn-outline" onClick={() => void find()}>查找</button>
          </div>
        </Field>
        {device && <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>{device.model_name} · {device.serial_number} · {device.location ?? ''}</div>}
        <Field label="原因" required hint="搬迁、重大维修、停用满 30 天恢复前等"><input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="截止日期" hint="不填为 7 天后"><input type="date" className="ew-input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
};

// --------------------------------------------
// 记录
// --------------------------------------------

const RecordsPanel: React.FC<{ onOpenRecord: (id: number) => void }> = ({ onOpenRecord }) => {
  const [rows, setRows] = useState<InspectionRecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [month, setMonth] = useState('');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getInspectionRecords({ kind: kind || undefined, status: status || undefined, terminal_customer_id: terminalId, month: month || undefined, mine })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载记录失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [kind, status, terminalId, month, mine, version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return !kw ? rows : rows.filter((r) => [r.record_no, r.device_sn, r.model_name, r.terminal_customer_name, r.engineer_name].some((x) => String(x ?? '').toLowerCase().includes(kw)));
  }, [rows, q]);

  return (
    <>
      <div className="ew-card grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
        <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">全部检查类别</option>
          {KIND_KEYS.map((k) => <option key={k} value={k}>{CHECK_KIND_LABELS[k]}</option>)}
        </select>
        <select className="ew-input" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(RECORD_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} />
        <input type="month" className="ew-input" value={month} onChange={(e) => setMonth(e.target.value)} title="按提交月份" />
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="记录号、序列号" />
        </div>
        <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我的</label>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">记录号</th>
              <th className="text-left">检查类别</th>
              <th className="text-left">医院</th>
              <th className="text-left">设备</th>
              <th className="text-left">执行人</th>
              <th className="text-left">提交时间</th>
              <th className="text-left">结果</th>
              <th className="text-left">院方确认</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="没有记录" />
            ) : (
              filtered.map((r) => (
                <tr key={r.id} className="cursor-pointer" onClick={() => onOpenRecord(r.id)}>
                  <td className="font-mono text-xs">{r.record_no}{r.corrects_record_id ? <div style={{ color: 'var(--ew-text-muted)' }}>更正 #{r.corrects_record_id}</div> : null}</td>
                  <td>{r.kind_label}</td>
                  <td>{r.terminal_customer_name ?? '—'}</td>
                  <td className="font-mono text-xs">{r.device_sn}<div style={{ color: 'var(--ew-text-muted)' }}>{r.model_name ?? ''}</div></td>
                  <td>{r.engineer_name ?? '—'}</td>
                  <td className="text-xs">{fmtTime(r.submitted_at ?? r.started_at)}</td>
                  <td>{r.outcome ? <StatusPill status={r.outcome} labels={RECORD_OUTCOME_LABELS} /> : '—'}</td>
                  <td><StatusPill status={r.status} labels={RECORD_STATUS_LABELS} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
};

const TRANSFER_TEXT: Record<string, string> = { ISSUE: '转异常跟踪', REPAIR: '转维修工单' };
const RESULT_TEXT: Record<string, string> = { OK: '正常', NG: '异常', NA: '不适用' };

const itemValue = (it: InspectionItemResult) =>
  it.result_type === 'NUMBER' ? `${it.value ?? '—'}${it.unit ?? ''}（${it.range_min ?? '—'}～${it.range_max ?? '—'}）` : it.result_type === 'TEXT' ? it.text_value ?? '' : '';

const RecordDetailModal: React.FC<{ id: number; onClose: () => void; onOpen: (id: number) => void }> = ({ id, onClose, onOpen }) => {
  const [r, setR] = useState<InspectionRecord | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [prompt, ask] = usePrompt();
  const canInspect = useCan('site.inspect');
  const canVoid = useCan(['site.manage', 'site.inspect']);
  const version = useSiteVersion();

  useEffect(() => {
    api.getInspectionRecord(id).then(setR).catch((e) => { toast.error(errMsg(e, '加载记录失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  if (!r) {
    return (
      <Modal isOpen onClose={onClose} title="巡查养护记录" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const submitted = ['PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED'].includes(r.status);
  const print = () => {
    api.printInspectionRecord(r.id).catch((e) => toast.error(errMsg(e, '打开打印版失败')));
  };
  const voidIt = () => ask({
    title: `作废记录 ${r.record_no}`,
    label: '作废原因',
    danger: true,
    confirmText: '作废',
    hint: '仅运维负责人可作废；作废后计划回到待执行，需重新执行。',
    onSubmit: async (reason) => { setR(await api.voidInspectionRecord(r.id, reason)); toast.success('记录已作废，计划已回到待执行'); },
  });

  return (
    <>
      <Modal isOpen onClose={onClose} title={`${r.kind_label}记录 ${r.record_no}`} wide>
        <div className="space-y-4">
          <InfoGrid
            cols={3}
            items={[
              ['状态', <StatusPill status={r.status} labels={RECORD_STATUS_LABELS} />],
              ['结果', r.outcome ? RECORD_OUTCOME_LABELS[r.outcome] ?? r.outcome : '—'],
              ['医院', r.terminal_customer_name ?? '—'],
              ['设备', `${r.model_name ?? ''} ${r.device_sn}`],
              ['安装位置', r.location ?? '未登记'],
              ['执行人', r.engineer_name ?? '—'],
              ['开始（到场）', fmtTime(r.started_at)],
              ['提交', fmtTime(r.submitted_at)],
              ...(r.kind === 'SENSOR' ? [['参考仪器', `${r.ref_tool_name ?? '—'} ${r.ref_tool_no ?? ''}，证书 ${r.ref_tool_cert_no ?? '—'} 有效期至 ${fmtDate(r.ref_tool_cert_expire)}`] as [string, React.ReactNode]] : []),
              ...(r.note ? [['说明', r.note] as [string, React.ReactNode]] : []),
              ...(r.corrects_record_id ? [['更正', <span>更正 <button type="button" className="underline" onClick={() => onOpen(r.corrects_record_id!)}>原记录 #{r.corrects_record_id}</button>：{r.correct_reason}</span>] as [string, React.ReactNode]] : []),
              ...(r.void_reason ? [['作废原因', r.void_reason] as [string, React.ReactNode]] : []),
            ]}
          />
          {r.photo_ids.length > 0 && <PhotoField entityType="SITE_RECORD" entityId={r.id} value={r.photo_ids} onChange={() => undefined} disabled />}

          {r.items.length > 0 && (
            <Section title={`检查项（${r.items.length} 项，异常 ${r.items.filter((i) => i.result === 'NG').length} 项）`}>
              <table className="ew-table w-full text-xs">
                <thead>
                  <tr><th className="text-left">项目</th><th className="text-left">标准</th><th className="text-left">结果</th><th className="text-left">说明 / 处置</th><th className="text-left">照片</th><th className="text-left">去向</th></tr>
                </thead>
                <tbody>
                  {r.items.map((it) => (
                    <tr key={it.id} style={it.result === 'NG' ? { background: 'color-mix(in srgb, var(--ew-error) 6%, transparent)' } : undefined}>
                      <td>{it.item_group ? <span style={{ color: 'var(--ew-text-muted)' }}>{it.item_group} · </span> : null}{it.name}{it.is_key ? <span className="ml-1 ew-pill ew-pill-warning">关键</span> : null}</td>
                      <td className="max-w-xs">{it.standard ?? ''}</td>
                      <td><StatusPill status={it.result === 'NA' ? 'NEUTRAL' : it.result === 'OK' ? 'OK' : 'NG'} text={RESULT_TEXT[it.result]} /> {itemValue(it)}</td>
                      <td>{[it.description, it.action].filter(Boolean).join('；')}</td>
                      <td>{it.photo_ids.length ? <PhotoField entityType="SITE_RECORD" entityId={r.id} value={it.photo_ids} onChange={() => undefined} disabled /> : ''}</td>
                      <td>{it.transfer_to !== 'NONE' ? `${TRANSFER_TEXT[it.transfer_to]}${it.transfer_ref_id ? ` #${it.transfer_ref_id}` : ''}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {r.corrections.length > 0 && (
            <Section title="更正记录">
              {r.corrections.map((c) => (
                <div key={c.id} className="text-xs">
                  <button type="button" className="font-mono underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => onOpen(c.id)}>{c.record_no}</button>
                  <span style={{ color: 'var(--ew-text-secondary)' }}> · {fmtTime(c.submitted_at)} · {c.correct_reason}</span>
                </div>
              ))}
            </Section>
          )}

          {r.status !== 'DRAFT' && r.status !== 'CORRECTION' && r.status !== 'CLOSED' && (
            <ConfirmationList
              bizType="INSPECTION"
              bizId={r.id}
              list={r.confirmations}
              canRequest={r.status === 'PENDING_CONFIRM'}
              canHandle={canInspect}
              onChanged={() => void api.getInspectionRecord(r.id).then(setR)}
            />
          )}
          {r.status === 'DRAFT' && <div className="ew-hint">执行中：请在手机端继续填写并提交。</div>}

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {r.status !== 'DRAFT' && <button type="button" className="ew-btn-outline" onClick={print}><Printer size={16} />打印 / PDF</button>}
            {submitted && canInspect && r.items.length > 0 && <button type="button" className="ew-btn-outline" onClick={() => setCorrecting(true)}>追加更正</button>}
            {canVoid && !['VOID', 'CORRECTION', 'DRAFT'].includes(r.status) && <button type="button" className="ew-btn-outline" onClick={voidIt}>作废重做</button>}
            <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
          </div>
        </div>
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
      {correcting && <CorrectRecordDialog record={r} onClose={() => setCorrecting(false)} onDone={(n) => { setCorrecting(false); onOpen(n.id); }} />}
    </>
  );
};

/** 追加更正：原记录不改，生成引用原记录的更正记录 */
const CorrectRecordDialog: React.FC<{ record: InspectionRecord; onClose: () => void; onDone: (r: InspectionRecord) => void }> = ({ record, onClose, onDone }) => {
  const initial = useMemo(() => Object.fromEntries(record.items.map((it) => [it.id, {
    check_item_id: it.id, result: it.result, value: it.value, text_value: it.text_value, description: it.description, action: it.action, photo_ids: it.photo_ids, transfer_to: it.transfer_to,
  } as CheckResultInput])), [record]);
  const [values, setValues] = useState<Record<number, CheckResultInput>>(initial);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (id: number, patch: Partial<CheckResultInput>) => setValues((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const changed = record.items.filter((it) => JSON.stringify(values[it.id]) !== JSON.stringify(initial[it.id]));

  const submit = async () => {
    if (!reason.trim()) return toast.error('请填写更正原因');
    if (changed.length === 0) return toast.error('没有修改任何检查项');
    setBusy(true);
    try {
      const n = await api.correctInspectionRecord(record.id, { reason: reason.trim(), results: changed.map((it) => values[it.id]) });
      toast.success(`已生成更正记录 ${n.record_no}`);
      onDone(n);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog isOpen wide onClose={() => !busy && onClose()} title={`追加更正 · ${record.record_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>生成更正记录（{changed.length} 项）</button></>}>
      <div className="space-y-3">
        <div className="ew-hint">已提交的记录不可修改；更正会生成新的记录（编号加 -G 序号）并关联原记录，原记录内容保持不变。异常项须填写说明、照片、现场处置。</div>
        <Field label="更正原因" required><input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <table className="ew-table w-full text-xs">
          <thead><tr><th className="text-left">项目</th><th className="text-left">结果</th><th className="text-left">数值 / 文本</th><th className="text-left">异常说明 / 处置 / 照片</th></tr></thead>
          <tbody>
            {record.items.map((it) => {
              const v = values[it.id];
              const evaluated = evaluateCheckItem(it, v);
              return (
                <tr key={it.id}>
                  <td>{it.name}{it.is_key ? <span className="ml-1 ew-pill ew-pill-warning">关键</span> : null}</td>
                  <td>
                    <select className="ew-input w-24" value={v.result ?? 'OK'} onChange={(e) => set(it.id, { result: e.target.value as 'OK' | 'NG' | 'NA' })}>
                      {Object.entries(RESULT_TEXT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                    </select>
                  </td>
                  <td>
                    {it.result_type === 'NUMBER' && <input type="number" step="any" className="ew-input w-24" value={v.value ?? ''} onChange={(e) => set(it.id, { value: e.target.value === '' ? null : Number(e.target.value) })} />}
                    {it.result_type === 'TEXT' && <input className="ew-input" value={v.text_value ?? ''} onChange={(e) => set(it.id, { text_value: e.target.value })} />}
                  </td>
                  <td>
                    {evaluated === 'NG' && (
                      <div className="space-y-1">
                        <input className="ew-input" placeholder="异常说明" value={v.description ?? ''} onChange={(e) => set(it.id, { description: e.target.value })} />
                        <input className="ew-input" placeholder="现场处置" value={v.action ?? ''} onChange={(e) => set(it.id, { action: e.target.value })} />
                        <PhotoField entityType="SITE_RECORD" entityId={record.id} value={v.photo_ids ?? []} onChange={(ids) => set(it.id, { photo_ids: ids })} />
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
};
