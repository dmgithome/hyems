// 维修：内部报修 / 代医院人员录入；维修处理（接单、记录、完成、重新打开、领用配件），表单草稿自动保存
// S6：时限与现场 / 返厂（响应、到场扫码、挂起、已恢复 → 院方确认关闭、转返厂、返厂完成），见 RepairSite.tsx
import React, { useEffect, useState } from 'react';
import { Phone, PackageMinus } from 'lucide-react';
import { ISSUE_STATUS_LABELS } from '../../shared/domain/inventory';
import { go, http, shortTime, uploadAttachment, useDraft, useRequestId, yuan } from '../lib';
import { AttachmentList, Card, Empty, Field, Item, Page, PhotoPicker, Sheet, VoiceTextarea, useApp } from '../ui';
import { RepairSitePanel } from './RepairSite';

const CATEGORIES = [
  { code: 'HARDWARE', label: '硬件故障' }, { code: 'SOFTWARE', label: '软件故障' }, { code: 'HUMAN_DAMAGE', label: '人为损坏' }, { code: 'OTHER', label: '其他' },
];
const SYMPTOMS = ['无法开机', '屏幕无显示', '无法识别 / 扫码失败', '柜门打不开', '网络断开', '温度报警', '异响 / 异味', '冒烟 / 进水', '其他'];
const SOURCE_LABEL: Record<string, string> = { PC: '电脑端', MOBILE: '手机', PUBLIC_SCAN: '扫码报修', PROXY: '代录' };

