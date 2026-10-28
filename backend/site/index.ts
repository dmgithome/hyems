// --------------------------------------------
// 现场运维（S6）入口：server.ts 调用 setupSite 建服务、接院方确认回调、注册接口
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { CAUSE_LABELS } from '../../shared/domain/repairSla';
import { validateConfirmBatch } from '../../shared/domain/siteOps';
import { localDate } from '../../shared/domain/workCalendar';
import { FlowError } from '../flow/common';
import { AcceptanceService } from './acceptance';
import { SiteConfirmService } from './confirm';
import { SiteCore, type SiteDeps } from './core';
import { IssueService, MaintenanceService } from './maintenance';
import { ProfileService } from './profiles';
import { RepairOps } from './repairOps';
import { ReportService } from './reports';
import { registerSiteRoutes } from './routes';
import { SpdService, TrainingService } from './training';

export { initSiteSchema } from './schema';
export { runSiteJobsAt, runSiteDaily, startSiteJobs } from './scheduler';
export type { SiteDeps } from './core';

/** 设置项与跨业务的权限判断 */
export class SiteSettings extends SiteCore {
  canRequest!: (bizType: string, bizId: number) => void;

  emergencyPlan() {
    const id = Number((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'emergency_plan_attachment_id'`).get() as any)?.value) || null;
    const a = id ? (this.db.prepare('SELECT id, file_name, uploaded_at FROM attachments WHERE id = ? AND deleted_at IS NULL').get(id) as any) : null;
    return { attachment_id: a?.id ?? null, file_name: a?.file_name ?? null, uploaded_at: a?.uploaded_at ?? null };
  }

  saveEmergencyPlan(attachmentId: number | null) {
    if (attachmentId && !this.db.prepare(`SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL`).get(attachmentId)) throw new FlowError(400, '附件不存在');
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('emergency_plan_attachment_id', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(attachmentId ? String(attachmentId) : '', this.actor().id, this.now());
    return this.emergencyPlan();
  }

  /** 重发、未确认关闭：与发起确认同样的处理人校验（按批：批内每条都须能处理） */
  assertCanHandleConfirmation(members: Array<{ biz_type: string; biz_id: number }>) {
    if (!members.length) throw new FlowError(404, '确认记录不存在');
    for (const c of members) this.canRequest(c.biz_type, c.biz_id);
  }
}

export interface SiteServices {
  profiles: ProfileService;
  confirm: SiteConfirmService;
  maintenance: MaintenanceService;
  issues: IssueService;
  acceptance: AcceptanceService;
  repairOps: RepairOps;
  training: TrainingService;
  spd: SpdService;
  reports: ReportService;
  settings: SiteSettings;
}

export function setupSite(app: Express, db: Database.Database, deps: SiteDeps & { flushRechecks(): void }): SiteServices {
  const profiles = new ProfileService(db, deps);
  const confirm = new SiteConfirmService(db, deps);
  const issues = new IssueService(db, deps);
  const maintenance = new MaintenanceService(db, deps);
  const acceptance = new AcceptanceService(db, deps);
  const repairOps = new RepairOps(db, deps);
  const training = new TrainingService(db, deps);
  const spd = new SpdService(db, deps);
  const reports = new ReportService(db, deps);
  const settings = new SiteSettings(db, deps);
  Object.assign(maintenance, { confirm, issues });
  Object.assign(acceptance, { confirm, profiles, issues });
  Object.assign(repairOps, { confirm, profiles });
  Object.assign(spd, { issues });
  Object.assign(reports, { profiles, maintenance, training, repairOps });

  // ---------------- 院方确认回调 ----------------
  const record = (id: number) => {
    const r = db.prepare('SELECT * FROM inspection_records WHERE id = ?').get(id) as any;
    if (!r) throw new FlowError(404, '巡查养护记录不存在');
    return r;
  };
  confirm.register('INSPECTION', {
    summary: (id) => {
      const v = maintenance.recordView(id);
      const ng = v.items.filter((it: any) => it.result === 'NG');
      return {
        title: `${v.kind_label} ${v.record_no}`, device: `${v.model_name ?? ''} ${v.device_sn ?? ''}`.trim(),
        date: v.submitted_at ? localDate(Date.parse(v.submitted_at), deps.calendar()) : '',
        lines: ng.length ? ng.map((it: any) => `异常：${it.name}${it.description ? `（${it.description}）` : ''}`) : [`${v.items.length} 项检查全部正常`],
        terminal_customer_id: v.terminal_customer_id, engineer_id: v.engineer_id, has_issue: ng.length > 0,
      };
    },
    validateBatch: (ids) => {
      const rows = ids.map((id) => record(id));
      const v = validateConfirmBatch(rows);
      if (v.length) throw new FlowError(rows.some((r) => r.status !== 'PENDING_CONFIRM') ? 409 : 400, v[0].message, v);
    },
    assertCanRequest: (id) => {
      const r = record(id);
      if (r.status !== 'PENDING_CONFIRM') throw new FlowError(409, r.status === 'DRAFT' ? '请先提交记录' : '记录不在待院方确认状态');
      if (r.engineer_id !== maintenance.me().id && !maintenance.isOpsLead()) throw new FlowError(403, '只有执行人或运维负责人可以发起确认');
    },
    done: (id, result) => {
      db.prepare(`UPDATE inspection_records SET status = ? WHERE id = ? AND status = 'PENDING_CONFIRM'`).run(result, id);
    },
  });
  confirm.register('REPAIR', {
    summary: (id) => {
      const t = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(id) as any;
      if (!t) throw new FlowError(404, '维修工单不存在');
      return {
        title: `维修工单 ${t.ticket_no}`, device: `${t.product_name ?? ''} ${t.device_sn ?? ''}`.trim(),
        date: t.recovered_at ? localDate(Date.parse(t.recovered_at), deps.calendar()) : '',
        lines: [`故障：${t.symptom || t.issue_description || ''}`, ...(t.cause_code ? [`原因：${CAUSE_LABELS[t.cause_code] ?? t.cause_code}`] : []), ...(t.measure ? [`处理：${t.measure}`] : []), '设备已恢复使用'],
        terminal_customer_id: t.terminal_customer_id, engineer_id: t.technician_id ?? repairOps.engineerOf(t.terminal_customer_id),
      };
    },
    assertCanRequest: (id) => repairOps.assertCanConfirm(id),
    done: (id, result, info) => repairOps.closedByConfirm(id, result, info),
  });
  confirm.register('ACCEPTANCE', {
    summary: (id) => acceptance.summary(id),
    assertCanRequest: (id) => acceptance.assertCanConfirm(id),
    done: (id, result) => acceptance.confirmed(id, result),
  });
  settings.canRequest = (bizType, bizId) => {
    if (bizType === 'INSPECTION') {
      const r = record(bizId);
      if (r.engineer_id !== maintenance.me().id && !maintenance.isOpsLead()) throw new FlowError(403, '只有执行人或运维负责人可以操作');
    } else if (bizType === 'REPAIR') repairOps.assertCanConfirm(bizId);
    else if (bizType === 'ACCEPTANCE') acceptance.assertCanConfirm(bizId);
    else throw new FlowError(400, '确认对象类型不合法');
  };

  const services: SiteServices = { profiles, confirm, maintenance, issues, acceptance, repairOps, training, spd, reports, settings };
  // 事务提交后：验收结论影响的销售合同重新判断 S2 自动环节
  const afterCommit = () => {
    const ids = Array.from(acceptance.pendingRecheck);
    acceptance.pendingRecheck.clear();
    for (const id of ids) deps.recheck('SALES', id);
    deps.flushRechecks();
  };
  registerSiteRoutes(app, services, afterCommit);
  return services;
}

