// 合同：环节处理（审批 / 办理 / 自动）、合同详情（流程轴、款项、附件、催办、跟进）、我的合同、登记收款、记跟进
import React, { useEffect, useMemo, useState } from 'react';
import { Camera, Clock, Upload } from 'lucide-react';
import { back, go, hours, http, shortTime, todayStr, uploadAttachment, useDraft, useRequestId, yuan } from '../lib';
import { AttachmentList, Card, Empty, Field, Page, PhotoPicker, Sheet, SlaPill, UserSelect, VoiceTextarea, useApp } from '../ui';

type Kind = 'PURCHASE' | 'SALES';
const lower = (t: Kind) => t.toLowerCase();
const AUDIT_LABEL: Record<string, string> = { DRAFT: '草稿', PENDING_APPROVAL: '审批中', APPROVED: '已审核', REJECTED: '未通过', VOID: '已作废' };
const TERM_STATUS: Record<string, [string, string]> = {
  PENDING_TRIGGER: ['待触发', ''], NOT_DUE: ['未到期', ''], DUE_SOON: ['7 天内到期', 'warn'], OVERDUE: ['已逾期', 'bad'], PARTIAL: ['部分结清', 'warn'], SETTLED: ['已结清', 'ok'],
};
const OP_LABEL: Record<string, string> = {
  approve: '同意', return: '退回', reject: '不同意', comment: '评论', transfer: '转交', complete: '完成', manual_confirm: '手工确认完成', resubmit: '重新提交本环节',
};
const OP_PATH: Record<string, string> = { manual_confirm: 'manual-confirm', resubmit: 'resubmit-step' };

/** 通知里的 #/task/:id：找到合同后打开处理页 */
export function TaskPage({ taskId }: { taskId: number }) {
  const [ref, setRef] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any>(`/mobile/task-ref/${taskId}`).then(setRef).catch((e) => setError(e.message));
  }, [taskId]);
  if (error) return <Page title="待办"><div className="m-banner bad">{error}</div></Page>;
  if (!ref) return <Page title="待办"><Empty>加载中…</Empty></Page>;
  return <ContractPage type={ref.contract_type} id={ref.contract_id} focusTaskId={taskId} />;
}

