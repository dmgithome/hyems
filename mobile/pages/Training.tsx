// 培训考核（S6 需求 14、15）：我的培训与新建；讲师端（签到二维码、签到名单实时刷新、补录、作废、现场照片、
// 逐人打分并预览是否合格、补考、更正成绩）；参训人免登录扫码签到 #/t/:token。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Camera, CheckCircle2, Copy, Plus, RefreshCw } from 'lucide-react';
import { DEVICE_CATEGORY_LABELS, examResult, type DeviceCategory, type ExamItem } from '../../shared/domain/siteOps';
import { go, http, maskPhone, shortTime, shouldRenewRequestId, uploadAttachment, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, PhotoThumbs, Sheet, VoiceTextarea, showToast, useApp } from '../ui';

const PHONE_RE = /^1\d{10}$/;
const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const timeText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
/** 签到窗口说明：开始前 30 分钟至结束后 2 小时 */
const windowText = (t: { start_at: string; minutes: number; signin_open?: boolean; open?: boolean }) => {
  if (t.signin_open ?? t.open) return '签到进行中';
  const start = Date.parse(t.start_at);
  return Date.now() < start - 30 * 60_000 ? `开始前 30 分钟开放签到（${timeText(new Date(start - 30 * 60_000).toISOString())}）` : '签到已结束';
};

// ==========================================================
// 我的培训 + 新建
// ==========================================================
export function TrainingListPage() {
  const { can } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    http<any[]>('/trainings?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="我的培训" right={can('site.training') ? <button className="m-btn sm primary" onClick={() => setCreating(true)}><Plus size={14} />新建</button> : undefined}>
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>还没有我讲的培训</Empty> : rows && (
        <Card>
          <div className="m-list">
            {rows.map((t) => (
              <Item
                key={t.id}
                href={`#/training/${t.id}`}
                title={t.topic}
                sub={`${t.terminal_customer_name}${t.dept_name ? ` · ${t.dept_name}` : ''} · ${timeText(t.start_at)} · 签到 ${t.counts.signed} 人，合格 ${t.counts.passed}/${t.counts.examined}`}
                right={t.signin_open ? <span className="m-pill ok">签到中</span> : undefined}
              />
            ))}
          </div>
        </Card>
      )}
      {creating && <TrainingNewSheet onClose={() => setCreating(false)} />}
    </Page>
  );
}

function TrainingNewSheet({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const [hospitals, setHospitals] = useState<Array<{ id: number; name: string }>>([]);
  const [f, setF] = useState({ terminal_customer_id: 0, dept_name: '', device_categories: [] as string[], topic: '', start_at: toLocalInput(new Date()), minutes: '60', place: '', material_version: '' });
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();
  useEffect(() => {
    http<any[]>('/site-profiles').then((rows) => setHospitals(rows.map((r) => ({ id: r.terminal_customer_id, name: r.terminal_customer_name })))).catch(() => setHospitals([]));
  }, []);
  const submit = async () => {
    if (!f.terminal_customer_id) return toast('请选择医院');
    if (!f.topic.trim()) return toast('请填写培训主题');
    if (!(Number(f.minutes) > 0)) return toast('请填写时长');
    setBusy(true);
    try {
      const t = await http<any>('/trainings', {
        method: 'POST', requestId,
        body: { ...f, topic: f.topic.trim(), dept_name: f.dept_name.trim() || null, place: f.place.trim() || null, material_version: f.material_version.trim() || null, minutes: Number(f.minutes), start_at: new Date(f.start_at).toISOString() },
      });
      toast(`已创建 ${t.training_no}`);
      go(`#/training/${t.id}`);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open title="新建培训" onClose={onClose}>
      <Field label="医院">
        <select className="m-input" value={f.terminal_customer_id} onChange={(e) => setF({ ...f, terminal_customer_id: Number(e.target.value) })}>
          <option value={0}>{hospitals.length ? '请选择' : '加载中…'}</option>
          {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
      </Field>
      <Field label="科室"><input className="m-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} /></Field>
      <Field label="设备类别">
        <div className="m-chips">
          {(Object.entries(DEVICE_CATEGORY_LABELS) as Array<[DeviceCategory, string]>).map(([k, v]) => (
            <button type="button" key={k} className={`m-chip ${f.device_categories.includes(k) ? 'on' : ''}`} onClick={() => setF({ ...f, device_categories: f.device_categories.includes(k) ? f.device_categories.filter((x) => x !== k) : [...f.device_categories, k] })}>{v}</button>
          ))}
        </div>
      </Field>
      <Field label="主题"><input className="m-input" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} placeholder="如：高值柜取用与归还操作" /></Field>
      <div className="m-grid2">
        <Field label="开始时间"><input className="m-input" type="datetime-local" value={f.start_at} onChange={(e) => setF({ ...f, start_at: e.target.value })} /></Field>
        <Field label="时长（分钟）"><input className="m-input" inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field>
        <Field label="地点"><input className="m-input" value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} /></Field>
        <Field label="材料版本"><input className="m-input" value={f.material_version} onChange={(e) => setF({ ...f, material_version: e.target.value })} /></Field>
      </div>
      <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '创建中…' : '创建并生成签到码'}</button>
    </Sheet>
  );
}

