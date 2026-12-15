import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowLeftRight, Ban, Bell, CheckCircle2, ChevronDown, ChevronRight, FileSignature, MessageSquare, Paperclip,
  RotateCcw, Send, ShieldAlert, StickyNote, Undo2, XCircle, Zap,
} from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { STEP_KIND_LABELS, TIME_UNIT_LABELS } from '../../shared/domain/contractFlow';
import { localDate } from '../../shared/domain/workCalendar';
import { ATTACHMENT_KINDS, attachmentKindLabel } from '../../shared/domain/attachments';
import type { FlowAxis, FlowContractType, FlowPreview, FlowTaskView, MyFlowTask } from '../../types';
import { AuditBadge, CurrentStepsCell, fileToBase64, formatTime, hoursText, ProgressPill, SlaBadge, STEP_KIND_PILL, StuckFlag } from './flowUi';

const STATE_STYLE: Record<string, { label: string; color: string }> = {
  WAITING: { label: '未到达', color: 'var(--ew-text-muted)' },
  ACTIVE: { label: '进行中', color: 'var(--ew-secondary)' },
  DONE: { label: '已完成', color: 'var(--ew-primary)' },
  AUTO_PASSED: { label: '自动通过', color: 'var(--ew-primary)' },
  SKIPPED: { label: '已跳过', color: 'var(--ew-tertiary)' },
  MANUAL_CONFIRMED: { label: '手工确认', color: 'var(--ew-tertiary)' },
  NOT_REQUIRED: { label: '无需处理', color: 'var(--ew-text-muted)' },
  OFFLINE: { label: '线下审批', color: 'var(--ew-tertiary)' },
  INTERRUPTED: { label: '已退回', color: 'var(--ew-error)' },
};

const FLOW_STATUS_LABEL: Record<string, string> = {
  RUNNING: '进行中', COMPLETED: '已完成', RETURNED: '已退回', WITHDRAWN: '已撤回', REJECTED: '不同意',
  REVOKED: '已撤销审核', TERMINATED: '已终止', CANCELLED: '已取消',
};

const LOG_LABEL: Record<string, string> = {
  SUBMIT: '提交审批', APPROVE: '同意', RETURN: '退回', REJECT: '不同意', COMMENT: '评论', COMPLETE: '完成', AUTO_COMPLETE: '条件满足自动完成',
  REOPEN: '重新打开', MANUAL_CONFIRM: '手工确认完成', WITHDRAW: '撤回', TRANSFER: '转交', FORWARD: '超时自动转交', AUTO_PASS: '自动通过',
  OFFLINE_RECORD: '代录线下审批', INTERVENE_REASSIGN: '管理员换人', INTERVENE_SKIP: '管理员跳过', INTERVENE_RETURN: '管理员退回',
  URGE: '催办', WARN: '即将超时提醒', OVERDUE: '超时提醒', NO_HANDLER: '找不到处理人，交系统管理员', DELEGATE_OUT: '转给代理人',
  REVOKE_REQUEST: '申请撤销审核', REVOKE_CONFIRM: '撤销审核', CHANGE_REQUEST: '发起变更单', TERMINATE_REQUEST: '发起终止申请',
  CHANGE_APPLIED: '变更生效', TERMINATE: '合同终止', CANCEL: '流程取消', APPROVED: '审批通过', FLOW_COMPLETE: '流程完成', RESUBMIT_STEP: '重新提交本环节',
};

const limitText = (s: { time_limit?: number | null; time_unit?: string | null; due_date_field?: string | null }) => {
  if (s.time_unit === 'CONTRACT_DATE') return s.due_date_field === 'warranty_end_date' ? '按维保结束日期' : '按交货期';
  if (!s.time_limit || !s.time_unit) return '不计时';
  return `${s.time_limit} ${TIME_UNIT_LABELS[s.time_unit as keyof typeof TIME_UNIT_LABELS] ?? s.time_unit}`;
};

