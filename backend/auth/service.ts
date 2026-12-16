// --------------------------------------------
// 用户加载、会话、数据范围
// --------------------------------------------
import type Database from 'better-sqlite3';
import { PERMISSION_CODES, permissionsOfRoles } from '../../shared/domain/permissions';
import {
  collectDepartmentTree,
  isRowInScope,
  type ScopeContext,
  type ScopeRule,
  type ScopedEntity,
  type ScopedRow,
} from '../../shared/domain/org';
import type { AuthUser } from './context';
import { generateSessionToken, hashToken } from './password';

export const SESSION_TTL_MS: Record<'PC' | 'MOBILE', number> = {
  PC: 8 * 3600_000,
  MOBILE: 30 * 24 * 3600_000,
};
/** 续期写库的最小间隔 */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60_000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
export const LOGIN_LOCK_MS = 15 * 60_000;

export const OFF_MODE_USER: AuthUser = {
  id: 0,
  display_name: 'Admin',
  mobile: '',
  department_id: null,
  department_name: null,
  title: null,
  manager_id: null,
  roles: ['ADMIN'],
  permissions: new Set(PERMISSION_CODES),
  scopes: [{ scope_type: 'ALL' }],
  must_change_password: false,
  session_token_hash: null,
  client: 'PC',
};

const nowIso = () => new Date().toISOString();

export function loadAuthUser(
  db: Database.Database,
  userId: number,
  session?: { token_hash: string; client: string }
): AuthUser | null {
  const row = db.prepare(`
    SELECT u.*, d.name AS department_name
    FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.id = ?
  `).get(userId) as any;
  if (!row || row.status !== 'ACTIVE') return null;

  const roles = (db.prepare('SELECT role_code FROM user_roles WHERE user_id = ? ORDER BY role_code').all(userId) as any[]).map((r) => r.role_code as string);
  const rolePermissions = new Map<string, Set<string>>();
  if (roles.length > 0) {
    const rows = db.prepare(
      `SELECT role_code, permission_code FROM role_permissions WHERE role_code IN (${roles.map(() => '?').join(',')})`
    ).all(...roles) as any[];
    for (const r of rows) {
      const set = rolePermissions.get(r.role_code) ?? new Set<string>();
      set.add(r.permission_code);
      rolePermissions.set(r.role_code, set);
    }
  }
  const rawScopes = (db.prepare('SELECT scope_type, ref_id FROM user_data_scopes WHERE user_id = ? ORDER BY id').all(userId) as any[]).map(
    (s) => ({ scope_type: s.scope_type, ref_id: s.ref_id ?? null }) as ScopeRule
  );
  const scopes = mergeScopes(rawScopes, [{ scope_type: 'SELF', ref_id: null }, ...loadAssignedSiteScopes(db, userId)]);

  return {
    id: row.id,
    display_name: row.display_name,
    mobile: row.mobile,
    department_id: row.department_id ?? null,
    department_name: row.department_name ?? null,
    title: row.title ?? null,
    manager_id: row.manager_id ?? null,
    roles,
    permissions: permissionsOfRoles(roles, rolePermissions),
    scopes,
    must_change_password: Boolean(row.must_change_password),
    session_token_hash: session?.token_hash ?? null,
    client: session?.client === 'MOBILE' ? 'MOBILE' : 'PC',
  };
}

