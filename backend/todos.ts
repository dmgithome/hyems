// --------------------------------------------
// 我的待办（WP6）：电脑端「我的待办」（GET /api/my-todos）与手机首页（GET /api/mobile/home）共用的待办汇总。
// 来源：合同流程（审批 / 办理）、确认环节、调拨待签收、盘点、到货验收、旧件交回、巡查计划（按医院汇总）、
// 待院方确认的巡查记录（按医院汇总）、异常、安装验收、维修工单、SPD 核查、待确认收款、合同跟进到期。
// 按当前用户的权限与数据范围过滤（规则与手机首页一致）；只读，不写库。
// 类型、名称与排序规则在 shared/domain/myTodos.ts。
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { addDays } from '../shared/domain/paymentTerms';
import { localDate, localDayStart } from '../shared/domain/workCalendar';
import { sortTodos, type TodoItem, type TodoSla, type TodoType } from '../shared/domain/myTodos';
import { isMyPlan, staffTerminalIds } from '../shared/domain/siteOps';
import { currentUser, scopeFilter } from './auth';
import type { AuthUser } from './auth/context';
import { FlowError, nowIso } from './flow/common';
import type { FlowViews } from './flow';
import type { NotifyService } from './notify';

/** 仓储待办来源（server.ts 用仓储服务实现；手机首页的同名依赖也是它） */
export interface WarehouseTodoSource {
  confirmTasks(userId: number): Array<{ id: number; biz_label: string; step_name: string; title: string | null; due_at: string | null; biz_no?: string | null }>;
  transfersToReceive(): Array<{ id: number; transfer_no: string; from_warehouse_name: string; to_warehouse_name: string; eta: string | null }>;
  myStocktakes(): Array<{ id: number; stocktake_no: string; status: string; my_role: string | null; planned_date: string }>;
  pendingInspections(): number;
  oldPartsDue(userId: number): Array<{ issue_id: number; issue_no: string; count: number }>;
}

export interface TodoDeps {
  views: FlowViews;
  notify: NotifyService;
  warehouse?: WarehouseTodoSource;
}