const AttachmentLinks: React.FC<{ items: FlowTaskView['attachments'] }> = ({ items }) =>
  items.length ? (
    <div className="mt-1 flex flex-wrap gap-2">
      {items.map((a) => (
        <a key={a.id} href={api.attachmentUrl(a.id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--ew-secondary)' }}>
          <Paperclip size={12} />{a.kind_label}：{a.file_name}
        </a>
      ))}
    </div>
  ) : null;

const TaskLine: React.FC<{ t: FlowTaskView }> = ({ t }) => (
  <div className="rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--ew-surface-low)' }}>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium text-[var(--ew-text-primary)]">{t.handler_name}{t.principal_name ? `（代 ${t.principal_name}）` : ''}</span>
      <span className="text-[var(--ew-text-muted)]">{t.status_label}</span>
      {t.status === 'PENDING' && <SlaBadge sla={t.sla} />}
      {t.reopen_count > 0 && <span className="ew-pill ew-pill-warning">第 {t.reopen_count} 次重开</span>}
      <span className="text-[var(--ew-text-muted)]">到达 {formatTime(t.arrived_at)}</span>
      {t.done_at && <span className="text-[var(--ew-text-muted)]">完成 {formatTime(t.done_at)}（用时 {hoursText(t.used_work_hours)}）</span>}
      {!t.done_at && t.due_at && <span className="text-[var(--ew-text-muted)]">截止 {formatTime(t.due_at)}</span>}
      {t.evidence_doc_no && <span className="text-[var(--ew-text-muted)]">触发单据 {t.evidence_doc_no}</span>}
    </div>
    {t.comment && <div className="mt-1 text-[var(--ew-text-secondary)]">{t.comment}</div>}
    <AttachmentLinks items={t.attachments} />
  </div>
);

// --------------------------------------------
// 我的待办操作卡片
// --------------------------------------------
const MyTaskCard: React.FC<{ task: MyFlowTask; onDone: (axis: FlowAxis) => void; currentUserId: number }> = ({ task, onDone, currentUserId }) => {
  const [comment, setComment] = useState('');
  const [returnTo, setReturnTo] = useState<string>(task.return_targets[0] ? String(task.return_targets[0].value) : '');
  const [transferTo, setTransferTo] = useState<number | null>(null);
  const [mode, setMode] = useState<'none' | 'return' | 'transfer'>('none');
  const [uploadKind, setUploadKind] = useState(task.required_attachment_kind || 'OTHER');
  const [busy, setBusy] = useState(false);

  const run = async (action: Parameters<typeof api.flowTaskAction>[1], body: Record<string, unknown>, success: string) => {
    setBusy(true);
    try {
      const axis = await api.flowTaskAction(task.id, action, body);
      toast.success(success);
      onDone(axis);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      await api.uploadAttachment({ entity_type: 'FLOW_TASK', entity_id: task.id, kind: uploadKind, file_name: file.name, data_base64: await fileToBase64(file) });
      toast.success('附件已上传');
      onDone(await api.getContractFlow(task.contract_type === 'PURCHASE' ? 'purchase' : 'sales', task.contract_id));
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const titlePrefix = task.task_type === 'CHANGE' ? '变更审批：' : task.task_type === 'REVOKE_CONFIRM' ? '' : task.task_type === 'RESUBMIT' ? '被退回：' : '';
  return (
    <div className="rounded-xl border p-4" style={{ borderColor: 'color-mix(in srgb, var(--ew-secondary) 45%, transparent)', background: 'var(--ew-secondary-tint)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`ew-pill ${STEP_KIND_PILL[task.step_kind]}`}>{STEP_KIND_LABELS[task.step_kind]}</span>
          <span className="font-semibold text-[var(--ew-text-primary)]">{titlePrefix}{task.step_name}</span>
          {task.principal_name && <span className="text-xs text-[var(--ew-text-muted)]">代 {task.principal_name} 处理</span>}
        </div>
        <div className="flex items-center gap-2 text-xs text-[var(--ew-text-muted)]">
          <SlaBadge sla={task.sla} />截止 {formatTime(task.due_at)}
        </div>
      </div>
      {task.hint && <p className="mt-2 text-sm text-[var(--ew-text-secondary)]">{task.hint}</p>}
      {task.task_type === 'RESUBMIT' && <p className="mt-2 text-sm text-[var(--ew-text-secondary)]">办理人退回：处理好问题后点“重新提交本环节”。</p>}
      {task.required_attachment_kind && (
        <p className="mt-2 text-sm" style={{ color: task.attachments.some((a) => a.kind === task.required_attachment_kind) ? 'var(--ew-primary)' : 'var(--ew-error)' }}>
          必传附件：{attachmentKindLabel(task.required_attachment_kind)}{task.attachments.some((a) => a.kind === task.required_attachment_kind) ? '（已上传）' : '（未上传）'}
        </p>
      )}
      <AttachmentLinks items={task.attachments} />

      <textarea className="ew-input ew-textarea mt-3" rows={2} placeholder="意见 / 说明（退回、不同意、手工确认、转交时必填）" value={comment} onChange={(e) => setComment(e.target.value)} />

      {mode === 'return' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div style={{ width: 220 }}>
            <select className="ew-input" value={returnTo} onChange={(e) => setReturnTo(e.target.value)}>
              {task.return_targets.map((r) => <option key={String(r.value)} value={String(r.value)}>{r.label}</option>)}
            </select>
          </div>
          <button className="ew-btn-danger ew-btn-sm" disabled={busy} onClick={() => {
            const to = returnTo === 'SUBMITTER' || returnTo === 'OWNER' ? returnTo : Number(returnTo);
            void run('return', { comment, to }, '已退回');
          }}>确认退回</button>
          <button className="ew-btn-outline ew-btn-sm" onClick={() => setMode('none')}>取消</button>
        </div>
      )}
      {mode === 'transfer' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div style={{ width: 240 }}><UserPicker value={transferTo} onChange={setTransferTo} excludeIds={[currentUserId]} placeholder="选择接手人" /></div>
          <button className="ew-btn-primary ew-btn-sm" disabled={busy || !transferTo} onClick={() => run('transfer', { to_user_id: transferTo, reason: comment }, '已转交')}>确认转交</button>
          <button className="ew-btn-outline ew-btn-sm" onClick={() => setMode('none')}>取消</button>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {task.ops.includes('approve') && <button className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => run('approve', { comment }, task.task_type === 'REVOKE_CONFIRM' ? '已确认撤销审核' : '已同意')}><CheckCircle2 size={14} />{task.task_type === 'REVOKE_CONFIRM' ? '确认撤销' : '同意'}</button>}
        {task.ops.includes('complete') && <button className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => run('complete', { comment }, '已完成')}><CheckCircle2 size={14} />完成</button>}
        {task.ops.includes('resubmit') && <button className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => run('resubmit-step', { comment }, '已重新提交本环节')}><Send size={14} />重新提交本环节</button>}
        {task.ops.includes('manual_confirm') && <button className="ew-btn-secondary ew-btn-sm" disabled={busy} onClick={() => run('manual-confirm', { reason: comment }, '已手工确认完成')}><CheckCircle2 size={14} />手工确认完成</button>}
        {task.ops.includes('return') && <button className="ew-btn-outline ew-btn-sm" onClick={() => setMode('return')}><Undo2 size={14} />退回</button>}
        {task.ops.includes('reject') && <button className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={() => run('reject', { comment }, '已标记不同意')}><XCircle size={14} />不同意</button>}
        {task.ops.includes('comment') && <button className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={() => run('comment', { comment }, '评论已发给发起人')}><MessageSquare size={14} />评论</button>}
        {task.ops.includes('transfer') && <button className="ew-btn-outline ew-btn-sm" onClick={() => setMode('transfer')}><ArrowLeftRight size={14} />转交</button>}
        <label className="ew-btn-outline ew-btn-sm cursor-pointer">
          <Paperclip size={14} />上传附件
          <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
        </label>
        <div style={{ width: 150 }}>
          <select className="ew-input" value={uploadKind} onChange={(e) => setUploadKind(e.target.value)}>
            {ATTACHMENT_KINDS.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
          </select>
        </div>
      </div>
    </div>
  );
};

// --------------------------------------------
// 主面板
// --------------------------------------------
export const FlowPanel: React.FC<{ type: FlowContractType; contractId: number; onChanged?: () => void }> = ({ type, contractId, onChanged }) => {
  const me = useStore((s) => s.currentUser);
  const version = useStore((s) => s.refreshVersions.contracts);
  const [axis, setAxis] = useState<FlowAxis | null>(null);
  const [dialog, setDialog] = useState<null | 'submit' | 'offline' | 'intervene' | 'revoke' | 'terminate' | 'followup'>(null);
  const [preview, setPreview] = useState<FlowPreview | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [form, setForm] = useState<Record<string, any>>({});
  const [showLogs, setShowLogs] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setAxis(await api.getContractFlow(type, contractId));
    } catch (e: any) {
      toast.error(e.message);
    }
  }, [type, contractId]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const applied = (next: FlowAxis) => {
    setAxis(next);
    onChanged?.();
  };

  const run = async (fn: () => Promise<FlowAxis | any>, success: string, close = true) => {
    setBusy(true);
    try {
      const result = await fn();
      if (result && result.contract) applied(result);
      else await load();
      toast.success(success);
      if (close) setDialog(null);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const openSubmit = async () => {
    try {
      setPreview(await api.previewContractFlow(type, contractId));
      setUrgent(false);
      setDialog('submit');
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const openWith = (d: typeof dialog, initial: Record<string, any> = {}) => {
    setForm(initial);
    setDialog(d);
  };

  const pendingTasks = useMemo(() => (axis ? axis.steps.flatMap((s) => s.tasks).filter((t) => t.status === 'PENDING') : []), [axis]);

  if (!axis) return <div className="py-10 text-center text-sm text-[var(--ew-text-muted)]">加载流程中…</div>;
  const a = axis.actions;

  return (
    <div className="space-y-5">
      {/* 概况 */}
      <div className="ew-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <AuditBadge status={axis.contract.audit_status} />
            {axis.flow && <span className="ew-pill ew-pill-neutral">流程{FLOW_STATUS_LABEL[axis.flow.status] ?? axis.flow.status} · 第 {axis.flow.round_no} 轮</span>}
            {axis.flow?.urgent ? <span className="ew-pill ew-pill-danger"><Zap size={12} />加急</span> : null}
            <StuckFlag reasons={axis.stuck.reasons} />
          </div>
          <div style={{ width: 200 }}><ProgressPill done={axis.progress.done} total={axis.progress.total} /></div>
        </div>
        <div>
          <div className="ew-kicker mb-2">当前环节</div>
          <CurrentStepsCell steps={axis.current_steps} />
        </div>
        <div className="flex flex-wrap gap-2 border-t pt-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          {a.can_submit && <button className="ew-btn-primary" onClick={openSubmit}><Send size={15} />提交审批</button>}
          {a.can_withdraw && <button className="ew-btn-outline" disabled={busy} onClick={() => run(() => api.withdrawContractFlow(type, contractId), '已撤回，合同回到草稿')}><Undo2 size={15} />撤回</button>}
          {a.can_urge && <button className="ew-btn-outline" disabled={busy} onClick={() => run(() => api.urgeContractFlow(type, contractId), '已提醒当前处理人')}><Bell size={15} />催办</button>}
          {a.offline_tasks.length > 0 && <button className="ew-btn-outline" onClick={() => openWith('offline', { task_id: a.offline_tasks[0].id, approved_date: localDate(Date.now()) })}><FileSignature size={15} />代录线下审批</button>}
          {a.can_intervene && <button className="ew-btn-outline" onClick={() => openWith('intervene', { action: 'REASSIGN', task_id: pendingTasks[0]?.id })}><ShieldAlert size={15} />管理员干预</button>}
          {a.can_revoke && <button className="ew-btn-outline" onClick={() => openWith('revoke')}><RotateCcw size={15} />申请撤销审核</button>}
          {a.can_terminate && <button className="ew-btn-outline" onClick={() => openWith('terminate')}><Ban size={15} />终止合同</button>}
          {a.can_withdraw_request && <button className="ew-btn-outline" disabled={busy} onClick={() => run(() => api.withdrawChangeRequest(a.can_withdraw_request!), '申请已撤回')}><Undo2 size={15} />撤回申请</button>}
          <button className="ew-btn-outline" onClick={() => openWith('followup')}><StickyNote size={15} />记跟进</button>
        </div>
      </div>

      {/* 待我处理 */}
      {axis.my_tasks.length > 0 && (
        <div className="space-y-3">
          <div className="ew-kicker">待我处理</div>
          {axis.my_tasks.map((t) => <MyTaskCard key={t.id} task={t} onDone={applied} currentUserId={me?.id ?? 0} />)}
        </div>
      )}

      {/* 变更 / 终止 / 撤销审核申请 */}
      {axis.change_requests.length > 0 && (
        <div className="ew-card space-y-3">
          <div className="ew-kicker">变更、终止与撤销审核申请</div>
          {axis.change_requests.map((cr) => (
            <div key={cr.id} className="rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--ew-text-primary)]">{cr.kind_label} {cr.change_no}</span>
                <span className={`ew-pill ${cr.status === 'APPROVED' ? 'ew-pill-success' : cr.status === 'PENDING_APPROVAL' ? 'ew-pill-info' : 'ew-pill-danger'}`}>
                  {{ PENDING_APPROVAL: '审批中', APPROVED: '已生效', RETURNED: '已退回', REJECTED: '不同意', WITHDRAWN: '已撤回', APPLY_FAILED: '生效失败' }[cr.status] ?? cr.status}
                </span>
                <span className="text-xs text-[var(--ew-text-muted)]">{cr.created_by_name} · {formatTime(cr.created_at)}</span>
              </div>
              <div className="mt-1 text-[var(--ew-text-secondary)]">原因：{cr.reason}</div>
              {cr.apply_error && <div className="mt-1" style={{ color: 'var(--ew-error)' }}>{cr.apply_error}</div>}
              {cr.diff?.summary && <div className="mt-1 text-xs text-[var(--ew-text-muted)]">{cr.diff.summary}</div>}
              <div className="mt-2 space-y-1.5">{cr.tasks.map((t) => <TaskLine key={t.id} t={t} />)}</div>
            </div>
          ))}
        </div>
      )}

      {/* 流程轴 */}
      <div className="ew-card">
        <div className="ew-kicker mb-3">流程轴</div>
        <ol className="space-y-3">
          {axis.steps.map((s, i) => {
            const st = STATE_STYLE[s.state] ?? STATE_STYLE.WAITING;
            return (
              <li key={s.seq} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold" style={{ background: s.state === 'WAITING' ? 'var(--ew-surface-highest)' : st.color, color: s.state === 'WAITING' ? 'var(--ew-text-muted)' : 'var(--ew-on-primary)' }}>{i + 1}</div>
                  {i < axis.steps.length - 1 && <div className="w-px flex-1" style={{ background: 'var(--ew-outline-soft)', minHeight: 16 }} />}
                </div>
                <div className="min-w-0 flex-1 pb-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[var(--ew-text-primary)]">{s.name}</span>
                    <span className={`ew-pill ${STEP_KIND_PILL[s.kind]}`}>{STEP_KIND_LABELS[s.kind]}</span>
                    <span className="text-xs font-medium" style={{ color: st.color }}>{st.label}</span>
                    <span className="text-xs text-[var(--ew-text-muted)]">时限 {limitText(s)}</span>
                    {s.auto_condition_name && <span className="text-xs text-[var(--ew-text-muted)]">条件：{s.auto_condition_name}</span>}
                    {s.required_attachment_label && <span className="text-xs text-[var(--ew-text-muted)]">必传：{s.required_attachment_label}</span>}
                  </div>
                  {s.tasks.length > 0 && <div className="mt-2 space-y-1.5">{s.tasks.map((t) => <TaskLine key={t.id} t={t} />)}</div>}
                </div>
              </li>
            );
          })}
        </ol>
        {axis.history.length > 0 && (
          <div className="mt-4">
            <button className="flex items-center gap-1 text-sm text-[var(--ew-text-secondary)]" onClick={() => setShowHistory((v) => !v)}>
              {showHistory ? <ChevronDown size={14} /> : <ChevronRight size={14} />} 以前轮次（{axis.history.length} 条）
            </button>
            {showHistory && <div className="mt-2 space-y-1.5">{axis.history.map((t) => <div key={t.id}><div className="mb-0.5 text-xs text-[var(--ew-text-muted)]">第 {t.round_no} 轮 · {t.step_name}</div><TaskLine t={t} /></div>)}</div>}
          </div>
        )}
      </div>

      {/* 跟进记录 */}
      {axis.followups.length > 0 && (
        <div className="ew-card space-y-2">
          <div className="ew-kicker">跟进记录</div>
          {axis.followups.map((f) => (
            <div key={f.id} className="flex items-start justify-between gap-3 rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--ew-surface-low)' }}>
              <div>
                <div className="text-[var(--ew-text-primary)]">{f.content}</div>
                <div className="mt-0.5 text-xs text-[var(--ew-text-muted)]">
                  {f.owner_name} · {formatTime(f.created_at)}{f.next_action_at ? ` · 下次跟进 ${formatTime(f.next_action_at)}` : ''}{f.status === 'DONE' ? ' · 已完成' : ''}
                </div>
              </div>
              {f.status === 'OPEN' && f.owner_id === me?.id && (
                <button className="ew-btn-outline ew-btn-sm" onClick={() => run(() => api.doneFollowup(f.id), '已标记完成', false)}>完成</button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 流程日志 */}
      {axis.logs.length > 0 && (
        <div className="ew-card">
          <button className="flex items-center gap-1 text-sm text-[var(--ew-text-secondary)]" onClick={() => setShowLogs((v) => !v)}>
            {showLogs ? <ChevronDown size={14} /> : <ChevronRight size={14} />} 流程日志（{axis.logs.length} 条，只追加、不可修改）
          </button>
          {showLogs && (
            <div className="mt-3 space-y-1 text-xs">
              {axis.logs.map((l) => (
                <div key={l.id} className="flex gap-2">
                  <span className="text-[var(--ew-text-muted)]" style={{ whiteSpace: 'nowrap' }}>{formatTime(l.created_at)}</span>
                  <span className="font-medium text-[var(--ew-text-primary)]">{l.operator}</span>
                  <span className="text-[var(--ew-text-secondary)]">{LOG_LABEL[l.action] ?? l.action}{l.payload?.step_name ? `「${l.payload.step_name}」` : ''}{l.comment ? `：${l.comment}` : ''}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 提交审批 */}
      <Modal isOpen={dialog === 'submit'} onClose={() => setDialog(null)} title="提交审批">
        {preview && (
          <div className="space-y-3 text-sm">
            {preview.resume && <div className="ew-banner ew-banner-warning">内容未改动，将从「{preview.resume.name}」继续审批，前面已同意的环节不再审批。</div>}
            {preview.violations.length > 0 && <div className="rounded-lg p-3" style={{ background: 'var(--ew-error-tint)', color: 'var(--ew-error)' }}>{preview.violations.map((v, i) => <div key={i}>{v.message}</div>)}</div>}
            {preview.unconfigured && <div className="rounded-lg p-3" style={{ background: 'var(--ew-error-tint)', color: 'var(--ew-error)' }}>合同流程尚未配置完整（有环节没指定人员），请联系系统管理员。</div>}
            <ol className="space-y-1.5">
              {preview.steps.map((s, i) => (
                <li key={s.seq} className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2" style={{ background: 'var(--ew-surface-low)' }}>
                  <span className="w-5 text-[var(--ew-text-muted)]">{i + 1}</span>
                  <span className="font-medium text-[var(--ew-text-primary)]">{s.name}</span>
                  <span className={`ew-pill ${STEP_KIND_PILL[s.kind]}`}>{STEP_KIND_LABELS[s.kind as keyof typeof STEP_KIND_LABELS]}</span>
                  <span className="text-[var(--ew-text-secondary)]">{s.unconfigured ? '未指定人员' : s.handlers.map((h) => (h.on_behalf_of ? `${h.name}（代 ${h.on_behalf_of}）` : h.name)).join('、')}{s.no_handler && !s.unconfigured ? '（找不到人，交系统管理员）' : ''}</span>
                  <span className="text-xs text-[var(--ew-text-muted)]">{limitText(s)}</span>
                  {s.auto_pass && <span className="ew-pill ew-pill-success">{s.auto_pass}</span>}
                </li>
              ))}
            </ol>
            <label className="flex items-center gap-2"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />加急（到达即推送，超时每 2 个工作小时提醒并发短信）</label>
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDialog(null)}>取消</button>
          <button className="ew-btn-primary" disabled={busy || !preview || preview.violations.length > 0 || preview.unconfigured} onClick={() => run(() => api.submitContractFlow(type, contractId, urgent), '已提交审批')}>确认提交</button>
        </div>
      </Modal>

      {/* 代录线下审批 */}
      <Modal isOpen={dialog === 'offline'} onClose={() => setDialog(null)} title="代录线下审批">
        <div className="space-y-3 text-sm">
          <p className="text-[var(--ew-text-secondary)]">只能记录“同意”。线下不同意的，请撤回或作废合同。</p>
          <label className="block"><span className="ew-label">环节</span>
            <select className="ew-input" value={form.task_id ?? ''} onChange={(e) => setForm({ ...form, task_id: Number(e.target.value) })}>
              {a.offline_tasks.map((t) => <option key={t.id} value={t.id}>{t.step_name}（{t.handler_name}）</option>)}
            </select>
          </label>
          <label className="block"><span className="ew-label">线下审批人</span><input className="ew-input" value={form.approver_name ?? ''} onChange={(e) => setForm({ ...form, approver_name: e.target.value })} /></label>
          <label className="block"><span className="ew-label">审批日期</span><input type="date" className="ew-input" value={form.approved_date ?? ''} onChange={(e) => setForm({ ...form, approved_date: e.target.value })} /></label>
          <label className="block"><span className="ew-label">签字页照片或扫描件</span><input type="file" accept="image/*,application/pdf" className="ew-input" onChange={(e) => setForm({ ...form, file: e.target.files?.[0] })} /></label>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDialog(null)}>取消</button>
          <button className="ew-btn-primary" disabled={busy} onClick={() => run(async () => {
            if (!form.file) throw new Error('请上传线下签字页');
            await api.uploadAttachment({ entity_type: 'FLOW_TASK', entity_id: form.task_id, kind: 'OFFLINE_APPROVAL', file_name: form.file.name, data_base64: await fileToBase64(form.file) });
            return api.offlineApproval(type, contractId, { task_id: form.task_id, approver_name: form.approver_name ?? '', approved_date: form.approved_date ?? '' });
          }, '已代录线下审批')}>确认代录</button>
        </div>
      </Modal>

      {/* 管理员干预 */}
      <Modal isOpen={dialog === 'intervene'} onClose={() => setDialog(null)} title="管理员干预">
        <div className="space-y-3 text-sm">
          <label className="block"><span className="ew-label">进行中的任务</span>
            <select className="ew-input" value={form.task_id ?? ''} onChange={(e) => setForm({ ...form, task_id: Number(e.target.value) })}>
              {pendingTasks.map((t) => <option key={t.id} value={t.id}>{t.step_name} · {t.handler_name}</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            {(['REASSIGN', 'SKIP', 'RETURN'] as const).map((k) => (
              <button key={k} className={form.action === k ? 'ew-chip ew-chip-active' : 'ew-chip'} onClick={() => setForm({ ...form, action: k })}>{{ REASSIGN: '更换处理人', SKIP: '跳过', RETURN: '退回' }[k]}</button>
            ))}
          </div>
          {form.action === 'REASSIGN' && <label className="block"><span className="ew-label">新处理人</span><UserPicker value={form.to_user_id ?? null} onChange={(id) => setForm({ ...form, to_user_id: id })} /></label>}
          {form.action === 'RETURN' && (
            <label className="block"><span className="ew-label">退回到</span>
              <select className="ew-input" value={form.to_seq ?? ''} onChange={(e) => setForm({ ...form, to_seq: Number(e.target.value) })}>
                <option value="">请选择已完成的环节</option>
                {a.intervene_return_targets.map((s) => <option key={s.seq} value={s.seq}>{s.name}</option>)}
              </select>
            </label>
          )}
          {form.action === 'SKIP' && <p className="ew-hint">跳过的审批环节在流程轴显示“由你跳过”，不视为审批人同意。</p>}
          <label className="block"><span className="ew-label">原因（必填，会通知发起人与相关处理人）</span><textarea className="ew-input ew-textarea" rows={2} value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDialog(null)}>取消</button>
          <button className="ew-btn-primary" disabled={busy} onClick={() => run(() => api.interveneContractFlow(type, contractId, { action: form.action, task_id: form.task_id, to_user_id: form.to_user_id ?? undefined, to_seq: form.to_seq ?? undefined, reason: form.reason ?? '' }), '已处理')}>确认</button>
        </div>
      </Modal>

      {/* 撤销审核 / 终止 */}
      <Modal isOpen={dialog === 'revoke' || dialog === 'terminate'} onClose={() => setDialog(null)} title={dialog === 'revoke' ? '申请撤销审核' : '终止合同'}>
        <div className="space-y-3 text-sm">
          <p className="text-[var(--ew-text-secondary)]">
            {dialog === 'revoke'
              ? '没有任何入库、出库、收付款、发票记录时可撤销审核：由最后一个审批环节的审批人确认后，合同回到草稿。'
              : '终止申请按“变更单经过的审批环节”审批；通过后未完成的环节标记为无需处理，已发生的入库、出库、收付款保留。'}
          </p>
          <label className="block"><span className="ew-label">原因</span><textarea className="ew-input ew-textarea" rows={3} value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDialog(null)}>取消</button>
          <button className="ew-btn-danger" disabled={busy} onClick={() => run(() => (dialog === 'revoke' ? api.requestRevokeApproval(type, contractId, form.reason ?? '') : api.requestTerminate(type, contractId, form.reason ?? '')), '申请已提交')}>提交申请</button>
        </div>
      </Modal>

      {/* 跟进 */}
      <Modal isOpen={dialog === 'followup'} onClose={() => setDialog(null)} title="记跟进">
        <div className="space-y-3 text-sm">
          <label className="block"><span className="ew-label">内容</span><textarea className="ew-input ew-textarea" rows={3} placeholder="如：已电话催医院盖章，周五前回复" value={form.content ?? ''} onChange={(e) => setForm({ ...form, content: e.target.value })} /></label>
          <label className="block"><span className="ew-label">下次跟进时间（到时提醒你）</span><input type="datetime-local" className="ew-input" value={form.next ?? ''} onChange={(e) => setForm({ ...form, next: e.target.value })} /></label>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDialog(null)}>取消</button>
          <button className="ew-btn-primary" disabled={busy} onClick={() => run(() => api.addFollowup(type, contractId, { content: form.content ?? '', next_action_at: form.next ? new Date(form.next).toISOString() : null }), '已记录')}>保存</button>
        </div>
      </Modal>
    </div>
  );
};
