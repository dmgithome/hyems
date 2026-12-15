// 巡查养护（S6 需求 6、7）：我的计划（派给我的和我驻场医院的，按医院分组、按截止日排序，逾期标红）→ 扫设备码开始（记录到场时间与定位）→
// 逐项执行（默认正常，只点异常；数值超范围自动判异常；异常须说明、照片、现场处置；关键项异常选去向）→ 提交即完成
// （默认不需要院方确认；管理员设为需要院方确认时，提交后按医院一次签名或一条短信确认）。
// 现场找不到设备：说明 + 照片，生成在用设备核对任务。执行中的内容存本机，断网不丢。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Camera, CheckCheck, FileText, MapPinOff, Paperclip, PenLine, Printer } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { CHECK_KIND_LABELS, evaluateCheckItem, validateCheckResults, type CheckResultInput, type SopGuide } from '../../shared/domain/siteOps';
import {
  currentGeo, daysBetween, getCached, go, http, loadJson, removeJson, saveJson, shortTime, shouldRenewRequestId, todayStr, uploadAttachment, useRequestId,
} from '../lib';
import { Card, Empty, Field, Item, Page, PhotoPicker, PhotoThumbs, Sheet, UploadPhotos, VoiceTextarea, useApp } from '../ui';
import { ScanInput } from './Scan';
import { CONFIRM_STATUS } from './SiteConfirm';

const snOf = (text: string) => {
  const p = parseScanText(text);
  return (p.kind === 'DEVICE_CODE' ? p.sn : p.value).trim();
};

function DuePill({ due, status }: { due: string; status?: string }) {
  const left = daysBetween(todayStr(), due);
  if (status === 'OVERDUE' || left < 0) return <span className="m-pill bad">已逾期{left < 0 ? ` ${-left} 天` : ''}</span>;
  if (left === 0) return <span className="m-pill warn">今天截止</span>;
  if (left <= 5) return <span className="m-pill warn">剩 {left} 天</span>;
  return <span className="m-pill">{shortTime(due)}</span>;
}

// ==========================================================
// 我的巡查养护计划
// ==========================================================
export function PlansPage() {
  const { toast } = useApp();
  const [plans, setPlans] = useState<any[] | null>(null);
  const [stale, setStale] = useState(false);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [waiting, setWaiting] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState<{ plans: any[]; code: string | null } | null>(null);
  const [adhoc, setAdhoc] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batchConfirmList, setBatchConfirmList] = useState<any[] | null>(null);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const load = async () => {
    try {
      const r = await getCached<any[]>('/maintenance-plans?mine=1&status=OPEN', 'site-plans');
      setPlans(r.data);
      setStale(r.stale);
      setDrafts(await http<any[]>('/inspection-records?mine=1&status=DRAFT').catch(() => []));
      setWaiting(await http<any[]>('/inspection-records?mine=1&status=PENDING_CONFIRM').catch(() => []));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const p of [...(plans ?? [])].sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))) {
      const k = p.terminal_customer_name || '未关联医院';
      map.set(k, [...(map.get(k) ?? []), p]);
    }
    return [...map.entries()];
  }, [plans]);
  const waitingGroups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const r of waiting) {
      const k = r.terminal_customer_name || '未关联医院';
      map.set(k, [...(map.get(k) ?? []), r]);
    }
    return [...map.entries()];
  }, [waiting]);
  const overdue = (plans ?? []).filter((p) => p.status === 'OVERDUE' || p.due_date < todayStr()).length;

  const onScan = (text: string) => {
    const sn = snOf(text).toUpperCase();
    const hits = (plans ?? []).filter((p) => String(p.device_sn ?? '').toUpperCase() === sn);
    if (hits.length === 0) {
      // 没有待执行的计划：可直接开始一次临时巡查（有该类别的未完成计划时自动挂上）
      setAdhoc(text);
      return;
    }
    setSheet({ plans: hits, code: text });
  };

  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const toggleGroup = (list: any[]) => setSelected((prev) => {
    const next = new Set(prev);
    const all = list.every((p) => next.has(p.id));
    for (const p of list) {
      if (all) next.delete(p.id);
      else next.add(p.id);
    }
    return next;
  });

  /** 一键批量完成：打开确认弹层（支持可选拍照/传附件留痕与说明） */
  const openCompleteSelected = (list: any[]) => {
    const chosen = list.filter((p) => selected.has(p.id));
    if (!chosen.length || busy) return;
    setBatchConfirmList(chosen);
  };

  const submitBatchComplete = async (chosen: any[], noteText: string, batchPhotoIds: number[]) => {
    if (!chosen.length || busy) return;
    setBusy(true);
    try {
      const r = await http<any>('/inspection-records/batch-complete', {
        method: 'POST',
        requestId,
        body: {
          plan_ids: chosen.map((p) => p.id),
          note: noteText.trim() || undefined,
          photo_ids: batchPhotoIds.length ? batchPhotoIds : undefined,
        },
      });
      reset();
      setBatchConfirmList(null);
      setSelected(new Set());
      if (r.confirm_mode === 'NONE' && r.skipped.length === 0) toast(`已完成 ${r.completed.length} 项`);
      else setResult(r);
      await load();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="我的巡查养护">
      {error && <div className="m-banner bad">{error}</div>}
      {stale && <div className="m-banner">网络不通，显示的是上次加载的计划</div>}
      {plans && <ScanInput onCode={onScan} label="扫设备码开始" placeholder="或输入设备序列号" />}

      {drafts.length > 0 && (
        <Card title="执行中" count={drafts.length}>
          <div className="m-list">
            {drafts.map((r) => <Item key={r.id} href={`#/inspect/${r.id}`} title={`${r.kind_label} · ${r.model_name ?? ''}`} sub={`${r.device_sn} · ${r.terminal_customer_name ?? ''} · 开始 ${shortTime(r.started_at)}`} right={<span className="m-pill warn">继续</span>} />)}
          </div>
        </Card>
      )}
      {waitingGroups.map(([hospital, list]) => (
        <Card key={`w-${hospital}`} title={`待院方确认 · ${hospital}`} count={list.length}>
          {list.length > 1 && (
            <button className="m-btn primary block" style={{ marginBottom: 8 }} onClick={() => go(`#/confirm-batch?ids=${list.map((r) => r.id).join(',')}`)}>
              <PenLine size={16} />一次签名确认本院 {list.length} 条
            </button>
          )}
          <div className="m-list">
            {list.map((r) => <Item key={r.id} href={`#/confirm-sign/INSPECTION/${r.id}`} title={`${r.record_no} · ${r.kind_label}`} sub={`${r.device_sn} · 提交 ${shortTime(r.submitted_at)}${r.entry_mode === 'BATCH' ? ' · 一键完成' : ''}`} right={<span className={`m-pill ${CONFIRM_STATUS.SENT.tone}`}>{r.outcome === 'HAS_ISSUE' ? '有异常' : '正常'}</span>} />)}
          </div>
        </Card>
      ))}

      {!plans && !error ? <Empty>加载中…</Empty> : plans?.length === 0 ? <Empty>没有待执行的巡查养护计划</Empty> : plans && (
        <>
          <div className="m-muted">共 {plans.length} 项{overdue ? <>，<span style={{ color: 'var(--ew-error)' }}>已逾期 {overdue} 项</span></> : ''}。勾选后可“全部正常完成”，有异常的扫码逐项填写。</div>
          {groups.map(([hospital, list]) => {
            const picked = list.filter((p) => selected.has(p.id)).length;
            const all = picked === list.length;
            return (
              <Card key={hospital} title={hospital} count={`${list.length} 项`}>
                <div className="m-row between">
                  <label className="m-check"><input type="checkbox" checked={all} onChange={() => toggleGroup(list)} />全选本院</label>
                  {picked > 0 && <button className="m-btn primary sm" disabled={busy} onClick={() => openCompleteSelected(list)}><CheckCheck size={15} />{busy ? '提交中…' : `全部正常完成（${picked}）`}</button>}
                </div>
                <div className="m-list">
                  {list.map((p) => (
                    <Item
                      key={p.id}
                      icon={<label className="m-check" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} /></label>}
                      onClick={() => setSheet({ plans: [p], code: null })}
                      title={<>{p.kind_label} · {p.model_name}</>}
                      sub={`${p.device_sn}${p.location ? ` · ${p.location}` : ''} · 截止 ${shortTime(p.due_date)}`}
                      right={<DuePill due={p.due_date} status={p.status} />}
                    />
                  ))}
                </div>
              </Card>
            );
          })}
        </>
      )}
      <PlanSheet data={sheet} onClose={() => setSheet(null)} onChanged={async () => { setSheet(null); await load(); }} />
      <StartInspectionSheet open={adhoc !== null} deviceCode={adhoc ?? undefined} title={`${adhoc ? snOf(adhoc) : ''} 没有待执行的计划`} onClose={() => setAdhoc(null)} />
      <BatchCompleteSheet chosen={batchConfirmList} busy={busy} onClose={() => !busy && setBatchConfirmList(null)} onSubmit={submitBatchComplete} />
      <BatchResultSheet result={result} waiting={waiting} onClose={() => setResult(null)} />
    </Page>
  );
}

