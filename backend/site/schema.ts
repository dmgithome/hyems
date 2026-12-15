// --------------------------------------------
// 现场运维（S6）表结构与初始化
// 运维档案、安装位置、安装验收、检查项与计划、巡查养护记录、院方确认、异常跟踪、
// 维修分级 / 时限 / 日志 / 送修单、培训考核、SPD 核查、运维月报
// --------------------------------------------
import type Database from 'better-sqlite3';
import { ACCEPTANCE_TEST_SEEDS, CHECK_ITEM_SEEDS, EXAM_ITEM_SEEDS, LEVEL_RULE_SEEDS, PLAN_RULE_SEEDS, QUIZ_QUESTION_SEEDS, SOP_GUIDE_SEEDS } from '../../shared/domain/siteSeeds';
import { DEFAULT_INSPECTION_CONFIRM_MODE, DEVICE_CATEGORY_LABELS } from '../../shared/domain/siteOps';
import { DEFAULT_SLA } from '../../shared/domain/repairSla';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch {
    // 已存在
  }
};

export function initSiteSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_profiles (
      terminal_customer_id INTEGER PRIMARY KEY,
      hospital_owner_name TEXT, hospital_owner_phone TEXT,
      site_staff_ids TEXT NOT NULL DEFAULT '[]',
      engineer_id INTEGER, dispatcher_id INTEGER,
      service_phone TEXT,
      sales_scale TEXT,
      managed_scopes TEXT NOT NULL DEFAULT '[]',
      responsibility_attachment_id INTEGER,
      self_check_attachment_id INTEGER, self_check_year INTEGER,
      incomplete_notified_at TEXT,
      updated_by INTEGER, updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS site_locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER NOT NULL,
      campus TEXT, building_floor TEXT,
      dept_name TEXT NOT NULL,
      dept_type TEXT NOT NULL,
      spot TEXT, contact_name TEXT, contact_phone TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE INDEX IF NOT EXISTS idx_site_locations ON site_locations(terminal_customer_id);

    CREATE TABLE IF NOT EXISTS acceptances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      acceptance_no TEXT NOT NULL UNIQUE,
      sales_contract_id INTEGER NOT NULL, terminal_customer_id INTEGER NOT NULL,
      lead_engineer_id INTEGER NOT NULL,
      round_no INTEGER NOT NULL DEFAULT 1,
      tests_json TEXT NOT NULL,
      open_items_json TEXT NOT NULL DEFAULT '[]',
      training_id INTEGER,
      conclusion TEXT,
      hospital_acceptor TEXT,
      status TEXT NOT NULL,
      trial_at TEXT, accepted_at TEXT, revoked_at TEXT, revoke_reason TEXT,
      created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS acceptance_devices (
      acceptance_id INTEGER NOT NULL, device_id INTEGER NOT NULL,
      site_location_id INTEGER NOT NULL,
      result TEXT NOT NULL DEFAULT 'PASS',
      PRIMARY KEY (acceptance_id, device_id)
    );
    CREATE TABLE IF NOT EXISTS acceptance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      acceptance_id INTEGER NOT NULL, action TEXT NOT NULL,
      operator_id INTEGER, operator TEXT, comment TEXT, created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS check_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_category TEXT NOT NULL,
      kind TEXT NOT NULL,
      seq INTEGER NOT NULL, item_group TEXT, name TEXT NOT NULL, standard TEXT,
      abnormal_guide TEXT, evidence_hint TEXT,
      code TEXT,
      is_key INTEGER NOT NULL DEFAULT 0,
      result_type TEXT NOT NULL DEFAULT 'OK_NG',
      unit TEXT, range_min REAL, range_max REAL, basis TEXT,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_check_items ON check_items(device_category, kind, enabled);

    CREATE TABLE IF NOT EXISTS sop_guides (
      device_category TEXT NOT NULL,
      kind TEXT NOT NULL,
      sop_code TEXT NOT NULL,
      title TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT 'V1.0',
      prep_notes TEXT,
      steps_json TEXT NOT NULL DEFAULT '[]',
      attachment_id INTEGER,
      updated_by INTEGER,
      updated_at TEXT,
      PRIMARY KEY (device_category, kind)
    );

    CREATE TABLE IF NOT EXISTS plan_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_category TEXT NOT NULL,
      kind TEXT NOT NULL,
      frequency TEXT NOT NULL,
      generate_rule TEXT NOT NULL,
      due_rule TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE (device_category, kind)
    );

    CREATE TABLE IF NOT EXISTS maintenance_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_no TEXT NOT NULL UNIQUE,
      device_id INTEGER NOT NULL, terminal_customer_id INTEGER,
      kind TEXT NOT NULL, period TEXT NOT NULL,
      plan_date TEXT NOT NULL, due_date TEXT NOT NULL,
      engineer_id INTEGER,
      status TEXT NOT NULL DEFAULT 'PENDING',
      record_id INTEGER, cancel_reason TEXT, adjust_reason TEXT,
      warned_at TEXT, overdue_notified_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (device_id, kind, period)
    );
    CREATE INDEX IF NOT EXISTS idx_plans_engineer ON maintenance_plans(engineer_id, status, due_date);

    CREATE TABLE IF NOT EXISTS inspection_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_no TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL, plan_id INTEGER, device_id INTEGER NOT NULL,
      terminal_customer_id INTEGER,
      engineer_id INTEGER NOT NULL,
      started_at TEXT NOT NULL, geo TEXT, submitted_at TEXT,
      outcome TEXT,
      items_snapshot_json TEXT NOT NULL,
      ref_tool_name TEXT, ref_tool_no TEXT, ref_tool_cert_no TEXT, ref_tool_cert_expire TEXT,
      note TEXT, photo_ids TEXT,
      status TEXT NOT NULL,
      corrects_record_id INTEGER, correct_reason TEXT, void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_records_device ON inspection_records(device_id, kind, status);
    CREATE TABLE IF NOT EXISTS inspection_results (
      record_id INTEGER NOT NULL, check_item_id INTEGER NOT NULL,
      result TEXT NOT NULL DEFAULT 'OK',
      value REAL, text_value TEXT,
      description TEXT, action TEXT, photo_ids TEXT,
      transfer_to TEXT NOT NULL DEFAULT 'NONE',
      transfer_ref_id INTEGER,
      PRIMARY KEY (record_id, check_item_id)
    );

    CREATE TABLE IF NOT EXISTS site_confirmations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL,
      mode TEXT NOT NULL,
      phone TEXT, token_hash TEXT UNIQUE, expires_at TEXT,
      status TEXT NOT NULL,
      signer_name TEXT, signature_attachment_id INTEGER,
      objection TEXT, sent_at TEXT, resent_at TEXT, reminded_at TEXT, confirmed_at TEXT,
      closed_note TEXT, created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_site_confirm_biz ON site_confirmations(biz_type, biz_id);

    CREATE TABLE IF NOT EXISTS site_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_no TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL, source_ref TEXT,
      device_id INTEGER, terminal_customer_id INTEGER,
      severity TEXT NOT NULL, description TEXT NOT NULL, workaround TEXT,
      owner_id INTEGER NOT NULL, due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      verify_result TEXT, verify_photo_ids TEXT, closed_at TEXT, closed_by INTEGER,
      repair_ticket_id INTEGER, adjust_reason TEXT,
      reminded_on TEXT, lead_notified_at TEXT,
      created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS site_issue_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_id INTEGER NOT NULL, action TEXT NOT NULL,
      operator_id INTEGER, operator TEXT, comment TEXT, created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS repair_level_rules (
      device_category TEXT NOT NULL, symptom TEXT NOT NULL, level INTEGER NOT NULL,
      PRIMARY KEY (device_category, symptom)
    );
    CREATE TABLE IF NOT EXISTS repair_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL, action TEXT NOT NULL,
      operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',
      comment TEXT, payload_json TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_repair_logs ON repair_logs(ticket_id);
    CREATE TABLE IF NOT EXISTS repair_outs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      out_no TEXT NOT NULL UNIQUE,
      ticket_id INTEGER, device_id INTEGER, part_product_id INTEGER, part_sn TEXT,
      supplier_id INTEGER NOT NULL, in_supplier_warranty INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT, waybill TEXT, eta TEXT, returned_at TEXT,
      result TEXT, fee REAL, status TEXT NOT NULL,
      overdue_notified_on TEXT,
      created_by INTEGER, created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trainings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      training_no TEXT NOT NULL UNIQUE,
      terminal_customer_id INTEGER NOT NULL, dept_name TEXT,
      device_categories TEXT NOT NULL DEFAULT '[]', topic TEXT NOT NULL,
      trainer_id INTEGER NOT NULL, start_at TEXT NOT NULL, minutes INTEGER NOT NULL,
      place TEXT, material_version TEXT,
      signin_token TEXT NOT NULL UNIQUE, photo_ids TEXT NOT NULL DEFAULT '[]',
      created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS training_attendees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      training_id INTEGER NOT NULL,
      name TEXT NOT NULL, dept_name TEXT NOT NULL, post TEXT, phone TEXT NOT NULL,
      is_new INTEGER NOT NULL DEFAULT 0,
      signed_at TEXT NOT NULL, source TEXT NOT NULL,
      void_reason TEXT, voided_at TEXT,
      exam_total REAL, exam_passed INTEGER, exam_at TEXT, examiner_id INTEGER, exam_round INTEGER NOT NULL DEFAULT 0,
      retest_due TEXT, retest_reminded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_attendees ON training_attendees(training_id);
    CREATE TABLE IF NOT EXISTS exam_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendee_id INTEGER NOT NULL, exam_round INTEGER NOT NULL DEFAULT 1, item_code TEXT NOT NULL,
      score REAL NOT NULL, corrects_score_id INTEGER, correct_reason TEXT,
      created_by INTEGER, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS new_staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER NOT NULL, name TEXT NOT NULL, dept_name TEXT, phone TEXT,
      registered_by INTEGER, registered_at TEXT NOT NULL, passed_attendee_id INTEGER, reminded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS spd_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_customer_id INTEGER NOT NULL, month TEXT NOT NULL,
      daily_diff_total INTEGER, daily_diff_same_day INTEGER,
      monthly_reconciled INTEGER, monthly_attachment_id INTEGER,
      push_expiry INTEGER, push_expiry_attachment_id INTEGER,
      push_low_stock INTEGER, push_low_stock_attachment_id INTEGER,
      push_offline INTEGER, push_offline_attachment_id INTEGER,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      checker_id INTEGER, submitted_at TEXT, created_at TEXT NOT NULL,
      UNIQUE (terminal_customer_id, month)
    );

    CREATE TABLE IF NOT EXISTS monthly_reports (
      month TEXT PRIMARY KEY,
      metrics_json TEXT NOT NULL, works_json TEXT NOT NULL, plan_json TEXT, notes TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      generated_at TEXT NOT NULL, updated_by INTEGER, updated_at TEXT, finalized_by INTEGER, finalized_at TEXT
    );
  `);

  // 扩展现有表
  addColumn(db, 'products', 'device_category', 'TEXT');
  for (const [col, type] of [
    ['site_location_id', 'INTEGER'], ['operation_status', 'TEXT'], ['commissioned_at', 'TEXT'],
    ['suspended_at', 'TEXT'], ['expected_resume_at', 'TEXT'], ['suspend_reason', 'TEXT'], ['suspend_notified_at', 'TEXT'],
    ['special_check_required', 'INTEGER NOT NULL DEFAULT 0'], ['trial_started_at', 'TEXT'],
  ] as const) addColumn(db, 'devices', col, type);
  for (const [col, type] of [
    ['repair_mode', "TEXT DEFAULT 'DEPOT'"], ['level', 'INTEGER'], ['level_reason', 'TEXT'],
    ['responded_at', 'TEXT'], ['judgement', 'TEXT'], ['workaround', 'TEXT'], ['need_onsite', 'INTEGER'], ['onsite_at', 'TEXT'],
    ['hold_reason', 'TEXT'], ['hold_started_at', 'TEXT'], ['hold_minutes', 'INTEGER NOT NULL DEFAULT 0'],
    ['recovered_at', 'TEXT'], ['cause_code', 'TEXT'], ['measure', 'TEXT'], ['recover_photo_ids', 'TEXT'],
    ['closed_at', 'TEXT'], ['close_mode', 'TEXT'], ['escalation_level', 'INTEGER NOT NULL DEFAULT 0'], ['cancel_reason', 'TEXT'],
    ['depot_pickup_at', 'TEXT'], ['depot_destination', 'TEXT'], ['depot_prev_status', 'TEXT'], ['depot_prev_warehouse_id', 'INTEGER'],
    ['depot_prev_location', 'TEXT'], ['depot_scrap_order_id', 'INTEGER'],
    ['response_warned_at', 'TEXT'], ['onsite_warned_at', 'TEXT'], ['onsite_overdue_at', 'TEXT'], ['hold_alerted_at', 'TEXT'],
    ['site_issue_id', 'INTEGER'],
  ] as const) addColumn(db, 'repair_tickets', col, type);
  addColumn(db, 'asset_checks', 'source_ref', 'TEXT');
  // WP2：一键批量完成的记录标记；院方确认按批（同一批记录共用一次签名或一条短信，短信 token 只存在批内一行）
  addColumn(db, 'inspection_records', 'entry_mode', 'TEXT');
  addColumn(db, 'site_confirmations', 'batch_no', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_site_confirm_batch ON site_confirmations(batch_no)');

  // SOP 与现场留痕、培训随堂考核与附件留痕扩展
  addColumn(db, 'check_items', 'abnormal_guide', 'TEXT');
  addColumn(db, 'check_items', 'evidence_hint', 'TEXT');
  addColumn(db, 'inspection_records', 'sop_snapshot_json', 'TEXT');
  addColumn(db, 'trainings', 'attachment_ids', "TEXT NOT NULL DEFAULT '[]'");
  addColumn(db, 'trainings', 'quiz_enabled', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'trainings', 'quiz_questions_json', 'TEXT');
  addColumn(db, 'training_attendees', 'exam_mode', 'TEXT');
  addColumn(db, 'training_attendees', 'exam_note', 'TEXT');
  addColumn(db, 'training_attendees', 'exam_photo_ids', "TEXT NOT NULL DEFAULT '[]'");
  addColumn(db, 'training_attendees', 'quiz_answers_json', 'TEXT');

  seedSite(db);
}

export function insertSeedCheckItems(db: Database.Database, filter?: { device_category: string; kind: string }) {
  const ins = db.prepare(`
    INSERT INTO check_items (device_category, kind, seq, item_group, name, standard, abnormal_guide, evidence_hint, code, is_key, result_type, unit, range_min, range_max, basis)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const [kind, byCat] of Object.entries(CHECK_ITEM_SEEDS)) {
    if (filter && filter.kind !== kind) continue;
    for (const [cat, items] of Object.entries(byCat ?? {})) {
      if (filter && filter.device_category !== cat) continue;
      (items ?? []).forEach((it, i) =>
        ins.run(
          cat, kind, i + 1, it.group, it.name, it.standard ?? null, it.abnormal_guide ?? null, it.evidence_hint ?? null,
          it.code ?? null, it.is_key ? 1 : 0, it.result_type ?? 'OK_NG', it.unit ?? null, it.range_min ?? null, it.range_max ?? null, it.basis,
        ),
      );
    }
  }
}

