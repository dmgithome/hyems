// --------------------------------------------
// 认证、权限、数据范围、金额 —— 统一在请求入口处理
// 顺序：识别用户 → 强制改密拦截 → 路由权限 → 数据范围（详情 404）→ 金额写入拦截 → 响应脱敏
// --------------------------------------------
import type { NextFunction, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import { ADMIN_ROLE, containsAmountField, permissionLabel } from '../../shared/domain/permissions';
import type { ScopedEntity } from '../../shared/domain/org';
import { currentContext, runWithContext, type AuthUser } from './context';
import { maskResponseAmounts } from './masking';
import { matchRouteRule, type RouteRule } from './routePermissions';
import { isAuthOff } from './schema';
import { checkSession, OFF_MODE_USER, RequestScope } from './service';

export const SESSION_COOKIE = 'ems_session';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** 首次登录必须先改密，期间只放行这些接口 */
const PASSWORD_CHANGE_ALLOWED = new Set(['/api/auth/me', '/api/auth/change-password', '/api/auth/logout']);

export function readSessionToken(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === SESSION_COOKIE) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

export function setSessionCookie(res: Response, token: string, expiresAt: string) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production' || process.env.EMS_COOKIE_SECURE === '1',
    expires: new Date(expiresAt),
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export const canViewAmounts = (user: AuthUser) => user.permissions.has('contract.amount.view');

/** 提取请求指向的单份合同（详情、子表、款项计划、发票、操作日志） */
function extractRequestedContract(req: Request): { type: 'PURCHASE' | 'SALES'; id: number } | null {
  const m1 = /^\/api\/(purchase|sales)-contracts\/(\d+)(?:\/|$)/.exec(req.path);
  if (m1) return { type: m1[1].toUpperCase() as 'PURCHASE' | 'SALES', id: Number(m1[2]) };
  const m2 = /^\/api\/(?:mobile\/)?contracts\/(purchase|sales)\/(\d+)(?:\/|$)/i.exec(req.path);
  if (m2) return { type: m2[1].toUpperCase() as 'PURCHASE' | 'SALES', id: Number(m2[2]) };
  const m3 = /^\/api\/contracts\/(\d+)\/invoices\/?$/.exec(req.path);
  if (m3) {
    const t = String(req.method === 'GET' ? req.query.type : req.body?.contract_type || '').toUpperCase();
    if (t === 'PURCHASE' || t === 'SALES') return { type: t, id: Number(m3[1]) };
  }
  const m4 = /^\/api\/operation-logs\/entity\/(PURCHASE_CONTRACT|SALES_CONTRACT)\/(\d+)\/?$/.exec(req.path);
  if (m4) return { type: m4[1] === 'PURCHASE_CONTRACT' ? 'PURCHASE' : 'SALES', id: Number(m4[2]) };
  return null;
}

/**
 * 指派即放行：被直接指派到某份合同（负责人、创建人、流程任务处理人/原处理人）或报废单确认任务的用户，
 * 即使角色没有对应的模块查看权限点，也可只读访问该单据详情与子资源，避免点开待办报 403。
 */
function isAssignedToRequestedReadResource(db: Database.Database, req: Request, user: AuthUser): boolean {
  if (req.method !== 'GET' || user.id <= 0) return false;
  const contract = extractRequestedContract(req);
  if (contract) {
    try {
      const table = contract.type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
      const row = db.prepare(`SELECT owner_id, created_by_id FROM ${table} WHERE id = ?`).get(contract.id) as any;
      if (row && (row.owner_id === user.id || row.created_by_id === user.id)) return true;
      const handled = db.prepare(`
        SELECT 1 FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ? AND (handler_id = ? OR principal_id = ? OR done_by = ?) LIMIT 1
      `).get(contract.type, contract.id, user.id, user.id, user.id);
      if (handled) return true;
    } catch {
      return false;
    }
  }
  const scrap = /^\/api\/scrap-orders\/(\d+)\/export\/?$/.exec(req.path);
  if (scrap) {
    try {
      const scrapId = Number(scrap[1]);
      const own = db.prepare('SELECT 1 FROM scrap_orders WHERE id = ? AND created_by = ?').get(scrapId, user.id);
      if (own) return true;
      return Boolean(db.prepare(`
        SELECT 1 FROM confirm_tasks ct JOIN confirm_flows cf ON cf.id = ct.flow_id
        WHERE cf.biz_type = 'SCRAP' AND cf.biz_id = ? AND (ct.handler_id = ? OR ct.principal_id = ?) LIMIT 1
      `).get(scrapId, user.id, user.id));
    } catch {
      return false;
    }
  }
  return false;
}

/** 返回缺少的权限名称；满足时返回 null */
function missingPermission(db: Database.Database, req: Request, user: AuthUser, match: { rule: RouteRule; params: Record<string, string> } | null): string | null {
  if (user.roles.includes(ADMIN_ROLE)) return null;
  if (!match) {
    return WRITE_METHODS.has(req.method) ? '系统管理员（该接口未登记权限）' : null;
  }
  const requirement = match.rule.permission;
  if (requirement === 'PUBLIC' || requirement === 'LOGIN') return null;
  const resolved = typeof requirement === 'function' ? requirement(req, match.params) : requirement;
  if (resolved === 'LOGIN' || resolved === 'PUBLIC') return null;
  const codes = Array.isArray(resolved) ? resolved : [resolved];
  if (codes.some((code) => user.permissions.has(code))) return null;
  if (isAssignedToRequestedReadResource(db, req, user)) return null;
  return codes.map(permissionLabel).join(' 或 ');
}

function amountExtraKeys(db: Database.Database): Set<string> {
  const rows = db.prepare('SELECT DISTINCT key FROM custom_field_definitions WHERE is_amount = 1').all() as Array<{ key: string }>;
  return new Set(rows.map((r) => r.key));
}

// --------------------------------------------
// 详情与子资源：数据范围外返回 404（不泄露是否存在）
// --------------------------------------------
interface ScopeGuard {
  method?: string;
  pattern: RegExp;
  entity: (m: RegExpExecArray, req: Request) => ScopedEntity | null;
  load: (db: Database.Database, m: RegExpExecArray, req: Request) => unknown;
}

const byId = (table: string) => (db: Database.Database, m: RegExpExecArray) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(m[1]));
const deviceBySn = (db: Database.Database, m: RegExpExecArray) =>
  db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(decodeURIComponent(m[1]));