function BatchCompleteSheet({ chosen, busy, onClose, onSubmit }: { chosen: any[] | null; busy: boolean; onClose: () => void; onSubmit: (list: any[], note: string, photoIds: number[]) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [photoIds, setPhotoIds] = useState<number[]>([]);
  useEffect(() => {
    setNote('');
    setPhotoIds([]);
  }, [chosen]);
  if (!chosen || chosen.length === 0) return null;
  const firstPlanId = chosen[0].id;
  return (
    <Sheet open title={`全部正常完成（${chosen.length} 项）`} onClose={onClose}>
      <div className="m-muted m-small">
        所选 {chosen.length} 项计划的检查项全部按“正常”提交，执行人记为你本人。有异常的设备请取消勾选并扫码逐项填写。
      </div>
      <Field label="现场照片留痕（可选，如科室设备组现场照）">
        <UploadPhotos ids={photoIds} onChange={setPhotoIds} upload={(f) => uploadAttachment('MAINTENANCE_PLAN', firstPlanId, 'SITE_PHOTO', f).then((a) => a.id)} max={4} disabled={busy} />
      </Field>
      <Field label="备注说明（可选）">
        <VoiceTextarea rows={2} value={note} onChange={setNote} placeholder="如：现场逐台巡查运行正常" />
      </Field>
      <button className="m-btn primary block" disabled={busy} onClick={() => void onSubmit(chosen, note, photoIds)}>
        <CheckCheck size={16} />{busy ? '提交中…' : '确认全部正常并提交'}
      </button>
    </Sheet>
  );
}

function MobileSopCard({ sop }: { sop?: SopGuide | null }) {
  const [open, setOpen] = useState(false);
  if (!sop) return null;
  return (
    <Card>
      <div className="m-row between" onClick={() => setOpen((v) => !v)} role="button">
        <div className="m-grow">
          <div className="m-strong" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <BookOpen size={15} />
            <span>{sop.title}</span>
            <span className="m-pill">{sop.sop_code} · {sop.version}</span>
          </div>
          <div className="m-muted m-small">{open ? '点击收起作业步骤' : `点击查看 SOP 标准步骤（共 ${sop.steps?.length ?? 0} 步）`}</div>
        </div>
      </div>
      {open && (
        <div className="m-stack" style={{ marginTop: 8 }}>
          {sop.prep_notes && <div className="m-banner info" style={{ margin: 0 }}><b>作业前注意：</b>{sop.prep_notes}</div>}
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.55 }}>
            {(sop.steps ?? []).map((s, idx) => <li key={idx} style={{ marginBottom: 4 }}>{s}</li>)}
          </ol>
          {sop.attachment_id && (
            <a className="m-btn sm" href={`/api/attachments/${sop.attachment_id}/download`} target="_blank" rel="noreferrer">
              <FileText size={14} />查看完整 SOP 文档（{sop.attachment_name ?? '附件'}）
            </a>
          )}
        </div>
      )}
    </Card>
  );
}

