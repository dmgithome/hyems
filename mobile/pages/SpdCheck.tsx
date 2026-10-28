// 驻场月度 SPD 对接核查（S6 需求 16）：日清差异、月结对账（三方确认附件）、近效期 / 库存下限 / 离线故障三类预警推送（各附截图）；
// 保存、提交、发现问题转异常跟踪。另含驻场登记新进人员（7 天内未考核合格会提醒驻场与讲师）。
import React, { useEffect, useRef, useState } from 'react';
import { Paperclip, UserPlus } from 'lucide-react';
import { SEVERITY_LABELS, validateSpdCheck, type Severity } from '../../shared/domain/siteOps';
import { attachmentUrl, http, shortTime, shouldRenewRequestId, uploadAttachment, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, Sheet, VoiceTextarea, useApp } from '../ui';

const PUSHES = [
  { key: 'push_expiry', label: '近效期预警已推送到 SPD' },
  { key: 'push_low_stock', label: '库存下限预警已推送到 SPD' },
  { key: 'push_offline', label: '离线故障预警已推送到 SPD' },
] as const;

/** 单个附件（截图 / 对账单）：选好即上传 */
function SingleAttach({ value, onChange, upload, accept = 'image/*', disabled }: { value: number | null; onChange: (id: number | null) => void; upload: (f: File) => Promise<number>; accept?: string; disabled?: boolean }) {
  const { toast } = useApp();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="m-row">
      {value ? <a className="m-btn sm" href={attachmentUrl(value)} target="_blank" rel="noreferrer"><Paperclip size={14} />查看</a> : <span className="m-muted m-small">未上传</span>}
      {!disabled && (
        <button type="button" className="m-btn sm" disabled={busy} onClick={() => ref.current?.click()}>{busy ? '上传中…' : value ? '重新上传' : '上传截图'}</button>
      )}
      <input ref={ref} type="file" accept={accept} hidden onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusy(true);
        try {
          onChange(await upload(file));
        } catch (err: any) {
          toast(`上传失败：${err.message}`);
        } finally {
          setBusy(false);
        }
      }} />
    </div>
  );
}

export function SpdCheckPage({ id }: { id: number | null }) {
  return id ? <SpdCheckDetail id={id} /> : <SpdCheckList />;
}

/** #/spd-check/:id：按 ID 读取核查记录（不限于我驻场的医院；填写权限由服务端判断） */
function SpdCheckDetail({ id }: { id: number }) {
  const [check, setCheck] = useState<any>(null);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      setCheck(await http<any>(`/spd-checks/${id}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);
  if (error) return <Page title="SPD 对接核查"><div className="m-banner bad">{error}</div></Page>;
  if (!check) return <Page title="SPD 对接核查"><Empty>加载中…</Empty></Page>;
  return <SpdCheckForm check={check} onSaved={load} />;
}

function SpdCheckList() {
  const { toast } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [staffOpen, setStaffOpen] = useState(false);
  useEffect(() => {
    http<any[]>('/spd-checks?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);

  const pending = (rows ?? []).filter((c) => c.status !== 'SUBMITTED');
  const done = (rows ?? []).filter((c) => c.status === 'SUBMITTED');
  return (
    <Page title="SPD 对接核查" right={<button className="m-btn sm" onClick={() => setStaffOpen(true)}><UserPlus size={14} />新进人员</button>}>
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>没有核查待办（每月 5 日为驻场医院生成上月核查）</Empty> : rows && (
        <>
          {pending.length > 0 && (
            <Card title="待填写" count={pending.length}>
              <div className="m-list">{pending.map((c) => <Item key={c.id} href={`#/spd-check/${c.id}`} title={`${c.month} · ${c.terminal_customer_name}`} sub={c.checker_name ? `${c.checker_name} 已保存草稿` : '未填写'} right={<span className="m-pill warn">待提交</span>} />)}</div>
            </Card>
          )}
          {done.length > 0 && (
            <Card title="已提交" count={done.length}>
              <div className="m-list">{done.map((c) => <Item key={c.id} href={`#/spd-check/${c.id}`} title={`${c.month} · ${c.terminal_customer_name}`} sub={`${c.checker_name ?? ''} 提交于 ${shortTime(c.submitted_at)}`} right={<span className="m-pill ok">已提交</span>} />)}</div>
            </Card>
          )}
        </>
      )}
      {staffOpen && <NewStaffSheet onClose={() => setStaffOpen(false)} preferIds={(rows ?? []).map((c) => c.terminal_customer_id)} onDone={() => toast('已登记，7 天内未考核合格会提醒')} />}
    </Page>
  );
}

