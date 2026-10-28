// --------------------------------------------
// 期初数据导入（WP3）表结构：导入批次；合同明细的期初已执行数量（冲红不会把执行数量冲到期初值以下）
// --------------------------------------------
import type Database from 'better-sqlite3';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
};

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
  `);
  addColumn(db, 'purchase_contract_lines', 'opening_delivered_quantity', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sales_contract_lines', 'opening_shipped_quantity', 'REAL NOT NULL DEFAULT 0');
}
