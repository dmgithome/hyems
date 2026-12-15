// --------------------------------------------
// 全局唯一自动编码发号器（SQLite 短事务 + 全局注册表）
// 所有资料编码按资料类型自动生成，并通过 code_registry 的大小写不敏感唯一索引保证全系统全局唯一。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { autoCodeSpec, formatAutoCode, type AutoCodeKind } from '../shared/domain/codeRules';

const nowIso = () => new Date().toISOString();

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
}

/** 初始化编码序列表与全局唯一注册表，并幂等回填历史已有编码 */
export function initCodeGenSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS code_sequences (
      prefix TEXT PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS code_registry (
      code TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_code_registry_upper ON code_registry (UPPER(code));
  `);
  syncExistingCodes(db);
}

/** 将现有各表已存在的编码同步登记到全局注册表，避免自动发号与历史编码撞码 */
export function syncExistingCodes(db: Database.Database) {
  const ins = db.prepare(`INSERT OR IGNORE INTO code_registry (code, entity_type, created_at) VALUES (?, ?, ?)`);
  const existsUpper = db.prepare(`SELECT 1 FROM code_registry WHERE UPPER(code) = UPPER(?)`);
  const ts = nowIso();

  const registerIfMissing = (code: unknown, entityType: string) => {
    const clean = String(code ?? '').trim();
    if (!clean) return;
    if (!existsUpper.get(clean)) ins.run(clean, entityType, ts);
  };

  const sources: Array<{ table: string; sql: string; entityType: string }> = [
    { table: 'warehouses', sql: 'SELECT code AS c FROM warehouses', entityType: 'WAREHOUSE' },
    { table: 'warehouse_bins', sql: 'SELECT code AS c FROM warehouse_bins', entityType: 'WAREHOUSE_BIN' },
    { table: 'products', sql: 'SELECT model_code AS c FROM products', entityType: 'PRODUCT' },
    { table: 'roles', sql: 'SELECT code AS c FROM roles', entityType: 'ROLE' },
    { table: 'enum_types', sql: 'SELECT code AS c FROM enum_types', entityType: 'ENUM_TYPE' },
    { table: 'enum_items', sql: 'SELECT id AS c FROM enum_items', entityType: 'ENUM_ITEM' },
    { table: 'custom_field_definitions', sql: 'SELECT key AS c FROM custom_field_definitions', entityType: 'CUSTOM_FIELD' },
  ];

  db.transaction(() => {
    for (const src of sources) {
      if (!tableExists(db, src.table)) continue;
      for (const row of db.prepare(src.sql).all() as Array<{ c: unknown }>) {
        registerIfMissing(row.c, src.entityType);
      }
    }
    if (tableExists(db, 'system_settings')) {
      for (const [key, entityType] of [['acceptance_tests', 'ACCEPTANCE_TEST'], ['exam_items', 'EXAM_ITEM'], ['quiz_questions', 'QUIZ_QUESTION']] as const) {
        const raw = (db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value;
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            for (const item of parsed) registerIfMissing(item?.code, entityType);
          }
        } catch {
          // ignore invalid json
        }
      }
    }
  })();
}

/**
 * 为指定资料类型分配下一个全局唯一编码。
 * 会跳过 code_registry 中已存在的编码（忽略大小写），并在同一短事务内完成序列递增与全局登记。
 */
export function allocateCode(db: Database.Database, kind: AutoCodeKind, subType?: string | null): string {
  const spec = autoCodeSpec(kind, subType);
  const seqKey = `${spec.prefix.toUpperCase()}${spec.sep}`;

  const run = () => {
    const row = db.prepare('SELECT last_seq FROM code_sequences WHERE prefix = ?').get(seqKey) as { last_seq: number } | undefined;
    let seq = Number(row?.last_seq ?? 0);
    const existsUpper = db.prepare('SELECT 1 FROM code_registry WHERE UPPER(code) = UPPER(?)');
    let candidate = '';
    do {
      seq += 1;
      candidate = formatAutoCode(spec, seq);
    } while (existsUpper.get(candidate));

    db.prepare(`
      INSERT INTO code_sequences (prefix, last_seq) VALUES (?, ?)
      ON CONFLICT(prefix) DO UPDATE SET last_seq = excluded.last_seq
    `).run(seqKey, seq);
    db.prepare(`INSERT INTO code_registry (code, entity_type, created_at) VALUES (?, ?, ?)`).run(candidate, kind, nowIso());
    return candidate;
  };

  return db.inTransaction ? run() : db.transaction(run)();
}

/** 登记已确定的编码（供期初导入或兼容调用方显式传码时使用），避免后续自动发号与其碰撞 */
export function registerCode(db: Database.Database, code: string, kind: AutoCodeKind): void {
  const clean = String(code ?? '').trim();
  if (!clean) return;
  const run = () => {
    const existing = db.prepare('SELECT 1 FROM code_registry WHERE UPPER(code) = UPPER(?)').get(clean);
    if (!existing) {
      db.prepare('INSERT OR IGNORE INTO code_registry (code, entity_type, created_at) VALUES (?, ?, ?)').run(clean, kind, nowIso());
    }
  };
  if (db.inTransaction) run();
  else db.transaction(run)();
}
