// --------------------------------------------
// 我的待办（WP6）：电脑端「我的待办」与手机首页共用的待办类型、名称、分组顺序与排序规则
// 后端汇总在 backend/todos.ts；电脑端页面 components/MyTodoPage.tsx；手机首页 mobile/pages/Home.tsx
// --------------------------------------------
import { localDayStart } from './workCalendar';

export type TodoType =
  | 'FLOW_TASK'
  | 'CONFIRM'
  | 'TRANSFER_RECEIVE'
  | 'STOCKTAKE'
  | 'INSPECTION'
  | 'OLD_PART'
  | 'PLAN'
  | 'SITE_CONFIRM'
  | 'SITE_ISSUE'
  | 'ACCEPTANCE'
  | 'REPAIR'
  | 'SPD_CHECK'
  | 'RECEIPT_CONFIRM'
  | 'FOLLOWUP';

export type TodoSla = 'OK' | 'WARN' | 'OVERDUE';

/** 电脑端跳转目标：页面（App.tsx 的 tab）+ 可选的记录 id 与附加参数 */
export interface TodoTarget {
  tab: string;
  id?: number;
  params?: Record<string, string | number>;
}

export interface TodoItem {
  type: TodoType;
  /** 记录 id；按医院汇总的项为医院 id（未关联医院为 0） */
  id: number;
  title: string;
  subtitle: string;
  /** 截止：ISO 时间，或只有日期（YYYY-MM-DD） */
  due_at: string | null;
  overdue: boolean;
  sla: TodoSla;
  urgent: boolean;
  /** 按医院汇总的项（巡查计划、待院方确认的记录）包含的条数 */
  count?: number;
  target: TodoTarget;
  /** 手机端链接（hash 路由） */
  mobile_path: string;
}

/** 分组顺序与名称（电脑端按此顺序分区；手机端用短名称做标签） */
export const TODO_TYPES: Array<{ type: TodoType; label: string; short: string }> = [
  { type: 'FLOW_TASK', label: '合同审批与办理', short: '合同' },
  { type: 'CONFIRM', label: '确认（报废、让步接收、盘点差异）', short: '确认' },
  { type: 'TRANSFER_RECEIVE', label: '调拨待签收', short: '调拨' },
  { type: 'STOCKTAKE', label: '盘点', short: '盘点' },
  { type: 'INSPECTION', label: '到货验收', short: '验收' },
  { type: 'OLD_PART', label: '旧件交回', short: '旧件' },
  { type: 'PLAN', label: '巡查养护计划', short: '计划' },
  { type: 'SITE_CONFIRM', label: '巡查记录待院方确认', short: '院方确认' },
  { type: 'SITE_ISSUE', label: '异常跟踪', short: '异常' },
  { type: 'ACCEPTANCE', label: '安装验收', short: '安装验收' },
  { type: 'REPAIR', label: '维修工单', short: '维修' },
  { type: 'SPD_CHECK', label: 'SPD 核查', short: 'SPD' },
  { type: 'RECEIPT_CONFIRM', label: '收款待确认', short: '收款' },
  { type: 'FOLLOWUP', label: '合同跟进到期', short: '跟进' },
];

export const TODO_TYPE_LABELS = Object.fromEntries(TODO_TYPES.map((t) => [t.type, t.label])) as Record<TodoType, string>;
export const TODO_TYPE_SHORT = Object.fromEntries(TODO_TYPES.map((t) => [t.type, t.short])) as Record<TodoType, string>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** 截止时间的比较键：只有日期的按业务日历当天结束算，没有截止的排最后 */
export function todoDueKey(due: string | null | undefined): number {
  if (!due) return Number.POSITIVE_INFINITY;
  if (DATE_ONLY.test(due)) return localDayStart(due) + 86_400_000 - 1;
  const t = Date.parse(due);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

const SLA_RANK: Record<TodoSla, number> = { OVERDUE: 0, WARN: 1, OK: 2 };

/** 排序：已超时在前，其次即将到期，再按截止时间；加急优先；同截止按类型顺序 */
export function sortTodos<T extends Pick<TodoItem, 'type' | 'sla' | 'due_at' | 'urgent' | 'id'>>(items: T[]): T[] {
  const typeRank = new Map(TODO_TYPES.map((t, i) => [t.type, i]));
  return [...items].sort((a, b) =>
    SLA_RANK[a.sla] - SLA_RANK[b.sla]
    || Number(b.urgent) - Number(a.urgent)
    || todoDueKey(a.due_at) - todoDueKey(b.due_at)
    || (typeRank.get(a.type) ?? 99) - (typeRank.get(b.type) ?? 99)
    || a.id - b.id);
}