const contractTable = (t: string) => (t === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const contractTab = (t: string) => (t === 'PURCHASE' ? 'purchase-contracts' : 'sales-contracts');

const SEVERITY_TEXT: Record<string, string> = { HIGH: '高', MEDIUM: '中', LOW: '低' };
const ACCEPTANCE_TEXT: Record<string, string> = { INSTALLING: '安装测试中', TRIAL: '试运行', PENDING_CONFIRM: '待院方确认' };
const parseIds = (s: string | null | undefined): number[] => {
  try {
    const v = JSON.parse(s || '[]');
    return Array.isArray(v) ? v.map(Number) : [];
  } catch {
    return [];
  }
};

export function createTodoCollector(db: Database.Database, deps: TodoDeps) {
  const terminalNames = new Map<number, string>();
  const terminalName = (id: number | null | undefined) => {
    if (!id) return '未关联医院';
    if (!terminalNames.has(id)) {
      const row = db.prepare(`SELECT name FROM companies WHERE id = ? AND type_code = 'TERMINAL_CUSTOMER'`).get(id) as { name: string } | undefined;
      terminalNames.set(id, row?.name ?? `终端客户#${id}`);
    }
    return terminalNames.get(id)!;
  };

  /** 当前用户的全部待办（已排序：已超时在前） */
  function collect(user: AuthUser): TodoItem[] {
    terminalNames.clear();
    const can = (p: string | string[]) => (Array.isArray(p) ? p : [p]).some((x) => user.permissions.has(x));
    const now = nowIso();
    const today = localDate(Date.now());
    const items: TodoItem[] = [];
    const push = (t: Omit<TodoItem, 'overdue' | 'urgent'> & { urgent?: boolean }) => items.push({ ...t, urgent: Boolean(t.urgent), overdue: t.sla === 'OVERDUE' });
    /** 一类来源出错不影响其他待办 */
    const section = (label: string, fn: () => void) => {
      try {
        fn();
      } catch (e) {
        console.error(`我的待办：${label}读取失败`, e);
      }
    };
    const dateSla = (due: string | null | undefined, overdue: boolean): TodoSla => (overdue ? 'OVERDUE' : due && due <= today ? 'WARN' : 'OK');

    // S2 合同流程：分配给我的审批 / 办理环节
    section('合同流程', () => {
      for (const t of (deps.views.myTasks(user, 'pending') as any).items as any[]) {
        push({
          type: 'FLOW_TASK', id: t.id,
          title: `${t.change_no ? `${t.change_kind_label ?? '变更'} · ` : ''}${t.step_name}`,
          subtitle: [t.contract_no, t.contract_title].filter(Boolean).join(' '),
          due_at: t.due_at ?? null, sla: t.sla ?? 'OK', urgent: Boolean(t.urgent),
          target: { tab: 'contract-tracking', id: t.contract_id, params: { contract_type: t.contract_type, contract_no: t.contract_no ?? '' } },
          mobile_path: `#/task/${t.id}`,
        });
      }
    });

    // S5 仓储：确认环节、调拨签收、盘点、到货验收、旧件交回
    const w = deps.warehouse;
    if (w) {
      section('确认环节', () => {
        for (const t of w.confirmTasks(user.id)) {
          push({
            type: 'CONFIRM', id: t.id, title: `${t.biz_label} · ${t.step_name}`, subtitle: [t.biz_no, t.title].filter(Boolean).join(' '),
            due_at: t.due_at, sla: t.due_at && t.due_at <= now ? 'OVERDUE' : 'OK', target: { tab: 'my-confirms', id: t.id }, mobile_path: `#/confirm/${t.id}`,
          });
        }
      });
      section('调拨签收', () => {
        for (const t of w.transfersToReceive()) {
          push({
            type: 'TRANSFER_RECEIVE', id: t.id, title: '调拨待签收', subtitle: `${t.transfer_no} ${t.from_warehouse_name} → ${t.to_warehouse_name}`,
            due_at: t.eta ? `${t.eta}T10:00:00.000Z` : null, sla: 'OK', target: { tab: 'transfers', id: t.id }, mobile_path: `#/transfer/receive/${t.id}`,
          });
        }
      });
      section('盘点', () => {
        for (const s of w.myStocktakes()) {
          push({
            type: 'STOCKTAKE', id: s.id, title: s.my_role === 'REVIEWER' ? '盘点待复核' : '盘点任务', subtitle: `${s.stocktake_no} 计划 ${s.planned_date}`,
            due_at: null, sla: s.planned_date < today && s.status === 'DRAFT' ? 'OVERDUE' : 'OK', target: { tab: 'stocktakes', id: s.id }, mobile_path: `#/stocktake/${s.id}`,
          });
        }
      });
      section('到货验收', () => {
        const n = can('stock.inbound') ? w.pendingInspections() : 0;
        if (n > 0) push({ type: 'INSPECTION', id: 0, title: '到货待验收', subtitle: `${n} 项`, count: n, due_at: null, sla: 'OK', target: { tab: 'inspections' }, mobile_path: '#/inspection' });
      });
      section('旧件交回', () => {
        for (const o of w.oldPartsDue(user.id)) {
          push({
            type: 'OLD_PART', id: o.issue_id, title: '旧件待交回', subtitle: `${o.issue_no}（${o.count} 件）`, count: o.count,
            due_at: null, sla: 'OK', target: { tab: 'material-issues', id: o.issue_id }, mobile_path: `#/issue/${o.issue_id}`,
          });
        }
      });
    }

    // S6 巡查养护计划：我的计划（派给我的，加上我驻场医院的，规则同 isMyPlan）、已到执行期的未完成计划，按医院汇总
    if (can('site.inspect')) {
      section('巡查计划', () => {
        const staff = staffTerminalIds(user.id, db.prepare(`SELECT terminal_customer_id, site_staff_ids FROM site_profiles WHERE site_staff_ids IS NOT NULL AND site_staff_ids <> '[]'`).all() as any[]);
        const actor = { id: user.id, opsLead: false, staffTerminalIds: staff };
        const open = (db.prepare(`
          SELECT engineer_id, terminal_customer_id, status, due_date FROM maintenance_plans
          WHERE status IN ('PENDING', 'OVERDUE') AND plan_date <= ? AND (engineer_id = ?${staff.length ? ` OR terminal_customer_id IN (${staff.map(() => '?').join(',')})` : ''})
        `).all(today, user.id, ...staff) as Array<{ engineer_id: number | null; terminal_customer_id: number | null; status: string; due_date: string }>)
          .filter((p) => isMyPlan(p, actor));
        const byTerminal = new Map<number, { tid: number; n: number; overdue: number; due: string }>();
        for (const p of open) {
          const tid = p.terminal_customer_id ?? 0;
          const g = byTerminal.get(tid) ?? { tid, n: 0, overdue: 0, due: p.due_date };
          g.n += 1;
          if (p.status === 'OVERDUE' || p.due_date < today) g.overdue += 1;
          if (p.due_date < g.due) g.due = p.due_date;
          byTerminal.set(tid, g);
        }
        for (const r of byTerminal.values()) {
          push({
            type: 'PLAN', id: r.tid, title: `巡查养护 ${r.n} 项${r.overdue ? `（${r.overdue} 项已逾期）` : ''}`, subtitle: terminalName(r.tid), count: r.n,
            due_at: r.due, sla: dateSla(r.due, r.overdue > 0), target: { tab: 'maintenance', id: r.tid, params: { view: 'PLANS' } }, mobile_path: '#/plans',
          });
        }
      });
      // 我提交的、等院方确认的巡查养护记录，按医院汇总（同一医院一次签名或一条短信）
      section('待院方确认', () => {
        const rows = db.prepare(`
          SELECT id, COALESCE(terminal_customer_id, 0) AS tid, submitted_at FROM inspection_records
          WHERE engineer_id = ? AND status = 'PENDING_CONFIRM' ORDER BY id
        `).all(user.id) as Array<{ id: number; tid: number; submitted_at: string | null }>;
        const byTerminal = new Map<number, number[]>();
        for (const r of rows) byTerminal.set(r.tid, [...(byTerminal.get(r.tid) ?? []), r.id]);
        for (const [tid, ids] of byTerminal) {
          push({
            type: 'SITE_CONFIRM', id: tid, title: `巡查记录待院方确认 ${ids.length} 条`, subtitle: terminalName(tid), count: ids.length,
            due_at: null, sla: 'OK', target: { tab: 'maintenance', id: tid, params: { view: 'RECORDS' } }, mobile_path: `#/confirm-batch?ids=${ids.join(',')}`,
          });
        }
      });
    }

    // S6 异常：我是责任人、未关闭
    if (can(['site.inspect', 'site.manage', 'site.view'])) {
      section('异常', () => {
        for (const i of db.prepare(`SELECT * FROM site_issues WHERE owner_id = ? AND status = 'OPEN' ORDER BY due_date, id`).all(user.id) as any[]) {
          push({
            type: 'SITE_ISSUE', id: i.id, title: `异常（${SEVERITY_TEXT[i.severity] ?? i.severity}）· ${String(i.description ?? '').slice(0, 40)}`,
            subtitle: [i.issue_no, i.terminal_customer_id ? terminalName(i.terminal_customer_id) : ''].filter(Boolean).join(' '),
            due_at: i.due_date ?? null, sla: dateSla(i.due_date, Boolean(i.due_date && i.due_date < today)), urgent: i.severity === 'HIGH',
            target: { tab: 'site-issues', id: i.id }, mobile_path: '#/issues',
          });
        }
      });
    }

    // S6 安装验收：我是实施负责人、未出结论
    if (can('site.acceptance')) {
      section('安装验收', () => {
        for (const a of db.prepare(`SELECT * FROM acceptances WHERE lead_engineer_id = ? AND status IN ('INSTALLING', 'TRIAL', 'PENDING_CONFIRM') ORDER BY id`).all(user.id) as any[]) {
          push({
            type: 'ACCEPTANCE', id: a.id, title: `安装验收 · ${ACCEPTANCE_TEXT[a.status] ?? a.status}`, subtitle: [a.acceptance_no, terminalName(a.terminal_customer_id)].filter(Boolean).join(' '),
            due_at: null, sla: 'OK', target: { tab: 'acceptances', id: a.id }, mobile_path: `#/acceptance/${a.id}`,
          });
        }
      });
    }

    // S4 维修工单：我处理中的；有维修权限时加上范围内待接单的
    section('维修工单', () => {
      const notAcceptedHours = Number(deps.notify.rule('REPAIR_NOT_ACCEPTED')?.params.hours ?? 4);
      const repairs = scopeFilter('REPAIR', db.prepare(`SELECT * FROM repair_tickets WHERE status_id NOT IN ('COMPLETED', 'CANCELLED') ORDER BY id DESC`).all() as any[])
        .filter((r) => r.technician_id === user.id || (r.status_id === 'PENDING' && can('repair.edit')));
      for (const r of repairs) {
        const reported = r.reported_at ?? `${r.created_at}T00:00:00+08:00`;
        const overdue = r.status_id === 'PENDING' && Date.now() - Date.parse(reported) > notAcceptedHours * 3_600_000;
        push({
          type: 'REPAIR', id: r.id, title: `${r.status_id === 'PENDING' ? '待接单' : '维修中'} · ${r.product_name ?? ''}`,
          subtitle: `${r.ticket_no} ${r.terminal_customer_name ?? ''}`.trim(), due_at: null, sla: overdue ? 'OVERDUE' : 'OK',
          target: { tab: 'repairs', id: r.id }, mobile_path: `#/repair/${r.id}`,
        });
      }
    });

    // S6 SPD 核查：我驻场的医院、未提交
    if (can('site.view')) {
      section('SPD 核查', () => {
        const staffOf = new Map<number, number[]>();
        for (const p of db.prepare('SELECT terminal_customer_id, site_staff_ids FROM site_profiles').all() as any[]) staffOf.set(p.terminal_customer_id, parseIds(p.site_staff_ids));
        for (const c of db.prepare(`SELECT * FROM spd_checks WHERE COALESCE(status, 'PENDING') <> 'SUBMITTED' ORDER BY month, id`).all() as any[]) {
          if (!(staffOf.get(c.terminal_customer_id) ?? []).includes(user.id)) continue;
          push({
            type: 'SPD_CHECK', id: c.id, title: `SPD 核查 · ${c.month}`, subtitle: terminalName(c.terminal_customer_id),
            due_at: null, sla: 'OK', target: { tab: 'spd-checks', id: c.id }, mobile_path: `#/spd-check/${c.id}`,
          });
        }
      });
    }

    // S3 待确认收款：有确认权限、数据范围内的销售合同
    if (can('finance.confirm')) {
      section('待确认收款', () => {
        const visible = new Set(scopeFilter('SALES_CONTRACT', db.prepare('SELECT * FROM sales_contracts').all() as any[]).map((c: any) => c.id));
        for (const r of db.prepare(`SELECT r.*, c.contract_no FROM receipt_records r JOIN sales_contracts c ON c.id = r.contract_id WHERE r.confirm_status = 'PENDING' ORDER BY r.id`).all() as any[]) {
          if (!visible.has(r.contract_id)) continue;
          push({
            type: 'RECEIPT_CONFIRM', id: r.id, title: '收款待确认', subtitle: `${r.contract_no} ¥${Number(r.amount).toLocaleString()}`,
            due_at: null, sla: 'OK', target: { tab: 'sales-contracts', id: r.contract_id }, mobile_path: `#/contract/SALES/${r.contract_id}`,
          });
        }
      });
    }

    // S2 跟进到期（今天及之前）
    section('跟进', () => {
      const endOfToday = new Date(localDayStart(addDays(today, 1))).toISOString();
      for (const f of db.prepare(`SELECT * FROM contract_followups WHERE owner_id = ? AND status = 'OPEN' AND next_action_at IS NOT NULL AND next_action_at < ?`).all(user.id, endOfToday) as any[]) {
        const c = db.prepare(`SELECT contract_no FROM ${contractTable(f.contract_type)} WHERE id = ?`).get(f.contract_id) as any;
        push({
          type: 'FOLLOWUP', id: f.id, title: '跟进到期', subtitle: `${c?.contract_no ?? ''} ${f.content}`.trim(),
          due_at: f.next_action_at, sla: f.next_action_at < now ? 'OVERDUE' : 'WARN',
          target: { tab: contractTab(f.contract_type), id: f.contract_id }, mobile_path: `#/contract/${f.contract_type}/${f.contract_id}`,
        });
      }
    });

    return sortTodos(items);
  }

  return { collect };
}

export type TodoCollector = ReturnType<typeof createTodoCollector>;

/** 按类型统计（电脑端分区标题、菜单角标） */
export function summarizeTodos(items: TodoItem[]) {
  const by_type: Partial<Record<TodoType, { count: number; overdue: number }>> = {};
  for (const t of items) {
    const e = (by_type[t.type] ??= { count: 0, overdue: 0 });
    e.count += 1;
    if (t.overdue) e.overdue += 1;
  }
  return { total: items.length, overdue: items.filter((t) => t.overdue).length, by_type };
}

export function registerTodoRoutes(app: Express, collector: TodoCollector) {
  app.get('/api/my-todos', (_req, res) => {
    try {
      const user = currentUser();
      if (!user) throw new FlowError(401, '请先登录');
      const items = collector.collect(user);
      res.json({ items, ...summarizeTodos(items) });
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
      console.error('我的待办接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  });
}
