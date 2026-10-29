// --------------------------------------------
// 期初数据导入（WP3）表结构：导入批次与批次明细（撤销用）；合同明细的期初已执行数量（冲红不会把执行数量冲到期初值以下）；
// 安装验收单的来源（期初导入的在用设备直接记为验收通过）
// --------------------------------------------
import type Database from 'better-sqlite3';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
};

const hasTable = (db: Database.Database, table: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table));

export function initImportSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      file_name TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      created_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      warning_count INTEGER NOT NULL DEFAULT 0,
      doc_nos TEXT,
      operator TEXT,
      operator_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_import_batches_kind ON import_batches(kind, id);
    -- 批次写了什么（撤销时按它找）：PRODUCT / COMPANY / TERMINAL_CUSTOMER_LINK（新建）、PURCHASE_CONTRACT / SALES_CONTRACT、
    -- SALES_CONTRACT_LINE（在用设备计入已出库的数量）、ACCEPTANCE（期初验收单）
    CREATE TABLE IF NOT EXISTS import_batch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      quantity REAL,
      item_key TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_import_batch_items ON import_batch_items(batch_id, entity_type);
  `);
  addColumn(db, 'import_batches', 'undone_at', 'TEXT');
  addColumn(db, 'import_batches', 'undone_by', 'TEXT');
  addColumn(db, 'import_batches', 'undone_by_id', 'INTEGER');
  addColumn(db, 'import_batches', 'undo_reason', 'TEXT');
  addColumn(db, 'import_batches', 'undo_doc_nos', 'TEXT');
  addColumn(db, 'purchase_contract_lines', 'opening_delivered_quantity', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sales_contract_lines', 'opening_shipped_quantity', 'REAL NOT NULL DEFAULT 0');
  if (hasTable(db, 'acceptances')) {
    addColumn(db, 'acceptances', 'source', 'TEXT');
    addColumn(db, 'acceptances', 'import_batch_id', 'INTEGER');
  }
}
