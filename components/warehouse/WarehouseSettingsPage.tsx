import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { setBinManagementCache } from '../../hooks/useBinManagement';
import { setZoneManagementCache } from '../../hooks/useZoneManagement';
import { ConfirmDialog } from '../ConfirmDialog';
import { UserPicker } from '../UserPicker';
import { TIME_UNIT_LABELS } from '../../shared/domain/contractFlow';
import { ARRIVAL_CHECK_ITEMS } from '../../shared/domain/inventory';
import { CONFIRM_BIZ_LABELS, CONFIRM_HANDLER_LABELS, DIRECT_EFFECT_TEXT, confirmStepsOff, type ConfirmBizType, type ConfirmHandlerType, type ConfirmStepConfig } from '../../shared/domain/confirmFlow';
import type { UserSummary } from '../../types';
import { PageHeader, UserMultiPicker, errMsg } from './common';

// --------------------------------------------
// 仓储设置（S5）：库位管理开关（默认不启用）、到货需验收开关；报废、让步接收、盘点差异的确认环节
// 每个环节只配：叫什么、谁确认、多久、超时怎么办；另可设“金额达到多少才需要本环节”
// 可以一个环节都不启用（小公司常用）：单据提交后直接生效，确认记录写“未配置确认环节，直接生效”
// --------------------------------------------

const BIZ_TYPES: ConfirmBizType[] = ['SCRAP', 'CONCESSION', 'STOCKTAKE'];

const DEFAULT_HINTS: Record<ConfirmBizType, string> = {
  SCRAP: '默认示例：运维负责人鉴定 → 申请人的直属上级（部门负责人）审批。',
  CONCESSION: '默认示例：发起人的直属上级（部门负责人）审批。',
  STOCKTAKE: '默认示例：复核人的直属上级（部门负责人）审批；差异金额达到 1 万元时加“财务确认”（选好财务人员后启用）。只有选了“调整库存”或“报损”的差异才需要确认。',
};

/** 全部关闭时提交后的效果 */
const DIRECT_EFFECT_HINTS: Record<ConfirmBizType, string> = {
  SCRAP: '报废申请提交后直接报废出库（设备改为“已报废”，数量物料扣减）。',
  CONCESSION: '让步接收申请提交后，不合格品直接移入所选仓库。',
  STOCKTAKE: '复核确认后直接生成盘盈 / 盘亏 / 位置调整单，盘点完成（调错了可对调整单冲红）。',
};

const newStep = (): ConfirmStepConfig => ({
  seq: 0, name: '', handler_type: 'USERS', handler_user_ids: [], time_limit: 1, time_unit: 'WORK_DAY',
  overdue_action: 'REMIND', forward_to_type: null, forward_to_user_id: null, forward_after_work_hours: null, min_amount: null, enabled: true,
});

const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string }> = ({ label, children, hint }) => (
  <label className="block">
    <span className="ew-label">{label}</span>
    {children}
    {hint && <span className="ew-hint">{hint}</span>}
  </label>
);


const ArrivalInspectionCard: React.FC = () => {
  const canManage = useCan('warehouse.manage');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.getArrivalInspectionSetting().then((r) => setEnabled(r.enabled)).catch(() => setEnabled(null));
  }, []);
  const toggle = async (value: boolean) => {
    setBusy(true);
    try {
      setEnabled((await api.setArrivalInspection(value)).enabled);
      toast.success(value ? '已开启：之后的采购入库先进待检区，验收合格后才能出库、预留、领用' : '已关闭：采购入库直接进入所选仓库');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ew-card space-y-2">
      <h3 className="ew-section-title">到货验收</h3>
      {enabled === null ? (
        <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <label className="flex items-start gap-3 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          <input type="checkbox" className="mt-1" checked={enabled} disabled={!canManage || busy} onChange={(e) => void toggle(e.target.checked)} />
          <span>
            <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>采购到货需验收</span>
            ：开启后采购入库先进“待检区”，在「到货验收」逐台或按数量给出结论；合格移入目标仓库，不合格移入不合格区后可退回供应商或让步接收。
            整机合格须完成开箱检查：{ARRIVAL_CHECK_ITEMS.map((c) => c.label).join('、')}。合同“全部入库”只计已验收合格的数量。关闭时保持一步入库。
            {!canManage && <span className="ml-1" style={{ color: 'var(--ew-text-muted)' }}>（需仓库管理权限才能修改）</span>}
          </span>
        </label>
      )}
    </div>
  );
};

