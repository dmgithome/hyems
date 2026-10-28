import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { UserPicker } from '../UserPicker';
import {
  CAUSE_LABELS, DEPOT_DESTINATION_LABELS, HOLD_REASON_LABELS, REPAIR_LEVEL_LABELS, REPAIR_MODE_LABELS, type DepotDestination, type RepairLevel, type RepairMode, type SlaPart,
} from '../../shared/domain/repairSla';
import type { RepairSiteView } from '../../types';
import { RepairOutCreateDialog } from './RepairOutPage';
import {
  ConfirmationList, Dialog, Field, fmtDate, fmtMinutes, fmtTime, InfoGrid, LogList, PhotoField, Pill, REPAIR_OUT_STATUS_TEXT, Section, StatusPill, errMsg, todayStr, useSiteVersion,
} from './common';

// --------------------------------------------
// 维修工单的现场运维部分（S6 需求 10～12）：分级、现场 / 返厂、2 小时响应与 48 小时到场时限、挂起（只暂停恢复用时）、
// 已恢复（原因、措施、复测照片）后发起院方确认关闭；调级、改方式、改派、误报取消（原因必填）；返厂三种去向；送修单
// --------------------------------------------

type Action = 'RESPOND' | 'ONSITE' | 'HOLD' | 'RECOVER' | 'LEVEL' | 'MODE' | 'REASSIGN' | 'CANCEL' | 'DEPOT';

const ACTION_TITLE: Record<Action, string> = {
  RESPOND: '记录有效响应', ONSITE: '登记到场', HOLD: '挂起', RECOVER: '已恢复', LEVEL: '调整级别', MODE: '改维修方式', REASSIGN: '改派工程师', CANCEL: '误报取消', DEPOT: '返厂维修完成',
};

const LOG_TEXT: Record<string, string> = {
  RESPOND: '有效响应', ONSITE: '到场', HOLD: '挂起', RESUME: '恢复处理', RECOVER: '已恢复', CLOSE: '关闭', UPGRADE: '升级', DOWNGRADE: '降级',
  SET_MODE: '改维修方式', REASSIGN: '改派', CANCEL: '取消', DEPOT_COMPLETE: '返厂完成', REPAIR_OUT: '送修供应商', REPAIR_OUT_RETURN: '供应商返回',
  ESCALATE: '超时升级', ONSITE_OVERDUE: '到场超时',
};

const ESCALATION_TEXT: Record<number, string> = { 1: '响应超时，已升级运维负责人', 2: '响应超时，已升级部门负责人' };

const slaText = (p: SlaPart, doneAt: string | null | undefined) => {
  if (!p.due) return <span style={{ color: 'var(--ew-text-muted)' }}>不需要</span>;
  const tone = p.met === true ? 'success' : p.met === false ? 'danger' : 'info';
  const label = p.met === true ? '达标' : p.met === false ? `超时 ${fmtMinutes(p.overdue_minutes)}` : '进行中';
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Pill tone={tone}>{label}</Pill>
      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>时限 {fmtTime(p.due)}{doneAt ? `，完成 ${fmtTime(doneAt)}` : ''}</span>
    </span>
  );
};