export function ContractPage({ type, id, focusTaskId }: { type: Kind; id: number; focusTaskId?: number }) {
  const { can, toast } = useApp();
  const [summary, setSummary] = useState<any>(null);
  const [axis, setAxis] = useState<any>(null);
  const [error, setError] = useState('');
  const [op, setOp] = useState<{ task: any; op: string } | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = async () => {
    try {
      const [s, a] = await Promise.all([http<any>(`/mobile/contracts/${lower(type)}/${id}/summary`), http<any>(`/contracts/${lower(type)}/${id}/flow`)]);
      setSummary(s);
      setAxis(a);
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [type, id]);

  const myTasks: any[] = useMemo(() => {
    const list = axis?.my_tasks ?? [];
    return focusTaskId ? [...list].sort((a: any, b: any) => (a.id === focusTaskId ? -1 : b.id === focusTaskId ? 1 : 0)) : list;
  }, [axis, focusTaskId]);

  if (error) return <Page title="合同"><div className="m-banner bad">{error}</div></Page>;
  if (!summary || !axis) return <Page title="合同"><Empty>加载中…</Empty></Page>;
  const c = summary.contract;
  const current = axis.current_steps ?? [];
  // 本轮各环节的任务 + 之前轮次的任务；按处理时间倒序
  const history = [...(axis.steps ?? []).flatMap((st: any) => st.tasks ?? []), ...(axis.history ?? [])]
    .filter((t: any) => t.done_at && !['CANCELLED'].includes(t.status))
    .sort((a: any, b: any) => String(b.done_at).localeCompare(String(a.done_at)));

  const urge = async () => {
    try {
      await http(`/contracts/${lower(type)}/${id}/flow/urge`, { method: 'POST', body: {} });
      toast('已催办');
      await load();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const uploadToContract = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(files)) await uploadAttachment(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', id, 'OTHER', f);
      toast('已上传');
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Page title={c.contract_no}>
      <Card>
        <div className="m-row between">
          <div className="m-strong m-grow m-ellipsis">{c.title || c.partner_name}</div>
          <span className="m-pill">{AUDIT_LABEL[c.audit_status] ?? c.audit_status}</span>
        </div>
        <dl className="m-grid2 m-kv" style={{ marginTop: 8 }}>
          <div><dt>{type === 'PURCHASE' ? '供应商' : '客户'}</dt><dd>{c.partner_name || '—'}</dd></div>
          <div><dt>合同金额</dt><dd className="m-strong">{yuan(c.total_amount)}</dd></div>
          {c.terminal_customer_name && <div><dt>终端客户</dt><dd>{c.terminal_customer_name}</dd></div>}
          <div><dt>{type === 'PURCHASE' ? '已付' : '已收'}</dt><dd>{yuan(type === 'PURCHASE' ? c.paid_amount : c.received_amount)}</dd></div>
        </dl>
        {current.length > 0 && (
          <div className="m-stack" style={{ marginTop: 4 }}>
            {current.map((s: any, i: number) => (
              <div key={i} className="m-row between">
                <div className="m-grow">
                  <div>当前：{s.step_name} {s.urgent && <span className="m-pill bad">加急</span>}</div>
                  <div className="m-muted">{s.handlers.map((h: any) => h.name).join('、')} · 已停留 {hours(s.stay_work_hours)}{s.due_at ? ` · 截止 ${shortTime(s.due_at)}` : ''}</div>
                </div>
                <SlaPill sla={s.sla} />
              </div>
            ))}
          </div>
        )}
        <div className="m-actions" style={{ marginTop: 10 }}>
          {axis.actions?.can_urge && <button className="m-btn sm" onClick={() => void urge()}>催办</button>}
          <button className="m-btn sm" onClick={() => go(`#/followup?type=${type}&contract=${id}`)}>记跟进</button>
          {type === 'SALES' && c.audit_status === 'APPROVED' && can('finance.receipt.register') && <button className="m-btn sm" onClick={() => go(`#/receipt?contract=${id}`)}>登记收款</button>}
        </div>
      </Card>

      {myTasks.map((t) => (
        <Card key={t.id} title={<>待我处理：{t.step_name} <SlaPill sla={t.sla} /></>} className={t.id === focusTaskId ? 'focus' : ''}>
          {t.hint && <div className="m-banner ok">{t.hint}</div>}
          <div className="m-muted"><Clock size={13} style={{ verticalAlign: -2 }} /> 到达 {shortTime(t.arrived_at)}{t.due_at ? ` · 截止 ${shortTime(t.due_at)}` : ''}{t.principal_name ? ` · 代 ${t.principal_name} 处理` : ''}</div>
          {t.required_attachment_kind && (
            <RequiredUpload task={t} onDone={load} />
          )}
          <div className="m-actions" style={{ marginTop: 10 }}>
            {(t.ops as string[]).filter((o) => o !== 'comment' && o !== 'transfer').map((o) => (
              <button key={o} className={`m-btn ${o === 'approve' || o === 'complete' ? 'primary' : o === 'reject' ? 'danger' : ''}`} onClick={() => setOp({ task: t, op: o })}>{OP_LABEL[o] ?? o}</button>
            ))}
          </div>
          <div className="m-actions" style={{ marginTop: 8 }}>
            <button className="m-btn sm" onClick={() => setOp({ task: t, op: 'comment' })}>评论</button>
            <button className="m-btn sm" onClick={() => setOp({ task: t, op: 'transfer' })}>转交</button>
          </div>
        </Card>
      ))}

      <Card title="明细" count={`${summary.lines.length} 行`}>
        {summary.lines.slice(0, 6).map((l: any) => (
          <div key={l.id} className="m-row between" style={{ padding: '4px 0' }}>
            <span className="m-grow m-ellipsis">{l.product_name}</span>
            <span className="m-muted">×{l.quantity}{l.done ? `（已${type === 'PURCHASE' ? '到' : '发'} ${l.done}）` : ''}</span>
            <span style={{ minWidth: 80, textAlign: 'right' }}>{yuan(l.amount)}</span>
          </div>
        ))}
        {summary.lines.length > 6 && <div className="m-muted">还有 {summary.lines.length - 6} 行，请在电脑端查看</div>}
      </Card>

      {summary.terms?.has_terms && (
        <Card title="款项计划">
          {summary.terms.terms.map((t: any) => {
            const [label, tone] = TERM_STATUS[t.status] ?? [t.status, ''];
            return (
              <div key={t.id} className="m-row between" style={{ padding: '6px 0' }}>
                <div className="m-grow">
                  <div>{t.name} {yuan(t.amount)}</div>
                  <div className="m-muted">{t.plan_date ? `计划 ${t.plan_date}` : '待触发'} · 未结 {yuan(t.unsettled_amount)}</div>
                </div>
                <span className={`m-pill ${tone}`}>{label}</span>
              </div>
            );
          })}
        </Card>
      )}

      <Card title="附件" count={summary.attachments.length}>
        <AttachmentList items={summary.attachments} />
        <label className="m-btn block" style={{ marginTop: 8 }}>
          <Upload size={16} />{uploading ? '上传中…' : '拍照 / 上传附件'}
          <input type="file" accept="image/*,application/pdf" capture="environment" hidden multiple onChange={(e) => void uploadToContract(e.target.files)} />
        </label>
      </Card>

      <Card title="流程记录">
        {history.length === 0 ? <Empty>还没有处理记录</Empty> : (
          <div className="m-timeline">
            {history.map((t: any) => (
              <div key={t.id} className={['DONE', 'AUTO_PASSED', 'OFFLINE', 'MANUAL_CONFIRMED'].includes(t.status) ? 'ok' : ['REJECTED', 'RETURNED'].includes(t.status) ? 'bad' : ''}>
                <div>{t.step_name} · {t.handler_name} <span className="m-muted">{t.status_label}</span></div>
                {t.comment && <div className="m-muted">“{t.comment}”</div>}
                <div className="m-muted m-small">{shortTime(t.done_at || t.arrived_at)}</div>
                {t.attachments?.length > 0 && <AttachmentList items={t.attachments} />}
              </div>
            ))}
          </div>
        )}
      </Card>

      <TaskActionSheet op={op} onClose={() => setOp(null)} onDone={async () => { setOp(null); await load(); }} />
    </Page>
  );
}

function RequiredUpload({ task, onDone }: { task: any; onDone: () => Promise<void> }) {
  const { toast } = useApp();
  const has = task.attachments.some((a: any) => a.kind === task.required_attachment_kind);
  const [busy, setBusy] = useState(false);
  return (
    <div className="m-stack" style={{ marginTop: 8 }}>
      <div className={`m-banner ${has ? 'ok' : 'bad'}`}>必传附件：{has ? '已上传' : '未上传，完成前请拍照上传'}</div>
      <label className="m-btn">
        <Camera size={16} />{busy ? '上传中…' : '拍照上传'}
        <input type="file" accept="image/*,application/pdf" capture="environment" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          try {
            await uploadAttachment('FLOW_TASK', task.id, task.required_attachment_kind, f);
            toast('已上传');
            await onDone();
          } catch (err: any) {
            toast(err.message);
          } finally {
            setBusy(false);
          }
        }} />
      </label>
    </div>
  );
}