export function RepairNewPage({ sn }: { sn: string | null }) {
  const { toast } = useApp();
  const [draft, setDraft, clearDraft] = useDraft(`repair-new:${sn ?? ''}`, { symptom: '', issue: '', problem_category: '', proxy: false, reporter_name: '', reporter_phone: '' });
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const { requestId } = useRequestId();
  if (!sn) return <Page title="报修"><div className="m-banner bad">请先扫描设备</div><button className="m-btn block" onClick={() => go('#/scan?then=repair')}>扫码</button></Page>;

  const submit = async () => {
    const issue = [draft.symptom, draft.issue.trim()].filter(Boolean).join('：');
    if (!issue) return toast('请选择故障现象或填写描述');
    if (draft.proxy && !/^1\d{10}$/.test(draft.reporter_phone.trim())) return toast('请填写报修人的 11 位手机号');
    setBusy(true);
    try {
      const r = await http<{ id: number; ticket_no: string }>('/repairs', {
        method: 'POST', requestId,
        body: {
          deviceSn: sn, issue, symptom: draft.symptom || null, problem_category: draft.problem_category || null,
          source: draft.proxy ? 'PROXY' : 'MOBILE',
          reporter_name: draft.proxy ? draft.reporter_name.trim() : null, reporter_phone: draft.proxy ? draft.reporter_phone.trim() : null,
        },
      });
      for (const f of photos) await uploadAttachment('REPAIR', r.id, 'SITE_PHOTO', f).catch(() => undefined);
      clearDraft();
      toast(`已创建工单 ${r.ticket_no}`);
      go(`#/repair/${r.id}`);
    } catch (e: any) {
      toast(`${e.message}（内容已保留，可重试）`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="报修" actions={<button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '提交报修'}</button>}>
      <Card><div className="m-muted">设备序列号</div><div className="m-mono m-strong">{sn}</div></Card>
      <Card>
        <div className="m-stack">
          <Field label="故障现象">
            <div className="m-chips">
              {SYMPTOMS.map((s) => <button type="button" key={s} className={`m-chip ${draft.symptom === s ? 'on' : ''}`} onClick={() => setDraft({ ...draft, symptom: draft.symptom === s ? '' : s })}>{s}</button>)}
            </div>
          </Field>
          <Field label="描述"><VoiceTextarea value={draft.issue} onChange={(v) => setDraft({ ...draft, issue: v })} placeholder="补充说明故障情况" /></Field>
          <Field label="问题分类（可稍后在完成前填写）">
            <select className="m-input" value={draft.problem_category} onChange={(e) => setDraft({ ...draft, problem_category: e.target.value })}>
              <option value="">暂不选择</option>
              {CATEGORIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
          </Field>
          <Field label="照片"><PhotoPicker files={photos} onChange={setPhotos} max={6} /></Field>
          <label className="m-row"><input type="checkbox" checked={draft.proxy} onChange={(e) => setDraft({ ...draft, proxy: e.target.checked })} />代医院人员录入</label>
          {draft.proxy && (
            <div className="m-grid2">
              <Field label="报修人"><input className="m-input" value={draft.reporter_name} onChange={(e) => setDraft({ ...draft, reporter_name: e.target.value })} /></Field>
              <Field label="手机号"><input className="m-input" inputMode="numeric" maxLength={11} value={draft.reporter_phone} onChange={(e) => setDraft({ ...draft, reporter_phone: e.target.value })} /></Field>
            </div>
          )}
        </div>
      </Card>
    </Page>
  );
}

export function RepairPage({ id }: { id: number }) {
  const { toast, can } = useApp();
  const [t, setT] = useState<any>(null);
  const [site, setSite] = useState<any>(null);
  const [files, setFiles] = useState<any[]>([]);
  const [issues, setIssues] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [draft, setDraft, clearDraft] = useDraft(`repair:${id}`, { problem_category: '', fault_reason: '', solution: '', parts_replaced: '', repair_cost: '', result_notes: '' });
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState(false);
  const [reason, setReason] = useState('');
  // 返厂工单重新打开：设备是否再次返厂（null = 未选）
  const [again, setAgain] = useState<boolean | null>(null);

  const load = async () => {
    try {
      const ticket = await http<any>(`/repairs/${id}`);
      setT(ticket);
      setSite(await http<any>(`/repairs/${id}/site`).catch(() => null));
      setFiles(await http<any[]>(`/attachments?entity_type=REPAIR&entity_id=${id}`).catch(() => []));
      if (can(['stock.issue', 'stock.view'])) setIssues(await http<any[]>(`/material-issues?repair_ticket_id=${id}`).catch(() => []));
      // 草稿为空时用工单已有内容填充
      setDraft((d) => ({
        problem_category: d.problem_category || ticket.problem_category || '',
        fault_reason: d.fault_reason || ticket.fault_reason || '',
        solution: d.solution || ticket.solution || '',
        parts_replaced: d.parts_replaced || ticket.parts_replaced || '',
        repair_cost: d.repair_cost || (ticket.repair_cost != null ? String(ticket.repair_cost) : ''),
        result_notes: d.result_notes || ticket.result_notes || '',
      }));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <Page title="维修工单"><div className="m-banner bad">{error}</div></Page>;
  if (!t) return <Page title="维修工单"><Empty>加载中…</Empty></Page>;
  const editable = can('repair.edit');
  // S6：现场维修已登记恢复的走院方确认关闭；返厂维修（创建时选的或中途改的）只能经“返厂完成”登记去向关闭（WP5，与服务端一致）
  const mode = site?.sla?.mode ?? site?.repair_mode ?? t.repair_mode ?? 'DEPOT';
  const depotLocked = (site?.repair_mode ?? t.repair_mode) === 'DEPOT';
  const awaitingConfirm = mode === 'ONSITE' && Boolean(site?.recovered_at ?? t.recovered_at);
  const showComplete = !depotLocked && !awaitingConfirm;
  const CLOSE_MODE: Record<string, string> = { CONFIRMED: '院方确认关闭', UNCONFIRMED: '院方未确认关闭', DIRECT: '直接完成' };

  const body = () => ({
    problem_category: draft.problem_category || undefined, fault_reason: draft.fault_reason, solution: draft.solution,
    parts_replaced: draft.parts_replaced, repair_cost: draft.repair_cost === '' ? null : Number(draft.repair_cost), result_notes: draft.result_notes,
  });
  const uploadPhotos = async () => {
    for (const f of photos) await uploadAttachment('REPAIR', id, 'SITE_PHOTO', f);
    setPhotos([]);
  };
  const run = async (label: string, fn: () => Promise<unknown>, clear = false) => {
    setBusy(true);
    try {
      await fn();
      if (clear) clearDraft();
      toast(label);
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={t.ticket_no}>
      <Card>
        <div className="m-row between">
          <div className="m-strong">{t.product_name}</div>
          <span className={`m-pill ${t.status_id === 'COMPLETED' ? 'ok' : t.status_id === 'PROCESSING' ? 'warn' : t.status_id === 'CANCELLED' ? '' : 'bad'}`}>{t.status_name}</span>
        </div>
        <div className="m-muted">序列号 <a className="m-mono" href={`#/d/${encodeURIComponent(t.device_sn)}`}>{t.device_sn}</a></div>
        <div className="m-muted">{t.terminal_customer_name || t.customer_name || '—'} · {SOURCE_LABEL[t.source] ?? '电脑端'}</div>
        <p style={{ margin: '8px 0' }}>{t.issue_description}</p>
        {t.reporter_phone && <a className="m-btn sm" href={`tel:${t.reporter_phone}`}><Phone size={14} />联系报修人 {t.reporter_name || ''} {t.reporter_phone}</a>}
        <div className="m-muted m-small" style={{ marginTop: 6 }}>
          报修 {shortTime(t.reported_at || t.created_at)}{t.accepted_at ? ` · 接单 ${shortTime(t.accepted_at)}` : ''}{t.completed_at ? ` · 完成 ${shortTime(t.completed_at)}` : ''}
          {t.technician ? ` · 处理人 ${t.technician}` : ''}{t.reopen_count ? ` · 重新打开 ${t.reopen_count} 次` : ''}
        </div>
      </Card>
      {site && <RepairSitePanel id={id} site={site} editable={editable} onChanged={load} />}
      {files.length > 0 && <Card title="照片与单据" count={files.length}><AttachmentList items={files} /></Card>}

      {(issues.length > 0 || (can('stock.issue') && !['COMPLETED', 'CANCELLED'].includes(t.status_id))) && (
        <Card title="配件领用" count={issues.length || undefined}>
          <div className="m-list">
            {issues.map((i) => {
              const oldPending = i.lines.filter((l: any) => l.old_part_disposal && l.old_part_disposal !== 'NONE' && !l.old_part_received_at).length;
              return (
                <Item
                  key={i.id}
                  href={`#/issue/${i.id}`}
                  title={<>{i.issue_no} {oldPending > 0 && <span className="m-pill warn">旧件待交回 {oldPending}</span>}</>}
                  sub={i.lines.map((l: any) => l.serial_number ?? `${l.model_name}×${l.quantity}`).join('、')}
                  right={<span className="m-pill">{ISSUE_STATUS_LABELS[i.status] ?? i.status}</span>}
                />
              );
            })}
          </div>
          {can('stock.issue') && !['COMPLETED', 'CANCELLED'].includes(t.status_id) && (
            <button className="m-btn block" style={{ marginTop: issues.length ? 8 : 0 }} onClick={() => go(`#/issue/new?repair=${id}`)}><PackageMinus size={16} />领用配件</button>
          )}
        </Card>
      )}

      {editable && t.status_id === 'PENDING' && (
        <button className={`m-btn block ${site ? '' : 'primary'}`} disabled={busy} onClick={() => void run('已接单', () => http(`/repairs/${id}/accept`, { method: 'POST', body: {} }))}>{site ? '仅接单（稍后记录有效响应）' : '接单'}</button>
      )}

      {editable && t.status_id === 'PROCESSING' && (
        <Card title="处理记录">
          <div className="m-stack">
            <Field label="问题分类（完成前必填）">
              <div className="m-chips">
                {CATEGORIES.map((c) => <button type="button" key={c.code} className={`m-chip ${draft.problem_category === c.code ? 'on' : ''}`} onClick={() => setDraft({ ...draft, problem_category: c.code })}>{c.label}</button>)}
              </div>
            </Field>
            <Field label="故障原因"><VoiceTextarea rows={2} value={draft.fault_reason} onChange={(v) => setDraft({ ...draft, fault_reason: v })} /></Field>
            <Field label="处理方案"><VoiceTextarea rows={2} value={draft.solution} onChange={(v) => setDraft({ ...draft, solution: v })} /></Field>
            <div className="m-grid2">
              <Field label="更换配件"><input className="m-input" value={draft.parts_replaced} onChange={(e) => setDraft({ ...draft, parts_replaced: e.target.value })} /></Field>
              <Field label="费用（元）"><input className="m-input" inputMode="decimal" value={draft.repair_cost} onChange={(e) => setDraft({ ...draft, repair_cost: e.target.value })} /></Field>
            </div>
            <Field label="结果说明（完成时必填）"><VoiceTextarea rows={2} value={draft.result_notes} onChange={(v) => setDraft({ ...draft, result_notes: v })} /></Field>
            <Field label="现场照片"><PhotoPicker files={photos} onChange={setPhotos} max={6} /></Field>
            <div className="m-actions">
              <button className="m-btn" disabled={busy} onClick={() => void run('已保存', async () => { await uploadPhotos(); await http(`/repairs/${id}/progress`, { method: 'POST', body: body() }); })}>保存记录</button>
              {showComplete && (
                <button className={`m-btn ${mode === 'ONSITE' && site ? '' : 'primary'}`} disabled={busy} onClick={() => {
                  if (mode === 'ONSITE' && site && !window.confirm('直接完成不经院方确认（关闭方式记为“直接完成”）。现场维修建议用上方“已恢复”并请院方确认。仍要直接完成？')) return;
                  void run('已完成', async () => { await uploadPhotos(); await http(`/repairs/${id}/complete`, { method: 'POST', body: body() }); }, true);
                }}>{mode === 'ONSITE' && site ? '直接完成' : '完成'}</button>
              )}
            </div>
            {depotLocked && <div className="m-muted m-small">返厂维修修好后请在上方“返厂完成”登记去向（送回原医院 / 入库 / 报废），不能直接完成。</div>}
            {awaitingConfirm && <div className="m-muted m-small">已登记恢复，请在上方发起院方确认，确认后工单关闭。</div>}
          </div>
        </Card>
      )}

      {t.status_id === 'COMPLETED' && (
        <Card title="处理结果">
          <dl className="m-kv">
            <dt>问题分类</dt><dd>{CATEGORIES.find((c) => c.code === t.problem_category)?.label ?? '—'}</dd>
            {t.fault_reason && <><dt>故障原因</dt><dd>{t.fault_reason}</dd></>}
            {t.solution && <><dt>处理方案</dt><dd>{t.solution}</dd></>}
            {t.parts_replaced && <><dt>更换配件</dt><dd>{t.parts_replaced}</dd></>}
            {t.repair_cost != null && <><dt>费用</dt><dd>{yuan(t.repair_cost)}</dd></>}
            <dt>结果</dt><dd>{t.result_notes}</dd>
            {site?.close_mode && <><dt>关闭方式</dt><dd>{CLOSE_MODE[site.close_mode] ?? site.close_mode}{site.closed_at ? ` · ${shortTime(site.closed_at)}` : ''}</dd></>}
          </dl>
          {editable && <button className="m-btn block" onClick={() => setReopen(true)}>问题复现，重新打开</button>}
        </Card>
      )}

      <Sheet open={reopen} title="重新打开工单" onClose={() => setReopen(false)}>
        <Field label="原因（必填）"><VoiceTextarea value={reason} onChange={setReason} placeholder="如：第二天又不亮了" /></Field>
        {mode === 'DEPOT' && (
          <Field label="设备是否再次返厂">
            <div className="m-chips">
              <button type="button" className={`m-chip ${again === true ? 'on' : ''}`} onClick={() => setAgain(true)}>是，再次返厂</button>
              <button type="button" className={`m-chip ${again === false ? 'on' : ''}`} onClick={() => setAgain(false)}>否，现场维修</button>
            </div>
          </Field>
        )}
        <button className="m-btn primary block" disabled={busy || !reason.trim() || (mode === 'DEPOT' && again === null)} onClick={() => void run('已重新打开', async () => { await http(`/repairs/${id}/reopen`, { method: 'POST', body: { reason, ...(mode === 'DEPOT' ? { back_to_factory: again } : {}) } }); setReopen(false); setReason(''); setAgain(null); })}>确认重新打开</button>
      </Sheet>
    </Page>
  );
}
