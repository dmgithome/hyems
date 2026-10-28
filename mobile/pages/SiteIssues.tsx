// 异常跟踪（S6 需求 9）：我负责的异常（来自巡查、养护、验收遗留、SPD 核查）；
// 关闭（验证结果 + 照片）、转维修工单、转交（接手人 + 原因）、调整期限（原因必填）。
import React, { useEffect, useState } from 'react';
import { SEVERITY_LABELS, type Severity } from '../../shared/domain/siteOps';
import { go, http, shortTime, shouldRenewRequestId, todayStr, uploadAttachment, useRequestId } from '../lib';
import { Card, Empty, Field, Page, PhotoThumbs, Sheet, UploadPhotos, UserSelect, VoiceTextarea, useApp } from '../ui';

const SEVERITY_TONE: Record<string, string> = { HIGH: 'bad', MEDIUM: 'warn', LOW: '' };
const SOURCE_LABEL: Record<string, string> = { INSPECTION: '巡查养护', ACCEPTANCE: '验收遗留', SPD_CHECK: 'SPD 核查', MANUAL: '手工登记' };
const STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  OPEN: { label: '处理中', tone: 'warn' }, DONE: { label: '已关闭', tone: 'ok' }, TO_REPAIR: { label: '已转维修', tone: '' }, CANCELLED: { label: '已取消', tone: '' },
};
const LOG_LABEL: Record<string, string> = { CREATE: '登记', CLOSE: '关闭', TO_REPAIR: '转维修工单', TRANSFER: '转交', ADJUST_DUE: '调整期限' };

type Op = 'close' | 'transfer' | 'due' | null;

