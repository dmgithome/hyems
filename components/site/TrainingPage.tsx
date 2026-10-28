import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import QRCode from 'qrcode';
import { Plus, Printer } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { DEVICE_CATEGORY_LABELS, examResult, type DeviceCategory } from '../../shared/domain/siteOps';
import type { Training, TrainingAttendee } from '../../types';
import {
  Dialog, EmptyRow, errMsg, Field, FilterChips, fmtDate, fmtTime, InfoGrid, PageHeader, PhotoField, Pill, PromptModal, Section, TerminalSelect,
  UploadButton, usePrompt, useSiteVersion, useTerminals,
} from './common';

// --------------------------------------------
// 培训考核（S6 需求 14、15）：培训签到二维码（开始前 30 分钟至结束后 2 小时有效，参训人免登录扫码）、讲师补录、作废误签；
// 操作考核打分（合格 = 总分 ≥ 80 且关键项 ≥ 满分 60%）、成绩录入后只能追加更正、不合格 10 个工作日内补考；
// HW-BD-09 / 10 打印；驻场登记新进人员（7 天内未考核合格提醒）
// --------------------------------------------

type Tab = 'TRAININGS' | 'NEW_STAFF';
const CATEGORY_KEYS = Object.keys(DEVICE_CATEGORY_LABELS) as DeviceCategory[];

export const TrainingPage: React.FC = () => {
  const [tab, setTab] = useState<Tab>('TRAININGS');
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="training & exam"
        title="培训考核"
        subtitle="护士扫码签到，不用纸质签到表；培训后当场打分，不合格的系统设定补考日期并提醒讲师与驻场人员。"
      />
      <div className="ew-card p-4">
        <FilterChips value={tab} onChange={setTab} options={[{ value: 'TRAININGS', label: '培训' }, { value: 'NEW_STAFF', label: '新进人员' }]} />
      </div>
      {tab === 'TRAININGS' ? <TrainingsPanel /> : <NewStaffPanel />}
    </div>
  );
};