/** 库位管理：默认不启用（库存只分仓库）；关闭时库位上还有库存的先确认 */
const BinManagementCard: React.FC = () => {
  const canManage = useCan('warehouse.manage');
  const [setting, setSetting] = useState<{ enabled: boolean; stock_in_bins: number; warning: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => {
    api.getBinManagement().then((r) => {
      setSetting(r);
      setBinManagementCache(r.enabled);
    }).catch(() => setSetting(null));
  }, []);
  const save = async (value: boolean) => {
    setBusy(true);
    try {
      const r = await api.setBinManagement(value);
      setSetting(r);
      setBinManagementCache(r.enabled);
      toast.success(value ? '已开启库位管理：入库、出库、调拨、盘点可以选库位，可在「仓库与库位」中建库位、打印库位码' : '已关闭库位管理：库存只按仓库管理');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      setConfirmOff(false);
    }
  };
  const toggle = (value: boolean) => {
    if (!value && setting && setting.stock_in_bins > 0) return setConfirmOff(true);
    void save(value);
  };
  return (
    <div className="ew-card space-y-2">
      <h3 className="ew-section-title">库位管理</h3>
      {setting === null ? (
        <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <label className="flex items-start gap-3 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          <input type="checkbox" className="mt-1" checked={setting.enabled} disabled={!canManage || busy} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>按库位管理库存</span>
            ：默认不启用，库存只记到仓库（只需要知道设备在哪个仓库）。开启后可在「仓库与库位」中建库位、打印库位码，入库、出库、调拨、领用、报废、盘点可以选库位，同一仓库内可以“移库”。
            关闭后已有库存照常可用（数量物料按仓库合计），记在库位上的库存按所在仓库管理，库位不再显示、不参与出入库和盘点；以后再开启，原来的库位还在。
            {setting.enabled && setting.stock_in_bins > 0 && <span className="ml-1">当前有 {setting.stock_in_bins} 件库存记在库位上。</span>}
            {!canManage && <span className="ml-1" style={{ color: 'var(--ew-text-muted)' }}>（需仓库管理权限才能修改）</span>}
          </span>
        </label>
      )}
      <ConfirmDialog
        isOpen={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => save(false)}
        title="关闭库位管理"
        message={setting?.warning ?? `还有 ${setting?.stock_in_bins ?? 0} 件库存记在库位上；关闭后按所在仓库管理，库位不再显示。`}
        confirmText="关闭"
        isDestructive
      />
    </div>
  );
};

/** 功能区管理：默认不启用（只展示常规仓与现场备件仓，聚焦多仓管理） */
const ZoneManagementCard: React.FC = () => {
  const canManage = useCan('warehouse.manage');
  const [setting, setSetting] = useState<{ enabled: boolean; stock_in_zones: number; warning: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => {
    api.getZoneManagement().then((r) => {
      setSetting(r);
      setZoneManagementCache(r.enabled);
    }).catch(() => setSetting(null));
  }, []);
  const save = async (value: boolean) => {
    setBusy(true);
    try {
      const r = await api.setZoneManagement(value);
      setSetting(r);
      setZoneManagementCache(r.enabled);
      toast.success(value ? '已开启功能区管理：仓库与库存视图将展示待检区、不合格区、维修区与在途' : '已关闭功能区管理：仓库列表聚焦常规仓与现场备件仓');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      setConfirmOff(false);
    }
  };
  const toggle = (value: boolean) => {
    if (!value && setting && setting.stock_in_zones > 0) return setConfirmOff(true);
    void save(value);
  };
  return (
    <div className="ew-card space-y-2">
      <h3 className="ew-section-title">功能区管理</h3>
      {setting === null ? (
        <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <label className="flex items-start gap-3 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          <input type="checkbox" className="mt-1" checked={setting.enabled} disabled={!canManage || busy} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>显示系统功能区（在途、待检区、不合格区、维修区）</span>
            ：默认不启用，仓库与库存界面只聚焦多仓管理（常规仓、现场备件仓）。开启后在「仓库」和「库存总览」中常驻显示 4 个系统功能区，支持改名和单独盘点。
            关闭时不影响底层调拨在途、退货检验与返厂维修平账；若某个功能区存在非零库存，系统仍会在仓库页和库存总览中提示查看。
            {setting.enabled && setting.stock_in_zones > 0 && <span className="ml-1">当前有 {setting.stock_in_zones} 件库存位于系统功能区。</span>}
            {!canManage && <span className="ml-1" style={{ color: 'var(--ew-text-muted)' }}>（需仓库管理权限才能修改）</span>}
          </span>
        </label>
      )}
      <ConfirmDialog
        isOpen={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => save(false)}
        title="关闭功能区管理"
        message={setting?.warning ?? `当前有 ${setting?.stock_in_zones ?? 0} 件库存位于系统功能区；关闭后仍会在有库存时提示查看。`}
        confirmText="关闭"
        isDestructive
      />
    </div>
  );
};

