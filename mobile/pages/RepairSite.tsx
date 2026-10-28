// 维修时限与现场 / 返厂（S6 需求 10～12），嵌在维修处理页 #/repair/:id：
// 级别、维修方式、响应 / 到场倒计时与是否达标；有效响应、到场扫码、挂起 / 恢复、已恢复（→ 院方确认关闭）、
// 转返厂 / 改回现场、返厂完成（送回原医院 / 入库 / 报废）、调级、转交、误报取消；处理日志。
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock } from 'lucide-react';
import { CAUSE_LABELS, DEPOT_DESTINATION_LABELS, HOLD_REASON_LABELS, REPAIR_LEVEL_LABELS, type DepotDestination, type RepairLevel } from '../../shared/domain/repairSla';
import { go, http, minutesText, shortTime, shouldRenewRequestId, todayStr, uploadAttachment, useRequestId } from '../lib';
import { Card, Field, Sheet, UploadPhotos, UserSelect, VoiceTextarea, useApp } from '../ui';
import { ScanInput } from './Scan';
import { CONFIRM_STATUS } from './SiteConfirm';

const LOG_LABEL: Record<string, string> = {
  RESPOND: '有效响应', ONSITE: '到场', HOLD: '挂起', RESUME: '恢复处理', RECOVER: '已恢复', CLOSE: '关闭', SET_MODE: '改维修方式', DEPOT_COMPLETE: '返厂完成',
  REASSIGN: '改派', CANCEL: '误报取消', UPGRADE: '升级', DOWNGRADE: '降级', ESCALATE: '超时升级',
};

/** 每 30 秒刷新一次的当前时间（倒计时用） */
function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function LevelPill({ level }: { level?: number | null }) {
  const l = (level ?? 2) as RepairLevel;
  return <span className={`m-pill ${l === 1 ? 'bad' : l === 2 ? 'warn' : ''}`}>{REPAIR_LEVEL_LABELS[l] ?? `${l} 级`}</span>;
}

/** 时限一行：已完成显示时间与是否达标；未完成显示剩余或已超时 */
function SlaLine({ label, doneAt, part, now, warnMinutes }: { label: string; doneAt?: string | null; part: { due: string | null; met: boolean | null; overdue_minutes: number }; now: number; warnMinutes: number }) {
  if (doneAt) {
    return (
      <div className="m-row between">
        <span>{label}</span>
        <span>{shortTime(doneAt)} {part.met === false ? <span className="m-pill bad">超时 {minutesText(part.overdue_minutes)}</span> : <span className="m-pill ok">达标</span>}</span>
      </div>
    );
  }
  if (!part.due) return null;
  const left = (Date.parse(part.due) - now) / 60_000;
  return (
    <div className="m-row between">
      <span>{label}</span>
      <span className={`m-countdown ${left < 0 ? 'bad' : left <= warnMinutes ? 'warn' : ''}`}><Clock size={13} style={{ verticalAlign: -2 }} /> {left < 0 ? `已超时 ${minutesText(-left)}` : `剩 ${minutesText(left)}`}</span>
    </div>
  );
}

type SheetKind = 'respond' | 'onsite' | 'hold' | 'recover' | 'toDepot' | 'toOnsite' | 'depotDone' | 'cancel' | 'level' | 'reassign';

