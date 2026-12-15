import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Paperclip, Upload, X } from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import { compressImage } from '../AttachmentPanel';
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_BYTES } from '../../shared/domain/attachments';
import { PLAN_STATUS_LABELS as SHARED_PLAN_STATUS_LABELS } from '../../shared/domain/siteOps';
import type { AttachmentItem, SiteAttachmentBrief, SiteConfirmation, SiteConfirmRequest, SiteLog, SopGuide } from '../../types';
import { EmptyRow, errMsg, fmtTime, Pill, PromptModal, usePrompt } from '../warehouse/common';

export {
  EmptyRow, errMsg, FilterChips, fmtDate, fmtTime, PageHeader, Pill, PromptModal, UserMultiPicker, usePrompt, useUserMap,
} from '../warehouse/common';

// --------------------------------------------
// 现场运维（S6）页面共用：医院选择、状态标签、附件上传、院方确认、日志
// 业务规则与标签以 shared/domain/siteOps、repairSla、assessment 为准；这里只放显示用的状态文字
// --------------------------------------------

/** 本地日期 YYYY-MM-DD */
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 月份加减：YYYY-MM */
export const shiftMonth = (month: string, delta: number) => {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + delta;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

export const thisMonth = () => todayStr().slice(0, 7);

/** 分钟 → “x 小时 y 分” */
export const fmtMinutes = (m?: number | null) => {
  if (m == null) return '—';
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h > 0 ? `${h} 小时${r ? ` ${r} 分` : ''}` : `${r} 分钟`;
};

export const useSiteVersion = () => useStore((s) => s.refreshVersions.site);

/** 弹窗里再开弹窗：挂到 body，避免被外层弹窗的滚动区域裁切 */
export const Overlay: React.FC<{ children: React.ReactNode }> = ({ children }) => createPortal(children, document.body);

export const Dialog: React.FC<React.ComponentProps<typeof Modal>> = (props) => (
  <Overlay><Modal {...props} /></Overlay>
);

// ---------------- 状态文字（显示用） ----------------
/** 计划状态（含 WP5 返厂免检），以 shared/domain/siteOps 为准 */
export const PLAN_STATUS_LABELS: Record<string, string> = SHARED_PLAN_STATUS_LABELS;
export const RECORD_STATUS_LABELS: Record<string, string> = {
  DRAFT: '执行中', PENDING_CONFIRM: '待院方确认', CONFIRMED: '院方已确认', UNCONFIRMED_CLOSED: '未确认关闭', VOID: '已作废', CORRECTION: '更正记录', CLOSED: '未找到设备',
};
export const RECORD_OUTCOME_LABELS: Record<string, string> = { ALL_OK: '全部正常', HAS_ISSUE: '有异常', DEVICE_NOT_FOUND: '未找到设备' };
export const CONFIRM_STATUS_TEXT: Record<string, string> = { SENT: '等待院方确认', CONFIRMED: '院方已确认', OBJECTED: '院方有异议', EXPIRED: '已失效', UNCONFIRMED_CLOSED: '未确认关闭', SUPERSEDED: '已改为现场签名' };
export const CONFIRM_MODE_TEXT: Record<string, string> = { SIGNATURE: '现场签名', SMS: '短信确认', NONE: '无需院方确认' };
/** 巡查养护记录录入方式 */
export const ENTRY_MODE_TEXT: Record<string, string> = { BATCH: '一键批量完成' };
export const ISSUE_STATUS_TEXT: Record<string, string> = { OPEN: '处理中', DONE: '已关闭', TO_REPAIR: '已转维修', CANCELLED: '已取消' };
export const ISSUE_SOURCE_TEXT: Record<string, string> = { INSPECTION: '巡查养护', ACCEPTANCE: '验收遗留', SPD_CHECK: 'SPD 核查', MANUAL: '手工登记' };
export const REPAIR_OUT_STATUS_TEXT: Record<string, string> = { PENDING: '待发出', SENT: '已发出', RETURNED: '已返回', CLOSED: '已关闭' };
export const FREQUENCY_TEXT: Record<string, string> = { MONTHLY: '每月', QUARTERLY: '每季', YEARLY: '每年' };

/** S6 各类状态 → 标签颜色 */
export const siteTone = (status?: string | null): 'success' | 'warning' | 'danger' | 'info' | 'neutral' => {
  const s = String(status ?? '');
  if (['CONFIRMED', 'ACCEPTED', 'DONE', 'IN_USE', 'SUBMITTED', 'FINAL', 'RETURNED', 'OK', 'ALL_OK', 'PASS'].includes(s)) return 'success';
  if (['PENDING_CONFIRM', 'TRIAL', 'PENDING', 'SENT', 'INSTALLING', 'OPEN', 'DRAFT'].includes(s)) return 'info';
  if (['CONDITIONAL', 'OVERDUE', 'UNCONFIRMED_CLOSED', 'OBJECTED', 'SUSPENDED', 'GAP', 'TO_REPAIR', 'PENDING_INSTALL', 'CORRECTION', 'HAS_ISSUE', 'CLOSED', 'DEVICE_NOT_FOUND'].includes(s)) return 'warning';
  if (['FAILED', 'FAIL', 'VOID', 'CANCELLED', 'WITHDRAWN', 'EXPIRED', 'NG'].includes(s)) return 'danger';
  return 'neutral';
};

export const StatusPill: React.FC<{ status?: string | null; labels?: Record<string, string>; text?: string }> = ({ status, labels, text }) => (
  <Pill tone={siteTone(status)}>{text ?? (status ? labels?.[status] ?? status : '—')}</Pill>
);

// ---------------- 医院（终端客户） ----------------
export interface TerminalOption {
  id: number;
  name: string;
}

/** 终端客户（医院）列表：取运维档案列表（每个终端客户一行，site.view）；无权限时为空 */
export function useTerminals() {
  const [list, setList] = useState<TerminalOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    api.getSiteProfiles()
      .then((rows) => {
        if (!cancelled) setList(rows.map((r) => ({ id: r.terminal_customer_id, name: r.terminal_customer_name })).sort((a, b) => a.name.localeCompare(b.name, 'zh')));
      })
      .catch(() => { if (!cancelled) setList([]); });
    return () => { cancelled = true; };
  }, []);
  return list;
}

