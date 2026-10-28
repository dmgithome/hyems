/**
 * 终端客户（医院）统一迁移（WP1）
 *
 * 医院只有一个来源：companies（type_code='TERMINAL_CUSTOMER'）+ terminal_customer_links。
 * 旧表 terminal_customers 保留不删，只有本迁移读取：
 * 1. 未迁移的旧行（migrated_company_id 为空）迁到 companies（同名医院复用已有记录），并关联原客户
 * 2. 业务表里引用旧 id 的 terminal_customer_id 改成新 id（按表结构自动发现所有带该列的表，含现场运维各表）；
 *    运维档案附件、运维档案变更日志（entity_type = 'SITE_PROFILE'）的 entity_id 一并改写
 * 3. 旧行写 migrated_company_id 标记已迁移；再次运行只处理新出现的未迁移行（幂等）
 * 另：出借合同 terminal_customer_id 外键原来指向旧表，改指 companies（重建表，见 fixLoanContractTerminalFk）。
 *
 * 两套 id 各自自增，同一个数字可能同时是旧表 id 和新模型医院 id。改写规则：
 * - 旧 id 不是迁移前已有的新模型医院 → 一定是旧 id，改写
 * - 同一数字两边都有（有歧义）→ 先看行里的终端客户名称，再看行里的客户是否对得上旧行的所属客户 / 新模型的关联客户；
 *   都判断不了时按表的来源：现场运维各表、出借合同（写入时只认旧表）改写，其余表保留
 * - 仓库（现场备件仓）写入时就按 companies 校验，不改写
 *
 * Requirements: 6.1, 6.2, 6.3
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { terminalCustomerColumnTables } from './terminalCustomers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 迁移结果接口
export interface MigrationResult {
  success: boolean;
  migratedCount: number;
  linksCreated: number;
  /** 表名（或“表名.列名”）→ 改写的行数 */
  businessTablesUpdated: Record<string, number>;
  errors: string[];
  /** 不影响迁移成功、但需要人工留意的情况（如合并同名医院时运维档案冲突） */
  warnings: string[];
  idMapping: Map<number, number>; // old terminal_customer_id -> new companies.id
}

/**
 * 各表 terminal_customer_id 的来源：
 * - LEGACY：写入时只认旧表（现场运维按旧表列医院、出借合同外键指向旧表），有歧义时按旧 id 改写
 * - CANONICAL：写入时按 companies 校验（仓库），不改写
 * - 未列出的表为 MIXED：按客户取终端客户列表（有关联用新模型，否则回退旧表），有歧义且判断不了时保留
 */
type RemapPolicy = 'LEGACY' | 'MIXED' | 'CANONICAL';
const TABLE_POLICIES: Record<string, RemapPolicy> = {
  site_profiles: 'LEGACY',
  site_locations: 'LEGACY',
  acceptances: 'LEGACY',
  maintenance_plans: 'LEGACY',
  inspection_records: 'LEGACY',
  site_issues: 'LEGACY',
  trainings: 'LEGACY',
  new_staff: 'LEGACY',
  spd_checks: 'LEGACY',
  loan_contracts: 'LEGACY',
  warehouses: 'CANONICAL',
};

/** 以医院 id 为对象 id 的多态引用（运维档案附件、运维档案变更日志） */
const ENTITY_REFS = [
  { table: 'attachments', column: 'entity_id', where: `entity_type = 'SITE_PROFILE'` },
  { table: 'operation_logs', column: 'entity_id', where: `entity_type = 'SITE_PROFILE'` },
] as const;

/** 行里能说明“属于哪个客户”的列（按顺序取第一个存在的） */
const CUSTOMER_COLUMNS = ['customer_id', 'borrower_id', 'company_id'];

type LegacyRow = {
  id: number;
  company_id: number;
  name: string;
  contact_name: string | null;
  contact_phone: string | null;
  address: string | null;
  notes: string | null;
  created_at: string | null;
};

const tableExists = (db: Database.Database, name: string) =>
  Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));