const TrainingsPanel: React.FC = () => {
  const [rows, setRows] = useState<Training[]>([]);
  const [loading, setLoading] = useState(true);
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [mine, setMine] = useState(false);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const canTrain = useCan('site.training');
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getTrainings({ terminal_customer_id: terminalId, mine })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载培训失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [terminalId, mine, version]);

  return (
    <>
      <div className="ew-card flex flex-wrap items-center gap-3 p-4">
        <div className="w-64"><TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} /></div>
        <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我讲的</label>
        {canTrain && <button type="button" className="ew-btn-primary ml-auto" onClick={() => setCreating(true)}><Plus size={16} />新建培训</button>}
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">编号</th>
              <th className="text-left">主题</th>
              <th className="text-left">医院 / 科室</th>
              <th className="text-left">讲师</th>
              <th className="text-left">时间</th>
              <th className="text-right">签到</th>
              <th className="text-right">考核 / 合格</th>
              <th className="text-left">签到码</th>
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="还没有培训" />
            ) : (
              rows.map((t) => (
                <tr key={t.id} className="cursor-pointer" onClick={() => setOpenId(t.id)}>
                  <td className="font-mono text-xs">{t.training_no}</td>
                  <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{t.topic}</td>
                  <td>{t.terminal_customer_name}<div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{t.dept_name ?? ''}</div></td>
                  <td>{t.trainer_name ?? '—'}</td>
                  <td className="text-xs">{fmtTime(t.start_at)}<div style={{ color: 'var(--ew-text-muted)' }}>{t.minutes} 分钟</div></td>
                  <td className="text-right font-mono">{t.counts.signed}</td>
                  <td className="text-right font-mono">{t.counts.examined} / {t.counts.passed}</td>
                  <td>{t.signin_open ? <Pill tone="success">签到中</Pill> : <Pill>已关闭</Pill>}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {creating && <TrainingCreateModal onClose={() => setCreating(false)} onCreated={(t) => { setCreating(false); setOpenId(t.id); }} />}
      {openId != null && !creating && <TrainingDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
};

const localDateTime = (d = new Date()) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const TrainingCreateModal: React.FC<{ onClose: () => void; onCreated: (t: Training) => void }> = ({ onClose, onCreated }) => {
  const me = useStore((s) => s.currentUser);
  const [f, setF] = useState({ terminal_customer_id: null as number | null, dept_name: '', device_categories: [] as string[], topic: '', trainer_id: me?.id ?? null as number | null, start_at: localDateTime(), minutes: '60', place: '', material_version: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.terminal_customer_id) return toast.error('请选择医院');
    if (!f.topic.trim()) return toast.error('请填写培训主题');
    if (!f.start_at) return toast.error('请填写开始时间');
    if (!(Number(f.minutes) > 0)) return toast.error('请填写时长');
    setBusy(true);
    try {
      const t = await api.createTraining({
        terminal_customer_id: f.terminal_customer_id, dept_name: f.dept_name.trim() || undefined, device_categories: f.device_categories, topic: f.topic.trim(),
        trainer_id: f.trainer_id ?? undefined, start_at: new Date(f.start_at).toISOString(), minutes: Number(f.minutes), place: f.place.trim() || undefined, material_version: f.material_version.trim() || undefined,
      });
      toast.success(`培训 ${t.training_no} 已创建，可出示签到二维码`);
      onCreated(t);
    } catch (e) {
      toast.error(errMsg(e, '创建失败'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={() => !busy && onClose()} title="新建培训"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '创建中…' : '创建'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="医院" required><TerminalSelect value={f.terminal_customer_id} onChange={(id) => setF({ ...f, terminal_customer_id: id })} placeholder="请选择医院" /></Field>
        <Field label="科室"><input className="ew-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} /></Field>
        <Field label="培训主题" required className="sm:col-span-2"><input className="ew-input" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} placeholder="如：高值柜取用归还" /></Field>
        <div className="sm:col-span-2">
          <span className="ew-label">设备类别</span>
          <div className="flex flex-wrap gap-3 text-sm">
            {CATEGORY_KEYS.map((k) => (
              <label key={k} className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={f.device_categories.includes(k)} onChange={(e) => setF({ ...f, device_categories: e.target.checked ? [...f.device_categories, k] : f.device_categories.filter((x) => x !== k) })} />
                {DEVICE_CATEGORY_LABELS[k]}
              </label>
            ))}
          </div>
        </div>
        <Field label="讲师"><UserPicker value={f.trainer_id} onChange={(id) => setF({ ...f, trainer_id: id })} /></Field>
        <Field label="开始时间" required><input type="datetime-local" className="ew-input" value={f.start_at} onChange={(e) => setF({ ...f, start_at: e.target.value })} /></Field>
        <Field label="时长（分钟）" required><input type="number" min={1} className="ew-input" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field>
        <Field label="地点"><input className="ew-input" value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} /></Field>
        <Field label="材料版本"><input className="ew-input" value={f.material_version} onChange={(e) => setF({ ...f, material_version: e.target.value })} placeholder="如：V1.0" /></Field>
      </div>
    </Modal>
  );
};

/** 当前一轮的成绩：每项取最后一条（更正记录在后） */
const latestScores = (a: TrainingAttendee) => {
  const out = new Map<string, TrainingAttendee['scores'][number]>();
  for (const s of a.scores.filter((x) => x.exam_round === a.exam_round)) out.set(s.item_code, s);
  return out;
};

const TrainingDetailModal: React.FC<{ id: number; onClose: () => void }> = ({ id, onClose }) => {
  const [t, setT] = useState<Training | null>(null);
  const [qr, setQr] = useState('');
  const [adding, setAdding] = useState(false);
  const [scoring, setScoring] = useState<{ attendee: TrainingAttendee; retest: boolean } | null>(null);
  const [correcting, setCorrecting] = useState<TrainingAttendee | null>(null);
  const [prompt, ask] = usePrompt();
  const canTrain = useCan('site.training');
  const version = useSiteVersion();

  useEffect(() => {
    api.getTraining(id).then(setT).catch((e) => { toast.error(errMsg(e, '加载培训失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  // 未配置 EMS_PUBLIC_BASE_URL 时后端给相对地址，补上当前站点地址再生成二维码
  const signinUrl = t?.signin_url ? (/^https?:\/\//.test(t.signin_url) ? t.signin_url : `${window.location.origin}${t.signin_url.startsWith('/') ? '' : '/'}${t.signin_url}`) : '';
  useEffect(() => {
    if (!signinUrl) return;
    QRCode.toDataURL(signinUrl, { margin: 1, width: 220, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''));
  }, [signinUrl]);

  if (!t) {
    return (
      <Modal isOpen onClose={onClose} title="培训" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }
  const attendees = t.attendees ?? [];
  const items = t.exam_items;

  const voidAttendee = (a: TrainingAttendee) => ask({
    title: `作废签到 · ${a.name}`,
    label: '作废原因',
    danger: true,
    confirmText: '作废',
    placeholder: '如：重复签到、误签',
    onSubmit: async (reason) => { setT(await api.voidTrainingAttendee(a.id, reason)); toast.success('签到已作废'); },
  });

  const print = () => { api.printTraining(t.id).catch((e) => toast.error(errMsg(e, '打开打印版失败'))); };

  return (
    <>
      <Modal isOpen onClose={onClose} title={`培训 ${t.training_no} · ${t.topic}`} wide>
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-[1fr_auto]">
            <InfoGrid
              items={[
                ['医院', t.terminal_customer_name],
                ['科室', t.dept_name ?? '—'],
                ['讲师', t.trainer_name ?? '—'],
                ['时间', `${fmtTime(t.start_at)}（${t.minutes} 分钟）`],
                ['地点', t.place ?? '—'],
                ['材料版本', t.material_version ?? '—'],
                ['设备类别', t.device_categories.map((c) => DEVICE_CATEGORY_LABELS[c as DeviceCategory] ?? c).join('、') || '—'],
                ['人数', `签到 ${t.counts.signed}，考核 ${t.counts.examined}，合格 ${t.counts.passed}`],
              ]}
            />
            <div className="flex flex-col items-center gap-1 text-center text-xs" style={{ color: 'var(--ew-text-muted)' }}>
              {qr ? <img src={qr} alt="签到二维码" className="h-40 w-40 rounded-lg border" style={{ borderColor: 'var(--ew-outline-soft)', background: '#fff' }} /> : null}
              {t.signin_open ? <Pill tone="success">签到中</Pill> : <Pill>签到已关闭</Pill>}
              <span>开始前 30 分钟至结束后 2 小时可扫码</span>
              <a href={signinUrl} target="_blank" rel="noreferrer" className="max-w-[12rem] truncate underline" style={{ color: 'var(--ew-secondary)' }}>{signinUrl}</a>
            </div>
          </div>

          <Section
            title="现场照片"
            actions={canTrain ? <UploadButton entityType="TRAINING" entityId={t.id} kind="SITE_PHOTO" label="上传照片" multiple accept="image/*"
              onUploaded={(list) => void api.addTrainingPhotos(t.id, list.map((x) => x.id)).then(setT).catch((e) => toast.error(errMsg(e)))} /> : undefined}
          >
            {t.photo_ids.length ? <PhotoField entityType="TRAINING" entityId={t.id} value={t.photo_ids} onChange={() => undefined} disabled /> : <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>暂无</span>}
          </Section>

          <Section
            title={`签到与考核（评分项：${items.map((i) => `${i.name} ${i.full_score}${i.is_key ? '★' : ''}`).join('、')}）`}
            actions={canTrain ? <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAdding(true)}><Plus size={14} />讲师补录</button> : undefined}
          >
            <table className="ew-table w-full text-xs">
              <thead>
                <tr><th className="text-left">姓名</th><th className="text-left">科室 / 岗位</th><th className="text-left">手机</th><th className="text-left">签到</th><th className="text-left">考核</th><th className="text-left">补考</th><th /></tr>
              </thead>
              <tbody>
                {attendees.length === 0 ? <EmptyRow colSpan={7} text="还没有人签到" /> : attendees.map((a) => (
                  <tr key={a.id} style={a.void_reason ? { opacity: 0.5 } : undefined}>
                    <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{a.name}{a.is_new ? <span className="ml-1 ew-pill ew-pill-info">新进</span> : null}</td>
                    <td>{a.dept_name}{a.post ? ` / ${a.post}` : ''}</td>
                    <td className="font-mono">{a.phone}</td>
                    <td>{a.source === 'TRAINER_ADDED' ? '讲师补录' : `扫码 ${fmtTime(a.signed_at)}`}{a.void_reason ? <div style={{ color: 'var(--ew-error)' }}>已作废：{a.void_reason}</div> : null}</td>
                    <td>
                      {a.exam_round > 0 ? (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <span className="font-mono">{a.exam_total} 分</span>
                          <Pill tone={a.exam_passed ? 'success' : 'danger'}>{a.exam_passed ? '合格' : '不合格'}</Pill>
                          {a.exam_round > 1 && <span style={{ color: 'var(--ew-text-muted)' }}>第 {a.exam_round} 次</span>}
                          {a.scores.some((s) => s.corrects_score_id) && <span style={{ color: 'var(--ew-text-muted)' }}>有更正</span>}
                        </span>
                      ) : '未考核'}
                    </td>
                    <td>{!a.exam_passed && a.retest_due ? `${fmtDate(a.retest_due)} 前` : ''}</td>
                    <td className="whitespace-nowrap text-right">
                      {canTrain && !a.void_reason && (
                        <>
                          {a.exam_round === 0 && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setScoring({ attendee: a, retest: false })}>打分</button>}
                          {a.exam_round > 0 && !a.exam_passed && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setScoring({ attendee: a, retest: true })}>补考</button>}
                          {a.exam_round > 0 && <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setCorrecting(a)}>更正</button>}
                          <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => voidAttendee(a)}>作废</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            <button type="button" className="ew-btn-outline" onClick={print}><Printer size={16} />打印签到表（HW-BD-09 / 10）</button>
            <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
          </div>
        </div>
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
      {adding && <AddAttendeeDialog training={t} onClose={() => setAdding(false)} onDone={(x) => { setT(x); setAdding(false); }} />}
      {scoring && <ScoreDialog training={t} attendee={scoring.attendee} retest={scoring.retest} onClose={() => setScoring(null)} onDone={(x) => { setT(x); setScoring(null); }} />}
      {correcting && <CorrectScoreDialog training={t} attendee={correcting} onClose={() => setCorrecting(null)} onDone={(x) => { setT(x); setCorrecting(null); }} />}
    </>
  );
};

const AddAttendeeDialog: React.FC<{ training: Training; onClose: () => void; onDone: (t: Training) => void }> = ({ training, onClose, onDone }) => {
  const [f, setF] = useState({ name: '', dept_name: training.dept_name ?? '', post: '', phone: '', is_new: false });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.name.trim() || !f.dept_name.trim()) return toast.error('请填写姓名与科室');
    if (!/^1\d{10}$/.test(f.phone.trim())) return toast.error('请填写 11 位手机号');
    setBusy(true);
    try {
      onDone(await api.addTrainingAttendee(training.id, { name: f.name.trim(), dept_name: f.dept_name.trim(), post: f.post.trim() || undefined, phone: f.phone.trim(), is_new: f.is_new }));
      toast.success('已补录（标注“讲师补录”）');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title="讲师补录参训人员"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>补录</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="姓名" required><input className="ew-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="科室" required><input className="ew-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} /></Field>
        <Field label="岗位"><input className="ew-input" value={f.post} onChange={(e) => setF({ ...f, post: e.target.value })} /></Field>
        <Field label="手机号" required><input className="ew-input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.is_new} onChange={(e) => setF({ ...f, is_new: e.target.checked })} />新进人员</label>
      </div>
    </Dialog>
  );
};

const ScoreDialog: React.FC<{ training: Training; attendee: TrainingAttendee; retest: boolean; onClose: () => void; onDone: (t: Training) => void }> = ({ training, attendee, retest, onClose, onDone }) => {
  const items = training.exam_items;
  const [scores, setScores] = useState<Record<string, string>>(Object.fromEntries(items.map((i) => [i.code, ''])));
  const [busy, setBusy] = useState(false);
  const numeric = useMemo(() => Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])), [scores]);
  const r = examResult(items, numeric);
  const submit = async () => {
    if (r.violations.length) return toast.error(r.violations[0].message);
    setBusy(true);
    try {
      const out = await api.scoreTrainingAttendee(attendee.id, { scores: numeric, retest });
      toast.success(out.result.passed ? `${out.result.total} 分，合格` : `${out.result.total} 分，不合格，已设定补考日期`);
      onDone(out.training);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`${retest ? '补考' : '考核'}打分 · ${attendee.name}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>提交成绩</button></>}>
      <div className="space-y-3">
        <div className="ew-hint">成绩提交后不可修改，录错请用“更正”。★ 为关键项（须 ≥ 满分的 60%）。</div>
        <table className="ew-table w-full text-sm">
          <thead><tr><th className="text-left">评分项</th><th className="text-right">满分</th><th className="text-right">得分</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.code}>
                <td>{i.name}{i.is_key ? ' ★' : ''}</td>
                <td className="text-right font-mono">{i.full_score}</td>
                <td className="text-right"><input type="number" min={0} max={i.full_score} step="0.5" className="ew-input w-24 text-right" value={scores[i.code]} onChange={(e) => setScores({ ...scores, [i.code]: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="font-medium">合计</td>
              <td className="text-right font-mono">{items.reduce((s, i) => s + i.full_score, 0)}</td>
              <td className="text-right">
                <span className="font-mono">{r.total}</span>{' '}
                {r.violations.length === 0 && <Pill tone={r.passed ? 'success' : 'danger'}>{r.passed ? '合格' : '不合格'}</Pill>}
              </td>
            </tr>
          </tfoot>
        </table>
        {r.violations.length === 0 && r.failed_keys.length > 0 && <div className="text-xs" style={{ color: 'var(--ew-error)' }}>关键项未通过：{r.failed_keys.join('、')}</div>}
      </div>
    </Dialog>
  );
};

const CorrectScoreDialog: React.FC<{ training: Training; attendee: TrainingAttendee; onClose: () => void; onDone: (t: Training) => void }> = ({ training, attendee, onClose, onDone }) => {
  const latest = latestScores(attendee);
  const [code, setCode] = useState(training.exam_items[0]?.code ?? '');
  const [score, setScore] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const item = training.exam_items.find((i) => i.code === code);
  const current = latest.get(code);
  const submit = async () => {
    if (!current) return toast.error('该项没有本轮成绩');
    if (score === '' || !(Number(score) >= 0) || (item && Number(score) > item.full_score)) return toast.error(`得分需在 0～${item?.full_score ?? 100} 之间`);
    if (!reason.trim()) return toast.error('请填写更正原因');
    setBusy(true);
    try {
      onDone(await api.correctExamScore(current.id, { score: Number(score), reason: reason.trim() }));
      toast.success('已追加更正，原成绩保留');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`更正成绩 · ${attendee.name}（第 ${attendee.exam_round} 次）`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>追加更正</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="评分项">
          <select className="ew-input" value={code} onChange={(e) => setCode(e.target.value)}>
            {training.exam_items.map((i) => <option key={i.code} value={i.code}>{i.name}（当前 {latest.get(i.code)?.score ?? '—'} / {i.full_score}）</option>)}
          </select>
        </Field>
        <Field label="更正为" required><input type="number" min={0} max={item?.full_score} step="0.5" className="ew-input" value={score} onChange={(e) => setScore(e.target.value)} /></Field>
        <Field label="更正原因" required className="sm:col-span-2"><input className="ew-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：录入错误" /></Field>
      </div>
    </Dialog>
  );
};

// --------------------------------------------
// 新进人员
// --------------------------------------------

const NewStaffPanel: React.FC = () => {
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.getNewStaff>>>([]);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState({ terminal_customer_id: null as number | null, name: '', dept_name: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getNewStaff(terminalId)
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载新进人员失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [terminalId, version]);

  const register = async () => {
    if (!f.terminal_customer_id) return toast.error('请选择医院');
    if (!f.name.trim()) return toast.error('请填写姓名');
    if (!/^1\d{10}$/.test(f.phone.trim())) return toast.error('请填写 11 位手机号');
    setBusy(true);
    try {
      const s = await api.registerNewStaff({ terminal_customer_id: f.terminal_customer_id, name: f.name.trim(), dept_name: f.dept_name.trim() || undefined, phone: f.phone.trim() });
      toast.success(s.passed_attendee_id ? '已登记（该手机号已考核合格）' : '已登记，7 天内未考核合格会提醒驻场人员与讲师');
      setF({ ...f, name: '', dept_name: '', phone: '' });
    } catch (e) {
      toast.error(errMsg(e, '登记失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ew-card space-y-3">
        <h3 className="ew-section-title">登记新进人员（驻场人员）</h3>
        <div className="grid gap-3 sm:grid-cols-5">
          <TerminalSelect value={f.terminal_customer_id} onChange={(id) => setF({ ...f, terminal_customer_id: id })} terminals={terminals} placeholder="选择医院" />
          <input className="ew-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="姓名" />
          <input className="ew-input" value={f.dept_name} onChange={(e) => setF({ ...f, dept_name: e.target.value })} placeholder="科室" />
          <input className="ew-input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="手机号" />
          <button type="button" className="ew-btn-primary" disabled={busy} onClick={() => void register()}><Plus size={16} />登记</button>
        </div>
        <div className="ew-hint">同一医院同一手机号考核合格即视为已培训；只有该医院的驻场人员（或运维负责人）可以登记。</div>
      </div>
      <div className="ew-card space-y-3">
        <div className="w-64"><TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} /></div>
        <table className="ew-table w-full text-sm">
          <thead><tr><th className="text-left">姓名</th><th className="text-left">医院</th><th className="text-left">科室</th><th className="text-left">手机</th><th className="text-left">登记时间</th><th className="text-left">考核</th></tr></thead>
          <tbody>
            {loading || rows.length === 0 ? <EmptyRow colSpan={6} loading={loading} text="没有登记的新进人员" /> : rows.map((s) => (
              <tr key={s.id}>
                <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{s.name}</td>
                <td>{s.terminal_customer_name}</td>
                <td>{s.dept_name ?? '—'}</td>
                <td className="font-mono">{s.phone ?? '—'}</td>
                <td className="text-xs">{fmtTime(s.registered_at)}</td>
                <td>{s.passed ? <Pill tone="success">已考核合格</Pill> : <Pill tone="warning">未考核合格</Pill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};