// ==========================================================
// 讲师端 #/training/:id
// ==========================================================
type AttSheet = { kind: 'score' | 'correct' | 'void'; a: any } | { kind: 'add' } | null;

export function TrainingPage({ id }: { id: number }) {
  const { toast, me, can } = useApp();
  const [t, setT] = useState<any>(null);
  const [error, setError] = useState('');
  const [qr, setQr] = useState('');
  const [sheet, setSheet] = useState<AttSheet>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    try {
      setT(await http<any>(`/trainings/${id}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);
  // 签到进行中每 15 秒刷新名单
  useEffect(() => {
    if (!t?.signin_open) return;
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [t?.signin_open]);
  useEffect(() => {
    if (t?.signin_url) QRCode.toDataURL(t.signin_url, { margin: 1, width: 480, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''));
  }, [t?.signin_url]);

  if (error) return <Page title="培训"><div className="m-banner bad">{error}</div></Page>;
  if (!t) return <Page title="培训"><Empty>加载中…</Empty></Page>;
  const trainer = can('site.training') && (t.trainer_id === me.id || can('site.manage'));
  const attendees: any[] = t.attendees ?? [];
  const valid = attendees.filter((a) => !a.void_reason);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t.signin_url);
      toast('签到链接已复制');
    } catch {
      toast('复制失败，请长按链接复制');
    }
  };
  const addPhotos = async (files: File[]) => {
    if (!files.length) return;
    setPhotoBusy(true);
    try {
      const ids: number[] = [];
      for (const f of files) ids.push((await uploadAttachment('TRAINING', id, 'SITE_PHOTO', f)).id);
      setT(await http<any>(`/trainings/${id}/photos`, { method: 'POST', body: { photo_ids: ids } }));
      toast(`已上传 ${ids.length} 张现场照片`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <Page title={t.topic} right={<button className="m-icon-btn" aria-label="刷新" onClick={() => void load()}><RefreshCw size={18} /></button>}>
      <Card>
        <div className="m-strong">{t.topic}</div>
        <div className="m-muted">{t.terminal_customer_name}{t.dept_name ? ` · ${t.dept_name}` : ''}{t.place ? ` · ${t.place}` : ''}</div>
        <div className="m-muted m-small">{t.training_no} · 讲师 {t.trainer_name} · {timeText(t.start_at)}（{t.minutes} 分钟）{t.material_version ? ` · 材料 ${t.material_version}` : ''}</div>
        {t.device_categories?.length > 0 && <div className="m-muted m-small">{t.device_categories.map((c: string) => DEVICE_CATEGORY_LABELS[c as DeviceCategory] ?? c).join('、')}</div>}
        <div className="m-stats" style={{ marginTop: 10 }}>
          <div className="m-stat"><b>{t.counts.signed}</b>签到</div>
          <div className="m-stat"><b>{t.counts.examined}</b>已考核</div>
          <div className={`m-stat ${t.counts.examined - t.counts.passed > 0 ? 'bad' : ''}`}><b>{t.counts.passed}</b>合格</div>
        </div>
      </Card>

      <Card title="签到二维码" count={<span className={`m-pill ${t.signin_open ? 'ok' : ''}`}>{windowText(t)}</span>}>
        <div className="m-qr">
          {qr ? <img src={qr} alt="签到二维码" /> : <Empty>生成中…</Empty>}
          <div className="m-muted m-small">请参训人用手机扫码签到（免登录）</div>
          <button className="m-btn sm" onClick={() => void copy()}><Copy size={14} />复制签到链接</button>
        </div>
      </Card>

      <Card title="签到名单" count={`${valid.length} 人`}>
        {attendees.length === 0 && <Empty>还没有人签到</Empty>}
        <div className="m-list">
          {attendees.map((a) => (
            <Item
              key={a.id}
              onClick={trainer && !a.void_reason ? () => setSheet({ kind: 'score', a }) : undefined}
              title={<span style={a.void_reason ? { textDecoration: 'line-through' } : undefined}>{a.name} <span className="m-muted">{a.dept_name}{a.post ? ` · ${a.post}` : ''}</span> {a.is_new ? <span className="m-pill warn">新进</span> : null} {a.source === 'TRAINER_ADDED' ? <span className="m-pill">讲师补录</span> : null}</span>}
              sub={a.void_reason ? `已作废：${a.void_reason}` : `${maskPhone(a.phone)} · ${a.source === 'SCAN' ? `扫码 ${shortTime(a.signed_at)}` : `补录 ${shortTime(a.signed_at)}`}${a.retest_due && !a.exam_passed ? ` · 补考期限 ${a.retest_due}` : ''}`}
              right={a.exam_round > 0 ? <span className={`m-pill ${a.exam_passed ? 'ok' : 'bad'}`}>{a.exam_total} 分 {a.exam_passed ? '合格' : '不合格'}</span> : !a.void_reason && trainer ? <span className="m-pill warn">打分</span> : undefined}
            />
          ))}
        </div>
        {trainer && <button className="m-btn block" style={{ marginTop: 8 }} onClick={() => setSheet({ kind: 'add' })}><Plus size={16} />补录未扫码人员</button>}
      </Card>

      <Card title="现场照片" count={t.photo_ids.length || undefined}>
        <PhotoThumbs ids={t.photo_ids} />
        {t.photo_ids.length === 0 && <div className="m-muted">还没有现场照片</div>}
        {trainer && (
          <>
            <button className="m-btn block" style={{ marginTop: 8 }} disabled={photoBusy} onClick={() => fileRef.current?.click()}><Camera size={16} />{photoBusy ? '上传中…' : '拍照 / 上传现场照片'}</button>
            <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { const files = Array.from(e.target.files ?? []) as File[]; e.target.value = ''; void addPhotos(files); }} />
          </>
        )}
      </Card>
      <a className="m-btn block" href={`/api/trainings/${id}/print`} target="_blank" rel="noreferrer">打印签到表与培训记录</a>

      <AttendeeSheet sheet={sheet} training={t} onClose={() => setSheet(null)} onSwitch={setSheet} onDone={async (next) => { setSheet(null); if (next) setT(next); else await load(); }} />
    </Page>
  );
}

/** 每项最近一轮的有效成绩（更正记录在后，覆盖原分） */
const latestScores = (a: any) => {
  const out = new Map<string, any>();
  for (const s of (a.scores ?? []).filter((x: any) => x.exam_round === a.exam_round).sort((x: any, y: any) => x.id - y.id)) out.set(s.item_code, s);
  return out;
};

function AttendeeSheet({ sheet, training, onClose, onSwitch, onDone }: { sheet: AttSheet; training: any; onClose: () => void; onSwitch: (s: AttSheet) => void; onDone: (next?: any) => Promise<void> }) {
  const { toast } = useApp();
  const items: ExamItem[] = training.exam_items ?? [];
  const [scores, setScores] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ name: '', dept_name: '', post: '', phone: '', is_new: false, reason: '', item: '', score: '' });
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();
  useEffect(() => {
    setScores({});
    setForm({ name: '', dept_name: training.dept_name ?? '', post: '', phone: '', is_new: false, reason: '', item: '', score: '' });
    reset();
  }, [sheet]);

  const numeric = useMemo(() => Object.fromEntries(Object.entries(scores).filter(([, v]) => String(v).trim() !== '').map(([k, v]) => [k, Number(v)])), [scores]);
  const preview = useMemo(() => examResult(items, numeric), [items, numeric]);
  if (!sheet) return null;

  const run = async (label: string, fn: () => Promise<any>) => {
    setBusy(true);
    try {
      const r = await fn();
      reset();
      toast(label);
      await onDone(r?.training ?? (r?.attendees ? r : undefined));
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (sheet.kind === 'add') {
    return (
      <Sheet open title="补录参训人（讲师补录）" onClose={onClose}>
        <div className="m-grid2">
          <Field label="姓名"><input className="m-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="科室"><input className="m-input" value={form.dept_name} onChange={(e) => setForm({ ...form, dept_name: e.target.value })} /></Field>
          <Field label="岗位"><input className="m-input" value={form.post} onChange={(e) => setForm({ ...form, post: e.target.value })} placeholder="如：护士" /></Field>
          <Field label="手机号"><input className="m-input" inputMode="numeric" maxLength={11} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        </div>
        <label className="m-check"><input type="checkbox" checked={form.is_new} onChange={(e) => setForm({ ...form, is_new: e.target.checked })} />新进人员</label>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!form.name.trim()) return toast('请填写姓名');
          if (!form.dept_name.trim()) return toast('请填写科室');
          if (!PHONE_RE.test(form.phone.trim())) return toast('请填写 11 位手机号');
          void run('已补录', () => http(`/trainings/${training.id}/attendees`, { method: 'POST', requestId, body: { name: form.name.trim(), dept_name: form.dept_name.trim(), post: form.post.trim() || null, phone: form.phone.trim(), is_new: form.is_new } }));
        }}>确认补录</button>
      </Sheet>
    );
  }

  const a = sheet.a;
  const retest = a.exam_round > 0 && !a.exam_passed;
  const latest = latestScores(a);

  if (sheet.kind === 'void') {
    return (
      <Sheet open title={`作废签到：${a.name}`} onClose={onClose}>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} placeholder="如：重复签到、非参训人员" /></Field>
        <button className="m-btn danger block" disabled={busy} onClick={() => {
          if (!form.reason.trim()) return toast('请填写作废原因');
          void run('已作废', () => http(`/training-attendees/${a.id}/void`, { method: 'POST', requestId, body: { reason: form.reason.trim() } }));
        }}>确认作废</button>
      </Sheet>
    );
  }

  if (sheet.kind === 'correct') {
    const target = latest.get(form.item);
    const item = items.find((i) => i.code === form.item);
    return (
      <Sheet open title={`更正成绩：${a.name}`} onClose={onClose}>
        <div className="m-muted m-small">原成绩保留，追加一条更正记录并重新判定是否合格。</div>
        <Field label="更正哪一项">
          <div className="m-chips">
            {items.map((it) => <button type="button" key={it.code} className={`m-chip ${form.item === it.code ? 'on' : ''}`} onClick={() => setForm({ ...form, item: it.code, score: '' })}>{it.name} {latest.get(it.code)?.score ?? '—'}</button>)}
          </div>
        </Field>
        {item && (
          <Field label={`新得分（0～${item.full_score}，原 ${target?.score ?? '—'}）`}><input className="m-input" inputMode="decimal" value={form.score} onChange={(e) => setForm({ ...form, score: e.target.value })} /></Field>
        )}
        <Field label="更正原因（必填）"><VoiceTextarea rows={2} value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!target || !item) return toast('请选择要更正的项目');
          const v = Number(form.score);
          if (form.score.trim() === '' || Number.isNaN(v) || v < 0 || v > item.full_score) return toast(`得分需在 0～${item.full_score} 之间`);
          if (!form.reason.trim()) return toast('请填写更正原因');
          void run('已更正', () => http(`/exam-scores/${target.id}/correct`, { method: 'POST', requestId, body: { score: v, reason: form.reason.trim() } }));
        }}>确认更正</button>
      </Sheet>
    );
  }

  // 打分（首次或补考）
  const examined = a.exam_round > 0;
  return (
    <Sheet open title={`${a.name} · ${retest ? `补考（第 ${a.exam_round + 1} 轮）` : examined ? '成绩' : '操作考核'}`} onClose={onClose}>
      <div className="m-muted">{a.dept_name}{a.post ? ` · ${a.post}` : ''} · {maskPhone(a.phone)}</div>
      {examined && (
        <div className={`m-banner ${a.exam_passed ? 'ok' : 'bad'}`}>
          第 {a.exam_round} 轮：{a.exam_total} 分，{a.exam_passed ? '合格' : `不合格${a.retest_due ? `，${a.retest_due} 前补考` : ''}`}
          <div className="m-small">{items.map((it) => `${it.name} ${latest.get(it.code)?.score ?? '—'}`).join('，')}</div>
        </div>
      )}
      {(!examined || retest) && (
        <>
          {items.map((it) => (
            <React.Fragment key={it.code}>
              <Field label={<>{it.name}（满分 {it.full_score}）{it.is_key ? <span className="m-pill bad" style={{ marginLeft: 4 }}>关键项</span> : null}</>}>
                <input className="m-input" inputMode="decimal" value={scores[it.code] ?? ''} onChange={(e) => setScores({ ...scores, [it.code]: e.target.value })} placeholder={`0～${it.full_score}`} />
              </Field>
            </React.Fragment>
          ))}
          <div className={`m-banner ${preview.violations.length ? 'info' : preview.passed ? 'ok' : 'bad'}`}>
            合计 {preview.total} 分 · {preview.violations.length ? `还有 ${preview.violations.length} 项未填或超出范围` : preview.passed ? '合格' : `不合格${preview.failed_keys.length ? `（关键项未达 60%：${preview.failed_keys.join('、')}）` : '（总分低于 80）'}`}
          </div>
          <div className="m-muted m-small">合格：总分 ≥ 80 且关键项均 ≥ 该项满分的 60%。成绩提交后不可修改，录错用“更正”。</div>
          <button className="m-btn primary block" disabled={busy} onClick={() => {
            if (preview.violations.length) return toast(preview.violations[0].message);
            void run(preview.passed ? '已录入：合格' : '已录入：不合格，已安排补考', () => http(`/training-attendees/${a.id}/scores`, { method: 'POST', requestId, body: { scores: numeric, retest: retest || undefined } }));
          }}>{retest ? '提交补考成绩' : '提交成绩'}</button>
        </>
      )}
      <div className="m-actions">
        {examined && <button className="m-btn sm" onClick={() => onSwitch({ kind: 'correct', a })}>更正成绩</button>}
        <button className="m-btn sm danger" onClick={() => onSwitch({ kind: 'void', a })}>作废签到</button>
      </div>
    </Sheet>
  );
}

// ==========================================================
// 免登录：参训人签到 #/t/:token
// ==========================================================
export function PublicSigninPage({ token }: { token: string }) {
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [f, setF] = useState({ name: '', dept_name: '', post: '', phone: '', is_new: false });
  const [done, setDone] = useState<string | null>(() => sessionStorage.getItem(`ems-signin:${token}`));
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    document.title = '培训签到';
    http<any>(`/public/trainings/${encodeURIComponent(token)}`)
      .then((d) => {
        setInfo(d);
        setF((x) => ({ ...x, dept_name: x.dept_name || d.dept_name || '' }));
      })
      .catch((e) => setError(e.status === 404 ? '签到码无效，请联系讲师' : e.message));
  }, [token]);

  const submit = async () => {
    if (!f.name.trim()) return showToast('请填写姓名');
    if (!f.dept_name.trim()) return showToast('请填写科室');
    if (!PHONE_RE.test(f.phone.trim())) return showToast('请填写 11 位手机号');
    setBusy(true);
    try {
      await http(`/public/trainings/${encodeURIComponent(token)}/signin`, {
        method: 'POST', requestId,
        body: { name: f.name.trim(), dept_name: f.dept_name.trim(), post: f.post.trim() || null, phone: f.phone.trim(), is_new: f.is_new },
      });
      sessionStorage.setItem(`ems-signin:${token}`, f.name.trim());
      setDone(f.name.trim());
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      if (e.status === 410) setClosed(true);
      else showToast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="培训签到" backable={false}>
      {error ? <div className="m-banner bad">{error}</div> : !info ? <Empty>加载中…</Empty> : (
        <>
          <Card>
            <div className="m-muted">{info.hospital}{info.dept_name ? ` · ${info.dept_name}` : ''}</div>
            <div className="m-strong" style={{ fontSize: 17 }}>{info.topic}</div>
            <div className="m-muted m-small">{timeText(info.start_at)}（{info.minutes} 分钟）{info.place ? ` · ${info.place}` : ''}</div>
          </Card>
          {done ? (
            <div className="m-done"><CheckCircle2 size={48} /><div className="m-strong" style={{ fontSize: 17 }}>{done}，签到成功</div><div className="m-muted">可以关闭本页面</div></div>
          ) : closed || !info.open ? (
            <div className="m-banner bad">{closed || Date.now() > Date.parse(info.start_at) ? '签到已结束，请联系讲师补录' : windowText(info)}</div>
          ) : (
            <Card>
              <div className="m-stack">
                <Field label="姓名"><input className="m-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" /></Field>
                <Field label="科室"><input className="m-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} /></Field>
                <Field label="岗位"><input className="m-input" value={f.post} onChange={(e) => setF({ ...f, post: e.target.value })} placeholder="如：护士、库管" /></Field>
                <Field label="手机号"><input className="m-input" inputMode="numeric" maxLength={11} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} autoComplete="tel" /></Field>
                <label className="m-check"><input type="checkbox" checked={f.is_new} onChange={(e) => setF({ ...f, is_new: e.target.checked })} />我是新进人员</label>
                <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '签到'}</button>
              </div>
            </Card>
          )}
        </>
      )}
    </Page>
  );
}