const invoiceContractType = (req: Request) => (req.method === 'GET' ? req.query.type : req.body?.contract_type);

const LOG_ENTITY: Record<string, { entity: ScopedEntity; table: string }> = {
  PURCHASE_CONTRACT: { entity: 'PURCHASE_CONTRACT', table: 'purchase_contracts' },
  SALES_CONTRACT: { entity: 'SALES_CONTRACT', table: 'sales_contracts' },
  DEVICE: { entity: 'DEVICE', table: 'devices' },
  REPAIR_TICKET: { entity: 'REPAIR', table: 'repair_tickets' },
};

const SCOPE_GUARDS: ScopeGuard[] = [
  { pattern: /^\/api\/purchase-contracts\/(\d+)(?:\/|$)/, entity: () => 'PURCHASE_CONTRACT', load: byId('purchase_contracts') },
  { pattern: /^\/api\/sales-contracts\/(\d+)(?:\/|$)/, entity: () => 'SALES_CONTRACT', load: byId('sales_contracts') },
  {
    pattern: /^\/api\/contracts\/(\d+)\/invoices\/?$/,
    entity: (_m, req) => {
      const type = invoiceContractType(req);
      return type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : type === 'SALES' ? 'SALES_CONTRACT' : null;
    },
    load: (db, m, req) => {
      const type = invoiceContractType(req);
      const table = type === 'PURCHASE' ? 'purchase_contracts' : type === 'SALES' ? 'sales_contracts' : null;
      return table ? db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(m[1])) : null;
    },
  },
  {
    pattern: /^\/api\/contracts\/(purchase|sales)\/(\d+)(?:\/|$)/i,
    entity: (m) => (m[1].toUpperCase() === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'),
    load: (db, m) => db.prepare(`SELECT * FROM ${m[1].toUpperCase() === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(Number(m[2])),
  },
  { pattern: /^\/api\/repairs\/(\d+)(?:\/|$)/, entity: () => 'REPAIR', load: byId('repair_tickets') },
  { pattern: /^\/api\/returns\/(\d+)(?:\/|$)/, entity: () => 'RETURN', load: byId('return_orders') },
  { pattern: /^\/api\/loans\/(\d+)(?:\/|$)/, entity: () => 'LOAN', load: byId('loan_orders') },
  { pattern: /^\/api\/loan-contracts\/(\d+)(?:\/|$)/, entity: () => 'LOAN_CONTRACT', load: byId('loan_contracts') },
  { pattern: /^\/api\/stock-documents\/(\d+)\/?$/, entity: () => 'STOCK_DOCUMENT', load: byId('stock_documents') },
  { method: 'PUT', pattern: /^\/api\/devices\/(\d+)\/?$/, entity: () => 'DEVICE', load: byId('devices') },
  { pattern: /^\/api\/devices\/([^/]+)\/repairs\/?$/, entity: () => 'DEVICE', load: deviceBySn },
  { pattern: /^\/api\/device-history\/([^/]+)\/?$/, entity: () => 'DEVICE', load: deviceBySn },
  {
    pattern: /^\/api\/operation-logs\/entity\/([A-Z_]+)\/(\d+)\/?$/,
    entity: (m) => LOG_ENTITY[m[1]]?.entity ?? null,
    load: (db, m) => {
      const target = LOG_ENTITY[m[1]];
      return target ? db.prepare(`SELECT * FROM ${target.table} WHERE id = ?`).get(Number(m[2])) : null;
    },
  },
];

function outOfScope(db: Database.Database, req: Request, scope: RequestScope): boolean {
  if (scope.unrestricted) return false;
  for (const guard of SCOPE_GUARDS) {
    if (guard.method && guard.method !== req.method) continue;
    const m = guard.pattern.exec(req.path);
    if (!m) continue;
    const entity = guard.entity(m, req);
    if (!entity) return false;
    const row = guard.load(db, m, req);
    // 记录不存在时交给路由自己返回 404
    return Boolean(row) && !scope.canSee(entity, row);
  }
  return false;
}

/**
 * 合同流程审批环节的处理人可看该合同金额（S1 需求 8.4）：
 * 只对单份合同的详情与子资源放开，列表仍按权限脱敏。
 */
function isApproverOfRequestedContract(db: Database.Database, req: Request, user: AuthUser): boolean {
  if (user.id <= 0) return false;
  const contract = extractRequestedContract(req);
  if (!contract) return false;
  try {
    return Boolean(db.prepare(`
      SELECT 1 FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ? AND step_kind = 'APPROVE' AND (handler_id = ? OR principal_id = ?) LIMIT 1
    `).get(contract.type, contract.id, user.id, user.id));
  } catch {
    return false; // 流程表尚未创建
  }
}

export function createAuthMiddleware(db: Database.Database) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) return next();
    const match = matchRouteRule(req.method, req.path);
    const isPublic = match?.rule.permission === 'PUBLIC' || req.path.startsWith('/api/public/');

    let user: AuthUser | null = null;
    if (isAuthOff()) {
      user = OFF_MODE_USER;
    } else {
      const token = readSessionToken(req);
      const check = checkSession(db, token);
      if (check.ok === true) {
        user = check.user;
        if (check.refreshed && token) setSessionCookie(res, token, check.expiresAt);
      } else if (!isPublic) {
        const expired = 'reason' in check && check.reason === 'EXPIRED';
        return res.status(401).json({
          error: expired ? '登录已过期，请重新登录' : '请先登录',
          code: 'UNAUTHENTICATED',
        });
      }
    }
    if (!user) return next();

    const scope = new RequestScope(db, user);
    const authUser = user;
    runWithContext({ user: authUser, scope }, () => {
      if (authUser.must_change_password && !PASSWORD_CHANGE_ALLOWED.has(req.path) && !isPublic) {
        return res.status(403).json({ error: '首次登录请先修改密码', code: 'PASSWORD_CHANGE_REQUIRED' });
      }

      const missing = missingPermission(db, req, authUser, match);
      if (missing) {
        return res.status(403).json({ error: `缺少权限：${missing}`, code: 'FORBIDDEN' });
      }

      if (outOfScope(db, req, scope)) {
        return res.status(404).json({ error: '记录不存在' });
      }

      if (!canViewAmounts(authUser) && !isApproverOfRequestedContract(db, req, authUser)) {
        const extraKeys = amountExtraKeys(db);
        if (WRITE_METHODS.has(req.method) && containsAmountField(req.body, extraKeys)) {
          return res.status(403).json({ error: `缺少权限：${permissionLabel('contract.amount.view')}（不能提交金额）`, code: 'FORBIDDEN' });
        }
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(maskResponseAmounts(body, extraKeys));
      }

      next();
    });
  };
}

// --------------------------------------------
// 供路由使用的数据范围工具（从请求上下文取）
// --------------------------------------------
const scopeOfRequest = (): RequestScope | null => (currentContext()?.scope as RequestScope | undefined) ?? null;

/** 列表按数据范围过滤；无请求上下文（off 模式外的内部调用）时原样返回 */
export function scopeFilter<T>(entity: ScopedEntity, rows: T[]): T[] {
  const scope = scopeOfRequest();
  return scope ? scope.filter(entity, rows) : rows;
}

export function scopeCanSee(entity: ScopedEntity, row: unknown): boolean {
  const scope = scopeOfRequest();
  return scope ? scope.canSee(entity, row) : true;
}

/** 设备分页查询的数据范围条件 */
export function deviceScopeSql(alias = ''): { sql: string; params: number[] } {
  const scope = scopeOfRequest();
  return scope ? scope.deviceSql(alias) : { sql: '1=1', params: [] };
}