function TaskActionSheet({ op, onClose, onDone }: { op: { task: any; op: string } | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { toast } = useApp();
  const [comment, setComment] = useState('');
  const [to, setTo] = useState<string>('');
  const [user, setUser] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();
  useEffect(() => {
    setComment('');
    setUser(null);
    setTo(op?.task?.return_targets?.[0] ? String(op.task.return_targets[0].value) : '');
    reset();
  }, [op]);
  if (!op) return null;
  const { task } = op;
  const needComment = ['return', 'reject', 'comment'].includes(op.op);
  const needReason = op.op === 'manual_confirm' || op.op === 'transfer';

  const submit = async () => {
    if (needComment && !comment.trim()) return toast('请填写意见');
    if (needReason && !comment.trim()) return toast('请填写原因');
    if (op.op === 'transfer' && !user) return toast('请选择转交给谁');
    setBusy(true);
    try {
      const body: Record<string, unknown> =
        op.op === 'transfer' ? { to_user_id: user!.id, reason: comment.trim() }
          : op.op === 'manual_confirm' ? { reason: comment.trim() }
            : op.op === 'return' ? { comment: comment.trim(), to: /^\d+$/.test(to) ? Number(to) : to }
              : { comment: comment.trim() || null };
      await http(`/flow-tasks/${task.id}/${OP_PATH[op.op] ?? op.op}`, { method: 'POST', body, requestId });
      toast(`${OP_LABEL[op.op]}成功`);
      await onDone();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={`${OP_LABEL[op.op]} · ${task.step_name}`} onClose={onClose}>
      {op.op === 'return' && task.return_targets?.length > 0 && (
        <Field label="退回到">
          <select className="m-input" value={to} onChange={(e) => setTo(e.target.value)}>
            {task.return_targets.map((r: any) => <option key={String(r.value)} value={String(r.value)}>{r.label}</option>)}
          </select>
        </Field>
      )}
      {op.op === 'transfer' && <Field label="转交给"><UserSelect value={user} onChange={setUser} /></Field>}
      <Field label={needReason ? '原因' : needComment ? '意见（必填）' : '意见（可选）'}>
        <VoiceTextarea value={comment} onChange={setComment} placeholder={op.op === 'approve' ? '同意' : ''} />
      </Field>
      <button className={`m-btn block ${op.op === 'reject' ? 'danger' : 'primary'}`} disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : `确认${OP_LABEL[op.op]}`}</button>
    </Sheet>
  );
}

/** 我的合同：当前环节、处理人、停留、超时、进度、下一笔款项；默认超时最久在前 */
export function ContractsPage({ stuckOnly }: { stuckOnly: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [stuck, setStuck] = useState(stuckOnly);
  const [box, setBox] = useState<'mine' | 'handling'>('mine');
  useEffect(() => {
    setRows(null);
    http<any[]>(`/contract-tracking?box=${box}${stuck ? '&stuck=1' : ''}`).then(setRows).catch(() => setRows([]));
  }, [stuck, box]);
  return (
    <Page title="合同" backable={false}>
      <div className="m-tabs">
        <button className={`m-tab ${box === 'mine' ? 'on' : ''}`} onClick={() => setBox('mine')}>我的合同</button>
        <button className={`m-tab ${box === 'handling' ? 'on' : ''}`} onClick={() => setBox('handling')}>我在处理</button>
        <button className={`m-tab ${stuck ? 'on' : ''}`} onClick={() => setStuck(!stuck)}>只看卡住的</button>
      </div>
      <Card>
        {!rows ? <Empty>加载中…</Empty> : rows.length === 0 ? <Empty>没有合同</Empty> : (
          <div className="m-list">
            {rows.map((r) => {
              const s = r.current_steps?.[0];
              const pct = r.progress?.total ? Math.round((r.progress.done / r.progress.total) * 100) : 0;
              return (
                <a key={`${r.contract_type}-${r.contract_id}`} className="m-item" href={`#/contract/${r.contract_type}/${r.contract_id}`} style={{ display: 'block' }}>
                  <div className="m-row between">
                    <span className="m-strong m-ellipsis m-grow">{r.contract_no} {r.partner_name}</span>
                    {r.stuck && <span className="m-pill bad">卡住</span>}
                  </div>
                  <div className="m-muted m-ellipsis">
                    {s ? `${s.step_name} · ${s.handlers.map((h: any) => h.name).join('、') || '—'} · 停留 ${hours(s.stay_work_hours)}` : AUDIT_LABEL[r.audit_status] ?? r.audit_status}
                    {s?.sla === 'OVERDUE' ? ` · 超时 ${hours(s.overdue_work_hours)}` : ''}
                  </div>
                  <div className="m-row" style={{ marginTop: 6 }}>
                    <div className="m-progress m-grow"><div style={{ width: `${pct}%` }} /></div>
                    <span className="m-muted m-small">{r.progress?.done ?? 0}/{r.progress?.total ?? 0}</span>
                  </div>
                  {r.next_term && <div className="m-muted m-small">下一笔：{r.next_term.name} {yuan(r.next_term.unsettled_amount)}{r.next_term.plan_date ? ` · ${r.next_term.plan_date}` : ''}</div>}
                </a>
              );
            })}
          </div>
        )}
      </Card>
    </Page>
  );
}

/** 登记收款：选合同与款项、拍回单（草稿自动保存，提交不重复） */
export function ReceiptPage({ contractId }: { contractId: number | null }) {
  const { toast } = useApp();
  const [contracts, setContracts] = useState<any[]>([]);
  const [draft, setDraft, clearDraft] = useDraft('receipt', { contract_id: contractId ?? 0, term_id: 0, amount: '', receipt_date: todayStr(), receipt_method: '银行转账', remarks: '' });
  const [terms, setTerms] = useState<any[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    http<any[]>('/sales-contracts').then((rows) => setContracts(rows.filter((c) => c.audit_status === 'APPROVED'))).catch(() => setContracts([]));
  }, []);
  useEffect(() => {
    if (contractId) setDraft((d) => ({ ...d, contract_id: contractId }));
  }, [contractId]);
  useEffect(() => {
    setTerms([]);
    if (!draft.contract_id) return;
    http<any>(`/contracts/sales/${draft.contract_id}/payment-terms`).then((v) => setTerms(v.terms.filter((t: any) => t.unsettled_amount > 0))).catch(() => setTerms([]));
  }, [draft.contract_id]);
  const contract = contracts.find((c) => c.id === Number(draft.contract_id));

  const submit = async () => {
    if (!draft.contract_id) return toast('请选择合同');
    if (!(Number(draft.amount) > 0)) return toast('请填写金额');
    setBusy(true);
    try {
      const r = await http<any>(`/sales-contracts/${draft.contract_id}/receipts`, {
        method: 'POST', requestId,
        body: { amount: Number(draft.amount), receipt_date: draft.receipt_date, receipt_method: draft.receipt_method, remarks: draft.remarks || undefined, term_id: draft.term_id || undefined },
      });
      for (const f of photos) await uploadAttachment('RECEIPT_RECORD', Number(r.id), 'PAYMENT_VOUCHER', f).catch(() => undefined);
      clearDraft();
      reset();
      toast(r.confirm_status === 'PENDING' ? '已登记，待财务确认到账' : '收款已登记');
      go(`#/contract/SALES/${draft.contract_id}`);
    } catch (e: any) {
      toast(`${e.message}（内容已保留，可重试）`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="登记收款" actions={<button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '确认登记'}</button>}>
      <Card>
        <div className="m-stack">
          <Field label="合同">
            <select className="m-input" value={draft.contract_id || ''} onChange={(e) => setDraft({ ...draft, contract_id: Number(e.target.value), term_id: 0 })}>
              <option value="">请选择</option>
              {contracts.map((c) => <option key={c.id} value={c.id}>{c.contract_no} {c.terminal_customer_name || c.sign_company_name}</option>)}
            </select>
          </Field>
          {contract && <div className="m-muted">合同 {yuan(contract.total_amount)} · 已收 {yuan(contract.received_amount)}</div>}
          {terms.length > 0 && (
            <Field label="对应款项">
              <select className="m-input" value={draft.term_id || ''} onChange={(e) => setDraft({ ...draft, term_id: Number(e.target.value) })}>
                <option value="">不指定（按顺序分摊）</option>
                {terms.map((t) => <option key={t.id} value={t.id}>{t.name} · 未收 {yuan(t.unsettled_amount)}</option>)}
              </select>
            </Field>
          )}
          <Field label="金额"><input className="m-input" inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} placeholder="0.00" /></Field>
          <div className="m-grid2">
            <Field label="到账日期"><input className="m-input" type="date" value={draft.receipt_date} onChange={(e) => setDraft({ ...draft, receipt_date: e.target.value })} /></Field>
            <Field label="方式">
              <select className="m-input" value={draft.receipt_method} onChange={(e) => setDraft({ ...draft, receipt_method: e.target.value })}>
                {['银行转账', '承兑汇票', '支票', '现金'].map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
          </div>
          <Field label="回单照片"><PhotoPicker files={photos} onChange={setPhotos} /></Field>
          <Field label="备注"><input className="m-input" value={draft.remarks} onChange={(e) => setDraft({ ...draft, remarks: e.target.value })} /></Field>
        </div>
      </Card>
    </Page>
  );
}

/** 记跟进：选合同、说一句（可语音）、设下次提醒时间 */
export function FollowupPage({ type, contractId }: { type: string | null; contractId: number | null }) {
  const { toast } = useApp();
  const [rows, setRows] = useState<any[]>([]);
  const [draft, setDraft, clearDraft] = useDraft('followup', { key: type && contractId ? `${type}:${contractId}` : '', content: '', next_action_at: '' });
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();
  useEffect(() => {
    http<any[]>('/contract-tracking?box=mine').then(setRows).catch(() => setRows([]));
  }, []);
  useEffect(() => {
    if (type && contractId) setDraft((d) => ({ ...d, key: `${type}:${contractId}` }));
  }, [type, contractId]);

  const submit = async () => {
    const [t, id] = String(draft.key).split(':');
    if (!t || !id) return toast('请选择合同');
    if (!draft.content.trim()) return toast('请填写跟进内容');
    setBusy(true);
    try {
      await http(`/contracts/${t.toLowerCase()}/${id}/followups`, {
        method: 'POST', requestId,
        body: { content: draft.content.trim(), next_action_at: draft.next_action_at ? new Date(draft.next_action_at).toISOString() : null },
      });
      clearDraft();
      reset();
      toast('已记录');
      back();
    } catch (e: any) {
      toast(`${e.message}（内容已保留，可重试）`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="记跟进" actions={<button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '保存'}</button>}>
      <Card>
        <div className="m-stack">
          <Field label="合同">
            <select className="m-input" value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })}>
              <option value="">请选择</option>
              {type && contractId && !rows.some((r) => `${r.contract_type}:${r.contract_id}` === `${type}:${contractId}`) && <option value={`${type}:${contractId}`}>当前合同</option>}
              {rows.map((r) => <option key={`${r.contract_type}:${r.contract_id}`} value={`${r.contract_type}:${r.contract_id}`}>{r.contract_no} {r.partner_name}</option>)}
            </select>
          </Field>
          <Field label="跟进内容"><VoiceTextarea value={draft.content} onChange={(v) => setDraft({ ...draft, content: v })} placeholder="如：已和客户确认下周三到货" /></Field>
          <Field label="下次提醒（可选）"><input className="m-input" type="datetime-local" value={draft.next_action_at} onChange={(e) => setDraft({ ...draft, next_action_at: e.target.value })} /></Field>
        </div>
      </Card>
    </Page>
  );
}
