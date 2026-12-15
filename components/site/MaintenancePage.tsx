import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, CheckCheck, PenLine, Plus, Printer, Search, UserCog } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { useFocusTarget } from '../../store/navFocus';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { CHECK_KIND_LABELS, evaluateCheckItem, type CheckKind, type CheckResultInput } from '../../shared/domain/siteOps';
import type { AttachmentItem, BatchCompleteResult, BatchPlanBrief, Device, InspectionItemResult, InspectionRecord, InspectionRecordRow, MaintenancePlan, SiteAttachmentBrief, SiteConfirmRequest } from '../../types';
import { DeviceSiteLookup } from './DeviceSitePanel';
import {
  cleanConfirm, ConfirmationList, ConfirmRequestFields, Dialog, EmptyRow, ENTRY_MODE_TEXT, errMsg, Field, FilterChips, fmtDate, fmtTime, InfoGrid, PageHeader, PhotoField, Pill,
  PLAN_STATUS_LABELS, PromptModal, RECORD_OUTCOME_LABELS, RECORD_STATUS_LABELS, Section, SiteAttachmentList, SopCardBox, StatusPill, TerminalSelect, todayStr, UploadButton, usePrompt, useSiteVersion, useTerminals,
  validateConfirmRequest,
} from './common';

// --------------------------------------------
// 巡查养护（S6 需求 6、7、8、13）：计划总览（改派、调整日期，原因必填；专项检查）；
// 记录（明细、打印、追加更正、运维负责人作废后重做；设置为需要院方确认时按批院方确认）；设备运维（停用、恢复、搬迁、撤出）。
// 执行在手机端扫码完成。巡查养护由驻场完成，默认不需要院方确认，院方确认的操作只在有记录待院方确认时出现。
// --------------------------------------------

type Tab = 'PLANS' | 'RECORDS' | 'DEVICES';
const KIND_KEYS = Object.keys(CHECK_KIND_LABELS) as CheckKind[];

/** 从「我的待办」进入时的初始筛选：我的、某家医院（WP6） */
interface PanelPreset { seq: number; terminalId: number | null; mine: boolean; status?: string }

export const MaintenancePage: React.FC = () => {
  const [tab, setTab] = useState<Tab>('PLANS');
  const [recordId, setRecordId] = useState<number | null>(null);
  const [preset, setPreset] = useState<PanelPreset | null>(null);
  useFocusTarget('maintenance', (t) => {
    const view: Tab = t.params?.view === 'RECORDS' ? 'RECORDS' : 'PLANS';
    setTab(view);
    setPreset((prev) => ({ seq: (prev?.seq ?? 0) + 1, terminalId: t.id || null, mine: true, status: view === 'RECORDS' ? 'PENDING_CONFIRM' : 'OPEN' }));
  });
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="巡查养护"
        title="巡查养护"
        subtitle="计划按设备类别自动生成（每天 0:30），执行人优先为运维档案的驻场人员，没有驻场时为默认运维工程师；本院驻场都可以执行。可勾选一批计划“全部正常完成”（数值项、传感器比对需逐台执行）；有异常的在手机端扫码逐项填写。默认提交即完成，不需要院方确认。"
      />
      <div className="ew-card p-4">
        <FilterChips value={tab} onChange={(v) => { setPreset(null); setTab(v); }} options={[{ value: 'PLANS', label: '计划' }, { value: 'RECORDS', label: '记录' }, { value: 'DEVICES', label: '设备运维' }]} />
      </div>
      {tab === 'PLANS' && <PlansPanel key={`plans-${preset?.seq ?? 0}`} preset={preset} onOpenRecord={setRecordId} />}
      {tab === 'RECORDS' && <RecordsPanel key={`records-${preset?.seq ?? 0}`} preset={preset} onOpenRecord={setRecordId} />}
      {tab === 'DEVICES' && <DeviceSiteLookup />}
      {recordId != null && <RecordDetailModal id={recordId} onClose={() => setRecordId(null)} onOpen={setRecordId} />}
    </div>
  );
};

