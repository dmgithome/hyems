// --------------------------------------------
// 用户体系表结构、内置角色、首个管理员
// --------------------------------------------
import type Database from 'better-sqlite3';
import { ADMIN_ROLE, BUILTIN_ROLES, LEGACY_PSEUDO_ROLES } from '../../shared/domain/permissions';
import { validateMobile, validatePasswordStrength } from '../../shared/domain/org';
import { hashPassword } from './password';

export const isAuthOff = () => process.env.EMS_AUTH_MODE === 'off';

const ROOT_DEPARTMENT_NAME = process.env.EMS_ORG_NAME || '天津华燕康源科技有限公司';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch {
    // 已存在
  }
};

export function initAuthSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES departments(id),
      sort_order INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mobile TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      email TEXT,
      department_id INTEGER NOT NULL REFERENCES departments(id),
      title TEXT,
      manager_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      failed_login_count INTEGER NOT NULL DEFAULT 0,
      last_failed_login_at TEXT,
      locked_until TEXT,
      last_login_at TEXT,
      wx_openid TEXT UNIQUE,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_users_department ON users(department_id);
    CREATE INDEX IF NOT EXISTS idx_users_manager ON users(manager_id);

    CREATE TABLE IF NOT EXISTS roles (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      builtin INTEGER NOT NULL DEFAULT 0,
      default_scope TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
      permission_code TEXT NOT NULL,
      PRIMARY KEY (role_code, permission_code)
    );

    -- 内置角色已写入过的默认权限：管理员删掉的不会在下次启动时被补回，新版本新增的权限点会补上
    CREATE TABLE IF NOT EXISTS role_permission_seeds (
      role_code TEXT NOT NULL,
      permission_code TEXT NOT NULL,
      PRIMARY KEY (role_code, permission_code)
    );

    CREATE TABLE IF NOT EXISTS user_roles (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_code TEXT NOT NULL REFERENCES roles(code),
      PRIMARY KEY (user_id, role_code)
    );

    CREATE TABLE IF NOT EXISTS user_data_scopes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope_type TEXT NOT NULL,
      ref_id INTEGER,
      UNIQUE (user_id, scope_type, ref_id)
    );

    CREATE TABLE IF NOT EXISTS user_delegations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      delegate_user_id INTEGER NOT NULL REFERENCES users(id),
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      activated_at TEXT,
      cancelled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_delegations_user ON user_delegations(user_id, status);

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      ip TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON auth_sessions(user_id);
  `);

  // 操作人 ID
  for (const table of [
    'operation_logs', 'contract_logs', 'contract_versions',
    'payment_records', 'receipt_records', 'invoice_records', 'deposit_records',
    'stock_movements',
  ]) {
    addColumn(db, table, 'operator_id', 'INTEGER');
  }
  // 合同：发起人、合同负责人、审核人
  for (const table of ['purchase_contracts', 'sales_contracts']) {
    addColumn(db, table, 'created_by_id', 'INTEGER');
    addColumn(db, table, 'owner_id', 'INTEGER');
    addColumn(db, table, 'approved_by_id', 'INTEGER');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_purchase_contracts_owner ON purchase_contracts(owner_id);
    CREATE INDEX IF NOT EXISTS idx_sales_contracts_owner ON sales_contracts(owner_id);
  `);
  // 售后与其他单据：发起人、负责人（“仅本人”数据范围）
  for (const table of ['loan_contracts', 'return_orders', 'loan_orders', 'one_time_purchases', 'repair_tickets', 'improvement_suggestions']) {
    addColumn(db, table, 'created_by_id', 'INTEGER');
    addColumn(db, table, 'owner_id', 'INTEGER');
  }
  addColumn(db, 'stock_documents', 'created_by_id', 'INTEGER');
  addColumn(db, 'stock_documents', 'operator', 'TEXT');
  addColumn(db, 'custom_field_definitions', 'is_amount', 'INTEGER DEFAULT 0');

  seedBuiltinRoles(db);
  ensureRootDepartment(db);
  bootstrapAdmin(db);
}

