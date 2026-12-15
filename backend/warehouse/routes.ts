// --------------------------------------------
// 仓储作业、确认环节、盘点、资产核对接口（S5）
// 权限点见 backend/auth/routePermissions.ts；单据级的细分（签收人、复核人、领用人…）在服务内判断。
// --------------------------------------------
import type { Express, Response } from 'express';
import { CONFIRM_BIZ_LABELS, CONFIRM_HANDLER_LABELS, type ConfirmBizType } from '../../shared/domain/confirmFlow';
import { currentUser } from '../auth';
import type { ConfirmEngine } from '../confirm/engine';
import { FlowError } from '../flow/common';
import type { StocktakeService } from '../stocktake/service';
import type { WarehouseService } from './service';
import { lookupSerials } from './lookup';
import { normalizeLookupContext } from '../../shared/domain/serialEntry';

const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

export function registerWarehouseRoutes(app: Express, svc: { wh: WarehouseService; st: StocktakeService; confirm: ConfirmEngine; recheckAll: () => void }) {
  const { wh, st, confirm } = svc;
  const handle = (res: Response, fn: () => unknown) => {
    try {
      const out = fn();
      wh.flushAfterCommit();
      svc.recheckAll();
      res.json(out ?? { success: true });
    } catch (e: any) {
      wh.discardAfterCommit();
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: '数据冲突，请刷新后重试' });
      console.error('仓储接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };
  const csv = (res: Response, fn: () => { filename: string; csv: string }) => {
    try {
      const out = fn();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`);
      res.send(out.csv);
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
      console.error('导出失败', e);
      res.status(500).json({ error: '导出失败' });
    }
  };
  const bizType = (raw: string): ConfirmBizType => {
    const v = String(raw || '').toUpperCase() as ConfirmBizType;
    if (!CONFIRM_BIZ_LABELS[v]) throw new FlowError(404, '单据类型不存在');
    return v;
  };

  // ---------------- 仓库与库位 ----------------
  app.get('/api/warehouses', (req, res) => handle(res, () => wh.listWarehouses({ includeDisabled: req.query.all === '1' })));
  app.post('/api/warehouses', (req, res) => handle(res, () => wh.createWarehouse(req.body || {})));
  app.get('/api/warehouses/:id', (req, res) => handle(res, () => wh.getWarehouse(Number(req.params.id))));
  app.put('/api/warehouses/:id', (req, res) => handle(res, () => wh.updateWarehouse(Number(req.params.id), req.body || {})));
  app.post('/api/warehouses/:id/bins', (req, res) => handle(res, () => wh.addBin(Number(req.params.id), req.body || {})));
  app.put('/api/warehouses/:id/bins/:binId', (req, res) => handle(res, () => wh.updateBin(Number(req.params.id), Number(req.params.binId), req.body || {})));
  app.get('/api/warehouses/:id/bin-labels', (req, res) => handle(res, () => wh.binLabels(Number(req.params.id))));
  app.get('/api/bin-code/resolve', (req, res) => handle(res, () => {
    const r = wh.resolveBinCode(String(req.query.text || ''));
    if (!r) throw new FlowError(404, '不是有效的库位码');
    return r;
  }));

  // ---------------- 库存查看、产品库存设置 ----------------
  app.get('/api/stock/summary', (req, res) => handle(res, () => wh.stockSummary({ product_id: num(req.query.product_id), warehouse_id: num(req.query.warehouse_id), q: req.query.q ? String(req.query.q) : null })));
  app.get('/api/stock/serials', (req, res) => handle(res, () => wh.stockSerials({ product_id: num(req.query.product_id), warehouse_id: num(req.query.warehouse_id) })));
  // 序列号查询（WP4）：录入框实时校验、设备选择粘贴勾选；只读
  app.post('/api/devices/lookup', (req, res) => handle(res, () => lookupSerials(wh.db, req.body?.serial_numbers, normalizeLookupContext(req.body?.context))));
  app.put('/api/products/:id/stock-settings', (req, res) => handle(res, () => wh.updateStockSettings(Number(req.params.id), req.body || {})));
  // 移库：同一仓库内换库位，一步完成（未启用库位管理时 409）
  app.post('/api/stock/bin-moves', (req, res) => handle(res, () => wh.moveBins(req.body || {})));

  // ---------------- 库位管理开关（默认不启用：库存只分仓库）----------------
  app.get('/api/system-settings/bin-management', (_req, res) => handle(res, () => wh.binManagementSetting()));
  app.put('/api/system-settings/bin-management', (req, res) => handle(res, () => wh.setBinManagement(req.body?.enabled === true || req.body?.enabled === 1 || req.body?.enabled === '1')));

  // ---------------- 功能区管理开关（默认不启用：界面聚焦多仓管理）----------------
  app.get('/api/system-settings/zone-management', (_req, res) => handle(res, () => wh.zoneManagementSetting()));
  app.put('/api/system-settings/zone-management', (req, res) => handle(res, () => wh.setZoneManagement(req.body?.enabled === true || req.body?.enabled === 1 || req.body?.enabled === '1')));

  // ---------------- 到货验收 ----------------
  app.get('/api/system-settings/arrival-inspection', (_req, res) => handle(res, () => ({ enabled: wh.arrivalInspectionOn(), check_items: wh.checkItems() })));
  app.put('/api/system-settings/arrival-inspection', (req, res) => handle(res, () => wh.setArrivalInspection(Boolean(req.body?.enabled))));
  app.get('/api/inspections', (req, res) => handle(res, () => wh.listInspections({ status: req.query.status ? String(req.query.status) : null })));
  app.post('/api/inspections/:arrivalDocId/results', (req, res) => handle(res, () => wh.recordInspection(Number(req.params.arrivalDocId), req.body?.results)));
  app.post('/api/inspections/:lineId/return-supplier', (req, res) => handle(res, () => wh.returnToSupplier(Number(req.params.lineId), req.body?.reason)));
  app.post('/api/inspections/:lineId/concession', (req, res) => handle(res, () => wh.requestConcession(Number(req.params.lineId), req.body || {})));

  // ---------------- 预留 ----------------
  app.get('/api/sales-contracts/:id/reservations', (req, res) => handle(res, () => wh.reservationsView(Number(req.params.id))));
  app.post('/api/sales-contracts/:id/reservations', (req, res) => handle(res, () => wh.createReservation(Number(req.params.id), req.body || {})));
  app.post('/api/reservations/:id/release', (req, res) => handle(res, () => wh.releaseReservation(Number(req.params.id), req.body?.reason)));

  // ---------------- 调拨 ----------------
  app.get('/api/transfers', (req, res) => handle(res, () => wh.listTransfers({ status: req.query.status ? String(req.query.status) : null, mine: req.query.mine === '1' })));
  app.post('/api/transfers', (req, res) => handle(res, () => wh.createTransfer(req.body || {})));
  app.get('/api/transfers/:id', (req, res) => handle(res, () => wh.transferView(Number(req.params.id))));
  app.post('/api/transfers/:id/send', (req, res) => handle(res, () => wh.sendTransfer(Number(req.params.id))));
  app.post('/api/transfers/:id/cancel', (req, res) => handle(res, () => wh.cancelTransfer(Number(req.params.id), req.body?.reason)));
  app.post('/api/transfers/:id/receive', (req, res) => handle(res, () => wh.receiveTransfer(Number(req.params.id), req.body || {})));
  app.post('/api/transfers/:id/reassign-receiver', (req, res) => handle(res, () => wh.reassignReceiver(Number(req.params.id), Number(req.body?.to_user_id), req.body?.reason)));
  app.post('/api/transfers/:id/reverse', (req, res) => handle(res, () => wh.reverseTransfer(Number(req.params.id), req.body?.reason)));

  // ---------------- 领用、退料、旧件 ----------------
  app.get('/api/material-issues', (req, res) => handle(res, () => wh.listIssues({ repair_ticket_id: num(req.query.repair_ticket_id), mine: req.query.mine === '1' })));
  app.get('/api/material-issues/default-warehouse', (req, res) => handle(res, () => wh.defaultIssueWarehouse(num(req.query.repair_ticket_id))));
  app.post('/api/material-issues', (req, res) => handle(res, () => wh.createIssue(req.body || {})));
  app.get('/api/material-issues/:id', (req, res) => handle(res, () => wh.issueView(Number(req.params.id))));
  app.post('/api/material-issues/:id/return', (req, res) => handle(res, () => wh.returnIssue(Number(req.params.id), req.body || {})));
  app.post('/api/material-issues/:id/old-parts', (req, res) => handle(res, () => wh.receiveOldParts(Number(req.params.id), req.body || {})));

  // ---------------- 报废 ----------------
  app.get('/api/scrap-orders', (req, res) => handle(res, () => wh.listScraps({ status: req.query.status ? String(req.query.status) : null })));
  app.post('/api/scrap-orders', (req, res) => handle(res, () => wh.createScrap(req.body || {})));
  app.get('/api/scrap-orders/:id', (req, res) => handle(res, () => wh.scrapView(Number(req.params.id))));
  app.put('/api/scrap-orders/:id', (req, res) => handle(res, () => wh.updateScrap(Number(req.params.id), req.body || {})));
  app.post('/api/scrap-orders/:id/submit', (req, res) => handle(res, () => wh.submitScrap(Number(req.params.id))));
  app.post('/api/scrap-orders/:id/withdraw', (req, res) => handle(res, () => wh.withdrawScrap(Number(req.params.id))));
  app.post('/api/scrap-orders/:id/cancel', (req, res) => handle(res, () => wh.cancelScrap(Number(req.params.id), req.body?.reason)));
  app.post('/api/scrap-orders/:id/execute', (req, res) => handle(res, () => wh.executeScrap(Number(req.params.id))));
  app.post('/api/scrap-orders/:id/disposal', (req, res) => handle(res, () => wh.scrapDisposal(Number(req.params.id), req.body || {})));
  app.get('/api/scrap-orders/:id/export', (req, res) => csv(res, () => wh.scrapExport(Number(req.params.id))));

  // ---------------- 确认环节 ----------------
  app.get('/api/confirm-configs', (_req, res) => handle(res, () => ({
    biz_types: CONFIRM_BIZ_LABELS, handler_types: CONFIRM_HANDLER_LABELS,
    configs: Object.fromEntries((Object.keys(CONFIRM_BIZ_LABELS) as ConfirmBizType[]).map((b) => [b, confirm.config(b)])),
  })));
  app.get('/api/confirm-configs/:bizType', (req, res) => handle(res, () => confirm.config(bizType(req.params.bizType))));
  app.put('/api/confirm-configs/:bizType', (req, res) => handle(res, () => confirm.saveConfig(bizType(req.params.bizType), Array.isArray(req.body?.steps) ? req.body.steps : [])));
  app.get('/api/confirm-tasks', (req, res) => handle(res, () => {
    const me = currentUser();
    if (!me) throw new FlowError(401, '请先登录');
    return confirm.myTasks(me.id, req.query.box === 'done' ? 'done' : 'pending');
  }));
  app.get('/api/confirm-tasks/:id', (req, res) => handle(res, () => {
    const t = confirm.task(Number(req.params.id));
    if (!t || !confirm.canView(t.biz_type, t.biz_id)) throw new FlowError(404, '待办不存在');
    return { task: t, flow: confirm.view(t.biz_type, t.biz_id), biz_label: CONFIRM_BIZ_LABELS[t.biz_type] };
  }));
  app.get('/api/confirm-flows/:bizType/:bizId', (req, res) => handle(res, () => {
    const b = bizType(req.params.bizType);
    if (!confirm.canView(b, Number(req.params.bizId))) throw new FlowError(404, '确认记录不存在');
    return confirm.view(b, Number(req.params.bizId));
  }));
  app.post('/api/confirm-tasks/:id/approve', (req, res) => handle(res, () => confirm.approve(Number(req.params.id), req.body?.comment)));
  app.post('/api/confirm-tasks/:id/return', (req, res) => handle(res, () => confirm.returnTask(Number(req.params.id), req.body?.comment)));
  app.post('/api/confirm-tasks/:id/reject', (req, res) => handle(res, () => confirm.reject(Number(req.params.id), req.body?.comment)));
  app.post('/api/confirm-tasks/:id/transfer', (req, res) => handle(res, () => confirm.transfer(Number(req.params.id), Number(req.body?.to_user_id), req.body?.reason)));
  app.post('/api/confirm-tasks/:id/intervene', (req, res) => handle(res, () => confirm.intervene(Number(req.params.id), req.body || {})));

  // ---------------- 盘点 ----------------
  app.get('/api/stocktake-schedules', (_req, res) => handle(res, () => st.listSchedules()));
  app.post('/api/stocktake-schedules', (req, res) => handle(res, () => st.saveSchedule(null, req.body || {})));
  app.put('/api/stocktake-schedules/:id', (req, res) => handle(res, () => st.saveSchedule(Number(req.params.id), req.body || {})));
  app.get('/api/stocktakes', (req, res) => handle(res, () => st.list({ status: req.query.status ? String(req.query.status) : null, mine: req.query.mine === '1' })));
  app.post('/api/stocktakes', (req, res) => handle(res, () => st.create(req.body || {})));
  app.get('/api/stocktakes/:id', (req, res) => handle(res, () => st.view(Number(req.params.id))));
  app.post('/api/stocktakes/:id/start', (req, res) => handle(res, () => st.start(Number(req.params.id))));
  app.post('/api/stocktakes/:id/void', (req, res) => handle(res, () => st.void(Number(req.params.id), req.body?.reason)));
  app.post('/api/stocktakes/:id/scans', (req, res) => handle(res, () => st.uploadScans(Number(req.params.id), Array.isArray(req.body) ? req.body : req.body?.scans)));
  app.put('/api/stocktakes/:id/scans/:scanId', (req, res) => handle(res, () => st.updateScan(Number(req.params.id), Number(req.params.scanId), req.body || {})));
  app.get('/api/stocktakes/:id/progress', (req, res) => handle(res, () => st.progress(Number(req.params.id), num(req.query.user_id) ?? currentUser()?.id ?? null)));
  app.post('/api/stocktakes/:id/submit', (req, res) => handle(res, () => st.submit(Number(req.params.id), req.body || {})));
  app.get('/api/stocktakes/:id/diffs', (req, res) => handle(res, () => st.diffs(Number(req.params.id))));
  app.put('/api/stocktakes/:id/diffs/:diffId', (req, res) => handle(res, () => st.updateDiff(Number(req.params.id), Number(req.params.diffId), req.body || {})));
  // 全部按建议处理：未处理的差异按规则填上原因与处理方式
  app.post('/api/stocktakes/:id/diffs/apply-suggestions', (req, res) => handle(res, () => st.applySuggestions(Number(req.params.id))));
  app.post('/api/stocktakes/:id/recount', (req, res) => handle(res, () => st.recount(Number(req.params.id), req.body || {})));
  app.post('/api/stocktakes/:id/review-confirm', (req, res) => handle(res, () => st.reviewConfirm(Number(req.params.id))));
  app.post('/api/stocktakes/:id/withdraw-confirm', (req, res) => handle(res, () => st.withdrawConfirm(Number(req.params.id))));
  app.get('/api/stocktakes/:id/report', (req, res) => csv(res, () => st.report(Number(req.params.id))));

  // ---------------- 年度在用设备资产核对 ----------------
  app.get('/api/asset-checks', (req, res) => handle(res, () => st.listAssetChecks(Number(req.query.year) || new Date().getFullYear())));
  app.post('/api/asset-checks/:id/result', (req, res) => handle(res, () => st.assetCheckResult(Number(req.params.id), req.body || {})));

}