// --------------------------------------------
// 计划
// --------------------------------------------

type PlanFilter = 'OPEN' | 'PENDING' | 'OVERDUE' | 'DONE' | 'EXEMPT' | 'CANCELLED' | 'ALL';
type DueFilter = '' | 'OVERDUE' | 'WEEK' | 'MONTH';

const addDaysStr = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthEndStr = (date: string) => {
  const [y, m] = date.split('-').map(Number);
  return `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
};
const isOpenPlan = (p: MaintenancePlan) => p.status === 'PENDING' || p.status === 'OVERDUE';

const PlansPanel: React.FC<{ onOpenRecord: (id: number) => void; preset?: PanelPreset | null }> = ({ onOpenRecord, preset }) => {
  const [rows, setRows] = useState<MaintenancePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<PlanFilter>('OPEN');
  const [kind, setKind] = useState('');
  const [due, setDue] = useState<DueFilter>('');
  const [terminalId, setTerminalId] = useState<number | null>(preset?.terminalId ?? null);
  const [engineerId, setEngineerId] = useState<number | null>(null);
  const [mine, setMine] = useState(preset?.mine ?? false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [reassign, setReassign] = useState<MaintenancePlan | null>(null);
  const [adjust, setAdjust] = useState<MaintenancePlan | null>(null);
  const [special, setSpecial] = useState(false);
  const [batch, setBatch] = useState<'COMPLETE' | 'REASSIGN' | 'ADJUST' | null>(null);
  const [result, setResult] = useState<BatchCompleteResult | null>(null);
  const [confirmGroup, setConfirmGroup] = useState<{ terminalId: number | null; terminalName: string; recordIds: number[] } | null>(null);
  const canEdit = useCan(['site.inspect', 'site.manage']);
  const canInspect = useCan('site.inspect');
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

  const today = todayStr();
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const dueLimit = due === 'WEEK' ? addDaysStr(today, 7) : due === 'MONTH' ? monthEndStr(today) : null;
    return rows.filter((p) => {
      if (due === 'OVERDUE' && !(isOpenPlan(p) && p.due_date < today)) return false;
      if (dueLimit && p.due_date > dueLimit) return false;
      return !kw || [p.plan_no, p.device_sn, p.model_name, p.location, p.terminal_customer_name, p.engineer_name].some((x) => String(x ?? '').toLowerCase().includes(kw));
    });
  }, [rows, q, due, today]);

  // 只能勾选未完成的计划；筛选变化后去掉看不到的勾选
  const selectable = useMemo(() => filtered.filter(isOpenPlan), [filtered]);
  useEffect(() => {
    setSelected((prev) => {
      const visible = new Set(selectable.map((p) => p.id));
      const next = new Set(Array.from(prev).filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectable]);
  const allChecked = selectable.length > 0 && selectable.every((p) => selected.has(p.id));
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allChecked ? new Set() : new Set(selectable.map((p) => p.id)));
  const chosen = selectable.filter((p) => selected.has(p.id));

  const onCompleted = (r: BatchCompleteResult) => {
    setBatch(null);
    setSelected(new Set());
    // 不需要院方确认且全部完成：提示即可；有跳过的或需要院方确认时显示结果
    if (r.confirm_mode === 'BATCH' || r.skipped.length > 0) setResult(r);
  };

  return (
    <>
      <div className="ew-card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <FilterChips
            value={status}
            onChange={setStatus}
            options={[
              { value: 'OPEN', label: '未完成' }, { value: 'PENDING', label: '待执行' }, { value: 'OVERDUE', label: '已逾期' },
              { value: 'DONE', label: '已完成' }, { value: 'EXEMPT', label: '返厂免检' }, { value: 'CANCELLED', label: '已取消' }, { value: 'ALL', label: '全部' },
            ]}
          />
          {canEdit && <button type="button" className="ew-btn-outline ew-btn-sm ml-auto" onClick={() => setSpecial(true)}><Plus size={14} />专项检查计划</button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} />
          <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">全部检查类别</option>
            {KIND_KEYS.map((k) => <option key={k} value={k}>{CHECK_KIND_LABELS[k]}</option>)}
          </select>
          <select className="ew-input" value={due} onChange={(e) => setDue(e.target.value as DueFilter)}>
            <option value="">全部截止日</option>
            <option value="OVERDUE">已过截止日</option>
            <option value="WEEK">7 天内截止</option>
            <option value="MONTH">本月内截止</option>
          </select>
          <UserPicker value={engineerId} onChange={setEngineerId} placeholder="全部执行人" disabled={mine} />
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="计划号、序列号、科室" />
          </div>
          <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我的</label>
        </div>
        {canEdit && chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
            <span className="text-sm" style={{ color: 'var(--ew-text-primary)' }}>已选 {chosen.length} 项</span>
            {canInspect && <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setBatch('COMPLETE')}><CheckCheck size={14} />全部正常完成</button>}
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setBatch('REASSIGN')}><UserCog size={14} />批量改派</button>
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setBatch('ADJUST')}><CalendarClock size={14} />批量调整日期</button>
            <button type="button" className="ew-btn-outline ew-btn-sm ml-auto" onClick={() => setSelected(new Set())}>清除选择</button>
          </div>
        )}
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              {canEdit && <th className="w-8"><input type="checkbox" checked={allChecked} disabled={selectable.length === 0} onChange={toggleAll} title="全选未完成的计划" /></th>}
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
              <EmptyRow colSpan={canEdit ? 10 : 9} loading={loading} text="没有计划" />
            ) : (
              filtered.map((p) => {
                const open = isOpenPlan(p);
                return (
                  <tr key={p.id}>
                    {canEdit && <td>{open && <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />}</td>}
                    <td className="font-mono text-xs">{p.plan_no}</td>
                    <td>{p.terminal_customer_name ?? '—'}<div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{p.location ?? '未登记位置'}</div></td>
                    <td className="font-mono text-xs">
                      {p.device_sn}<div style={{ color: 'var(--ew-text-muted)' }}>{p.model_name ?? ''}</div>
                      {open && p.device_status_id === 'REPAIR' && <div className="font-sans"><Pill tone="warning">返厂维修中</Pill></div>}
                    </td>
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
      {batch === 'COMPLETE' && <BatchCompleteDialog plans={chosen} onClose={() => setBatch(null)} onDone={onCompleted} />}
      {(batch === 'REASSIGN' || batch === 'ADJUST') && <BatchPlanDialog mode={batch} plans={chosen} onClose={() => setBatch(null)} onDone={() => { setBatch(null); setSelected(new Set()); }} />}
      {result && <BatchResultDialog result={result} onClose={() => setResult(null)} onOpenRecord={onOpenRecord} onConfirm={(g) => setConfirmGroup(g)} />}
      {confirmGroup && <BatchConfirmDialog {...confirmGroup} onClose={() => setConfirmGroup(null)} onDone={() => { setConfirmGroup(null); setResult(null); }} />}
    </>
  );
};

/** 一键批量完成：检查项全部按正常生成记录并提交（可选附带共用现场照片或汇总附件） */
const BatchCompleteDialog: React.FC<{ plans: MaintenancePlan[]; onClose: () => void; onDone: (r: BatchCompleteResult) => void }> = ({ plans, onClose, onDone }) => {
  const [note, setNote] = useState('');
  const [photoIds, setPhotoIds] = useState<number[]>([]);
  const [photoMeta, setPhotoMeta] = useState<SiteAttachmentBrief[]>([]);
  const [busy, setBusy] = useState(false);
  const hospitals = new Set(plans.map((p) => p.terminal_customer_name ?? '未关联医院')).size;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.batchCompleteInspections(plans.map((p) => p.id), note.trim() || undefined, photoIds.length ? photoIds : undefined);
      if (r.completed.length) toast.success(`已完成 ${r.completed.length} 项${r.skipped.length ? `，跳过 ${r.skipped.length} 项` : ''}`);
      else toast.error('没有可以一键完成的计划');
      onDone(r);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`全部正常完成（${plans.length} 项）`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确认全部正常并提交'}</button></>}>
      <div className="space-y-3">
        <div className="ew-hint">
          将为所选 {plans.length} 项计划（{hospitals} 家医院）各生成一条巡查养护记录，检查项全部记为“正常”并提交，执行人记为你本人，记录标注“一键批量完成”。
          有异常的设备请不要勾选，在手机端扫码逐项填写。有数值项、传感器比对（参考仪器与证书）、已有执行中记录的计划会自动跳过，提交后列出原因。
        </div>
        <Field label="说明（可选）" hint="写入每条记录，如：例行巡查，现场逐台检查无异常"><input className="ew-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
        {plans.length > 0 && (
          <Field label="现场照片 / 汇总留痕附件（可选）" hint="如科室设备巡查现场照、纸质巡查签字表或后台截图，自动关联到本批每条记录">
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <SiteAttachmentList
                entityType="MAINTENANCE_PLAN"
                entityId={plans[0].id}
                value={photoIds}
                meta={photoMeta}
                onChange={(ids) => setPhotoIds(ids)}
                disabled
              />
              <UploadButton
                entityType="MAINTENANCE_PLAN"
                entityId={plans[0].id}
                kind="SITE_PHOTO"
                label="上传照片 / 附件"
                multiple
                onUploaded={(items: AttachmentItem[]) => {
                  setPhotoIds((prev) => Array.from(new Set([...prev, ...items.map((x) => x.id)])));
                  setPhotoMeta((prev) => [...prev, ...items.map((x) => ({ id: x.id, file_name: x.file_name, mime: x.mime, size: x.size, kind: x.kind, kind_label: x.kind_label ?? x.kind, uploaded_at: x.uploaded_at }))]);
                }}
              />
              {photoIds.length > 0 && <button type="button" className="text-xs underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => setPhotoIds([])}>清空</button>}
            </div>
          </Field>
        )}
      </div>
    </Dialog>
  );
};

/** 批量结果：完成的按医院分组（可直接发起院方确认），跳过的列出原因 */
const BatchResultDialog: React.FC<{
  result: BatchCompleteResult;
  onClose: () => void;
  onOpenRecord: (id: number) => void;
  onConfirm: (g: { terminalId: number | null; terminalName: string; recordIds: number[] }) => void;
}> = ({ result, onClose, onOpenRecord, onConfirm }) => {
  const groups = useMemo(() => {
    const map = new Map<string, { terminalId: number | null; terminalName: string; items: BatchCompleteResult['completed'] }>();
    for (const c of result.completed) {
      const key = String(c.terminal_customer_id ?? 0);
      const g = map.get(key) ?? { terminalId: c.terminal_customer_id, terminalName: c.terminal_customer_name || '未关联医院', items: [] };
      g.items.push(c);
      map.set(key, g);
    }
    return Array.from(map.values());
  }, [result]);
  return (
    <Dialog isOpen wide onClose={onClose} title="批量完成结果" footer={<button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>}>
      <div className="space-y-4">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          完成 {result.completed.length} 项，跳过 {result.skipped.length} 项。
          {result.confirm_mode === 'NONE' ? '记录已直接完成。' : '记录待院方确认：同一医院的一批记录一次签名或一条短信即可。'}
        </div>
        {groups.map((g) => (
          <Section
            key={String(g.terminalId)}
            title={`${g.terminalName} · ${g.items.length} 条`}
            actions={result.confirm_mode === 'BATCH' ? <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => onConfirm({ terminalId: g.terminalId, terminalName: g.terminalName, recordIds: g.items.map((x) => x.record_id) })}><PenLine size={14} />院方确认</button> : undefined}
          >
            <div className="flex flex-wrap gap-2 text-xs">
              {g.items.map((x) => (
                <button key={x.record_id} type="button" className="ew-pill ew-pill-info" onClick={() => onOpenRecord(x.record_id)} title={x.device}>{x.record_no} · {x.kind_label} · {x.device_sn}</button>
              ))}
            </div>
          </Section>
        ))}
        {result.skipped.length > 0 && <SkippedTable title="未完成（需逐台执行或处理）" rows={result.skipped} />}
      </div>
    </Dialog>
  );
};

const SkippedTable: React.FC<{ title: string; rows: Array<BatchPlanBrief & { reason: string }> }> = ({ title, rows }) => (
  <Section title={`${title} · ${rows.length} 项`}>
    <table className="ew-table w-full text-xs">
      <thead><tr><th className="text-left">计划号</th><th className="text-left">医院</th><th className="text-left">设备</th><th className="text-left">检查类别</th><th className="text-left">原因</th></tr></thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.plan_id}>
            <td className="font-mono">{s.plan_no ?? `#${s.plan_id}`}</td>
            <td>{s.terminal_customer_name || '—'}</td>
            <td className="font-mono">{s.device || '—'}</td>
            <td>{s.kind_label ?? '—'}</td>
            <td style={{ color: 'var(--ew-error)' }}>{s.reason}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </Section>
);