const columnsOf = (db: Database.Database, table: string) =>
  new Set((db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name));

/** 旧表加“已迁移到哪家医院”标记列（幂等） */
function ensureMarkerColumn(db: Database.Database) {
  if (!columnsOf(db, 'terminal_customers').has('migrated_company_id')) {
    db.prepare('ALTER TABLE terminal_customers ADD COLUMN migrated_company_id INTEGER').run();
  }
}

/** 旧表是否还有未迁移的行 */
export function hasPendingLegacyTerminalCustomers(db: Database.Database): boolean {
  if (!tableExists(db, 'terminal_customers')) return false;
  const marker = columnsOf(db, 'terminal_customers').has('migrated_company_id');
  return Boolean(db.prepare(`SELECT 1 FROM terminal_customers ${marker ? 'WHERE migrated_company_id IS NULL' : ''} LIMIT 1`).get());
}

/**
 * 执行终端客户数据迁移
 *
 * @param db - 数据库连接
 * @returns 迁移结果
 */
export function migrateTerminalCustomers(db: Database.Database): MigrationResult {
  const result: MigrationResult = {
    success: false,
    migratedCount: 0,
    linksCreated: 0,
    businessTablesUpdated: {},
    errors: [],
    warnings: [],
    idMapping: new Map(),
  };

  if (!tableExists(db, 'terminal_customers')) {
    result.success = true;
    return result; // 表不存在，无需迁移
  }
  ensureMarkerColumn(db);

  // 只处理未迁移的旧行
  const terminalCustomers = db.prepare(`
    SELECT id, company_id, name, contact_name, contact_phone, address, notes, created_at
    FROM terminal_customers
    WHERE migrated_company_id IS NULL
    ORDER BY id
  `).all() as LegacyRow[];

  if (terminalCustomers.length === 0) {
    result.success = true;
    return result; // 无数据需要迁移
  }

  // 兼容不同版本 companies 表字段：按实际存在的列动态构造 INSERT
  const companyColumns = columnsOf(db, 'companies');
  const hasCompanyTypeName = companyColumns.has('company_type_name');
  const hasNotes = companyColumns.has('notes');
  const hasCreatedAt = companyColumns.has('created_at');

  const transaction = db.transaction(() => {
    // 改写引用时用值临时取负数，提交前全部改回正数；外键（出借合同 → companies）推迟到提交时检查
    db.pragma('defer_foreign_keys = ON');

    // 迁移前已有的新模型医院及其关联客户（判断歧义用）
    const canonicalBefore = new Map<number, { name: string; customers: Set<number> }>();
    for (const c of db.prepare(`SELECT id, name FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'`).all() as Array<{ id: number; name: string }>) {
      canonicalBefore.set(c.id, { name: String(c.name ?? ''), customers: new Set() });
    }
    for (const l of db.prepare('SELECT terminal_customer_id, customer_id FROM terminal_customer_links').all() as Array<{ terminal_customer_id: number; customer_id: number }>) {
      canonicalBefore.get(l.terminal_customer_id)?.customers.add(l.customer_id);
    }

    const findSameName = db.prepare(`SELECT id FROM companies WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER' ORDER BY id LIMIT 1`);
    const customerExists = db.prepare('SELECT 1 FROM companies WHERE id = ?');
    const linkExists = db.prepare('SELECT id FROM terminal_customer_links WHERE terminal_customer_id = ? AND customer_id = ?');
    const hasPrimary = db.prepare('SELECT id FROM terminal_customer_links WHERE terminal_customer_id = ? AND is_primary = 1');
    const insertLink = db.prepare('INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at) VALUES (?, ?, ?, ?)');
    const markMigrated = db.prepare('UPDATE terminal_customers SET migrated_company_id = ? WHERE id = ?');
    const today = new Date().toISOString().split('T')[0];

    for (const tc of terminalCustomers) {
      try {
        // 1. 已有同名医院（新模型里建过，或本次迁移刚建）就复用，避免重复
        const existing = findSameName.get(tc.name) as { id: number } | undefined;
        let newCompanyId: number;
        if (existing) {
          newCompanyId = existing.id;
        } else {
          // 2. 插入到 companies 表
          const insertCols: string[] = ['name'];
          const insertVals: any[] = [tc.name];
          if (hasCompanyTypeName) {
            insertCols.push('company_type_name');
            insertVals.push('终端客户');
          }
          insertCols.push('type_code', 'contact_name', 'contact_phone', 'address');
          insertVals.push('TERMINAL_CUSTOMER', tc.contact_name, tc.contact_phone, tc.address);
          if (hasNotes) {
            insertCols.push('notes');
            insertVals.push(tc.notes);
          }
          if (hasCreatedAt) {
            insertCols.push('created_at');
            insertVals.push(tc.created_at);
          }
          insertCols.push('custom_fields');
          insertVals.push(null);
          const placeholders = insertCols.map(() => '?').join(', ');
          newCompanyId = Number(
            db.prepare(`INSERT INTO companies (${insertCols.join(', ')}) VALUES (${placeholders})`).run(...insertVals).lastInsertRowid
          );
          result.migratedCount++;
        }
        result.idMapping.set(tc.id, newCompanyId);

        // 3. 关联原客户（已关联则跳过；原客户已不存在时只记提醒）
        if (!customerExists.get(tc.company_id)) {
          result.warnings.push(`终端客户 ${tc.id}（${tc.name}）的所属客户 ${tc.company_id} 已不存在，未建立关联`);
        } else if (!linkExists.get(newCompanyId, tc.company_id)) {
          insertLink.run(newCompanyId, tc.company_id, hasPrimary.get(newCompanyId) ? 0 : 1, tc.created_at || today);
          result.linksCreated++;
        }
        markMigrated.run(newCompanyId, tc.id);
      } catch (e: any) {
        result.errors.push(`迁移终端客户 ${tc.id} (${tc.name}) 失败: ${e.message}`);
        throw e; // 回滚事务
      }
    }

    // 4. 改写业务表中的 terminal_customer_id 引用
    const legacyById = new Map(terminalCustomers.map((tc) => [tc.id, tc]));
    const shouldRemap = (policy: RemapPolicy, oldId: number, rowName: unknown, rowCustomer: unknown): boolean => {
      const canonical = canonicalBefore.get(oldId);
      if (!canonical) return true; // 不是已有的新模型医院 → 只能是旧 id
      const legacy = legacyById.get(oldId)!;
      const name = typeof rowName === 'string' ? rowName.trim() : '';
      if (name) {
        if (name === legacy.name && name !== canonical.name) return true;
        if (name === canonical.name && name !== legacy.name) return false;
      }
      const customer = Number(rowCustomer);
      if (customer > 0) {
        if (customer === legacy.company_id && !canonical.customers.has(customer)) return true;
        if (canonical.customers.has(customer) && customer !== legacy.company_id) return false;
      }
      return policy === 'LEGACY';
    };

    const targets: Array<{ table: string; column: string; where: string | null; policy: RemapPolicy; label: string }> = [
      ...terminalCustomerColumnTables(db).map((table) => ({
        table,
        column: 'terminal_customer_id',
        where: null,
        policy: TABLE_POLICIES[table] ?? ('MIXED' as RemapPolicy),
        label: table,
      })),
      ...ENTITY_REFS.filter((r) => tableExists(db, r.table) && columnsOf(db, r.table).has(r.column)).map((r) => ({
        table: r.table,
        column: r.column,
        where: r.where,
        policy: 'LEGACY' as RemapPolicy,
        label: `${r.table}.${r.column}`,
      })),
    ];
    const oldIds = Array.from(legacyById.keys());

    for (const target of targets) {
      if (target.policy === 'CANONICAL') continue;
      try {
        const cols = columnsOf(db, target.table);
        const nameCol = cols.has('terminal_customer_name') ? 'terminal_customer_name' : null;
        const customerCol = CUSTOMER_COLUMNS.find((c) => cols.has(c)) ?? null;
        const changed: Array<{ rowid: number; newId: number }> = [];
        // 分批取引用旧 id 的行（IN 参数个数有上限）
        for (let i = 0; i < oldIds.length; i += 500) {
          const chunk = oldIds.slice(i, i + 500);
          const rows = db.prepare(`
            SELECT rowid AS rid, "${target.column}" AS ref
              ${nameCol ? `, "${nameCol}" AS ref_name` : ''}
              ${customerCol ? `, "${customerCol}" AS ref_customer` : ''}
            FROM "${target.table}"
            WHERE "${target.column}" IN (${chunk.map(() => '?').join(', ')}) ${target.where ? `AND ${target.where}` : ''}
          `).all(...chunk) as Array<{ rid: number; ref: number; ref_name?: unknown; ref_customer?: unknown }>;
          for (const r of rows) {
            const newId = result.idMapping.get(r.ref)!;
            if (newId !== r.ref && shouldRemap(target.policy, r.ref, r.ref_name, r.ref_customer)) changed.push({ rowid: r.rid, newId });
          }
        }
        if (changed.length === 0) continue;

        // 先写成负数再改回正数，避免改写过程中与唯一约束（运维档案主键、SPD 核查的医院 + 月份）互相撞。
        // 两步里撞上唯一约束的行：同名医院合并后与已有记录重复（如两家同名医院各有运维档案），保留先到的一条，删除重复的
        const dropDuplicate = (rowid: number, newId: number) => {
          db.prepare(`DELETE FROM "${target.table}" WHERE rowid = ?`).run(rowid);
          result.warnings.push(`${target.label}：合并到医院 ${newId} 时与已有记录重复，已删除重复的一条（rowid ${rowid}）`);
        };
        let dropped = 0;
        const toNegative = db.prepare(`UPDATE OR IGNORE "${target.table}" SET "${target.column}" = ? WHERE rowid = ?`);
        for (const c of changed) {
          if (toNegative.run(-c.newId, c.rowid).changes === 0) {
            dropDuplicate(c.rowid, c.newId);
            dropped++;
          }
        }
        db.prepare(`UPDATE OR IGNORE "${target.table}" SET "${target.column}" = -"${target.column}" WHERE "${target.column}" < 0`).run();
        const leftovers = db.prepare(`SELECT rowid AS rid, "${target.column}" AS ref FROM "${target.table}" WHERE "${target.column}" < 0`).all() as Array<{ rid: number; ref: number }>;
        for (const c of leftovers) {
          dropDuplicate(c.rid, -c.ref);
          dropped++;
        }
        result.businessTablesUpdated[target.label] = changed.length - dropped;
      } catch (e: any) {
        result.errors.push(`更新业务表 ${target.label} 失败: ${e.message}`);
        throw e; // 回滚事务
      }
    }
  });

  try {
    transaction();
    result.success = true;
  } catch (e: any) {
    result.success = false;
    result.idMapping = new Map();
    if (!result.errors.some((err) => err.includes(e.message))) {
      result.errors.push(`迁移事务失败: ${e.message}`);
    }
  }

  return result;
}

