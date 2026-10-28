import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from 'lucide-react';
import { api } from '../../services/api';
import { UserPicker } from '../UserPicker';
import { ATTACHMENT_KINDS } from '../../shared/domain/attachments';
import { HANDLER_TYPE_LABELS, STEP_KIND_LABELS, TIME_UNIT_LABELS } from '../../shared/domain/contractFlow';
import { TERM_NAMES } from '../../shared/domain/paymentTerms';
import { useCan } from '../../store/useStore';
import type { AutoConditionDef, ContractDateField, FlowStepConfig, UserSummary } from '../../types';

type ContractKind = 'PURCHASE' | 'SALES';

const newStep = (kind: FlowStepConfig['kind']): FlowStepConfig => ({
  seq: 0, name: '', kind, handler_type: kind === 'APPROVE' ? 'USERS' : 'OWNER', handler_user_ids: [], pass_mode: 'ANY',
  time_limit: kind === 'AUTO' ? null : 1, time_unit: kind === 'AUTO' ? null : 'WORK_DAY', due_date_field: null,
  overdue_action: 'REMIND', forward_to_type: null, forward_to_user_id: null, forward_after_work_hours: null,
  required_attachment_kind: null, auto_condition: kind === 'AUTO' ? '' : null, auto_condition_param: null, hint: null, enabled: true,
});

const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string }> = ({ label, children, hint }) => (
  <label className="block">
    <span className="ew-label">{label}</span>
    {children}
    {hint && <span className="ew-hint">{hint}</span>}
  </label>
);

/** 多选人员：已选的显示为标签，下面用选人组件追加 */
const UserMultiPicker: React.FC<{ value: number[]; onChange: (ids: number[]) => void; users: Map<number, UserSummary> }> = ({ value, onChange, users }) => (
  <div className="space-y-1.5">
    <div className="flex flex-wrap gap-1">
      {value.length === 0 && <span className="text-xs" style={{ color: 'var(--ew-error)' }}>未指定人员（提交合同时会被拒绝）</span>}
      {value.map((id) => (
        <span key={id} className="ew-pill ew-pill-info">
          {users.get(id)?.display_name ?? `#${id}`}
          <button type="button" className="ml-1" onClick={() => onChange(value.filter((v) => v !== id))}><X size={11} /></button>
        </span>
      ))}
    </div>
    <UserPicker value={null} onChange={(id) => id && !value.includes(id) && onChange([...value, id])} excludeIds={value} placeholder="添加人员" />
  </div>
);