/** 批量完成结果：完成的按医院一次签名确认（连同本院其他待确认的记录），跳过的列出原因 */
function BatchResultSheet({ result, waiting, onClose }: { result: any; waiting: any[]; onClose: () => void }) {
  if (!result) return null;
  const groups = new Map<string, number[]>();
  for (const c of result.completed ?? []) {
    const k = c.terminal_customer_name || '未关联医院';
    const ids = groups.get(k) ?? waiting.filter((r) => (r.terminal_customer_id ?? null) === (c.terminal_customer_id ?? null)).map((r) => r.id);
    groups.set(k, Array.from(new Set([...ids, c.record_id])));
  }
  return (
    <Sheet open title="批量完成结果" onClose={onClose}>
      <div className={`m-banner ${result.completed.length ? 'ok' : 'bad'}`}>
        完成 {result.completed.length} 项{result.skipped.length ? `，跳过 ${result.skipped.length} 项` : ''}
        {result.completed.length ? (result.confirm_mode === 'NONE' ? '，已直接完成' : '；请院方一次签名确认') : ''}
      </div>
      {result.confirm_mode !== 'NONE' && [...groups.entries()].map(([hospital, ids]) => (
        <button key={hospital} className="m-btn primary block" onClick={() => go(`#/confirm-batch?ids=${ids.join(',')}`)}>
          <PenLine size={16} />{hospital}：院方签名确认 {ids.length} 条
        </button>
      ))}
      {result.skipped.length > 0 && (
        <Card title="需逐台执行" count={result.skipped.length}>
          <div className="m-list">
            {result.skipped.map((s: any) => <Item key={s.plan_id} title={`${s.kind_label ?? ''} · ${s.device || s.plan_no || ''}`} sub={s.reason} />)}
          </div>
        </Card>
      )}
    </Sheet>
  );
}

const ADHOC_KINDS = Object.entries(CHECK_KIND_LABELS);

/**
 * 开始巡查（扫到没有计划的设备、设备卡“开始巡查”）：有未完成计划时可选计划；也可直接开始一次临时巡查，
 * 后端在该类别有未完成计划时自动挂上
 */
export function StartInspectionSheet({ open, deviceCode, deviceId, title, plans, onClose }: { open: boolean; deviceCode?: string; deviceId?: number; title: string; plans?: any[]; onClose: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const geo = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    if (open) geo.current = currentGeo(5000);
  }, [open]);
  if (!open) return null;
  const start = async (body: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      const where = await Promise.race([geo.current ?? Promise.resolve(null), new Promise<null>((r) => window.setTimeout(() => r(null), 1500))]);
      const r = await http<any>('/inspection-records/start', { method: 'POST', body: { ...body, ...(deviceId ? { device_id: deviceId } : { device_code: deviceCode }), geo: where ?? undefined } });
      onClose();
      go(`#/inspect/${r.id}`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open title={title} onClose={onClose}>
      {(plans ?? []).length > 0 && (
        <Card title="待执行的计划">
          <div className="m-list">
            {plans!.map((p) => <Item key={p.id} onClick={() => void start({ plan_id: p.id })} title={`${CHECK_KIND_LABELS[p.kind as keyof typeof CHECK_KIND_LABELS] ?? p.kind} · ${p.plan_no}`} sub={`截止 ${shortTime(p.due_date)}`} right={<DuePill due={p.due_date} status={p.status} />} />)}
          </div>
        </Card>
      )}
      <div className="m-muted">开始一次临时巡查（该类别有未完成的计划时自动挂到计划上）：</div>
      <div className="m-chips">
        {ADHOC_KINDS.map(([k, label]) => <button type="button" key={k} className="m-chip" disabled={busy} onClick={() => void start({ kind: k })}>{label}</button>)}
      </div>
      <div className="m-muted m-small">开始时记录到场时间（允许定位时记录位置）。</div>
    </Sheet>
  );
}

