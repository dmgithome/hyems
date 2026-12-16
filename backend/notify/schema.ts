// --------------------------------------------
// 通知中心与手机端（S4）建表：提醒规则、消息、投递、个人设置、幂等、公开报修限流
// --------------------------------------------
import type Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { REMINDER_RULE_SEEDS } from '../../shared/domain/notify';

const addColumn = (db: Database.Database, table: string, column: string, ddl: string) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run();
};

export function initNotifySchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminder_rules (
      code TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      source TEXT NOT NULL,
      event_type TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      params_json TEXT NOT NULL DEFAULT '{}',
      receivers_json TEXT NOT NULL,
      must_reach INTEGER NOT NULL DEFAULT 0,
      sms_receipt INTEGER NOT NULL DEFAULT 0,
      updated_by INTEGER, updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      rule_code TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      biz_type TEXT, biz_id INTEGER, biz_no TEXT,
      link_path TEXT NOT NULL,
      urgent INTEGER NOT NULL DEFAULT 0,
      dedupe_key TEXT,
      event_id INTEGER,
      -- 免打扰时段内产生、未推送，并入次日早报
      held_by_quiet INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      read_at TEXT,
      UNIQUE (user_id, dedupe_key)
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id DESC);

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      merge_key TEXT,
      notification_ids TEXT NOT NULL,
      must_reach INTEGER NOT NULL DEFAULT 0,
      -- 发给非用户（扫码报修人）时的手机号
      target TEXT,
      -- 不对应消息的直接文案（报修短信回执）
      title TEXT, content TEXT,
      status TEXT NOT NULL,
      send_after TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, provider_msg_id TEXT,
      sent_at TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deliveries_due ON notification_deliveries(status, send_after);
    CREATE INDEX IF NOT EXISTS idx_deliveries_merge ON notification_deliveries(merge_key, status);

    CREATE TABLE IF NOT EXISTS user_notify_prefs (
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      wechat INTEGER NOT NULL DEFAULT 1,
      sms INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, category)
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      request_id TEXT PRIMARY KEY,
      user_id INTEGER, route TEXT NOT NULL,
      status_code INTEGER NOT NULL, response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS public_report_limits (
      phone TEXT NOT NULL, window_start TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (phone, window_start)
    );
  `);
  addColumn(db, 'domain_events', 'processed_at', 'TEXT');

  // 扩展现有表
  addColumn(db, 'users', 'quiet_start', "TEXT DEFAULT '20:00'");
  addColumn(db, 'users', 'quiet_end', "TEXT DEFAULT '08:00'");
  addColumn(db, 'users', 'wx_bound_at', 'TEXT');
  addColumn(db, 'repair_tickets', 'source', "TEXT DEFAULT 'PC'");
  addColumn(db, 'repair_tickets', 'reporter_name', 'TEXT');
  addColumn(db, 'repair_tickets', 'reporter_phone', 'TEXT');
  addColumn(db, 'repair_tickets', 'symptom', 'TEXT');
  addColumn(db, 'repair_tickets', 'reported_at', 'TEXT');
  addColumn(db, 'repair_tickets', 'accepted_at', 'TEXT');
  addColumn(db, 'repair_tickets', 'completed_at', 'TEXT');
  addColumn(db, 'repair_tickets', 'reopen_count', 'INTEGER DEFAULT 0');
  addColumn(db, 'repair_tickets', 'technician_id', 'INTEGER');
  addColumn(db, 'repair_tickets', 'created_by_id', 'INTEGER');
  addColumn(db, 'devices', 'qr_printed_at', 'TEXT');

  // 提醒规则种子（已有的保留管理员调整）
  const ins = db.prepare(`
    INSERT OR IGNORE INTO reminder_rules (code, category, name, source, event_type, enabled, params_json, receivers_json, must_reach, sms_receipt)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);
  db.transaction(() => {
    for (const r of REMINDER_RULE_SEEDS) {
      ins.run(r.code, r.category, r.name, r.source, r.event_type, JSON.stringify(r.params), JSON.stringify(r.receivers), r.must_reach ? 1 : 0, r.sms_receipt ? 1 : 0);
    }
    // 规则名称、事件类型随版本更新
    const upd = db.prepare('UPDATE reminder_rules SET name = ?, event_type = ?, category = ?, source = ? WHERE code = ?');
    for (const r of REMINDER_RULE_SEEDS) upd.run(r.name, r.event_type, r.category, r.source, r.code);
  })();

  // 系统设置：售后电话、设备码密钥（未配置 EMS_QR_SECRET 时生成并保存，已打印的标签保持有效）
  const setting = db.prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)`);
  setting.run('after_sales_phone', '');
  setting.run('qr_secret', randomBytes(24).toString('hex'));

  // 兼容迁移：移除旧版隐藏单点 ops_lead_user_id，将其平滑转为 OPS_MANAGER 角色与 SITE_MANAGERS 提醒对象
  const legacyOpsLead = Number((db.prepare(`SELECT value FROM system_settings WHERE key = 'ops_lead_user_id'`).get() as any)?.value || 0);
  if (legacyOpsLead > 0 && db.prepare(`SELECT 1 FROM users WHERE id = ?`).get(legacyOpsLead)) {
    const hasSiteManage = db.prepare(`
      SELECT 1 FROM user_roles ur LEFT JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE ur.user_id = ? AND (ur.role_code = 'ADMIN' OR rp.permission_code = 'site.manage') LIMIT 1
    `).get(legacyOpsLead);
    if (!hasSiteManage && db.prepare(`SELECT 1 FROM roles WHERE code = 'OPS_MANAGER'`).get()) {
      db.prepare(`INSERT OR IGNORE INTO user_roles (user_id, role_code) VALUES (?, 'OPS_MANAGER')`).run(legacyOpsLead);
    }
  }
  for (const row of db.prepare(`SELECT code, receivers_json FROM reminder_rules WHERE receivers_json LIKE '%OPS_LEAD%'`).all() as Array<{ code: string; receivers_json: string }>) {
    try {
      const next = (JSON.parse(row.receivers_json) as unknown[]).map((item) => (item === 'OPS_LEAD' ? 'SITE_MANAGERS' : item));
      db.prepare('UPDATE reminder_rules SET receivers_json = ? WHERE code = ?').run(JSON.stringify(next), row.code);
    } catch {
      // ignore
    }
  }
  db.prepare(`DELETE FROM system_settings WHERE key = 'ops_lead_user_id'`).run();
}