/**
 * 出借合同的 terminal_customer_id 外键原来指向旧表 terminal_customers；SQLite 不能改外键，
 * 发现旧外键时重建表（外键改指 companies），保留全部列、数据、索引、触发器和自增序号。幂等。
 *
 * @returns 是否重建了表
 */
export function fixLoanContractTerminalFk(db: Database.Database): boolean {
  if (!tableExists(db, 'loan_contracts')) return false;
  const fks = db.prepare('PRAGMA foreign_key_list(loan_contracts)').all() as Array<{ table: string }>;
  if (!fks.some((f) => String(f.table).toLowerCase() === 'terminal_customers')) return false;

  const tableSql = String((db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'loan_contracts'`).get() as any).sql);
  const newSql = tableSql
    .replace(/^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?loan_contracts["`\]]?/i, 'CREATE TABLE loan_contracts__wp1')
    .replace(/REFERENCES\s+["`[]?terminal_customers["`\]]?\s*\(\s*["`[]?id["`\]]?\s*\)/gi, 'REFERENCES companies(id)');
  if (!newSql.startsWith('CREATE TABLE loan_contracts__wp1') || /terminal_customers/i.test(newSql)) {
    throw new Error('出借合同表结构无法识别，未能改写终端客户外键');
  }
  const extras = db
    .prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'loan_contracts' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
    .all() as Array<{ sql: string }>;
  const cols = (db.prepare('PRAGMA table_info(loan_contracts)').all() as Array<{ name: string }>).map((c) => `"${c.name}"`).join(', ');
  const seq = tableExists(db, 'sqlite_sequence')
    ? (db.prepare(`SELECT MAX(seq) AS seq FROM sqlite_sequence WHERE name = 'loan_contracts'`).get() as { seq: number | null }).seq
    : null;

  // 外键开关只能在事务外切换；关掉外键时 DROP TABLE 不会级联删除押金记录
  const fkWasOn = Number(db.pragma('foreign_keys', { simple: true })) === 1;
  if (fkWasOn) db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(newSql);
      db.exec(`INSERT INTO loan_contracts__wp1 (${cols}) SELECT ${cols} FROM loan_contracts`);
      db.exec('DROP TABLE loan_contracts');
      db.exec('ALTER TABLE loan_contracts__wp1 RENAME TO loan_contracts');
      for (const x of extras) db.exec(x.sql);
      if (seq != null) {
        const updated = db.prepare(`UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'loan_contracts'`).run(seq).changes;
        if (!updated) db.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES ('loan_contracts', ?)`).run(seq);
      }
    })();
  } finally {
    if (fkWasOn) db.pragma('foreign_keys = ON');
  }
  return true;
}

/**
 * 启动时调用：出借合同外键改指 companies；旧表还有未迁移的行时迁移一次。
 * 迁移失败（事务已回滚）时抛错，拒绝启动，避免医院数据一半在旧表。
 */
export function unifyTerminalCustomers(db: Database.Database): MigrationResult | null {
  if (fixLoanContractTerminalFk(db)) console.log('出借合同的终端客户外键已改指 companies');
  if (!hasPendingLegacyTerminalCustomers(db)) return null;
  const result = migrateTerminalCustomers(db);
  if (!result.success) {
    throw new Error(`终端客户迁移失败：${result.errors.join('；')}`);
  }
  console.log(`终端客户迁移完成：${result.idMapping.size} 条旧记录，新建医院 ${result.migratedCount} 家，新建关联 ${result.linksCreated} 条`);
  for (const w of result.warnings) console.warn(`终端客户迁移提醒：${w}`);
  return result;
}

/**
 * 验证迁移结果
 *
 * @param db - 数据库连接
 * @returns 验证结果
 */
export function validateMigration(db: Database.Database): {
  valid: boolean;
  errors: string[];
  stats: {
    oldTerminalCustomers: number;
    newTerminalCustomers: number;
    linkRecords: number;
    orphanedReferences: number;
  };
} {
  const errors: string[] = [];

  const oldCount = tableExists(db, 'terminal_customers')
    ? (db.prepare('SELECT COUNT(*) as count FROM terminal_customers').get() as { count: number }).count
    : 0;

  if (hasPendingLegacyTerminalCustomers(db) && columnsOf(db, 'terminal_customers').has('migrated_company_id')) {
    errors.push('旧表 terminal_customers 中还有未迁移的记录');
  }

  const newCount = (db.prepare(`
    SELECT COUNT(*) as count FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'
  `).get() as { count: number }).count;

  const linkCount = (db.prepare(`
    SELECT COUNT(*) as count FROM terminal_customer_links
  `).get() as { count: number }).count;

  // 检查孤立引用（业务表中引用了不存在的终端客户）
  let orphanedCount = 0;
  for (const tableName of terminalCustomerColumnTables(db)) {
    try {
      const orphaned = db.prepare(`
        SELECT COUNT(*) as count
        FROM "${tableName}" t
        WHERE t.terminal_customer_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM companies c
          WHERE c.id = t.terminal_customer_id
          AND c.type_code = 'TERMINAL_CUSTOMER'
        )
      `).get() as { count: number };

      if (orphaned.count > 0) {
        orphanedCount += orphaned.count;
        errors.push(`表 ${tableName} 中有 ${orphaned.count} 条孤立的终端客户引用`);
      }
    } catch (e: any) {
      errors.push(`验证表 ${tableName} 失败: ${e.message}`);
    }
  }

  // 验证每个新终端客户至少有一个关联
  const noLinkCount = (db.prepare(`
    SELECT COUNT(*) as count
    FROM companies c
    WHERE c.type_code = 'TERMINAL_CUSTOMER'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_customer_links l
      WHERE l.terminal_customer_id = c.id
    )
  `).get() as { count: number }).count;

  if (noLinkCount > 0) {
    errors.push(`有 ${noLinkCount} 个终端客户没有关联客户`);
  }

  return {
    valid: errors.length === 0,
    errors,
    stats: {
      oldTerminalCustomers: oldCount,
      newTerminalCustomers: newCount,
      linkRecords: linkCount,
      orphanedReferences: orphanedCount,
    },
  };
}

/**
 * 回滚迁移（仅用于测试）：删除迁移建立的关联与医院，旧行恢复为未迁移。不还原业务表引用。
 *
 * @param db - 数据库连接
 * @param idMapping - ID映射
 */
export function rollbackMigration(
  db: Database.Database,
  idMapping: Map<number, number>
): void {
  const transaction = db.transaction(() => {
    for (const [, newId] of idMapping) {
      db.prepare('DELETE FROM terminal_customer_links WHERE terminal_customer_id = ?').run(newId);
    }
    for (const [, newId] of idMapping) {
      db.prepare('DELETE FROM companies WHERE id = ? AND type_code = ?').run(newId, 'TERMINAL_CUSTOMER');
    }
    if (tableExists(db, 'terminal_customers') && columnsOf(db, 'terminal_customers').has('migrated_company_id')) {
      for (const [oldId] of idMapping) {
        db.prepare('UPDATE terminal_customers SET migrated_company_id = NULL WHERE id = ?').run(oldId);
      }
    }
  });

  transaction();
}

// CLI 入口
if (process.argv[1] === __filename) {
  const dbPath = process.env.EMS_DB_PATH || path.join(__dirname, 'ems.db');

  console.log(`正在连接数据库: ${dbPath}`);
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  console.log('开始执行终端客户数据迁移...');
  if (fixLoanContractTerminalFk(db)) console.log('- 出借合同的终端客户外键已改指 companies');
  const result = migrateTerminalCustomers(db);

  if (result.success) {
    console.log('迁移成功！');
    console.log(`- 迁移终端客户数: ${result.migratedCount}`);
    console.log(`- 创建关联记录数: ${result.linksCreated}`);
    console.log('- 业务表更新:');
    for (const [table, count] of Object.entries(result.businessTablesUpdated)) {
      if (count > 0) {
        console.log(`  - ${table}: ${count} 条`);
      }
    }
    for (const w of result.warnings) console.warn(`- 提醒: ${w}`);
  } else {
    console.error('迁移失败！');
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  console.log('\n验证迁移结果...');
  const validation = validateMigration(db);

  if (validation.valid) {
    console.log('验证通过！');
  } else {
    console.error('验证失败:');
    for (const error of validation.errors) {
      console.error(`  - ${error}`);
    }
  }

  console.log('\n统计信息:');
  console.log(`- 原终端客户数: ${validation.stats.oldTerminalCustomers}`);
  console.log(`- 新终端客户数: ${validation.stats.newTerminalCustomers}`);
  console.log(`- 关联记录数: ${validation.stats.linkRecords}`);
  console.log(`- 孤立引用数: ${validation.stats.orphanedReferences}`);

  db.close();
}