export const WarehouseSettingsPage: React.FC = () => {
  const canEdit = useCan('flow.config.manage');
  const [bizType, setBizType] = useState<ConfirmBizType>('SCRAP');
  const [configs, setConfigs] = useState<Record<ConfirmBizType, ConfirmStepConfig[]> | null>(null);
  const [steps, setSteps] = useState<ConfirmStepConfig[]>([]);
  const [users, setUsers] = useState<Map<number, UserSummary>>(new Map());
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    api.getUserOptions().then((list) => setUsers(new Map(list.map((u) => [u.id, u])))).catch(() => undefined);
    api.getConfirmConfigs().then((r) => setConfigs(r.configs)).catch((e) => toast.error(errMsg(e, '加载确认环节失败')));
  }, []);

  useEffect(() => {
    if (!configs) return;
    setSteps((configs[bizType] ?? []).map((s) => ({ ...s, handler_user_ids: [...(s.handler_user_ids || [])] })));
    setErrors([]);
    setDirty(false);
  }, [configs, bizType]);

  const switchType = (t: ConfirmBizType) => {
    if (t === bizType) return;
    if (dirty && !window.confirm('当前修改尚未保存，切换后将丢失，继续吗？')) return;
    setBizType(t);
  };

  const update = (index: number, patch: Partial<ConfirmStepConfig>) => {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    setDirty(true);
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    setErrors([]);
    try {
      const saved = await api.saveConfirmConfig(bizType, steps.map((s, i) => ({ ...s, seq: i + 1 })));
      setConfigs((prev) => (prev ? { ...prev, [bizType]: saved } : prev));
      toast.success(`已保存「${CONFIRM_BIZ_LABELS[bizType]}」确认环节，之后发起的确认按新环节走；确认中的不受影响`);
    } catch (e) {
      setErrors([errMsg(e, '保存失败')]);
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="仓储配置"
        title="仓储设置"
        subtitle="功能区、库位管理与到货验收开关、确认环节。确认环节和合同流程一样简单：每个环节只配谁确认、多久、超时怎么办。"
      />

      <ZoneManagementCard />
      <BinManagementCard />
      <ArrivalInspectionCard />

      <div className="ew-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="ew-section-title">确认环节</h3>
          <div className="flex gap-2">
            {BIZ_TYPES.map((t) => (
              <button key={t} className={bizType === t ? 'ew-btn-primary' : 'ew-btn-outline'} onClick={() => switchType(t)}>{CONFIRM_BIZ_LABELS[t]}</button>
            ))}
          </div>
        </div>
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          {DEFAULT_HINTS[bizType]} 按顺序依次确认，每个环节任一确认人同意即通过；确认人是发起人本人、或与上一环节同一人时自动通过。
          “运维负责人”在「提醒规则」页设置；“仓库负责人”为单据所在仓库的负责人。
        </div>

        {errors.length > 0 && <div className="rounded-xl p-3 text-sm" style={{ background: 'var(--ew-error-tint)', color: 'var(--ew-error)' }}>{errors.map((e, i) => <div key={i}>{e}</div>)}</div>}

        {!configs ? (
          <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
        ) : (
          <fieldset disabled={!canEdit} className="space-y-3">
            {confirmStepsOff(steps) && (
              <div className="ew-banner ew-banner-warning text-sm">
                当前没有启用的确认环节：{DIRECT_EFFECT_HINTS[bizType]}系统照样留下确认记录（“{DIRECT_EFFECT_TEXT}”）和库存单据。
                适合 1～3 人的小仓库；需要把关时再添加或启用环节。
              </div>
            )}
            {steps.length === 0 && <div className="ew-empty p-6 text-sm">没有确认环节（提交后直接生效）</div>}
            {steps.map((s, i) => (
              <div key={i} className="rounded-xl border p-4 space-y-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)', opacity: s.enabled ? 1 : 0.6 }}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-6 text-sm font-bold text-[var(--ew-text-muted)]">{i + 1}</span>
                  <div style={{ width: 240 }}><input className="ew-input" placeholder="环节名称，如 鉴定、审批" value={s.name} onChange={(e) => update(i, { name: e.target.value })} /></div>
                  <label className="flex items-center gap-1 text-sm text-[var(--ew-text-secondary)]"><input type="checkbox" checked={s.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} />启用</label>
                  {canEdit && (
                    <div className="ml-auto flex gap-1">
                      <button type="button" className="ew-btn-outline ew-btn-icon-sm" onClick={() => move(i, i - 1)} aria-label="上移"><ArrowUp size={14} /></button>
                      <button type="button" className="ew-btn-outline ew-btn-icon-sm" onClick={() => move(i, i + 1)} aria-label="下移"><ArrowDown size={14} /></button>
                      <button type="button" className="ew-btn-outline ew-btn-icon-sm" onClick={() => { setSteps((prev) => prev.filter((_, j) => j !== i)); setDirty(true); }} aria-label="删除"><Trash2 size={14} /></button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
                  {/* 谁确认 */}
                  <div className="space-y-2">
                    <Field label="谁确认">
                      <select className="ew-input" value={s.handler_type} onChange={(e) => update(i, { handler_type: e.target.value as ConfirmHandlerType })}>
                        {(Object.keys(CONFIRM_HANDLER_LABELS) as ConfirmHandlerType[]).map((h) => <option key={h} value={h}>{CONFIRM_HANDLER_LABELS[h]}</option>)}
                      </select>
                    </Field>
                    {s.handler_type === 'USERS' && (
                      <UserMultiPicker value={s.handler_user_ids || []} onChange={(ids) => update(i, { handler_user_ids: ids })} users={users} emptyText={s.enabled ? <span style={{ color: 'var(--ew-error)' }}>请选择确认人</span> : undefined} />
                    )}
                  </div>

                  {/* 多久完成 */}
                  <div className="space-y-2">
                    <Field label="多久完成">
                      <select className="ew-input" value={s.time_unit ?? ''} onChange={(e) => {
                        const unit = (e.target.value || null) as ConfirmStepConfig['time_unit'];
                        update(i, {
                          time_unit: unit, time_limit: unit ? s.time_limit || 1 : null,
                          ...(unit ? {} : { overdue_action: 'REMIND', forward_to_type: null, forward_to_user_id: null, forward_after_work_hours: null }),
                        });
                      }}>
                        <option value="">不计时</option>
                        {(['WORK_HOUR', 'WORK_DAY', 'NATURAL_DAY'] as const).map((u) => <option key={u} value={u}>{TIME_UNIT_LABELS[u]}</option>)}
                      </select>
                    </Field>
                    {s.time_unit && (
                      <input type="number" min={0.5} step={0.5} className="ew-input" value={s.time_limit ?? ''} onChange={(e) => update(i, { time_limit: e.target.value ? Number(e.target.value) : null })} />
                    )}
                  </div>

                  {/* 超时怎么办 */}
                  <div className="space-y-2">
                    <Field label="超时怎么办">
                      <select className="ew-input" value={s.overdue_action} disabled={!s.time_unit} onChange={(e) => {
                        const action = e.target.value as 'REMIND' | 'FORWARD';
                        update(i, { overdue_action: action, forward_to_type: action === 'FORWARD' ? 'HANDLER_MANAGER' : null, forward_to_user_id: null, forward_after_work_hours: action === 'FORWARD' ? 7.5 : null });
                      }}>
                        <option value="REMIND">只提醒</option>
                        <option value="FORWARD">超时后转给别人</option>
                      </select>
                    </Field>
                    {s.overdue_action === 'FORWARD' && (
                      <>
                        <select className="ew-input" value={s.forward_to_type ?? 'HANDLER_MANAGER'} onChange={(e) => update(i, { forward_to_type: e.target.value as 'HANDLER_MANAGER' | 'USER', forward_to_user_id: null })}>
                          <option value="HANDLER_MANAGER">确认人的上级</option>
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

                  {/* 金额门槛 */}
                  <div className="space-y-2">
                    <Field label="金额达到多少才需要本环节" hint="留空 = 每次都需要；如填 10000，差异或报废金额低于 1 万元时自动跳过">
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={0}
                          step={100}
                          className="ew-input"
                          placeholder="不限"
                          value={s.min_amount ?? ''}
                          onChange={(e) => update(i, { min_amount: e.target.value === '' ? null : Number(e.target.value) })}
                        />
                        <span className="text-sm text-[var(--ew-text-muted)]">元</span>
                      </div>
                    </Field>
                  </div>
                </div>
              </div>
            ))}
          </fieldset>
        )}

        {canEdit ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button className="ew-btn-outline" onClick={() => { setSteps((prev) => [...prev, newStep()]); setDirty(true); }}><Plus size={14} />添加确认环节</button>
              {!confirmStepsOff(steps) && (
                <button className="ew-btn-outline" title="停用全部环节，提交后直接生效" onClick={() => { setSteps((prev) => prev.map((s) => ({ ...s, enabled: false }))); setDirty(true); }}>
                  全部停用（直接生效）
                </button>
              )}
            </div>
            <div className="flex items-center gap-3">
              {dirty && <span className="text-xs" style={{ color: 'var(--ew-tertiary)' }}>有未保存的修改</span>}
              <button className="ew-btn-primary" disabled={saving || !configs} onClick={() => void save()}><Save size={15} />{saving ? '保存中…' : '保存确认环节'}</button>
            </div>
          </div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>需要“流程配置”权限才能修改确认环节。</div>
        )}
      </div>
    </div>
  );
};