export function createSession(
  db: Database.Database,
  userId: number,
  client: 'PC' | 'MOBILE',
  meta: { ip?: string | null; userAgent?: string | null }
): { token: string; expiresAt: string } {
  const token = generateSessionToken();
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_MS[client]).toISOString();
  db.prepare(`
    INSERT INTO auth_sessions (token_hash, user_id, client, created_at, last_seen_at, expires_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(hashToken(token), userId, client, new Date(now).toISOString(), new Date(now).toISOString(), expiresAt, meta.ip ?? null, meta.userAgent ?? null);
  return { token, expiresAt };
}

export type SessionCheck =
  | { ok: true; user: AuthUser; expiresAt: string; refreshed: boolean }
  | { ok: false; reason: 'MISSING' | 'EXPIRED' };

/** 校验令牌：未撤销、未过期、用户在职；距上次续期超过 5 分钟时顺延有效期 */
export function checkSession(db: Database.Database, token: string | null | undefined): SessionCheck {
  if (!token) return { ok: false, reason: 'MISSING' };
  const tokenHash = hashToken(token);
  const session = db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash) as any;
  if (!session || session.revoked_at) return { ok: false, reason: session ? 'EXPIRED' : 'MISSING' };
  const now = Date.now();
  if (Date.parse(session.expires_at) <= now) return { ok: false, reason: 'EXPIRED' };

  const user = loadAuthUser(db, session.user_id, { token_hash: tokenHash, client: session.client });
  if (!user) return { ok: false, reason: 'EXPIRED' };

  let expiresAt = session.expires_at as string;
  let refreshed = false;
  if (now - Date.parse(session.last_seen_at) >= SESSION_TOUCH_INTERVAL_MS) {
    const client = session.client === 'MOBILE' ? 'MOBILE' : 'PC';
    expiresAt = new Date(now + SESSION_TTL_MS[client]).toISOString();
    db.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(new Date(now).toISOString(), expiresAt, tokenHash);
    refreshed = true;
  }
  return { ok: true, user, expiresAt, refreshed };
}

export function revokeSession(db: Database.Database, tokenHash: string) {
  db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(nowIso(), tokenHash);
}

/** 撤销用户全部会话，可保留当前会话 */
export function revokeUserSessions(db: Database.Database, userId: number, exceptTokenHash?: string | null) {
  db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND token_hash != ?').run(nowIso(), userId, exceptTokenHash ?? '');
}

const tableExists = (db: Database.Database, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

function parseStaffIds(raw: unknown): number[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}

/** 医院运维档案（site_profiles）中指派的默认工程师、派单人、驻场人员自动获得该医院 TERMINAL_CUSTOMER 数据范围 */
export function loadAssignedSiteScopes(db: Database.Database, userId: number): ScopeRule[] {
  if (userId <= 0 || !tableExists(db, 'site_profiles')) return [];
  const rows = db.prepare('SELECT terminal_customer_id, engineer_id, dispatcher_id, site_staff_ids FROM site_profiles').all() as any[];
  const result: ScopeRule[] = [];
  for (const r of rows) {
    const tid = Number(r.terminal_customer_id);
    if (!tid) continue;
    if (r.engineer_id === userId || r.dispatcher_id === userId || parseStaffIds(r.site_staff_ids).includes(userId)) {
      result.push({ scope_type: 'TERMINAL_CUSTOMER', ref_id: tid });
    }
  }
  return result;
}

function mergeScopes(base: ScopeRule[], extra: ScopeRule[]): ScopeRule[] {
  if (base.some((s) => s.scope_type === 'ALL')) return base;
  const seen = new Set<string>();
  const out: ScopeRule[] = [];
  for (const s of [...base, ...extra]) {
    const refId = s.scope_type === 'CUSTOMER' || s.scope_type === 'TERMINAL_CUSTOMER' ? (s.ref_id ?? null) : null;
    const key = `${s.scope_type}:${refId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ scope_type: s.scope_type, ref_id: refId });
  }
  return out;
}

/** 我经办过的合同：S2 流程任务的处理人（含代理前的原处理人） */
function loadHandledContracts(db: Database.Database, userId: number): Set<string> {
  if (!tableExists(db, 'contract_flow_tasks')) return new Set();
  const rows = db.prepare(`
    SELECT DISTINCT contract_type, contract_id FROM contract_flow_tasks
    WHERE handler_id = ? OR principal_id = ? OR done_by = ?
  `).all(userId, userId, userId) as any[];
  return new Set(rows.map((r) => `${r.contract_type}:${r.contract_id}`));
}

export function buildScopeContext(db: Database.Database, user: AuthUser): ScopeContext {
  const parentOf = new Map<number, number | null>(
    (db.prepare('SELECT id, parent_id FROM departments').all() as any[]).map((d) => [d.id, d.parent_id ?? null])
  );
  const deptTree = user.department_id ? collectDepartmentTree(user.department_id, parentOf) : new Set<number>();
  const users = db.prepare('SELECT id, department_id FROM users').all() as any[];
  const effectiveScopes = user.id > 0
    ? mergeScopes(user.scopes, [{ scope_type: 'SELF', ref_id: null }, ...loadAssignedSiteScopes(db, user.id)])
    : user.scopes;
  return {
    userId: user.id,
    scopes: effectiveScopes,
    deptUserIds: new Set(users.filter((u) => u.department_id === user.department_id).map((u) => u.id)),
    deptTreeUserIds: new Set(users.filter((u) => deptTree.has(u.department_id)).map((u) => u.id)),
    handledContracts: user.id > 0 ? loadHandledContracts(db, user.id) : new Set(),
  };
}

