/**
 * Property-Based Tests for Terminal Customer Data Migration Integrity
 * 
 * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
 * **Validates: Requirements 6.1, 6.2**
 * 
 * Property: For any terminal customer record that existed before migration,
 * after migration there should be a corresponding record in the companies table
 * (with type_code='TERMINAL_CUSTOMER') and a link record in terminal_customer_links.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import Database from 'better-sqlite3';
import { 
  migrateTerminalCustomers, 
  validateMigration, 
  rollbackMigration,
  type MigrationResult 
} from '../backend/migrate-terminal-customers';

// ============================================
// Types
// ============================================

interface OldTerminalCustomer {
  id: number;
  company_id: number;
  name: string;
  contact_name: string | null;
  contact_phone: string | null;
  address: string | null;
  notes: string | null;
  created_at: string | null;
}

interface Customer {
  id: number;
  name: string;
  type_code: string;
}

// ============================================
// Test Database Setup
// ============================================

function createTestDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  
  // 创建必要的表结构
  db.exec(`
    -- 枚举表
    CREATE TABLE IF NOT EXISTS enum_types (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
    
    CREATE TABLE IF NOT EXISTS enum_items (
      type_code TEXT NOT NULL,
      id TEXT NOT NULL,
      label TEXT NOT NULL,
      color TEXT,
      PRIMARY KEY (type_code, id)
    );
    
    -- 公司表
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type_code TEXT,
      contact_name TEXT,
      contact_phone TEXT,
      address TEXT,
      custom_fields TEXT
    );
    
    -- 旧的终端客户表
    CREATE TABLE IF NOT EXISTS terminal_customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      contact_name TEXT,
      contact_phone TEXT,
      address TEXT,
      notes TEXT,
      created_at TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    );
    
    -- 终端客户关联表
    CREATE TABLE IF NOT EXISTS terminal_customer_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      is_primary INTEGER DEFAULT 0,
      created_at TEXT,
      FOREIGN KEY (terminal_customer_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES companies(id) ON DELETE CASCADE,
      UNIQUE(terminal_customer_id, customer_id)
    );
    
    -- 业务表（简化版本，仅包含 terminal_customer_id 列）
    CREATE TABLE IF NOT EXISTS sales_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_no TEXT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS repair_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_no TEXT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS return_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rma_no TEXT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS loan_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_no TEXT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS improvement_suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS stock_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    CREATE TABLE IF NOT EXISTS loan_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_no TEXT,
      terminal_customer_id INTEGER,
      terminal_customer_name TEXT
    );
    
    -- 插入终端客户枚举
    INSERT INTO enum_items (type_code, id, label, color) 
    VALUES ('COMPANY_TYPE', 'TERMINAL_CUSTOMER', '终端客户', 'purple');
    
    INSERT INTO enum_items (type_code, id, label, color) 
    VALUES ('COMPANY_TYPE', 'CUSTOMER', '客户', 'green');
  `);
  
  return db;
}

/**
 * 设置测试数据
 */
