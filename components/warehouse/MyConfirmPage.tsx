import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeftRight, CheckCircle2, ExternalLink, RotateCcw, XCircle } from 'lucide-react';
import { api } from '../../services/api';
import { useFocusTarget } from '../../store/navFocus';
import { useCan, useCanViewAmounts, useStore } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { DIFF_ACTION_LABELS, DIFF_REASON_LABELS, STOCKTAKE_STATUS_LABELS } from '../../shared/domain/stocktake';
import { SCRAP_REASON_LABELS, SCRAP_STATUS_LABELS } from '../../shared/domain/inventory';
import type { ConfirmTaskDetail, InspectionLine, MyConfirmTask, ScrapOrder, StocktakeDetail, StocktakeDiffsView } from '../../types';
import {
  ConfirmProgress, EmptyRow, FilterChips, PageHeader, Pill, errMsg, fmtAmount, fmtQty, fmtTime, statusTone,
} from './common';

// --------------------------------------------
// 我的确认（S5 需求 14）：报废、让步接收、盘点差异的确认待办与已办
// 同意（意见可选）、退回 / 不同意（意见必填）、转交（原因必填）；手机端也可处理
// --------------------------------------------

const BIZ_TAB: Record<string, { tab: string; label: string }> = {
  SCRAP: { tab: 'scraps', label: '报废' },
  CONCESSION: { tab: 'inspections', label: '到货验收' },
  STOCKTAKE: { tab: 'stocktakes', label: '盘点' },
};

const isOverdue = (due?: string | null) => Boolean(due && new Date(due).getTime() < Date.now());