const CONTRACT_TABLE = { PURCHASE: 'purchase_contracts', SALES: 'sales_contracts' } as const;
export type ContractKind = keyof typeof CONTRACT_TABLE;

/**
 * 单个请求内的数据范围判定（惰性计算并缓存）。
 * 设备、库存单据按关联合同是否可见判定。
 */
export class RequestScope {
  private ctx: ScopeContext | null = null;
  private contractIds = new Map<ContractKind, Set<number>>();

  constructor(private db: Database.Database, private user: AuthUser) {}

  get unrestricted(): boolean {
    return this.user.scopes.some((s) => s.scope_type === 'ALL');
  }

  private context(): ScopeContext {
    if (!this.ctx) this.ctx = buildScopeContext(this.db, this.user);
    return this.ctx;
  }

  visibleContractIds(kind: ContractKind): Set<number> {
    let ids = this.contractIds.get(kind);
    if (!ids) {
      const entity: ScopedEntity = kind === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
      const columns = kind === 'PURCHASE' ? 'id, created_by_id, owner_id' : 'id, created_by_id, owner_id, customer_id, terminal_customer_id';
      const rows = this.db.prepare(`SELECT ${columns} FROM ${CONTRACT_TABLE[kind]}`).all() as any[];
      ids = new Set(rows.filter((r) => isRowInScope(entity, { ...r, contract_key: `${kind}:${r.id}` }, this.context())).map((r) => r.id as number));
      this.contractIds.set(kind, ids);
    }
    return ids;
  }

  private salesPartyCache = new Map<number, { customer_id: number | null; terminal_customer_id: number | null } | null>();

  private salesParties(id: unknown) {
    if (id === null || id === undefined) return null;
    const key = Number(id);
    if (!this.salesPartyCache.has(key)) {
      this.salesPartyCache.set(key, (this.db.prepare('SELECT customer_id, terminal_customer_id FROM sales_contracts WHERE id = ?').get(key) as any) ?? null);
    }
    return this.salesPartyCache.get(key)!;
  }

  /** 安装位置所在医院；客户取本用户按客户授权中与该医院关联的客户，没有时取主客户 */
  private siteParties(locationId: unknown): { customer_id: number | null; terminal_customer_id: number } | null {
    if (locationId === null || locationId === undefined) return null;
    const loc = this.db.prepare('SELECT terminal_customer_id FROM site_locations WHERE id = ?').get(Number(locationId)) as any;
    if (!loc) return null;
    const links = this.db.prepare('SELECT customer_id FROM terminal_customer_links WHERE terminal_customer_id = ? ORDER BY is_primary DESC, id').all(loc.terminal_customer_id) as any[];
    const mine = new Set(this.user.scopes.filter((s) => s.scope_type === 'CUSTOMER').map((s) => Number(s.ref_id)));
    const customer = links.find((l) => mine.has(Number(l.customer_id))) ?? links[0];
    return { customer_id: customer?.customer_id ?? null, terminal_customer_id: Number(loc.terminal_customer_id) };
  }

  /** 按客户 / 终端客户授权（含 site_profiles 指派）可见的医院 */
  private scopedTerminalIds(): number[] {
    const scopes = this.context().scopes;
    const ids = new Set(scopes.filter((s) => s.scope_type === 'TERMINAL_CUSTOMER' && s.ref_id).map((s) => Number(s.ref_id)));
    const customers = scopes.filter((s) => s.scope_type === 'CUSTOMER' && s.ref_id).map((s) => Number(s.ref_id));
    if (customers.length) {
      const rows = this.db.prepare(`SELECT terminal_customer_id FROM terminal_customer_links WHERE customer_id IN (${customers.map(() => '?').join(',')})`).all(...customers) as any[];
      rows.forEach((r) => ids.add(Number(r.terminal_customer_id)));
    }
    return Array.from(ids);
  }

  private contractVisible(kind: ContractKind | null | undefined, id: unknown): boolean {
    if (!kind || id === null || id === undefined) return false;
    return this.visibleContractIds(kind).has(Number(id));
  }