/** 批量改派 / 批量调整日期：沿用单条的规则，不能处理的列出原因 */
const BatchPlanDialog: React.FC<{ mode: 'REASSIGN' | 'ADJUST'; plans: MaintenancePlan[]; onClose: () => void; onDone: () => void }> = ({ mode, plans, onClose, onDone }) => {
  const [to, setTo] = useState<number | null>(null);
  const [due, setDue] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState<Array<BatchPlanBrief & { reason: string }> | null>(null);
  const label = mode === 'REASSIGN' ? '改派' : '调整日期';
  const submit = async () => {
    if (mode === 'REASSIGN' && !to) return toast.error('请选择新的执行人');
    if (mode === 'ADJUST' && !due) return toast.error('请选择新的截止日');
    if (!reason.trim()) return toast.error(`请填写${mode === 'REASSIGN' ? '改派' : '调整'}原因`);
    setBusy(true);
    try {
      const ids = plans.map((p) => p.id);
      const r = mode === 'REASSIGN' ? await api.batchReassignPlans(ids, to!, reason.trim()) : await api.batchAdjustPlans(ids, due, reason.trim());
      toast.success(`已${label} ${r.updated.length} 项${r.skipped.length ? `，${r.skipped.length} 项未处理` : ''}`);
      if (r.skipped.length) setSkipped(r.skipped);
      else onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (skipped) {
    return (
      <Dialog isOpen wide onClose={onDone} title={`批量${label}结果`} footer={<button type="button" className="ew-btn-outline" onClick={onDone}>关闭</button>}>
        <SkippedTable title={`未${label}`} rows={skipped} />
      </Dialog>
    );
  }
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`批量${label}（${plans.length} 项）`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{label}</button></>}>
      <div className="space-y-3">
        {mode === 'REASSIGN' ? (
          <Field label="新的执行人" required hint="新执行人收到一条汇总提醒"><UserPicker value={to} onChange={setTo} /></Field>
        ) : (
          <Field label="新的截止日" required hint="计划日晚于新截止日的，计划日一并提前到截止日"><input type="date" className="ew-input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        )}
        <Field label={`${mode === 'REASSIGN' ? '改派' : '调整'}原因`} required><textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="ew-hint">只有执行人或运维负责人可以{label}；已完成、已取消的计划不处理。</div>
      </div>
    </Dialog>
  );
};

/** 按批院方确认：同一医院的一批记录一次签名（签名图挂在第一条记录上）或一条短信 */
const BatchConfirmDialog: React.FC<{ terminalId: number | null; terminalName: string; recordIds: number[]; onClose: () => void; onDone: () => void }> = ({ terminalId, terminalName, recordIds, onClose, onDone }) => {
  const [v, setV] = useState<SiteConfirmRequest>({ mode: 'SIGNATURE' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!terminalId) return;
    let cancelled = false;
    // 签字人默认运维档案中的院内设备责任人
    api.getSiteProfile(terminalId)
      .then((p) => { if (!cancelled && p.hospital_owner_name) setV((prev) => (prev.signer_name ? prev : { ...prev, signer_name: p.hospital_owner_name ?? undefined })); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [terminalId]);
  const submit = async () => {
    const err = validateConfirmRequest(v);
    if (err) return toast.error(err);
    setBusy(true);
    try {
      const r = await api.requestSiteConfirmationBatch(recordIds, cleanConfirm(v));
      toast.success(r.mode === 'SIGNATURE' ? `院方已签名确认 ${r.count} 条记录` : `确认短信已发出（${r.count} 条记录一个链接）`);
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`院方确认 · ${terminalName} · ${recordIds.length} 条`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : v.mode === 'SIGNATURE' ? '确认签名' : '发送短信'}</button></>}>
      <div className="space-y-3">
        <div className="ew-hint">一次签名确认这 {recordIds.length} 条记录；选短信时整批只发一条短信，院方点一个链接确认全部（有异议也是整批）。</div>
        <ConfirmRequestFields bizType="INSPECTION" bizId={recordIds[0]} value={v} onChange={setV} />
      </div>
    </Dialog>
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

const RecordsPanel: React.FC<{ onOpenRecord: (id: number) => void; preset?: PanelPreset | null }> = ({ onOpenRecord, preset }) => {
  const [rows, setRows] = useState<InspectionRecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState(preset?.status === 'PENDING_CONFIRM' ? 'PENDING_CONFIRM' : '');
  const [terminalId, setTerminalId] = useState<number | null>(preset?.terminalId ?? null);
  const [month, setMonth] = useState('');
  const [mine, setMine] = useState(preset?.mine ?? false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const canInspect = useCan('site.inspect');
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSelected(new Set());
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

  // 院方确认按批：只勾选待院方确认的记录，且须同一家医院（以第一条勾选的为准）
  const chosen = filtered.filter((r) => selected.has(r.id) && r.status === 'PENDING_CONFIRM');
  const hospital = chosen.length ? chosen[0].terminal_customer_id : null;
  const pendingRows = filtered.filter((r) => r.status === 'PENDING_CONFIRM');
  const candidates = pendingRows.filter((r) => (chosen.length ? r.terminal_customer_id === hospital : r.terminal_customer_id === pendingRows[0]?.terminal_customer_id));
  const allChecked = candidates.length > 0 && candidates.every((r) => selected.has(r.id));
  const canPick = (r: InspectionRecordRow) => r.status === 'PENDING_CONFIRM' && (!chosen.length || r.terminal_customer_id === hospital);
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const multiHospital = new Set(pendingRows.map((r) => r.terminal_customer_id ?? 0)).size > 1;
  // 院方确认的勾选列只在有记录待院方确认时出现（默认不需要院方确认）
  const confirmable = canInspect && pendingRows.length > 0;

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
        {confirmable && (
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6">
            <span className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
              {chosen.length ? `已选 ${chosen.length} 条（${chosen[0].terminal_customer_name ?? '未关联医院'}）` : `勾选同一医院待院方确认的记录，一次签名或一条短信确认${multiHospital ? '；全选只选第一家医院的，可先按医院筛选' : ''}`}
            </span>
            {chosen.length > 0 && (
              <>
                <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setConfirming(true)}><PenLine size={14} />院方确认（{chosen.length} 条）</button>
                <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setSelected(new Set())}>清除选择</button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              {confirmable && <th className="w-8"><input type="checkbox" checked={allChecked} disabled={candidates.length === 0} onChange={() => setSelected(allChecked ? new Set() : new Set(candidates.map((r) => r.id)))} title="全选同一医院待院方确认的记录" /></th>}
              <th className="text-left">记录号</th>
              <th className="text-left">检查类别</th>
              <th className="text-left">医院</th>
              <th className="text-left">设备</th>
              <th className="text-left">执行人</th>
              <th className="text-left">提交时间</th>
              <th className="text-left">结果 / 留痕</th>
              <th className="text-left">状态</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={confirmable ? 9 : 8} loading={loading} text="没有记录" />
            ) : (
              filtered.map((r) => (
                <tr key={r.id} className="cursor-pointer" onClick={() => onOpenRecord(r.id)}>
                  {confirmable && (
                    <td onClick={(e) => e.stopPropagation()}>
                      {r.status === 'PENDING_CONFIRM' && <input type="checkbox" checked={selected.has(r.id)} disabled={!canPick(r) && !selected.has(r.id)} onChange={() => toggle(r.id)} title={canPick(r) ? '' : '一次确认的记录须属于同一家医院'} />}
                    </td>
                  )}
                  <td className="font-mono text-xs">
                    {r.record_no}
                    {r.entry_mode === 'BATCH' && <span className="ml-1"><Pill tone="neutral" title="一键批量完成：检查项全部正常">{ENTRY_MODE_TEXT.BATCH}</Pill></span>}
                    {r.corrects_record_id ? <div style={{ color: 'var(--ew-text-muted)' }}>更正 #{r.corrects_record_id}</div> : null}
                  </td>
                  <td>
                    {r.kind_label}
                    {r.sop_code && <div className="font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>{r.sop_code}</div>}
                  </td>
                  <td>{r.terminal_customer_name ?? '—'}</td>
                  <td className="font-mono text-xs">{r.device_sn}<div style={{ color: 'var(--ew-text-muted)' }}>{r.model_name ?? ''}</div></td>
                  <td>{r.engineer_name ?? '—'}</td>
                  <td className="text-xs">{fmtTime(r.submitted_at ?? r.started_at)}</td>
                  <td>
                    <div className="flex flex-wrap items-center gap-1">
                      {r.outcome ? <StatusPill status={r.outcome} labels={RECORD_OUTCOME_LABELS} /> : '—'}
                      {(r.trace_count ?? 0) > 0 && <Pill tone="info">留痕 {r.trace_count}</Pill>}
                    </div>
                  </td>
                  <td>{r.status === 'CONFIRMED' && r.confirm_mode === 'NONE' ? <StatusPill status="CONFIRMED" text="已完成" /> : <StatusPill status={r.status} labels={RECORD_STATUS_LABELS} />}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {confirming && chosen.length > 0 && (
        <BatchConfirmDialog terminalId={hospital} terminalName={chosen[0].terminal_customer_name ?? '未关联医院'} recordIds={chosen.map((r) => r.id)}
          onClose={() => setConfirming(false)} onDone={() => { setConfirming(false); setSelected(new Set()); }} />
      )}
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
  // 按设置不需要院方确认：提交即完成，不显示院方确认
  const noConfirm = r.status === 'CONFIRMED' && r.confirmations.some((c) => c.mode === 'NONE' && c.status === 'CONFIRMED');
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
              ['状态', noConfirm ? <StatusPill status="CONFIRMED" text="已完成（不需要院方确认）" /> : <StatusPill status={r.status} labels={RECORD_STATUS_LABELS} />],
              ['结果', r.outcome ? RECORD_OUTCOME_LABELS[r.outcome] ?? r.outcome : '—'],
              ['医院', r.terminal_customer_name ?? '—'],
              ['设备', `${r.model_name ?? ''} ${r.device_sn}`],
              ['安装位置', r.location ?? '未登记'],
              ['执行人', r.engineer_name ?? '—'],
              ['开始（到场）', fmtTime(r.started_at)],
              ['提交', fmtTime(r.submitted_at)],
              ...(r.entry_mode === 'BATCH' ? [['录入方式', '一键批量完成（检查项全部正常，执行人确认）'] as [string, React.ReactNode]] : []),
              ...(r.kind === 'SENSOR' ? [['参考仪器', `${r.ref_tool_name ?? '—'} ${r.ref_tool_no ?? ''}，证书 ${r.ref_tool_cert_no ?? '—'} 有效期至 ${fmtDate(r.ref_tool_cert_expire)}`] as [string, React.ReactNode]] : []),
              ...(r.note ? [['说明', r.note] as [string, React.ReactNode]] : []),
              ...(r.corrects_record_id ? [['更正', <span>更正 <button type="button" className="underline" onClick={() => onOpen(r.corrects_record_id!)}>原记录 #{r.corrects_record_id}</button>：{r.correct_reason}</span>] as [string, React.ReactNode]] : []),
              ...(r.void_reason ? [['作废原因', r.void_reason] as [string, React.ReactNode]] : []),
            ]}
          />
          {r.sop && <SopCardBox sop={r.sop} />}

          <Section
            title={`现场照片与留痕附件（${r.photo_ids.length} 份）`}
            actions={canInspect && r.status !== 'VOID' ? (
              <UploadButton
                entityType="SITE_RECORD"
                entityId={r.id}
                kind="SITE_PHOTO"
                label="补充照片 / 附件"
                multiple
                onUploaded={(list) => void api.addInspectionRecordAttachments(r.id, list.map((x) => x.id)).then((next) => { setR(next); toast.success('已补充留痕附件'); }).catch((e) => toast.error(errMsg(e)))}
              />
            ) : undefined}
          >
            {r.photo_ids.length > 0 ? (
              <SiteAttachmentList entityType="SITE_RECORD" entityId={r.id} value={r.photo_ids} meta={r.attachments} disabled />
            ) : (
              <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>暂无整单照片或附件（支持上传现场照片、截图、PDF、签字巡查单）</span>
            )}
          </Section>

          {r.items.length > 0 && (
            <Section title={`检查项（${r.items.length} 项，异常 ${r.items.filter((i) => i.result === 'NG').length} 项）`}>
              <table className="ew-table w-full text-xs">
                <thead>
                  <tr><th className="text-left">项目</th><th className="text-left">SOP 操作与合格标准</th><th className="text-left">结果</th><th className="text-left">留痕备注 / 异常说明与处置</th><th className="text-left">照片 / 附件</th><th className="text-left">去向</th></tr>
                </thead>
                <tbody>
                  {r.items.map((it) => (
                    <tr key={it.id} style={it.result === 'NG' ? { background: 'color-mix(in srgb, var(--ew-error) 6%, transparent)' } : undefined}>
                      <td>{it.item_group ? <span style={{ color: 'var(--ew-text-muted)' }}>{it.item_group} · </span> : null}{it.name}{it.is_key ? <span className="ml-1 ew-pill ew-pill-warning">关键</span> : null}</td>
                      <td className="max-w-xs">{it.standard ?? ''}</td>
                      <td className="whitespace-nowrap"><StatusPill status={it.result === 'NA' ? 'NEUTRAL' : it.result === 'OK' ? 'OK' : 'NG'} text={RESULT_TEXT[it.result]} /> {it.result_type === 'NUMBER' ? itemValue(it) : ''}</td>
                      <td>{[it.text_value, it.description, it.action].filter(Boolean).join('；')}</td>
                      <td>{it.photo_ids.length ? <SiteAttachmentList entityType="SITE_RECORD" entityId={r.id} value={it.photo_ids} meta={r.attachments} disabled /> : ''}</td>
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

          {r.status !== 'DRAFT' && r.status !== 'CORRECTION' && r.status !== 'CLOSED' && !noConfirm && (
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
