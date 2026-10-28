// --------------------------------------------
// 款项、财务更正、库存冲红（S3）表结构与枚举
// 附件表在 backend/flow/schema.ts（S2 先行创建）
// --------------------------------------------
import type Database from 'better-sqlite3';
import { ATTACHMENT_KINDS } from '../../shared/domain/attachments';
import { TERM_NAMES } from '../../shared/domain/paymentTerms';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch {
    // 已存在
  }
};

export function initFinanceSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contract_payment_terms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      name_code TEXT NOT NULL,
      name TEXT NOT NULL,
      ratio REAL, amount REAL NOT NULL,
      trigger_event TEXT NOT NULL,
      offset_days INTEGER NOT NULL DEFAULT 0,
      fixed_date TEXT,
      invoice_rule TEXT NOT NULL DEFAULT 'INVOICE_FIRST',
      remarks TEXT,
      UNIQUE (contract_type, contract_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_payment_terms_contract ON contract_payment_terms(contract_type, contract_id);

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by INTEGER, updated_at TEXT
    );
    INSERT OR IGNORE INTO system_settings (key, value) VALUES ('receipt_requires_confirm', '0');
  `);

  // 财务三表：分摊、类型、冲销关系
  for (const table of ['payment_records', 'receipt_records', 'invoice_records']) {
    addColumn(db, table, 'term_id', 'INTEGER');
    addColumn(db, table, 'record_kind', "TEXT NOT NULL DEFAULT 'NORMAL'");
    addColumn(db, table, 'reversal_of_id', 'INTEGER');
    addColumn(db, table, 'reversed_by_id', 'INTEGER');
    addColumn(db, table, 'reversal_reason', 'TEXT');
    addColumn(db, table, 'reversed_at', 'TEXT');
  }
  addColumn(db, 'invoice_records', 'red_invoice_no', 'TEXT');
  addColumn(db, 'receipt_records', 'confirm_status', "TEXT NOT NULL DEFAULT 'CONFIRMED'");
  addColumn(db, 'receipt_records', 'confirmed_by', 'INTEGER');
  addColumn(db, 'receipt_records', 'confirmed_at', 'TEXT');
  addColumn(db, 'receipt_records', 'confirm_comment', 'TEXT');
  // 退货处理生成的负数收款：标记为退货抵扣（幂等）
  db.prepare(`UPDATE receipt_records SET record_kind = 'RETURN_DEDUCTION' WHERE amount < 0 AND receipt_method = '退货抵扣' AND record_kind = 'NORMAL'`).run();

  // 库存单据冲红
  addColumn(db, 'stock_documents', 'reversal_of_doc_id', 'INTEGER');
  addColumn(db, 'stock_documents', 'reversed', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'stock_documents', 'reversal_reason', 'TEXT');
  addColumn(db, 'stock_documents', 'operator_id', 'INTEGER');
  addColumn(db, 'stock_document_line_items', 'reversed_at', 'TEXT');

  // 枚举
  const insType = db.prepare('INSERT OR IGNORE INTO enum_types (code, name) VALUES (?, ?)');
  const insItem = db.prepare('INSERT OR IGNORE INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    insType.run('PAYMENT_TERM_NAME', '款项名称');
    TERM_NAMES.forEach((t) => insItem.run('PAYMENT_TERM_NAME', t.code, t.label, 'neutral'));
    insType.run('ATTACHMENT_KIND', '附件类型');
    ATTACHMENT_KINDS.forEach((k) => insItem.run('ATTACHMENT_KIND', k.code, k.label, 'neutral'));
    // 全新库此时还没有这两个类型（ensureEnumSeed 在后面运行，同样是 OR IGNORE）
    insType.run('DEVICE_STATUS', '设备状态');
    insType.run('STOCK_MOVEMENT_TYPE', '出入库类型');
    insItem.run('DEVICE_STATUS', 'REVERSED', '已冲红', 'neutral');
    insItem.run('STOCK_MOVEMENT_TYPE', 'PURCHASE_IN_REVERSAL', '入库冲红', 'danger');
    insItem.run('STOCK_MOVEMENT_TYPE', 'SALES_OUT_REVERSAL', '出库冲红', 'danger');
  })();
}

export const getSetting = (db: Database.Database, key: string, fallback = '') =>
  ((db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string | undefined) ?? fallback;

export const receiptRequiresConfirm = (db: Database.Database) => getSetting(db, 'receipt_requires_confirm', '0') === '1';
