// --------------------------------------------
// 流程公共工具：错误、事件、日志、任务转交（不依赖引擎实例，供 S1 停用交接、负责人移交复用）
// 只依赖 auth/context，避免与 auth/routes 循环引用。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { actorId, actorName, currentUser } from '../auth/context';

export class FlowError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const nowIso = () => new Date().toISOString();

export type ContractKindCode = 'PURCHASE' | 'SALES';
export const bizTypeOf = (type: ContractKindCode) => (type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT');
export const contractTableOf = (type: ContractKindCode) => (type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');

/** 事件 outbox（S4 消费）：与状态变化在同一事务内写入 */
export function emitEvent(
  db: Database.Database,
  eventType: string,
  input: { bizType?: string | null; bizId?: number | null; receivers: number[]; urgent?: boolean; payload: Record<string, unknown> }
) {
  const receivers = Array.from(new Set(input.receivers.filter((id) => id != null && id > 0)));
  if (receivers.length === 0 && !['NO_HANDLER', 'FLOW_CONFIG_INCOMPLETE'].includes(eventType)) return;
  db.prepare(`
    INSERT INTO domain_events (event_type, biz_type, biz_id, receiver_ids, urgent, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(eventType, input.bizType ?? null, input.bizId ?? null, JSON.stringify(receivers), input.urgent ? 1 : 0, JSON.stringify(input.payload), nowIso());
}

/** 流程日志：只追加 */
export function writeFlowLog(
  db: Database.Database,
  flowId: number,
  action: string,
  input: { taskId?: number | null; comment?: string | null; payload?: Record<string, unknown> | null } = {}
) {
  const user = currentUser();
  db.prepare(`
    INSERT INTO contract_flow_logs (flow_id, task_id, action, operator_id, operator, source, comment, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    flowId, input.taskId ?? null, action, actorId(), user ? actorName() : '系统', user ? (user.client === 'MOBILE' ? 'MOBILE' : 'PC') : 'SYSTEM',
    input.comment ?? null, input.payload ? JSON.stringify(input.payload) : null, nowIso()
  );
}

export const userName = (db: Database.Database, id: number | null | undefined) =>
  id ? ((db.prepare('SELECT display_name FROM users WHERE id = ?').get(id) as any)?.display_name ?? `用户${id}`) : (id === 0 ? 'Admin' : '');

export function contractBrief(db: Database.Database, type: ContractKindCode, id: number) {
  const row = db.prepare(`SELECT * FROM ${contractTableOf(type)} WHERE id = ?`).get(id) as any;
  if (!row) return null;
  return {
    contract_no: row.contract_no as string,
    title: (type === 'PURCHASE' ? row.supplier_name : row.project_name || row.sign_company_name) as string,
    owner_id: (row.owner_id ?? null) as number | null,
  };
}

/**
 * 转交一条待处理任务：原任务 TRANSFERRED，新任务给接手人。
 * 主动转交、停用交接、负责人移交、代理生效时到达时间与截止时间不变；
 * 超时自动转交时由调用方传入重算后的时间。
 */
export function transferTask(
  db: Database.Database,
  taskId: number,
  toUserId: number,
  input: {
    action: string;
    reason?: string | null;
    principalId?: number | null;
    timing?: { warn_at: string | null; due_at: string | null };
    forwarded?: boolean;
  }
): number | null {
  const task = db.prepare('SELECT * FROM contract_flow_tasks WHERE id = ?').get(taskId) as any;
  if (!task || task.status !== 'PENDING') return null;
  const changed = db.prepare(`UPDATE contract_flow_tasks SET status = 'TRANSFERRED', done_at = ?, done_by = ?, comment = ? WHERE id = ? AND status = 'PENDING'`)
    .run(nowIso(), actorId(), input.reason ?? null, taskId).changes;
  if (changed === 0) return null;
  const newId = Number(db.prepare(`
    INSERT INTO contract_flow_tasks (
      flow_id, contract_type, contract_id, round_no, step_seq, step_name, step_kind, task_type, batch, change_request_id,
      handler_id, principal_id, status, arrived_at, warn_at, due_at, from_task_id, reopen_count, warned_at, overdue_notified_at, forwarded_at,
      urge_count, last_urged_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    task.flow_id, task.contract_type, task.contract_id, task.round_no, task.step_seq, task.step_name, task.step_kind, task.task_type, task.batch,
    task.change_request_id, toUserId, input.principalId ?? null, task.arrived_at,
    input.timing ? input.timing.warn_at : task.warn_at, input.timing ? input.timing.due_at : task.due_at,
    task.id, task.reopen_count,
    input.timing ? null : task.warned_at, input.timing ? null : task.overdue_notified_at, input.forwarded ? nowIso() : null,
    task.urge_count, task.last_urged_at
  ).lastInsertRowid);

  writeFlowLog(db, task.flow_id, input.action, {
    taskId: newId,
    comment: input.reason ?? null,
    payload: { from_task_id: task.id, from_user_id: task.handler_id, to_user_id: toUserId, step_name: task.step_name },
  });
  const brief = contractBrief(db, task.contract_type, task.contract_id);
  const flow = db.prepare('SELECT submitter_id, urgent FROM contract_flows WHERE id = ?').get(task.flow_id) as any;
  emitEvent(db, input.action === 'FORWARD' ? 'FORWARDED' : 'TASK_ARRIVED', {
    bizType: bizTypeOf(task.contract_type), bizId: task.contract_id,
    receivers: input.action === 'FORWARD' ? [toUserId, task.handler_id, flow?.submitter_id] : [toUserId],
    urgent: Boolean(flow?.urgent),
    payload: {
      contract_no: brief?.contract_no, contract_name: brief?.title, step_name: task.step_name,
      due_at: input.timing ? input.timing.due_at : task.due_at, urgent: Boolean(flow?.urgent),
      from_user_id: task.handler_id, to_user_id: toUserId, reason: input.reason ?? null, task_id: newId,
    },
  });
  return newId;
}

/** 其他待办（S5 确认环节等）的停用交接：各模块启动时登记 */
const handoverHooks: Array<(fromUserId: number, toUserId: number, reason: string) => void> = [];
export const registerHandoverHook = (fn: (fromUserId: number, toUserId: number, reason: string) => void) => handoverHooks.push(fn);

/** 停用交接：把某人名下全部待处理任务转给接手人（S1 需求 7.2） */
export function transferAllPending(db: Database.Database, fromUserId: number, toUserId: number, reason: string) {
  const tasks = db.prepare(`SELECT id FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'`).all(fromUserId) as any[];
  for (const t of tasks) transferTask(db, t.id, toUserId, { action: 'TRANSFER', reason });
  handoverHooks.forEach((fn) => fn(fromUserId, toUserId, reason));
  return tasks.length;
}

export const countPendingTasks = (db: Database.Database, userId: number) =>
  (db.prepare(`SELECT COUNT(*) AS c FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'`).get(userId) as any).c as number;

/** 合同负责人移交：处理人为“合同负责人”的进行中环节一并转给新负责人（需求 17.1） */
export function transferOwnerTasks(db: Database.Database, type: ContractKindCode, contractId: number, fromUserId: number, toUserId: number, reason: string) {
  const flow = db.prepare('SELECT * FROM contract_flows WHERE contract_type = ? AND contract_id = ?').get(type, contractId) as any;
  if (!flow) return 0;
  const steps = JSON.parse(flow.steps_snapshot_json || '[]') as Array<{ seq: number; handler_type: string }>;
  const ownerSeqs = new Set(steps.filter((s) => s.handler_type === 'OWNER').map((s) => s.seq));
  const tasks = db.prepare(`
    SELECT id, step_seq, task_type FROM contract_flow_tasks
    WHERE flow_id = ? AND status = 'PENDING' AND handler_id = ? AND change_request_id IS NULL
  `).all(flow.id, fromUserId) as any[];
  let moved = 0;
  for (const t of tasks) {
    if (t.task_type === 'RESUBMIT' || ownerSeqs.has(t.step_seq)) {
      if (transferTask(db, t.id, toUserId, { action: 'TRANSFER', reason })) moved++;
    }
  }
  return moved;
}
