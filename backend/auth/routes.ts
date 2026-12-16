// --------------------------------------------
// 认证、部门、用户、角色、代理、合同负责人接口
// 权限点由 routePermissions.ts 统一拦截；这里只做需要看数据才能判断的细分校验。
// --------------------------------------------
import type { Express, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import type { z } from 'zod';
import {
  ADMIN_ROLE,
  PERMISSION_CODES,
  PERMISSIONS,
  type DataScopeType,
} from '../../shared/domain/permissions';
import {
  validateDelegation,
  validateDepartmentParent,
  validateManagerAssignment,
  validateMobile,
  validatePasswordStrength,
  validateRoleCode,
  type DelegationLike,
  type RuleViolation,
} from '../../shared/domain/org';
import {
  changePasswordSchema,
  delegationCreateSchema,
  departmentSchema,
  loginSchema,
  ownerTransferSchema,
  roleCreateSchema,
  roleUpdateSchema,
  userCreateSchema,
  userDisableSchema,
  userUpdateSchema,
} from '../../shared/schemas/org';
import { actorId, actorName, currentUser, type AuthUser } from './context';
import { clearSessionCookie, readSessionToken, setSessionCookie } from './middleware';
import { generateInitialPassword, hashPassword, hashToken, verifyPassword } from './password';
import { isAuthOff } from './schema';
import { transferAllPending, transferOwnerTasks } from '../flow/common';
import { allocateCode, registerCode } from '../codeGen';
import {
  createSession,
  loadAuthUser,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILURES,
  revokeSession,
  revokeUserSessions,
} from './service';

const nowIso = () => new Date().toISOString();

function firstMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue?.message || '参数校验失败';
}

function parseBody<T extends z.ZodTypeAny>(schema: T, req: Request, res: Response): z.infer<T> | null {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: firstMessage(parsed.error), details: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

const rejectViolations = (res: Response, violations: RuleViolation[], status = 400) => {
  res.status(status).json({ error: violations[0].message, details: violations });
};

export function writeOrgLog(
  db: Database.Database,
  entityType: string,
  entityId: number,
  action: string,
  description: string,
  field?: { name: string; oldValue?: unknown; newValue?: unknown }
) {
  db.prepare(`
    INSERT INTO operation_logs (entity_type, entity_id, action, field_name, old_value, new_value, description, operator, operator_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    entityType,
    entityId,
    action,
    field?.name ?? null,
    field?.oldValue === undefined || field?.oldValue === null ? null : String(field.oldValue),
    field?.newValue === undefined || field?.newValue === null ? null : String(field.newValue),
    description,
    actorName(),
    actorId()
  );
}

// --------------------------------------------
// 查询工具
// --------------------------------------------
const getUserRow = (db: Database.Database, id: number) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;

const rolesOf = (db: Database.Database, userId: number): string[] =>
  (db.prepare('SELECT role_code FROM user_roles WHERE user_id = ? ORDER BY role_code').all(userId) as any[]).map((r) => r.role_code);

const isActiveUser = (db: Database.Database, id: number | null | undefined) =>
  Boolean(id && (db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'").get(id)));

const activeAdminIds = (db: Database.Database): number[] =>
  (db.prepare(`
    SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id
    WHERE r.role_code = ? AND u.status = 'ACTIVE'
  `).all(ADMIN_ROLE) as any[]).map((r) => r.id);

const managerMap = (db: Database.Database) =>
  new Map<number, number | null>((db.prepare('SELECT id, manager_id FROM users').all() as any[]).map((u) => [u.id, u.manager_id ?? null]));

const tableExists = (db: Database.Database, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

function scopesWithNames(db: Database.Database, userId: number) {
  return (db.prepare(`
    SELECT s.scope_type, s.ref_id, c.name AS ref_name
    FROM user_data_scopes s LEFT JOIN companies c ON c.id = s.ref_id
    WHERE s.user_id = ? ORDER BY s.id
  `).all(userId) as any[]).map((s) => ({ scope_type: s.scope_type as DataScopeType, ref_id: s.ref_id ?? null, ref_name: s.ref_name ?? undefined }));
}

/** 当前用户信息（登录、/me 返回） */
export function currentUserPayload(db: Database.Database, user: AuthUser) {
  const now = nowIso();
  const acting = user.id > 0
    ? (db.prepare(`
        SELECT d.delegate_user_id, u.display_name AS delegate_name, d.end_at
        FROM user_delegations d JOIN users u ON u.id = d.delegate_user_id
        WHERE d.user_id = ? AND d.status = 'ACTIVE' AND d.start_at <= ? AND d.end_at > ?
        ORDER BY d.start_at LIMIT 1
      `).get(user.id, now, now) as any)
    : null;
  return {
    id: user.id,
    display_name: user.display_name,
    mobile: user.mobile,
    department_id: user.department_id,
    department_name: user.department_name,
    title: user.title,
    manager_id: user.manager_id,
    roles: user.roles,
    permissions: Array.from(user.permissions).sort(),
    data_scopes: user.id > 0 ? scopesWithNames(db, user.id) : [{ scope_type: 'ALL' as DataScopeType, ref_id: null }],
    must_change_password: user.must_change_password,
    acting_delegation: acting ? { delegate_user_id: acting.delegate_user_id, delegate_name: acting.delegate_name, end_at: acting.end_at } : null,
    auth_mode: isAuthOff() ? 'off' : 'on',
  };
}

/** 角色默认数据范围（指定客户 / 终端客户类需单独选择，不自动生成） */
function deriveScopes(db: Database.Database, roles: string[]) {
  const rows = db.prepare(`SELECT default_scope FROM roles WHERE code IN (${roles.map(() => '?').join(',')})`).all(...roles) as any[];
  const types = new Set<string>(rows.map((r) => r.default_scope).filter((t) => t && t !== 'CUSTOMER' && t !== 'TERMINAL_CUSTOMER'));
  if (types.size === 0) types.add('SELF');
  return Array.from(types).map((scope_type) => ({ scope_type, ref_id: null as number | null }));
}

function normalizeScopes(
  db: Database.Database,
  scopes: Array<{ scope_type: string; ref_id?: number | null }>
): { scopes: Array<{ scope_type: string; ref_id: number | null }>; violations: RuleViolation[] } {
  const violations: RuleViolation[] = [];
  const seen = new Set<string>();
  const result: Array<{ scope_type: string; ref_id: number | null }> = [];
  for (const scope of scopes) {
    const needsRef = scope.scope_type === 'CUSTOMER' || scope.scope_type === 'TERMINAL_CUSTOMER';
    const refId = needsRef ? scope.ref_id ?? null : null;
    if (needsRef) {
      const company = refId ? (db.prepare('SELECT type_code FROM companies WHERE id = ?').get(refId) as any) : null;
      if (!company || String(company.type_code).toUpperCase() !== scope.scope_type) {
        violations.push({ field: 'data_scopes', message: scope.scope_type === 'CUSTOMER' ? '请选择有效的客户' : '请选择有效的终端客户' });
        continue;
      }
    }
    const key = `${scope.scope_type}:${refId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ scope_type: scope.scope_type, ref_id: refId });
  }
  if (result.length === 0 && violations.length === 0) violations.push({ field: 'data_scopes', message: '至少设置一条数据范围' });
  return { scopes: result, violations };
}