/** 合同流程配置：每个环节四件事——叫什么、谁处理、多久完成、超时怎么办（S2 需求 1） */
export const FlowConfigPage: React.FC = () => {
  const [type, setType] = useState<ContractKind>('PURCHASE');
  const [steps, setSteps] = useState<FlowStepConfig[]>([]);
  const [changeSeqs, setChangeSeqs] = useState<'ALL' | number[]>('ALL');
  const [stuckHours, setStuckHours] = useState(15);
  const [conditions, setConditions] = useState<AutoConditionDef[]>([]);
  const [dateFields, setDateFields] = useState<ContractDateField[]>([]);
  const [users, setUsers] = useState<Map<number, UserSummary>>(new Map());
  const [errors, setErrors] = useState<string[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  // 只有按住拖动手柄时卡片才可拖动，避免影响输入框选字
  const [armed, setArmed] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getUserOptions().then((list) => setUsers(new Map(list.map((u) => [u.id, u])))).catch(() => undefined);
  }, []);

  useEffect(() => {
    api.getFlowConfig(type).then((cfg) => {
      setSteps(cfg.steps);
      // 变更环节在页面内按位置（1 起）记录
      setChangeSeqs(cfg.settings.change_step_seqs === 'ALL' ? 'ALL' : cfg.settings.change_step_seqs);
      setStuckHours(cfg.settings.stuck_returned_work_hours);
      setConditions(cfg.conditions);
      setDateFields(cfg.date_fields);
      setErrors([]);
    }).catch((e) => toast.error(e.message));
  }, [type]);

  const update = (index: number, patch: Partial<FlowStepConfig>) => setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setChangeSeqs('ALL');
  };
  const approvePositions = useMemo(() => steps.map((s, i) => ({ s, pos: i + 1 })).filter(({ s }) => s.kind === 'APPROVE' && s.enabled), [steps]);
  const availableConditions = conditions.filter((c) => c.types.includes(type));
  const availableDateFields = dateFields.filter((f) => f.types.includes(type) && f.available);
  // “合同日期已到”不用款项计划日期（款项用“指定款项已结清”）
  const reachableDateFields = availableDateFields.filter((f) => f.code !== 'term_plan_date');

  // 收款需财务确认（S3 系统设置）
  const canManageSettings = useCan('system.config.manage');
  const [receiptConfirm, setReceiptConfirm] = useState<boolean | null>(null);
  useEffect(() => {
    api.getReceiptRequiresConfirm().then((r) => setReceiptConfirm(r.value)).catch(() => setReceiptConfirm(null));
  }, []);
  const toggleReceiptConfirm = async (value: boolean) => {
    try {
      setReceiptConfirm((await api.setReceiptRequiresConfirm(value)).value);
      toast.success(value ? '已开启：没有确认权限的人登记的收款需财务确认后才计入已收' : '已关闭：登记即计入已收');
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const save = async () => {
    setSaving(true);
    setErrors([]);
    try {
      await api.saveFlowConfig(type, steps.map((s, i) => ({ ...s, seq: i + 1 })), { change_step_seqs: changeSeqs, stuck_returned_work_hours: stuckHours });
      toast.success('已保存，之后提交的合同按新流程走；在途合同不受影响');
      const cfg = await api.getFlowConfig(type);
      setSteps(cfg.steps);
    } catch (e: any) {
      setErrors([e.message]);
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="ew-kicker">contract flow</div>
          <h1 className="ew-page-title">合同流程配置</h1>
          <p className="ew-page-subtitle">按顺序依次进行；审批环节排在前面，全部审批通过后合同变为已审核。修改只对之后提交的合同生效。</p>
        </div>
        <div className="flex gap-2">
          {(['PURCHASE', 'SALES'] as const).map((t) => (
            <button key={t} className={type === t ? 'ew-btn-primary' : 'ew-btn-outline'} onClick={() => setType(t)}>{t === 'PURCHASE' ? '采购合同' : '销售合同'}</button>
          ))}
        </div>
      </div>

      {canManageSettings && receiptConfirm !== null && (
        <label className="ew-card flex items-center gap-3 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          <input type="checkbox" checked={receiptConfirm} onChange={(e) => void toggleReceiptConfirm(e.target.checked)} />
          <span>
            <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>收款需财务确认到账</span>
            ：开启后，没有“确认收款到账”权限的人登记的收款先为“待确认”，财务确认后才计入已收和款项结清（两类合同通用）。
          </span>
        </label>
      )}

      {errors.length > 0 && <div className="rounded-xl p-3 text-sm" style={{ background: 'var(--ew-error-tint)', color: 'var(--ew-error)' }}>{errors.map((e, i) => <div key={i}>{e}</div>)}</div>}

      <div className="space-y-3">
        {steps.map((s, i) => {
          const cond = availableConditions.find((c) => c.code === s.auto_condition);
          return (
            <div
              key={i}
              className="ew-card space-y-3"
              draggable={armed === i}
              onDragStart={() => setDragIndex(i)}
              onDragEnd={() => { setArmed(null); setDragIndex(null); }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => { if (dragIndex !== null) move(dragIndex, i); setDragIndex(null); setArmed(null); }}
              style={{ opacity: s.enabled ? 1 : 0.55 }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span onMouseDown={() => setArmed(i)} onMouseUp={() => setArmed(null)} title="按住拖动调整顺序">
                  <GripVertical size={16} className="cursor-grab text-[var(--ew-text-muted)]" />
                </span>
                <span className="w-6 text-sm font-bold text-[var(--ew-text-muted)]">{i + 1}</span>
                <div style={{ width: 240 }}><input className="ew-input" placeholder="环节名称" value={s.name} onChange={(e) => update(i, { name: e.target.value })} /></div>
                <div style={{ width: 110 }}>
                  <select className="ew-input" value={s.kind} onChange={(e) => {
                    const kind = e.target.value as FlowStepConfig['kind'];
                    update(i, { kind, auto_condition: kind === 'AUTO' ? s.auto_condition || '' : null, pass_mode: kind === 'AUTO' ? 'ANY' : s.pass_mode, time_unit: kind !== 'AUTO' && s.time_unit === 'CONTRACT_DATE' ? 'WORK_DAY' : s.time_unit });
                  }}>
                    {(['APPROVE', 'HANDLE', 'AUTO'] as const).map((k) => <option key={k} value={k}>{STEP_KIND_LABELS[k]}</option>)}
                  </select>
                </div>
                <label className="flex items-center gap-1 text-sm text-[var(--ew-text-secondary)]"><input type="checkbox" checked={s.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} />启用</label>
                <div className="ml-auto flex gap-1">
                  <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => move(i, i - 1)} aria-label="上移"><ArrowUp size={14} /></button>
                  <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => move(i, i + 1)} aria-label="下移"><ArrowDown size={14} /></button>
                  <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => setSteps((prev) => prev.filter((_, j) => j !== i))} aria-label="删除"><Trash2 size={14} /></button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
                {/* 谁处理 */}
                <div className="space-y-2">
                  <Field label={s.kind === 'AUTO' ? '负责人' : '谁处理'}>
                    <select className="ew-input" value={s.handler_type} onChange={(e) => update(i, { handler_type: e.target.value as FlowStepConfig['handler_type'] })}>
                      {(['USERS', 'OWNER', 'SUBMITTER_MANAGER'] as const).map((h) => <option key={h} value={h}>{HANDLER_TYPE_LABELS[h]}</option>)}
                    </select>
                  </Field>
                  {s.handler_type === 'USERS' && <UserMultiPicker value={s.handler_user_ids} onChange={(ids) => update(i, { handler_user_ids: ids })} users={users} />}
                  {s.kind !== 'AUTO' && s.handler_type === 'USERS' && s.handler_user_ids.length > 1 && (
                    <select className="ew-input" value={s.pass_mode} onChange={(e) => update(i, { pass_mode: e.target.value as 'ANY' | 'ALL' })}>
                      <option value="ANY">任一人通过即可</option>
                      <option value="ALL">全部人都要通过</option>
                    </select>
                  )}
                </div>

                {/* 多久完成 */}
                <div className="space-y-2">
                  <Field label="多久完成">
                    <select className="ew-input" value={s.time_unit ?? ''} onChange={(e) => {
                      const unit = (e.target.value || null) as FlowStepConfig['time_unit'];
                      update(i, { time_unit: unit, time_limit: unit && unit !== 'CONTRACT_DATE' ? s.time_limit || 1 : null, due_date_field: unit === 'CONTRACT_DATE' ? availableDateFields[0]?.code ?? null : null });
                    }}>
                      <option value="">不计时</option>
                      {(['WORK_HOUR', 'WORK_DAY', 'NATURAL_DAY'] as const).map((u) => <option key={u} value={u}>{TIME_UNIT_LABELS[u]}</option>)}
                      {s.kind === 'AUTO' && <option value="CONTRACT_DATE">按合同日期</option>}
                    </select>
                  </Field>
                  {s.time_unit && s.time_unit !== 'CONTRACT_DATE' && (
                    <input type="number" min={0.5} step={0.5} className="ew-input" value={s.time_limit ?? ''} onChange={(e) => update(i, { time_limit: e.target.value ? Number(e.target.value) : null })} />
                  )}
                  {s.time_unit === 'CONTRACT_DATE' && (
                    <select className="ew-input" value={s.due_date_field ?? ''} onChange={(e) => update(i, { due_date_field: e.target.value })}>
                      {availableDateFields.map((f) => <option key={f.code} value={f.code}>{f.label}</option>)}
                    </select>
                  )}
                </div>

                {/* 超时怎么办 */}
                <div className="space-y-2">
                  <Field label="超时怎么办">
                    <select className="ew-input" value={s.overdue_action} disabled={!s.time_unit} onChange={(e) => update(i, { overdue_action: e.target.value as 'REMIND' | 'FORWARD', forward_to_type: e.target.value === 'FORWARD' ? 'HANDLER_MANAGER' : null, forward_after_work_hours: e.target.value === 'FORWARD' ? 7.5 : null })}>
                      <option value="REMIND">只提醒</option>
                      <option value="FORWARD">超时后转给别人</option>
                    </select>
                  </Field>
                  {s.overdue_action === 'FORWARD' && (
                    <>
                      <select className="ew-input" value={s.forward_to_type ?? 'HANDLER_MANAGER'} onChange={(e) => update(i, { forward_to_type: e.target.value as 'HANDLER_MANAGER' | 'USER' })}>
                        <option value="HANDLER_MANAGER">处理人的上级</option>
                        <option value="USER">指定人员</option>
                      </select>
                      {s.forward_to_type === 'USER' && <UserPicker value={s.forward_to_user_id ?? null} onChange={(id) => update(i, { forward_to_user_id: id })} placeholder="接手人" />}
                      <div className="flex items-center gap-2 text-sm text-[var(--ew-text-secondary)]">
                        超时
                        <div style={{ width: 80 }}><input type="number" min={0} step={0.5} className="ew-input" value={s.forward_after_work_hours ?? 0} onChange={(e) => update(i, { forward_after_work_hours: Number(e.target.value) })} /></div>
                        个工作小时后转交
                      </div>
                    </>
                  )}
                </div>

                {/* 其他 */}
                <div className="space-y-2">
                  {s.kind === 'AUTO' ? (
                    <>
                      <Field label="完成条件">
                        <select className="ew-input" value={s.auto_condition ?? ''} onChange={(e) => {
                          const def = availableConditions.find((c) => c.code === e.target.value);
                          update(i, { auto_condition: e.target.value, auto_condition_param: def?.param === 'RATIO' ? '100' : def?.param === 'DATE_FIELD' ? reachableDateFields[0]?.code ?? null : def?.param === 'TERM_NAME' ? TERM_NAMES[0].code : null });
                        }}>
                          <option value="">请选择</option>
                          {availableConditions.map((c) => (
                            <option key={c.code} value={c.code} disabled={!c.available}>{c.nameByType?.[type] ?? c.name}{c.available ? '' : `（${c.requires} 上线后可用）`}</option>
                          ))}
                        </select>
                      </Field>
                      {cond?.param === 'RATIO' && (
                        <div className="flex items-center gap-2 text-sm text-[var(--ew-text-secondary)]">
                          N =
                          <div style={{ width: 80 }}><input type="number" min={1} max={100} className="ew-input" value={s.auto_condition_param ?? '100'} onChange={(e) => update(i, { auto_condition_param: e.target.value })} /></div>
                          %（质保金 5% 时填 95）
                        </div>
                      )}
                      {cond?.param === 'DATE_FIELD' && (
                        <select className="ew-input" value={s.auto_condition_param ?? ''} onChange={(e) => update(i, { auto_condition_param: e.target.value })}>
                          {reachableDateFields.map((f) => <option key={f.code} value={f.code}>{f.label}已到</option>)}
                        </select>
                      )}
                      {cond?.param === 'TERM_NAME' && (
                        <select className="ew-input" value={s.auto_condition_param ?? ''} onChange={(e) => update(i, { auto_condition_param: e.target.value })}>
                          {TERM_NAMES.map((n) => <option key={n.code} value={n.code}>{n.label}已结清</option>)}
                        </select>
                      )}
                    </>
                  ) : (
                    <Field label="必传附件（可选）">
                      <select className="ew-input" value={s.required_attachment_kind ?? ''} onChange={(e) => update(i, { required_attachment_kind: e.target.value || null })}>
                        <option value="">不要求</option>
                        {ATTACHMENT_KINDS.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
                      </select>
                    </Field>
                  )}
                  <input className="ew-input" placeholder="处理提示（可选）" value={s.hint ?? ''} onChange={(e) => update(i, { hint: e.target.value || null })} />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-2">
        {(['APPROVE', 'HANDLE', 'AUTO'] as const).map((k) => (
          <button key={k} className="ew-btn-outline" onClick={() => setSteps((prev) => [...prev, newStep(k)])}><Plus size={14} />添加{STEP_KIND_LABELS[k]}环节</button>
        ))}
      </div>

      <div className="ew-card space-y-4">
        <div className="ew-kicker">其他设置</div>
        <div>
          <span className="ew-label">变更单、终止申请需经过的审批环节</span>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-1"><input type="radio" checked={changeSeqs === 'ALL'} onChange={() => setChangeSeqs('ALL')} />全部审批环节</label>
            <label className="flex items-center gap-1"><input type="radio" checked={changeSeqs !== 'ALL'} onChange={() => setChangeSeqs(approvePositions.map((p) => p.pos))} />指定环节</label>
            {changeSeqs !== 'ALL' && approvePositions.map(({ s, pos }) => (
              <label key={pos} className="flex items-center gap-1">
                <input type="checkbox" checked={changeSeqs.includes(pos)} onChange={(e) => setChangeSeqs(e.target.checked ? [...changeSeqs, pos].sort() : changeSeqs.filter((n) => n !== pos))} />
                {s.name || `第 ${pos} 个环节`}
              </label>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm text-[var(--ew-text-secondary)]">
          被退回后
          <div style={{ width: 90 }}><input type="number" min={1} className="ew-input" value={stuckHours} onChange={(e) => setStuckHours(Number(e.target.value))} /></div>
          个工作小时未重新提交，判定为卡住并每个工作日提醒发起人
        </div>
      </div>

      <div className="flex justify-end">
        <button className="ew-btn-primary" disabled={saving} onClick={save}>{saving ? '保存中…' : '保存流程'}</button>
      </div>
    </div>
  );
};
