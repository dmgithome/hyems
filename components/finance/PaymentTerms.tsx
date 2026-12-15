import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, Plus, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import {
  INVOICE_RULES,
  TERM_NAMES,
  TERM_PRESETS,
  TERM_STATUS_LABELS,
  TRIGGER_EVENTS,
  buildPresetTerms,
  splitByRatio,
} from '../../shared/domain/paymentTerms';
import type { FlowContractType, PaymentTermDraft, PaymentTermsView, TermStatusCode } from '../../types';

// --------------------------------------------
// 款项计划（S3）：编辑器（合同工作台，随保存 / 变更单提交）与只读面板（合同详情）
// --------------------------------------------

const KIND = (type: FlowContractType) => (type === 'purchase' ? 'PURCHASE' : 'SALES');
const cents = (n: number) => Math.round(Number(n || 0) * 100);
const yuan = (n: number) => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const triggerLabel = (type: FlowContractType, code: string) => {
  const t = TRIGGER_EVENTS.find((e) => e.code === code);
  return t?.labelByType?.[KIND(type)] ?? t?.label ?? code;
};

export const TERM_STATUS_PILL: Record<TermStatusCode, string> = {
  PENDING_TRIGGER: 'ew-pill-neutral',
  NOT_DUE: 'ew-pill-info',
  DUE_SOON: 'ew-pill-warning',
  OVERDUE: 'ew-pill-danger',
  PARTIAL: 'ew-pill-info',
  SETTLED: 'ew-pill-success',
};

/** 款项草稿签名（判断是否有改动） */
export const termsSignature = (terms: PaymentTermDraft[]) =>
  JSON.stringify(terms.map((t) => [t.id ?? 0, t.name_code, cents(t.amount), t.ratio ?? null, t.trigger_event, Number(t.offset_days || 0), t.fixed_date ?? null, t.invoice_rule]));

/** 详情返回的款项转为可编辑草稿 */
export const toTermDrafts = (view: PaymentTermsView): PaymentTermDraft[] =>
  view.terms.map((t) => ({
    id: t.id, name_code: t.name_code, name: t.name, ratio: t.ratio, amount: t.amount, trigger_event: t.trigger_event,
    offset_days: t.offset_days, fixed_date: t.fixed_date, invoice_rule: t.invoice_rule, remarks: t.remarks ?? null,
  }));

/** 合同总额变化后按比例重算（比例合计 100% 时尾差给最后一笔） */
const rebalance = (terms: PaymentTermDraft[], total: number): PaymentTermDraft[] => {
  if (terms.length === 0 || terms.some((t) => t.ratio == null)) return terms;
  const amounts = splitByRatio(total, terms.map((t) => Number(t.ratio)));
  return terms.map((t, i) => ({ ...t, amount: amounts[i] }));
};

interface EditorProps {
  type: FlowContractType;
  total: number;
  value: PaymentTermDraft[];
  onChange: (terms: PaymentTermDraft[]) => void;
  /** 已有收付款或发票的款项不能删除（后端同样校验） */
  lockedIds?: number[];
}