  /** 把各表的行统一成判定所需字段 */
  private toScopedRow(entity: ScopedEntity, row: any): ScopedRow {
    switch (entity) {
      case 'PURCHASE_CONTRACT':
        return { created_by_id: row.created_by_id, owner_id: row.owner_id, contract_key: `PURCHASE:${row.id}` };
      case 'SALES_CONTRACT':
        return {
          created_by_id: row.created_by_id, owner_id: row.owner_id,
          customer_id: row.customer_id, terminal_customer_id: row.terminal_customer_id,
          contract_key: `SALES:${row.id}`,
        };
      case 'LOAN':
        return { created_by_id: row.created_by_id, owner_id: row.owner_id, customer_id: row.borrower_id, terminal_customer_id: row.terminal_customer_id };
      case 'REPAIR':
        // 被派单 / 改派的工程师可见（S6）
        return { created_by_id: row.created_by_id, owner_id: row.owner_id, handler_id: row.technician_id, customer_id: row.customer_id, terminal_customer_id: row.terminal_customer_id };
      case 'DEVICE': {
        // 按客户 / 终端客户授权时，设备通过其销售合同的客户判定（与设备列表 deviceSql 口径一致）；
        // 没有销售合同、但登记了安装位置的设备（期初导入的医院在用设备）按安装位置所在医院判定
        const sales = this.salesParties(row.sales_contract_id);
        const site = sales ? null : this.siteParties(row.site_location_id);
        return {
          purchase_contract_visible: this.contractVisible('PURCHASE', row.purchase_contract_id),
          sales_contract_visible: this.contractVisible('SALES', row.sales_contract_id),
          sales_customer_id: sales?.customer_id ?? site?.customer_id ?? null,
          sales_terminal_customer_id: sales?.terminal_customer_id ?? site?.terminal_customer_id ?? null,
        };
      }
      case 'STOCK_DOCUMENT': {
        const kind = row.contract_type === 'PURCHASE' || row.contract_type === 'SALES' ? (row.contract_type as ContractKind) : null;
        const visible = this.contractVisible(kind, row.contract_id);
        return {
          purchase_contract_visible: kind === 'PURCHASE' && visible,
          sales_contract_visible: kind === 'SALES' && visible,
          created_by_id: row.created_by_id,
        };
      }
      default:
        return {
          created_by_id: row.created_by_id, owner_id: row.owner_id,
          customer_id: row.customer_id, terminal_customer_id: row.terminal_customer_id,
        };
    }
  }

  canSee(entity: ScopedEntity, row: any): boolean {
    if (this.unrestricted) return true;
    if (!row) return false;
    const scoped = this.toScopedRow(entity, row);
    // 库存单据：本人经办的单据始终可见
    if (entity === 'STOCK_DOCUMENT' && scoped.created_by_id === this.user.id) return true;
    return isRowInScope(entity, scoped, this.context());
  }

  filter<T>(entity: ScopedEntity, rows: T[]): T[] {
    if (this.unrestricted) return rows;
    return rows.filter((row) => this.canSee(entity, row));
  }

  /** 设备分页查询用的 SQL 条件 */
  deviceSql(alias = ''): { sql: string; params: number[] } {
    if (this.unrestricted) return { sql: '1=1', params: [] };
    const prefix = alias ? `${alias}.` : '';
    const purchase = Array.from(this.visibleContractIds('PURCHASE'));
    const sales = Array.from(this.visibleContractIds('SALES'));
    const parts: string[] = [];
    const terminals = this.scopedTerminalIds();
    if (purchase.length) parts.push(`${prefix}purchase_contract_id IN (${purchase.map(() => '?').join(',')})`);
    if (sales.length) parts.push(`${prefix}sales_contract_id IN (${sales.map(() => '?').join(',')})`);
    // 没有销售合同的医院在用设备（期初导入）：按安装位置所在医院
    if (terminals.length) {
      parts.push(`(${prefix}sales_contract_id IS NULL AND ${prefix}site_location_id IN (SELECT id FROM site_locations WHERE terminal_customer_id IN (${terminals.map(() => '?').join(',')})))`);
    }
    if (parts.length === 0) return { sql: '1=0', params: [] };
    return { sql: `(${parts.join(' OR ')})`, params: [...purchase, ...sales, ...terminals] };
  }
}
