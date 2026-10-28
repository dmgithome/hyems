// 确认环节（报废、让步接收、盘点差异）：我的确认待办 / 已办；处理页显示单据摘要、环节进度、记录，
// 可同意（意见可选）、退回、不同意（意见必填）、转交（选人 + 原因）。
import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { CONFIRM_STATUS_LABELS, type ConfirmStatus } from '../../shared/domain/confirmFlow';
import { DIFF_TYPE_LABELS, type StocktakeDiffType } from '../../shared/domain/stocktake';
import { SCRAP_REASON_LABELS, type ScrapReason } from '../../shared/domain/inventory';
import { go, http, shortTime, shouldRenewRequestId, useRequestId, yuan } from '../lib';
import { Card, Empty, Field, Item, Page, Sheet, UserSelect, VoiceTextarea, useApp } from '../ui';

const LOG_LABEL: Record<string, string> = {
  SUBMIT: '提交', APPROVE: '同意', APPROVED: '全部通过', RETURN: '退回', REJECT: '不同意', TRANSFER: '转交', FORWARD: '超时转交',
  WITHDRAW: '撤回', CANCEL: '取消', AUTO_PASS: '自动通过', NO_HANDLER: '找不到处理人', INTERVENE_SKIP: '管理员跳过', INTERVENE_REASSIGN: '管理员改派',
};
const TASK_STATUS: Record<string, string> = {
  PENDING: '待处理', DONE: '已同意', AUTO_PASSED: '自动通过', RETURNED: '已退回', REJECTED: '不同意', TRANSFERRED: '已转交', CANCELLED: '已取消', SKIPPED: '已跳过',
};
const OP_LABEL: Record<string, string> = { approve: '同意', return: '退回', reject: '不同意', transfer: '转交' };
const sla = (due?: string | null) => (due && new Date(due).getTime() < Date.now() ? <span className="m-pill bad">已超时</span> : null);