function validateRoles(db: Database.Database, roles: string[]): RuleViolation[] {
  const unique = Array.from(new Set(roles));
  const existing = new Set(
    (db.prepare(`SELECT code FROM roles WHERE code IN (${unique.map(() => '?').join(',')})`).all(...unique) as any[]).map((r) => r.code)
  );
  const missing = unique.filter((r) => !existing.has(r));
  return missing.length ? [{ field: 'roles', message: `角色不存在：${missing.join('、')}` }] : [];
}

function saveRolesAndScopes(db: Database.Database, userId: number, roles: string[], scopes: Array<{ scope_type: string; ref_id: number | null }>) {
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(userId);
  const insRole = db.prepare('INSERT INTO user_roles (user_id, role_code) VALUES (?, ?)');
  for (const role of new Set(roles)) insRole.run(userId, role);
  db.prepare('DELETE FROM user_data_scopes WHERE user_id = ?').run(userId);
  const insScope = db.prepare('INSERT INTO user_data_scopes (user_id, scope_type, ref_id) VALUES (?, ?, ?)');
  for (const scope of scopes) insScope.run(userId, scope.scope_type, scope.ref_id);
}

function userDetail(db: Database.Database, id: number) {
  const row = db.prepare(`
    SELECT u.id, u.mobile, u.display_name, u.email, u.department_id, d.name AS department_name, u.title,
           u.manager_id, m.display_name AS manager_name, u.status, u.must_change_password, u.locked_until,
           u.last_login_at, u.created_at, u.updated_at, (u.wx_openid IS NOT NULL) AS wx_bound
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN users m ON m.id = u.manager_id
    WHERE u.id = ?
  `).get(id) as any;
  if (!row) return null;
  return {
    ...row,
    must_change_password: Boolean(row.must_change_password),
    wx_bound: Boolean(row.wx_bound),
    roles: rolesOf(db, id),
    data_scopes: scopesWithNames(db, id),
  };
}

// --------------------------------------------
// 代理生效：到开始时间写一次生效日志（待办转移由 S2 处理）
// --------------------------------------------
export function activateDueDelegations(db: Database.Database) {
  const now = nowIso();
  const due = db.prepare(`
    SELECT d.*, a.display_name AS user_name, b.display_name AS delegate_name
    FROM user_delegations d JOIN users a ON a.id = d.user_id JOIN users b ON b.id = d.delegate_user_id
    WHERE d.status = 'ACTIVE' AND d.activated_at IS NULL AND d.start_at <= ?
  `).all(now) as any[];
  if (due.length === 0) return;
  const mark = db.prepare('UPDATE user_delegations SET activated_at = ? WHERE id = ?');
  db.transaction(() => {
    for (const d of due) {
      mark.run(now, d.id);
      writeOrgLog(db, 'USER', d.user_id, 'DELEGATION_START', `代理生效：${d.user_name} → ${d.delegate_name}，至 ${d.end_at}`);
    }
  })();
}

// --------------------------------------------
// 停用交接：覆盖进行中待办/工单、负责合同、下属及全部直接指定到人的长期配置
// --------------------------------------------
function parseIdArray(raw: unknown): number[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}

function replaceUserInIdArray(ids: number[], fromId: number, toId: number): { changed: boolean; next: number[] } {
  if (!ids.includes(fromId)) return { changed: false, next: ids };
  const next = Array.from(new Set(ids.map((x) => (x === fromId ? toId : x))));
  return { changed: true, next };
}

function countOpenWorkItems(db: Database.Database, userId: number): number {
  let total = 0;
  if (tableExists(db, 'contract_flow_tasks')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM contract_flow_tasks WHERE handler_id = ? AND status = 'PENDING'").get(userId) as any).c);
  }
  if (tableExists(db, 'confirm_tasks')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM confirm_tasks WHERE handler_id = ? AND status = 'PENDING'").get(userId) as any).c);
  }
  if (tableExists(db, 'maintenance_plans')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM maintenance_plans WHERE engineer_id = ? AND status IN ('PENDING', 'OVERDUE')").get(userId) as any).c);
  }
  if (tableExists(db, 'repair_tickets')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM repair_tickets WHERE technician_id = ? AND status_id IN ('PENDING', 'PROCESSING')").get(userId) as any).c);
  }
  if (tableExists(db, 'site_issues')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM site_issues WHERE owner_id = ? AND status = 'OPEN'").get(userId) as any).c);
  }
  if (tableExists(db, 'acceptances')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM acceptances WHERE lead_engineer_id = ? AND status IN ('INSTALLING', 'TRIAL', 'PENDING_CONFIRM')").get(userId) as any).c);
  }
  if (tableExists(db, 'stocktakes') && tableExists(db, 'stocktake_assignments')) {
    total += Number((db.prepare("SELECT COUNT(*) AS c FROM stocktakes WHERE reviewer_id = ? AND status IN ('DRAFT', 'COUNTING', 'PENDING_REVIEW')").get(userId) as any).c);
    total += Number((db.prepare(`
      SELECT COUNT(*) AS c FROM stocktake_assignments sa JOIN stocktakes s ON s.id = sa.stocktake_id
      WHERE sa.user_id = ? AND sa.submitted_at IS NULL AND s.status IN ('DRAFT', 'COUNTING')
    `).get(userId) as any).c);
  }
  return total;
}

