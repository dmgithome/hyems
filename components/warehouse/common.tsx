import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { useZoneManagement } from '../../hooks/useZoneManagement';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { WAREHOUSE_TYPE_LABELS } from '../../shared/domain/inventory';
import { CONFIRM_STATUS_LABELS, DIRECT_EFFECT_TEXT, type ConfirmStatus } from '../../shared/domain/confirmFlow';
import { parseScanText } from '../../shared/domain/deviceCode';
import type { ConfirmFlowView, ConfirmTaskView, ProductModel, UserSummary, Warehouse, WarehouseBin } from '../../types';

// --------------------------------------------
// 仓储作业（S5）页面共用：仓库 / 库位 / 物料选择、确认进度、填写原因弹窗、格式化
// --------------------------------------------

export const fmtTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

export const fmtDate = (iso?: string | null) => (iso ? String(iso).slice(0, 10) : '—');

/** 数量：整数不带小数，其余最多两位 */
export const fmtQty = (n?: number | null) => (n == null ? '—' : Number.isInteger(Number(n)) ? String(n) : Number(n).toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

export const fmtAmount = (n?: number | null) => (n == null ? '—' : `¥${Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** 序列号输入：换行、逗号、空格分隔，去重 */
export const parseSerials = (raw: string): string[] =>
  Array.from(new Set(raw.split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean)));

/**
 * 扫码枪 / 粘贴的序列号：按 parseSerials 拆分，系统自己打印的设备二维码（网址）取出其中的序列号；
 * 返回 { sn, raw }，raw 为原始扫码内容（留痕用）。
 */
export const parseScannedSerials = (raw: string): Array<{ sn: string; raw: string }> => {
  const seen = new Set<string>();
  const out: Array<{ sn: string; raw: string }> = [];
  for (const token of parseSerials(raw)) {
    const parsed = parseScanText(token);
    const sn = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim();
    if (!sn || seen.has(sn)) continue;
    seen.add(sn);
    out.push({ sn, raw: token });
  }
  return out;
};

export const errMsg = (e: unknown, fallback = '操作失败') => (e as any)?.message || fallback;

/** 页面标题（与现有页面一致） */
export const PageHeader: React.FC<{ kicker: string; title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }> = ({ kicker, title, subtitle, actions }) => (
  <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
    <div>
      <div className="ew-kicker">{kicker}</div>
      <h1 className="ew-page-title">{title}</h1>
      {subtitle && <p className="ew-page-subtitle">{subtitle}</p>}
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>
);

/** 状态标签：tone 为 success / warning / danger / info / neutral */
export const Pill: React.FC<{ tone?: 'success' | 'warning' | 'danger' | 'info' | 'neutral'; children: React.ReactNode; title?: string }> = ({ tone = 'neutral', children, title }) => (
  <span className={`ew-pill ew-pill-${tone}`} style={{ whiteSpace: 'nowrap' }} title={title}>{children}</span>
);

/** 状态 → 标签颜色（各单据通用的大致约定） */
export const statusTone = (status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' => {
  if (['DONE', 'RECEIVED', 'APPROVED', 'PASS', 'FOUND', 'LOCATION_FIXED', 'CONCESSION', 'ACTIVE'].includes(status)) return 'success';
  if (['CONFIRMING', 'IN_TRANSIT', 'COUNTING', 'REVIEWING', 'RUNNING', 'ISSUED', 'PENDING'].includes(status)) return 'info';
  if (['PARTIAL', 'PARTIAL_RETURNED', 'RETURNED', 'WITHDRAWN', 'DRAFT'].includes(status)) return 'warning';
  if (['REJECTED', 'FAIL', 'LOST', 'VOID', 'CANCELLED', 'REVERSED', 'DISABLED'].includes(status)) return 'danger';
  return 'neutral';
};

// --------------------------------------------
// 仓库、库位、物料
// --------------------------------------------

/** 仓库列表（随 warehouse 刷新域更新）；all=true 含已停用 */
export function useWarehouses(all = false) {
  const [list, setList] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const version = useStore((s) => s.refreshVersions.warehouse);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getWarehouses(all)
      .then((rows) => { if (!cancelled) setList(rows); })
      .catch(() => { if (!cancelled) setList([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [all, version]);
  return { warehouses: list, loading };
}

/** 物料字典（含 track_mode、unit） */
export function useProducts() {
  const [list, setList] = useState<ProductModel[]>([]);
  const version = useStore((s) => s.refreshVersions.inventory);
  useEffect(() => {
    let cancelled = false;
    api.getProducts()
      .then((rows: ProductModel[]) => { if (!cancelled) setList(rows); })
      .catch(() => { if (!cancelled) setList([]); });
    return () => { cancelled = true; };
  }, [version]);
  return list;
}

export const warehouseLabel = (w: Pick<Warehouse, 'name' | 'type' | 'status'>) =>
  `${w.name}（${WAREHOUSE_TYPE_LABELS[w.type] ?? w.type}${w.status === 'DISABLED' ? '，已停用' : ''}）`;

interface WarehouseSelectProps {
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  /** available：只列计入可用的（常规仓、现场备件仓）；all：功能区开启时含全部启用仓（不含在途），关闭时仅列业务仓 */
  scope?: 'available' | 'all';
  /** 预先加载好的列表（不传则自行加载） */
  warehouses?: Warehouse[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  excludeIds?: number[];
  className?: string;
}

export const WarehouseSelect: React.FC<WarehouseSelectProps> = ({
  value, onChange, scope = 'available', warehouses, placeholder = '请选择仓库', required, disabled, excludeIds = [], className = 'ew-input',
}) => {
  const loaded = useWarehouses(false);
  const zonesOn = useZoneManagement();
  const source = warehouses ?? loaded.warehouses;
  const allowSystem = scope === 'all' && zonesOn;
  const options = source.filter((w) =>
    w.status === 'ACTIVE' && w.type !== 'IN_TRANSIT' && (allowSystem || w.counts_available) && !excludeIds.includes(w.id)
  );
  return (
    <select className={className} value={value ?? ''} required={required} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {options.map((w) => (
        <option key={w.id} value={w.id}>{warehouseLabel(w)}</option>
      ))}
    </select>
  );
};

/** 某仓库的启用库位；未建库位时只有“不分库位” */
export function useBins(warehouseId: number | null | undefined) {
  const [bins, setBins] = useState<WarehouseBin[]>([]);
  const version = useStore((s) => s.refreshVersions.warehouse);
  useEffect(() => {
    if (!warehouseId) {
      setBins([]);
      return;
    }
    let cancelled = false;
    api.getWarehouse(warehouseId)
      .then((w) => { if (!cancelled) setBins(w.bins.filter((b) => b.status === 'ACTIVE')); })
      .catch(() => { if (!cancelled) setBins([]); });
    return () => { cancelled = true; };
  }, [warehouseId, version]);
  return bins;
}

export const BinSelect: React.FC<{
  warehouseId: number | null | undefined;
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  className?: string;
  emptyLabel?: string;
}> = ({ warehouseId, value, onChange, disabled, className = 'ew-input', emptyLabel = '不分库位' }) => {
  const bins = useBins(warehouseId);
  return (
    <select className={className} value={value ?? ''} disabled={disabled || !warehouseId} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{emptyLabel}</option>
      {bins.map((b) => (
        <option key={b.id} value={b.id}>{b.code}{b.remark ? ` · ${b.remark}` : ''}</option>
      ))}
    </select>
  );
};

/** 物料选择；trackMode 指定时只列该管理方式的物料 */
export const ProductSelect: React.FC<{
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  products?: ProductModel[];
  trackMode?: 'SERIAL' | 'QUANTITY';
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}> = ({ value, onChange, products, trackMode, placeholder = '请选择物料', disabled, className = 'ew-input' }) => {
  const loaded = useProducts();
  const source = products ?? loaded;
  const options = useMemo(
    () => source.filter((p) => !trackMode || (p.track_mode || 'SERIAL') === trackMode).sort((a, b) => String(a.model_name).localeCompare(String(b.model_name))),
    [source, trackMode]
  );
  return (
    <select className={className} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {options.map((p) => (
        <option key={p.id} value={p.id}>{p.model_name}{p.model_code ? `（${p.model_code}）` : ''}{p.unit ? ` · ${p.unit}` : ''}</option>
      ))}
    </select>
  );
};

// --------------------------------------------
// 人员
// --------------------------------------------

/** 在职用户（id → 用户），用于显示多选人员的名字 */
export function useUserMap() {
  const [users, setUsers] = useState<Map<number, UserSummary>>(new Map());
  const version = useStore((s) => s.refreshVersions.users);
  useEffect(() => {
    let cancelled = false;
    api.getUserOptions()
      .then((rows) => { if (!cancelled) setUsers(new Map(rows.map((u) => [u.id, u]))); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [version]);
  return users;
}

/** 多选人员：已选显示为标签，下面用选人组件追加 */
export const UserMultiPicker: React.FC<{
  value: number[];
  onChange: (ids: number[]) => void;
  /** 不传则自行加载 */
  users?: Map<number, UserSummary>;
  disabled?: boolean;
  placeholder?: string;
  /** 未选任何人时的提示 */
  emptyText?: React.ReactNode;
  excludeIds?: number[];
}> = ({ value, onChange, users, disabled, placeholder = '添加人员', emptyText, excludeIds = [] }) => {
  const loaded = useUserMap();
  const map = users ?? loaded;
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-[1.5rem] flex-wrap gap-1">
        {value.length === 0 && emptyText && <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{emptyText}</span>}
        {value.map((id) => (
          <span key={id} className="ew-pill ew-pill-info">
            {map.get(id)?.display_name ?? `#${id}`}
            {!disabled && <button type="button" className="ml-1" onClick={() => onChange(value.filter((v) => v !== id))} aria-label="移除"><X size={11} /></button>}
          </span>
        ))}
      </div>
      {!disabled && <UserPicker value={null} onChange={(id) => id && !value.includes(id) && onChange([...value, id])} excludeIds={[...value, ...excludeIds]} placeholder={placeholder} />}
    </div>
  );
};

