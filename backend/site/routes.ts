// --------------------------------------------
// 现场运维接口（S6）。权限点见 backend/auth/routePermissions.ts；
// 记录级的细分（执行人、实施负责人、讲师、责任人、驻场、运维负责人）在服务内判断。
// --------------------------------------------
import type { Express, Response } from 'express';
import { FlowError } from '../flow/common';
import type { SiteServices } from './index';

const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
const flag = (v: unknown) => v === '1' || v === 'true' || v === true;

export function registerSiteRoutes(app: Express, s: SiteServices, afterCommit: () => void) {
  const handle = (res: Response, fn: () => unknown) => {
    try {
      const out = fn();
      afterCommit();
      res.json(out ?? { success: true });
    } catch (e: any) {
      s.acceptance.pendingRecheck.clear();
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: '数据冲突，请刷新后重试' });
      console.error('现场运维接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };
  const file = (res: Response, fn: () => { file_name: string; buffer?: Buffer; text?: string; type: string; inline?: boolean }) => {
    try {
      const out = fn();
      res.setHeader('Content-Type', out.type);
      res.setHeader('Content-Disposition', `${out.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(out.file_name)}`);
      res.send(out.buffer ?? out.text);
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
      console.error('现场运维导出失败', e);
      res.status(500).json({ error: '导出失败' });
    }
  };
  const html = (res: Response, name: string, fn: () => string) => file(res, () => ({ file_name: `${name}.html`, text: fn(), type: 'text/html; charset=utf-8', inline: true }));
  const zip = (res: Response, fn: () => { file_name: string; buffer: Buffer }) => file(res, () => ({ ...fn(), type: 'application/zip' }));
  const id = (v: string) => Number(v);

  // ---------------- 运维档案、安装位置、设备类别、设备运行状态 ----------------
  app.get('/api/site-profiles', (_req, res) => handle(res, () => s.profiles.listProfiles()));
  app.get('/api/site-profiles/:tid', (req, res) => handle(res, () => s.profiles.getProfile(id(req.params.tid))));
  app.put('/api/site-profiles/:tid', (req, res) => handle(res, () => s.profiles.saveProfile(id(req.params.tid), req.body || {}, { transfer_open_work: flag(req.body?.transfer_open_work) })));
  app.get('/api/site-profiles/:tid/open-work', (req, res) => handle(res, () => s.profiles.openWorkOf(id(req.params.tid), Number(req.query.engineer_id))));
  app.get('/api/site-locations', (req, res) => handle(res, () => s.profiles.listLocations(Number(req.query.terminal_customer_id), { includeDisabled: flag(req.query.all) })));
  app.post('/api/site-locations', (req, res) => handle(res, () => s.profiles.saveLocation(null, req.body || {})));
  app.put('/api/site-locations/:id', (req, res) => handle(res, () => s.profiles.saveLocation(id(req.params.id), req.body || {})));
  app.put('/api/products/:id/device-category', (req, res) => handle(res, () => s.profiles.setDeviceCategory(id(req.params.id), req.body?.device_category)));
  app.get('/api/devices/:id/site', (req, res) => handle(res, () => s.profiles.deviceSiteView(id(req.params.id))));
  app.post('/api/devices/:id/site-move', (req, res) => handle(res, () => s.profiles.moveDevice(id(req.params.id), req.body || {})));
  app.post('/api/devices/:id/suspend', (req, res) => handle(res, () => s.profiles.suspend(id(req.params.id), req.body || {})));
  app.post('/api/devices/:id/resume', (req, res) => handle(res, () => s.profiles.resume(id(req.params.id))));
  app.post('/api/devices/:id/withdraw', (req, res) => handle(res, () => s.profiles.withdraw(id(req.params.id), req.body || {})));
  app.get('/api/system-settings/emergency-plan', (_req, res) => handle(res, () => s.settings.emergencyPlan()));
  app.put('/api/system-settings/emergency-plan', (req, res) => handle(res, () => s.settings.saveEmergencyPlan(num(req.body?.attachment_id))));
  app.get('/api/system-settings/inspection-confirm-mode', (_req, res) => handle(res, () => s.maintenance.confirmModeSetting()));
  app.put('/api/system-settings/inspection-confirm-mode', (req, res) => handle(res, () => s.maintenance.saveConfirmModeSetting(req.body?.value)));

  // ---------------- 安装验收 ----------------
  app.get('/api/acceptances', (req, res) => handle(res, () => s.acceptance.list({ sales_contract_id: num(req.query.sales_contract_id), terminal_customer_id: num(req.query.terminal_customer_id), status: (req.query.status as string) || null, mine: flag(req.query.mine) })));
  app.get('/api/acceptances/contracts', (req, res) => handle(res, () => s.acceptance.contracts({ terminal_customer_id: num(req.query.terminal_customer_id) })));
  app.get('/api/acceptance-tests', (_req, res) => handle(res, () => s.acceptance.testTemplate()));
  app.put('/api/acceptance-tests', (req, res) => handle(res, () => s.acceptance.saveTestTemplate(req.body?.tests ?? req.body)));
  app.get('/api/acceptances/candidates', (req, res) => handle(res, () => s.acceptance.candidates(Number(req.query.sales_contract_id))));
  app.get('/api/acceptances/:id', (req, res) => handle(res, () => s.acceptance.view(id(req.params.id))));
  app.post('/api/acceptances', (req, res) => handle(res, () => s.acceptance.create(req.body || {})));
  app.put('/api/acceptances/:id', (req, res) => handle(res, () => s.acceptance.update(id(req.params.id), req.body || {})));
  app.post('/api/acceptances/:id/trial', (req, res) => handle(res, () => s.acceptance.trial(id(req.params.id))));
  app.post('/api/acceptances/:id/request-confirm', (req, res) => handle(res, () => s.acceptance.requestConfirm(id(req.params.id), req.body || {})));
  app.post('/api/acceptances/:id/revoke', (req, res) => handle(res, () => s.acceptance.revoke(id(req.params.id), req.body?.reason)));

  // ---------------- 检查项、SOP 作业卡、计划规则、计划 ----------------
  app.get('/api/check-items', (req, res) => handle(res, () => s.maintenance.listCheckItems({ device_category: (req.query.device_category as string) || null, kind: (req.query.kind as string) || null, all: flag(req.query.all) })));
  app.post('/api/check-items', (req, res) => handle(res, () => s.maintenance.saveCheckItem(null, req.body || {})));
  app.post('/api/check-items/reset-preset', (req, res) => handle(res, () => s.maintenance.resetCheckItemsToPreset(String(req.body?.device_category ?? ''), String(req.body?.kind ?? ''))));
  app.put('/api/check-items/:id', (req, res) => handle(res, () => s.maintenance.saveCheckItem(id(req.params.id), req.body || {})));
  app.get('/api/sop-guides', (req, res) => handle(res, () => s.maintenance.listSopGuides({ device_category: (req.query.device_category as string) || null, kind: (req.query.kind as string) || null })));
  app.get('/api/sop-guides/:category/:kind', (req, res) => handle(res, () => s.maintenance.getSopGuide(req.params.category, req.params.kind)));
  app.put('/api/sop-guides', (req, res) => handle(res, () => s.maintenance.saveSopGuide(req.body || {})));
  app.get('/api/plan-rules', (_req, res) => handle(res, () => s.maintenance.listPlanRules()));
  app.put('/api/plan-rules', (req, res) => handle(res, () => s.maintenance.savePlanRules(req.body?.rules ?? req.body)));
  app.get('/api/annual-plan', (req, res) => handle(res, () => {
    const r = s.reports.annualPlan(Number(req.query.year) || Number(new Date().getFullYear()) + 1);
    return { year: r.year, rows: r.rows };
  }));
  app.get('/api/annual-plan/export', (req, res) => file(res, () => {
    const r = s.reports.annualPlan(Number(req.query.year) || Number(new Date().getFullYear()) + 1);
    return { file_name: `HW-TZ-04 ${r.year} 年度运维计划.csv`, text: r.csv, type: 'text/csv; charset=utf-8' };
  }));
  app.get('/api/maintenance-plans', (req, res) => handle(res, () => s.maintenance.listPlans({ engineer_id: num(req.query.engineer_id), status: (req.query.status as string) || null, terminal_customer_id: num(req.query.terminal_customer_id), kind: (req.query.kind as string) || null, mine: flag(req.query.mine) })));
  app.post('/api/maintenance-plans/generate', (_req, res) => handle(res, () => s.maintenance.generatePlans()));
  app.post('/api/maintenance-plans/special', (req, res) => handle(res, () => s.maintenance.createSpecialPlan(Number(req.body?.device_id), req.body || {})));
  app.post('/api/maintenance-plans/batch-reassign', (req, res) => handle(res, () => s.maintenance.batchReassign(req.body || {})));
  app.post('/api/maintenance-plans/batch-adjust', (req, res) => handle(res, () => s.maintenance.batchAdjust(req.body || {})));
  app.post('/api/maintenance-plans/:id/reassign', (req, res) => handle(res, () => s.maintenance.reassignPlan(id(req.params.id), Number(req.body?.to_user_id), req.body?.reason)));
  app.post('/api/maintenance-plans/:id/adjust', (req, res) => handle(res, () => s.maintenance.adjustPlan(id(req.params.id), req.body || {})));

  // ---------------- 巡查养护记录 ----------------
  app.get('/api/inspection-records', (req, res) => handle(res, () => s.maintenance.listRecords({ device_id: num(req.query.device_id), terminal_customer_id: num(req.query.terminal_customer_id), kind: (req.query.kind as string) || null, status: (req.query.status as string) || null, mine: flag(req.query.mine), month: (req.query.month as string) || null })));
  app.post('/api/inspection-records/start', (req, res) => handle(res, () => s.maintenance.startRecord(req.body || {})));
  app.post('/api/inspection-records/batch-complete', (req, res) => handle(res, () => s.maintenance.batchComplete(req.body || {})));
  app.post('/api/inspection-records/not-found', (req, res) => handle(res, () => s.maintenance.notFound(req.body || {})));
  app.get('/api/inspection-records/:id', (req, res) => handle(res, () => s.maintenance.recordView(id(req.params.id))));
  app.get('/api/inspection-records/:id/print', (req, res) => html(res, `巡查养护记录-${req.params.id}`, () => s.maintenance.printRecord(id(req.params.id))));
  app.put('/api/inspection-records/:id', (req, res) => handle(res, () => s.maintenance.saveRecord(id(req.params.id), req.body || {})));
  app.post('/api/inspection-records/:id/attachments', (req, res) => handle(res, () => s.maintenance.addRecordAttachments(id(req.params.id), req.body?.photo_ids ?? [])));
  app.post('/api/inspection-records/:id/submit', (req, res) => handle(res, () => s.maintenance.submitRecord(id(req.params.id), req.body || {})));
  app.post('/api/inspection-records/:id/correct', (req, res) => handle(res, () => s.maintenance.correctRecord(id(req.params.id), req.body || {})));
  app.post('/api/inspection-records/:id/void', (req, res) => handle(res, () => s.maintenance.voidRecord(id(req.params.id), req.body?.reason)));

  // ---------------- 院方确认 ----------------
  app.get('/api/site-confirmations', (req, res) => handle(res, () => s.confirm.list(String(req.query.biz_type || ''), Number(req.query.biz_id))));
  app.post('/api/site-confirmations', (req, res) => handle(res, () => s.confirm.request(req.body || {})));
  // 按批确认（WP2）：同一医院的一批巡查养护记录一次签名或一条短信
  app.post('/api/site-confirmations/batch', (req, res) => handle(res, () => {
    if (String(req.body?.biz_type ?? 'INSPECTION') !== 'INSPECTION') throw new FlowError(400, '批量确认只支持巡查养护记录');
    return s.confirm.requestBatch({ ...(req.body || {}), biz_type: 'INSPECTION' });
  }));
  app.post('/api/site-confirmations/:id/resend', (req, res) => handle(res, () => {
    s.settings.assertCanHandleConfirmation(s.confirm.batchMembers(id(req.params.id)));
    return s.confirm.resend(id(req.params.id));
  }));
  app.post('/api/site-confirmations/:id/close-unconfirmed', (req, res) => handle(res, () => {
    s.settings.assertCanHandleConfirmation(s.confirm.batchMembers(id(req.params.id)));
    return s.confirm.closeUnconfirmed(id(req.params.id), req.body?.note);
  }));
  app.get('/api/public/confirm/:token', (req, res) => handle(res, () => s.confirm.publicView(req.params.token)));
  app.post('/api/public/confirm/:token', (req, res) => handle(res, () => s.confirm.publicAct(req.params.token, req.body || {})));

  // ---------------- 异常跟踪 ----------------
  app.get('/api/site-issues', (req, res) => handle(res, () => s.issues.list({ status: (req.query.status as string) || null, mine: flag(req.query.mine), terminal_customer_id: num(req.query.terminal_customer_id), device_id: num(req.query.device_id) })));
  app.get('/api/site-issues/:id', (req, res) => handle(res, () => s.issues.view(id(req.params.id))));
  app.post('/api/site-issues', (req, res) => handle(res, () => s.issues.createIssue({ ...(req.body || {}), source: 'MANUAL' })));
  app.post('/api/site-issues/:id/close', (req, res) => handle(res, () => s.issues.close(id(req.params.id), req.body || {})));
  app.post('/api/site-issues/:id/to-repair', (req, res) => handle(res, () => s.issues.toRepair(id(req.params.id))));
  app.post('/api/site-issues/:id/transfer', (req, res) => handle(res, () => s.issues.transfer(id(req.params.id), Number(req.body?.to_user_id), req.body?.reason)));
  app.post('/api/site-issues/:id/adjust-due', (req, res) => handle(res, () => s.issues.adjustDue(id(req.params.id), req.body?.due_date, req.body?.reason)));

  // ---------------- 维修：时限、现场 / 返厂、送修单 ----------------
  app.get('/api/system-settings/repair-sla', (_req, res) => handle(res, () => s.repairOps.sla()));
  app.put('/api/system-settings/repair-sla', (req, res) => handle(res, () => s.repairOps.saveSla(req.body || {})));
  app.get('/api/repair-level-rules', (_req, res) => handle(res, () => s.repairOps.levelRules()));
  app.put('/api/repair-level-rules', (req, res) => handle(res, () => s.repairOps.saveLevelRules(req.body?.rules ?? req.body)));
  app.get('/api/repairs/:id/site', (req, res) => handle(res, () => s.repairOps.view(id(req.params.id))));
  app.post('/api/repairs/:id/respond', (req, res) => handle(res, () => s.repairOps.respond(id(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/onsite', (req, res) => handle(res, () => s.repairOps.onsite(id(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/hold', (req, res) => handle(res, () => s.repairOps.hold(id(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/resume', (req, res) => handle(res, () => s.repairOps.resume(id(req.params.id))));
  app.post('/api/repairs/:id/recover', (req, res) => handle(res, () => s.repairOps.recover(id(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/set-level', (req, res) => handle(res, () => s.repairOps.setLevel(id(req.params.id), Number(req.body?.level), req.body?.reason)));
  app.post('/api/repairs/:id/set-mode', (req, res) => handle(res, () => s.repairOps.setMode(id(req.params.id), req.body || {})));
  app.post('/api/repairs/:id/reassign', (req, res) => handle(res, () => s.repairOps.reassign(id(req.params.id), Number(req.body?.to_user_id), req.body?.reason)));
  app.post('/api/repairs/:id/cancel', (req, res) => handle(res, () => s.repairOps.cancel(id(req.params.id), req.body?.reason)));
  app.post('/api/repairs/:id/depot-complete', (req, res) => handle(res, () => s.repairOps.depotComplete(id(req.params.id), req.body || {})));
  app.get('/api/repair-outs', (req, res) => handle(res, () => s.repairOps.listOuts({ status: (req.query.status as string) || null, ticket_id: num(req.query.ticket_id) })));
  app.post('/api/repair-outs', (req, res) => handle(res, () => s.repairOps.createOut(req.body || {})));
  app.post('/api/repair-outs/:id/send', (req, res) => handle(res, () => s.repairOps.sendOut(id(req.params.id), req.body || {})));
  app.post('/api/repair-outs/:id/return', (req, res) => handle(res, () => s.repairOps.returnOut(id(req.params.id), req.body || {})));

  // ---------------- 培训考核、新进人员 ----------------
  app.get('/api/exam-items', (_req, res) => handle(res, () => s.training.examItems()));
  app.put('/api/exam-items', (req, res) => handle(res, () => s.training.saveExamItems(req.body?.items ?? req.body)));
  app.get('/api/quiz-questions', (_req, res) => handle(res, () => s.training.quizQuestions()));
  app.put('/api/quiz-questions', (req, res) => handle(res, () => s.training.saveQuizQuestions(req.body?.questions ?? req.body)));
  app.get('/api/trainings', (req, res) => handle(res, () => s.training.list({ terminal_customer_id: num(req.query.terminal_customer_id), mine: flag(req.query.mine) })));
  app.get('/api/trainings/:id', (req, res) => handle(res, () => s.training.view(id(req.params.id))));
  app.get('/api/trainings/:id/print', (req, res) => html(res, `培训签到-${req.params.id}`, () => s.training.printSignin(id(req.params.id))));
  app.post('/api/trainings', (req, res) => handle(res, () => s.training.create(req.body || {})));
  app.post('/api/trainings/:id/photos', (req, res) => handle(res, () => s.training.addPhotos(id(req.params.id), req.body?.photo_ids ?? [])));
  app.post('/api/trainings/:id/attachments', (req, res) => handle(res, () => s.training.addAttachments(id(req.params.id), req.body?.attachment_ids ?? [])));
  app.put('/api/trainings/:id/quiz-setting', (req, res) => handle(res, () => s.training.setQuizEnabled(id(req.params.id), Boolean(req.body?.quiz_enabled))));
  app.post('/api/trainings/:id/attendees', (req, res) => handle(res, () => s.training.addAttendee(id(req.params.id), req.body || {})));
  app.post('/api/trainings/:id/batch-score', (req, res) => handle(res, () => s.training.batchScore(id(req.params.id), req.body || {})));
  app.post('/api/training-attendees/:id/void', (req, res) => handle(res, () => s.training.voidAttendee(id(req.params.id), req.body?.reason)));
  app.post('/api/training-attendees/:id/scores', (req, res) => handle(res, () => s.training.score(id(req.params.id), req.body || {})));
  app.post('/api/training-attendees/:id/evidence', (req, res) => handle(res, () => s.training.addAttendeeEvidence(id(req.params.id), req.body || {})));
  app.post('/api/exam-scores/:id/correct', (req, res) => handle(res, () => s.training.correctScore(id(req.params.id), req.body || {})));
  app.get('/api/public/trainings/:token', (req, res) => handle(res, () => s.training.publicInfo(req.params.token)));
  app.post('/api/public/trainings/:token/signin', (req, res) => handle(res, () => s.training.publicSignin(req.params.token, req.body || {})));
  app.post('/api/public/trainings/:token/quiz', (req, res) => handle(res, () => s.training.publicSubmitQuiz(req.params.token, req.body || {})));
  app.get('/api/new-staff', (req, res) => handle(res, () => s.training.listNewStaff(num(req.query.terminal_customer_id))));
  app.post('/api/new-staff', (req, res) => handle(res, () => s.training.registerNewStaff(req.body || {})));

  // ---------------- SPD 对接核查 ----------------
  app.get('/api/spd-checks', (req, res) => handle(res, () => s.spd.list({ month: (req.query.month as string) || null, terminal_customer_id: num(req.query.terminal_customer_id), mine: flag(req.query.mine) })));
  app.get('/api/spd-checks/:id', (req, res) => handle(res, () => s.spd.get(id(req.params.id))));
  app.put('/api/spd-checks/:id', (req, res) => handle(res, () => s.spd.save(id(req.params.id), req.body || {}, false)));
  app.post('/api/spd-checks/:id/submit', (req, res) => handle(res, () => s.spd.save(id(req.params.id), req.body || {}, true)));
  app.post('/api/spd-checks/:id/to-issue', (req, res) => handle(res, () => s.spd.toIssue(id(req.params.id), req.body || {})));

  // ---------------- 考核看板、证据包、月报、台账 ----------------
  app.get('/api/assessment/board', (req, res) => handle(res, () => s.reports.board({ from: req.query.from, to: req.query.to, terminal_customer_id: num(req.query.terminal_customer_id) })));
  app.get('/api/assessment/evidence', (req, res) => zip(res, () => s.reports.evidence({ terminal_customer_id: Number(req.query.terminal_customer_id), from: req.query.from, to: req.query.to })));
  app.get('/api/monthly-reports', (_req, res) => handle(res, () => s.reports.listMonthly()));
  app.get('/api/monthly-reports/:month', (req, res) => handle(res, () => s.reports.getMonthly(monthParam(req.params.month))));
  app.put('/api/monthly-reports/:month', (req, res) => handle(res, () => s.reports.updateMonthly(monthParam(req.params.month), req.body || {})));
  app.post('/api/monthly-reports/:month/regenerate', (req, res) => handle(res, () => {
    s.reports.generateMonthly(monthParam(req.params.month));
    return s.reports.getMonthly(req.params.month);
  }));
  app.post('/api/monthly-reports/:month/finalize', (req, res) => handle(res, () => s.reports.finalizeMonthly(monthParam(req.params.month))));
  app.post('/api/monthly-reports/:month/reopen', (req, res) => handle(res, () => s.reports.reopenMonthly(monthParam(req.params.month), req.body?.reason)));
  app.get('/api/monthly-reports/:month/print', (req, res) => html(res, `运维月报-${req.params.month}`, () => s.reports.printMonthly(monthParam(req.params.month))));
  app.get('/api/ledgers/:code', (req, res) => zip(res, () => s.reports.ledger(String(req.params.code).toLowerCase(), { from: req.query.from, to: req.query.to, terminal_customer_id: num(req.query.terminal_customer_id) })));
}

const monthParam = (m: string) => {
  if (!/^\d{4}-\d{2}$/.test(m)) throw new FlowError(400, '月份格式为 YYYY-MM');
  return m;
};
