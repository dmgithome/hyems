// --------------------------------------------
// 仓储定时任务（S5）：确认环节预警 / 超时 / 转交（每 5 分钟）；
// 每日 8:00 起一次：低于安全库存、待检超时、预留超期、调拨在途超期、旧件未交回、盘点计划提醒、周期盘点生成；
// 每月 1 日：呆滞库存；每年 12 月 1 日：在用设备资产核对。事件写入 domain_events，由 S4 提醒规则投递。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { scanDedupeKey } from '../../shared/domain/notify';
import { STALE_DAYS } from '../../shared/domain/inventory';
import { addWorkHours, dailyWorkHours, isWorkday, localDate, type WorkCalendar } from '../../shared/domain/workCalendar';
import { localHhmm } from '../../shared/domain/notify';
import type { ConfirmEngine } from '../confirm/engine';
import { emitEvent } from '../flow/common';
import type { StocktakeService } from '../stocktake/service';
import type { WarehouseService } from './service';

export interface WarehouseJobDeps {
  wh: WarehouseService;
  st: StocktakeService;
  confirm: ConfirmEngine;
  calendar(): WorkCalendar;
  /** 资产核对处理人：终端客户对应的运维工程师，没有则运维负责人 */
  assetHandler(terminalCustomerId: number | null, customerId: number | null): number | null;
}

const lastRun = (db: Database.Database, key: string) => ((db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string) ?? '';
const markRun = (db: Database.Database, key: string, value: string) =>
  db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, new Date().toISOString());