export const MyConfirmPage: React.FC<{ onNavigate?: (tab: string) => void }> = ({ onNavigate }) => {
  const [box, setBox] = useState<'pending' | 'done'>('pending');
  const [rows, setRows] = useState<MyConfirmTask[]>([]);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<number | null>(null);
  useFocusTarget('my-confirms', (t) => { if (t.id) setOpenId(t.id); });
  const canViewAmounts = useCanViewAmounts();
  const version = useStore((s) => s.refreshVersions.confirm);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.getConfirmTasks(box);
      setRows(list);
      if (box === 'pending') setPendingCount(list.length);
    } catch (e) {
      toast.error(errMsg(e, '加载确认待办失败'));
    } finally {
      setLoading(false);
    }
  }, [box]);

  useEffect(() => {
    void load();
  }, [load, version]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="confirmations"
        title="我的确认"
        subtitle="报废、让步接收、盘点差异需要你确认的事项。同意可不填意见；退回、不同意须写明原因；不方便处理时可转交他人。手机端「消息 / 待办」也能处理。"
      />
      <FilterChips
        value={box}
        onChange={setBox}
        options={[
          { value: 'pending', label: '待处理', count: pendingCount ?? undefined },
          { value: 'done', label: '我已处理' },
        ]}
      />
      <div className="ew-card overflow-hidden p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="px-4 py-3 text-left">类型</th>
              <th className="px-4 py-3 text-left">单号 / 事项</th>
              <th className="px-4 py-3 text-left">环节</th>
              <th className="px-4 py-3 text-left">发起人</th>
              {canViewAmounts && <th className="px-4 py-3 text-right">金额</th>}
              <th className="px-4 py-3 text-left">{box === 'pending' ? '到达 / 时限' : '处理时间'}</th>
              {box === 'done' && <th className="px-4 py-3 text-left">结果</th>}
              <th className="px-4 py-3 text-left">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={canViewAmounts ? 8 : 7} loading={loading} text={box === 'pending' ? '没有待处理的确认' : '暂无记录'} />
            ) : (
              rows.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3"><Pill tone="info">{t.biz_label}</Pill></td>
                  <td className="px-4 py-3">
                    <div className="font-mono text-xs" style={{ color: 'var(--ew-text-secondary)' }}>{t.biz_no || `#${t.biz_id}`}</div>
                    <div style={{ color: 'var(--ew-text-primary)' }}>{t.title}</div>
                  </td>
                  <td className="px-4 py-3">
                    {t.step_name}
                    {t.principal_id ? <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>代理他人处理</div> : null}
                  </td>
                  <td className="px-4 py-3">{t.submitter_name}</td>
                  {canViewAmounts && <td className="px-4 py-3 text-right font-mono">{t.amount != null ? fmtAmount(t.amount) : '—'}</td>}
                  <td className="px-4 py-3 text-xs">
                    {box === 'pending' ? (
                      <>
                        <div>{fmtTime(t.arrived_at)}</div>
                        {t.due_at && (
                          <div style={{ color: isOverdue(t.due_at) ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>
                            {isOverdue(t.due_at) ? '已超时 · ' : '时限 '}{fmtTime(t.due_at)}
                          </div>
                        )}
                      </>
                    ) : (
                      fmtTime(t.done_at)
                    )}
                  </td>
                  {box === 'done' && (
                    <td className="px-4 py-3">
                      <Pill tone={t.status === 'DONE' ? 'success' : t.status === 'REJECTED' ? 'danger' : 'warning'}>
                        {{ DONE: '同意', RETURNED: '退回', REJECTED: '不同意', TRANSFERRED: '已转交', SKIPPED: '已跳过' }[t.status] ?? t.status}
                      </Pill>
                      {t.comment && <div className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{t.comment}</div>}
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <button type="button" className={box === 'pending' ? 'ew-btn-primary ew-btn-sm text-xs' : 'ew-btn-outline ew-btn-sm text-xs'} onClick={() => setOpenId(t.id)}>
                      {box === 'pending' ? '处理' : '查看'}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {openId != null && (
        <ConfirmTaskModal
          taskId={openId}
          onClose={() => setOpenId(null)}
          onDone={() => { setOpenId(null); void load(); }}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};

// --------------------------------------------
// 处理弹窗：单据摘要 + 确认进度 + 操作
// --------------------------------------------

type Action = 'approve' | 'return' | 'reject' | 'transfer';

const ConfirmTaskModal: React.FC<{ taskId: number; onClose: () => void; onDone: () => void; onNavigate?: (tab: string) => void }> = ({ taskId, onClose, onDone, onNavigate }) => {
  const [detail, setDetail] = useState<ConfirmTaskDetail | null>(null);
  const [action, setAction] = useState<Action>('approve');
  const [comment, setComment] = useState('');
  const [toUser, setToUser] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.getConfirmTask(taskId)
      .then(setDetail)
      .catch((e) => {
        toast.error(errMsg(e, '加载待办失败'));
        onClose();
      });
  }, [taskId]);

  useEffect(() => {
    load();
  }, [load]);

  const flow = detail?.flow ?? null;
  const myTask = flow?.tasks.find((t) => t.id === taskId);
  const canAct = Boolean(myTask?.mine && flow?.status === 'RUNNING');

  const submit = async () => {
    if (!detail) return;
    if ((action === 'return' || action === 'reject') && !comment.trim()) return toast.error(action === 'return' ? '请填写退回原因' : '请填写不同意的原因');
    if (action === 'transfer') {
      if (!toUser) return toast.error('请选择接手人');
      if (!comment.trim()) return toast.error('请填写转交原因');
    }
    setBusy(true);
    try {
      if (action === 'transfer') await api.transferConfirmTask(taskId, toUser!, comment.trim());
      else await api.confirmTaskAction(taskId, action, comment.trim() || undefined);
      toast.success({ approve: '已同意', return: '已退回', reject: '已提交不同意', transfer: '已转交' }[action]);
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const target = detail ? BIZ_TAB[detail.task.biz_type] : null;

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title={detail ? `${detail.biz_label}确认 · ${flow?.biz_no ?? `#${detail.task.biz_id}`}` : '确认'}
      footer={
        canAct ? (
          <>
            <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
            <button type="button" className={action === 'approve' || action === 'transfer' ? 'ew-btn-primary' : 'ew-btn-danger'} onClick={() => void submit()} disabled={busy}>
              {busy ? '提交中…' : { approve: '同意', return: '退回', reject: '不同意', transfer: '转交' }[action]}
            </button>
          </>
        ) : (
          <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
        )
      }
    >
      {!detail ? (
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{flow?.title}</span>
            <span style={{ color: 'var(--ew-text-muted)' }}>当前环节：{detail.task.step_name}</span>
            {target && onNavigate && (
              <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => onNavigate(target.tab)}>
                <ExternalLink size={13} />打开{target.label}页面
              </button>
            )}
          </div>

          <BizSummary bizType={detail.task.biz_type} bizId={detail.task.biz_id} />
          <ConfirmProgress flow={flow} onChanged={() => { load(); onDone(); }} />

          {canAct ? (
            <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
              <div className="flex flex-wrap gap-2">
                {([
                  ['approve', '同意', CheckCircle2],
                  ['return', '退回', RotateCcw],
                  ['reject', '不同意', XCircle],
                  ['transfer', '转交', ArrowLeftRight],
                ] as Array<[Action, string, typeof CheckCircle2]>).map(([a, label, Icon]) => (
                  <button key={a} type="button" className={`ew-chip ${action === a ? 'ew-chip-active' : ''}`} onClick={() => setAction(a)}>
                    <Icon size={14} className="mr-1 inline" />{label}
                  </button>
                ))}
              </div>
              <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                {action === 'approve' && '同意后进入下一环节；最后一个环节同意后单据生效（报废可出库、让步接收转入合格仓库、盘点生成调整单）。'}
                {action === 'return' && '退回给发起人修改后重新提交。'}
                {action === 'reject' && (detail.task.biz_type === 'STOCKTAKE' ? '不同意后盘点单作废，不产生任何调整。' : '不同意后本次申请结束。')}
                {action === 'transfer' && '转交后由接手人在原时限内处理。'}
              </div>
              {action === 'transfer' && (
                <label className="ew-field">
                  <span>接手人 <span className="text-[var(--ew-error)]">*</span></span>
                  <UserPicker value={toUser} onChange={setToUser} excludeIds={myTask ? [myTask.handler_id] : []} />
                </label>
              )}
              <label className="ew-field">
                <span>
                  {action === 'transfer' ? '转交原因' : '意见'}
                  {action !== 'approve' && <span className="text-[var(--ew-error)]"> *</span>}
                </span>
                <textarea className="ew-input ew-textarea" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={action === 'approve' ? '可不填' : '请写明原因'} />
              </label>
            </div>
          ) : (
            <div className="ew-banner ew-banner-warning text-sm">
              {flow?.status === 'RUNNING' ? '该待办已处理或已转交给他人。' : '确认已结束，仅供查看。'}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

// --------------------------------------------
// 单据摘要
// --------------------------------------------

const BizSummary: React.FC<{ bizType: string; bizId: number }> = ({ bizType, bizId }) => {
  if (bizType === 'SCRAP') return <ScrapSummary id={bizId} />;
  if (bizType === 'STOCKTAKE') return <StocktakeSummary id={bizId} />;
  if (bizType === 'CONCESSION') return <ConcessionSummary lineId={bizId} />;
  return null;
};

const SummaryBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="space-y-2 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>{children}</div>
);

const KV: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div><span style={{ color: 'var(--ew-text-muted)' }}>{label}：</span><span style={{ color: 'var(--ew-text-primary)' }}>{children}</span></div>
);

const ScrapSummary: React.FC<{ id: number }> = ({ id }) => {
  const [s, setS] = useState<ScrapOrder | null>(null);
  useEffect(() => {
    api.getScrapOrder(id).then(setS).catch(() => setS(null));
  }, [id]);
  if (!s) return null;
  return (
    <SummaryBox>
      <div className="grid gap-1 sm:grid-cols-2">
        <KV label="报废单号">{s.scrap_no}</KV>
        <KV label="状态"><Pill tone={statusTone(s.status)}>{SCRAP_STATUS_LABELS[s.status] ?? s.status}</Pill></KV>
        <KV label="原因">{SCRAP_REASON_LABELS[s.reason_code] ?? s.reason_code}</KV>
        <KV label="含数据部件已清除">{s.data_cleared ? '是' : '否'}</KV>
        <KV label="申请人">{s.created_by_name} · {fmtTime(s.created_at)}</KV>
        {s.total_amount != null && <KV label="账面金额">{fmtAmount(s.total_amount)}</KV>}
      </div>
      <KV label="鉴定意见">{s.opinion}</KV>
      <table className="ew-table w-full text-xs">
        <thead>
          <tr>
            <th className="text-left">物料</th>
            <th className="text-left">序列号</th>
            <th className="text-right">数量</th>
            <th className="text-left">所在仓库</th>
            {s.total_amount != null && <th className="text-right">金额</th>}
          </tr>
        </thead>
        <tbody>
          {s.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.model_name}</td>
              <td className="font-mono">{l.serial_number || '—'}</td>
              <td className="text-right">{fmtQty(l.quantity)}</td>
              <td>{l.warehouse_name || '—'}</td>
              {s.total_amount != null && <td className="text-right">{fmtAmount(l.amount)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </SummaryBox>
  );
};

const StocktakeSummary: React.FC<{ id: number }> = ({ id }) => {
  const [st, setSt] = useState<StocktakeDetail | null>(null);
  const [diffs, setDiffs] = useState<StocktakeDiffsView | null>(null);
  useEffect(() => {
    api.getStocktake(id).then(setSt).catch(() => setSt(null));
    api.getStocktakeDiffs(id).then(setDiffs).catch(() => setDiffs(null));
  }, [id]);
  if (!st) return null;
  const open = (diffs?.diffs ?? []).filter((d) => !d.auto_resolved);
  const effective = open.filter((d) => d.action === 'ADJUST' || d.action === 'SCRAP');
  return (
    <SummaryBox>
      <div className="grid gap-1 sm:grid-cols-2">
        <KV label="盘点单">{st.stocktake_no}</KV>
        <KV label="状态"><Pill tone={statusTone(st.status)}>{STOCKTAKE_STATUS_LABELS[st.status] ?? st.status}</Pill></KV>
        <KV label="仓库">{st.warehouse_names.join('、')}</KV>
        <KV label="盘点人 / 复核人">{st.assignments.map((a) => a.user_name).join('、')} / {st.reviewer_name}</KV>
        {diffs?.amount_visible && st.diff_amount != null && <KV label="调整 / 报损金额">{fmtAmount(st.diff_amount)}</KV>}
        <KV label="差异">{open.length} 条，其中调整库存或报损 {effective.length} 条</KV>
      </div>
      {open.length > 0 && (
        <div className="max-h-64 overflow-y-auto">
          <table className="ew-table w-full text-xs">
            <thead>
              <tr>
                <th className="text-left">类型</th>
                <th className="text-left">物料</th>
                <th className="text-left">序列号</th>
                <th className="text-right">账存</th>
                <th className="text-right">实盘</th>
                {diffs?.amount_visible && <th className="text-right">金额</th>}
                <th className="text-left">原因</th>
                <th className="text-left">处理方式</th>
                <th className="text-left">备注</th>
              </tr>
            </thead>
            <tbody>
              {open.map((d) => (
                <tr key={d.id}>
                  <td>{d.type_label}</td>
                  <td>{d.model_name || '未选型号'}</td>
                  <td className="font-mono">{d.serial_number || '—'}</td>
                  <td className="text-right">{fmtQty(d.book_quantity)}</td>
                  <td className="text-right">{fmtQty(d.count_quantity)}</td>
                  {diffs?.amount_visible && <td className="text-right">{fmtAmount(d.amount)}</td>}
                  <td>{d.reason_code ? DIFF_REASON_LABELS[d.reason_code]?.split('（')[0] : '—'}</td>
                  <td>{d.action ? DIFF_ACTION_LABELS[d.action] : '—'}</td>
                  <td>{d.note || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SummaryBox>
  );
};

const ConcessionSummary: React.FC<{ lineId: number }> = ({ lineId }) => {
  const canSee = useCan('stock.inbound');
  const [line, setLine] = useState<InspectionLine | null>(null);
  useEffect(() => {
    if (!canSee) return;
    api.getInspections('FAIL')
      .then((rows) => setLine(rows.find((r) => r.id === lineId) ?? null))
      .catch(() => setLine(null));
  }, [lineId, canSee]);
  if (!line) return null;
  return (
    <SummaryBox>
      <div className="grid gap-1 sm:grid-cols-2">
        <KV label="物料">{line.model_name}{line.serial_number ? ` · ${line.serial_number}` : ` × ${fmtQty(line.quantity)}`}</KV>
        <KV label="采购合同">{line.contract_no || '—'}（{line.supplier_name || '—'}）</KV>
        <KV label="到货单">{line.arrival_doc_no || '—'}</KV>
        <KV label="让步后放入">{line.target_warehouse_name || line.intended_warehouse_name || '—'}</KV>
      </div>
      <KV label="不合格原因 / 让步理由">{line.reason || '—'}</KV>
    </SummaryBox>
  );
};