export const RepairSiteSection: React.FC<{ ticketId: number; onChanged?: (v: RepairSiteView) => void }> = ({ ticketId, onChanged }) => {
  const [v, setV] = useState<RepairSiteView | null>(null);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [outOpen, setOutOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const canEdit = useCan('repair.edit');
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    api.getRepairSite(ticketId)
      .then((x) => { if (!cancelled) { setV(x); setFailed(false); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [ticketId, version]);

  if (failed) return null;
  if (!v) return <div className="ew-card text-sm" style={{ color: 'var(--ew-text-muted)' }}>现场运维信息加载中…</div>;

  const update = (x: RepairSiteView) => {
    setV(x);
    onChanged?.(x);
  };
  const open = v.status_id !== 'COMPLETED' && v.status_id !== 'CANCELLED';
  const mode = v.sla.mode;

  const resume = async () => {
    setBusy(true);
    try {
      update(await api.repairSiteAction(v.id, 'resume'));
      toast.success('已恢复处理');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ew-card space-y-3" style={{ background: 'var(--ew-surface-low)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-bold" style={{ color: 'var(--ew-text-primary)' }}>现场运维</h4>
        <Pill tone={v.sla.level === 1 ? 'danger' : v.sla.level === 2 ? 'warning' : 'neutral'}>{v.sla.level_label}</Pill>
        <Pill tone="info">{v.sla.mode_label}</Pill>
        {v.sla.on_hold && <Pill tone="warning">挂起中：{v.hold_reason_label}</Pill>}
        {v.sla.escalation_level > 0 && <Pill tone="danger">{ESCALATION_TEXT[v.sla.escalation_level] ?? `已升级 ${v.sla.escalation_level} 级`}</Pill>}
        {v.close_mode && <Pill tone={v.close_mode === 'CONFIRMED' ? 'success' : v.close_mode === 'CANCELLED' ? 'danger' : 'warning'}>{v.close_mode === 'CONFIRMED' ? '院方确认关闭' : v.close_mode === 'CANCELLED' ? '已取消' : '院方未确认关闭'}</Pill>}
      </div>

      <InfoGrid
        items={[
          ['报修时间', fmtTime(v.reported_at)],
          ['处理工程师', v.technician ?? '未指派'],
          ['有效响应', slaText(v.sla.response, v.responded_at)],
          ['到场', v.need_onsite === 0 ? <span style={{ color: 'var(--ew-text-muted)' }}>远程处理，不需要到场</span> : slaText(v.sla.onsite, v.onsite_at)],
          ['恢复用时', `${fmtMinutes(v.sla.recovery_minutes)}（已扣除挂起 ${fmtMinutes(v.hold_minutes)}）`],
          ['关闭期限', v.sla.close_due ? fmtTime(v.sla.close_due) : '恢复后计算'],
          ...(v.level_reason ? [['调级原因', v.level_reason] as [string, React.ReactNode]] : []),
          ...(v.judgement ? [['初步判断', v.judgement] as [string, React.ReactNode], ['临时措施', v.workaround ?? '—'] as [string, React.ReactNode]] : []),
          ...(v.recovered_at ? [['已恢复', `${fmtTime(v.recovered_at)}${v.cause_label ? ` · ${v.cause_label}` : ''}`] as [string, React.ReactNode], ['处理措施', v.measure ?? '—'] as [string, React.ReactNode]] : []),
          ...(mode === 'DEPOT' ? [['返厂取回', fmtDate(v.depot_pickup_at)] as [string, React.ReactNode], ['返厂去向', v.depot_destination_label ?? '未登记'] as [string, React.ReactNode]] : []),
          ...(v.cancel_reason ? [['取消原因', v.cancel_reason] as [string, React.ReactNode]] : []),
          ...(v.closed_at ? [['关闭时间', fmtTime(v.closed_at)] as [string, React.ReactNode]] : []),
        ]}
      />
      {v.recover_photo_ids.length > 0 && (
        <div className="flex items-center gap-2 text-xs"><span style={{ color: 'var(--ew-text-muted)' }}>复测照片</span><PhotoField entityType="REPAIR" entityId={v.id} value={v.recover_photo_ids} onChange={() => undefined} disabled /></div>
      )}

      {open && canEdit && (
        <div className="flex flex-wrap gap-2">
          {!v.responded_at && <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setAction('RESPOND')}>记录有效响应</button>}
          {v.need_onsite !== 0 && !v.onsite_at && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('ONSITE')}>登记到场</button>}
          {!v.hold_started_at && !v.recovered_at && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('HOLD')}>挂起</button>}
          {v.hold_started_at && <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={() => void resume()}>恢复处理</button>}
          {mode === 'ONSITE' && !v.recovered_at && <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setAction('RECOVER')}>已恢复</button>}
          {mode === 'DEPOT' && <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setAction('DEPOT')}>返厂完成</button>}
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('LEVEL')}>调级</button>
          {!v.recovered_at && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('MODE')}>改为{mode === 'ONSITE' ? '返厂' : '现场'}维修</button>}
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('REASSIGN')}>改派</button>
          {mode === 'DEPOT' && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setOutOpen(true)}>登记送修单</button>}
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setAction('CANCEL')}>误报取消</button>
        </div>
      )}

      {(v.recovered_at || v.confirmations.length > 0) && mode === 'ONSITE' && (
        <ConfirmationList
          bizType="REPAIR"
          bizId={v.id}
          list={v.confirmations}
          canRequest={open && Boolean(v.recovered_at)}
          canHandle={canEdit}
          onChanged={() => void api.getRepairSite(v.id).then(update)}
        />
      )}

      {v.repair_outs.length > 0 && (
        <Section title="送修单">
          {v.repair_outs.map((o) => (
            <div key={o.id} className="text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
              <span className="font-mono">{o.out_no}</span> · <StatusPill status={o.status} labels={REPAIR_OUT_STATUS_TEXT} />{o.device_sn ? ` · ${o.device_sn}` : ''}{o.part_sn ? ` · 部件 ${o.part_sn}` : ''} · {o.in_supplier_warranty ? '质保内' : '质保外'} · 预计返回 {fmtDate(o.eta)}{o.result ? ` · ${o.result}` : ''}
            </div>
          ))}
        </Section>
      )}

      <LogList logs={v.logs} labels={LOG_TEXT} />

      {action && <RepairActionDialog view={v} action={action} onClose={() => setAction(null)} onDone={(x) => { update(x); setAction(null); }} />}
      {outOpen && <RepairOutCreateDialog ticketId={v.id} ticketNo={v.ticket_no} onClose={() => setOutOpen(false)} onDone={() => void api.getRepairSite(v.id).then(update)} />}
    </div>
  );
};