// --------------------------------------------
// 确认环节进度
// --------------------------------------------

export const CONFIRM_TASK_STATUS_LABELS: Record<string, string> = {
  PENDING: '待处理',
  DONE: '同意',
  RETURNED: '退回',
  REJECTED: '不同意',
  TRANSFERRED: '已转交',
  AUTO_PASSED: '自动通过',
  SKIPPED: '已跳过',
  CANCELLED: '已取消',
};

export const CONFIRM_LOG_LABELS: Record<string, string> = {
  SUBMIT: '提交',
  APPROVE: '同意',
  RETURN: '退回',
  REJECT: '不同意',
  TRANSFER: '转交',
  FORWARD: '超时自动转交',
  DELEGATE_OUT: '转给代理人',
  AUTO_PASS: '自动通过',
  WITHDRAW: '撤回',
  CANCEL: '取消',
  APPROVED: '全部通过',
  DIRECT: '直接生效',
  NO_HANDLER: '找不到处理人，交系统管理员',
  INTERVENE_REASSIGN: '管理员换人',
  INTERVENE_SKIP: '管理员跳过',
};

const taskTone = (status: string) =>
  status === 'PENDING' ? 'info' : ['DONE', 'AUTO_PASSED'].includes(status) ? 'success' : ['RETURNED', 'SKIPPED', 'TRANSFERRED'].includes(status) ? 'warning' : status === 'REJECTED' ? 'danger' : 'neutral';

