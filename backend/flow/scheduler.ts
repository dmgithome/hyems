// --------------------------------------------
// 合同流程调度（每 5 分钟一次）：预警、超时、重复超时、超时转交、代理生效转移、
// 退回滞留提醒、跟进到期、日期类自动环节
// --------------------------------------------
import { computeDue, addWorkHours, nextWorkdayStart, workHoursBetween } from '../../shared/domain/workCalendar';
import { emitEvent, transferTask, writeFlowLog } from './common';
import type { FlowEngine, TaskRow } from './engine';

export interface SchedulerResult {
  warned: number;
  overdue: number;
  repeated: number;
  forwarded: number;
  delegated: number;
  returnedStuck: number;
  followups: number;
  dateChecked: number;
}

export function runFlowSchedulerOnce(engine: FlowEngine, nowDate: Date = new Date()): SchedulerResult {
  const db = engine.db;
  const now = nowDate.toISOString();
  const cal = engine.calendar();
  const result: SchedulerResult = { warned: 0, overdue: 0, repeated: 0, forwarded: 0, delegated: 0, returnedStuck: 0, followups: 0, dateChecked: 0 };

  db.transaction(() => {
    const uc = engine.userContext(now);
    const pending = db.prepare(`SELECT * FROM contract_flow_tasks WHERE status = 'PENDING' ORDER BY id`).all() as TaskRow[];
    for (const t of pending) {
      const flow = engine.getFlowById(t.flow_id);
      if (!flow) continue;
      const urgent = Boolean(flow.urgent);

      // 快到期：提醒一次
      if (t.warn_at && t.warn_at <= now && !t.warned_at && (!t.due_at || t.due_at > now)) {
        db.prepare('UPDATE contract_flow_tasks SET warned_at = ? WHERE id = ?').run(now, t.id);
        writeFlowLog(db, flow.id, 'WARN', { taskId: t.id, payload: { step_name: t.step_name } });
        engine.emit(flow, 'WARN', [t.handler_id], { task_id: t.id, step_name: t.step_name, due_at: t.due_at });
        result.warned++;
      }
      if (!t.due_at || t.due_at > now) continue;

      // 超时：首次提醒处理人并抄送发起人；之后每个工作日 9:00（加急每 2 个工作小时）重复
      const overdueHours = Math.round(workHoursBetween(t.due_at, now, cal) * 10) / 10;
      if (!t.overdue_notified_at) {
        db.prepare('UPDATE contract_flow_tasks SET overdue_notified_at = ? WHERE id = ?').run(now, t.id);
        writeFlowLog(db, flow.id, 'OVERDUE', { taskId: t.id, payload: { step_name: t.step_name, overdue_work_hours: overdueHours } });
        engine.emit(flow, 'OVERDUE', [t.handler_id, flow.submitter_id], { task_id: t.id, step_name: t.step_name, due_at: t.due_at, overdue_work_hours: overdueHours, sms: urgent });
        result.overdue++;
      } else {
        const next = urgent ? addWorkHours(t.overdue_notified_at, 2, cal) : nextWorkdayStart(t.overdue_notified_at, cal);
        if (next.toISOString() <= now) {
          db.prepare('UPDATE contract_flow_tasks SET overdue_notified_at = ? WHERE id = ?').run(now, t.id);
          engine.emit(flow, 'OVERDUE_REPEAT', [t.handler_id], { task_id: t.id, step_name: t.step_name, due_at: t.due_at, overdue_work_hours: overdueHours, sms: urgent });
          result.repeated++;
        }
      }

      // 超时自动转交：超时达到设定时长后转给指定人员；截止时间按原时限从转交时刻重算
      const step = engine.stepOfTask(flow, t);
      if (!step || step.overdue_action !== 'FORWARD' || t.forwarded_at) continue;
      if (workHoursBetween(t.due_at, now, cal) < Number(step.forward_after_work_hours ?? 0)) continue;
      let target: number | null = null;
      if (step.forward_to_type === 'USER') target = step.forward_to_user_id ?? null;
      else {
        const manager = uc.managerOf.get(t.principal_id ?? t.handler_id) ?? null;
        target = manager && uc.activeUserIds.has(manager) ? manager : uc.adminIds[0] ?? null;
      }
      if (target == null || !uc.activeUserIds.has(target) || target === t.handler_id) continue;
      const info = engine.ops.info(flow.contract_type, flow.contract_id);
      const due = computeDue(now, step, cal, info?.dates ?? {});
      if (transferTask(db, t.id, target, { action: 'FORWARD', reason: '超时自动转交', timing: { warn_at: due?.warn_at ?? null, due_at: due?.due_at ?? null }, forwarded: true })) {
        result.forwarded++;
      }
    }

    // 代理生效：代理开始时已在被代理人名下的待办一并转给代理人
    const delegations = db.prepare(`SELECT * FROM user_delegations WHERE status = 'ACTIVE' AND start_at <= ? AND end_at > ?`).all(now, now) as any[];
    for (const d of delegations) {
      if (!uc.activeUserIds.has(d.delegate_user_id)) continue;
      const tasks = db.prepare(`SELECT id FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(d.user_id) as any[];
      for (const t of tasks) {
        if (transferTask(db, t.id, d.delegate_user_id, { action: 'DELEGATE_OUT', reason: '代理期内转给代理人', principalId: d.user_id })) result.delegated++;
      }
    }

    // 被退回后无人处理：超过阈值后每个工作日提醒发起人
    const returned = db.prepare(`SELECT * FROM contract_flows WHERE status = 'RETURNED' AND returned_at IS NOT NULL`).all() as any[];
    for (const f of returned) {
      const threshold = engine.settings(f.contract_type).stuck_returned_work_hours;
      if (workHoursBetween(f.returned_at, now, cal) < threshold) continue;
      if (f.stuck_notified_at && nextWorkdayStart(f.stuck_notified_at, cal).toISOString() > now) continue;
      db.prepare('UPDATE contract_flows SET stuck_notified_at = ? WHERE id = ?').run(now, f.id);
      engine.emit(f, 'RETURNED_STUCK', [f.submitter_id], { returned_at: f.returned_at });
      result.returnedStuck++;
    }

    // 跟进到期
    const followups = db.prepare(`SELECT * FROM contract_followups WHERE status = 'OPEN' AND next_action_at IS NOT NULL AND next_action_at <= ? AND reminded_at IS NULL`).all(now) as any[];
    for (const f of followups) {
      db.prepare('UPDATE contract_followups SET reminded_at = ? WHERE id = ?').run(now, f.id);
      emitEvent(db, 'FOLLOWUP_DUE', {
        bizType: f.contract_type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', bizId: f.contract_id, receivers: [f.owner_id],
        payload: { followup_id: f.id, content: f.content, next_action_at: f.next_action_at, contract_type: f.contract_type, contract_id: f.contract_id },
      });
      result.followups++;
    }
  })();

  // 日期类自动环节：读事实后单独写入
  const dateFlows = db.prepare(`
    SELECT DISTINCT contract_type, contract_id FROM contract_flow_tasks WHERE status = 'PENDING' AND step_kind = 'AUTO' AND task_type = 'NORMAL'
  `).all() as any[];
  for (const f of dateFlows) {
    engine.recheckAuto(f.contract_type, f.contract_id);
    result.dateChecked++;
  }
  return result;
}

export function startFlowScheduler(engine: FlowEngine, intervalMs = 5 * 60 * 1000): () => void {
  const timer = setInterval(() => {
    try {
      runFlowSchedulerOnce(engine);
    } catch (e) {
      console.error('合同流程调度失败', e);
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
