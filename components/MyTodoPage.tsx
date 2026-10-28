import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowLeftRight, BadgeCheck, CalendarCheck, ChevronRight, ClipboardCheck, ClipboardList, FileSearch, FileText, ListChecks, MessageSquare, PackageMinus,
  PenLine, RefreshCcw, TriangleAlert, Wallet, Wrench, type LucideIcon,
} from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { allowedTabs } from './Layout';
import { TODO_TYPES, type TodoItem, type TodoTarget, type TodoType } from '../shared/domain/myTodos';
import { errMsg, FilterChips, fmtTime, PageHeader, Pill } from './site/common';

// --------------------------------------------
// 我的待办（WP6）：合同审批与办理、确认、调拨签收、盘点、到货验收、旧件、巡查计划（按医院）、待院方确认的记录、
// 异常、安装验收、维修、SPD 核查、待确认收款、跟进到期一处汇总；按类型分区（有超时的分区在前，区内已超时在前）。
// 点击进入对应页面；目标页面支持时直接打开该记录。数据来自 GET /api/my-todos（与手机首页同一来源）。
// --------------------------------------------

const TYPE_ICON: Record<TodoType, LucideIcon> = {
  FLOW_TASK: FileText,
  CONFIRM: ListChecks,
  TRANSFER_RECEIVE: ArrowLeftRight,
  STOCKTAKE: ClipboardList,
  INSPECTION: ClipboardCheck,
  OLD_PART: PackageMinus,
  PLAN: CalendarCheck,
  SITE_CONFIRM: PenLine,
  SITE_ISSUE: TriangleAlert,
  ACCEPTANCE: BadgeCheck,
  REPAIR: Wrench,
  SPD_CHECK: FileSearch,
  RECEIPT_CONFIRM: Wallet,
  FOLLOWUP: MessageSquare,
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const fmtDue = (due: string | null) => (!due ? '' : DATE_ONLY.test(due) ? due : fmtTime(due));

type Filter = 'ALL' | 'OVERDUE' | TodoType;

export const MyTodoPage: React.FC<{ onNavigate: (target: TodoTarget) => void }> = ({ onNavigate }) => {
  const [items, setItems] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const permissions = useStore((s) => s.permissions);
  // 相关业务变化后重新读取
  const versions = useStore((s) => s.refreshVersions);
  const versionKey = [versions.contracts, versions.confirm, versions.warehouse, versions.stocktake, versions.site, versions.devices].join('-');
  const tabs = useMemo(() => new Set(allowedTabs(permissions)), [permissions]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems((await api.getMyTodos()).items);
    } catch (e) {
      toast.error(errMsg(e, '加载待办失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, versionKey]);

  const overdueCount = items.filter((t) => t.overdue).length;
  const sections = useMemo(() => {
    const shown = filter === 'ALL' ? items : filter === 'OVERDUE' ? items.filter((t) => t.overdue) : items.filter((t) => t.type === filter);
    return TODO_TYPES
      .map((def, order) => {
        const list = shown.filter((t) => t.type === def.type);
        return { ...def, order, list, overdue: list.filter((t) => t.overdue).length };
      })
      .filter((s) => s.list.length > 0)
      // 有超时的分区在前（按超时条数），其余按固定顺序
      .sort((a, b) => Number(b.overdue > 0) - Number(a.overdue > 0) || (b.overdue > 0 ? b.overdue - a.overdue : 0) || a.order - b.order);
  }, [items, filter]);

  const chipOptions: Array<{ value: Filter; label: string; count?: number }> = [
    { value: 'ALL', label: '全部', count: items.length },
    ...(overdueCount ? [{ value: 'OVERDUE' as Filter, label: '已超时', count: overdueCount }] : []),
    ...TODO_TYPES.filter((d) => items.some((t) => t.type === d.type)).map((d) => ({ value: d.type as Filter, label: d.short, count: items.filter((t) => t.type === d.type).length })),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="my to-dos"
        title="我的待办"
        subtitle="需要你处理的合同审批与办理、确认、调拨签收、盘点、巡查计划、异常、维修、SPD 核查等都在这里，已超时的排在最前。点击进入对应页面处理；手机端首页显示同样的待办。"
        actions={(
          <button type="button" className="ew-btn-outline" onClick={() => void load()} disabled={loading}>
            <RefreshCcw size={16} />刷新
          </button>
        )}
      />

      <div className="ew-card flex flex-wrap items-center gap-3 p-4">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          共 <b style={{ color: 'var(--ew-text-primary)' }}>{items.length}</b> 项
          {overdueCount > 0 && <>，其中 <b style={{ color: 'var(--ew-error)' }}>{overdueCount}</b> 项已超时</>}
        </div>
        {items.length > 0 && <div className="ml-auto"><FilterChips value={filter} onChange={setFilter} options={chipOptions} /></div>}
      </div>

      {loading && items.length === 0 ? (
        <div className="ew-card p-10 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : sections.length === 0 ? (
        <div className="ew-card p-10 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>{items.length ? '没有符合条件的待办' : '都处理完了，暂时没有需要你处理的事项'}</div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {sections.map((s) => {
            const Icon = TYPE_ICON[s.type];
            return (
              <section key={s.type} className="ew-card overflow-hidden p-0">
                <header className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                  <Icon size={16} style={{ color: 'var(--ew-text-secondary)' }} />
                  <span className="text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{s.label}</span>
                  <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{s.list.length} 项</span>
                  {s.overdue > 0 && <Pill tone="danger">{s.overdue} 项已超时</Pill>}
                </header>
                <ul className="divide-y" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                  {s.list.map((t) => (
                    <TodoRow key={`${t.type}-${t.id}`} item={t} allowed={tabs.has(t.target.tab)} onOpen={() => onNavigate(t.target)} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};

const TodoRow: React.FC<{ item: TodoItem; allowed: boolean; onOpen: () => void }> = ({ item: t, allowed, onOpen }) => (
  <li>
    <button
      type="button"
      onClick={onOpen}
      disabled={!allowed}
      title={allowed ? '进入处理' : '你没有该页面的权限，请在手机端处理或联系管理员'}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--ew-surface-low)] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-sm" style={{ color: 'var(--ew-text-primary)' }}>
          {t.urgent && <Pill tone="danger">加急</Pill>}
          <span className="truncate">{t.title}</span>
        </div>
        {t.subtitle && <div className="mt-0.5 truncate text-xs" style={{ color: 'var(--ew-text-muted)' }}>{t.subtitle}</div>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
        {t.sla === 'OVERDUE' ? <Pill tone="danger">已超时</Pill> : t.sla === 'WARN' ? <Pill tone="warning">即将到期</Pill> : null}
        {t.due_at && <span style={{ color: t.overdue ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>截止 {fmtDue(t.due_at)}</span>}
      </div>
      {allowed && <ChevronRight size={16} className="shrink-0" style={{ color: 'var(--ew-text-muted)' }} />}
    </button>
  </li>
);
