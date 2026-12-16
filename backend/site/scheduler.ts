// --------------------------------------------
// 现场运维定时任务（S6 设计“调度”）：
// 每 5 分钟：维修响应 / 到场预警、超时、升级、挂起过久；院方确认重发与提醒
// 每天 0:30 起一次：生成计划、计划到期 / 逾期、异常到期 / 逾期、送修超期、补考与新进人员提醒、停用满 30 天、档案不完整
// 每月 1 日 2:00 起：上月运维月报草稿；每月 5 日 9:00 起：上月 SPD 核查待办
// 停机后补跑：以“上次运行日 / 月”判断，不重复。事件写入 domain_events，由 S4 提醒规则投递。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { previousMonth, SUSPEND_SPECIAL_CHECK_DAYS } from '../../shared/domain/siteOps';
import { localHhmm } from '../../shared/domain/notify';
import { localDate, type WorkCalendar } from '../../shared/domain/workCalendar';
import { emitEvent } from '../flow/common';
import type { SiteServices } from './index';

const lastRun = (db: Database.Database, key: string) => ((db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string) ?? '';
const markRun = (db: Database.Database, key: string, value: string) =>
  db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, new Date().toISOString());

/** 每日任务（同一对象由各服务自身的“已提醒”字段去重） */
export function runSiteDaily(db: Database.Database, s: SiteServices, cal: WorkCalendar, now = new Date()) {
  const out: Record<string, unknown> = {};
  const run = (name: string, fn: () => unknown) => {
    try {
      out[name] = fn();
    } catch (e) {
      console.error(`现场运维日任务 ${name} 失败`, e);
    }
  };
  run('plans', () => s.maintenance.generatePlans(now));
  run('plan_reminders', () => s.maintenance.runPlanReminders(now));
  run('issue_reminders', () => s.issues.runReminders(now));
  run('repair_outs', () => s.repairOps.runOutReminders(now));
  run('training', () => s.training.runReminders(now));

  // 停用满 30 天：生成专项检查计划，恢复前须完成（需求 13.2）
  run('suspended', () => {
    let n = 0;
    const before = new Date(now.getTime() - SUSPEND_SPECIAL_CHECK_DAYS * 86_400_000).toISOString();
    for (const d of db.prepare(`SELECT * FROM devices WHERE operation_status = 'SUSPENDED' AND suspended_at <= ? AND suspend_notified_at IS NULL`).all(before) as any[]) {
      db.transaction(() => {
        db.prepare('UPDATE devices SET special_check_required = 1, suspend_notified_at = ? WHERE id = ?').run(now.toISOString(), d.id);
        const plan = s.maintenance.createSpecialPlan(d.id, { reason: `停用满 ${SUSPEND_SPECIAL_CHECK_DAYS} 天，恢复使用前专项检查` }) as any;
        const terminal = s.maintenance.terminalOfDevice(d);
        emitEvent(db, 'DEVICE_SUSPENDED_LONG', {
          bizType: 'DEVICE', bizId: d.id, receivers: [plan.engineer_id ?? 0, ...s.maintenance.deps.siteManagerIds()],
          payload: { sn: d.serial_number, model_name: d.model_name, terminal_customer_name: s.maintenance.terminalName(terminal), suspended_at: d.suspended_at, suspend_reason: d.suspend_reason, plan_no: plan.plan_no },
        });
      })();
      n++;
    }
    return n;
  });

  // 档案不完整：有试运行 / 在用设备但缺院内责任人或默认工程师，每 7 天提醒一次运维主管
  run('profiles', () => {
    let n = 0;
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    for (const p of s.profiles.incompleteProfiles()) {
      const row = db.prepare('SELECT incomplete_notified_at FROM site_profiles WHERE terminal_customer_id = ?').get(p.terminal_customer_id) as any;
      if (row?.incomplete_notified_at && row.incomplete_notified_at > weekAgo) continue;
      db.prepare('INSERT OR IGNORE INTO site_profiles (terminal_customer_id) VALUES (?)').run(p.terminal_customer_id);
      db.prepare('UPDATE site_profiles SET incomplete_notified_at = ? WHERE terminal_customer_id = ?').run(now.toISOString(), p.terminal_customer_id);
      emitEvent(db, 'SITE_PROFILE_INCOMPLETE', { bizType: 'SITE_PROFILE', bizId: p.terminal_customer_id, receivers: s.profiles.deps.siteManagerIds(), payload: { terminal_customer_id: p.terminal_customer_id, terminal_customer_name: p.name, gaps: p.gaps } });
      n++;
    }
    return n;
  });
  return out;
}

export function runSiteJobsAt(db: Database.Database, s: SiteServices, cal: WorkCalendar, now = new Date()) {
  const result: Record<string, unknown> = {};
  try {
    result.repair = s.repairOps.runScheduler(now);
  } catch (e) {
    console.error('维修时限调度失败', e);
  }
  try {
    result.confirm = s.confirm.runScheduler(now);
  } catch (e) {
    console.error('院方确认调度失败', e);
  }
  const today = localDate(now.getTime(), cal);
  const hhmm = localHhmm(now.getTime(), cal);
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  if (hhmm >= '00:30' && lastRun(db, 'site_daily_date') !== today) {
    markRun(db, 'site_daily_date', today);
    result.daily = runSiteDaily(db, s, cal, now);
  }
  if ((day > 1 || hhmm >= '02:00') && lastRun(db, 'site_monthly_report_month') !== month) {
    markRun(db, 'site_monthly_report_month', month);
    try {
      result.monthly_report = s.reports.generateMonthly(previousMonth(today), now)?.month;
    } catch (e) {
      console.error('运维月报生成失败', e);
    }
  }
  if ((day > 5 || (day === 5 && hhmm >= '09:00')) && lastRun(db, 'site_spd_month') !== month) {
    markRun(db, 'site_spd_month', month);
    try {
      result.spd = s.spd.generate(now);
    } catch (e) {
      console.error('SPD 核查待办生成失败', e);
    }
  }
  return result;
}

export function startSiteJobs(db: Database.Database, s: SiteServices, calendar: () => WorkCalendar, intervalMs = 5 * 60 * 1000) {
  const tick = () => {
    try {
      runSiteJobsAt(db, s, calendar());
    } catch (e) {
      console.error('现场运维调度失败', e);
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