function PlanSheet({ data, onClose, onChanged }: { data: { plans: any[]; code: string | null } | null; onClose: () => void; onChanged: () => Promise<void> }) {
  const { toast } = useApp();
  const [plan, setPlan] = useState<any>(null);
  const [notFound, setNotFound] = useState(false);
  const [desc, setDesc] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const geo = useRef<Promise<string | null> | null>(null);
  const uploaded = useRef(new Map<File, number>());
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    setPlan(data?.plans.length === 1 ? data.plans[0] : null);
    setNotFound(false);
    setDesc('');
    setPhotos([]);
    uploaded.current = new Map();
    reset();
    // 提前取定位，开始时不用再等
    if (data) geo.current = currentGeo(5000);
  }, [data]);

  if (!data) return null;

  const start = async (code: string) => {
    if (busy) return;
    const sn = snOf(code).toUpperCase();
    if (sn !== String(plan.device_sn ?? '').toUpperCase()) {
      navigator.vibrate?.([80, 60, 80]);
      return toast(`扫到的是 ${sn}，不是本计划设备 ${plan.device_sn}`);
    }
    setBusy(true);
    try {
      // 定位在打开弹层时已开始取；开始时最多再等 1.5 秒，取不到就不记
      const where = await Promise.race([geo.current ?? Promise.resolve(null), new Promise<null>((r) => window.setTimeout(() => r(null), 1500))]);
      const r = await http<any>('/inspection-records/start', { method: 'POST', body: { plan_id: plan.id, device_code: code, geo: where ?? undefined } });
      go(`#/inspect/${r.id}`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const submitNotFound = async () => {
    if (!desc.trim()) return toast('请说明现场情况');
    setBusy(true);
    try {
      // 照片先挂在设备上；没有设备附件权限时，提交后挂到这条记录上
      let ids: number[] | null = [];
      for (const f of photos) {
        if (!uploaded.current.has(f)) {
          try {
            uploaded.current.set(f, (await uploadAttachment('DEVICE', plan.device_id, 'SITE_PHOTO', f)).id);
          } catch {
            ids = null;
            break;
          }
        }
      }
      if (ids) ids = photos.map((f) => uploaded.current.get(f)!).filter(Boolean);
      const r = await http<any>('/inspection-records/not-found', { method: 'POST', requestId, body: { plan_id: plan.id, description: desc.trim(), photo_ids: ids ?? [] } });
      if (!ids) for (const f of photos) await uploadAttachment('SITE_RECORD', r.id, 'SITE_PHOTO', f).catch(() => undefined);
      toast('已登记现场找不到设备，已生成在用设备核对任务');
      await onChanged();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={plan ? (notFound ? '现场找不到设备' : `开始${plan.kind_label}`) : '选择要执行的计划'} onClose={onClose}>
      {!plan ? (
        <div className="m-list">
          {data.plans.map((p) => <Item key={p.id} onClick={() => setPlan(p)} title={`${p.kind_label} · ${p.plan_no}`} sub={`截止 ${shortTime(p.due_date)}`} right={<DuePill due={p.due_date} status={p.status} />} />)}
        </div>
      ) : (
        <>
          <div>
            <div className="m-strong">{plan.model_name} <span className="m-mono">{plan.device_sn}</span></div>
            <div className="m-muted">{[plan.terminal_customer_name, plan.location].filter(Boolean).join(' · ')}</div>
            <div className="m-muted m-small">{plan.plan_no} · 计划 {shortTime(plan.plan_date)} · 截止 {shortTime(plan.due_date)} <DuePill due={plan.due_date} status={plan.status} />{plan.adjust_reason ? ` · ${plan.adjust_reason}` : ''}</div>
          </div>
          {!notFound ? (
            <>
              {data.code ? (
                <button className="m-btn primary block" disabled={busy} onClick={() => void start(data.code!)}>{busy ? '开始中…' : `开始${plan.kind_label}`}</button>
              ) : (
                <ScanInput onCode={(t) => start(t)} label="扫设备二维码开始" placeholder="或输入设备序列号" paused={busy} />
              )}
              <div className="m-muted m-small">开始时记录到场时间（允许定位时记录位置）。</div>
              <button className="m-btn block" onClick={() => setNotFound(true)}><MapPinOff size={16} />现场找不到设备</button>
            </>
          ) : (
            <>
              <Field label="现场情况（必填）"><VoiceTextarea rows={3} value={desc} onChange={setDesc} placeholder="如：科室说已搬走，去向不明" /></Field>
              <Field label="现场照片"><PhotoPicker files={photos} onChange={setPhotos} max={4} /></Field>
              <div className="m-muted m-small">提交后本计划完成，系统生成在用设备核对任务。</div>
              <div className="m-actions">
                <button className="m-btn" onClick={() => setNotFound(false)}>返回</button>
                <button className="m-btn danger" disabled={busy} onClick={() => void submitNotFound()}>{busy ? '提交中…' : '提交'}</button>
              </div>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

// ==========================================================
// 执行：#/inspect/:recordId
// ==========================================================
type Res = 'OK' | 'NG' | 'NA';
type Transfer = 'NONE' | 'ISSUE' | 'REPAIR';
interface Row { result: Res; value: string; text_value: string; description: string; action: string; photo_ids: number[]; transfer_to: Transfer }
interface Tool { ref_tool_name: string; ref_tool_no: string; ref_tool_cert_no: string; ref_tool_cert_expire: string }
const EMPTY_ROW: Row = { result: 'OK', value: '', text_value: '', description: '', action: '', photo_ids: [], transfer_to: 'NONE' };
const TRANSFER_LABEL: Record<Transfer, string> = { NONE: '不转', ISSUE: '转异常跟踪', REPAIR: '转维修工单' };
const REC_STATUS: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: '执行中', tone: 'warn' }, PENDING_CONFIRM: { label: '待院方确认', tone: 'warn' }, CONFIRMED: { label: '院方已确认', tone: 'ok' },
  UNCONFIRMED_CLOSED: { label: '未确认关闭', tone: 'warn' }, VOID: { label: '已作废', tone: 'bad' }, CLOSED: { label: '已关闭', tone: '' }, CORRECTION: { label: '更正记录', tone: '' },
};

const rangeText = (it: any) => {
  const u = it.unit ?? '';
  if (it.range_min != null && it.range_max != null) return `${it.range_min}～${it.range_max}${u}`;
  if (it.range_min != null) return `≥ ${it.range_min}${u}`;
  if (it.range_max != null) return `≤ ${it.range_max}${u}`;
  return u;
};
const numOf = (v: string) => (v.trim() === '' ? null : Number(v));
const toInput = (it: any, r: Row): CheckResultInput => ({
  check_item_id: it.id,
  result: r.result,
  value: it.result_type === 'NUMBER' ? numOf(r.value) : null,
  text_value: r.text_value.trim() || null,
  description: r.description.trim() || null,
  action: r.action.trim() || null,
  photo_ids: r.photo_ids,
  transfer_to: r.transfer_to,
});
/** 服务器记录 → 本机填写行；数值项超范围的“异常”是自动判定，本机仍记为正常（改回范围内即恢复正常） */
const rowOf = (it: any): Row => {
  const value = it.value == null ? '' : String(it.value);
  let result: Res = it.result ?? 'OK';
  if (it.result_type === 'NUMBER' && result === 'NG' && evaluateCheckItem(it, { check_item_id: it.id, result: 'OK', value: numOf(value) }) === 'NG') result = 'OK';
  return { result, value, text_value: it.text_value ?? '', description: it.description ?? '', action: it.action ?? '', photo_ids: it.photo_ids ?? [], transfer_to: it.transfer_to ?? 'NONE' };
};

export function InspectPage({ id }: { id: number }) {
  const { toast, me, can } = useApp();
  const [rec, setRec] = useState<any>(null);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Record<number, Row>>({});
  const [tool, setTool] = useState<Tool>({ ref_tool_name: '', ref_tool_no: '', ref_tool_cert_no: '', ref_tool_cert_expire: '' });
  const [note, setNote] = useState('');
  const [photoIds, setPhotoIds] = useState<number[]>([]);
  const [onlyNg, setOnlyNg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);
  const { requestId, reset } = useRequestId();
  const backupKey = `inspect:${id}`;

  const load = async () => {
    try {
      const r = await http<any>(`/inspection-records/${id}`);
      setRec(r);
      if (r.status === 'DRAFT') {
        const server: Record<number, Row> = Object.fromEntries((r.items ?? []).map((it: any) => [it.id, rowOf(it)]));
        // 本机未保存的填写优先（断网时填的内容不丢）
        const local = loadJson<any>(backupKey, null);
        setRows(local?.rows ? { ...server, ...local.rows } : server);
        setTool(local?.tool ?? { ref_tool_name: r.ref_tool_name ?? '', ref_tool_no: r.ref_tool_no ?? '', ref_tool_cert_no: r.ref_tool_cert_no ?? '', ref_tool_cert_expire: r.ref_tool_cert_expire ?? '' });
        setNote(local?.note ?? r.note ?? '');
        setPhotoIds(local?.photo_ids ?? r.photo_ids ?? []);
        setReady(true);
      }
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  useEffect(() => {
    if (ready) saveJson(backupKey, { rows, tool, note, photo_ids: photoIds });
  }, [rows, tool, note, photoIds, ready]);

  const items: any[] = rec?.items ?? [];
  const inputs = useMemo(() => items.map((it) => toInput(it, rows[it.id] ?? EMPTY_ROW)), [items, rows]);
  const evaluated = useMemo(() => new Map(items.map((it, i) => [it.id, evaluateCheckItem(it, inputs[i])])), [items, inputs]);
  const ngCount = [...evaluated.values()].filter((x) => x === 'NG').length;
  const naCount = [...evaluated.values()].filter((x) => x === 'NA').length;

  if (error) return <Page title="巡查养护"><div className="m-banner bad">{error}</div></Page>;
  if (!rec) return <Page title="巡查养护"><Empty>加载中…</Empty></Page>;
  if (rec.status !== 'DRAFT') return <RecordView rec={rec} />;
  const mine = rec.engineer_id === me.id || can('site.inspect') || can('site.manage');

  const setRow = (itemId: number, patch: Partial<Row>) => setRows((prev) => ({ ...prev, [itemId]: { ...(prev[itemId] ?? EMPTY_ROW), ...patch } }));
  const body = () => ({
    results: inputs,
    ref_tool_name: tool.ref_tool_name.trim() || undefined,
    ref_tool_no: tool.ref_tool_no.trim() || undefined,
    ref_tool_cert_no: tool.ref_tool_cert_no.trim() || undefined,
    ref_tool_cert_expire: tool.ref_tool_cert_expire || undefined,
    note: note.trim() || undefined,
    photo_ids: photoIds,
  });
  const badNumber = items.find((it) => it.result_type === 'NUMBER' && (rows[it.id]?.value ?? '').trim() !== '' && Number.isNaN(Number(rows[it.id]!.value)));
  const focus = (itemId: number) => {
    setOnlyNg(false);
    window.setTimeout(() => document.getElementById(`ci-${itemId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };

  const save = async () => {
    if (badNumber) { focus(badNumber.id); return toast(`“${badNumber.name}”请填写数字`); }
    setBusy(true);
    try {
      await http(`/inspection-records/${id}`, { method: 'PUT', body: body() });
      removeJson(backupKey);
      toast('已保存');
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (badNumber) { focus(badNumber.id); return toast(`“${badNumber.name}”请填写数字`); }
    const v = validateCheckResults(items, inputs);
    if (v.length) {
      const itemId = Number(String(v[0].field).split('.')[1]);
      if (itemId) focus(itemId);
      return toast(v[0].message);
    }
    if (rec.kind === 'SENSOR') {
      if (!tool.ref_tool_name.trim() || !tool.ref_tool_cert_expire) return toast('请填写参考仪器及证书有效期');
      if (tool.ref_tool_cert_expire < todayStr()) return toast(`参考仪器证书已于 ${tool.ref_tool_cert_expire} 过期，请先送检`);
    }
    if (!window.confirm(`提交后不能修改。共 ${items.length} 项，异常 ${ngCount} 项${naCount ? `，不适用 ${naCount} 项` : ''}，确认提交？`)) return;
    setBusy(true);
    try {
      const done = await http<any>(`/inspection-records/${id}/submit`, { method: 'POST', requestId, body: body() });
      removeJson(backupKey);
      // 不需要院方确认（默认）：提交即完成，回到计划列表
      if (done?.status === 'CONFIRMED') {
        toast(`已提交，计划已完成${ngCount ? `；${ngCount} 项异常已按去向转出` : ''}`);
        go('#/plans');
        return;
      }
      toast(ngCount ? `已提交，${ngCount} 项异常已按去向转出` : '已提交');
      go(`#/confirm-sign/INSPECTION/${id}`);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  // 按检查项分组显示
  const groups: Array<[string, any[]]> = [];
  for (const it of items) {
    if (onlyNg && evaluated.get(it.id) !== 'NG') continue;
    const g = it.item_group || '';
    const last = groups[groups.length - 1];
    if (last && last[0] === g) last[1].push(it);
    else groups.push([g, [it]]);
  }

  return (
    <Page
      title={rec.kind_label}
      actions={mine ? (
        <>
          <button className="m-btn" disabled={busy} onClick={() => void save()}>保存草稿</button>
          <button className="m-btn primary m-grow" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : `提交${ngCount ? `（异常 ${ngCount}）` : ''}`}</button>
        </>
      ) : undefined}
    >
      <RecordHeader rec={rec} />
      <MobileSopCard sop={rec.sop} />
      {!mine && <div className="m-banner">只有执行人、本院驻场或运维负责人可以填写</div>}
      <div className="m-row between">
        <span className="m-muted">共 {items.length} 项精简必查，默认正常；可点开查看每项 SOP 标准或随手拍照留痕{ngCount ? <>；<span style={{ color: 'var(--ew-error)' }}>异常 {ngCount}</span></> : ''}{naCount ? `；不适用 ${naCount}` : ''}</span>
        {ngCount > 0 && <button className={`m-chip ${onlyNg ? 'on' : ''}`} onClick={() => setOnlyNg(!onlyNg)}>只看异常</button>}
      </div>

      {rec.kind === 'SENSOR' && (
        <Card title="参考仪器">
          <div className="m-grid2">
            <Field label="仪器名称"><input className="m-input" value={tool.ref_tool_name} onChange={(e) => setTool({ ...tool, ref_tool_name: e.target.value })} /></Field>
            <Field label="仪器编号"><input className="m-input" value={tool.ref_tool_no} onChange={(e) => setTool({ ...tool, ref_tool_no: e.target.value })} /></Field>
            <Field label="证书编号"><input className="m-input" value={tool.ref_tool_cert_no} onChange={(e) => setTool({ ...tool, ref_tool_cert_no: e.target.value })} /></Field>
            <Field label="证书有效期至"><input className="m-input" type="date" value={tool.ref_tool_cert_expire} onChange={(e) => setTool({ ...tool, ref_tool_cert_expire: e.target.value })} /></Field>
          </div>
          {tool.ref_tool_cert_expire && tool.ref_tool_cert_expire < todayStr() && <div className="m-banner bad" style={{ marginTop: 8 }}>证书已过期，不能提交，请先送检</div>}
        </Card>
      )}

      <Card>
        {groups.length === 0 && <Empty>没有异常项</Empty>}
        {groups.map(([g, list], gi) => (
          <React.Fragment key={`${g}-${gi}`}>
            {g && <div className="m-group-title">{g}</div>}
            {list.map((it) => (
              <React.Fragment key={it.id}><CheckRow it={it} row={rows[it.id] ?? EMPTY_ROW} result={evaluated.get(it.id) ?? 'OK'} recordId={id} disabled={!mine} onChange={(patch) => setRow(it.id, patch)} /></React.Fragment>
            ))}
          </React.Fragment>
        ))}
      </Card>

      <Card title="备注与现场照片 / 附件（可选）">
        <div className="m-stack">
          <VoiceTextarea rows={2} value={note} onChange={setNote} placeholder="其他需要说明的情况" />
          <UploadPhotos ids={photoIds} onChange={setPhotoIds} upload={(f) => uploadAttachment('SITE_RECORD', id, 'SITE_PHOTO', f).then((a) => a.id)} max={8} disabled={!mine} />
          {mine && (
            <>
              <button
                type="button"
                className="m-btn sm"
                disabled={docBusy}
                onClick={() => docInputRef.current?.click()}
              >
                <Paperclip size={14} />{docBusy ? '上传附件中…' : '上传文档附件（PDF / 截图 / 表格）'}
              </button>
              <input
                ref={docInputRef}
                type="file"
                accept=".pdf,.docx,.xlsx,image/*"
                multiple
                hidden
                onChange={async (e) => {
                  const files = Array.from(e.target.files ?? []) as File[];
                  e.target.value = '';
                  if (!files.length) return;
                  setDocBusy(true);
                  try {
                    const added: number[] = [];
                    for (const f of files) added.push((await uploadAttachment('SITE_RECORD', id, 'SITE_PHOTO', f)).id);
                    setPhotoIds((prev) => Array.from(new Set([...prev, ...added])));
                    toast(`已上传 ${added.length} 份留痕附件`);
                  } catch (err: any) {
                    toast(err.message);
                  } finally {
                    setDocBusy(false);
                  }
                }}
              />
            </>
          )}
        </div>
      </Card>
    </Page>
  );
}

function RecordHeader({ rec }: { rec: any }) {
  const st = REC_STATUS[rec.status] ?? { label: rec.status, tone: '' };
  return (
    <Card>
      <div className="m-row between">
        <div className="m-strong m-grow">{rec.model_name} <span className="m-mono">{rec.device_sn}</span></div>
        <span className={`m-pill ${st.tone}`}>{st.label}</span>
      </div>
      <div className="m-muted">{[rec.terminal_customer_name, rec.location].filter(Boolean).join(' · ')}</div>
      <div className="m-muted m-small">{rec.record_no} · {rec.engineer_name} · 开始 {shortTime(rec.started_at)}{rec.submitted_at ? ` · 提交 ${shortTime(rec.submitted_at)}` : ''}</div>
    </Card>
  );
}

function CheckRow({ it, row, result, recordId, disabled, onChange }: { it: any; row: Row; result: Res; recordId: number; disabled: boolean; onChange: (patch: Partial<Row>) => void }) {
  const autoNg = it.result_type === 'NUMBER' && row.result !== 'NG' && result === 'NG';
  const hasTrace = row.photo_ids.length > 0 || row.text_value.trim() !== '';
  const [showSop, setShowSop] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const traceOpen = showTrace || hasTrace;

  return (
    <div id={`ci-${it.id}`} className={`m-check-item ${result === 'NG' ? 'ng' : result === 'NA' ? 'na' : ''}`}>
      <div className="m-row between" style={{ alignItems: 'flex-start' }}>
        <div className="m-grow">
          <span className="m-muted">{it.seq}.</span> <span style={{ fontWeight: 500 }}>{it.name}</span> {it.is_key ? <span className="m-pill bad">关键</span> : null}
        </div>
        {(it.standard || it.abnormal_guide) && (
          <button type="button" className={`m-chip ${showSop ? 'on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setShowSop((v) => !v)}>
            {showSop ? '收起 SOP' : 'SOP 标准'}
          </button>
        )}
      </div>

      {showSop && (it.standard || it.abnormal_guide) && (
        <div className="m-banner info" style={{ margin: '6px 0', fontSize: 12 }}>
          {it.standard && <div><b>操作与合格标准：</b>{it.standard}</div>}
          {it.abnormal_guide && <div style={{ marginTop: 4 }}><b>异常处置指引：</b>{it.abnormal_guide}</div>}
        </div>
      )}

      {it.evidence_hint && result === 'OK' && (
        <div className="m-muted m-small" style={{ color: 'var(--ew-secondary)' }}>📷 {it.evidence_hint}</div>
      )}

      {it.result_type === 'NUMBER' && row.result !== 'NA' && (
        <div className="m-row">
          <input className="m-input m-grow" inputMode="decimal" value={row.value} disabled={disabled} placeholder={`合格 ${rangeText(it)}`} onChange={(e) => onChange({ value: e.target.value })} />
          {it.unit && <span className="m-muted">{it.unit}</span>}
        </div>
      )}
      {autoNg && <div className="m-small" style={{ color: 'var(--ew-error)' }}>超出合格范围（{rangeText(it)}），判为异常</div>}
      {it.result_type === 'TEXT' && row.result !== 'NA' && (
        <input className="m-input" value={row.text_value} disabled={disabled} placeholder="记录内容（可选）" onChange={(e) => onChange({ text_value: e.target.value })} />
      )}

      <div className="m-row between" style={{ gap: 8 }}>
        <div className="m-seg m-grow">
          <button type="button" disabled={disabled} className={result === 'OK' ? 'on' : ''} onClick={() => onChange({ result: 'OK' })}>正常</button>
          <button type="button" disabled={disabled} className={result === 'NG' ? 'on bad' : ''} onClick={() => onChange({ result: 'NG' })}>异常</button>
          <button type="button" disabled={disabled} className={result === 'NA' ? 'on na' : ''} onClick={() => onChange({ result: 'NA' })}>不适用</button>
        </div>
        {result === 'OK' && !disabled && (
          <button
            type="button"
            className={`m-chip ${traceOpen ? 'on' : ''}`}
            style={{ whiteSpace: 'nowrap', fontSize: 12 }}
            onClick={() => setShowTrace((v) => !v)}
          >
            <Camera size={13} style={{ marginRight: 3, verticalAlign: -2 }} />
            {row.photo_ids.length ? `留痕(${row.photo_ids.length})` : '留痕'}
          </button>
        )}
      </div>

      {result === 'OK' && traceOpen && (
        <div className="m-stack" style={{ marginTop: 6, padding: 8, borderRadius: 8, background: 'var(--ew-surface-low)' }}>
          {it.result_type !== 'TEXT' && (
            <input
              className="m-input"
              value={row.text_value}
              disabled={disabled}
              placeholder="随手记读数或现场情况（可选，如 4.2℃ / 抽检 A01、B02）"
              onChange={(e) => onChange({ text_value: e.target.value })}
            />
          )}
          <UploadPhotos
            ids={row.photo_ids}
            onChange={(ids) => onChange({ photo_ids: ids })}
            upload={(f) => uploadAttachment('SITE_RECORD', recordId, 'SITE_PHOTO', f).then((a) => a.id)}
            max={4}
            disabled={disabled}
          />
        </div>
      )}

      {result === 'NG' && (
        <>
          {it.abnormal_guide && <div className="m-banner warn" style={{ margin: '6px 0', fontSize: 12 }}><b>SOP 处置指引：</b>{it.abnormal_guide}</div>}
          <Field label="异常说明（必填）"><VoiceTextarea rows={2} value={row.description} onChange={(v) => onChange({ description: v })} placeholder="看到了什么问题" /></Field>
          <Field label="照片（必填）">
            <UploadPhotos ids={row.photo_ids} onChange={(ids) => onChange({ photo_ids: ids })} upload={(f) => uploadAttachment('SITE_RECORD', recordId, 'SITE_PHOTO', f).then((a) => a.id)} max={4} disabled={disabled} />
          </Field>
          <Field label="现场处置（必填）"><VoiceTextarea rows={2} value={row.action} onChange={(v) => onChange({ action: v })} placeholder="现场做了什么处理" /></Field>
          <Field label={it.is_key ? '去向（关键项必选）' : '去向（可选）'}>
            <div className="m-chips">
              {(['NONE', 'ISSUE', 'REPAIR'] as Transfer[]).filter((t) => !(it.is_key && t === 'NONE')).map((t) => (
                <button type="button" key={t} disabled={disabled} className={`m-chip ${row.transfer_to === t ? 'on' : ''}`} onClick={() => onChange({ transfer_to: t })}>{TRANSFER_LABEL[t]}</button>
              ))}
            </div>
          </Field>
        </>
      )}
    </div>
  );
}

/** 已提交 / 已作废 / 找不到设备的记录：只读 */
function RecordView({ rec }: { rec: any }) {
  const items: any[] = rec.items ?? [];
  const ng = items.filter((it) => it.result === 'NG');
  const na = items.filter((it) => it.result === 'NA');
  const okTraced = items.filter((it) => it.result === 'OK' && ((it.photo_ids?.length ?? 0) > 0 || it.text_value));
  const confirmations: any[] = rec.confirmations ?? [];
  const last = confirmations[confirmations.length - 1];
  const attMap = new Map<number, any>((rec.attachments ?? []).map((a: any) => [a.id, a]));
  const docAtts = (rec.photo_ids ?? []).map((pid: number) => attMap.get(pid)).filter((a: any) => a && !String(a.mime ?? '').startsWith('image/'));
  const imgIds = (rec.photo_ids ?? []).filter((pid: number) => {
    const a = attMap.get(pid);
    return !a || String(a.mime ?? '').startsWith('image/');
  });
  return (
    <Page title={rec.record_no}>
      <RecordHeader rec={rec} />
      <MobileSopCard sop={rec.sop} />
      {rec.status === 'VOID' && <div className="m-banner bad">已作废：{rec.void_reason}</div>}
      {rec.entry_mode === 'BATCH' && <div className="m-banner info">一键批量完成：检查项全部正常，由执行人确认提交</div>}
      {rec.corrects_record_id && <div className="m-banner info">更正记录（原记录 <a href={`#/inspect/${rec.corrects_record_id}`}>#{rec.corrects_record_id}</a>）：{rec.correct_reason}</div>}
      {rec.outcome === 'DEVICE_NOT_FOUND' ? (
        <Card title="现场找不到设备">
          <p style={{ margin: 0 }}>{rec.note}</p>
          <PhotoThumbs ids={rec.photo_ids ?? []} />
        </Card>
      ) : (
        <Card title={`${rec.kind_label}结果`} count={`${items.length} 项`}>
          <div className={`m-banner ${ng.length ? 'bad' : 'ok'}`}>{ng.length ? `异常 ${ng.length} 项` : '全部正常'}{na.length ? `，不适用 ${na.length} 项` : ''}</div>
          {ng.map((it) => (
            <div key={it.id} className="m-check-item">
              <div>{it.name} {it.is_key ? <span className="m-pill bad">关键</span> : null} {it.value != null ? <span className="m-muted">{it.value}{it.unit ?? ''}</span> : null}</div>
              <div className="m-muted">说明：{it.description}</div>
              <div className="m-muted">处置：{it.action}</div>
              {it.transfer_to !== 'NONE' && <div className="m-muted">{TRANSFER_LABEL[it.transfer_to as Transfer]}{it.transfer_ref_id ? (it.transfer_to === 'REPAIR' ? <> · <a href={`#/repair/${it.transfer_ref_id}`}>查看工单</a></> : <> · <a href="#/issues">查看异常</a></>) : ''}</div>}
              <PhotoThumbs ids={it.photo_ids ?? []} />
            </div>
          ))}
          {okTraced.map((it) => (
            <div key={it.id} className="m-check-item">
              <div>{it.name} <span className="m-pill ok">正常留痕</span></div>
              {it.text_value && <div className="m-muted m-small">备注：{it.text_value}</div>}
              <PhotoThumbs ids={it.photo_ids ?? []} />
            </div>
          ))}
          {items.filter((it) => it.result_type === 'NUMBER' && it.result !== 'NG' && it.value != null).map((it) => (
            <div key={it.id} className="m-muted m-small">{it.name}：{it.value}{it.unit ?? ''}</div>
          ))}
          {rec.kind === 'SENSOR' && <div className="m-muted m-small">参考仪器：{rec.ref_tool_name} {rec.ref_tool_no} · 证书 {rec.ref_tool_cert_no} 有效期至 {rec.ref_tool_cert_expire}</div>}
          {rec.note && <div className="m-muted">备注：{rec.note}</div>}
          <PhotoThumbs ids={imgIds} />
          {docAtts.map((a: any) => (
            <a key={a.id} className="m-btn sm" href={`/api/attachments/${a.id}/download`} target="_blank" rel="noreferrer">
              <Paperclip size={14} />{a.file_name}
            </a>
          ))}
        </Card>
      )}
      {confirmations.length > 0 && last.mode !== 'NONE' && (
        <Card title="院方确认">
          <div className="m-row between">
            <span>{last.mode === 'SIGNATURE' ? '现场签名' : last.mode === 'NONE' ? '按设置无需院方确认' : '短信确认'}{last.signer_name ? ` · ${last.signer_name}` : ''}{last.batch_size > 1 ? ` · 同批 ${last.batch_size} 条` : ''}</span>
            <span className={`m-pill ${CONFIRM_STATUS[last.status]?.tone ?? ''}`}>{CONFIRM_STATUS[last.status]?.label ?? last.status}</span>
          </div>
          {last.objection && <div className="m-banner bad" style={{ marginTop: 6 }}>院方意见：{last.objection}</div>}
        </Card>
      )}
      {(rec.corrections ?? []).length > 0 && (
        <Card title="更正记录">
          <div className="m-list">{rec.corrections.map((c: any) => <Item key={c.id} href={`#/inspect/${c.id}`} title={c.record_no} sub={`${c.correct_reason ?? ''} · ${shortTime(c.submitted_at)}`} />)}</div>
        </Card>
      )}
      <div className="m-actions">
        {rec.status === 'PENDING_CONFIRM' && <button className="m-btn primary" onClick={() => go(`#/confirm-sign/INSPECTION/${rec.id}`)}>院方确认</button>}
        {rec.outcome !== 'DEVICE_NOT_FOUND' && <a className="m-btn" href={`/api/inspection-records/${rec.id}/print`} target="_blank" rel="noreferrer"><Printer size={16} />打印记录</a>}
      </div>
      {['PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED'].includes(rec.status) && <div className="m-muted m-small">已提交的记录不能修改；录错请在电脑端追加更正记录。</div>}
    </Page>
  );
}