export function ConfirmListPage() {
  const [box, setBox] = useState<'pending' | 'done'>('pending');
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setRows(null);
    http<any[]>(`/confirm-tasks${box === 'done' ? '?box=done' : ''}`).then(setRows).catch((e) => setError(e.message));
  }, [box]);
  return (
    <Page title="我的确认">
      <div className="m-tabs">
        <button className={`m-tab ${box === 'pending' ? 'on' : ''}`} onClick={() => setBox('pending')}>待处理</button>
        <button className={`m-tab ${box === 'done' ? 'on' : ''}`} onClick={() => setBox('done')}>已处理</button>
      </div>
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>{box === 'pending' ? '没有待你确认的' : '还没有处理记录'}</Empty> : rows && (
        <Card>
          <div className="m-list">
            {rows.map((t) => (
              <Item
                key={t.id}
                href={`#/confirm/${t.id}`}
                title={`${t.biz_label} · ${t.step_name}`}
                sub={`${t.title ?? t.biz_no ?? ''} · ${t.submitter_name ?? ''}${box === 'pending' ? ` · 到达 ${shortTime(t.arrived_at)}` : ` · ${TASK_STATUS[t.status] ?? t.status} ${shortTime(t.done_at)}`}`}
                right={box === 'pending' ? sla(t.due_at) : undefined}
              />
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}

export function ConfirmTaskPage({ id }: { id: number }) {
  const { me } = useApp();
  const [data, setData] = useState<any>(null);
  const [biz, setBiz] = useState<any>(null);
  const [error, setError] = useState('');
  const [op, setOp] = useState<string | null>(null);

  const load = async () => {
    try {
      const d = await http<any>(`/confirm-tasks/${id}`);
      setData(d);
      const { biz_type, biz_id } = d.task;
      // 单据摘要：拿不到（没有权限等）就只显示标题
      if (biz_type === 'SCRAP') setBiz(await http<any>(`/scrap-orders/${biz_id}`).catch(() => null));
      else if (biz_type === 'STOCKTAKE') setBiz(await http<any>(`/stocktakes/${biz_id}/diffs`).catch(() => null));
      else if (biz_type === 'CONCESSION') setBiz(await http<any[]>('/inspections?status=FAIL').then((rows) => rows.find((r) => r.id === biz_id) ?? null).catch(() => null));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <Page title="确认"><div className="m-banner bad">{error}</div></Page>;
  if (!data) return <Page title="确认"><Empty>加载中…</Empty></Page>;
  const { task, flow, biz_label } = data;
  const tasks: any[] = flow?.tasks ?? [];
  // 当前待我处理的：优先打开的这条，否则同一单据里转回给我的
  const mine = tasks.find((t) => t.id === task.id && t.mine) ?? tasks.find((t) => t.mine) ?? null;
  const round = tasks.filter((t) => t.round_no === flow?.round_no);

  return (
    <Page
      title={`${biz_label}确认`}
      actions={mine ? (
        <div className="m-actions" style={{ width: '100%' }}>
          <button className="m-btn" onClick={() => setOp('transfer')}>转交</button>
          <button className="m-btn" onClick={() => setOp('return')}>退回</button>
          <button className="m-btn danger" onClick={() => setOp('reject')}>不同意</button>
          <button className="m-btn primary" onClick={() => setOp('approve')}>同意</button>
        </div>
      ) : undefined}
    >
      <Card>
        <div className="m-row between">
          <div className="m-strong m-grow">{flow?.title ?? task.step_name}</div>
          <span className={`m-pill ${flow?.status === 'APPROVED' ? 'ok' : flow?.status === 'RUNNING' ? 'warn' : 'bad'}`}>{CONFIRM_STATUS_LABELS[flow?.status as ConfirmStatus] ?? flow?.status}</span>
        </div>
        <div className="m-muted">{biz_label}{flow?.biz_no ? ` · ${flow.biz_no}` : ''} · {flow?.submitter_name} 提交{flow?.amount != null ? ` · 金额 ${yuan(flow.amount)}` : ''}</div>
        {mine && (
          <div className="m-muted m-small"><Clock size={13} style={{ verticalAlign: -2 }} /> 待你处理「{mine.step_name}」· 到达 {shortTime(mine.arrived_at)}{mine.due_at ? ` · 截止 ${shortTime(mine.due_at)}` : ''}{mine.principal_name ? ` · 代 ${mine.principal_name} 处理` : ''} {sla(mine.due_at)}</div>
        )}
      </Card>
      {!mine && <div className="m-banner info">这条待办{TASK_STATUS[task.status] ? `${TASK_STATUS[task.status]}` : '已处理'}，无需操作。</div>}

      <BizSummary type={task.biz_type} bizId={task.biz_id} biz={biz} />

      {flow?.steps?.length > 0 && (
        <Card title="确认环节">
          <div className="m-timeline">
            {flow.steps.map((s: any) => {
              const ts = round.filter((t) => t.step_seq === s.seq);
              const done = ts.find((t) => ['DONE', 'AUTO_PASSED', 'SKIPPED'].includes(t.status));
              const pending = ts.filter((t) => t.status === 'PENDING');
              const bad = ts.find((t) => ['RETURNED', 'REJECTED'].includes(t.status));
              const cls = done ? 'ok' : bad ? 'bad' : pending.length ? 'now' : '';
              return (
                <div key={s.seq} className={cls}>
                  <div>{s.name} <span className="m-muted">{done ? `${done.handler_name} ${TASK_STATUS[done.status]}` : bad ? `${bad.handler_name} ${TASK_STATUS[bad.status]}` : pending.length ? `${pending.map((t) => t.handler_name).join('、')} 处理中` : '等待'}</span></div>
                  {(done ?? bad)?.comment && <div className="m-muted">“{(done ?? bad).comment}”</div>}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {flow?.logs?.length > 0 && (
        <Card title="记录">
          <div className="m-timeline">
            {[...flow.logs].reverse().map((l: any) => (
              <div key={l.id} className={['APPROVE', 'APPROVED', 'AUTO_PASS'].includes(l.action) ? 'ok' : ['RETURN', 'REJECT', 'CANCEL'].includes(l.action) ? 'bad' : ''}>
                <div>{LOG_LABEL[l.action] ?? l.action} · {l.operator}</div>
                {l.comment && <div className="m-muted">{l.comment}</div>}
                <div className="m-muted m-small">{shortTime(l.created_at)}{l.source === 'MOBILE' ? ' · 手机' : ''}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <ActionSheet taskId={mine?.id ?? task.id} op={op} onClose={() => setOp(null)} onDone={async () => { setOp(null); await load(); }} myId={me.id} />
    </Page>
  );
}

/** 单据摘要：报废明细、盘点差异、让步接收的不合格记录 */
function BizSummary({ type, bizId, biz }: { type: string; bizId: number; biz: any }) {
  if (!biz) return null;
  if (type === 'SCRAP') {
    return (
      <Card title={`报废单 ${biz.scrap_no ?? ''}`}>
        <dl className="m-kv">
          <dt>原因</dt><dd>{SCRAP_REASON_LABELS[biz.reason_code as ScrapReason] ?? biz.reason_code}</dd>
          <dt>鉴定意见</dt><dd>{biz.opinion}</dd>
          <dt>含数据部件</dt><dd>{biz.data_cleared ? '已清除' : '未声明清除'}</dd>
          {biz.total_amount != null && <><dt>金额</dt><dd>{yuan(biz.total_amount)}</dd></>}
        </dl>
        <div className="m-list m-scan-list">
          {(biz.lines ?? []).map((l: any) => (
            <div key={l.id} className="m-item">
              <div className="m-grow">
                <div className={l.serial_number ? 'm-mono' : ''}>{l.serial_number ?? `${l.model_name} × ${l.quantity}`}</div>
                <div className="m-muted m-small">{l.serial_number ? `${l.model_name} · ` : ''}{l.warehouse_name}</div>
              </div>
              {l.amount != null && <span className="m-muted">{yuan(l.amount)}</span>}
            </div>
          ))}
        </div>
      </Card>
    );
  }
  if (type === 'STOCKTAKE') {
    const open = (biz.diffs ?? []).filter((d: any) => !d.auto_resolved);
    return (
      <Card title="盘点差异" count={`${open.length} 条`}>
        <div className="m-list m-scan-list">
          {open.slice(0, 30).map((d: any) => (
            <div key={d.id} className="m-item">
              <div className="m-grow">
                <div className={d.serial_number ? 'm-mono' : ''}>{d.serial_number ?? d.model_name ?? '—'}</div>
                <div className="m-muted m-small">
                  {d.serial_number && d.model_name ? `${d.model_name} · ` : ''}账存 {d.book_quantity} · 实盘 {d.count_quantity}
                  {d.action ? ` · ${biz.action_labels?.[d.action] ?? d.action}` : ''}{d.note ? ` · ${d.note}` : ''}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span className={`m-pill ${d.diff_type === 'LOSS' ? 'bad' : 'warn'}`}>{DIFF_TYPE_LABELS[d.diff_type as StocktakeDiffType] ?? d.diff_type}</span>
                {d.amount != null && <div className="m-muted m-small">{yuan(d.amount)}</div>}
              </div>
            </div>
          ))}
        </div>
        {open.length > 30 && <div className="m-muted m-small">还有 {open.length - 30} 条，请在电脑端查看</div>}
        <button className="m-btn sm" style={{ marginTop: 8 }} onClick={() => go(`#/stocktake/${bizId}`)}>查看盘点单</button>
      </Card>
    );
  }
  if (type === 'CONCESSION') {
    return (
      <Card title="让步接收">
        <dl className="m-kv">
          <dt>物料</dt><dd>{biz.serial_number ? <span className="m-mono">{biz.serial_number}</span> : `${biz.model_name} × ${biz.quantity}`}{biz.serial_number ? ` · ${biz.model_name}` : ''}</dd>
          <dt>采购合同</dt><dd>{biz.contract_no ?? '—'} {biz.supplier_name ?? ''}</dd>
          <dt>不合格原因</dt><dd>{biz.reason ?? '—'}</dd>
        </dl>
      </Card>
    );
  }
  return null;
}

function ActionSheet({ taskId, op, onClose, onDone, myId }: { taskId: number; op: string | null; onClose: () => void; onDone: () => Promise<void>; myId: number }) {
  const { toast } = useApp();
  const [comment, setComment] = useState('');
  const [user, setUser] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();
  useEffect(() => {
    setComment('');
    setUser(null);
    reset();
  }, [op]);
  if (!op) return null;

  const submit = async () => {
    if ((op === 'return' || op === 'reject') && !comment.trim()) return toast('请填写意见');
    if (op === 'transfer') {
      if (!user) return toast('请选择转交给谁');
      if (user.id === myId) return toast('不能转交给自己');
      if (!comment.trim()) return toast('请填写转交原因');
    }
    setBusy(true);
    try {
      const body = op === 'transfer' ? { to_user_id: user!.id, reason: comment.trim() } : { comment: comment.trim() || null };
      await http(`/confirm-tasks/${taskId}/${op}`, { method: 'POST', body, requestId });
      toast(`${OP_LABEL[op]}成功`);
      await onDone();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={OP_LABEL[op]} onClose={onClose}>
      {op === 'transfer' && <Field label="转交给"><UserSelect value={user} onChange={setUser} /></Field>}
      <Field label={op === 'approve' ? '意见（可选）' : op === 'transfer' ? '原因（必填）' : '意见（必填）'}>
        <VoiceTextarea rows={2} value={comment} onChange={setComment} placeholder={op === 'return' ? '退回给提交人修改，写清要改什么' : op === 'reject' ? '不同意的理由' : ''} />
      </Field>
      <button className={`m-btn block ${op === 'reject' ? 'danger' : 'primary'}`} disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : `确认${OP_LABEL[op]}`}</button>
    </Sheet>
  );
}