function setupTestData(
  db: Database.Database,
  customers: Customer[],
  terminalCustomers: OldTerminalCustomer[]
): void {
  // 插入客户
  const insertCustomer = db.prepare(`
    INSERT INTO companies (id, name, type_code) VALUES (?, ?, ?)
  `);
  
  for (const customer of customers) {
    insertCustomer.run(customer.id, customer.name, customer.type_code);
  }
  
  // 插入旧的终端客户
  const insertTC = db.prepare(`
    INSERT INTO terminal_customers (id, company_id, name, contact_name, contact_phone, address, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  
  for (const tc of terminalCustomers) {
    insertTC.run(
      tc.id,
      tc.company_id,
      tc.name,
      tc.contact_name,
      tc.contact_phone,
      tc.address,
      tc.notes,
      tc.created_at
    );
  }
}

// ============================================
// Arbitraries (Test Data Generators)
// ============================================

const idArb = fc.integer({ min: 1, max: 1000 });

const nameArb = fc.string({ minLength: 1, maxLength: 30 })
  .filter(s => s.trim().length > 0)
  .map(s => s.trim());

const nullableStringArb = fc.option(
  fc.string({ maxLength: 50 }).map(s => s.trim()),
  { nil: null }
);

const dateArb = fc.integer({ min: 0, max: 2000 })
  .map(days => {
    const date = new Date('2020-01-01');
    date.setDate(date.getDate() + days);
    return date.toISOString().split('T')[0];
  });

/**
 * 生成客户数据
 */
const customerArb: fc.Arbitrary<Customer> = fc.record({
  id: idArb,
  name: nameArb,
  type_code: fc.constant('CUSTOMER')
});

/**
 * 生成旧的终端客户数据
 */
const oldTerminalCustomerArb = (customerIds: number[]): fc.Arbitrary<OldTerminalCustomer> => {
  if (customerIds.length === 0) {
    return fc.constant({
      id: 1,
      company_id: 1,
      name: 'Test TC',
      contact_name: null,
      contact_phone: null,
      address: null,
      notes: null,
      created_at: null
    });
  }
  
  return fc.record({
    id: idArb,
    company_id: fc.constantFrom(...customerIds),
    name: nameArb,
    contact_name: nullableStringArb,
    contact_phone: nullableStringArb,
    address: nullableStringArb,
    notes: nullableStringArb,
    created_at: fc.option(dateArb, { nil: null })
  });
};

/**
 * 生成完整的测试数据集
 */
const testDataArb: fc.Arbitrary<{
  customers: Customer[];
  terminalCustomers: OldTerminalCustomer[];
}> = fc.array(customerArb, { minLength: 1, maxLength: 5 })
  .chain(customers => {
    // 确保客户ID唯一
    const uniqueCustomers = customers.reduce((acc, c, idx) => {
      acc.push({ ...c, id: idx + 1 });
      return acc;
    }, [] as Customer[]);
    
    const customerIds = uniqueCustomers.map(c => c.id);
    
    return fc.array(
      oldTerminalCustomerArb(customerIds),
      { minLength: 1, maxLength: 10 }
    ).map(tcs => {
      // 确保终端客户ID唯一
      const uniqueTcs = tcs.reduce((acc, tc, idx) => {
        acc.push({ ...tc, id: idx + 1 });
        return acc;
      }, [] as OldTerminalCustomer[]);
      
      return {
        customers: uniqueCustomers,
        terminalCustomers: uniqueTcs
      };
    });
  });

// ============================================
// Property Tests
// ============================================

describe('Terminal Customer Migration Integrity - Property Tests', () => {
  let db: Database.Database;
  
  beforeEach(() => {
    db = createTestDatabase();
  });
  
  afterEach(() => {
    db.close();
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.1**
   * 
   * *For any* terminal customer record before migration,
   * after migration there should be a corresponding record in companies table
   */
  it('Property 5: Each old terminal customer has corresponding company record after migration', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        // 重新创建数据库以确保干净状态
        db.close();
        db = createTestDatabase();
        
        // 设置测试数据
        setupTestData(db, customers, terminalCustomers);
        
        // 执行迁移
        const result = migrateTerminalCustomers(db);
        
        // 验证迁移成功
        expect(result.success).toBe(true);
        
        // 验证每个旧终端客户都有对应的公司记录
        for (const tc of terminalCustomers) {
          const companyRecord = db.prepare(`
            SELECT id, name, type_code, contact_name, contact_phone, address
            FROM companies 
            WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER'
          `).get(tc.name) as any;
          
          expect(companyRecord).toBeDefined();
          expect(companyRecord.name).toBe(tc.name);
          expect(companyRecord.type_code).toBe('TERMINAL_CUSTOMER');
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.1**
   * 
   * *For any* terminal customer record before migration,
   * after migration there should be a link record in terminal_customer_links
   */
  it('Property 5: Each migrated terminal customer has at least one link record', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        const result = migrateTerminalCustomers(db);
        expect(result.success).toBe(true);
        
        // 验证每个迁移的终端客户都有关联记录
        for (const tc of terminalCustomers) {
          const newCompany = db.prepare(`
            SELECT id FROM companies 
            WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER'
          `).get(tc.name) as { id: number } | undefined;
          
          expect(newCompany).toBeDefined();
          
          if (newCompany) {
            const linkCount = db.prepare(`
              SELECT COUNT(*) as count 
              FROM terminal_customer_links 
              WHERE terminal_customer_id = ?
            `).get(newCompany.id) as { count: number };
            
            expect(linkCount.count).toBeGreaterThanOrEqual(1);
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.1**
   * 
   * *For any* terminal customer, the link should point to the original company_id
   */
  it('Property 5: Link records preserve original customer association', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        const result = migrateTerminalCustomers(db);
        expect(result.success).toBe(true);
        
        // 验证关联记录保持原有的客户关联
        for (const tc of terminalCustomers) {
          const newCompany = db.prepare(`
            SELECT id FROM companies 
            WHERE name = ? AND type_code = 'TERMINAL_CUSTOMER'
          `).get(tc.name) as { id: number } | undefined;
          
          if (newCompany) {
            const link = db.prepare(`
              SELECT customer_id 
              FROM terminal_customer_links 
              WHERE terminal_customer_id = ? AND customer_id = ?
            `).get(newCompany.id, tc.company_id) as { customer_id: number } | undefined;
            
            expect(link).toBeDefined();
            expect(link?.customer_id).toBe(tc.company_id);
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.1**
   * 
   * *For any* terminal customer, exactly one link should be marked as primary
   */
  it('Property 5: Each terminal customer has exactly one primary link', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        const result = migrateTerminalCustomers(db);
        expect(result.success).toBe(true);
        
        // 获取所有迁移后的终端客户
        const newTCs = db.prepare(`
          SELECT id FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'
        `).all() as Array<{ id: number }>;
        
        for (const tc of newTCs) {
          const primaryCount = db.prepare(`
            SELECT COUNT(*) as count 
            FROM terminal_customer_links 
            WHERE terminal_customer_id = ? AND is_primary = 1
          `).get(tc.id) as { count: number };
          
          // 每个终端客户应该有且仅有一个主关联
          expect(primaryCount.count).toBe(1);
        }
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.2**
   * 
   * *For any* migration, the count of new terminal customers should match
   * the count of unique names in old terminal_customers table
   */
  it('Property 5: Migration count matches unique terminal customer names', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        // 计算唯一名称数量
        const uniqueNames = new Set(terminalCustomers.map(tc => tc.name));
        
        const result = migrateTerminalCustomers(db);
        expect(result.success).toBe(true);
        
        // 验证迁移数量
        const newCount = db.prepare(`
          SELECT COUNT(*) as count 
          FROM companies 
          WHERE type_code = 'TERMINAL_CUSTOMER'
        `).get() as { count: number };
        
        expect(newCount.count).toBe(uniqueNames.size);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Feature: terminal-customer-enhancement, Property 5: 数据迁移完整性**
   * **Validates: Requirements 6.2**
   * 
   * *For any* migration, validation should pass
   */
  it('Property 5: Migration validation passes after successful migration', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        const result = migrateTerminalCustomers(db);
        expect(result.success).toBe(true);
        
        const validation = validateMigration(db);
        expect(validation.valid).toBe(true);
        expect(validation.errors).toHaveLength(0);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * 边界情况：空的终端客户表
   */
  it('Property 5 (edge case): Empty terminal_customers table migrates successfully', () => {
    fc.assert(
      fc.property(
        fc.array(customerArb, { minLength: 1, maxLength: 3 }),
        (customers) => {
          db.close();
          db = createTestDatabase();
          
          // 只设置客户，不设置终端客户
          const uniqueCustomers = customers.map((c, idx) => ({ ...c, id: idx + 1 }));
          setupTestData(db, uniqueCustomers, []);
          
          const result = migrateTerminalCustomers(db);
          expect(result.success).toBe(true);
          expect(result.migratedCount).toBe(0);
          expect(result.linksCreated).toBe(0);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * 边界情况：重复迁移应该是幂等的
   */
  it('Property 5 (edge case): Migration is idempotent', () => {
    fc.assert(
      fc.property(testDataArb, ({ customers, terminalCustomers }) => {
        db.close();
        db = createTestDatabase();
        setupTestData(db, customers, terminalCustomers);
        
        // 第一次迁移
        const result1 = migrateTerminalCustomers(db);
        expect(result1.success).toBe(true);
        
        const countAfterFirst = db.prepare(`
          SELECT COUNT(*) as count FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'
        `).get() as { count: number };
        
        // 第二次迁移
        const result2 = migrateTerminalCustomers(db);
        expect(result2.success).toBe(true);
        
        const countAfterSecond = db.prepare(`
          SELECT COUNT(*) as count FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'
        `).get() as { count: number };
        
        // 数量应该相同
        expect(countAfterSecond.count).toBe(countAfterFirst.count);
      }),
      { numRuns: 50 }
    );
  });

  /**
   * 边界情况：同名终端客户关联不同客户
   */
  it('Property 5 (edge case): Same name terminal customers linked to different customers', () => {
    db.close();
    db = createTestDatabase();
    
    // 创建两个客户
    const customers: Customer[] = [
      { id: 1, name: 'Customer A', type_code: 'CUSTOMER' },
      { id: 2, name: 'Customer B', type_code: 'CUSTOMER' }
    ];
    
    // 创建同名终端客户关联不同客户
    const terminalCustomers: OldTerminalCustomer[] = [
      { id: 1, company_id: 1, name: 'Same TC Name', contact_name: null, contact_phone: null, address: null, notes: null, created_at: null },
      { id: 2, company_id: 2, name: 'Same TC Name', contact_name: null, contact_phone: null, address: null, notes: null, created_at: null }
    ];
    
    setupTestData(db, customers, terminalCustomers);
    
    const result = migrateTerminalCustomers(db);
    expect(result.success).toBe(true);
    
    // 应该只创建一个公司记录
    const companyCount = db.prepare(`
      SELECT COUNT(*) as count FROM companies WHERE name = 'Same TC Name' AND type_code = 'TERMINAL_CUSTOMER'
    `).get() as { count: number };
    expect(companyCount.count).toBe(1);
    
    // 但应该有两个关联记录
    const newCompany = db.prepare(`
      SELECT id FROM companies WHERE name = 'Same TC Name' AND type_code = 'TERMINAL_CUSTOMER'
    `).get() as { id: number };
    
    const linkCount = db.prepare(`
      SELECT COUNT(*) as count FROM terminal_customer_links WHERE terminal_customer_id = ?
    `).get(newCompany.id) as { count: number };
    expect(linkCount.count).toBe(2);
  });
});
