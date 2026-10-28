import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bell, ChevronDown, ChevronRight, Eye, Zap } from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { useFocusTarget } from '../../store/navFocus';
import { Modal } from '../Modal';
import type { ContractTrackingRow, FlowContractType, MyTaskItem, TrackingBoard } from '../../types';
import { FlowPanel } from './FlowPanel';
import { AuditBadge, CurrentStepsCell, formatTime, hoursText, ProgressPill, SlaBadge, StuckFlag } from './flowUi';

type Tab = 'todo' | 'mine' | 'all' | 'board';

const typeOf = (t: 'PURCHASE' | 'SALES'): FlowContractType => (t === 'PURCHASE' ? 'purchase' : 'sales');

/** 合同跟踪：待我处理、我负责的、全部、卡点看板（S2 需求 13～15） */
export const ContractTrackingPage: React.FC = () => {
  const version = useStore((s) => s.refreshVersions.contracts);
  const [tab, setTab] = useState<Tab>('todo');
  const [typeFilter, setTypeFilter] = useState<'' | FlowContractType>('');
  const [stuckOnly, setStuckOnly] = useState(false);
  const [rows, setRows] = useState<ContractTrackingRow[]>([]);
  const [tasks, setTasks] = useState<{ items: MyTaskItem[]; overdue?: number; warn?: number }>({ items: [] });
  const [board, setBoard] = useState<TrackingBoard | null>(null);
  const [opened, setOpened] = useState<{ type: FlowContractType; id: number; no: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);

  // 从「我的待办」进入：直接打开该合同的流程（WP6）
  useFocusTarget('contract-tracking', (t) => {
    const type = t.params?.contract_type === 'PURCHASE' ? 'PURCHASE' : t.params?.contract_type === 'SALES' ? 'SALES' : null;
    if (!t.id || !type) return;
    setTab('todo');
    setOpened({ type: typeOf(type), id: t.id, no: String(t.params?.contract_no ?? '') });
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const job = tab === 'todo'
      ? api.getMyFlowTasks('pending').then((r) => !cancelled && setTasks(r))
      : tab === 'board'
        ? api.getTrackingBoard().then((r) => !cancelled && setBoard(r))
        : api.getContractTracking({ box: tab, type: typeFilter || undefined, stuck: stuckOnly }).then((r) => !cancelled && setRows(r));
    job.catch((e) => toast.error(e.message)).finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [tab, typeFilter, stuckOnly, version]);

  const urge = async (type: FlowContractType, id: number) => {
    try {
      await api.urgeContractFlow(type, id);
      toast.success('已提醒当前处理人');
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'todo', label: `待我处理${tasks.items.length ? `（${tasks.items.length}）` : ''}` },
    { key: 'mine', label: '我负责的' },
    { key: 'all', label: '全部合同' },
    { key: 'board', label: '卡点看板' },
  ];

  const groups: Array<{ key: string; label: string; items: MyTaskItem[] }> = [
    { key: 'OVERDUE', label: '已超时', items: tasks.items.filter((t) => t.sla === 'OVERDUE') },
    { key: 'WARN', label: '即将超时', items: tasks.items.filter((t) => t.sla === 'WARN') },
    { key: 'OK', label: '正常', items: tasks.items.filter((t) => t.sla === 'OK') },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="ew-kicker">contract tracking</div>
          <h1 className="ew-page-title">合同跟踪</h1>
          <p className="ew-page-subtitle">每份合同停在哪、在谁手里、停了多久、有没有卡住。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button key={t.key} className={tab === t.key ? 'ew-btn-primary' : 'ew-btn-outline'} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
      </div>

      {(tab === 'mine' || tab === 'all') && (
        <div className="ew-card space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div style={{ width: 140 }}>
              <select className="ew-input" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as any)}>
                <option value="">全部合同</option>
                <option value="purchase">采购合同</option>
                <option value="sales">销售合同</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-[var(--ew-text-secondary)]">
              <input type="checkbox" checked={stuckOnly} onChange={(e) => setStuckOnly(e.target.checked)} />只看卡住的
            </label>
            <span className="ml-auto text-sm text-[var(--ew-text-muted)]">{loading ? '加载中…' : `${rows.length} 份，超时最久的排在前面`}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="ew-table w-full text-left text-sm" style={{ minWidth: 980 }}>
              <thead>
                <tr>
                  <th className="px-4 py-3">合同</th>
                  <th className="px-4 py-3">当前环节 / 处理人</th>
                  <th className="px-4 py-3">进度</th>
                  <th className="px-4 py-3">负责人</th>
                  <th className="px-4 py-3">状态</th>
                  <th className="px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-[var(--ew-text-muted)]">没有合同</td></tr>}
                {rows.map((r) => (
                  <tr key={`${r.contract_type}:${r.contract_id}`}>
                    <td className="px-4 py-3" style={{ minWidth: 200 }}>
                      <div className="font-mono font-semibold text-[var(--ew-text-primary)]">{r.contract_no}</div>
                      <div className="text-xs text-[var(--ew-text-muted)]">
                        {r.contract_type === 'PURCHASE' ? '采购' : '销售'} · {r.partner_name}{r.project_name ? ` · ${r.project_name}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3" style={{ minWidth: 260 }}><CurrentStepsCell steps={r.current_steps} compact /></td>
                    <td className="px-4 py-3"><ProgressPill done={r.progress.done} total={r.progress.total} /></td>
                    <td className="px-4 py-3" style={{ whiteSpace: 'nowrap' }}>{r.owner_name || '—'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-1"><AuditBadge status={r.audit_status} /><StuckFlag reasons={r.stuck_reasons} /></div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {r.current_steps.some((s) => s.source === 'FLOW' || s.source === 'CHANGE') && (
                          <button className="ew-btn-outline ew-btn-sm" title="催办" onClick={() => urge(typeOf(r.contract_type), r.contract_id)}><Bell size={14} /></button>
                        )}
                        <button className="ew-btn-secondary ew-btn-sm" onClick={() => setOpened({ type: typeOf(r.contract_type), id: r.contract_id, no: r.contract_no })}><Eye size={14} />流程</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'todo' && (
        <div className="space-y-4">
          {tasks.items.length === 0 && <div className="ew-card ew-empty py-10 text-center">没有待处理的环节</div>}
          {groups.filter((g) => g.items.length > 0).map((g) => (
            <div key={g.key} className="ew-card space-y-2">
              <div className="ew-kicker">{g.label}（{g.items.length}）</div>
              {g.items.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-3" style={{ background: 'var(--ew-surface-low)' }}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {t.urgent && <Zap size={14} style={{ color: 'var(--ew-error)' }} />}
                      <span className="font-semibold text-[var(--ew-text-primary)]">{t.change_kind_label ? `${t.change_kind_label} ${t.change_no}：` : ''}{t.step_name}</span>
                      <SlaBadge sla={t.sla} />
                      {t.principal_name && <span className="text-xs text-[var(--ew-text-muted)]">代 {t.principal_name}</span>}
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--ew-text-muted)]">
                      {t.contract_no} · {t.contract_title} · 发起人 {t.submitter_name} · 到达 {formatTime(t.arrived_at)} · 已停留 {hoursText(t.stay_work_hours)}{t.due_at ? ` · 截止 ${formatTime(t.due_at)}` : ''}
                    </div>
                  </div>
                  <button className="ew-btn-primary ew-btn-sm" onClick={() => setOpened({ type: typeOf(t.contract_type), id: t.contract_id, no: t.contract_no })}>去处理</button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {tab === 'board' && board && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="ew-card">
            <div className="ew-kicker mb-3">按处理人</div>
            <table className="ew-table w-full text-left text-sm">
              <thead><tr><th className="px-3 py-2">处理人</th><th className="px-3 py-2">合同</th><th className="px-3 py-2">超时</th><th className="px-3 py-2">最长停留</th><th /></tr></thead>
              <tbody>
                {board.by_handler.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-[var(--ew-text-muted)]">没有进行中的环节</td></tr>}
                {board.by_handler.map((h) => (
                  <React.Fragment key={h.handler_id}>
                    <tr className="cursor-pointer" onClick={() => setExpanded((prev) => { const n = new Set(prev); if (n.has(h.handler_id)) n.delete(h.handler_id); else n.add(h.handler_id); return n; })}>
                      <td className="px-3 py-2 font-medium" style={{ whiteSpace: 'nowrap' }}>
                        {expanded.has(h.handler_id) ? <ChevronDown size={13} className="inline" /> : <ChevronRight size={13} className="inline" />} {h.handler_name}
                      </td>
                      <td className="px-3 py-2">{h.contract_count}</td>
                      <td className="px-3 py-2" style={{ color: h.overdue_count ? 'var(--ew-error)' : undefined }}>{h.overdue_count}</td>
                      <td className="px-3 py-2" style={{ whiteSpace: 'nowrap' }}>{hoursText(h.max_stay_work_hours)}</td>
                      <td className="px-3 py-2 text-right">
                        <button className="ew-btn-outline ew-btn-sm" onClick={(e) => {
                          e.stopPropagation();
                          const seen = new Set<string>();
                          h.tasks.forEach((t) => { const k = `${t.contract_type}:${t.contract_id}`; if (!seen.has(k)) { seen.add(k); void urge(typeOf(t.contract_type), t.contract_id); } });
                        }}><Bell size={13} />全部催办</button>
                      </td>
                    </tr>
                    {expanded.has(h.handler_id) && h.tasks.map((t) => (
                      <tr key={t.task_id}>
                        <td className="px-3 py-1.5 pl-8 text-xs" colSpan={2}>{t.contract_no} · {t.step_name}</td>
                        <td className="px-3 py-1.5"><SlaBadge sla={t.sla} /></td>
                        <td className="px-3 py-1.5 text-xs">{hoursText(t.stay_work_hours)}</td>
                        <td className="px-3 py-1.5 text-right"><button className="ew-btn-outline ew-btn-sm" onClick={() => setOpened({ type: typeOf(t.contract_type), id: t.contract_id, no: t.contract_no })}>查看</button></td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ew-card">
            <div className="ew-kicker mb-3">按环节（最近 30 天）</div>
            <table className="ew-table w-full text-left text-sm">
              <thead><tr><th className="px-3 py-2">环节</th><th className="px-3 py-2">完成数</th><th className="px-3 py-2">平均用时</th><th className="px-3 py-2">超时比例</th></tr></thead>
              <tbody>
                {board.by_step.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-[var(--ew-text-muted)]">最近 30 天没有完成的环节</td></tr>}
                {board.by_step.map((s) => (
                  <tr key={s.step_name}>
                    <td className="px-3 py-2 font-medium">{s.step_name}</td>
                    <td className="px-3 py-2">{s.done_count}</td>
                    <td className="px-3 py-2" style={{ whiteSpace: 'nowrap' }}>{hoursText(s.avg_work_hours)}</td>
                    <td className="px-3 py-2" style={{ color: s.overdue_ratio > 0.3 ? 'var(--ew-error)' : undefined }}>{Math.round(s.overdue_ratio * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal wide isOpen={opened !== null} onClose={() => setOpened(null)} title={opened ? `合同流程 · ${opened.no}` : ''}>
        {opened && <FlowPanel type={opened.type} contractId={opened.id} />}
      </Modal>
    </div>
  );
};