export const PaymentTermsEditor: React.FC<EditorProps> = ({ type, total, value, onChange, lockedIds = [] }) => {
  const presets = TERM_PRESETS[KIND(type)];
  const sum = value.reduce((s, t) => s + cents(t.amount), 0) / 100;
  const matches = value.length === 0 || cents(sum) === cents(total);
  const ratioMode = value.length > 0 && value.every((t) => t.ratio != null);
  const ratioSum = value.reduce((s, t) => s + Number(t.ratio || 0), 0);

  // 合同总额变动时，按比例（合计 100%）设置的款项自动重算，避免先改明细后反复手工对齐
  useEffect(() => {
    if (!ratioMode || Math.abs(ratioSum - 100) >= 1e-6) return;
    const next = rebalance(value, total);
    const changed = next.some((t, i) => cents(t.amount) !== cents(value[i].amount));
    if (changed) onChange(next);
  }, [total, ratioMode, ratioSum, value, onChange]);

  const update = (index: number, patch: Partial<PaymentTermDraft>) =>
    onChange(value.map((t, i) => (i === index ? { ...t, ...patch } : t)));

  const applyPreset = (index: number) => {
    if (value.length > 0 && !window.confirm('套用常用组合会替换当前款项，继续？')) return;
    // 保留已有款项 id（按顺序复用），避免已分摊的款项被删除
    const next = buildPresetTerms(KIND(type), index, total) as PaymentTermDraft[];
    onChange(next.map((t, i) => (value[i]?.id ? { ...t, id: value[i].id } : t)));
  };

  const setRatio = (index: number, ratio: number | null) => {
    const next = value.map((t, i) => (i === index ? { ...t, ratio } : t));
    const allRatio = next.every((t) => t.ratio != null);
    const ratioSum = next.reduce((s, t) => s + Number(t.ratio || 0), 0);
    if (allRatio && Math.abs(ratioSum - 100) < 1e-9) return onChange(rebalance(next, total));
    onChange(next.map((t, i) => (i === index && ratio != null ? { ...t, amount: Math.round(total * ratio) / 100 } : t)));
  };

  const addRow = () =>
    onChange([...value, { name_code: 'OTHER', name: '其他', ratio: null, amount: Math.max(0, Math.round((total - sum) * 100) / 100), trigger_event: 'SIGNED', offset_days: 0, fixed_date: null, invoice_rule: 'INVOICE_FIRST', remarks: null }]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>常用组合：</span>
        {presets.map((p, i) => (
          <button key={p.label} type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => applyPreset(i)}>{p.label}</button>
        ))}
        {value.length > 0 && lockedIds.length === 0 && (
          <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => onChange([])}>清空</button>
        )}
      </div>

      {value.length === 0 ? (
        <div className="rounded-lg px-4 py-6 text-center text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-muted)' }}>
          未设置款项。可选择常用组合，或不设置（收付款按合同总额统计）。
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">款项</th>
                <th className="text-right">比例 %</th>
                <th className="text-right">金额</th>
                <th className="text-left">触发</th>
                <th className="text-right">触发后天数</th>
                <th className="text-left">票款顺序</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {value.map((t, i) => (
                <tr key={t.id ?? `new-${i}`}>
                  <td>
                    <div style={{ width: 110 }}>
                      <select className="ew-input" value={t.name_code} onChange={(e) => update(i, { name_code: e.target.value, name: TERM_NAMES.find((n) => n.code === e.target.value)?.label ?? e.target.value })}>
                        {TERM_NAMES.map((n) => <option key={n.code} value={n.code}>{n.label}</option>)}
                      </select>
                    </div>
                  </td>
                  <td className="text-right">
                    <div style={{ width: 80, marginLeft: 'auto' }}>
                      <input type="number" min="0" max="100" step="0.01" className="ew-input text-right" value={t.ratio ?? ''} placeholder="—"
                        onChange={(e) => setRatio(i, e.target.value === '' ? null : Number(e.target.value))} />
                    </div>
                  </td>
                  <td className="text-right">
                    <div style={{ width: 120, marginLeft: 'auto' }}>
                      <input type="number" min="0.01" step="0.01" className="ew-input text-right" value={t.amount || ''}
                        onChange={(e) => update(i, { amount: Number(e.target.value), ratio: null })} />
                    </div>
                  </td>
                  <td>
                    <div className="flex items-center gap-2">
                      <div style={{ width: 130 }}>
                        <select className="ew-input" value={t.trigger_event} onChange={(e) => update(i, { trigger_event: e.target.value as PaymentTermDraft['trigger_event'] })}>
                          {TRIGGER_EVENTS.map((ev) => <option key={ev.code} value={ev.code}>{triggerLabel(type, ev.code)}</option>)}
                        </select>
                      </div>
                      {t.trigger_event === 'FIXED_DATE' && (
                        <div style={{ width: 140 }}>
                          <input type="date" className="ew-input" value={t.fixed_date ?? ''} onChange={(e) => update(i, { fixed_date: e.target.value })} />
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="text-right">
                    <div style={{ width: 70, marginLeft: 'auto' }}>
                      <input type="number" min="0" step="1" className="ew-input text-right" value={t.offset_days} onChange={(e) => update(i, { offset_days: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                    </div>
                  </td>
                  <td>
                    <div style={{ width: 110 }}>
                      <select className="ew-input" value={t.invoice_rule} onChange={(e) => update(i, { invoice_rule: e.target.value as PaymentTermDraft['invoice_rule'] })}>
                        {INVOICE_RULES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                      </select>
                    </div>
                  </td>
                  <td className="text-right">
                    <button type="button" className="ew-btn-outline ew-btn-sm" title={t.id && lockedIds.includes(t.id) ? '已有收付款或发票，不能删除' : '删除'}
                      disabled={Boolean(t.id && lockedIds.includes(t.id))} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={addRow}><Plus size={14} />添加款项</button>
          {ratioMode && !matches && (
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => onChange(rebalance(value, total))}>按比例重算金额</button>
          )}
        </div>
        {value.length > 0 && (
          <span className="text-sm" style={{ color: matches ? 'var(--ew-text-secondary)' : 'var(--ew-error)' }}>
            款项合计 {yuan(sum)} / 合同总额 {yuan(total)}{matches ? '' : '，不一致：提交审批前需调整'}
          </span>
        )}
      </div>
    </div>
  );
};

interface PanelProps {
  type: FlowContractType;
  contractId: number;
}

/** 合同详情“款项”页签：计划日期、状态、已结与已开票（全部为实时计算） */
export const PaymentTermsPanel: React.FC<PanelProps> = ({ type, contractId }) => {
  const [view, setView] = useState<PaymentTermsView | null>(null);
  const contractsVersion = useStore((s) => s.refreshVersions.contracts);
  const isPurchase = type === 'purchase';

  const load = useCallback(async () => {
    try {
      setView(await api.getPaymentTerms(type, contractId));
    } catch (err: any) {
      toast.error(err?.message || '加载款项失败');
    }
  }, [type, contractId]);

  useEffect(() => {
    void load();
  }, [load, contractsVersion]);

  if (!view) return <div className="ew-card text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>;

  return (
    <div className="ew-card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
          <CalendarClock size={16} />款项计划
        </h4>
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>草稿在“编辑合同”中调整；已审核的合同通过变更单调整</span>
      </div>
      {!view.total_matches && (
        <div className="ew-banner ew-banner-warning">款项合计 {yuan(view.terms_total)} 与合同总额 {yuan(view.total_amount)} 不一致，提交审批前需调整。</div>
      )}
      {!view.has_terms ? (
        <div className="rounded-lg px-4 py-6 text-center text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-muted)' }}>未设置款项</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">款项</th>
                <th className="text-right">金额</th>
                <th className="text-left">计划日期</th>
                <th className="text-left">状态</th>
                <th className="text-right">{isPurchase ? '已付' : '已收'}</th>
                <th className="text-right">{isPurchase ? '未付' : '未收'}</th>
                <th className="text-right">{isPurchase ? '已收票' : '已开票'}</th>
              </tr>
            </thead>
            <tbody>
              {view.terms.map((t) => (
                <tr key={t.id}>
                  <td style={{ color: 'var(--ew-text-primary)' }}>
                    <div className="font-medium">{t.name}</div>
                    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                      {t.ratio != null ? `${t.ratio}% · ` : ''}{t.trigger_event === 'FIXED_DATE' ? `固定日期 ${t.fixed_date}` : `${triggerLabel(type, t.trigger_event)}后 ${t.offset_days} 天`}
                    </div>
                  </td>
                  <td className="text-right">{yuan(t.amount)}</td>
                  <td>{t.plan_date ?? <span style={{ color: 'var(--ew-text-muted)' }}>待{triggerLabel(type, t.trigger_event)}</span>}</td>
                  <td><span className={`ew-pill ${TERM_STATUS_PILL[t.status]}`}>{TERM_STATUS_LABELS[t.status]}</span></td>
                  <td className="text-right">{yuan(t.settled_amount)}</td>
                  <td className="text-right" style={{ color: t.unsettled_amount > 0 ? 'var(--ew-text-primary)' : 'var(--ew-text-muted)' }}>{yuan(t.unsettled_amount)}</td>
                  <td className="text-right">{yuan(t.invoiced_amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(view.unallocated_settled !== 0 || view.unallocated_invoiced !== 0) && (
        <p className="text-xs" style={{ color: 'var(--ew-tertiary)' }}>
          {view.unallocated_settled !== 0 && `${isPurchase ? '付款' : '收款'}超出款项 ${yuan(view.unallocated_settled)}`}
          {view.unallocated_settled !== 0 && view.unallocated_invoiced !== 0 && '；'}
          {view.unallocated_invoiced !== 0 && `发票超出款项 ${yuan(view.unallocated_invoiced)}`}
        </p>
      )}
    </div>
  );
};

/** 收付款 / 发票登记弹窗里的“款项”下拉 */
export const TermSelect: React.FC<{ type: FlowContractType; contractId: number; mode: 'settle' | 'invoice'; value: number | ''; onChange: (id: number | '') => void; disabled?: boolean }> = ({
  type, contractId, mode, value, onChange, disabled,
}) => {
  const [view, setView] = useState<PaymentTermsView | null>(null);
  useEffect(() => {
    api.getPaymentTerms(type, contractId).then(setView).catch(() => setView(null));
  }, [type, contractId]);
  if (!view?.has_terms) return null;
  return (
    <div>
      <label className="ew-label">对应款项</label>
      <select className="ew-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')}>
        <option value="">不指定（按款项顺序自动分摊）</option>
        {view.terms.map((t) => {
          const left = mode === 'settle' ? t.unsettled_amount : t.uninvoiced_amount;
          return (
            <option key={t.id} value={t.id} disabled={left <= 0}>
              {t.name} · 剩余 {yuan(left)}{t.plan_date ? ` · 计划 ${t.plan_date}` : ''}
            </option>
          );
        })}
      </select>
    </div>
  );
};