export const TerminalSelect: React.FC<{
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  terminals?: TerminalOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}> = ({ value, onChange, terminals, placeholder = '全部医院', className = 'ew-input', disabled }) => {
  const loaded = useTerminals();
  const options = terminals ?? loaded;
  return (
    <select className={className} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {options.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
  );
};

// ---------------- 表单小件 ----------------
export const Field: React.FC<{ label: React.ReactNode; required?: boolean; hint?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ label, required, hint, children, className }) => (
  <label className={`ew-field ${className ?? ''}`}>
    <span>{label}{required && <span className="text-[var(--ew-error)]"> *</span>}</span>
    {children}
    {hint && <span className="ew-hint">{hint}</span>}
  </label>
);

/** 键值信息栅格（详情弹窗顶部） */
export const InfoGrid: React.FC<{ items: Array<[string, React.ReactNode]>; cols?: 2 | 3 }> = ({ items, cols = 2 }) => (
  <div className={`grid gap-x-6 gap-y-2 text-sm ${cols === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
    {items.map(([k, v]) => (
      <div key={k} className="flex gap-2">
        <span className="w-28 shrink-0" style={{ color: 'var(--ew-text-muted)' }}>{k}</span>
        <span className="min-w-0 break-words" style={{ color: 'var(--ew-text-primary)' }}>{v ?? '—'}</span>
      </div>
    ))}
  </div>
);

export const Section: React.FC<{ title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }> = ({ title, actions, children }) => (
  <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{title}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
    {children}
  </div>
);

// ---------------- 附件 ----------------
export const AttachmentLink: React.FC<{ id: number | null | undefined; label?: string }> = ({ id, label }) =>
  id ? (
    <a href={api.attachmentUrl(id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline" style={{ color: 'var(--ew-secondary)' }}>
      <Paperclip size={12} />{label ?? `附件 #${id}`}
    </a>
  ) : (
    <span style={{ color: 'var(--ew-text-muted)' }}>未上传</span>
  );

/** 上传按钮：上传到指定对象与种类，回传新附件（用于需要把附件 id 写回业务记录的场景） */
export const UploadButton: React.FC<{
  entityType: string;
  entityId: number;
  kind: string;
  label?: string;
  multiple?: boolean;
  accept?: string;
  disabled?: boolean;
  onUploaded: (items: AttachmentItem[]) => void;
}> = ({ entityType, entityId, kind, label = '上传', multiple, accept = ATTACHMENT_ACCEPT, disabled, onUploaded }) => {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const handle = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    const done: AttachmentItem[] = [];
    try {
      for (const file of Array.from(files)) {
        const { blob, name } = await compressImage(file);
        if (blob.size > ATTACHMENT_MAX_BYTES) {
          toast.error(`${file.name} 超过 20MB，未上传`);
          continue;
        }
        done.push(await api.uploadAttachmentFile({ entity_type: entityType, entity_id: entityId, kind, file: blob, file_name: name }));
      }
      if (done.length) onUploaded(done);
    } catch (e) {
      toast.error(errMsg(e, '上传失败'));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <>
      <input ref={ref} type="file" className="hidden" multiple={multiple} accept={accept} onChange={(e) => void handle(e.target.files)} />
      <button type="button" className="ew-btn-outline ew-btn-sm" disabled={disabled || busy} onClick={() => ref.current?.click()}>
        <Upload size={14} />{busy ? '上传中…' : label}
      </button>
    </>
  );
};

/** 照片列表（表单内）：上传追加、移除；值为附件 id */
/** 照片列表（表单内）：上传追加、移除；值为附件 id */
export const PhotoField: React.FC<{
  entityType: string;
  entityId: number;
  value: number[];
  onChange: (ids: number[]) => void;
  kind?: string;
  label?: string;
  disabled?: boolean;
}> = ({ entityType, entityId, value, onChange, kind = 'SITE_PHOTO', label = '上传照片', disabled }) => (
  <div className="flex flex-wrap items-center gap-2 text-xs">
    {value.map((id, i) => (
      <span key={id} className="ew-pill ew-pill-info">
        <a href={api.attachmentUrl(id)} target="_blank" rel="noreferrer">照片 {i + 1}</a>
        {!disabled && <button type="button" className="ml-1" onClick={() => onChange(value.filter((x) => x !== id))} aria-label="移除"><X size={11} /></button>}
      </span>
    ))}
    {!disabled && <UploadButton entityType={entityType} entityId={entityId} kind={kind} label={label} multiple accept="image/*" onUploaded={(items) => onChange([...value, ...items.map((a) => a.id)])} />}
  </div>
);

/** 照片与通用留痕附件列表（支持照片、PDF、Word、Excel、截图等）：显示真实文件名，可上传追加或移除 */
export const SiteAttachmentList: React.FC<{
  entityType: string;
  entityId: number;
  value: number[];
  meta?: SiteAttachmentBrief[];
  onChange?: (ids: number[]) => void;
  kind?: string;
  label?: string;
  accept?: string;
  disabled?: boolean;
}> = ({ entityType, entityId, value, meta, onChange, kind = 'SITE_PHOTO', label = '上传照片 / 附件', accept = ATTACHMENT_ACCEPT, disabled }) => {
  const byId = new Map<number, SiteAttachmentBrief>((meta ?? []).map((m) => [m.id, m]));
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {value.map((id, i) => {
        const m = byId.get(id);
        const text = m?.file_name || `留痕附件 ${i + 1}`;
        return (
          <span key={id} className="ew-pill ew-pill-info inline-flex items-center gap-1">
            <Paperclip size={11} />
            <a href={api.attachmentUrl(id)} target="_blank" rel="noreferrer" className="max-w-[14rem] truncate underline" title={text}>{text}</a>
            {!disabled && onChange && (
              <button type="button" className="ml-0.5" onClick={() => onChange(value.filter((x) => x !== id))} aria-label="移除"><X size={11} /></button>
            )}
          </span>
        );
      })}
      {!disabled && onChange && (
        <UploadButton
          entityType={entityType}
          entityId={entityId}
          kind={kind}
          label={label}
          multiple
          accept={accept}
          onUploaded={(items) => onChange(Array.from(new Set([...value, ...items.map((a) => a.id)])))}
        />
      )}
    </div>
  );
};