/** 首次启动写入示例配置（幂等；旧版未发生过巡查且从未改过标准的 370 条冗长预置项自动升级为精简 SOP 版） */
export function seedSite(db: Database.Database) {
  db.transaction(() => {
    const itemCount = Number((db.prepare('SELECT COUNT(*) AS n FROM check_items').get() as any)?.n ?? 0);
    const hasRecords = Boolean(db.prepare('SELECT 1 FROM inspection_records LIMIT 1').get());
    const hasCustomStandard = Boolean(db.prepare(`SELECT 1 FROM check_items WHERE standard IS NOT NULL AND TRIM(standard) <> '' LIMIT 1`).get());
    if (itemCount === 0) {
      insertSeedCheckItems(db);
    } else if (!hasRecords && !hasCustomStandard && itemCount >= 300) {
      db.prepare('DELETE FROM check_items').run();
      insertSeedCheckItems(db);
    }
    const sopStmt = db.prepare(`
      INSERT OR IGNORE INTO sop_guides (device_category, kind, sop_code, title, version, prep_notes, steps_json, attachment_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const g of SOP_GUIDE_SEEDS) {
      sopStmt.run(g.device_category, g.kind, g.sop_code, g.title, g.version, g.prep_notes, JSON.stringify(g.steps), g.attachment_id);
    }
    const rule = db.prepare('INSERT OR IGNORE INTO plan_rules (device_category, kind, frequency, generate_rule, due_rule) VALUES (?, ?, ?, ?, ?)');
    for (const r of PLAN_RULE_SEEDS) rule.run(r.device_category, r.kind, r.frequency, r.generate_rule, r.due_rule);
    const level = db.prepare('INSERT OR IGNORE INTO repair_level_rules (device_category, symptom, level) VALUES (?, ?, ?)');
    for (const r of LEVEL_RULE_SEEDS) level.run(r.device_category, r.symptom, r.level);
    const setting = db.prepare('INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)');
    setting.run('repair_sla', JSON.stringify(DEFAULT_SLA));
    setting.run('acceptance_tests', JSON.stringify(ACCEPTANCE_TEST_SEEDS));
    setting.run('exam_items', JSON.stringify(EXAM_ITEM_SEEDS));
    setting.run('quiz_questions', JSON.stringify(QUIZ_QUESTION_SEEDS));
    setting.run('emergency_plan_attachment_id', '');
    setting.run('inspection_confirm_mode', DEFAULT_INSPECTION_CONFIRM_MODE);
    // 巡查养护默认改为不需要院方确认（驻场自己做）：旧版本按旧默认写入、管理员从未改过（updated_at 为空）的 BATCH 改为 NONE；
    // 管理员在“检查项与计划规则”里选过的保持不变
    db.prepare(`UPDATE system_settings SET value = 'NONE' WHERE key = 'inspection_confirm_mode' AND value = 'BATCH' AND updated_at IS NULL`).run();

    const insType = db.prepare('INSERT OR IGNORE INTO enum_types (code, name) VALUES (?, ?)');
    const insItem = db.prepare('INSERT OR IGNORE INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)');
    insType.run('DEVICE_CATEGORY', '设备类别');
    for (const [code, label] of Object.entries(DEVICE_CATEGORY_LABELS)) insItem.run('DEVICE_CATEGORY', code, label, 'info');
    insType.run('REPAIR_STATUS', '维修状态');
    insItem.run('REPAIR_STATUS', 'CANCELLED', '已取消', 'neutral');
    insType.run('STOCK_MOVEMENT_TYPE', '出入库类型');
    insItem.run('STOCK_MOVEMENT_TYPE', 'REPAIR_STOCK_IN', '返厂维修入库', 'info');
  })();
}
