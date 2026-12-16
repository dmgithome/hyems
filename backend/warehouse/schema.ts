// --------------------------------------------
// 仓储作业（S5）表结构、触发器与初始化
// 序列号设备、数量余额的每一次变化由触发器写入变动记录（stock_serial_moves / stock_qty_moves），
// 盘点按“扫码 / 录入时刻的账面”比较时据此还原账面，任何写库路径都不会漏记。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { DEFAULT_CONFIRM_STEPS, type ConfirmBizType } from '../../shared/domain/confirmFlow';
import { countsAvailableOf, SEED_WAREHOUSES, STOCK_MOVEMENT_TYPES } from '../../shared/domain/inventory';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch {
    // 已存在
  }
};

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export function initWarehouseSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS warehouses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      counts_available INTEGER NOT NULL,
      terminal_customer_id INTEGER,
      address TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS warehouse_managers (
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      PRIMARY KEY (warehouse_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS warehouse_bins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
      code TEXT NOT NULL, remark TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE',
      UNIQUE (warehouse_id, code)
    );

    -- 数量物料余额（bin_id 为 0 表示不分库位）
    CREATE TABLE IF NOT EXISTS stock_balances (
      product_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
      quantity REAL NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      last_doc_no TEXT,
      PRIMARY KEY (product_id, warehouse_id, bin_id)
    );
    -- 账面变动记录（触发器写入，只追加）
    CREATE TABLE IF NOT EXISTS stock_serial_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      serial_number TEXT NOT NULL, product_id INTEGER,
      at TEXT NOT NULL,
      from_warehouse_id INTEGER, from_bin_id INTEGER, from_status TEXT,
      to_warehouse_id INTEGER, to_bin_id INTEGER, to_status TEXT,
      doc_no TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_serial_moves ON stock_serial_moves(serial_number, at);
    CREATE INDEX IF NOT EXISTS idx_serial_moves_at ON stock_serial_moves(at);
    CREATE TABLE IF NOT EXISTS stock_qty_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
      delta REAL NOT NULL, at TEXT NOT NULL, doc_no TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_qty_moves ON stock_qty_moves(at, product_id, warehouse_id);

    CREATE TABLE IF NOT EXISTS stock_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL, contract_line_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      serial_number TEXT,
      quantity REAL NOT NULL,
      warehouse_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by INTEGER, created_at TEXT NOT NULL,
      closed_at TEXT, release_reason TEXT, consumed_doc_no TEXT,
      reminded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_reservations_active ON stock_reservations(status, product_id, warehouse_id);
    CREATE INDEX IF NOT EXISTS idx_reservations_contract ON stock_reservations(contract_id, contract_line_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_reservation_sn ON stock_reservations(serial_number) WHERE status = 'ACTIVE' AND serial_number IS NOT NULL;

    CREATE TABLE IF NOT EXISTS inspection_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      arrival_doc_id INTEGER NOT NULL,
      contract_id INTEGER NOT NULL, contract_line_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
      intended_warehouse_id INTEGER,
      result TEXT,                                   -- NULL 待检 / PASS / FAIL / CONCESSION / RETURNED
      checks_json TEXT, reason TEXT, photo_attachment_ids TEXT,
      target_warehouse_id INTEGER, target_bin_id INTEGER,
      inspector_id INTEGER, inspected_at TEXT,
      disposal TEXT, disposal_doc_id INTEGER, disposal_at TEXT,
      created_at TEXT NOT NULL, reminded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_inspection_contract ON inspection_lines(contract_id, result);

    CREATE TABLE IF NOT EXISTS transfer_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_no TEXT NOT NULL UNIQUE,
      from_warehouse_id INTEGER NOT NULL, to_warehouse_id INTEGER NOT NULL,
      reason TEXT NOT NULL, eta TEXT,
      status TEXT NOT NULL,
      receiver_id INTEGER,                           -- 转交后的签收人；为空时由目标仓库负责人签收
      reverse_of_id INTEGER,
      out_doc_id INTEGER, created_by INTEGER, created_at TEXT NOT NULL,
      sent_at TEXT, finished_at TEXT, cancel_reason TEXT, proxy_reason TEXT,
      overdue_notified_at TEXT
    );
    CREATE TABLE IF NOT EXISTS transfer_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_id INTEGER NOT NULL REFERENCES transfer_orders(id),
      product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
      from_bin_id INTEGER NOT NULL DEFAULT 0,
      received_quantity REAL NOT NULL DEFAULT 0, rejected_quantity REAL NOT NULL DEFAULT 0,
      diff_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS material_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_no TEXT NOT NULL UNIQUE,
      warehouse_id INTEGER NOT NULL,
      purpose TEXT NOT NULL,
      repair_ticket_id INTEGER, purpose_text TEXT,
      status TEXT NOT NULL,
      out_doc_id INTEGER, created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS material_issue_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_id INTEGER NOT NULL REFERENCES material_issues(id),
      product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
      bin_id INTEGER NOT NULL DEFAULT 0,
      returned_quantity REAL NOT NULL DEFAULT 0,
      old_part_sn TEXT,
      old_part_disposal TEXT NOT NULL DEFAULT 'NONE',
      old_part_received_at TEXT, old_part_doc_id INTEGER, old_part_reminded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS scrap_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scrap_no TEXT NOT NULL UNIQUE,
      reason_code TEXT NOT NULL, opinion TEXT NOT NULL, data_cleared INTEGER NOT NULL DEFAULT 0,
      photo_attachment_ids TEXT,
      source TEXT NOT NULL DEFAULT 'MANUAL',
      source_ref TEXT,
      status TEXT NOT NULL,
      out_doc_id INTEGER, disposal_mode TEXT, disposal_date TEXT, disposal_note TEXT, cancel_reason TEXT,
      created_by INTEGER, created_at TEXT NOT NULL, approved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS scrap_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scrap_id INTEGER NOT NULL REFERENCES scrap_orders(id),
      product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
      warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0, amount REAL
    );

    CREATE TABLE IF NOT EXISTS stocktake_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, kind TEXT NOT NULL, scope_json TEXT NOT NULL,
      period TEXT NOT NULL, day_of_period INTEGER NOT NULL DEFAULT 1,
      counter_ids TEXT NOT NULL, reviewer_id INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, last_generated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS stocktakes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_no TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL, scope_json TEXT NOT NULL,
      status TEXT NOT NULL,
      planned_date TEXT NOT NULL,
      reviewer_id INTEGER NOT NULL,
      schedule_id INTEGER,
      snapshot_at TEXT, submitted_at TEXT, reviewed_at TEXT, finished_at TEXT,
      void_reason TEXT, diff_amount REAL,
      plan_notified_at TEXT, late_notified_at TEXT,
      created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stocktake_assignments (
      stocktake_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      bin_ids TEXT,
      submitted_at TEXT, submitted_by INTEGER,
      PRIMARY KEY (stocktake_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS stocktake_snapshot (
      stocktake_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
      serial_number TEXT,
      book_quantity REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshot ON stocktake_snapshot(stocktake_id, serial_number);
    CREATE TABLE IF NOT EXISTS stocktake_scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_id INTEGER NOT NULL,
      client_scan_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      scanned_at TEXT NOT NULL, uploaded_at TEXT NOT NULL,
      warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
      product_id INTEGER, serial_number TEXT, quantity REAL,
      raw_text TEXT, photo_attachment_id INTEGER, feedback TEXT,
      superseded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_scans ON stocktake_scans(stocktake_id, serial_number);
    CREATE TABLE IF NOT EXISTS stocktake_diffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_id INTEGER NOT NULL,
      diff_type TEXT NOT NULL,
      product_id INTEGER, serial_number TEXT,
      book_quantity REAL, count_quantity REAL,
      book_warehouse_id INTEGER, book_bin_id INTEGER, found_warehouse_id INTEGER, found_bin_id INTEGER,
      book_status_id TEXT,
      reason_code TEXT, action TEXT,
      note TEXT, amount REAL,
      auto_resolved INTEGER NOT NULL DEFAULT 0, resolved_by_doc TEXT,
      recount_requested INTEGER NOT NULL DEFAULT 0,
      adjust_doc_id INTEGER, scrap_order_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_stocktake_diffs ON stocktake_diffs(stocktake_id);

    CREATE TABLE IF NOT EXISTS asset_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL, terminal_customer_id INTEGER, device_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      handler_id INTEGER,
      status TEXT NOT NULL DEFAULT 'PENDING',
      result_note TEXT, result_at TEXT, result_by INTEGER,
      UNIQUE (year, device_id)
    );

    -- 确认环节（报废、让步接收、盘点差异）
    CREATE TABLE IF NOT EXISTS confirm_flow_configs (
      biz_type TEXT PRIMARY KEY,
      steps_json TEXT NOT NULL,
      updated_by INTEGER, updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS confirm_flows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL,
      round_no INTEGER NOT NULL DEFAULT 1,
      steps_snapshot_json TEXT NOT NULL,
      status TEXT NOT NULL,
      current_seq INTEGER,
      submitter_id INTEGER NOT NULL,
      amount REAL, warehouse_id INTEGER,
      biz_no TEXT, title TEXT,
      started_at TEXT NOT NULL, finished_at TEXT,
      UNIQUE (biz_type, biz_id)
    );
    CREATE TABLE IF NOT EXISTS confirm_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id INTEGER NOT NULL,
      biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL, round_no INTEGER NOT NULL DEFAULT 1,
      step_seq INTEGER NOT NULL, step_name TEXT NOT NULL,
      handler_id INTEGER NOT NULL, principal_id INTEGER,
      status TEXT NOT NULL,
      arrived_at TEXT NOT NULL, warn_at TEXT, due_at TEXT, done_at TEXT, done_by INTEGER, comment TEXT,
      warned_at TEXT, overdue_notified_at TEXT, forwarded_at TEXT, from_task_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_confirm_tasks ON confirm_tasks(handler_id, status);
    CREATE INDEX IF NOT EXISTS idx_confirm_tasks_flow ON confirm_tasks(flow_id, status);
    CREATE TABLE IF NOT EXISTS confirm_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL, task_id INTEGER,
      action TEXT NOT NULL, operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',
      comment TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_confirm_logs ON confirm_logs(biz_type, biz_id);
  `);

  // 扩展现有表
  addColumn(db, 'products', 'track_mode', "TEXT NOT NULL DEFAULT 'SERIAL'");
  addColumn(db, 'products', 'unit', 'TEXT');
  addColumn(db, 'products', 'safety_qty', 'REAL');
  addColumn(db, 'products', 'max_qty', 'REAL');
  addColumn(db, 'products', 'safety_notified_on', 'TEXT');
  addColumn(db, 'devices', 'warehouse_id', 'INTEGER');
  addColumn(db, 'devices', 'bin_id', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'devices', 'inbound_at', 'TEXT');
  addColumn(db, 'devices', 'last_seen_at', 'TEXT');
  addColumn(db, 'devices', 'source', "TEXT DEFAULT 'PURCHASE'");
  addColumn(db, 'devices', 'last_doc_no', 'TEXT');
  addColumn(db, 'stock_documents', 'warehouse_id', 'INTEGER');
  addColumn(db, 'stock_documents', 'to_warehouse_id', 'INTEGER');
  addColumn(db, 'stock_documents', 'ref_type', 'TEXT');
  addColumn(db, 'stock_documents', 'ref_id', 'INTEGER');
  addColumn(db, 'stock_document_lines', 'warehouse_id', 'INTEGER');
  addColumn(db, 'stock_document_lines', 'bin_id', 'INTEGER');
  addColumn(db, 'stock_document_lines', 'to_warehouse_id', 'INTEGER');
  addColumn(db, 'stock_document_lines', 'to_bin_id', 'INTEGER');
  addColumn(db, 'stock_document_lines', 'from_status', 'TEXT');
  addColumn(db, 'stock_document_lines', 'reversed_quantity', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'stock_movements', 'warehouse_id', 'INTEGER');
  // 仓库之间移动（调拨、验收、位置调整）：不计入出入库统计
  addColumn(db, 'stock_movements', 'internal', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'stock_movements', 'bin_id', 'INTEGER');
  // 发出人同时是目标仓库负责人：发出即签收（WP4 简化）
  addColumn(db, 'transfer_orders', 'auto_received', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_devices_wh ON devices(warehouse_id, status_id);
    CREATE INDEX IF NOT EXISTS idx_stock_docs_ref ON stock_documents(ref_type, ref_id);
  `);

  // 触发器：设备位置 / 状态、数量余额的每次变化都记一笔（last_doc_no 本次有变化时取单据号）
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_device_insert_move AFTER INSERT ON devices
    BEGIN
      INSERT INTO stock_serial_moves (serial_number, product_id, at, to_warehouse_id, to_bin_id, to_status, doc_no)
      VALUES (NEW.serial_number, NEW.product_model_id, ${NOW_SQL}, NEW.warehouse_id, COALESCE(NEW.bin_id, 0), NEW.status_id, NEW.last_doc_no);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_device_update_move AFTER UPDATE OF status_id, warehouse_id, bin_id ON devices
    WHEN OLD.status_id IS NOT NEW.status_id OR OLD.warehouse_id IS NOT NEW.warehouse_id OR COALESCE(OLD.bin_id, 0) IS NOT COALESCE(NEW.bin_id, 0)
    BEGIN
      INSERT INTO stock_serial_moves (serial_number, product_id, at, from_warehouse_id, from_bin_id, from_status, to_warehouse_id, to_bin_id, to_status, doc_no)
      VALUES (NEW.serial_number, NEW.product_model_id, ${NOW_SQL}, OLD.warehouse_id, COALESCE(OLD.bin_id, 0), OLD.status_id,
        NEW.warehouse_id, COALESCE(NEW.bin_id, 0), NEW.status_id,
        CASE WHEN NEW.last_doc_no IS NOT OLD.last_doc_no THEN NEW.last_doc_no ELSE NULL END);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_balance_insert_move AFTER INSERT ON stock_balances
    WHEN NEW.quantity <> 0
    BEGIN
      INSERT INTO stock_qty_moves (product_id, warehouse_id, bin_id, delta, at, doc_no)
      VALUES (NEW.product_id, NEW.warehouse_id, NEW.bin_id, NEW.quantity, ${NOW_SQL}, NEW.last_doc_no);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_balance_update_move AFTER UPDATE OF quantity ON stock_balances
    WHEN NEW.quantity <> OLD.quantity
    BEGIN
      INSERT INTO stock_qty_moves (product_id, warehouse_id, bin_id, delta, at, doc_no)
      VALUES (NEW.product_id, NEW.warehouse_id, NEW.bin_id, NEW.quantity - OLD.quantity, ${NOW_SQL}, NEW.last_doc_no);
    END;
  `);

  seedWarehouses(db);
}

/** 首次启动预置仓库、确认环节、设置与枚举（幂等） */
export function seedWarehouses(db: Database.Database) {
  db.transaction(() => {
    const ins = db.prepare('INSERT OR IGNORE INTO warehouses (code, name, type, counts_available, status) VALUES (?, ?, ?, ?, ?)');
    for (const w of SEED_WAREHOUSES) ins.run(w.code, w.name, w.type, countsAvailableOf(w.type) ? 1 : 0, 'ACTIVE');
    const hq = db.prepare(`SELECT id, name FROM warehouses WHERE code = 'WH-001'`).get() as { id: number; name: string };
    // 新建的在库设备未指定仓库时归入默认总仓（初始化一致性，非数据迁移）
    db.prepare(`UPDATE devices SET warehouse_id = ?, location = COALESCE(NULLIF(location, ''), ?) WHERE warehouse_id IS NULL AND status_id = 'STOCK'`).run(hq.id, hq.name);
    db.prepare(`UPDATE devices SET inbound_at = install_date WHERE inbound_at IS NULL AND install_date IS NOT NULL`).run();

    const cfg = db.prepare('INSERT OR IGNORE INTO confirm_flow_configs (biz_type, steps_json, updated_at) VALUES (?, ?, ?)');
    for (const [bizType, steps] of Object.entries(DEFAULT_CONFIRM_STEPS) as Array<[ConfirmBizType, unknown]>) cfg.run(bizType, JSON.stringify(steps), new Date().toISOString());
    // 兼容迁移：旧库 confirm_flow_configs 中的 OPS_LEAD 转为直接指定人员（USERS）
    const legacyLeadId = Number((db.prepare(`SELECT value FROM system_settings WHERE key = 'ops_lead_user_id'`).get() as any)?.value || 0);
    const activeLead = legacyLeadId > 0 && Boolean(db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(legacyLeadId));
    for (const row of db.prepare('SELECT biz_type, steps_json FROM confirm_flow_configs').all() as Array<{ biz_type: string; steps_json: string }>) {
      if (!row.steps_json.includes('OPS_LEAD')) continue;
      try {
        const parsed = JSON.parse(row.steps_json) as any[];
        const migrated = parsed.map((s) =>
          s.handler_type === 'OPS_LEAD'
            ? { ...s, handler_type: 'USERS', handler_user_ids: activeLead ? [legacyLeadId] : [], enabled: activeLead ? s.enabled : false }
            : s
        );
        db.prepare('UPDATE confirm_flow_configs SET steps_json = ? WHERE biz_type = ?').run(JSON.stringify(migrated), row.biz_type);
      } catch {
        // ignore invalid json
      }
    }

    db.prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('arrival_inspection', '0')`).run();

    const insType = db.prepare('INSERT OR IGNORE INTO enum_types (code, name) VALUES (?, ?)');
    const insItem = db.prepare('INSERT OR IGNORE INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)');
    insType.run('STOCK_MOVEMENT_TYPE', '出入库类型');
    for (const [code, label] of Object.entries(STOCK_MOVEMENT_TYPES)) insItem.run('STOCK_MOVEMENT_TYPE', code, label, code.endsWith('_OUT') || code.includes('LOSS') ? 'warning' : 'info');
    insType.run('DEVICE_STATUS', '设备状态');
    insItem.run('DEVICE_STATUS', 'ISSUED', '已领用', 'neutral');
    insItem.run('DEVICE_STATUS', 'LOST', '盘亏', 'danger');
  })();
}
