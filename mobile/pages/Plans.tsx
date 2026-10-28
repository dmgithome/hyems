// 巡查养护（S6 需求 6、7）：我的计划（按医院分组、按截止日排序，逾期标红）→ 扫设备码开始（记录到场时间与定位）→
// 逐项执行（默认正常，只点异常；数值超范围自动判异常；异常须说明、照片、现场处置；关键项异常选去向）→ 提交 → 院方确认。
// 现场找不到设备：说明 + 照片，生成在用设备核对任务。执行中的内容存本机，断网不丢。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPinOff, Printer } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { evaluateCheckItem, validateCheckResults, type CheckResultInput } from '../../shared/domain/siteOps';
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
  const overdue = (plans ?? []).filter((p) => p.status === 'OVERDUE' || p.due_date < todayStr()).length;

  const onScan = (text: string) => {
    const sn = snOf(text).toUpperCase();
    const hits = (plans ?? []).filter((p) => String(p.device_sn ?? '').toUpperCase() === sn);
    if (hits.length === 0) {
      navigator.vibrate?.([80, 60, 80]);
      return toast(`${sn} 没有待执行的巡查养护计划`);
    }
    setSheet({ plans: hits, code: text });
  };

  return (
    <Page title="我的巡查养护">
      {error && <div className="m-banner bad">{error}</div>}
      {stale && <div className="m-banner">网络不通，显示的是上次加载的计划</div>}
      {plans && plans.length > 0 && <ScanInput onCode={onScan} label="扫设备码开始" placeholder="或输入设备序列号" />}

      {drafts.length > 0 && (
        <Card title="执行中" count={drafts.length}>
          <div className="m-list">
            {drafts.map((r) => <Item key={r.id} href={`#/inspect/${r.id}`} title={`${r.kind_label} · ${r.model_name ?? ''}`} sub={`${r.device_sn} · ${r.terminal_customer_name ?? ''} · 开始 ${shortTime(r.started_at)}`} right={<span className="m-pill warn">继续</span>} />)}
          </div>
        </Card>
      )}
      {waiting.length > 0 && (
        <Card title="待院方确认" count={waiting.length}>
          <div className="m-list">
            {waiting.map((r) => <Item key={r.id} href={`#/confirm-sign/INSPECTION/${r.id}`} title={`${r.record_no} · ${r.kind_label}`} sub={`${r.device_sn} · ${r.terminal_customer_name ?? ''} · 提交 ${shortTime(r.submitted_at)}`} right={<span className={`m-pill ${CONFIRM_STATUS.SENT.tone}`}>{r.outcome === 'HAS_ISSUE' ? '有异常' : '正常'}</span>} />)}
          </div>
        </Card>
      )}

      {!plans && !error ? <Empty>加载中…</Empty> : plans?.length === 0 ? <Empty>没有待执行的巡查养护计划</Empty> : plans && (
        <>
          <div className="m-muted">共 {plans.length} 项{overdue ? <>，<span style={{ color: 'var(--ew-error)' }}>已逾期 {overdue} 项</span></> : ''}</div>
          {groups.map(([hospital, list]) => (
            <Card key={hospital} title={hospital} count={`${list.length} 项`}>
              <div className="m-list">
                {list.map((p) => (
                  <Item
                    key={p.id}
                    onClick={() => setSheet({ plans: [p], code: null })}
                    title={<>{p.kind_label} · {p.model_name}</>}
                    sub={`${p.device_sn}${p.location ? ` · ${p.location}` : ''} · 截止 ${shortTime(p.due_date)}`}
                    right={<DuePill due={p.due_date} status={p.status} />}
                  />
                ))}
              </div>
            </Card>
          ))}
        </>
      )}
      <PlanSheet data={sheet} onClose={() => setSheet(null)} onChanged={async () => { setSheet(null); await load(); }} />
    </Page>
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
  const { toast, me } = useApp();
  const [rec, setRec] = useState<any>(null);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Record<number, Row>>({});
  const [tool, setTool] = useState<Tool>({ ref_tool_name: '', ref_tool_no: '', ref_tool_cert_no: '', ref_tool_cert_expire: '' });
  const [note, setNote] = useState('');
  const [photoIds, setPhotoIds] = useState<number[]>([]);
  const [onlyNg, setOnlyNg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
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
  const mine = rec.engineer_id === me.id;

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
      await http(`/inspection-records/${id}/submit`, { method: 'POST', requestId, body: body() });
      removeJson(backupKey);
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
      {!mine && <div className="m-banner">只有执行人 {rec.engineer_name} 可以填写</div>}
      <div className="m-row between">
        <span className="m-muted">共 {items.length} 项，默认正常，只点有问题的{ngCount ? <>；<span style={{ color: 'var(--ew-error)' }}>异常 {ngCount}</span></> : ''}{naCount ? `；不适用 ${naCount}` : ''}</span>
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

      <Card title="备注与现场照片（可选）">
        <div className="m-stack">
          <VoiceTextarea rows={2} value={note} onChange={setNote} placeholder="其他需要说明的情况" />
          <UploadPhotos ids={photoIds} onChange={setPhotoIds} upload={(f) => uploadAttachment('SITE_RECORD', id, 'SITE_PHOTO', f).then((a) => a.id)} max={6} disabled={!mine} />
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
  return (
    <div id={`ci-${it.id}`} className={`m-check-item ${result === 'NG' ? 'ng' : result === 'NA' ? 'na' : ''}`}>
      <div>
        <span className="m-muted">{it.seq}.</span> {it.name} {it.is_key ? <span className="m-pill bad">关键</span> : null}
        {it.standard && <div className="m-muted m-small">{it.standard}</div>}
      </div>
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
      <div className="m-seg">
        <button type="button" disabled={disabled} className={result === 'OK' ? 'on' : ''} onClick={() => onChange({ result: 'OK' })}>正常</button>
        <button type="button" disabled={disabled} className={result === 'NG' ? 'on bad' : ''} onClick={() => onChange({ result: 'NG' })}>异常</button>
        <button type="button" disabled={disabled} className={result === 'NA' ? 'on na' : ''} onClick={() => onChange({ result: 'NA' })}>不适用</button>
      </div>
      {result === 'NG' && (
        <>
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
  const confirmations: any[] = rec.confirmations ?? [];
  const last = confirmations[confirmations.length - 1];
  return (
    <Page title={rec.record_no}>
      <RecordHeader rec={rec} />
      {rec.status === 'VOID' && <div className="m-banner bad">已作废：{rec.void_reason}</div>}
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
          {items.filter((it) => it.result_type === 'NUMBER' && it.result !== 'NG' && it.value != null).map((it) => (
            <div key={it.id} className="m-muted m-small">{it.name}：{it.value}{it.unit ?? ''}</div>
          ))}
          {rec.kind === 'SENSOR' && <div className="m-muted m-small">参考仪器：{rec.ref_tool_name} {rec.ref_tool_no} · 证书 {rec.ref_tool_cert_no} 有效期至 {rec.ref_tool_cert_expire}</div>}
          {rec.note && <div className="m-muted">备注：{rec.note}</div>}
          <PhotoThumbs ids={rec.photo_ids ?? []} />
        </Card>
      )}
      {confirmations.length > 0 && (
        <Card title="院方确认">
          <div className="m-row between">
            <span>{last.mode === 'SIGNATURE' ? '现场签名' : '短信确认'}{last.signer_name ? ` · ${last.signer_name}` : ''}</span>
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
