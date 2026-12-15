import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import QRCode from 'qrcode';
import { CheckCheck, FileText, Plus, Printer } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { DEVICE_CATEGORY_LABELS, examResult, type DeviceCategory } from '../../shared/domain/siteOps';
import type { AttachmentItem, SiteAttachmentBrief, Training, TrainingAttendee } from '../../types';
import {
  Dialog, EmptyRow, errMsg, Field, FilterChips, fmtDate, fmtTime, InfoGrid, PageHeader, PhotoField, Pill, PromptModal, Section, SiteAttachmentList, TerminalSelect,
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
        kicker="培训考核"
        title="培训考核"
        subtitle="参训人扫码签到后可直接手机随堂答题（自动判分留存答卷），也支持讲师现场单人或批量实操打分，并留存现场照片、课件 SOP 与考核附件。"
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
              <th className="text-left">考核与留痕</th>
              <th className="text-left">签到码</th>
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={9} loading={loading} text="还没有培训" />
            ) : (
              rows.map((t) => {
                const fileCount = (t.photo_ids?.length ?? 0) + (t.attachment_ids?.length ?? 0);
                return (
                  <tr key={t.id} className="cursor-pointer" onClick={() => setOpenId(t.id)}>
                    <td className="font-mono text-xs">{t.training_no}</td>
                    <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{t.topic}</td>
                    <td>{t.terminal_customer_name}<div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{t.dept_name ?? ''}</div></td>
                    <td>{t.trainer_name ?? '—'}</td>
                    <td className="text-xs">{fmtTime(t.start_at)}<div style={{ color: 'var(--ew-text-muted)' }}>{t.minutes} 分钟</div></td>
                    <td className="text-right font-mono">{t.counts.signed}</td>
                    <td className="text-right font-mono">{t.counts.examined} / {t.counts.passed}</td>
                    <td className="text-xs">
                      <div className="flex flex-wrap items-center gap-1">
                        {t.trace?.ready ? (
                          <Pill tone="success">留痕完整</Pill>
                        ) : (
                          <Pill tone="warning">{t.trace?.gaps[0] ?? '待完善留痕'}</Pill>
                        )}
                        {fileCount > 0 && <Pill tone="info">照片/附件 {fileCount}</Pill>}
                      </div>
                    </td>
                    <td>{t.signin_open ? <Pill tone="success">签到中</Pill> : <Pill>已关闭</Pill>}</td>
                  </tr>
                );
              })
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
  const [f, setF] = useState({
    terminal_customer_id: null as number | null, dept_name: '', device_categories: [] as string[], topic: '',
    trainer_id: me?.id ?? null as number | null, start_at: localDateTime(), minutes: '60', place: '', material_version: '', quiz_enabled: true,
  });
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
        trainer_id: f.trainer_id ?? undefined, start_at: new Date(f.start_at).toISOString(), minutes: Number(f.minutes),
        place: f.place.trim() || undefined, material_version: f.material_version.trim() || undefined, quiz_enabled: f.quiz_enabled,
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
        <Field label="培训主题" required className="sm:col-span-2"><input className="ew-input" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} placeholder="如：高值柜日常领还与应急处置 SOP 培训" /></Field>
        <div className="sm:col-span-2">
          <span className="ew-label">设备类别（自动匹配对应 SOP 随堂考题）</span>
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
        <Field label="教材 / SOP 版本"><input className="ew-input" value={f.material_version} onChange={(e) => setF({ ...f, material_version: e.target.value })} placeholder="如：HW-SOP-04 V2.0" /></Field>
        <label className="inline-flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={f.quiz_enabled} onChange={(e) => setF({ ...f, quiz_enabled: e.target.checked })} />
          开启扫码签到后随堂答题考核（参训人手机免登录 1 分钟作答、自动判分留卷；不答题的仍可由讲师现场打分）
        </label>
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
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [correcting, setCorrecting] = useState<TrainingAttendee | null>(null);
  const [quizPaper, setQuizPaper] = useState<TrainingAttendee | null>(null);
  const [evidenceFor, setEvidenceFor] = useState<TrainingAttendee | null>(null);
  const [showQuestions, setShowQuestions] = useState(false);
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
  const unassessed = attendees.filter((a) => !a.void_reason && a.exam_round === 0);
  const chosenUnassessed = unassessed.filter((a) => selectedIds.has(a.id));
  const allUnassessedChecked = unassessed.length > 0 && unassessed.every((a) => selectedIds.has(a.id));
  const attachmentIds = t.attachment_ids ?? [];

  const toggleAttendee = (aid: number) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(aid)) next.delete(aid);
    else next.add(aid);
    return next;
  });

  const voidAttendee = (a: TrainingAttendee) => ask({
    title: `作废签到 · ${a.name}`,
    label: '作废原因',
    danger: true,
    confirmText: '作废',
    placeholder: '如：重复签到、误签',
    onSubmit: async (reason) => { setT(await api.voidTrainingAttendee(a.id, reason)); toast.success('签到已作废'); },
  });

  const toggleQuiz = async (enabled: boolean) => {
    try {
      setT(await api.setTrainingQuizEnabled(t.id, enabled));
      toast.success(enabled ? '已开启扫码随堂答题' : '已关闭扫码随堂答题');
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const print = () => { api.printTraining(t.id).catch((e) => toast.error(errMsg(e, '打开打印版失败'))); };

  return (
    <>
      <Modal isOpen onClose={onClose} title={`培训 ${t.training_no} · ${t.topic}`} wide>
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-[1fr_auto]">
            <div className="space-y-3">
              <InfoGrid
                items={[
                  ['医院', t.terminal_customer_name],
                  ['科室', t.dept_name ?? '—'],
                  ['讲师', t.trainer_name ?? '—'],
                  ['时间', `${fmtTime(t.start_at)}（${t.minutes} 分钟）`],
                  ['地点', t.place ?? '—'],
                  ['教材 / SOP 版本', t.material_version ?? '—'],
                  ['设备类别', t.device_categories.map((c) => DEVICE_CATEGORY_LABELS[c as DeviceCategory] ?? c).join('、') || '—'],
                  ['人数与考核', `签到 ${t.counts.signed}，已考核 ${t.counts.examined}（扫码答题 ${t.counts.quiz_examined ?? 0}），合格 ${t.counts.passed}`],
                ]}
              />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {t.trace?.ready ? (
                  <Pill tone="success">培训考核与附件留痕齐全</Pill>
                ) : (
                  <Pill tone="warning">留痕提醒：{t.trace?.gaps.join('、') || '待完善'}</Pill>
                )}
                <label className="ml-2 inline-flex items-center gap-1.5">
                  <input type="checkbox" disabled={!canTrain} checked={Boolean(t.quiz_enabled)} onChange={(e) => void toggleQuiz(e.target.checked)} />
                  允许参训人扫码签到后随堂答题（{(t.quiz_questions ?? []).length} 题）
                </label>
                {(t.quiz_questions ?? []).length > 0 && (
                  <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setShowQuestions((v) => !v)}>
                    {showQuestions ? '收起考题' : '预览随堂考题'}
                  </button>
                )}
              </div>
              {showQuestions && (t.quiz_questions ?? []).length > 0 && (
                <div className="rounded-xl border p-3 text-xs space-y-1.5" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
                  {(t.quiz_questions ?? []).map((q, idx) => (
                    <div key={q.code}>
                      <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{idx + 1}. {q.question}</span>
                      <span className="ml-2" style={{ color: 'var(--ew-success, #16a34a)' }}>（答案：{String.fromCharCode(65 + q.answer_index)}. {q.options[q.answer_index]}）</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-col items-center gap-1 text-center text-xs" style={{ color: 'var(--ew-text-muted)' }}>
              {qr ? <img src={qr} alt="签到二维码" className="h-40 w-40 rounded-lg border" style={{ borderColor: 'var(--ew-outline-soft)', background: '#fff' }} /> : null}
              {t.signin_open ? <Pill tone="success">签到中</Pill> : <Pill>签到已关闭</Pill>}
              <span>开始前 30 分钟至结束后 2 小时可扫码{t.quiz_enabled ? '签到并答题' : '签到'}</span>
              <a href={signinUrl} target="_blank" rel="noreferrer" className="max-w-[12rem] truncate underline" style={{ color: 'var(--ew-secondary)' }}>{signinUrl}</a>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <Section
              title={`现场培训照片（${t.photo_ids.length}）`}
              actions={canTrain ? <UploadButton entityType="TRAINING" entityId={t.id} kind="SITE_PHOTO" label="上传现场照片" multiple accept="image/*"
                onUploaded={(list) => void api.addTrainingPhotos(t.id, list.map((x) => x.id)).then(setT).catch((e) => toast.error(errMsg(e)))} /> : undefined}
            >
              {t.photo_ids.length ? <SiteAttachmentList entityType="TRAINING" entityId={t.id} value={t.photo_ids} meta={t.attachments} disabled /> : <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>暂无现场照片</span>}
            </Section>

            <Section
              title={`课件 SOP / 考核留痕附件（${attachmentIds.length}）`}
              actions={canTrain ? <UploadButton entityType="TRAINING" entityId={t.id} kind="TRAINING_MATERIAL" label="上传课件 / 考核表" multiple
                onUploaded={(list) => void api.addTrainingAttachments(t.id, list.map((x) => x.id)).then(setT).catch((e) => toast.error(errMsg(e)))} /> : undefined}
            >
              {attachmentIds.length ? (
                <SiteAttachmentList entityType="TRAINING" entityId={t.id} value={attachmentIds} meta={t.attachments} disabled />
              ) : (
                <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>可传培训 PPT/PDF、SOP 讲义、纸质签到或考核签字表照片</span>
              )}
            </Section>
          </div>

          <Section
            title={`签到与考核（评分项：${items.map((i) => `${i.name} ${i.full_score}${i.is_key ? '★' : ''}`).join('、')}）`}
            actions={canTrain ? (
              <div className="flex flex-wrap gap-2">
                {unassessed.length > 0 && (
                  <button
                    type="button"
                    className="ew-btn-primary ew-btn-sm"
                    onClick={() => {
                      if (chosenUnassessed.length === 0) setSelectedIds(new Set(unassessed.map((a) => a.id)));
                      setBatchOpen(true);
                    }}
                  >
                    <CheckCheck size={14} />批量实操考核（{chosenUnassessed.length || unassessed.length} 人）
                  </button>
                )}
                <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAdding(true)}><Plus size={14} />讲师补录</button>
              </div>
            ) : undefined}
          >
            <table className="ew-table w-full text-xs">
              <thead>
                <tr>
                  {canTrain && unassessed.length > 0 && (
                    <th className="w-7">
                      <input
                        type="checkbox"
                        checked={allUnassessedChecked}
                        onChange={() => setSelectedIds(allUnassessedChecked ? new Set() : new Set(unassessed.map((a) => a.id)))}
                        title="全选未考核人员"
                      />
                    </th>
                  )}
                  <th className="text-left">姓名</th>
                  <th className="text-left">科室 / 岗位</th>
                  <th className="text-left">手机</th>
                  <th className="text-left">签到</th>
                  <th className="text-left">考核结果与留痕</th>
                  <th className="text-left">补考</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {attendees.length === 0 ? <EmptyRow colSpan={canTrain && unassessed.length > 0 ? 8 : 7} text="还没有人签到" /> : attendees.map((a) => (
                  <tr key={a.id} style={a.void_reason ? { opacity: 0.5 } : undefined}>
                    {canTrain && unassessed.length > 0 && (
                      <td>
                        {!a.void_reason && a.exam_round === 0 && (
                          <input type="checkbox" checked={selectedIds.has(a.id)} onChange={() => toggleAttendee(a.id)} />
                        )}
                      </td>
                    )}
                    <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{a.name}{a.is_new ? <span className="ml-1 ew-pill ew-pill-info">新进</span> : null}</td>
                    <td>{a.dept_name}{a.post ? ` / ${a.post}` : ''}</td>
                    <td className="font-mono">{a.phone}</td>
                    <td>{a.source === 'TRAINER_ADDED' ? '讲师补录' : `扫码 ${fmtTime(a.signed_at)}`}{a.void_reason ? <div style={{ color: 'var(--ew-error)' }}>已作废：{a.void_reason}</div> : null}</td>
                    <td>
                      {a.exam_round > 0 ? (
                        <div className="space-y-0.5">
                          <span className="inline-flex flex-wrap items-center gap-1">
                            {a.exam_mode === 'QUIZ' ? <Pill tone="info">扫码答题</Pill> : <Pill tone="neutral">实操考核</Pill>}
                            <span className="font-mono">{a.exam_total} 分</span>
                            <Pill tone={a.exam_passed ? 'success' : 'danger'}>{a.exam_passed ? '合格' : '不合格'}</Pill>
                            {a.exam_round > 1 && <span style={{ color: 'var(--ew-text-muted)' }}>第 {a.exam_round} 次</span>}
                            {a.scores.some((s) => s.corrects_score_id) && <span style={{ color: 'var(--ew-text-muted)' }}>有更正</span>}
                            {a.quiz_result && (
                              <button type="button" className="inline-flex items-center gap-0.5 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setQuizPaper(a)}>
                                <FileText size={11} />查看答卷
                              </button>
                            )}
                          </span>
                          {(a.exam_note || (a.exam_photo_ids?.length ?? 0) > 0) && (
                            <div className="flex flex-wrap items-center gap-1.5" style={{ color: 'var(--ew-text-muted)' }}>
                              {a.exam_note && <span>评语：{a.exam_note}</span>}
                              {(a.exam_photo_ids ?? []).map((pid, idx) => (
                                <a key={pid} href={api.attachmentUrl(pid)} target="_blank" rel="noreferrer" className="underline" style={{ color: 'var(--ew-secondary)' }}>留痕照{idx + 1}</a>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : '未考核'}
                    </td>
                    <td>{!a.exam_passed && a.retest_due ? `${fmtDate(a.retest_due)} 前` : ''}</td>
                    <td className="whitespace-nowrap text-right">
                      {canTrain && !a.void_reason && (
                        <>
                          {a.exam_round === 0 && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setScoring({ attendee: a, retest: false })}>打分</button>}
                          {a.exam_round > 0 && !a.exam_passed && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setScoring({ attendee: a, retest: true })}>补考</button>}
                          {a.exam_round > 0 && <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setCorrecting(a)}>更正</button>}
                          {a.exam_round > 0 && <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setEvidenceFor(a)}>留痕</button>}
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
            <button type="button" className="ew-btn-outline" onClick={print}><Printer size={16} />打印签到与考核记录（HW-BD-09 / 10）</button>
            <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
          </div>
        </div>
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
      {adding && <AddAttendeeDialog training={t} onClose={() => setAdding(false)} onDone={(x) => { setT(x); setAdding(false); }} />}
      {scoring && <ScoreDialog training={t} attendee={scoring.attendee} retest={scoring.retest} onClose={() => setScoring(null)} onDone={(x) => { setT(x); setScoring(null); }} />}
      {batchOpen && (
        <BatchScoreDialog
          training={t}
          attendees={chosenUnassessed.length > 0 ? chosenUnassessed : unassessed}
          onClose={() => setBatchOpen(false)}
          onDone={(x) => { setT(x); setSelectedIds(new Set()); setBatchOpen(false); }}
        />
      )}
      {correcting && <CorrectScoreDialog training={t} attendee={correcting} onClose={() => setCorrecting(null)} onDone={(x) => { setT(x); setCorrecting(null); }} />}
      {quizPaper && <QuizPaperDialog attendee={quizPaper} onClose={() => setQuizPaper(null)} />}
      {evidenceFor && <AttendeeEvidenceDialog training={t} attendee={evidenceFor} onClose={() => setEvidenceFor(null)} onDone={(x) => { setT(x); setEvidenceFor(null); }} />}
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
  const [scores, setScores] = useState<Record<string, string>>(Object.fromEntries(items.map((i) => [i.code, String(i.full_score)])));
  const [note, setNote] = useState(attendee.exam_note ?? '');
  const [photoIds, setPhotoIds] = useState<number[]>(attendee.exam_photo_ids ?? []);
  const [busy, setBusy] = useState(false);
  const numeric = useMemo(() => Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])), [scores]);
  const r = examResult(items, numeric);
  const submit = async () => {
    if (r.violations.length) return toast.error(r.violations[0].message);
    setBusy(true);
    try {
      const out = await api.scoreTrainingAttendee(attendee.id, {
        scores: numeric,
        retest,
        exam_note: note.trim() || undefined,
        exam_photo_ids: photoIds.length ? photoIds : undefined,
      });
      toast.success(out.result.passed ? `${out.result.total} 分，合格` : `${out.result.total} 分，不合格，已设定补考日期`);
      onDone(out.training);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`${retest ? '补考' : '实操考核'}打分 · ${attendee.name}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>提交成绩</button></>}>
      <div className="space-y-3">
        <div className="ew-hint">已默认预填满分便于快速扣减；成绩提交后不可修改，录错请用“更正”。★ 为关键项（须 ≥ 满分的 60%）。</div>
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
        <Field label="实操考核评语 / 备注（可选）">
          <input className="ew-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：现场独立完成取用归还与异常核对" />
        </Field>
        <Field label="考核留痕照片 / 附件（可选）">
          <PhotoField entityType="TRAINING" entityId={training.id} value={photoIds} onChange={setPhotoIds} kind="EXAM_EVIDENCE" label="上传考核照片" />
        </Field>
      </div>
    </Dialog>
  );
};

const BatchScoreDialog: React.FC<{ training: Training; attendees: TrainingAttendee[]; onClose: () => void; onDone: (t: Training) => void }> = ({ training, attendees, onClose, onDone }) => {
  const items = training.exam_items;
  const [scores, setScores] = useState<Record<string, string>>(Object.fromEntries(items.map((i) => [i.code, String(i.full_score)])));
  const [note, setNote] = useState('现场实操演练考核通过');
  const [photoIds, setPhotoIds] = useState<number[]>([]);
  const [photoMeta, setPhotoMeta] = useState<SiteAttachmentBrief[]>(training.attachments ?? []);
  const [busy, setBusy] = useState(false);
  const numeric = useMemo(() => Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])), [scores]);
  const r = examResult(items, numeric);

  const submit = async () => {
    if (r.violations.length) return toast.error(r.violations[0].message);
    setBusy(true);
    try {
      const out = await api.batchScoreTrainingAttendees(training.id, {
        attendee_ids: attendees.map((a) => a.id),
        scores: numeric,
        exam_note: note.trim() || undefined,
        exam_photo_ids: photoIds.length ? photoIds : undefined,
      });
      toast.success(`已批量录入 ${out.scored_count} 人实操考核成绩（${out.result.total} 分）`);
      onDone(out.training);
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
      title={`批量实操考核打分（${attendees.length} 人）`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : `确认录入（${attendees.length} 人）`}</button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="ew-hint">
          适用于讲师现场统一组织实操抽检考核后批量登记：{attendees.map((a) => a.name).slice(0, 8).join('、')}{attendees.length > 8 ? ` 等 ${attendees.length} 人` : ''}。有单独扣分的人员请取消勾选后单独打分。
        </div>
        <table className="ew-table w-full text-sm">
          <thead><tr><th className="text-left">评分项</th><th className="text-right">满分</th><th className="text-right">统一得分</th></tr></thead>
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
              <td className="text-right font-mono">100</td>
              <td className="text-right"><span className="font-mono">{r.total}</span> {r.violations.length === 0 && <Pill tone={r.passed ? 'success' : 'danger'}>{r.passed ? '合格' : '不合格'}</Pill>}</td>
            </tr>
          </tfoot>
        </table>
        <Field label="实操考核说明（可选）">
          <input className="ew-input" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="实操考核现场照片 / 考核表附件（可选，关联到本批人员）">
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <SiteAttachmentList entityType="TRAINING" entityId={training.id} value={photoIds} meta={photoMeta} disabled />
            <UploadButton
              entityType="TRAINING"
              entityId={training.id}
              kind="EXAM_EVIDENCE"
              label="上传照片 / 考核表"
              multiple
              onUploaded={(list: AttachmentItem[]) => {
                setPhotoIds((prev) => Array.from(new Set([...prev, ...list.map((x) => x.id)])));
                setPhotoMeta((prev) => [...prev, ...list.map((x) => ({ id: x.id, file_name: x.file_name, mime: x.mime, size: x.size, kind: x.kind, kind_label: x.kind_label ?? x.kind, uploaded_at: x.uploaded_at }))]);
              }}
            />
          </div>
        </Field>
      </div>
    </Dialog>
  );
};

const QuizPaperDialog: React.FC<{ attendee: TrainingAttendee; onClose: () => void }> = ({ attendee, onClose }) => {
  const q = attendee.quiz_result;
  if (!q) return null;
  return (
    <Dialog isOpen wide onClose={onClose} title={`随堂扫码答卷留痕 · ${attendee.name}（${q.total_score} 分）`} footer={<button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>}>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
          <Pill tone={q.passed ? 'success' : 'danger'}>{q.passed ? '合格' : '不合格'}</Pill>
          <span>答对 {q.correct_count} / {q.question_count} 题</span>
          {q.submitted_at && <span>交卷时间：{fmtTime(q.submitted_at)}</span>}
        </div>
        <div className="space-y-2">
          {q.details.map((d, idx) => (
            <div key={d.code || idx} className="rounded-xl border p-3 text-xs space-y-1" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>
                {idx + 1}. {d.question} <Pill tone={d.correct ? 'success' : 'danger'}>{d.correct ? '正确' : '错误'}</Pill>
              </div>
              <div style={{ color: d.correct ? 'var(--ew-success, #16a34a)' : 'var(--ew-error)' }}>
                参训人选择：{String.fromCharCode(65 + d.chosen_index)}. {d.chosen_text}
              </div>
              {!d.correct && (
                <div style={{ color: 'var(--ew-text-secondary)' }}>
                  标准答案：{String.fromCharCode(65 + d.answer_index)}. {d.answer_text}
                </div>
              )}
              {d.explanation && <div style={{ color: 'var(--ew-text-muted)' }}>SOP 解析：{d.explanation}</div>}
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
};

const AttendeeEvidenceDialog: React.FC<{ training: Training; attendee: TrainingAttendee; onClose: () => void; onDone: (t: Training) => void }> = ({ training, attendee, onClose, onDone }) => {
  const [note, setNote] = useState(attendee.exam_note ?? '');
  const [photoIds, setPhotoIds] = useState<number[]>(attendee.exam_photo_ids ?? []);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      onDone(await api.addTrainingAttendeeEvidence(attendee.id, { exam_note: note.trim(), exam_photo_ids: photoIds }));
      toast.success('考核留痕已保存');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`补充考核留痕 · ${attendee.name}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>保存留痕</button></>}>
      <div className="space-y-3">
        <Field label="考核评语 / 实操说明"><input className="ew-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：实操演示取用归还规范" /></Field>
        <Field label="实操照片 / 签字考核单">
          <SiteAttachmentList entityType="TRAINING" entityId={training.id} value={photoIds} meta={training.attachments} onChange={setPhotoIds} kind="EXAM_EVIDENCE" label="上传照片 / 附件" />
        </Field>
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