export function RepairSitePanel({ id, site, editable, onChanged }: { id: number; site: any; editable: boolean; onChanged: () => Promise<void> }) {
  const { toast } = useApp();
  const now = useNow();
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [f, setF] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const open = (k: SheetKind, init: any = {}) => {
    setF(init);
    reset();
    setSheet(k);
  };
  const run = async (label: string, path: string, body: unknown, after?: () => void) => {
    setBusy(true);
    try {
      await http(`/repairs/${id}/${path}`, { method: 'POST', requestId, body });
      reset();
      toast(label);
      setSheet(null);
      await onChanged();
      after?.();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const s = site.sla ?? {};
  const mode: 'ONSITE' | 'DEPOT' = s.mode ?? (site.repair_mode || 'DEPOT');
  const closed = ['COMPLETED', 'CANCELLED'].includes(site.status_id);
  const act = editable && !closed;
  const needOnsite = site.need_onsite == null ? null : Boolean(site.need_onsite);
  const confirmations: any[] = site.confirmations ?? [];
  const lastConfirm = confirmations[confirmations.length - 1];
  const logs: any[] = site.logs ?? [];

  return (
    <>
      <Card title={<>时限 <LevelPill level={s.level ?? site.level} /> <span className="m-pill">{s.mode_label ?? (mode === 'ONSITE' ? '现场维修' : '返厂维修')}</span>{s.on_hold && <span className="m-pill warn">挂起 · {site.hold_reason_label}</span>}</>}>
        {site.status_id === 'CANCELLED' && <div className="m-banner">已取消（误报）：{site.cancel_reason}</div>}
        {(s.escalation_level ?? 0) > 0 && !site.responded_at && !closed && (
          <div className="m-banner bad"><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> 响应超时，已升级给{s.escalation_level >= 2 ? '部门负责人' : '运维负责人'}</div>
        )}
        <div className="m-stack" style={{ gap: 6 }}>
          <SlaLine label="有效响应" doneAt={site.responded_at} part={s.response ?? { due: null, met: null, overdue_minutes: 0 }} now={now} warnMinutes={30} />
          {needOnsite === false ? (
            <div className="m-row between"><span>到场</span><span className="m-muted">远程处理，无需到场</span></div>
          ) : (
            <SlaLine label={needOnsite ? '到场' : '到场（如需）'} doneAt={site.onsite_at} part={s.onsite ?? { due: null, met: null, overdue_minutes: 0 }} now={now} warnMinutes={12 * 60} />
          )}
          {site.recovered_at && (
            <div className="m-row between"><span>已恢复</span><span>{shortTime(site.recovered_at)} · 用时 {minutesText(s.recovery_minutes ?? 0)}</span></div>
          )}
          {site.recovered_at && s.close_due && !closed && (
            <div className="m-row between"><span>关闭期限</span><span>{shortTime(s.close_due)}</span></div>
          )}
          {site.depot_pickup_at && <div className="m-row between"><span>返厂取回</span><span>{shortTime(site.depot_pickup_at)}</span></div>}
          {site.depot_destination_label && <div className="m-row between"><span>返厂去向</span><span>{site.depot_destination_label}</span></div>}
        </div>
        {site.judgement && <div className="m-muted" style={{ marginTop: 8 }}>初步判断：{site.judgement}；临时措施：{site.workaround}</div>}
        {site.recovered_at && site.cause_label && <div className="m-muted">原因：{site.cause_label}；措施：{site.measure}</div>}
        {(site.recover_photo_ids ?? []).length > 0 && <div className="m-muted m-small">复测照片 {site.recover_photo_ids.length} 张（见“照片与单据”）</div>}
        {site.level_reason && <div className="m-muted m-small">调级原因：{site.level_reason}</div>}
        {lastConfirm && (
          <div className="m-row between" style={{ marginTop: 6 }}>
            <span>院方确认{lastConfirm.signer_name ? ` · ${lastConfirm.signer_name}` : ''}</span>
            <span className={`m-pill ${CONFIRM_STATUS[lastConfirm.status]?.tone ?? ''}`}>{CONFIRM_STATUS[lastConfirm.status]?.label ?? lastConfirm.status}</span>
          </div>
        )}
        {lastConfirm?.status === 'OBJECTED' && <div className="m-banner bad" style={{ marginTop: 6 }}>院方意见：{lastConfirm.objection}</div>}

        {act && (
          <div className="m-stack" style={{ marginTop: 10 }}>
            <div className="m-actions">
              {!site.responded_at && <button className="m-btn primary" onClick={() => open('respond', { need_onsite: null })}>有效响应</button>}
              {needOnsite !== false && !site.onsite_at && mode === 'ONSITE' && <button className={`m-btn ${site.responded_at ? 'primary' : ''}`} onClick={() => open('onsite')}>到场扫码</button>}
              {mode === 'ONSITE' && !site.recovered_at && <button className={`m-btn ${site.responded_at && (site.onsite_at || needOnsite === false) ? 'primary' : ''}`} onClick={() => open('recover', { photo_ids: [] })}>已恢复</button>}
              {mode === 'ONSITE' && site.recovered_at && <button className="m-btn primary" onClick={() => go(`#/confirm-sign/REPAIR/${id}`)}>院方确认</button>}
              {mode === 'DEPOT' && <button className="m-btn primary" onClick={() => open('depotDone', { destination: '', result_notes: site.result_notes ?? '' })}>返厂完成</button>}
            </div>
            <div className="m-actions">
              {!site.recovered_at && (site.hold_started_at
                ? <button className="m-btn sm" disabled={busy} onClick={() => { if (window.confirm('恢复处理？挂起时长不计入恢复用时。')) void run('已恢复处理', 'resume', {}); }}>恢复处理</button>
                : <button className="m-btn sm" onClick={() => open('hold', { reason: '', note: '' })}>挂起</button>)}
              {mode === 'ONSITE' && !site.recovered_at && <button className="m-btn sm" onClick={() => open('toDepot', { reason: '', pickup_at: todayStr() })}>转返厂</button>}
              {mode === 'DEPOT' && !site.depot_destination && <button className="m-btn sm" onClick={() => open('toOnsite', { reason: '' })}>改回现场</button>}
              <button className="m-btn sm" onClick={() => open('level', { level: s.level ?? site.level ?? 2, reason: '' })}>调级</button>
              <button className="m-btn sm" onClick={() => open('reassign', { user: null, reason: '' })}>转交</button>
              <button className="m-btn sm danger" onClick={() => open('cancel', { reason: '' })}>误报取消</button>
            </div>
          </div>
        )}
      </Card>

      {logs.length > 0 && (
        <Card title="处理日志" count={logs.length}>
          <div className="m-timeline">
            {[...logs].reverse().map((l) => (
              <div key={l.id} className={['RECOVER', 'CLOSE', 'DEPOT_COMPLETE'].includes(l.action) ? 'ok' : ['CANCEL', 'ESCALATE', 'UPGRADE'].includes(l.action) ? 'bad' : ''}>
                <div>{LOG_LABEL[l.action] ?? l.action} · {l.operator ?? '系统'}</div>
                {l.comment && <div className="m-muted">{l.comment}</div>}
                <div className="m-muted m-small">{shortTime(l.created_at)}{l.source === 'MOBILE' ? ' · 手机' : l.source === 'SYSTEM' ? ' · 系统' : ''}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Sheet open={sheet === 'respond'} title="有效响应" onClose={() => setSheet(null)}>
        <Field label="初步判断（必填）"><VoiceTextarea rows={2} value={f.judgement ?? ''} onChange={(v) => setF({ ...f, judgement: v })} placeholder="电话 / 远程了解后的判断" /></Field>
        <Field label="临时措施（必填）"><VoiceTextarea rows={2} value={f.workaround ?? ''} onChange={(v) => setF({ ...f, workaround: v })} placeholder="如：指导科室改用备用柜" /></Field>
        <Field label="是否需要到场">
          <div className="m-seg two">
            <button type="button" className={f.need_onsite === true ? 'on' : ''} onClick={() => setF({ ...f, need_onsite: true })}>需要到场</button>
            <button type="button" className={f.need_onsite === false ? 'on' : ''} onClick={() => setF({ ...f, need_onsite: false })}>远程处理</button>
          </div>
        </Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.judgement?.trim()) return toast('请填写初步判断');
          if (!f.workaround?.trim()) return toast('请填写临时措施');
          if (typeof f.need_onsite !== 'boolean') return toast('请选择是否需要到场');
          void run('已记录有效响应', 'respond', { judgement: f.judgement.trim(), workaround: f.workaround.trim(), need_onsite: f.need_onsite });
        }}>确认响应</button>
      </Sheet>

      <Sheet open={sheet === 'onsite'} title="到场扫码" onClose={() => setSheet(null)}>
        <div className="m-muted">请扫描故障设备 <span className="m-mono">{site.device_sn}</span> 的二维码，记录到场时间。</div>
        <ScanInput onCode={(t) => run('已记录到场', 'onsite', { device_code: t })} label="扫故障设备二维码" placeholder="或输入设备序列号" paused={busy} />
      </Sheet>

      <Sheet open={sheet === 'hold'} title="挂起工单" onClose={() => setSheet(null)}>
        <Field label="挂起原因">
          <div className="m-chips">
            {Object.entries(HOLD_REASON_LABELS).map(([k, v]) => <button type="button" key={k} className={`m-chip ${f.reason === k ? 'on' : ''}`} onClick={() => setF({ ...f, reason: k })}>{v}</button>)}
          </div>
        </Field>
        <Field label="说明（可选）"><input className="m-input" value={f.note ?? ''} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="如：备件预计周五到" /></Field>
        <div className="m-muted m-small">挂起期间暂停“恢复用时”，不暂停响应与到场时限；超过 3 个工作日会提醒运维负责人。</div>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.reason) return toast('请选择挂起原因');
          void run('已挂起', 'hold', { reason: f.reason, note: f.note?.trim() || undefined });
        }}>确认挂起</button>
      </Sheet>

      <Sheet open={sheet === 'recover'} title="已恢复" onClose={() => setSheet(null)}>
        <Field label="故障原因">
          <div className="m-chips">
            {Object.entries(CAUSE_LABELS).map(([k, v]) => <button type="button" key={k} className={`m-chip ${f.cause_code === k ? 'on' : ''}`} onClick={() => setF({ ...f, cause_code: k })}>{v}</button>)}
          </div>
        </Field>
        <Field label="处理措施（必填）"><VoiceTextarea rows={3} value={f.measure ?? ''} onChange={(v) => setF({ ...f, measure: v })} placeholder="做了什么、换了什么" /></Field>
        <Field label="复测照片（必填）">
          <UploadPhotos ids={f.photo_ids ?? []} onChange={(ids) => setF((p: any) => ({ ...p, photo_ids: ids }))} upload={(file) => uploadAttachment('REPAIR', id, 'SITE_PHOTO', file).then((a) => a.id)} max={6} />
        </Field>
        <div className="m-muted m-small">提交后请院方签名或发短信确认，确认后工单关闭。</div>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.cause_code) return toast('请选择故障原因');
          if (!f.measure?.trim()) return toast('请填写处理措施');
          if (!f.photo_ids?.length) return toast('请上传复测照片');
          void run('已登记恢复，请院方确认', 'recover', { cause_code: f.cause_code, measure: f.measure.trim(), photo_ids: f.photo_ids }, () => go(`#/confirm-sign/REPAIR/${id}`));
        }}>提交并发起院方确认</button>
      </Sheet>

      <Sheet open={sheet === 'toDepot'} title="转返厂维修" onClose={() => setSheet(null)}>
        <div className="m-muted m-small">设备库存状态改为“维修中”并移入维修区；修好后再登记去向。</div>
        <Field label="取回日期"><input className="m-input" type="date" value={f.pickup_at ?? ''} onChange={(e) => setF({ ...f, pickup_at: e.target.value })} /></Field>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} placeholder="如：主板故障，现场无法修复" /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.reason?.trim()) return toast('请填写原因');
          void run('已改为返厂维修', 'set-mode', { mode: 'DEPOT', reason: f.reason.trim(), pickup_at: f.pickup_at || undefined });
        }}>确认转返厂</button>
      </Sheet>

      <Sheet open={sheet === 'toOnsite'} title="改回现场维修" onClose={() => setSheet(null)}>
        <div className="m-muted m-small">设备恢复返厂前的库存状态与位置。</div>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.reason?.trim()) return toast('请填写原因');
          void run('已改为现场维修', 'set-mode', { mode: 'ONSITE', reason: f.reason.trim() });
        }}>确认</button>
      </Sheet>

      <Sheet open={sheet === 'depotDone'} title="返厂维修完成" onClose={() => setSheet(null)}>
        <Field label="去向">
          <div className="m-chips">
            {(Object.entries(DEPOT_DESTINATION_LABELS) as Array<[DepotDestination, string]>).map(([k, v]) => (
              <button type="button" key={k} className={`m-chip ${f.destination === k ? 'on' : ''} ${k === 'SCRAP' ? 'bad' : ''}`} onClick={() => setF({ ...f, destination: k })}>{v}</button>
            ))}
          </div>
        </Field>
        {f.destination === 'BACK_TO_SITE' && <div className="m-muted m-small">设备恢复原库存状态与位置。</div>}
        {f.destination === 'TO_STOCK' && <div className="m-muted m-small">设备入总仓转为在库，原销售合同关系保留在设备时间线，设备从医院撤出。</div>}
        {f.destination === 'SCRAP' && <div className="m-banner bad">生成报废单，经报废确认环节后报废；设备从医院撤出。</div>}
        <Field label="维修结果（必填）"><VoiceTextarea rows={3} value={f.result_notes ?? ''} onChange={(v) => setF({ ...f, result_notes: v })} /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.destination) return toast('请选择去向');
          if (!f.result_notes?.trim()) return toast('请填写维修结果');
          if (f.destination === 'SCRAP' && !window.confirm('确认按报废处理？')) return;
          void run('返厂维修已完成', 'depot-complete', { destination: f.destination, result_notes: f.result_notes.trim() });
        }}>确认完成</button>
      </Sheet>

      <Sheet open={sheet === 'level'} title="调整级别" onClose={() => setSheet(null)}>
        <div className="m-seg">
          {([1, 2, 3] as RepairLevel[]).map((l) => <button type="button" key={l} className={f.level === l ? (l === 1 ? 'on bad' : 'on') : ''} onClick={() => setF({ ...f, level: l })}>{REPAIR_LEVEL_LABELS[l]}</button>)}
        </div>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} /></Field>
        {f.level === 1 && <div className="m-muted m-small">升为一级会立即通知工程师、运维负责人、驻场人员并发短信。</div>}
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (Number(f.level) === Number(s.level ?? site.level ?? 2)) return toast('级别未变化');
          if (!f.reason?.trim()) return toast('请填写调级原因');
          void run('已调整级别', 'set-level', { level: f.level, reason: f.reason.trim() });
        }}>确认</button>
      </Sheet>

      <Sheet open={sheet === 'reassign'} title="转交工单" onClose={() => setSheet(null)}>
        <Field label="接手工程师"><UserSelect value={f.user ?? null} onChange={(u) => setF({ ...f, user: u })} /></Field>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.user) return toast('请选择接手工程师');
          if (!f.reason?.trim()) return toast('请填写转交原因');
          void run(`已转交给 ${f.user.name}`, 'reassign', { to_user_id: f.user.id, reason: f.reason.trim() });
        }}>确认转交</button>
      </Sheet>

      <Sheet open={sheet === 'cancel'} title="误报取消" onClose={() => setSheet(null)}>
        <div className="m-muted m-small">取消后通知报修人；返厂中的设备恢复原状态。</div>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} placeholder="如：科室误操作，设备正常" /></Field>
        <button className="m-btn danger block" disabled={busy} onClick={() => {
          if (!f.reason?.trim()) return toast('请填写取消原因');
          void run('工单已取消', 'cancel', { reason: f.reason.trim() });
        }}>确认取消工单</button>
      </Sheet>
    </>
  );
}
