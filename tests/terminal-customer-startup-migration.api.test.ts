import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import {
  fixLoanContractTerminalFk,
  hasPendingLegacyTerminalCustomers,
  migrateTerminalCustomers,
  unifyTerminalCustomers,
} from '../backend/migrate-terminal-customers';

// WP1：启动时把旧表 terminal_customers 中未迁移的医院迁到 companies，改写各业务表（含现场运维）的引用；
// 出借合同外键从旧表改指 companies。先用后端建一个新库，再手工写成“旧库”的样子，重新加载后端触发迁移。
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';

const C_A = 10; // 客户甲
const C_B = 11; // 客户乙
const H_NEW = 2; // 新模型里已有的医院，id 与旧表 2 号相同

function makeLegacyDb(db: Database.Database) {
  db.pragma('foreign_keys = OFF');
  // 出借合同外键改回指向旧表（旧库的样子），并带一个索引
  const sql = String((db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'loan_contracts'`).get() as any).sql);
  const oldSql = sql.replace(/FOREIGN KEY \(terminal_customer_id\) REFERENCES companies\(id\)/, 'FOREIGN KEY (terminal_customer_id) REFERENCES terminal_customers(id)');
  expect(oldSql).not.toBe(sql);
  db.exec('DROP TABLE loan_contracts');
  db.exec(oldSql);
  db.exec('CREATE INDEX idx_wp1_loan_customer ON loan_contracts(customer_id)');

  const insCompany = db.prepare('INSERT INTO companies (id, name, type_code, custom_fields) VALUES (?, ?, ?, ?)');
  insCompany.run(C_A, '客户甲', 'CUSTOMER', '{}');
  insCompany.run(C_B, '客户乙', 'CUSTOMER', '{}');
  insCompany.run(H_NEW, '新模型医院', 'TERMINAL_CUSTOMER', '{}');
  db.prepare('INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary) VALUES (?, ?, 1)').run(H_NEW, C_B);

  const insLegacy = db.prepare('INSERT INTO terminal_customers (id, company_id, name, contact_name, created_at) VALUES (?, ?, ?, ?, ?)');
  insLegacy.run(1, C_A, '旧医院甲', '张三', '2026-01-01');
  insLegacy.run(2, C_A, '旧医院乙', null, '2026-01-02');
  insLegacy.run(3, C_A, '新模型医院', null, '2026-01-03'); // 与新模型医院同名 → 复用
  insLegacy.run(4, C_B, '旧医院甲', null, '2026-01-04'); // 同名挂在另一客户下 → 同一家医院两条关联

  const insSales = db.prepare('INSERT INTO sales_contracts (id, contract_no, customer_id, terminal_customer_id, terminal_customer_name, total_amount) VALUES (?, ?, ?, ?, ?, 0)');
  insSales.run(1, 'SO-OLD-1', C_A, 1, '旧医院甲');
  insSales.run(2, 'SO-OLD-2', C_B, 2, '新模型医院'); // 2 号两边都有，名称是新模型的 → 不动
  insSales.run(3, 'SO-OLD-3', C_A, 2, '旧医院乙'); // 2 号两边都有，名称是旧表的 → 改写
  insSales.run(4, 'SO-OLD-4', C_A, 3, '新模型医院');
  insSales.run(5, 'SO-OLD-5', C_B, 4, '旧医院甲');

  // 现场运维：档案、安装位置按旧表 id（1 与 4 合并到同一家医院，档案重复）
  const insProfile = db.prepare('INSERT INTO site_profiles (terminal_customer_id, hospital_owner_name) VALUES (?, ?)');
  insProfile.run(1, '甲主任');
  insProfile.run(2, '乙主任');
  insProfile.run(4, '甲主任（重复）');
  db.prepare(`INSERT INTO site_locations (terminal_customer_id, dept_name, dept_type) VALUES (2, '手术室', 'OR')`).run();

  // 出借合同（旧外键）+ 押金记录
  db.prepare(`INSERT INTO loan_contracts (id, contract_no, customer_id, customer_name, terminal_customer_id, terminal_customer_name, start_date, end_date) VALUES (7, 'LC-OLD-1', ?, '客户甲', 1, '旧医院甲', '2026-01-01', '2026-12-31')`).run(C_A);
  db.prepare(`INSERT INTO deposit_records (loan_contract_id, type, amount, record_date) VALUES (7, 'RECEIVE', 100, '2026-01-02')`).run();
  db.prepare(`UPDATE sqlite_sequence SET seq = 20 WHERE name = 'loan_contracts'`).run(); // 曾删过合同，序号大于现有最大 id

  // 现场备件仓写入时就按 companies 校验：不改写
  db.prepare(`INSERT INTO warehouses (code, name, type, counts_available, terminal_customer_id) VALUES ('WH-WP1', '新模型医院备件仓', 'SITE_SPARE', 1, ?)`).run(H_NEW);
  // 运维档案附件、变更日志以医院 id 为对象 id
  db.prepare(`INSERT INTO attachments (entity_type, entity_id, kind, file_name, mime, size, sha256, storage_path, uploaded_by, uploaded_at) VALUES ('SITE_PROFILE', 1, 'RESPONSIBILITY', 'a.pdf', 'application/pdf', 1, 'x', 'x', 0, '2026-01-01')`).run();
  db.prepare(`INSERT INTO operation_logs (entity_type, entity_id, action, description) VALUES ('SITE_PROFILE', 2, 'UPDATE', '旧档案变更')`).run();
}

describe('启动时迁移旧表终端客户（WP1）', () => {
  let rawDb: Database.Database;
  let H_A = 0; // 旧医院甲迁移后的 id
  let H_B = 0; // 旧医院乙迁移后的 id

  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp1-migrate-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';

    // 1) 新库
    const first = (await import('../backend/server')) as BackendModule;
    first.closeDb();

    // 2) 写成旧库的样子
    const db = new Database(dbPath);
    makeLegacyDb(db);
    expect(hasPendingLegacyTerminalCustomers(db)).toBe(true);
    db.close();

    // 3) 重新加载后端：启动时迁移
    vi.resetModules();
    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);
    H_A = (rawDb.prepare('SELECT migrated_company_id AS id FROM terminal_customers WHERE id = 1').get() as any).id;
    H_B = (rawDb.prepare('SELECT migrated_company_id AS id FROM terminal_customers WHERE id = 2').get() as any).id;
  });

  afterAll(() => {
    try {
      rawDb?.close();
      backend?.stopServer();
      backend?.closeDb();
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
      }
    }
  });

  it('旧行迁到 companies（同名复用）并关联原客户，旧行标记已迁移', () => {
    expect(H_A).toBeGreaterThan(C_B);
    expect(H_B).toBeGreaterThan(C_B);
    expect(H_A).not.toBe(H_B);
    expect(rawDb.prepare('SELECT id, migrated_company_id FROM terminal_customers ORDER BY id').all()).toEqual([
      { id: 1, migrated_company_id: H_A },
      { id: 2, migrated_company_id: H_B },
      { id: 3, migrated_company_id: H_NEW },
      { id: 4, migrated_company_id: H_A },
    ]);
    expect(rawDb.prepare(`SELECT id, name, contact_name FROM companies WHERE type_code = 'TERMINAL_CUSTOMER' ORDER BY id`).all()).toEqual([
      { id: H_NEW, name: '新模型医院', contact_name: null },
      { id: H_A, name: '旧医院甲', contact_name: '张三' },
      { id: H_B, name: '旧医院乙', contact_name: null },
    ]);
    const links = (id: number) => rawDb.prepare('SELECT customer_id, is_primary FROM terminal_customer_links WHERE terminal_customer_id = ? ORDER BY customer_id').all(id);
    expect(links(H_A)).toEqual([{ customer_id: C_A, is_primary: 1 }, { customer_id: C_B, is_primary: 0 }]);
    expect(links(H_B)).toEqual([{ customer_id: C_A, is_primary: 1 }]);
    expect(links(H_NEW)).toEqual([{ customer_id: C_A, is_primary: 0 }, { customer_id: C_B, is_primary: 1 }]);
  });

  it('业务表引用改写：销售合同按名称 / 客户判断歧义，现场运维改写，备件仓不动', () => {
    expect(rawDb.prepare('SELECT id, terminal_customer_id AS t FROM sales_contracts ORDER BY id').all()).toEqual([
      { id: 1, t: H_A },
      { id: 2, t: H_NEW },
      { id: 3, t: H_B },
      { id: 4, t: H_NEW },
      { id: 5, t: H_A },
    ]);
    // 1 与 4 合并为同一家医院：保留先到的档案，重复的一条删除
    expect(rawDb.prepare('SELECT terminal_customer_id AS t, hospital_owner_name AS n FROM site_profiles ORDER BY t').all()).toEqual(
      [{ t: H_A, n: '甲主任' }, { t: H_B, n: '乙主任' }].sort((a, b) => a.t - b.t)
    );
    expect((rawDb.prepare('SELECT terminal_customer_id AS t FROM site_locations').get() as any).t).toBe(H_B);
    expect((rawDb.prepare(`SELECT terminal_customer_id AS t FROM warehouses WHERE code = 'WH-WP1'`).get() as any).t).toBe(H_NEW);
    expect((rawDb.prepare(`SELECT entity_id AS t FROM attachments WHERE entity_type = 'SITE_PROFILE'`).get() as any).t).toBe(H_A);
    expect((rawDb.prepare(`SELECT entity_id AS t FROM operation_logs WHERE entity_type = 'SITE_PROFILE'`).get() as any).t).toBe(H_B);
  });

  it('出借合同重建：外键改指 companies，数据、押金记录、索引、自增序号都保留', () => {
    const fks = rawDb.prepare('PRAGMA foreign_key_list(loan_contracts)').all() as any[];
    expect(fks.find((f) => f.from === 'terminal_customer_id')?.table).toBe('companies');
    expect(fks.some((f) => f.table === 'terminal_customers')).toBe(false);
    expect(rawDb.prepare('SELECT id, contract_no, terminal_customer_id AS t FROM loan_contracts').all()).toEqual([{ id: 7, contract_no: 'LC-OLD-1', t: H_A }]);
    expect(rawDb.prepare('SELECT COUNT(*) AS n FROM deposit_records WHERE loan_contract_id = 7').get()).toEqual({ n: 1 });
    expect(rawDb.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'index' AND name = 'idx_wp1_loan_customer'`).get()).toEqual({ ok: 1 });
    expect(rawDb.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'loan_contracts'`).get()).toEqual({ seq: 20 });
    expect(rawDb.prepare('PRAGMA foreign_key_check(loan_contracts)').all()).toEqual([]);
  });

  it('迁移后接口只认 companies：运维档案、客户的终端客户列表', async () => {
    const profiles = (await (await fetch(`${baseUrl}/site-profiles`)).json()) as any[];
    expect(profiles.map((p) => [p.terminal_customer_id, p.terminal_customer_name, p.has_profile]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(
      [[H_NEW, '新模型医院', false], [H_A, '旧医院甲', true], [H_B, '旧医院乙', true]].sort((a, b) => Number(a[0]) - Number(b[0]))
    );
    const ofA = (await (await fetch(`${baseUrl}/companies/${C_A}/terminal-customers`)).json()) as any[];
    expect(ofA.map((t) => t.id).sort((a, b) => a - b)).toEqual([H_NEW, H_A, H_B].sort((a, b) => a - b));
  });

  it('再次运行不重复迁移、不再改写', () => {
    expect(hasPendingLegacyTerminalCustomers(rawDb)).toBe(false);
    expect(unifyTerminalCustomers(rawDb)).toBeNull();
    expect(fixLoanContractTerminalFk(rawDb)).toBe(false);
    const again = migrateTerminalCustomers(rawDb);
    expect(again).toMatchObject({ success: true, migratedCount: 0, linksCreated: 0, businessTablesUpdated: {} });
    expect((rawDb.prepare('SELECT terminal_customer_id AS t FROM sales_contracts WHERE id = 1').get() as any).t).toBe(H_A);
    expect(rawDb.prepare(`SELECT COUNT(*) AS n FROM companies WHERE type_code = 'TERMINAL_CUSTOMER'`).get()).toEqual({ n: 3 });
  });
});
