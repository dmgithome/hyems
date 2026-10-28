import React from 'react';
import { AlertTriangle, Clock, Zap } from 'lucide-react';
import type { CurrentStepView, SlaState } from '../../types';

export const formatTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

/** 工作小时 → “3.5 小时 / 2 天 1.5 小时”（按 7.5 小时一个工作日） */
export const hoursText = (hours: number) => {
  if (!hours || hours < 0.05) return '刚刚';
  if (hours < 7.5) return `${Math.round(hours * 10) / 10} 小时`;
  const days = Math.floor(hours / 7.5);
  const rest = Math.round((hours - days * 7.5) * 10) / 10;
  return rest > 0 ? `${days} 个工作日 ${rest} 小时` : `${days} 个工作日`;
};

const SLA_STYLE: Record<SlaState, { cls: string; label: string }> = {
  OK: { cls: 'ew-pill-success', label: '正常' },
  WARN: { cls: 'ew-pill-warning', label: '即将超时' },
  OVERDUE: { cls: 'ew-pill-danger', label: '已超时' },
};

export const SlaBadge: React.FC<{ sla: SlaState; overdueHours?: number }> = ({ sla, overdueHours }) => (
  <span className={`ew-pill ${SLA_STYLE[sla].cls}`} style={{ whiteSpace: 'nowrap' }}>
    {SLA_STYLE[sla].label}{sla === 'OVERDUE' && overdueHours ? ` ${hoursText(overdueHours)}` : ''}
  </span>
);

export const ProgressPill: React.FC<{ done: number; total: number }> = ({ done, total }) => {
  const ratio = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2" style={{ minWidth: 110 }}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--ew-surface-highest)' }}>
        <div className="h-full rounded-full" style={{ width: `${ratio}%`, background: 'var(--ew-primary)' }} />
      </div>
      <span className="text-xs text-[var(--ew-text-muted)]" style={{ whiteSpace: 'nowrap' }}>{done}/{total}</span>
    </div>
  );
};

export const AUDIT_LABELS: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: '草稿', cls: 'ew-pill-neutral' },
  PENDING_APPROVAL: { label: '审批中', cls: 'ew-pill-info' },
  APPROVED: { label: '已审核', cls: 'ew-pill-success' },
  REJECTED: { label: '不同意', cls: 'ew-pill-danger' },
  VOID: { label: '已作废', cls: 'ew-pill-danger' },
};

export const AuditBadge: React.FC<{ status: string }> = ({ status }) => {
  const s = AUDIT_LABELS[status] ?? AUDIT_LABELS.DRAFT;
  return <span className={`ew-pill ${s.cls}`} style={{ whiteSpace: 'nowrap' }}>{s.label}</span>;
};

/** 当前环节（列表单元格）：环节名、处理人（代理显示“代 X”）、停留、时限状态 */
export const CurrentStepsCell: React.FC<{ steps: CurrentStepView[]; compact?: boolean }> = ({ steps, compact }) => {
  if (steps.length === 0) return <span className="text-xs text-[var(--ew-text-muted)]">—</span>;
  const shown = compact ? steps.slice(0, 2) : steps;
  return (
    <div className="space-y-1.5">
      {shown.map((s, i) => (
        <div key={i} className="text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            {s.urgent && <Zap size={13} style={{ color: 'var(--ew-error)' }} />}
            <span className="font-medium text-[var(--ew-text-primary)]">{s.step_name}</span>
            {(s.source === 'FLOW' || s.source === 'CHANGE') && <SlaBadge sla={s.sla} overdueHours={s.overdue_work_hours} />}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--ew-text-muted)]">
            <span>{s.handlers.map((h) => (h.on_behalf_of ? `${h.name}（代 ${h.on_behalf_of}）` : h.name)).join('、') || '—'}</span>
            {s.arrived_at && (
              <span className="inline-flex items-center gap-0.5"><Clock size={11} />停留 {hoursText(s.stay_work_hours)}</span>
            )}
          </div>
        </div>
      ))}
      {compact && steps.length > 2 && <div className="text-xs text-[var(--ew-text-muted)]">还有 {steps.length - 2} 处进行中</div>}
    </div>
  );
};

export const StuckFlag: React.FC<{ reasons: string[] }> = ({ reasons }) =>
  reasons.length ? (
    <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: 'var(--ew-error)', whiteSpace: 'nowrap' }}>
      <AlertTriangle size={12} /> {reasons.join('、')}
    </span>
  ) : null;

/** 读取文件为 base64（附件上传） */
export const fileToBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

export const STEP_KIND_PILL: Record<string, string> = { APPROVE: 'ew-pill-info', HANDLE: 'ew-pill-warning', AUTO: 'ew-pill-neutral' };