/** 巡查养护模板级 SOP 作业指导卡（支持默认收起或展开） */
export const SopCardBox: React.FC<{ sop: SopGuide | null | undefined; defaultOpen?: boolean; actions?: React.ReactNode }> = ({ sop, defaultOpen = false, actions }) => {
  const [open, setOpen] = useState(defaultOpen);
  if (!sop) return null;
  return (
    <div className="rounded-xl border p-3 text-xs space-y-2" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex flex-wrap items-center gap-2 text-left font-medium" style={{ color: 'var(--ew-text-primary)' }} onClick={() => setOpen((v) => !v)}>
          <Pill tone="info">{sop.sop_code} · {sop.version}</Pill>
          <span className="text-sm font-semibold">{sop.title}</span>
          <span className="underline" style={{ color: 'var(--ew-secondary)' }}>{open ? '收起步骤' : `展开 SOP 步骤（${sop.steps.length} 步）`}</span>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {sop.attachment_id ? <AttachmentLink id={sop.attachment_id} label={sop.attachment_name ?? '查看完整 SOP 文档'} /> : null}
          {actions}
        </div>
      </div>
      {open && (
        <div className="space-y-2 pt-1" style={{ color: 'var(--ew-text-secondary)' }}>
          {sop.prep_notes && (
            <div className="rounded-lg px-2.5 py-1.5" style={{ background: 'var(--ew-surface)' }}>
              <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>作业前准备与注意：</span>{sop.prep_notes}
            </div>
          )}
          <ol className="list-decimal space-y-1 pl-5">
            {sop.steps.map((step, i) => <li key={i}>{step}</li>)}
          </ol>
        </div>
      )}
    </div>
  );
};