function scanPersistentAssignments(db: Database.Database, userId: number): string[] {
  const items: string[] = [];
  if (tableExists(db, 'contract_flow_steps')) {
    for (const s of db.prepare('SELECT contract_type, name, handler_user_ids, forward_to_user_id FROM contract_flow_steps ORDER BY contract_type, seq').all() as any[]) {
      if (parseIdArray(s.handler_user_ids).includes(userId) || s.forward_to_user_id === userId) {
        items.push(`合同流程（${s.contract_type === 'PURCHASE' ? '采购' : '销售'}-${s.name}）`);
      }
    }
  }
  if (tableExists(db, 'confirm_flow_configs')) {
    for (const c of db.prepare('SELECT biz_type, steps_json FROM confirm_flow_configs').all() as any[]) {
      try {
        const steps = JSON.parse(c.steps_json || '[]') as any[];
        if (steps.some((s) => (Array.isArray(s.handler_user_ids) && s.handler_user_ids.map(Number).includes(userId)) || Number(s.forward_to_user_id) === userId)) {
          items.push(`仓储确认（${c.biz_type}）`);
        }
      } catch { /* ignore */ }
    }
  }
  if (tableExists(db, 'site_profiles')) {
    for (const p of db.prepare(`
      SELECT sp.terminal_customer_id, sp.engineer_id, sp.dispatcher_id, sp.site_staff_ids, c.name AS hospital_name
      FROM site_profiles sp LEFT JOIN companies c ON c.id = sp.terminal_customer_id
    `).all() as any[]) {
      if (p.engineer_id === userId || p.dispatcher_id === userId || parseIdArray(p.site_staff_ids).includes(userId)) {
        items.push(`医院运维档案（${p.hospital_name || `#${p.terminal_customer_id}`}）`);
      }
    }
  }
  if (tableExists(db, 'warehouse_managers') && tableExists(db, 'warehouses')) {
    for (const w of db.prepare(`
      SELECT w.name FROM warehouse_managers wm JOIN warehouses w ON w.id = wm.warehouse_id WHERE wm.user_id = ?
    `).all(userId) as any[]) {
      items.push(`仓库负责人（${w.name}）`);
    }
  }
  if (tableExists(db, 'stocktake_schedules')) {
    for (const s of db.prepare('SELECT name, reviewer_id, counter_ids FROM stocktake_schedules').all() as any[]) {
      if (s.reviewer_id === userId || parseIdArray(s.counter_ids).includes(userId)) {
        items.push(`周期盘点计划（${s.name}）`);
      }
    }
  }
  if (tableExists(db, 'reminder_rules')) {
    for (const r of db.prepare('SELECT name, receivers_json FROM reminder_rules').all() as any[]) {
      try {
        const specs = JSON.parse(r.receivers_json || '[]') as any[];
        if (specs.some((s) => s && typeof s === 'object' && 'user' in s && Number(s.user) === userId)) {
          items.push(`提醒规则（${r.name}）`);
        }
      } catch { /* ignore */ }
    }
  }
  return items;
}

function transferOpenWork(db: Database.Database, fromUserId: number, toUserId: number, reason: string) {
  transferAllPending(db, fromUserId, toUserId, reason);
  const toName = getUserRow(db, toUserId)?.display_name ?? '';
  if (tableExists(db, 'maintenance_plans')) {
    db.prepare("UPDATE maintenance_plans SET engineer_id = ?, adjust_reason = ? WHERE engineer_id = ? AND status IN ('PENDING', 'OVERDUE')")
      .run(toUserId, reason, fromUserId);
  }
  if (tableExists(db, 'repair_tickets')) {
    db.prepare("UPDATE repair_tickets SET technician_id = ?, technician = ?, owner_id = ? WHERE technician_id = ? AND status_id IN ('PENDING', 'PROCESSING')")
      .run(toUserId, toName, toUserId, fromUserId);
  }
  if (tableExists(db, 'site_issues')) {
    db.prepare("UPDATE site_issues SET owner_id = ? WHERE owner_id = ? AND status = 'OPEN'")
      .run(toUserId, fromUserId);
  }
  if (tableExists(db, 'acceptances')) {
    db.prepare("UPDATE acceptances SET lead_engineer_id = ? WHERE lead_engineer_id = ? AND status IN ('INSTALLING', 'TRIAL', 'PENDING_CONFIRM')")
      .run(toUserId, fromUserId);
  }
  if (tableExists(db, 'stocktakes') && tableExists(db, 'stocktake_assignments')) {
    db.prepare("UPDATE stocktakes SET reviewer_id = ? WHERE reviewer_id = ? AND status IN ('DRAFT', 'COUNTING', 'PENDING_REVIEW')")
      .run(toUserId, fromUserId);
    const openAssigns = db.prepare(`
      SELECT sa.stocktake_id FROM stocktake_assignments sa JOIN stocktakes s ON s.id = sa.stocktake_id
      WHERE sa.user_id = ? AND sa.submitted_at IS NULL AND s.status IN ('DRAFT', 'COUNTING')
    `).all(fromUserId) as Array<{ stocktake_id: number }>;
    for (const a of openAssigns) {
      const dup = db.prepare('SELECT 1 FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').get(a.stocktake_id, toUserId);
      if (dup) db.prepare('DELETE FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').run(a.stocktake_id, fromUserId);
      else db.prepare('UPDATE stocktake_assignments SET user_id = ? WHERE stocktake_id = ? AND user_id = ?').run(toUserId, a.stocktake_id, fromUserId);
    }
  }
}

function transferPersistentAssignments(db: Database.Database, fromUserId: number, toUserId: number, now: string) {
  if (tableExists(db, 'contract_flow_steps')) {
    for (const s of db.prepare('SELECT id, handler_user_ids, forward_to_user_id FROM contract_flow_steps').all() as any[]) {
      const rep = replaceUserInIdArray(parseIdArray(s.handler_user_ids), fromUserId, toUserId);
      const nextForward = s.forward_to_user_id === fromUserId ? toUserId : s.forward_to_user_id;
      if (rep.changed || nextForward !== s.forward_to_user_id) {
        db.prepare('UPDATE contract_flow_steps SET handler_user_ids = ?, forward_to_user_id = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(rep.next), nextForward ?? null, now, s.id);
      }
    }
  }
  if (tableExists(db, 'confirm_flow_configs')) {
    for (const c of db.prepare('SELECT biz_type, steps_json FROM confirm_flow_configs').all() as any[]) {
      try {
        const steps = JSON.parse(c.steps_json || '[]') as any[];
        let changed = false;
        const nextSteps = steps.map((s) => {
          let stepChanged = false;
          let handlerIds = s.handler_user_ids;
          if (Array.isArray(s.handler_user_ids)) {
            const rep = replaceUserInIdArray(s.handler_user_ids.map(Number), fromUserId, toUserId);
            if (rep.changed) { handlerIds = rep.next; stepChanged = true; }
          }
          let forwardId = s.forward_to_user_id;
          if (Number(s.forward_to_user_id) === fromUserId) { forwardId = toUserId; stepChanged = true; }
          if (stepChanged) changed = true;
          return stepChanged ? { ...s, handler_user_ids: handlerIds, forward_to_user_id: forwardId } : s;
        });
        if (changed) {
          db.prepare('UPDATE confirm_flow_configs SET steps_json = ?, updated_at = ? WHERE biz_type = ?')
            .run(JSON.stringify(nextSteps), now, c.biz_type);
        }
      } catch { /* ignore */ }
    }
  }
  if (tableExists(db, 'site_profiles')) {
    for (const p of db.prepare('SELECT terminal_customer_id, engineer_id, dispatcher_id, site_staff_ids FROM site_profiles').all() as any[]) {
      const nextEng = p.engineer_id === fromUserId ? toUserId : p.engineer_id;
      const nextDisp = p.dispatcher_id === fromUserId ? toUserId : p.dispatcher_id;
      const rep = replaceUserInIdArray(parseIdArray(p.site_staff_ids), fromUserId, toUserId);
      if (nextEng !== p.engineer_id || nextDisp !== p.dispatcher_id || rep.changed) {
        db.prepare('UPDATE site_profiles SET engineer_id = ?, dispatcher_id = ?, site_staff_ids = ?, updated_at = ? WHERE terminal_customer_id = ?')
          .run(nextEng ?? null, nextDisp ?? null, JSON.stringify(rep.next), now, p.terminal_customer_id);
      }
    }
  }
  if (tableExists(db, 'warehouse_managers')) {
    for (const wm of db.prepare('SELECT warehouse_id FROM warehouse_managers WHERE user_id = ?').all(fromUserId) as Array<{ warehouse_id: number }>) {
      const dup = db.prepare('SELECT 1 FROM warehouse_managers WHERE warehouse_id = ? AND user_id = ?').get(wm.warehouse_id, toUserId);
      if (dup) db.prepare('DELETE FROM warehouse_managers WHERE warehouse_id = ? AND user_id = ?').run(wm.warehouse_id, fromUserId);
      else db.prepare('UPDATE warehouse_managers SET user_id = ? WHERE warehouse_id = ? AND user_id = ?').run(toUserId, wm.warehouse_id, fromUserId);
    }
  }
  if (tableExists(db, 'stocktake_schedules')) {
    for (const s of db.prepare('SELECT id, reviewer_id, counter_ids FROM stocktake_schedules').all() as any[]) {
      const nextRev = s.reviewer_id === fromUserId ? toUserId : s.reviewer_id;
      const rep = replaceUserInIdArray(parseIdArray(s.counter_ids), fromUserId, toUserId);
      if (nextRev !== s.reviewer_id || rep.changed) {
        db.prepare('UPDATE stocktake_schedules SET reviewer_id = ?, counter_ids = ? WHERE id = ?')
          .run(nextRev, JSON.stringify(rep.next), s.id);
      }
    }
  }
  if (tableExists(db, 'reminder_rules')) {
    for (const r of db.prepare('SELECT code, receivers_json FROM reminder_rules').all() as any[]) {
      try {
        const specs = JSON.parse(r.receivers_json || '[]') as any[];
        let changed = false;
        const seenUsers = new Set<number>();
        const nextSpecs: any[] = [];
        for (const s of specs) {
          if (s && typeof s === 'object' && 'user' in s) {
            const uid = Number(s.user) === fromUserId ? toUserId : Number(s.user);
            if (Number(s.user) === fromUserId) changed = true;
            if (!seenUsers.has(uid)) {
              seenUsers.add(uid);
              nextSpecs.push({ user: uid });
            }
          } else {
            nextSpecs.push(s);
          }
        }
        if (changed) {
          db.prepare('UPDATE reminder_rules SET receivers_json = ?, updated_at = ? WHERE code = ?')
            .run(JSON.stringify(nextSpecs), now, r.code);
        }
      } catch { /* ignore */ }
    }
  }
}

function handoverPreview(db: Database.Database, userId: number) {
  const pendingTasks = countOpenWorkItems(db, userId);
  const contracts = [
    ...(db.prepare(`
      SELECT 'PURCHASE' AS contract_type, id, contract_no, supplier_name AS partner_name, audit_status
      FROM purchase_contracts WHERE owner_id = ? AND COALESCE(audit_status, 'DRAFT') != 'VOID'
    `).all(userId) as any[]),
    ...(db.prepare(`
      SELECT 'SALES' AS contract_type, s.id, s.contract_no, c.name AS partner_name, s.audit_status
      FROM sales_contracts s LEFT JOIN companies c ON c.id = s.customer_id
      WHERE s.owner_id = ? AND COALESCE(s.audit_status, 'DRAFT') != 'VOID'
    `).all(userId) as any[]),
  ];
  const subordinates = db.prepare("SELECT id, display_name, title FROM users WHERE manager_id = ? AND status = 'ACTIVE'").all(userId) as any[];
  const now = nowIso();
  const delegations = db.prepare(`
    SELECT d.id, d.user_id, a.display_name AS user_name, d.delegate_user_id, b.display_name AS delegate_name, d.start_at, d.end_at
    FROM user_delegations d JOIN users a ON a.id = d.user_id JOIN users b ON b.id = d.delegate_user_id
    WHERE d.status = 'ACTIVE' AND d.end_at > ? AND (d.user_id = ? OR d.delegate_user_id = ?)
  `).all(now, userId, userId) as any[];
  const assignments = scanPersistentAssignments(db, userId);
  return {
    pending_task_count: Number(pendingTasks),
    contracts,
    subordinates,
    delegations,
    assignment_count: assignments.length,
    assignments,
  };
}

export function registerAuthRoutes(app: Express, db: Database.Database) {
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // ---------------- 认证 ----------------
  app.post('/api/auth/login', (req, res) => {
    const data = parseBody(loginSchema, req, res);
    if (!data) return;
    const user = db.prepare('SELECT * FROM users WHERE mobile = ?').get(data.mobile) as any;
    if (!user) return res.status(401).json({ error: '手机号或密码错误' });

    const now = Date.now();
    if (user.locked_until && Date.parse(user.locked_until) > now) {
      const minutes = Math.ceil((Date.parse(user.locked_until) - now) / 60_000);
      return res.status(423).json({ error: `密码错误次数过多，请 ${minutes} 分钟后再试` });
    }

    if (!verifyPassword(data.password, user.password_hash, user.password_salt)) {
      const inWindow = user.last_failed_login_at && now - Date.parse(user.last_failed_login_at) < LOGIN_FAILURE_WINDOW_MS;
      const failures = (inWindow ? Number(user.failed_login_count || 0) : 0) + 1;
      if (failures >= LOGIN_MAX_FAILURES) {
        const lockedUntil = new Date(now + LOGIN_LOCK_MS).toISOString();
        db.prepare('UPDATE users SET failed_login_count = 0, last_failed_login_at = NULL, locked_until = ? WHERE id = ?').run(lockedUntil, user.id);
        writeOrgLog(db, 'USER', user.id, 'LOGIN_LOCKED', `连续 ${failures} 次密码错误，账号锁定至 ${lockedUntil}`);
        return res.status(423).json({ error: `密码错误次数过多，请 ${Math.ceil(LOGIN_LOCK_MS / 60_000)} 分钟后再试` });
      }
      db.prepare('UPDATE users SET failed_login_count = ?, last_failed_login_at = ? WHERE id = ?').run(failures, new Date(now).toISOString(), user.id);
      return res.status(401).json({ error: '手机号或密码错误' });
    }

    if (user.status !== 'ACTIVE') return res.status(403).json({ error: '账号已停用，请联系管理员' });

    db.prepare('UPDATE users SET failed_login_count = 0, last_failed_login_at = NULL, locked_until = NULL, last_login_at = ? WHERE id = ?').run(
      new Date(now).toISOString(),
      user.id
    );
    const session = createSession(db, user.id, data.client, { ip: req.ip, userAgent: req.get('user-agent') });
    setSessionCookie(res, session.token, session.expiresAt);
    const authUser = loadAuthUser(db, user.id, { token_hash: hashToken(session.token), client: data.client })!;
    res.json({ user: currentUserPayload(db, authUser) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = readSessionToken(req);
    if (token) revokeSession(db, hashToken(token));
    clearSessionCookie(res);
    res.json({ success: true });
  });

  app.get('/api/auth/me', (_req, res) => {
    res.json(currentUserPayload(db, currentUser()!));
  });

  app.post('/api/auth/change-password', (req, res) => {
    const me = currentUser()!;
    if (me.id <= 0) return res.status(400).json({ error: '测试模式下没有登录用户' });
    const data = parseBody(changePasswordSchema, req, res);
    if (!data) return;
    const user = getUserRow(db, me.id);
    if (!verifyPassword(data.old_password, user.password_hash, user.password_salt)) {
      return res.status(400).json({ error: '原密码不正确' });
    }
    const violations = validatePasswordStrength(data.new_password);
    if (violations.length) return rejectViolations(res, violations);
    if (data.new_password === data.old_password) return res.status(400).json({ error: '新密码不能与原密码相同' });

    const { hash, salt } = hashPassword(data.new_password);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, updated_at = ? WHERE id = ?').run(hash, salt, nowIso(), me.id);
      revokeUserSessions(db, me.id, me.session_token_hash);
      writeOrgLog(db, 'USER', me.id, 'PASSWORD_CHANGE', '修改密码');
    })();
    res.json({ success: true });
  });

  // ---------------- 部门 ----------------
  app.get('/api/departments', (_req, res) => {
    const rows = db.prepare(`
      SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.status = 'ACTIVE') AS user_count
      FROM departments d WHERE d.status = 'ACTIVE'
      ORDER BY d.sort_order, d.id
    `).all();
    res.json(rows);
  });

  const departmentParents = () =>
    new Map<number, number | null>((db.prepare('SELECT id, parent_id FROM departments').all() as any[]).map((d) => [d.id, d.parent_id ?? null]));

  app.post('/api/departments', (req, res) => {
    const data = parseBody(departmentSchema, req, res);
    if (!data) return;
    const parent = data.parent_id ? db.prepare("SELECT id FROM departments WHERE id = ? AND status = 'ACTIVE'").get(data.parent_id) : null;
    if (!parent) return res.status(400).json({ error: '请选择上级部门' });
    const id = Number(db.prepare('INSERT INTO departments (name, parent_id, sort_order) VALUES (?, ?, ?)').run(data.name, data.parent_id, data.sort_order).lastInsertRowid);
    writeOrgLog(db, 'DEPARTMENT', id, 'CREATE', `新建部门：${data.name}`);
    res.json(db.prepare('SELECT * FROM departments WHERE id = ?').get(id));
  });

  app.put('/api/departments/:id', (req, res) => {
    const id = Number(req.params.id);
    const dept = db.prepare("SELECT * FROM departments WHERE id = ? AND status = 'ACTIVE'").get(id) as any;
    if (!dept) return res.status(404).json({ error: '部门不存在' });
    const data = parseBody(departmentSchema, req, res);
    if (!data) return;
    // 根部门始终没有上级
    const isRoot = dept.parent_id === null;
    const parentId = isRoot ? null : data.parent_id ?? null;
    if (!isRoot) {
      const parent = parentId ? db.prepare("SELECT id FROM departments WHERE id = ? AND status = 'ACTIVE'").get(parentId) : null;
      if (!parent) return res.status(400).json({ error: '请选择上级部门' });
      const violations = validateDepartmentParent(id, parentId, departmentParents());
      if (violations.length) return rejectViolations(res, violations);
    }
    db.prepare('UPDATE departments SET name = ?, parent_id = ?, sort_order = ? WHERE id = ?').run(data.name, parentId, data.sort_order, id);
    writeOrgLog(db, 'DEPARTMENT', id, 'UPDATE', `修改部门：${dept.name} → ${data.name}`);
    res.json(db.prepare('SELECT * FROM departments WHERE id = ?').get(id));
  });

  app.delete('/api/departments/:id', (req, res) => {
    const id = Number(req.params.id);
    const dept = db.prepare("SELECT * FROM departments WHERE id = ? AND status = 'ACTIVE'").get(id) as any;
    if (!dept) return res.status(404).json({ error: '部门不存在' });
    if (dept.parent_id === null) return res.status(400).json({ error: '根部门不能删除' });
    const activeUsers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE department_id = ? AND status = 'ACTIVE'").get(id) as any).c;
    const children = (db.prepare("SELECT COUNT(*) AS c FROM departments WHERE parent_id = ? AND status = 'ACTIVE'").get(id) as any).c;
    if (activeUsers > 0 || children > 0) {
      return res.status(409).json({ error: `部门下仍有 ${activeUsers} 名在职用户、${children} 个子部门，不能删除` });
    }
    // 仍被停用用户或已删除子部门引用时只做停用，保留历史显示
    const referenced =
      (db.prepare('SELECT COUNT(*) AS c FROM users WHERE department_id = ?').get(id) as any).c +
      (db.prepare('SELECT COUNT(*) AS c FROM departments WHERE parent_id = ?').get(id) as any).c;
    if (referenced > 0) db.prepare("UPDATE departments SET status = 'DISABLED' WHERE id = ?").run(id);
    else db.prepare('DELETE FROM departments WHERE id = ?').run(id);
    writeOrgLog(db, 'DEPARTMENT', id, 'DELETE', `删除部门：${dept.name}`);
    res.json({ success: true });
  });

  // ---------------- 用户 ----------------
  app.get('/api/users', (req, res) => {
    const me = currentUser()!;
    const canManage = me.permissions.has('system.user.manage');
    const where: string[] = [];
    const params: unknown[] = [];
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) {
      where.push('(u.display_name LIKE ? OR u.mobile LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }
    if (req.query.department_id) {
      where.push('u.department_id = ?');
      params.push(Number(req.query.department_id));
    }
    if (typeof req.query.role === 'string' && req.query.role) {
      const roles = req.query.role.split(',').filter(Boolean);
      where.push(`EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code IN (${roles.map(() => '?').join(',')}))`);
      params.push(...roles);
    }
    if (typeof req.query.permission === 'string' && req.query.permission) {
      const perms = req.query.permission.split(',').filter(Boolean);
      if (perms.length > 0) {
        where.push(`EXISTS (SELECT 1 FROM user_roles r LEFT JOIN role_permissions rp ON rp.role_code = r.role_code WHERE r.user_id = u.id AND (r.role_code = ? OR rp.permission_code IN (${perms.map(() => '?').join(',')})))`);
        params.push(ADMIN_ROLE, ...perms);
      }
    }
    // 非管理员只能看到在职用户（供选人）
    const status = canManage && typeof req.query.status === 'string' ? req.query.status : 'ACTIVE';
    if (status !== 'ALL') {
      where.push('u.status = ?');
      params.push(status);
    }
    const ids = (db.prepare(`
      SELECT u.id FROM users u ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY u.status, u.department_id, u.display_name
    `).all(...params) as any[]).map((r) => r.id as number);

    if (canManage) return res.json(ids.map((id) => userDetail(db, id)));
    const summaries = ids.map((id) => {
      const u = userDetail(db, id)!;
      return { id: u.id, display_name: u.display_name, department_id: u.department_id, department_name: u.department_name, title: u.title, status: u.status, roles: u.roles };
    });
    res.json(summaries);
  });

  app.get('/api/users/:id', (req, res) => {
    const detail = userDetail(db, Number(req.params.id));
    if (!detail) return res.status(404).json({ error: '用户不存在' });
    res.json(detail);
  });

  /** 新建 / 编辑共用的校验 */
  function validateUserPayload(data: z.infer<typeof userCreateSchema>, userId: number | null) {
    const violations: RuleViolation[] = [...validateMobile(data.mobile), ...validateRoles(db, data.roles)];
    const dup = db.prepare('SELECT id FROM users WHERE mobile = ? AND id != ?').get(data.mobile, userId ?? 0);
    if (dup) violations.push({ field: 'mobile', message: '手机号已被其他用户使用' });
    if (!db.prepare("SELECT 1 FROM departments WHERE id = ? AND status = 'ACTIVE'").get(data.department_id)) {
      violations.push({ field: 'department_id', message: '所属部门不存在' });
    }
    if (data.manager_id) {
      if (!isActiveUser(db, data.manager_id)) violations.push({ field: 'manager_id', message: '直属上级需为在职用户' });
      else if (userId) violations.push(...validateManagerAssignment(userId, data.manager_id, managerMap(db)));
    }
    const scopeInput = data.data_scopes && data.data_scopes.length > 0 ? data.data_scopes : deriveScopes(db, data.roles);
    const { scopes, violations: scopeViolations } = normalizeScopes(db, scopeInput);
    violations.push(...scopeViolations);
    return { violations, scopes };
  }

  app.post('/api/users', (req, res) => {
    const data = parseBody(userCreateSchema, req, res);
    if (!data) return;
    const { violations, scopes } = validateUserPayload(data, null);
    if (violations.length) return rejectViolations(res, violations);

    const initialPassword = generateInitialPassword();
    const { hash, salt } = hashPassword(initialPassword);
    const id = db.transaction(() => {
      const userId = Number(
        db.prepare(`
          INSERT INTO users (mobile, display_name, email, department_id, title, manager_id, status, password_hash, password_salt, must_change_password, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, 1, ?)
        `).run(data.mobile, data.display_name, data.email ?? null, data.department_id, data.title ?? null, data.manager_id ?? null, hash, salt, nowIso()).lastInsertRowid
      );
      saveRolesAndScopes(db, userId, data.roles, scopes);
      writeOrgLog(db, 'USER', userId, 'CREATE', `新建用户：${data.display_name}（${data.mobile}）`);
      return userId;
    })();
    res.json({ user: userDetail(db, id), initial_password: initialPassword });
  });

  app.put('/api/users/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = getUserRow(db, id);
    if (!existing) return res.status(404).json({ error: '用户不存在' });
    const data = parseBody(userUpdateSchema, req, res);
    if (!data) return;
    const { violations, scopes } = validateUserPayload(data, id);
    const wasAdmin = rolesOf(db, id).includes(ADMIN_ROLE);
    if (wasAdmin && !data.roles.includes(ADMIN_ROLE) && existing.status === 'ACTIVE' && activeAdminIds(db).length <= 1) {
      violations.push({ field: 'roles', message: '这是最后一位系统管理员，不能移除其管理员角色' });
    }
    if (violations.length) return rejectViolations(res, violations);

    db.transaction(() => {
      db.prepare(`
        UPDATE users SET mobile = ?, display_name = ?, email = ?, department_id = ?, title = ?, manager_id = ?, updated_at = ?
        WHERE id = ?
      `).run(data.mobile, data.display_name, data.email ?? null, data.department_id, data.title ?? null, data.manager_id ?? null, nowIso(), id);
      saveRolesAndScopes(db, id, data.roles, scopes);
      writeOrgLog(db, 'USER', id, 'UPDATE', `修改用户：${data.display_name}`);
    })();
    res.json(userDetail(db, id));
  });

  app.post('/api/users/:id/reset-password', (req, res) => {
    const id = Number(req.params.id);
    const user = getUserRow(db, id);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    const initialPassword = generateInitialPassword();
    const { hash, salt } = hashPassword(initialPassword);
    db.transaction(() => {
      db.prepare(`
        UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 1,
          failed_login_count = 0, last_failed_login_at = NULL, locked_until = NULL, updated_at = ?
        WHERE id = ?
      `).run(hash, salt, nowIso(), id);
      revokeUserSessions(db, id);
      writeOrgLog(db, 'USER', id, 'PASSWORD_RESET', `重置密码：${user.display_name}`);
    })();
    res.json({ initial_password: initialPassword });
  });

  app.get('/api/users/:id/handover-preview', (req, res) => {
    const id = Number(req.params.id);
    if (!getUserRow(db, id)) return res.status(404).json({ error: '用户不存在' });
    res.json(handoverPreview(db, id));
  });

  app.post('/api/users/:id/disable', (req, res) => {
    const id = Number(req.params.id);
    const user = getUserRow(db, id);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    if (user.status !== 'ACTIVE') return res.status(400).json({ error: '该用户已停用' });
    if (id === actorId()) return res.status(400).json({ error: '不能停用自己' });
    if (rolesOf(db, id).includes(ADMIN_ROLE) && activeAdminIds(db).length <= 1) {
      return res.status(409).json({ error: '这是最后一位系统管理员，不能停用' });
    }
    const data = parseBody(userDisableSchema, req, res);
    if (!data) return;

    const preview = handoverPreview(db, id);
    const assignmentReceiverId = data.assignment_receiver_id ?? data.task_receiver_id ?? data.contract_receiver_id ?? null;
    const missing: string[] = [];
    if ((preview.pending_task_count > 0 && !data.task_receiver_id) || (preview.contracts.length > 0 && !data.contract_receiver_id)) {
      missing.push(`该用户还有 ${preview.pending_task_count} 条待办/未结工单、${preview.contracts.length} 份负责中的合同，请先指定接手人`);
    }
    if (preview.assignment_count > 0 && !assignmentReceiverId) {
      missing.push(`该用户还有 ${preview.assignment_count} 项流程与岗位分工配置，请先指定接手人`);
    }
    if (preview.subordinates.length > 0 && !data.new_manager_id) {
      missing.push(`该用户是 ${preview.subordinates.length} 人的直属上级，请为他们指定新上级`);
    }
    if (missing.length) return res.status(409).json({ error: missing.join('；'), preview });

    const violations: RuleViolation[] = [];
    const checkReceiver = (receiverId: number | null | undefined, field: string, label: string) => {
      if (!receiverId) return;
      if (receiverId === id || !isActiveUser(db, receiverId)) violations.push({ field, message: `${label}需为其他在职用户` });
    };
    checkReceiver(data.task_receiver_id, 'task_receiver_id', '待办接手人');
    checkReceiver(data.contract_receiver_id, 'contract_receiver_id', '合同接手人');
    checkReceiver(data.assignment_receiver_id, 'assignment_receiver_id', '流程与配置接手人');
    checkReceiver(data.new_manager_id, 'new_manager_id', '新上级');
    if (data.new_manager_id && preview.subordinates.length > 0) {
      const managers = managerMap(db);
      for (const sub of preview.subordinates) managers.set(sub.id, null);
      for (const sub of preview.subordinates) {
        const v = validateManagerAssignment(sub.id, data.new_manager_id, managers);
        if (v.length) {
          violations.push({ field: 'new_manager_id', message: `新上级不能是 ${sub.display_name} 本人或其下级` });
          break;
        }
        managers.set(sub.id, data.new_manager_id);
      }
    }
    if (violations.length) return rejectViolations(res, violations);

    const now = nowIso();
    db.transaction(() => {
      if (preview.pending_task_count > 0 && data.task_receiver_id) {
        transferOpenWork(db, id, data.task_receiver_id, `人员停用交接：${user.display_name}`);
      }
      if (preview.assignment_count > 0 && assignmentReceiverId) {
        transferPersistentAssignments(db, id, assignmentReceiverId, now);
      }
      if (data.contract_receiver_id) {
        const receiverName = getUserRow(db, data.contract_receiver_id).display_name;
        for (const c of preview.contracts) {
          const table = c.contract_type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
          db.prepare(`UPDATE ${table} SET owner_id = ? WHERE id = ?`).run(data.contract_receiver_id, c.id);
          writeOrgLog(db, `${c.contract_type}_CONTRACT`, c.id, 'UPDATE', `合同负责人变更：${user.display_name} → ${receiverName}（人员停用交接）`, {
            name: 'owner_id', oldValue: id, newValue: data.contract_receiver_id,
          });
        }
      }
      if (data.new_manager_id) {
        db.prepare("UPDATE users SET manager_id = ?, updated_at = ? WHERE manager_id = ? AND status = 'ACTIVE'").run(data.new_manager_id, now, id);
      }
      db.prepare(`
        UPDATE user_delegations SET status = 'CANCELLED', cancelled_at = ?
        WHERE status = 'ACTIVE' AND (user_id = ? OR delegate_user_id = ?)
      `).run(now, id, id);
      db.prepare("UPDATE users SET status = 'DISABLED', updated_at = ? WHERE id = ?").run(now, id);
      revokeUserSessions(db, id);
      writeOrgLog(db, 'USER', id, 'STATUS_CHANGE', `停用用户：${user.display_name}`);
    })();
    res.json({ success: true });
  });

  app.post('/api/users/:id/enable', (req, res) => {
    const id = Number(req.params.id);
    const user = getUserRow(db, id);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    db.prepare("UPDATE users SET status = 'ACTIVE', failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
    writeOrgLog(db, 'USER', id, 'STATUS_CHANGE', `启用用户：${user.display_name}`);
    res.json(userDetail(db, id));
  });

  // ---------------- 角色与权限点 ----------------
  const roleDetail = (code: string) => {
    const role = db.prepare('SELECT * FROM roles WHERE code = ?').get(code) as any;
    if (!role) return null;
    const permissions = code === ADMIN_ROLE
      ? Array.from(PERMISSION_CODES)
      : (db.prepare('SELECT permission_code FROM role_permissions WHERE role_code = ? ORDER BY permission_code').all(code) as any[]).map((r) => r.permission_code);
    const userCount = (db.prepare(`
      SELECT COUNT(*) AS c FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role_code = ? AND u.status = 'ACTIVE'
    `).get(code) as any).c;
    return { ...role, builtin: Boolean(role.builtin), permissions, user_count: userCount };
  };

  app.get('/api/roles', (_req, res) => {
    const codes = (db.prepare('SELECT code FROM roles ORDER BY builtin DESC, created_at, code').all() as any[]).map((r) => r.code);
    res.json(codes.map(roleDetail));
  });

  app.get('/api/permissions', (_req, res) => {
    res.json(PERMISSIONS);
  });

  const validatePermissionCodes = (codes: string[]): RuleViolation[] => {
    const invalid = codes.filter((c) => !PERMISSION_CODES.has(c));
    return invalid.length ? [{ field: 'permissions', message: `权限点不存在：${invalid.join('、')}` }] : [];
  };

  const replaceRolePermissions = (code: string, permissions: string[]) => {
    db.prepare('DELETE FROM role_permissions WHERE role_code = ?').run(code);
    const ins = db.prepare('INSERT INTO role_permissions (role_code, permission_code) VALUES (?, ?)');
    for (const p of new Set(permissions)) ins.run(code, p);
  };

  app.post('/api/roles', (req, res) => {
    const data = parseBody(roleCreateSchema, req, res);
    if (!data) return;
    const rawCode = (data.code ?? '').trim();
    const violations = [...(rawCode ? validateRoleCode(rawCode) : []), ...validatePermissionCodes(data.permissions)];
    if (rawCode && db.prepare('SELECT 1 FROM roles WHERE code = ?').get(rawCode)) violations.push({ field: 'code', message: '角色编码已存在' });
    if (violations.length) return rejectViolations(res, violations);
    const defaultScope = data.default_scope ?? 'SELF';
    const code = db.transaction(() => {
      const assigned = rawCode || allocateCode(db, 'ROLE');
      if (rawCode) registerCode(db, assigned, 'ROLE');
      db.prepare('INSERT INTO roles (code, name, description, builtin, default_scope) VALUES (?, ?, ?, 0, ?)').run(assigned, data.name, data.description ?? null, defaultScope);
      replaceRolePermissions(assigned, data.permissions);
      writeOrgLog(db, 'ROLE', 0, 'CREATE', `新建角色：${data.name}（${assigned}）`);
      return assigned;
    })();
    res.json(roleDetail(code));
  });

  app.put('/api/roles/:code', (req, res) => {
    const code = String(req.params.code);
    const role = db.prepare('SELECT * FROM roles WHERE code = ?').get(code) as any;
    if (!role) return res.status(404).json({ error: '角色不存在' });
    if (code === ADMIN_ROLE) return res.status(400).json({ error: '系统管理员角色不可修改' });
    const data = parseBody(roleUpdateSchema, req, res);
    if (!data) return;
    const violations = validatePermissionCodes(data.permissions);
    if (violations.length) return rejectViolations(res, violations);
    const before = roleDetail(code)!.permissions as string[];
    const nextScope = data.default_scope ?? role.default_scope ?? 'SELF';
    db.transaction(() => {
      db.prepare('UPDATE roles SET name = ?, description = ?, default_scope = ? WHERE code = ?').run(data.name, data.description ?? null, nextScope, code);
      replaceRolePermissions(code, data.permissions);
      const added = data.permissions.filter((p) => !before.includes(p));
      const removed = before.filter((p) => !data.permissions.includes(p));
      writeOrgLog(db, 'ROLE', 0, 'UPDATE', `修改角色 ${code}：新增 ${added.join('、') || '无'}；移除 ${removed.join('、') || '无'}`);
    })();
    res.json(roleDetail(code));
  });

  app.delete('/api/roles/:code', (req, res) => {
    const code = String(req.params.code);
    const role = db.prepare('SELECT * FROM roles WHERE code = ?').get(code) as any;
    if (!role) return res.status(404).json({ error: '角色不存在' });
    if (role.builtin) return res.status(400).json({ error: '内置角色不能删除' });
    const used = (db.prepare('SELECT COUNT(*) AS c FROM user_roles WHERE role_code = ?').get(code) as any).c;
    if (used > 0) return res.status(409).json({ error: `还有 ${used} 名用户使用该角色，不能删除` });
    db.transaction(() => {
      db.prepare('DELETE FROM roles WHERE code = ?').run(code);
      writeOrgLog(db, 'ROLE', 0, 'DELETE', `删除角色：${role.name}（${code}）`);
    })();
    res.json({ success: true });
  });

  // ---------------- 代理 ----------------
  app.get('/api/delegations', (req, res) => {
    const me = currentUser()!;
    const all = req.query.all === '1' && me.permissions.has('system.user.manage');
    const rows = db.prepare(`
      SELECT d.*, a.display_name AS user_name, b.display_name AS delegate_name
      FROM user_delegations d JOIN users a ON a.id = d.user_id JOIN users b ON b.id = d.delegate_user_id
      ${all ? '' : 'WHERE d.user_id = ? OR d.delegate_user_id = ?'}
      ORDER BY d.start_at DESC
    `).all(...(all ? [] : [me.id, me.id]));
    res.json(rows);
  });

  app.post('/api/delegations', (req, res) => {
    const me = currentUser()!;
    const data = parseBody(delegationCreateSchema, req, res);
    if (!data) return;
    const userId = data.user_id ?? me.id;
    if (!userId) return res.status(400).json({ error: '请选择被代理人' });
    if (userId !== me.id && !me.permissions.has('system.user.manage')) {
      return res.status(403).json({ error: '缺少权限：管理用户、部门、他人代理' });
    }
    if (!isActiveUser(db, userId)) return res.status(400).json({ error: '被代理人需为在职用户' });
    if (!isActiveUser(db, data.delegate_user_id)) return res.status(400).json({ error: '代理人需为在职用户' });

    const toIso = (v: string) => {
      const t = Date.parse(v);
      return Number.isNaN(t) ? '' : new Date(t).toISOString();
    };
    const input = { user_id: userId, delegate_user_id: data.delegate_user_id, start_at: toIso(data.start_at), end_at: toIso(data.end_at) };
    const existing = db.prepare("SELECT * FROM user_delegations WHERE status = 'ACTIVE' AND end_at > ?").all(nowIso()) as DelegationLike[];
    const violations = validateDelegation(input, existing);
    if (violations.length) return rejectViolations(res, violations);

    const id = Number(
      db.prepare(`
        INSERT INTO user_delegations (user_id, delegate_user_id, start_at, end_at, reason, status, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
      `).run(input.user_id, input.delegate_user_id, input.start_at, input.end_at, data.reason ?? null, actorId(), nowIso()).lastInsertRowid
    );
    writeOrgLog(db, 'USER', userId, 'DELEGATION_CREATE', `设置代理：${input.start_at} 至 ${input.end_at}`);
    activateDueDelegations(db);
    res.json(db.prepare('SELECT * FROM user_delegations WHERE id = ?').get(id));
  });

  app.post('/api/delegations/:id/cancel', (req, res) => {
    const me = currentUser()!;
    const delegation = db.prepare('SELECT * FROM user_delegations WHERE id = ?').get(Number(req.params.id)) as any;
    if (!delegation) return res.status(404).json({ error: '代理设置不存在' });
    if (delegation.user_id !== me.id && !me.permissions.has('system.user.manage')) {
      return res.status(403).json({ error: '只能取消自己的代理' });
    }
    if (delegation.status !== 'ACTIVE') return res.status(400).json({ error: '该代理已取消' });
    db.prepare("UPDATE user_delegations SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?").run(nowIso(), delegation.id);
    writeOrgLog(db, 'USER', delegation.user_id, 'DELEGATION_CANCEL', '取消代理');
    res.json({ success: true });
  });

  // ---------------- 合同负责人移交 ----------------
  for (const kind of ['PURCHASE', 'SALES'] as const) {
    const table = kind === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
    const prefix = kind === 'PURCHASE' ? 'purchase-contracts' : 'sales-contracts';
    app.put(`/api/${prefix}/:id/owner`, (req, res) => {
      const contractId = Number(req.params.id);
      const contract = db.prepare(`SELECT id, owner_id FROM ${table} WHERE id = ?`).get(contractId) as any;
      if (!contract) return res.status(404).json({ error: '合同不存在' });
      const data = parseBody(ownerTransferSchema, req, res);
      if (!data) return;
      const violation = validateContractOwner(db, data.owner_id);
      if (violation) return res.status(400).json({ error: violation });
      const oldName = contract.owner_id ? getUserRow(db, contract.owner_id)?.display_name ?? '' : '';
      const newName = getUserRow(db, data.owner_id).display_name;
      db.transaction(() => {
        db.prepare(`UPDATE ${table} SET owner_id = ? WHERE id = ?`).run(data.owner_id, contractId);
        writeOrgLog(db, `${kind}_CONTRACT`, contractId, 'UPDATE', `合同负责人变更：${oldName || '(空)'} → ${newName}${data.reason ? `，原因：${data.reason}` : ''}`, {
          name: 'owner_id', oldValue: contract.owner_id, newValue: data.owner_id,
        });
        // 处理人为“合同负责人”的进行中环节一并转给新负责人（S2 需求 17.1）
        if (contract.owner_id) transferOwnerTasks(db, kind, contractId, contract.owner_id, data.owner_id, `合同负责人移交${data.reason ? `：${data.reason}` : ''}`);
      })();
      res.json({ success: true, owner_id: data.owner_id, owner_name: newName });
    });
  }
}

/** 合同负责人：任意在职用户均可直接指定；合法时返回 null */
export function validateContractOwner(db: Database.Database, ownerId: number | null | undefined): string | null {
  if (!ownerId) return '请选择合同负责人';
  if (!isActiveUser(db, ownerId)) return '合同负责人需为在职用户';
  return null;
}
