/**
 * 终端客户数据迁移脚本
 * 
 * 功能：
 * 1. 将现有 terminal_customers 表数据迁移到 companies 表（type_code='TERMINAL_CUSTOMER'）
 * 2. 创建对应的 terminal_customer_links 关联表记录
 * 3. 更新业务表中的 terminal_customer_id 引用
 * 
 * Requirements: 6.1, 6.2, 6.3
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 迁移结果接口
export interface MigrationResult {
  success: boolean;
  migratedCount: number;
  linksCreated: number;
  businessTablesUpdated: {
    sales_contracts: number;
    repair_tickets: number;
    return_orders: number;
    loan_orders: number;
    improvement_suggestions: number;
    stock_movements: number;
    stock_documents: number;
    loan_contracts: number;
  };
  errors: string[];
  idMapping: Map<number, number>; // old terminal_customer_id -> new companies.id
}

// 业务表配置
const BUSINESS_TABLES = [
  'sales_contracts',
  'repair_tickets',
  'return_orders',
  'loan_orders',
  'improvement_suggestions',
  'stock_movements',
  'stock_documents',
  'loan_contracts'
] as const;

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
    businessTablesUpdated: {
      sales_contracts: 0,
      repair_tickets: 0,
      return_orders: 0,
      loan_orders: 0,
      improvement_suggestions: 0,
      stock_movements: 0,
      stock_documents: 0,
      loan_contracts: 0
    },
    errors: [],
    idMapping: new Map()
  };

  // 检查 terminal_customers 表是否存在
  const tableExists = db.prepare(`
    SELECT name FROM sqlite_master 
    WHERE type='table' AND name='terminal_customers'
  `).get();

  if (!tableExists) {
    result.success = true;
    return result; // 表不存在，无需迁移
  }

  // 获取所有待迁移的终端客户
  const terminalCustomers = db.prepare(`
    SELECT id, company_id, name, contact_name, contact_phone, address, notes, created_at
    FROM terminal_customers
  `).all() as Array<{
    id: number;
    company_id: number;
    name: string;
    contact_name: string | null;
    contact_phone: string | null;
    address: string | null;
    notes: string | null;
    created_at: string | null;
  }>;

  if (terminalCustomers.length === 0) {
    result.success = true;
    return result; // 无数据需要迁移
  }

  // 兼容不同版本 companies 表字段：按实际存在的列动态构造 INSERT
  const companyColumns = new Set(
    (db.prepare(`PRAGMA table_info(companies)`).all() as Array<{ name: string }>).map(c => c.name)
  );
  const hasCompanyTypeName = companyColumns.has('company_type_name');
  const hasNotes = companyColumns.has('notes');
  const hasCreatedAt = companyColumns.has('created_at');

  // 开始事务
  const transaction = db.transaction(() => {
    for (const tc of terminalCustomers) {
      try {
        // 1. 检查是否已存在同名的终端客户（避免重复迁移）
        const existing = db.prepare(`
          SELECT id FROM companies 
          WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER'
        `).get(tc.name) as { id: number } | undefined;

        let newCompanyId: number;

        if (existing) {
          // 已存在，使用现有ID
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
          const insertResult = db
            .prepare(`INSERT INTO companies (${insertCols.join(', ')}) VALUES (${placeholders})`)
            .run(...insertVals);
          newCompanyId = Number(insertResult.lastInsertRowid);
          result.migratedCount++;
        }

        // 记录ID映射
        result.idMapping.set(tc.id, newCompanyId);

        // 3. 创建关联表记录（如果不存在）
        const linkExists = db.prepare(`
          SELECT id FROM terminal_customer_links 
          WHERE terminal_customer_id = ? AND customer_id = ?
        `).get(newCompanyId, tc.company_id);

        if (!linkExists) {
          // 检查该终端客户是否已有主关联
          const hasPrimary = db.prepare(`
            SELECT id FROM terminal_customer_links 
            WHERE terminal_customer_id = ? AND is_primary = 1
          `).get(newCompanyId);

          const today = new Date().toISOString().split('T')[0];
          db.prepare(`
            INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
            VALUES (?, ?, ?, ?)
          `).run(
            newCompanyId,
            tc.company_id,
            hasPrimary ? 0 : 1, // 如果没有主关联，设为主关联
            tc.created_at || today
          );
          result.linksCreated++;
        }

      } catch (e: any) {
        result.errors.push(`迁移终端客户 ${tc.id} (${tc.name}) 失败: ${e.message}`);
        throw e; // 回滚事务
      }
    }

    // 4. 更新业务表中的 terminal_customer_id 引用
    for (const tableName of BUSINESS_TABLES) {
      try {
        // 检查表是否存在 terminal_customer_id 列
        const tableInfo = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        const hasColumn = tableInfo.some(col => col.name === 'terminal_customer_id');
        
        if (!hasColumn) continue;

        // 获取需要更新的记录
        const records = db.prepare(`
          SELECT id, terminal_customer_id 
          FROM ${tableName} 
          WHERE terminal_customer_id IS NOT NULL
        `).all() as Array<{ id: number; terminal_customer_id: number }>;

        for (const record of records) {
          const newId = result.idMapping.get(record.terminal_customer_id);
          if (newId && newId !== record.terminal_customer_id) {
            db.prepare(`
              UPDATE ${tableName} 
              SET terminal_customer_id = ? 
              WHERE id = ?
            `).run(newId, record.id);
            result.businessTablesUpdated[tableName as keyof typeof result.businessTablesUpdated]++;
          }
        }
      } catch (e: any) {
        result.errors.push(`更新业务表 ${tableName} 失败: ${e.message}`);
        throw e; // 回滚事务
      }
    }
  });

  try {
    transaction();
    result.success = true;
  } catch (e: any) {
    result.success = false;
    if (!result.errors.some(err => err.includes(e.message))) {
      result.errors.push(`迁移事务失败: ${e.message}`);
    }
  }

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
  
  // 检查 terminal_customers 表是否存在
  const tableExists = db.prepare(`
    SELECT name FROM sqlite_master 
    WHERE type='table' AND name='terminal_customers'
  `).get();

  const oldCount = tableExists 
    ? (db.prepare('SELECT COUNT(*) as count FROM terminal_customers').get() as { count: number }).count
    : 0;

  const newCount = (db.prepare(`
    SELECT COUNT(*) as count FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'
  `).get() as { count: number }).count;

  const linkCount = (db.prepare(`
    SELECT COUNT(*) as count FROM terminal_customer_links
  `).get() as { count: number }).count;

  // 检查孤立引用（业务表中引用了不存在的终端客户）
  let orphanedCount = 0;
  for (const tableName of BUSINESS_TABLES) {
    try {
      const tableInfo = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
      const hasColumn = tableInfo.some(col => col.name === 'terminal_customer_id');
      
      if (!hasColumn) continue;

      const orphaned = db.prepare(`
        SELECT COUNT(*) as count 
        FROM ${tableName} t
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
      orphanedReferences: orphanedCount
    }
  };
}

/**
 * 回滚迁移（仅用于测试）
 * 
 * @param db - 数据库连接
 * @param idMapping - ID映射
 */
export function rollbackMigration(
  db: Database.Database, 
  idMapping: Map<number, number>
): void {
  const transaction = db.transaction(() => {
    // 删除关联记录
    for (const [, newId] of idMapping) {
      db.prepare('DELETE FROM terminal_customer_links WHERE terminal_customer_id = ?').run(newId);
    }

    // 删除迁移的公司记录
    for (const [, newId] of idMapping) {
      db.prepare('DELETE FROM companies WHERE id = ? AND type_code = ?').run(newId, 'TERMINAL_CUSTOMER');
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
