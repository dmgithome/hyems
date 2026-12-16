// --------------------------------------------
// 合同流程接口（S2）
// 权限点由 auth/routePermissions.ts 统一拦截；“只有处理人 / 发起人”等按数据判断的规则在引擎里。
// --------------------------------------------
import type { Express, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import { AUTO_CONDITIONS, CONTRACT_DATE_FIELDS, type FlowStepConfig } from '../../shared/domain/contractFlow';
import { dailyWorkHours } from '../../shared/domain/workCalendar';
import { currentUser, scopeCanSee, scopeFilter, validateContractOwner, writeOrgLog } from '../auth';
import { FlowError, nowIso, transferOwnerTasks, type ContractKindCode } from './common';
import type { FlowEngine } from './engine';
import { FlowViews } from './views';

export const parseContractType = (raw: unknown): ContractKindCode => {
  const v = String(raw || '').toUpperCase();
  if (v !== 'PURCHASE' && v !== 'SALES') throw new FlowError(400, '合同类型只能是采购或销售');
  return v;
};

const contractTable = (type: ContractKindCode) => (type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const scopedEntity = (type: ContractKindCode) => (type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT');

export function registerFlowRoutes(app: Express, db: Database.Database, engine: FlowEngine) {
  const views = new FlowViews(engine);

  /** 统一错误处理；处理完后在事务外补做变更生效后的自动环节判断 */
  const handle = (res: Response, fn: () => unknown) => {
    try {
      const result = fn();
      engine.flushRechecks();
      res.json(result ?? { success: true });
    } catch (e: any) {
      engine.pendingRecheck.clear();
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      console.error('合同流程接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };

  const contractParams = (req: Request) => {
    const type = parseContractType(req.params.type);
    const id = Number(req.params.id);
    if (!engine.ops.info(type, id)) throw new FlowError(404, '合同不存在');
    return { type, id };
  };

  const axisOfTask = (taskId: number) => {
    const task = engine.getTask(taskId);
    return task ? views.axis(task.contract_type, task.contract_id) : { success: true };
  };

  // ---------------- 配置 ----------------
  app.get('/api/contract-flows/conditions', (_req, res) => {
    res.json({ conditions: AUTO_CONDITIONS, date_fields: CONTRACT_DATE_FIELDS });
  });

  app.get('/api/contract-flows/config/:contractType', (req, res) => handle(res, () => {
    const type = parseContractType(req.params.contractType);
    return { contract_type: type, steps: engine.configSteps(type), settings: engine.settings(type), conditions: AUTO_CONDITIONS, date_fields: CONTRACT_DATE_FIELDS };
  }));

  app.put('/api/contract-flows/config/:contractType', (req, res) => handle(res, () => {
    const type = parseContractType(req.params.contractType);
    const steps = (Array.isArray(req.body?.steps) ? req.body.steps : []) as FlowStepConfig[];
    engine.saveConfig(type, steps, req.body?.settings ?? { change_step_seqs: 'ALL' });
    return { contract_type: type, steps: engine.configSteps(type), settings: engine.settings(type) };
  }));

  // ---------------- 工作日历 ----------------
  const calendarView = () => {
    const cal = engine.calendar();
    const days = db.prepare('SELECT date, is_workday, remark FROM work_calendar_days ORDER BY date').all() as any[];
    return {
      segments: cal.segments, workdays: cal.workdays, utc_offset_minutes: cal.utcOffsetMinutes, daily_work_hours: dailyWorkHours(cal),
      days: days.map((d) => ({ date: d.date, is_workday: Boolean(d.is_workday), remark: d.remark })),
    };
  };
  const upsertDays = (days: unknown) => {
    if (!Array.isArray(days)) return;
    const ins = db.prepare('INSERT INTO work_calendar_days (date, is_workday, remark) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET is_workday = excluded.is_workday, remark = excluded.remark');
    const del = db.prepare('DELETE FROM work_calendar_days WHERE date = ?');
    for (const d of days as any[]) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d?.date))) throw new FlowError(400, `日期格式不正确：${d?.date}`);
      if (d.is_workday === null || d.is_workday === undefined) del.run(d.date);
      else ins.run(d.date, d.is_workday ? 1 : 0, d.remark ?? null);
    }
  };

  app.get('/api/work-calendar', (_req, res) => res.json(calendarView()));

  app.put('/api/work-calendar', (req, res) => handle(res, () => {
    const { segments, workdays, days } = req.body || {};
    const validSegments = Array.isArray(segments) && segments.length > 0 && segments.every((s: any) =>
      Array.isArray(s) && s.length === 2 && /^\d{2}:\d{2}$/.test(s[0]) && /^\d{2}:\d{2}$/.test(s[1]) && s[0] < s[1]);
    if (!validSegments) throw new FlowError(400, '工作时段格式不正确，如 09:00～12:00');
    if (!Array.isArray(workdays) || workdays.some((d: any) => !Number.isInteger(d) || d < 1 || d > 7)) throw new FlowError(400, '工作日只能是周一到周日');
    db.transaction(() => {
      db.prepare('UPDATE work_calendar_settings SET segments_json = ?, default_workdays = ?, updated_by = ?, updated_at = ? WHERE id = 1')
        .run(JSON.stringify(segments), JSON.stringify(workdays), currentUser()?.id ?? null, nowIso());
      upsertDays(days);
    })();
    return calendarView();
  }));

  app.post('/api/work-calendar/import', (req, res) => handle(res, () => {
    db.transaction(() => upsertDays(req.body?.days))();
    return calendarView();
  }));

  // ---------------- 合同流程操作 ----------------
  app.get('/api/contracts/:type/:id/flow', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    return views.axis(type, id);
  }));

  app.post('/api/contracts/:type/:id/flow/preview', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    return engine.preview(type, id);
  }));

  app.post('/api/contracts/:type/:id/flow/submit', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    engine.submit(type, id, { urgent: Boolean(req.body?.urgent) });
    return views.axis(type, id);
  }));

  app.post('/api/contracts/:type/:id/flow/withdraw', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    engine.withdraw(type, id);
    return views.axis(type, id);
  }));

  app.post('/api/contracts/:type/:id/flow/urge', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    const r = engine.urge(type, id);
    return { ...views.axis(type, id), urge_count: r.urge_count };
  }));

  app.post('/api/contracts/:type/:id/flow/offline-approval', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    engine.offlineApproval(type, id, {
      task_id: Number(req.body?.task_id),
      approver_name: String(req.body?.approver_name ?? ''),
      approved_date: String(req.body?.approved_date ?? ''),
      comment: req.body?.comment ?? null,
    });
    return views.axis(type, id);
  }));

  app.post('/api/contracts/:type/:id/flow/intervene', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    const action = String(req.body?.action || '').toUpperCase();
    if (!['REASSIGN', 'SKIP', 'RETURN'].includes(action)) throw new FlowError(400, '干预方式只能是换人、跳过或退回');
    engine.intervene(type, id, {
      action: action as 'REASSIGN' | 'SKIP' | 'RETURN',
      task_id: Number(req.body?.task_id),
      to_user_id: req.body?.to_user_id != null ? Number(req.body.to_user_id) : undefined,
      to_seq: req.body?.to_seq != null ? Number(req.body.to_seq) : undefined,
      reason: String(req.body?.reason ?? ''),
    });
    return views.axis(type, id);
  }));

  app.post('/api/contracts/:type/:id/revoke-approval', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    engine.requestRevokeApproval(type, id, String(req.body?.reason ?? ''));
    return views.axis(type, id);
  }));

  app.get('/api/contracts/:type/:id/change-requests', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    return views.axis(type, id).change_requests;
  }));

  app.post('/api/change-requests/:id/withdraw', (req, res) => handle(res, () => {
    const cr = engine.getChangeRequest(Number(req.params.id));
    if (!cr) throw new FlowError(404, '申请不存在');
    const row = db.prepare(`SELECT * FROM ${contractTable(cr.contract_type)} WHERE id = ?`).get(cr.contract_id);
    if (!scopeCanSee(scopedEntity(cr.contract_type), row)) throw new FlowError(404, '申请不存在');
    engine.withdrawChangeRequest(cr.id);
    return views.axis(cr.contract_type, cr.contract_id);
  }));

  // ---------------- 跟进记录 ----------------
  app.post('/api/contracts/:type/:id/followups', (req, res) => handle(res, () => {
    const { type, id } = contractParams(req);
    const content = String(req.body?.content ?? '').trim();
    if (!content) throw new FlowError(400, '请填写跟进内容');
    const next = req.body?.next_action_at ? new Date(req.body.next_action_at) : null;
    if (next && Number.isNaN(next.getTime())) throw new FlowError(400, '下次跟进时间格式不正确');
    const me = currentUser()!;
    db.prepare(`
      INSERT INTO contract_followups (contract_type, contract_id, content, next_action_at, owner_id, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?)
    `).run(type, id, content, next ? next.toISOString() : null, me.id, me.id, nowIso());
    return views.axis(type, id);
  }));

  app.post('/api/followups/:id/done', (req, res) => handle(res, () => {
    const f = db.prepare('SELECT * FROM contract_followups WHERE id = ?').get(Number(req.params.id)) as any;
    if (!f) throw new FlowError(404, '跟进记录不存在');
    const me = currentUser()!;
    if (f.owner_id !== me.id) throw new FlowError(403, '只有记录人可以标记完成');
    if (f.status !== 'OPEN') throw new FlowError(409, '已标记完成');
    db.prepare(`UPDATE contract_followups SET status = 'DONE', done_at = ? WHERE id = ?`).run(nowIso(), f.id);
    return views.axis(f.contract_type, f.contract_id);
  }));

  // ---------------- 任务处理 ----------------
  const taskAction = (path: string, run: (taskId: number, body: any) => void) => {
    app.post(`/api/flow-tasks/:id/${path}`, (req, res) => handle(res, () => {
      const taskId = Number(req.params.id);
      run(taskId, req.body || {});
      return axisOfTask(taskId);
    }));
  };
  taskAction('approve', (id, b) => engine.approve(id, b.comment ?? null));
  taskAction('return', (id, b) => {
    const to = b.to === 'SUBMITTER' || b.to === 'OWNER' ? b.to : Number(b.to);
    if (typeof to === 'number' && !Number.isInteger(to)) throw new FlowError(400, '请选择退回到哪里');
    engine.returnTask(id, String(b.comment ?? ''), to);
  });
  taskAction('reject', (id, b) => engine.reject(id, String(b.comment ?? '')));
  taskAction('comment', (id, b) => engine.comment(id, String(b.comment ?? '')));
  taskAction('complete', (id, b) => engine.complete(id, b.comment ?? null));
  taskAction('manual-confirm', (id, b) => engine.manualConfirm(id, String(b.reason ?? '')));
  taskAction('transfer', (id, b) => engine.transfer(id, Number(b.to_user_id), String(b.reason ?? '')));
  taskAction('resubmit-step', (id, b) => engine.resubmitStep(id, b.comment ?? null));

  app.get('/api/flow-tasks', (req, res) => handle(res, () => views.myTasks(currentUser()!, req.query.box === 'done' ? 'done' : 'pending')));

  // ---------------- 合同跟踪、看板、日报 ----------------
  const visibleContracts = (type: ContractKindCode) => {
    const me = currentUser()!;
    const perm = type === 'PURCHASE' ? 'purchase_contract.view' : 'sales_contract.view';
    const rows = db.prepare(`SELECT * FROM ${contractTable(type)} ORDER BY id DESC`).all() as any[];
    // 无查看权限时只看与本人直接相关的合同（负责人、创建人、流程经办人）
    if (!me.permissions.has(perm)) {
      const mine = new Set((db.prepare(`SELECT DISTINCT contract_id FROM contract_flow_tasks WHERE contract_type = ? AND (handler_id = ? OR principal_id = ? OR done_by = ?)`).all(type, me.id, me.id, me.id) as any[]).map((r) => r.contract_id));
      return rows.filter((r) => r.owner_id === me.id || r.created_by_id === me.id || mine.has(r.id));
    }
    return scopeFilter(scopedEntity(type), rows);
  };

  app.get('/api/contract-tracking', (req, res) => handle(res, () => {
    const me = currentUser()!;
    const box = String(req.query.box || 'mine');
    const types: ContractKindCode[] = req.query.type ? [parseContractType(req.query.type)] : ['PURCHASE', 'SALES'];
    const cal = engine.calendar();
    const now = nowIso();
    const handling = new Set((db.prepare(`SELECT DISTINCT contract_type || ':' || contract_id AS k FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(me.id) as any[]).map((r) => r.k));
    let rows = types.flatMap((type) =>
      visibleContracts(type)
        .filter((c) => (c.audit_status || 'DRAFT') !== 'VOID' || box === 'all')
        .filter((c) => {
          if (box === 'mine') return c.owner_id === me.id || c.created_by_id === me.id;
          if (box === 'handling') return handling.has(`${type}:${c.id}`);
          return true;
        })
        .filter((c) => !req.query.owner_id || c.owner_id === Number(req.query.owner_id))
        .filter((c) => !req.query.partner_id || (type === 'PURCHASE' ? c.supplier_id : c.customer_id) === Number(req.query.partner_id))
        .map((c) => views.trackingRow(type, c, cal, now))
    );
    if (req.query.stuck === '1') rows = rows.filter((r) => r.stuck);
    return FlowViews.sortRows(rows);
  }));

  app.get('/api/contract-tracking/board', (_req, res) => handle(res, () => {
    const visible = new Map<string, boolean>();
    for (const type of ['PURCHASE', 'SALES'] as const) for (const c of visibleContracts(type)) visible.set(`${type}:${c.id}`, true);
    return views.board((type, id) => visible.has(`${type}:${id}`));
  }));

  app.get('/api/contract-tracking/digest', (req, res) => handle(res, () => {
    const me = currentUser()!;
    const userId = req.query.user_id ? Number(req.query.user_id) : me.id;
    if (userId !== me.id && !me.permissions.has('flow.intervene')) throw new FlowError(403, '只能查看自己的日报');
    return views.digest(userId);
  }));

  // ---------------- 合同负责人批量移交（需求 17） ----------------
  app.post('/api/contracts/owner-transfer', (req, res) => handle(res, () => {
    const toUserId = Number(req.body?.to_user_id);
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) throw new FlowError(400, '请填写原因');
    const ownerError = validateContractOwner(db, toUserId);
    if (ownerError) throw new FlowError(400, ownerError);
    let refs: Array<{ type: ContractKindCode; id: number }> = [];
    if (Array.isArray(req.body?.contract_refs) && req.body.contract_refs.length > 0) {
      refs = req.body.contract_refs.map((r: any) => ({ type: parseContractType(r.type), id: Number(r.id) }));
    } else if (req.body?.from_user_id) {
      const from = Number(req.body.from_user_id);
      for (const type of ['PURCHASE', 'SALES'] as const) {
        const rows = db.prepare(`SELECT id FROM ${contractTable(type)} WHERE owner_id = ? AND COALESCE(audit_status, 'DRAFT') != 'VOID'`).all(from) as any[];
        refs.push(...rows.map((r) => ({ type, id: r.id })));
      }
    } else {
      throw new FlowError(400, '请选择要移交的合同或原负责人');
    }
    const toName = (db.prepare('SELECT display_name FROM users WHERE id = ?').get(toUserId) as any)?.display_name ?? '';
    let moved = 0;
    db.transaction(() => {
      for (const ref of refs) {
        const row = db.prepare(`SELECT * FROM ${contractTable(ref.type)} WHERE id = ?`).get(ref.id) as any;
        if (!row || !scopeCanSee(scopedEntity(ref.type), row)) throw new FlowError(404, '合同不存在');
        if (row.owner_id === toUserId) continue;
        const fromName = row.owner_id ? (db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.owner_id) as any)?.display_name ?? '' : '';
        db.prepare(`UPDATE ${contractTable(ref.type)} SET owner_id = ? WHERE id = ?`).run(toUserId, ref.id);
        writeOrgLog(db, scopedEntity(ref.type), ref.id, 'UPDATE', `合同负责人变更：${fromName || '(空)'} → ${toName}，原因：${reason}`, {
          name: 'owner_id', oldValue: row.owner_id, newValue: toUserId,
        });
        if (row.owner_id) transferOwnerTasks(db, ref.type, ref.id, row.owner_id, toUserId, `合同负责人移交：${reason}`);
        moved++;
      }
    })();
    return { success: true, moved };
  }));
}
