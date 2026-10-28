// --------------------------------------------
// 仓储作业（S5）入口：server.ts 调用 setupWarehouse 建服务、注册接口
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { ConfirmEngine, type ConfirmDeps } from '../confirm/engine';
import { registerHandoverHook } from '../flow/common';
import { actorCan, currentUser } from '../auth';
import { StocktakeService } from '../stocktake/service';
import { Ledger } from './ledger';
import { registerWarehouseRoutes } from './routes';
import { WarehouseService, type WarehouseDeps } from './service';

export { initWarehouseSchema } from './schema';
export { Ledger } from './ledger';
export { WarehouseService } from './service';
export { runWarehouseJobs, startWarehouseJobs, runWarehouseDailyScan, type WarehouseJobDeps } from './jobs';

export interface WarehouseSetup {
  ledger: Ledger;
  wh: WarehouseService;
  st: StocktakeService;
  confirm: ConfirmEngine;
}

export function setupWarehouse(
  app: Express,
  db: Database.Database,
  deps: WarehouseDeps & { docNo(prefix: string): string; confirm: ConfirmDeps; flushRechecks(): void }
): WarehouseSetup {
  const ledger = new Ledger(db, deps.docNo);
  const wh = new WarehouseService(db, ledger, deps);
  const confirm = new ConfirmEngine(db, deps.confirm);
  wh.confirm = confirm;
  const st = new StocktakeService(db, ledger, wh, confirm);

  // 确认环节回调
  confirm.register('SCRAP', {
    approved: (id) => db.prepare(`UPDATE scrap_orders SET status = 'APPROVED', approved_at = ? WHERE id = ?`).run(new Date().toISOString(), id),
    returned: (id) => db.prepare(`UPDATE scrap_orders SET status = 'RETURNED' WHERE id = ?`).run(id),
    rejected: (id) => db.prepare(`UPDATE scrap_orders SET status = 'REJECTED' WHERE id = ?`).run(id),
    withdrawn: (id) => db.prepare(`UPDATE scrap_orders SET status = 'WITHDRAWN' WHERE id = ?`).run(id),
    canView: () => actorCan('stock.scrap') || actorCan('stock.view'),
  });
  confirm.register('CONCESSION', {
    approved: (id) => wh.concessionApproved(id),
    returned: (id) => wh.concessionClosed(id),
    rejected: (id) => wh.concessionClosed(id),
    withdrawn: (id) => wh.concessionClosed(id),
    canView: () => actorCan('stock.inbound') || actorCan('stock.view'),
  });
  confirm.register('STOCKTAKE', {
    approved: (id) => st.applyAdjustments(id),
    returned: (id) => st.backToReview(id),
    rejected: (id, comment) => st.rejectedByConfirm(id, comment),
    withdrawn: (id) => st.backToReview(id),
    canView: (id) => actorCan('stock.stocktake.manage') || Boolean(db.prepare('SELECT 1 FROM stocktakes WHERE id = ? AND reviewer_id = ?').get(id, currentUser()?.id ?? -1)),
  });

  registerHandoverHook((from, to, reason) => confirm.transferAllPending(from, to, reason));
  registerWarehouseRoutes(app, { wh, st, confirm, recheckAll: deps.flushRechecks });
  return { ledger, wh, st, confirm };
}