/** 管理员干预（flow.intervene）：换处理人或跳过当前环节，原因必填 */
export const InterveneDialog: React.FC<{ task: ConfirmTaskView | null; onClose: () => void; onDone?: () => void }> = ({ task, onClose, onDone }) => {
  const [action, setAction] = useState<'REASSIGN' | 'SKIP'>('REASSIGN');
  const [toUser, setToUser] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setAction('REASSIGN');
    setToUser(null);
    setReason('');
  }, [task]);
  if (!task) return null;
  const submit = async () => {
    if (action === 'REASSIGN' && !toUser) return toast.error('请选择新的处理人');
    if (!reason.trim()) return toast.error('请填写干预原因');
    setBusy(true);
    try {
      await api.interveneConfirmTask(task.id, { action, to_user_id: action === 'REASSIGN' ? toUser! : undefined, reason: reason.trim() });
      toast.success(action === 'REASSIGN' ? '已换处理人' : '已跳过该环节');
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title={`管理员干预 · ${task.step_name}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-danger" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确认干预'}</button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div style={{ color: 'var(--ew-text-secondary)' }}>当前处理人：{task.handler_name}{task.principal_name ? `（代 ${task.principal_name}）` : ''}，到达于 {fmtTime(task.arrived_at)}</div>
        <div className="flex gap-4">
          <label className="inline-flex items-center gap-1.5"><input type="radio" checked={action === 'REASSIGN'} onChange={() => setAction('REASSIGN')} />换处理人</label>
          <label className="inline-flex items-center gap-1.5"><input type="radio" checked={action === 'SKIP'} onChange={() => setAction('SKIP')} />跳过本环节</label>
        </div>
        {action === 'REASSIGN' && (
          <label className="ew-field">
            <span>新的处理人 <span className="text-[var(--ew-error)]">*</span></span>
            <UserPicker value={toUser} onChange={setToUser} excludeIds={[task.handler_id]} />
          </label>
        )}
        <label className="ew-field">
          <span>干预原因 <span className="text-[var(--ew-error)]">*</span></span>
          <textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：处理人长期休假、人员调整" />
        </label>
      </div>
    </Modal>
  );
};

/** 确认进度：本轮各环节处理情况 + 操作日志（可折叠）；有 flow.intervene 权限时待处理任务旁显示“干预” */
export const ConfirmProgress: React.FC<{ flow: ConfirmFlowView | null | undefined; title?: string; compact?: boolean; onChanged?: () => void }> = ({ flow, title = '确认进度', compact, onChanged }) => {
  const [showLogs, setShowLogs] = useState(false);
  const [intervening, setIntervening] = useState<ConfirmTaskView | null>(null);
  const canIntervene = useCan('flow.intervene');
  if (!flow) return null;
  const roundTasks = flow.tasks.filter((t) => t.round_no === flow.round_no);
  const stepsInRound = flow.steps.length ? flow.steps : Array.from(new Map(roundTasks.map((t) => [t.step_seq, { seq: t.step_seq, name: t.step_name }])).values());
  return (
    <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{title}</span>
        <Pill tone={statusTone(flow.status)}>{CONFIRM_STATUS_LABELS[flow.status as ConfirmStatus] ?? flow.status}</Pill>
        {flow.round_no > 1 && <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>第 {flow.round_no} 轮</span>}
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>发起人 {flow.submitter_name} · {fmtTime(flow.started_at)}</span>
      </div>
      <div className="space-y-1.5">
        {stepsInRound.length === 0 && flow.status === 'APPROVED' && (
          <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
            {[...flow.logs].reverse().find((l) => l.action === 'SUBMIT' || l.action === 'DIRECT')?.action === 'DIRECT'
              ? `${DIRECT_EFFECT_TEXT}（可在「仓储设置」中添加确认环节）`
              : '本次无需确认（金额未达环节门槛），提交即通过'}
          </div>
        )}
        {stepsInRound.map((step) => {
          const tasks = roundTasks.filter((t) => t.step_seq === step.seq);
          const current = flow.status === 'RUNNING' && flow.current_seq === step.seq;
          return (
            <div key={step.seq} className="flex flex-wrap items-start gap-2 text-xs">
              <span className="min-w-[5rem] font-medium" style={{ color: current ? 'var(--ew-secondary)' : 'var(--ew-text-secondary)' }}>
                {step.seq}. {step.name}
              </span>
              {tasks.length === 0 ? (
                <span style={{ color: 'var(--ew-text-muted)' }}>{flow.status === 'RUNNING' ? '未到达' : '—'}</span>
              ) : (
                <div className="flex flex-1 flex-col gap-1">
                  {tasks.map((t) => (
                    <div key={t.id} className="flex flex-wrap items-center gap-2">
                      <span style={{ color: 'var(--ew-text-primary)' }}>{t.handler_name}{t.principal_name ? `（代 ${t.principal_name}）` : ''}</span>
                      <Pill tone={taskTone(t.status) as any}>{CONFIRM_TASK_STATUS_LABELS[t.status] ?? t.status}</Pill>
                      {t.status === 'PENDING' && t.due_at && <span style={{ color: 'var(--ew-text-muted)' }}>时限 {fmtTime(t.due_at)}</span>}
                      {t.done_at && t.status !== 'PENDING' && <span style={{ color: 'var(--ew-text-muted)' }}>{fmtTime(t.done_at)}</span>}
                      {t.comment && <span style={{ color: 'var(--ew-text-secondary)' }}>“{t.comment}”</span>}
                      {canIntervene && t.status === 'PENDING' && flow.status === 'RUNNING' && (
                        <button type="button" className="underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => setIntervening(t)}>干预</button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!compact && flow.logs.length > 0 && (
        <div>
          <button type="button" className="text-xs" style={{ color: 'var(--ew-secondary)' }} onClick={() => setShowLogs((v) => !v)}>
            {showLogs ? '收起日志' : `查看日志（${flow.logs.length}）`}
          </button>
          {showLogs && (
            <div className="mt-1 space-y-0.5 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
              {flow.logs.map((l) => (
                <div key={l.id}>
                  {fmtTime(l.created_at)} · {l.operator || '系统'} · {CONFIRM_LOG_LABELS[l.action] ?? l.action}
                  {l.source === 'MOBILE' ? '（手机）' : ''}{l.comment ? `：${l.comment}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <InterveneDialog task={intervening} onClose={() => setIntervening(null)} onDone={onChanged} />
    </div>
  );
};

// --------------------------------------------
// 填写原因 / 备注后执行的小弹窗（撤销、释放、作废、拒收…）
// --------------------------------------------

export interface PromptState {
  title: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  confirmText?: string;
  danger?: boolean;
  /** 弹窗中额外显示的说明 */
  hint?: React.ReactNode;
  onSubmit: (text: string) => Promise<unknown>;
}

export const PromptModal: React.FC<{ state: PromptState | null; onClose: () => void }> = ({ state, onClose }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(''), [state]);
  if (!state) return null;
  const submit = async () => {
    if (state.required !== false && !text.trim()) return toast.error(`请填写${state.label}`);
    setBusy(true);
    try {
      await state.onSubmit(text.trim());
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title={state.title}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className={state.danger ? 'ew-btn-danger' : 'ew-btn-primary'} onClick={() => void submit()} disabled={busy}>
            {busy ? '提交中…' : state.confirmText ?? '确定'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {state.hint && <div className="ew-banner ew-banner-warning text-sm">{state.hint}</div>}
        <label className="ew-field">
          <span>{state.label}{state.required !== false && <span className="text-[var(--ew-error)]"> *</span>}</span>
          <textarea className="ew-input ew-textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={state.placeholder} autoFocus />
        </label>
      </div>
    </Modal>
  );
};

/** 页面内使用：const [prompt, ask] = usePrompt(); …; <PromptModal state={prompt} onClose={() => ask(null)} /> */
export function usePrompt() {
  const [state, setState] = useState<PromptState | null>(null);
  return [state, setState] as const;
}

/** 空表格行 */
export const EmptyRow: React.FC<{ colSpan: number; loading?: boolean; text?: string }> = ({ colSpan, loading, text = '暂无数据' }) => (
  <tr>
    <td colSpan={colSpan} className="px-4 py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>{loading ? '加载中…' : text}</td>
  </tr>
);

/** 状态筛选按钮组 */
export function FilterChips<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string; count?: number }> }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`ew-chip ${value === o.value ? 'ew-chip-active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}{o.count != null ? ` ${o.count}` : ''}
        </button>
      ))}
    </div>
  );
}