function SpdCheckForm({ check, onSaved }: { check: any; onSaved: () => Promise<void> }) {
  const { toast } = useApp();
  const init = () => ({
    daily_diff_total: check.daily_diff_total == null ? '' : String(check.daily_diff_total),
    daily_diff_same_day: check.daily_diff_same_day == null ? '' : String(check.daily_diff_same_day),
    monthly_reconciled: Boolean(check.monthly_reconciled), monthly_attachment_id: check.monthly_attachment_id ?? null,
    push_expiry: Boolean(check.push_expiry), push_expiry_attachment_id: check.push_expiry_attachment_id ?? null,
    push_low_stock: Boolean(check.push_low_stock), push_low_stock_attachment_id: check.push_low_stock_attachment_id ?? null,
    push_offline: Boolean(check.push_offline), push_offline_attachment_id: check.push_offline_attachment_id ?? null,
    note: check.note ?? '',
  });
  const [f, setF] = useState<any>(init);
  const [busy, setBusy] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issue, setIssue] = useState({ description: '', severity: 'MEDIUM' as Severity });
  const { requestId, reset } = useRequestId();
  const readOnly = check.status === 'SUBMITTED';
  const upload = (file: File) => uploadAttachment('SPD_CHECK', check.id, 'SCREENSHOT', file).then((a) => a.id);
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const body = () => ({
    ...f,
    daily_diff_total: num(f.daily_diff_total), daily_diff_same_day: num(f.daily_diff_same_day),
    note: f.note.trim() || null,
  });

  const save = async (submit: boolean) => {
    const b = body();
    if ([b.daily_diff_total, b.daily_diff_same_day].some((x) => x != null && Number.isNaN(x))) return toast('差异数请填写数字');
    const v = validateSpdCheck(b, submit);
    if (v.length) return toast(v[0].message);
    if (submit && !window.confirm('提交后不能修改，确认提交？')) return;
    setBusy(true);
    try {
      await http(`/spd-checks/${check.id}${submit ? '/submit' : ''}`, { method: submit ? 'POST' : 'PUT', requestId: submit ? requestId : undefined, body: b });
      if (submit) reset();
      toast(submit ? '核查记录已提交' : '已保存');
      await onSaved();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const toIssue = async () => {
    if (!issue.description.trim()) return toast('请填写问题说明');
    setBusy(true);
    try {
      const r = await http<any>(`/spd-checks/${check.id}/to-issue`, { method: 'POST', requestId, body: { description: issue.description.trim(), severity: issue.severity } });
      toast(`已转异常跟踪 ${r.issue_no}，责任人 ${r.owner_name}`);
      setIssueOpen(false);
      setIssue({ description: '', severity: 'MEDIUM' });
      reset();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title={`${check.month} SPD 核查`}
      actions={readOnly ? undefined : (
        <>
          <button className="m-btn" disabled={busy} onClick={() => void save(false)}>保存</button>
          <button className="m-btn primary m-grow" disabled={busy} onClick={() => void save(true)}>{busy ? '提交中…' : '提交'}</button>
        </>
      )}
    >
      <Card>
        <div className="m-row between"><span className="m-strong">{check.terminal_customer_name}</span><span className={`m-pill ${readOnly ? 'ok' : 'warn'}`}>{readOnly ? '已提交' : '待提交'}</span></div>
        <div className="m-muted m-small">{check.month} 月{readOnly ? ` · ${check.checker_name ?? ''} 提交于 ${shortTime(check.submitted_at)}` : ''}</div>
      </Card>

      <Card title="日清">
        <div className="m-grid2">
          <Field label="日清差异总数"><input className="m-input" inputMode="numeric" disabled={readOnly} value={f.daily_diff_total} onChange={(e) => setF({ ...f, daily_diff_total: e.target.value })} /></Field>
          <Field label="其中当日处理"><input className="m-input" inputMode="numeric" disabled={readOnly} value={f.daily_diff_same_day} onChange={(e) => setF({ ...f, daily_diff_same_day: e.target.value })} /></Field>
        </div>
      </Card>

      <Card title="月结对账">
        <label className="m-check"><input type="checkbox" disabled={readOnly} checked={f.monthly_reconciled} onChange={(e) => setF({ ...f, monthly_reconciled: e.target.checked })} />月结对账已完成（三方确认）</label>
        {f.monthly_reconciled && <SingleAttach value={f.monthly_attachment_id} onChange={(v) => setF((p: any) => ({ ...p, monthly_attachment_id: v }))} upload={upload} accept="image/*,application/pdf" disabled={readOnly} />}
      </Card>

      <Card title="预警推送">
        {PUSHES.map((p) => (
          <div key={p.key} className="m-check-item">
            <label className="m-check"><input type="checkbox" disabled={readOnly} checked={f[p.key]} onChange={(e) => setF({ ...f, [p.key]: e.target.checked })} />{p.label}</label>
            {f[p.key] && <SingleAttach value={f[`${p.key}_attachment_id`]} onChange={(v) => setF((x: any) => ({ ...x, [`${p.key}_attachment_id`]: v }))} upload={upload} disabled={readOnly} />}
          </div>
        ))}
        <div className="m-muted m-small">勾选“已推送”的须上传截图。</div>
      </Card>

      <Card title="备注">
        <VoiceTextarea rows={2} value={f.note} onChange={(v) => setF({ ...f, note: v })} placeholder="其他情况（可选）" />
      </Card>

      <button className="m-btn block" onClick={() => { reset(); setIssueOpen(true); }}>发现问题，转异常跟踪</button>

      <Sheet open={issueOpen} title="转异常跟踪" onClose={() => setIssueOpen(false)}>
        <Field label="问题说明（必填）"><VoiceTextarea rows={3} value={issue.description} onChange={(v) => setIssue({ ...issue, description: v })} placeholder="如：离线故障预警 3 天未推送到 SPD" /></Field>
        <Field label="严重程度">
          <div className="m-seg">
            {(Object.entries(SEVERITY_LABELS) as Array<[Severity, string]>).map(([k, v]) => <button type="button" key={k} className={issue.severity === k ? `on ${k === 'HIGH' ? 'bad' : ''}` : ''} onClick={() => setIssue({ ...issue, severity: k })}>{v}</button>)}
          </div>
        </Field>
        <div className="m-muted m-small">责任人为该医院的默认运维工程师；期限按严重程度（高 3 天、中 7 天、低 30 天）。</div>
        <button className="m-btn primary block" disabled={busy} onClick={() => void toIssue()}>确认转出</button>
      </Sheet>
    </Page>
  );
}

/** 驻场登记新进人员 */
function NewStaffSheet({ onClose, onDone, preferIds }: { onClose: () => void; onDone: () => void; preferIds: number[] }) {
  const { toast, me } = useApp();
  const [hospitals, setHospitals] = useState<any[]>([]);
  const [tid, setTid] = useState(0);
  const [list, setList] = useState<any[]>([]);
  const [f, setF] = useState({ name: '', dept_name: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    http<any[]>('/site-profiles').then((rows) => {
      // 我驻场的医院排在前面
      const mine = (r: any) => preferIds.includes(r.terminal_customer_id) || (r.site_staff_names ?? []).includes(me.display_name);
      const sorted = [...rows].sort((a, b) => Number(mine(b)) - Number(mine(a)));
      setHospitals(sorted);
      if (sorted[0] && mine(sorted[0])) setTid(sorted[0].terminal_customer_id);
    }).catch(() => setHospitals([]));
  }, []);
  useEffect(() => {
    if (tid) http<any[]>(`/new-staff?terminal_customer_id=${tid}`).then(setList).catch(() => setList([]));
  }, [tid]);

  const submit = async () => {
    if (!tid) return toast('请选择医院');
    if (!f.name.trim()) return toast('请填写姓名');
    if (!/^1\d{10}$/.test(f.phone.trim())) return toast('请填写 11 位手机号');
    setBusy(true);
    try {
      await http('/new-staff', { method: 'POST', requestId, body: { terminal_customer_id: tid, name: f.name.trim(), dept_name: f.dept_name.trim() || null, phone: f.phone.trim() } });
      onDone();
      setF({ name: '', dept_name: f.dept_name, phone: '' });
      reset();
      setList(await http<any[]>(`/new-staff?terminal_customer_id=${tid}`).catch(() => list));
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title="新进人员登记" onClose={onClose}>
      <Field label="医院">
        <select className="m-input" value={tid} onChange={(e) => setTid(Number(e.target.value))}>
          <option value={0}>{hospitals.length ? '请选择' : '加载中…'}</option>
          {hospitals.map((h) => <option key={h.terminal_customer_id} value={h.terminal_customer_id}>{h.terminal_customer_name}</option>)}
        </select>
      </Field>
      <div className="m-grid2">
        <Field label="姓名"><input className="m-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="科室"><input className="m-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} /></Field>
      </div>
      <Field label="手机号"><input className="m-input" inputMode="numeric" maxLength={11} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      <div className="m-muted m-small">按手机号与培训考核关联；7 天内未考核合格会提醒驻场人员与讲师。</div>
      <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '登记中…' : '登记'}</button>
      {list.length > 0 && (
        <div className="m-list">
          {list.slice(0, 20).map((s) => <Item key={s.id} title={`${s.name}${s.dept_name ? ` · ${s.dept_name}` : ''}`} sub={`登记于 ${shortTime(s.registered_at)}`} right={<span className={`m-pill ${s.passed ? 'ok' : 'warn'}`}>{s.passed ? '已考核合格' : '待考核'}</span>} />)}
        </div>
      )}
    </Sheet>
  );
}
