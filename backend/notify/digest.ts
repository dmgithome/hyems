// --------------------------------------------
// 早报与周报（S4）
// 早报：每个工作日 8:30，有内容才发；不受免打扰与合并限制
// 周报：每周一 9:00，部门负责人，卡点看板摘要，微信 + 邮件
// --------------------------------------------
import type Database from 'better-sqlite3';
import { renderDailyDigest } from '../../shared/domain/notify';
import { localDate } from '../../shared/domain/workCalendar';
import type { NotifyService } from './dispatcher';

export interface DigestDeps {
  /** S2 日报数据（待办数、超时数、卡住的合同） */
  flowDigest(userId: number): { pending_count: number; overdue_count: number; stuck_contracts: Array<{ contract_no: string; reasons: string[] }> };
  /** S3：该用户负责的合同中今天到期、未结清的款项 */
  termsDueToday(userId: number, today: string): Array<{ contract_no: string; term_name: string; amount: number | null }>;
  /** S2 卡点看板（按该用户数据范围） */
  board(userId: number): {
    by_handler: Array<{ handler_name: string; task_count: number; overdue_count: number; max_stay_work_hours: number }>;
    by_step: Array<{ step_name: string; done_count: number; avg_work_hours: number; overdue_ratio: number }>;
  };
}

export function runDailyDigest(db: Database.Database, service: NotifyService, deps: DigestDeps, now = new Date()) {
  const rule = service.rule('DIGEST_DAILY');
  if (!rule?.enabled) return { sent: 0 };
  const today = localDate(now.getTime());
  const since = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const users = db.prepare(`SELECT id FROM users WHERE status = 'ACTIVE'`).all() as Array<{ id: number }>;
  let sent = 0;
  for (const { id } of users) {
    const flow = deps.flowDigest(id);
    const quietRows = db.prepare(`
      SELECT title FROM notifications WHERE user_id = ? AND held_by_quiet = 1 AND read_at IS NULL AND created_at >= ? ORDER BY id DESC
    `).all(id, since) as Array<{ title: string }>;
    const repairs = Number((db.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE technician_id = ? AND status_id != 'COMPLETED'`).get(id) as any).n);
    const digest = renderDailyDigest({
      pending: flow.pending_count,
      overdue: flow.overdue_count,
      stuck: flow.stuck_contracts.map((c) => ({ contract_no: c.contract_no, reason: c.reasons.join('、') })),
      terms_today: deps.termsDueToday(id, today),
      repairs,
      quiet: { count: quietRows.length, titles: quietRows.map((r) => r.title) },
    });
    if (!digest) continue;
    const nid = service.notifyDirect(id, {
      category: 'SYSTEM', rule_code: 'DIGEST_DAILY', title: digest.title, content: digest.content, link_path: '#/',
      dedupe_key: `DIGEST_DAILY:${today}`, channels: ['WECHAT'],
    }, now);
    if (nid) sent++;
  }
  return { sent };
}

export function runWeeklyDigest(db: Database.Database, service: NotifyService, deps: DigestDeps, now = new Date()) {
  const rule = service.rule('DIGEST_WEEKLY');
  if (!rule?.enabled) return { sent: 0 };
  const today = localDate(now.getTime());
  const receivers = new Set<number>();
  for (const spec of rule.receivers) {
    if (typeof spec === 'object' && 'role' in spec) service.usersOfRole(spec.role).forEach((id) => receivers.add(id));
    if (typeof spec === 'object' && 'user' in spec) receivers.add(Number(spec.user));
  }
  let sent = 0;
  for (const userId of receivers) {
    const board = deps.board(userId);
    const stuckHandlers = board.by_handler.filter((h) => h.overdue_count > 0).slice(0, 5);
    const slowSteps = board.by_step.slice(0, 3);
    const lines = [
      stuckHandlers.length
        ? `超时待办：${stuckHandlers.map((h) => `${h.handler_name} ${h.overdue_count} 项（最长停留 ${h.max_stay_work_hours} 工作小时）`).join('；')}`
        : '没有超时的待办',
      slowSteps.length ? `近 30 天最慢的环节：${slowSteps.map((s) => `${s.step_name} 平均 ${s.avg_work_hours} 工作小时，超时率 ${Math.round(s.overdue_ratio * 100)}%`).join('；')}` : '',
    ].filter(Boolean);
    const nid = service.notifyDirect(userId, {
      category: 'SYSTEM', rule_code: 'DIGEST_WEEKLY', title: `卡点周报（${today}）`, content: lines.join('\n'), link_path: '#/contracts?stuck=1',
      dedupe_key: `DIGEST_WEEKLY:${today}`, channels: ['WECHAT', 'EMAIL'],
    }, now);
    if (nid) sent++;
  }
  return { sent };
}