export function SiteIssuesPage() {
  const { toast } = useApp();
  const [tab, setTab] = useState<'OPEN' | 'ALL'>('OPEN');
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [sel, setSel] = useState<any>(null);
  const [op, setOp] = useState<Op>(null);
  const [f, setF] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const load = async () => {
    try {
      setRows(await http<any[]>(`/site-issues?mine=1${tab === 'OPEN' ? '&status=OPEN' : ''}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    setRows(null);
    void load();
  }, [tab]);

  const start = (o: Op, init: any = {}) => {
    setF(init);
    reset();
    setOp(o);
  };
  const run = async (label: string, path: string, body: unknown, after?: (r: any) => void) => {
    setBusy(true);
    try {
      const r = await http<any>(`/site-issues/${sel.id}/${path}`, { method: 'POST', requestId, body });
      reset();
      toast(label);
      setOp(null);
      setSel(r.status === 'OPEN' ? r : null);
      await load();
      after?.(r);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const overdue = (rows ?? []).filter((i) => i.overdue).length;

  return (
    <Page title="我的异常跟踪">
      <div className="m-tabs">
        <button className={`m-tab ${tab === 'OPEN' ? 'on' : ''}`} onClick={() => setTab('OPEN')}>待处理</button>
        <button className={`m-tab ${tab === 'ALL' ? 'on' : ''}`} onClick={() => setTab('ALL')}>全部</button>
      </div>
      {error && <div className="m-banner bad">{error}</div>}
      {tab === 'OPEN' && overdue > 0 && <div className="m-banner bad">{overdue} 条已逾期，逾期 3 天会提醒运维负责人</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>{tab === 'OPEN' ? '没有待处理的异常' : '没有异常记录'}</Empty> : rows?.map((i) => (
        <Card key={i.id}>
          <div role="button" onClick={() => setSel(i)} style={{ cursor: 'pointer' }}>
            <div className="m-row between">
              <span className="m-strong">{i.issue_no}</span>
              <span className="m-row">
                <span className={`m-pill ${SEVERITY_TONE[i.severity] ?? ''}`}>{i.severity_label ?? SEVERITY_LABELS[i.severity as Severity]}</span>
                {i.status === 'OPEN' ? <span className={`m-pill ${i.overdue ? 'bad' : ''}`}>{i.overdue ? '已逾期' : `${shortTime(i.due_date)} 前`}</span> : <span className={`m-pill ${STATUS_LABEL[i.status]?.tone ?? ''}`}>{STATUS_LABEL[i.status]?.label ?? i.status}</span>}
              </span>
            </div>
            <div style={{ margin: '4px 0' }}>{i.description}</div>
            <div className="m-muted m-small">{[SOURCE_LABEL[i.source] ?? i.source, i.source_ref, i.terminal_customer_name, i.device_sn ? `${i.model_name ?? ''} ${i.device_sn}` : null].filter(Boolean).join(' · ')}</div>
            {i.workaround && <div className="m-muted m-small">临时措施：{i.workaround}</div>}
          </div>
        </Card>
      ))}

      <Sheet open={Boolean(sel) && !op} title={sel ? `${sel.issue_no} · ${sel.severity_label}` : ''} onClose={() => setSel(null)}>
        {sel && (
          <>
            <div>{sel.description}</div>
            <div className="m-muted m-small">责任人 {sel.owner_name} · 期限 {sel.due_date}{sel.adjust_reason ? `（${sel.adjust_reason}）` : ''}</div>
            {sel.verify_result && <div className="m-banner ok">验证结果：{sel.verify_result}</div>}
            <PhotoThumbs ids={sel.verify_photo_ids ?? []} />
            {sel.repair_ticket_id && <button className="m-btn block" onClick={() => go(`#/repair/${sel.repair_ticket_id}`)}>查看维修工单</button>}
            {sel.status === 'OPEN' && (
              <>
                <button className="m-btn primary block" onClick={() => start('close', { verify_result: '', photo_ids: [] })}>已处理，关闭</button>
                <div className="m-actions">
                  {sel.device_id && <button className="m-btn sm" disabled={busy} onClick={() => {
                    if (!window.confirm('转为维修工单？异常将标记为“已转维修”，后续在工单里处理。')) return;
                    void run('已转维修工单', 'to-repair', {}, (r) => r.repair_ticket_id && go(`#/repair/${r.repair_ticket_id}`));
                  }}>转维修工单</button>}
                  <button className="m-btn sm" onClick={() => start('transfer', { user: null, reason: '' })}>转交</button>
                  <button className="m-btn sm" onClick={() => start('due', { due_date: sel.due_date, reason: '' })}>延期</button>
                </div>
              </>
            )}
            {(sel.logs ?? []).length > 0 && (
              <div className="m-timeline">
                {[...sel.logs].reverse().map((l: any) => (
                  <div key={l.id} className={l.action === 'CLOSE' ? 'ok' : ''}>
                    <div>{LOG_LABEL[l.action] ?? l.action} · {l.operator}</div>
                    {l.comment && <div className="m-muted">{l.comment}</div>}
                    <div className="m-muted m-small">{shortTime(l.created_at)}</div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Sheet>

      <Sheet open={op === 'close'} title="关闭异常" onClose={() => setOp(null)}>
        <Field label="验证结果（必填）"><VoiceTextarea rows={3} value={f.verify_result ?? ''} onChange={(v) => setF({ ...f, verify_result: v })} placeholder="如何确认问题已解决" /></Field>
        <Field label="照片（可选）">
          <UploadPhotos ids={f.photo_ids ?? []} onChange={(ids) => setF((p: any) => ({ ...p, photo_ids: ids }))} upload={(file) => uploadAttachment('SITE_ISSUE', sel.id, 'SITE_PHOTO', file).then((a) => a.id)} max={4} />
        </Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.verify_result?.trim()) return toast('请填写验证结果');
          void run('异常已关闭', 'close', { verify_result: f.verify_result.trim(), photo_ids: f.photo_ids ?? [] });
        }}>确认关闭</button>
      </Sheet>

      <Sheet open={op === 'transfer'} title="转交异常" onClose={() => setOp(null)}>
        <Field label="接手人"><UserSelect value={f.user ?? null} onChange={(u) => setF({ ...f, user: u })} /></Field>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.user) return toast('请选择接手人');
          if (!f.reason?.trim()) return toast('请填写转交原因');
          void run(`已转交给 ${f.user.name}`, 'transfer', { to_user_id: f.user.id, reason: f.reason.trim() });
        }}>确认转交</button>
      </Sheet>

      <Sheet open={op === 'due'} title="调整期限" onClose={() => setOp(null)}>
        <Field label="新的期限"><input className="m-input" type="date" min={todayStr()} value={f.due_date ?? ''} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        <Field label="原因（必填）"><VoiceTextarea rows={2} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} placeholder="如：等厂家备件" /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!f.due_date) return toast('请选择新的期限');
          if (!f.reason?.trim()) return toast('请填写调整期限的原因');
          void run('已调整期限', 'adjust-due', { due_date: f.due_date, reason: f.reason.trim() });
        }}>确认</button>
      </Sheet>
    </Page>
  );
}
