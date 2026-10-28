// --------------------------------------------
// 通知中心入口（S4）：建表、服务、接口、定时任务
// 每分钟：处理事件并发送到期投递；每小时：维修工单扫描；
// 每天 8:00 起：每日扫描与清理；工作日 8:30 起：早报；周一 9:00 起：周报（停机错过时开机补跑当天的一次）
// --------------------------------------------
import type Database from 'better-sqlite3';
import { DEFAULT_WORK_CALENDAR, isWorkday, localDate, type WorkCalendar } from '../../shared/domain/workCalendar';
import { localHhmm } from '../../shared/domain/notify';
import { NotifyService } from './dispatcher';
import { runDailyScan, runRepairScan } from './scanRules';
import { runDailyDigest, runWeeklyDigest, type DigestDeps } from './digest';

export { initNotifySchema } from './schema';
export { NotifyService } from './dispatcher';
export { registerNotifyRoutes } from './routes';
export { runDailyScan, runRepairScan } from './scanRules';
export { runDailyDigest, runWeeklyDigest, type DigestDeps } from './digest';
export { setChannelAdapters, type ChannelAdapter, type RenderedMessage, type UserContact } from './channels';

const lastRun = (db: Database.Database, key: string) => ((db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string) ?? '';
const markRun = (db: Database.Database, key: string, value: string) =>
  db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(key, value, new Date().toISOString());

/** 一次调度（测试可指定时间） */
export async function runNotifyTick(db: Database.Database, service: NotifyService, deps: DigestDeps, now = new Date(), calendar: () => WorkCalendar = () => DEFAULT_WORK_CALENDAR) {
  const today = localDate(now.getTime());
  const hhmm = localHhmm(now.getTime());
  const hour = `${today} ${hhmm.slice(0, 2)}`;
  if (lastRun(db, 'notify_repair_scan_hour') !== hour) {
    markRun(db, 'notify_repair_scan_hour', hour);
    runRepairScan(db, service, now);
  }
  if (hhmm >= '08:00' && lastRun(db, 'notify_scan_date') !== today) {
    markRun(db, 'notify_scan_date', today);
    runDailyScan(db, service, now);
    service.cleanup(now);
  }
  // 事件先进消息中心，早报才能统计到
  service.processEvents(now);
  if (hhmm >= '08:30' && isWorkday(today, calendar()) && lastRun(db, 'notify_digest_date') !== today) {
    markRun(db, 'notify_digest_date', today);
    runDailyDigest(db, service, deps, now);
  }
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (weekday === 1 && hhmm >= '09:00' && lastRun(db, 'notify_weekly_date') !== today) {
    markRun(db, 'notify_weekly_date', today);
    runWeeklyDigest(db, service, deps, now);
  }
  return service.sendDue(now);
}

export function startNotifyJobs(db: Database.Database, service: NotifyService, deps: DigestDeps, calendar: () => WorkCalendar) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runNotifyTick(db, service, deps, new Date(), calendar);
    } catch (e) {
      console.error('通知调度失败', e);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