const RepairActionDialog: React.FC<{ view: RepairSiteView; action: Action; onClose: () => void; onDone: (v: RepairSiteView) => void }> = ({ view, action, onClose, onDone }) => {
  const [text, setText] = useState('');
  const [text2, setText2] = useState('');
  const [needOnsite, setNeedOnsite] = useState<boolean | null>(null);
  const [holdReason, setHoldReason] = useState('');
  const [cause, setCause] = useState('');
  const [photos, setPhotos] = useState<number[]>([]);
  const [level, setLevel] = useState<number>(view.sla.level === 1 ? 2 : 1);
  const [pickup, setPickup] = useState(todayStr());
  const [toUser, setToUser] = useState<number | null>(null);
  const [dest, setDest] = useState<DepotDestination | ''>('');
  const [busy, setBusy] = useState(false);
  const nextMode: RepairMode = view.sla.mode === 'ONSITE' ? 'DEPOT' : 'ONSITE';

  const submit = async () => {
    let path: Parameters<typeof api.repairSiteAction>[1];
    let body: Record<string, unknown>;
    switch (action) {
      case 'RESPOND':
        if (!text.trim()) return toast.error('请填写初步判断');
        if (!text2.trim()) return toast.error('请填写临时措施');
        if (needOnsite === null) return toast.error('请选择是否需要到场');
        path = 'respond'; body = { judgement: text.trim(), workaround: text2.trim(), need_onsite: needOnsite };
        break;
      case 'ONSITE':
        if (!text.trim()) return toast.error('请输入或扫描故障设备的二维码 / 序列号');
        path = 'onsite'; body = { device_code: text.trim() };
        break;
      case 'HOLD':
        if (!holdReason) return toast.error('请选择挂起原因');
        path = 'hold'; body = { reason: holdReason, note: text.trim() || undefined };
        break;
      case 'RECOVER':
        if (!cause) return toast.error('请选择故障原因');
        if (!text.trim()) return toast.error('请填写处理措施');
        if (photos.length === 0) return toast.error('请上传复测照片');
        path = 'recover'; body = { cause_code: cause, measure: text.trim(), photo_ids: photos };
        break;
      case 'LEVEL':
        if (!text.trim()) return toast.error('请填写调级原因');
        path = 'set-level'; body = { level, reason: text.trim() };
        break;
      case 'MODE':
        if (!text.trim()) return toast.error('请填写原因');
        path = 'set-mode'; body = { mode: nextMode, pickup_at: nextMode === 'DEPOT' ? pickup : undefined, reason: text.trim() };
        break;
      case 'REASSIGN':
        if (!toUser) return toast.error('请选择工程师');
        if (!text.trim()) return toast.error('请填写改派原因');
        path = 'reassign'; body = { to_user_id: toUser, reason: text.trim() };
        break;
      case 'CANCEL':
        if (!text.trim()) return toast.error('请填写取消原因');
        path = 'cancel'; body = { reason: text.trim() };
        break;
      case 'DEPOT':
      default:
        if (!dest) return toast.error('请选择去向');
        if (!text.trim()) return toast.error('请填写维修结果');
        path = 'depot-complete'; body = { destination: dest, result_notes: text.trim() };
        break;
    }
    setBusy(true);
    try {
      const x = await api.repairSiteAction(view.id, path, body);
      toast.success(`${ACTION_TITLE[action]}已完成`);
      onDone(x);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`${ACTION_TITLE[action]} · ${view.ticket_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className={action === 'CANCEL' ? 'ew-btn-danger' : 'ew-btn-primary'} onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确定'}</button></>}>
      <div className="space-y-3">
        {action === 'RESPOND' && (
          <>
            <Field label="初步判断" required><textarea className="ew-input ew-textarea" rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="临时措施" required><textarea className="ew-input ew-textarea" rows={2} value={text2} onChange={(e) => setText2(e.target.value)} placeholder="如：已断电，物品转移至备用柜" /></Field>
            <div className="flex gap-4 text-sm">
              <span style={{ color: 'var(--ew-text-secondary)' }}>是否需要到场 <span className="text-[var(--ew-error)]">*</span></span>
              <label className="inline-flex items-center gap-1.5"><input type="radio" checked={needOnsite === true} onChange={() => setNeedOnsite(true)} />需要到场</label>
              <label className="inline-flex items-center gap-1.5"><input type="radio" checked={needOnsite === false} onChange={() => setNeedOnsite(false)} />远程处理</label>
            </div>
          </>
        )}
        {action === 'ONSITE' && (
          <Field label="故障设备二维码 / 序列号" required hint={`到场以扫描故障设备的二维码为准（手机端扫码）；电脑端可用扫码枪或输入序列号 ${view.device_sn}`}>
            <input className="ew-input font-mono" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
        {action === 'HOLD' && (
          <>
            <div className="ew-hint">挂起期间暂停“恢复用时”计算，不暂停响应与到场时限；挂起过久会提醒运维负责人。</div>
            <Field label="挂起原因" required>
              <select className="ew-input" value={holdReason} onChange={(e) => setHoldReason(e.target.value)}>
                <option value="">请选择</option>
                {Object.entries(HOLD_REASON_LABELS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </Field>
            <Field label="说明"><input className="ew-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="如：电源模块已下单" /></Field>
          </>
        )}
        {action === 'RECOVER' && (
          <>
            <div className="ew-hint">登记已恢复后发起院方确认（现场签名或短信），院方确认后工单关闭。</div>
            <Field label="故障原因" required>
              <select className="ew-input" value={cause} onChange={(e) => setCause(e.target.value)}>
                <option value="">请选择</option>
                {Object.entries(CAUSE_LABELS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </Field>
            <Field label="处理措施" required><textarea className="ew-input ew-textarea" rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="复测照片" required><PhotoField entityType="REPAIR" entityId={view.id} value={photos} onChange={setPhotos} /></Field>
          </>
        )}
        {action === 'LEVEL' && (
          <>
            <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>当前：{view.sla.level_label}</div>
            <Field label="调整为" required>
              <select className="ew-input" value={level} onChange={(e) => setLevel(Number(e.target.value))}>
                {([1, 2, 3] as RepairLevel[]).filter((l) => l !== view.sla.level).map((l) => <option key={l} value={l}>{REPAIR_LEVEL_LABELS[l]}</option>)}
              </select>
            </Field>
            <Field label="原因" required><input className="ew-input" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        )}
        {action === 'MODE' && (
          <>
            <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
              {REPAIR_MODE_LABELS[view.sla.mode]} → {REPAIR_MODE_LABELS[nextMode]}。
              {nextMode === 'DEPOT' ? '改为返厂后，设备库存状态改为“维修中”并移入维修区；修好后登记去向。' : '改回现场维修时，设备恢复返厂前的库存状态与位置。'}
            </div>
            {nextMode === 'DEPOT' && <Field label="取回日期"><input type="date" className="ew-input" value={pickup} onChange={(e) => setPickup(e.target.value)} /></Field>}
            <Field label="原因" required><input className="ew-input" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        )}
        {action === 'REASSIGN' && (
          <>
            <Field label="新的工程师" required><UserPicker value={toUser} onChange={setToUser} excludeIds={view.technician_id ? [view.technician_id] : []} /></Field>
            <Field label="改派原因" required><input className="ew-input" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        )}
        {action === 'CANCEL' && (
          <>
            <div className="ew-banner ew-banner-warning text-sm">误报取消：返厂中的设备恢复原库存状态，并短信通知报修人。</div>
            <Field label="取消原因" required><textarea className="ew-input ew-textarea" rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        )}
        {action === 'DEPOT' && (
          <>
            <Field label="去向" required>
              <select className="ew-input" value={dest} onChange={(e) => setDest(e.target.value as DepotDestination)}>
                <option value="">请选择</option>
                {(Object.keys(DEPOT_DESTINATION_LABELS) as DepotDestination[]).map((k) => <option key={k} value={k}>{DEPOT_DESTINATION_LABELS[k]}</option>)}
              </select>
            </Field>
            {dest && (
              <div className="ew-hint">
                {dest === 'BACK_TO_SITE' && '恢复报修前的库存状态与位置。'}
                {dest === 'TO_STOCK' && '经库存账入总仓，设备转为在库并撤出医院；原销售合同关系保留在时间线。'}
                {dest === 'SCRAP' && '先入维修区，再生成报废单（经报废确认环节），设备撤出医院。'}
              </div>
            )}
            <Field label="维修结果" required><textarea className="ew-input ew-textarea" rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        )}
      </div>
    </Dialog>
  );
};