/** 内置角色幂等写入：已存在的角色只补本版本新增的默认权限，不覆盖管理员的调整；自动清理已废弃的流程伪角色 */
export function seedBuiltinRoles(db: Database.Database) {
  const insRole = db.prepare('INSERT OR IGNORE INTO roles (code, name, description, builtin, default_scope) VALUES (?, ?, ?, 1, ?)');
  const fixRole = db.prepare('UPDATE roles SET builtin = 1, default_scope = COALESCE(default_scope, ?) WHERE code = ?');
  const renameLegacy = db.prepare('UPDATE roles SET name = ?, description = ? WHERE code = ? AND name = ?');
  const seeded = db.prepare('SELECT 1 FROM role_permission_seeds WHERE role_code = ? AND permission_code = ?');
  const insPerm = db.prepare('INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES (?, ?)');
  const insSeed = db.prepare('INSERT INTO role_permission_seeds (role_code, permission_code) VALUES (?, ?)');
  db.transaction(() => {
    for (const role of BUILTIN_ROLES) {
      insRole.run(role.code, role.name, role.description, role.defaultScope);
      fixRole.run(role.defaultScope, role.code);
      if (role.code === 'CONTRACT_OWNER') renameLegacy.run(role.name, role.description, 'CONTRACT_OWNER', '合同发起人');
      if (role.code === 'DEPT_HEAD') renameLegacy.run(role.name, role.description, 'DEPT_HEAD', '部门负责人');
      if (role.permissions === 'ALL') continue;
      for (const permission of role.permissions) {
        if (seeded.get(role.code, permission)) continue;
        insPerm.run(role.code, permission);
        insSeed.run(role.code, permission);
      }
    }
    // 清理旧版“审批人 / 印章管理员”伪角色：存量用户平滑迁移到只读，再移除伪角色
    const hasUserRoles = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_roles'").get());
    for (const legacy of LEGACY_PSEUDO_ROLES) {
      if (hasUserRoles) {
        const holders = db.prepare('SELECT user_id FROM user_roles WHERE role_code = ?').all(legacy) as Array<{ user_id: number }>;
        for (const h of holders) {
          db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role_code) VALUES (?, 'READONLY')").run(h.user_id);
        }
        db.prepare('DELETE FROM user_roles WHERE role_code = ?').run(legacy);
      }
      db.prepare('DELETE FROM role_permissions WHERE role_code = ?').run(legacy);
      db.prepare('DELETE FROM role_permission_seeds WHERE role_code = ?').run(legacy);
      db.prepare('DELETE FROM roles WHERE code = ?').run(legacy);
    }
  })();
}

export function ensureRootDepartment(db: Database.Database): number {
  const root = db.prepare('SELECT id FROM departments WHERE parent_id IS NULL ORDER BY id LIMIT 1').get() as { id: number } | undefined;
  if (root) return root.id;
  return Number(db.prepare('INSERT INTO departments (name, parent_id, sort_order) VALUES (?, NULL, 0)').run(ROOT_DEPARTMENT_NAME).lastInsertRowid);
}

/** 用户表为空时按环境变量创建首个管理员；登录模式下未设置则拒绝启动 */
export function bootstrapAdmin(db: Database.Database) {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (count > 0) return;

  const mobile = (process.env.EMS_ADMIN_MOBILE || '').trim();
  const password = process.env.EMS_ADMIN_PASSWORD || '';
  const displayName = (process.env.EMS_ADMIN_NAME || '').trim() || '管理员';
  if (!mobile || !password) {
    if (isAuthOff()) return;
    throw new Error(
      '系统还没有任何用户。请设置环境变量 EMS_ADMIN_MOBILE（管理员手机号）和 EMS_ADMIN_PASSWORD（至少 8 位，含字母和数字）后重新启动，系统会据此创建首个管理员账号。'
    );
  }
  const violations = [...validateMobile(mobile), ...validatePasswordStrength(password)];
  if (violations.length > 0) {
    throw new Error(`EMS_ADMIN_MOBILE / EMS_ADMIN_PASSWORD 不合法：${violations.map((v) => v.message).join('；')}`);
  }

  const { hash, salt } = hashPassword(password);
  const departmentId = ensureRootDepartment(db);
  db.transaction(() => {
    const userId = Number(
      db.prepare(`
        INSERT INTO users (mobile, display_name, department_id, title, status, password_hash, password_salt, must_change_password, created_at)
        VALUES (?, ?, ?, '管理岗', 'ACTIVE', ?, ?, 0, datetime('now'))
      `).run(mobile, displayName, departmentId, hash, salt).lastInsertRowid
    );
    db.prepare('INSERT INTO user_roles (user_id, role_code) VALUES (?, ?)').run(userId, ADMIN_ROLE);
    db.prepare("INSERT INTO user_data_scopes (user_id, scope_type, ref_id) VALUES (?, 'ALL', NULL)").run(userId);
  })();
  console.log(`已创建首个管理员账号：${displayName}（${mobile}）`);
}