/** planned（不含）到 today（含）之间的工作日数 */
const workdaysAfter = (planned: string, today: string, cal: WorkCalendar) => {
  let n = 0;
  for (let t = Date.parse(`${planned}T00:00:00Z`) + 86_400_000; t <= Date.parse(`${today}T00:00:00Z`) && n < 10; t += 86_400_000) {
    if (isWorkday(new Date(t).toISOString().slice(0, 10), cal)) n++;
  }
  return n;
};

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** 每日扫描（同一对象同一天只发一次） */
export function runWarehouseDailyScan(db: Database.Database, deps: WarehouseJobDeps, now = new Date()) {
  const { wh, st } = deps;
  const today = localDate(now.getTime());
  const cal = deps.calendar();
  const nowIso = now.toISOString();
  const warehouseStaff = () => Array.from(new Set([...wh.usersWithPermission('stock.inbound'), ...wh.usersWithPermission('stock.outbound')])).filter((id) => id > 0);
  const leads = () => wh.usersWithPermission('warehouse.manage').filter((id) => id > 0);
  const counts: Record<string, number> = {};
  const emit = (type: string, bizType: string, bizId: number, receivers: number[], payload: Record<string, unknown>, keyDate = today) => {
    const key = scanDedupeKey(type, bizType, bizId, keyDate);
    if (db.prepare(`SELECT 1 FROM domain_events WHERE event_type = ? AND json_extract(payload_json, '$.dedupe_key') = ? LIMIT 1`).get(type, key)) return;
    emitEvent(db, type, { bizType, bizId, receivers, payload: { ...payload, dedupe_key: key } });
    counts[type] = (counts[type] ?? 0) + 1;
  };

  db.transaction(() => {
    // 低于安全库存：按全部计入可用的仓库合计，同一产品一天一次
    for (const p of wh.stockSummary({}).products.filter((x) => x.below_safety)) {
      emit('LOW_STOCK', 'PRODUCT', p.product_id, warehouseStaff(), { product_id: p.product_id, model_name: p.model_name, on_hand: p.on_hand, safety_qty: p.safety_qty, purchase_on_way: p.purchase_on_way });
    }
    // 安全库存设置后才有的产品（无库存记录）
    for (const p of db.prepare(`SELECT * FROM products WHERE COALESCE(safety_qty, 0) > 0`).all() as any[]) {
      const has = wh.stockSummary({ product_id: p.id }).products.length > 0;
      if (!has) emit('LOW_STOCK', 'PRODUCT', p.id, warehouseStaff(), { product_id: p.id, model_name: p.model_name, on_hand: 0, safety_qty: p.safety_qty, purchase_on_way: 0 });
    }

    // 待检超过 2 个工作日：提醒库管与入库人
    const waitHours = 2 * dailyWorkHours(cal);
    for (const d of db.prepare(`
      SELECT i.arrival_doc_id, MIN(i.created_at) AS since, COUNT(*) AS n, s.doc_no, s.created_by_id FROM inspection_lines i JOIN stock_documents s ON s.id = i.arrival_doc_id
      WHERE i.result IS NULL GROUP BY i.arrival_doc_id
    `).all() as any[]) {
      if (addWorkHours(d.since, waitHours, cal).toISOString() > nowIso) continue;
      emit('INSPECTION_OVERDUE', 'STOCK_DOCUMENT', d.arrival_doc_id, [...warehouseStaff(), d.created_by_id ?? 0], { doc_no: d.doc_no, count: d.n, since: d.since });
    }

    // 预留超过 30 天未出库：提醒合同负责人与库管（每 7 天一次）
    const before30 = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    for (const r of db.prepare(`
      SELECT r.contract_id, MIN(r.created_at) AS since, SUM(r.quantity) AS qty, c.contract_no, COALESCE(c.owner_id, c.created_by_id) AS owner_id
      FROM stock_reservations r JOIN sales_contracts c ON c.id = r.contract_id
      WHERE r.status = 'ACTIVE' AND r.created_at <= ? GROUP BY r.contract_id
    `).all(before30) as any[]) {
      const week = `${today.slice(0, 4)}-W${Math.floor(dayDiff(`${today.slice(0, 4)}-01-01`, today) / 7)}`;
      emit('RESERVATION_OVERDUE', 'SALES_CONTRACT', r.contract_id, [r.owner_id ?? 0, ...warehouseStaff()], { contract_type: 'SALES', contract_id: r.contract_id, contract_no: r.contract_no, quantity: r.qty, since: r.since }, week);
    }

    // 调拨在途超过预计到达日 + 2 天：提醒双方（每天一次）
    for (const t of db.prepare(`SELECT * FROM transfer_orders WHERE status IN ('IN_TRANSIT', 'PARTIAL')`).all() as any[]) {
      const due = t.eta ? String(t.eta).slice(0, 10) : t.sent_at ? localDate(Date.parse(t.sent_at) + 3 * 86_400_000) : null;
      if (!due || dayDiff(due, today) < 2) continue;
      const days = t.sent_at ? Math.floor((now.getTime() - Date.parse(t.sent_at)) / 86_400_000) : null;
      emit('TRANSFER_OVERDUE', 'TRANSFER', t.id, [...wh.receiverIds(t), ...wh.ledger.managerIds(t.from_warehouse_id), t.created_by ?? 0, ...(days != null && days >= 7 ? leads() : [])], {
        transfer_id: t.id, transfer_no: t.transfer_no, eta: t.eta, days, proxy_available: days != null && days >= 7,
      });
    }

    // 旧件 5 个工作日未交回：提醒领用人
    const oldHours = 5 * dailyWorkHours(cal);
    for (const l of db.prepare(`
      SELECT l.*, i.issue_no, i.created_by, i.created_at AS issued_at FROM material_issue_lines l JOIN material_issues i ON i.id = l.issue_id
      WHERE l.old_part_disposal <> 'NONE' AND l.old_part_received_at IS NULL AND i.status <> 'REVERSED'
    `).all() as any[]) {
      if (addWorkHours(l.issued_at, oldHours, cal).toISOString() > nowIso) continue;
      emit('OLD_PART_OVERDUE', 'MATERIAL_ISSUE', l.issue_id, [l.created_by ?? 0], { issue_id: l.issue_id, issue_no: l.issue_no, old_part_sn: l.old_part_sn });
    }

    // 盘点计划：计划日前 1 天提醒盘点人与复核人；计划日后 1 个工作日未开始提醒库管负责人
    for (const s of db.prepare(`SELECT * FROM stocktakes WHERE status = 'DRAFT'`).all() as any[]) {
      const people = [s.reviewer_id, ...(db.prepare('SELECT user_id FROM stocktake_assignments WHERE stocktake_id = ?').all(s.id) as any[]).map((a) => a.user_id)];
      if (dayDiff(today, s.planned_date) === 1) emit('STOCKTAKE_PLAN', 'STOCKTAKE', s.id, people, { stocktake_id: s.id, stocktake_no: s.stocktake_no, planned_date: s.planned_date });
      if (workdaysAfter(s.planned_date, today, cal) >= 1) emit('STOCKTAKE_NOT_STARTED', 'STOCKTAKE', s.id, leads(), { stocktake_id: s.id, stocktake_no: s.stocktake_no, planned_date: s.planned_date });
    }
    // 盘点中但有盘点人迟迟未提交：计划日后 1 个工作日起每天提醒，库管负责人可代提交
    for (const s of db.prepare(`SELECT * FROM stocktakes WHERE status = 'COUNTING'`).all() as any[]) {
      if (dayDiff(s.planned_date, today) < 1 || !isWorkday(today, cal)) continue;
      const waiting = (db.prepare('SELECT user_id FROM stocktake_assignments WHERE stocktake_id = ? AND submitted_at IS NULL').all(s.id) as any[]).map((a) => a.user_id);
      if (waiting.length) emit('STOCKTAKE_NOT_SUBMITTED', 'STOCKTAKE', s.id, [...waiting, ...leads()], { stocktake_id: s.id, stocktake_no: s.stocktake_no, waiting: waiting.length });
    }
  })();

  // 周期盘点生成（各自短事务）
  counts.STOCKTAKE_GENERATED = st.runSchedules(now);

  // 每月 1 日：呆滞库存（库龄超过 180 天）
  if (today.endsWith('-01')) {
    const cutoff = localDate(now.getTime() - STALE_DAYS * 86_400_000);
    const rows = db.prepare(`
      SELECT d.product_model_id, d.model_name, COUNT(*) AS n, MIN(d.inbound_at) AS oldest FROM devices d JOIN warehouses w ON w.id = d.warehouse_id
      WHERE d.status_id = 'STOCK' AND d.inbound_at IS NOT NULL AND d.inbound_at <= ? GROUP BY d.product_model_id ORDER BY n DESC
    `).all(cutoff) as any[];
    if (rows.length) {
      db.transaction(() => emit('STALE_STOCK', 'STOCK', Number(today.replace(/-/g, '')), warehouseStaff(), {
        count: rows.reduce((s, r) => s + Number(r.n), 0), products: rows.slice(0, 5).map((r) => `${r.model_name} ${r.n} 台`), days: STALE_DAYS,
      }))();
    }
  }

  // 每年 12 月 1 日：在用设备年度核对
  if (today.endsWith('-12-01')) counts.ASSET_CHECKS = st.generateAssetChecks(Number(today.slice(0, 4)), deps.assetHandler);
  return counts;
}

/** 一次调度（测试可指定时间） */
export function runWarehouseJobs(db: Database.Database, deps: WarehouseJobDeps, now = new Date()) {
  const confirm = deps.confirm.runScheduler(now);
  const today = localDate(now.getTime());
  let daily: Record<string, number> | null = null;
  if (localHhmm(now.getTime()) >= '08:00' && lastRun(db, 'warehouse_scan_date') !== today) {
    markRun(db, 'warehouse_scan_date', today);
    daily = runWarehouseDailyScan(db, deps, now);
  }
  return { confirm, daily };
}

export function startWarehouseJobs(db: Database.Database, deps: WarehouseJobDeps, intervalMs = 5 * 60 * 1000) {
  const tick = () => {
    try {
      runWarehouseJobs(db, deps);
    } catch (e) {
      console.error('仓储调度失败', e);
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