// ---------------- 日志 ----------------
export const LogList: React.FC<{ logs?: SiteLog[]; labels?: Record<string, string> }> = ({ logs, labels }) => {
  const [open, setOpen] = useState(false);
  if (!logs || logs.length === 0) return null;
  return (
    <div>
      <button type="button" className="text-xs" style={{ color: 'var(--ew-secondary)' }} onClick={() => setOpen((v) => !v)}>
        {open ? '收起日志' : `查看日志（${logs.length}）`}
      </button>
      {open && (
        <div className="mt-1 space-y-0.5 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
          {logs.map((l) => (
            <div key={l.id}>
              {fmtTime(l.created_at)} · {l.operator || '系统'} · {labels?.[l.action] ?? l.action}
              {l.source === 'MOBILE' ? '（手机）' : ''}{l.comment ? `：${l.comment}` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ---------------- 院方确认 ----------------
export const SIGN_ENTITY: Record<SiteConfirmation['biz_type'], string> = { INSPECTION: 'SITE_RECORD', REPAIR: 'REPAIR', ACCEPTANCE: 'ACCEPTANCE' };

/** 院方确认方式：现场签名（上传签名图片）或短信链接（默认发院内设备责任人手机） */
export const ConfirmRequestFields: React.FC<{
  bizType: SiteConfirmation['biz_type'];
  bizId: number;
  value: SiteConfirmRequest;
  onChange: (v: SiteConfirmRequest) => void;
}> = ({ bizType, bizId, value, onChange }) => (
  <div className="space-y-3">
    <div className="flex gap-4 text-sm">
      <label className="inline-flex items-center gap-1.5"><input type="radio" checked={value.mode === 'SIGNATURE'} onChange={() => onChange({ ...value, mode: 'SIGNATURE' })} />现场手写签名</label>
      <label className="inline-flex items-center gap-1.5"><input type="radio" checked={value.mode === 'SMS'} onChange={() => onChange({ ...value, mode: 'SMS' })} />短信链接确认</label>
    </div>
    {value.mode === 'SIGNATURE' ? (
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="签字人" required>
          <input className="ew-input" value={value.signer_name ?? ''} onChange={(e) => onChange({ ...value, signer_name: e.target.value })} placeholder="院方设备责任人姓名" />
        </Field>
        <Field label="签名图片" required hint="手机端可直接在屏幕上签名；电脑端上传签字照片或扫描件">
          <div className="flex items-center gap-2">
            <UploadButton entityType={SIGN_ENTITY[bizType]} entityId={bizId} kind="SITE_SIGNATURE" label={value.signature_attachment_id ? '重新上传' : '上传签名'} accept="image/*,.pdf"
              onUploaded={(items) => onChange({ ...value, signature_attachment_id: items[items.length - 1].id })} />
            {value.signature_attachment_id ? <AttachmentLink id={value.signature_attachment_id} label="已上传签名" /> : null}
          </div>
        </Field>
      </div>
    ) : (
      <Field label="接收手机号" hint="不填则发到运维档案中的院内设备责任人；链接 7 天有效、只能用一次，1 个工作日未确认自动重发一次">
        <input className="ew-input" value={value.phone ?? ''} onChange={(e) => onChange({ ...value, phone: e.target.value })} placeholder="默认院内设备责任人手机" />
      </Field>
    )}
  </div>
);

export const validateConfirmRequest = (v: SiteConfirmRequest): string | null => {
  if (v.mode === 'SIGNATURE') {
    if (!v.signer_name?.trim()) return '请填写签字人姓名';
    if (!v.signature_attachment_id) return '请上传院方签名';
  } else if (v.phone && !/^1\d{10}$/.test(v.phone.trim())) return '手机号须为 11 位';
  return null;
};

const cleanConfirm = (v: SiteConfirmRequest): SiteConfirmRequest =>
  v.mode === 'SIGNATURE'
    ? { mode: 'SIGNATURE', signer_name: v.signer_name?.trim(), signature_attachment_id: v.signature_attachment_id }
    : { mode: 'SMS', phone: v.phone?.trim() || undefined };

/** 发起院方确认弹窗（巡查记录、维修工单；验收有异议后重新发起也可用） */
export const ConfirmRequestModal: React.FC<{
  bizType: SiteConfirmation['biz_type'];
  bizId: number;
  title?: string;
  onClose: () => void;
  onDone: (list: SiteConfirmation[]) => void;
}> = ({ bizType, bizId, title = '发起院方确认', onClose, onDone }) => {
  const [v, setV] = useState<SiteConfirmRequest>({ mode: 'SIGNATURE' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const err = validateConfirmRequest(v);
    if (err) return toast.error(err);
    setBusy(true);
    try {
      const list = await api.requestSiteConfirmation({ biz_type: bizType, biz_id: bizId, ...cleanConfirm(v) });
      toast.success(v.mode === 'SIGNATURE' ? '院方已签名确认' : '确认短信已发出');
      onDone(list);
      onClose();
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
      title={title}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : v.mode === 'SIGNATURE' ? '确认签名' : '发送短信'}</button>
        </>
      }
    >
      <ConfirmRequestFields bizType={bizType} bizId={bizId} value={v} onChange={setV} />
    </Dialog>
  );
};

export { cleanConfirm };

/** 院方确认记录：重发短信、未确认关闭（发起满 5 个工作日，说明联系情况） */
export const ConfirmationList: React.FC<{
  bizType: SiteConfirmation['biz_type'];
  bizId: number;
  list: SiteConfirmation[];
  /** 可以发起新的确认（业务状态允许时） */
  canRequest?: boolean;
  canHandle?: boolean;
  onChanged: (list: SiteConfirmation[]) => void;
}> = ({ bizType, bizId, list, canRequest, canHandle = true, onChanged }) => {
  const [prompt, ask] = usePrompt();
  const [requesting, setRequesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = list.some((c) => c.status === 'SENT');
  const resend = async (c: SiteConfirmation) => {
    setBusy(true);
    try {
      onChanged(await api.resendSiteConfirmation(c.id));
      toast.success('已重新发送确认短信（旧链接失效）');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const close = (c: SiteConfirmation) => ask({
    title: '院方未确认关闭',
    label: '联系情况说明',
    placeholder: '如：三次电话未接，已微信留言',
    hint: '短信发出满 5 个工作日仍未确认，可标记“院方未确认”关闭，报表中单独统计。',
    danger: true,
    confirmText: '未确认关闭',
    onSubmit: async (note) => { onChanged(await api.closeSiteConfirmationUnconfirmed(c.id, note)); toast.success('已标记院方未确认'); },
  });
  return (
    <Section
      title="院方确认"
      actions={canRequest && canHandle && !pending ? <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setRequesting(true)}>发起院方确认</button> : undefined}
    >
      <table className="ew-table w-full text-xs">
        <thead>
          <tr>
            <th className="text-left">方式</th>
            <th className="text-left">状态</th>
            <th className="text-left">签字人 / 手机</th>
            <th className="text-left">发起</th>
            <th className="text-left">确认 / 关闭</th>
            <th className="text-left">说明</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <EmptyRow colSpan={7} text="还没有发起院方确认" />
          ) : (
            list.map((c) => (
              <tr key={c.id}>
                <td>
                  {CONFIRM_MODE_TEXT[c.mode] ?? c.mode}
                  {c.batch_size > 1 && <div style={{ color: 'var(--ew-text-muted)' }} title={c.batch_no ?? ''}>同批 {c.batch_size} 条</div>}
                </td>
                <td><StatusPill status={c.status} labels={CONFIRM_STATUS_TEXT} /></td>
                <td>
                  {c.signer_name || '—'}{c.phone ? ` / ${c.phone}` : ''}
                  {c.signature_attachment_id ? <span className="ml-1"><AttachmentLink id={c.signature_attachment_id} label="签名" /></span> : null}
                </td>
                <td>{c.created_by_name ?? '—'} · {fmtTime(c.sent_at ?? c.created_at)}{c.resent_at ? `（重发 ${fmtTime(c.resent_at)}）` : ''}</td>
                <td>{fmtTime(c.confirmed_at)}</td>
                <td>{c.objection ? `异议：${c.objection}` : c.closed_note ?? ''}</td>
                <td className="whitespace-nowrap text-right">
                  {c.status === 'SENT' && canHandle && (
                    <>
                      <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} disabled={busy} onClick={() => void resend(c)}>重发</button>
                      <button type="button" className="ml-2 underline" style={{ color: 'var(--ew-tertiary)' }} disabled={busy} onClick={() => close(c)}>未确认关闭</button>
                    </>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {list.some((c) => c.status === 'OBJECTED') && !pending && canRequest && (
        <div className="ew-hint">院方有异议：处理后可重新发起确认。</div>
      )}
      {requesting && <ConfirmRequestModal bizType={bizType} bizId={bizId} onClose={() => setRequesting(false)} onDone={onChanged} />}
      <Overlay><PromptModal state={prompt} onClose={() => ask(null)} /></Overlay>
    </Section>
  );
};
