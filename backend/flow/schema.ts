// --------------------------------------------
// 合同流程（S2）表结构与种子
// --------------------------------------------
import type Database from 'better-sqlite3';
import type { FlowStepConfig } from '../../shared/domain/contractFlow';
import { CHINA_HOLIDAY_YEARS, chinaHolidaysForYear } from '../../shared/domain/chinaHolidays';
import { DEFAULT_WORK_CALENDAR } from '../../shared/domain/workCalendar';

const addColumn = (db: Database.Database, table: string, column: string, type: string) => {
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch {
    // 已存在
  }
};

export function initFlowSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contract_flow_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      handler_type TEXT NOT NULL,
      handler_user_ids TEXT NOT NULL DEFAULT '[]',
      pass_mode TEXT NOT NULL DEFAULT 'ANY',
      time_limit REAL,
      time_unit TEXT,
      due_date_field TEXT,
      overdue_action TEXT NOT NULL DEFAULT 'REMIND',
      forward_to_type TEXT,
      forward_to_user_id INTEGER,
      forward_after_work_hours REAL,
      required_attachment_kind TEXT,
      auto_condition TEXT,
      auto_condition_param TEXT,
      hint TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_by INTEGER, updated_at TEXT,
      UNIQUE (contract_type, seq)
    );

    CREATE TABLE IF NOT EXISTS contract_flow_settings (
      contract_type TEXT PRIMARY KEY,
      change_step_seqs TEXT NOT NULL DEFAULT '"ALL"',
      stuck_returned_work_hours REAL NOT NULL DEFAULT 15,
      updated_by INTEGER, updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS contract_flows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
      round_no INTEGER NOT NULL DEFAULT 1,
      steps_snapshot_json TEXT NOT NULL,
      status TEXT NOT NULL,
      phase TEXT NOT NULL,
      current_seq INTEGER,
      resume_seq INTEGER,
      key_hash TEXT,
      urgent INTEGER NOT NULL DEFAULT 0,
      submitter_id INTEGER NOT NULL,
      submitted_at TEXT NOT NULL,
      returned_at TEXT,
      stuck_notified_at TEXT,
      finished_at TEXT,
      UNIQUE (contract_type, contract_id)
    );

    CREATE TABLE IF NOT EXISTS contract_flow_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id INTEGER NOT NULL REFERENCES contract_flows(id),
      contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
      round_no INTEGER NOT NULL,
      step_seq INTEGER NOT NULL, step_name TEXT NOT NULL, step_kind TEXT NOT NULL,
      -- NORMAL 流程环节；RESUBMIT 办理环节退回负责人后的“重新提交本环节”；CHANGE 变更 / 终止单审批；REVOKE_CONFIRM 撤销审核确认
      task_type TEXT NOT NULL DEFAULT 'NORMAL',
      -- 同一环节每次到达为一批（退回重走、自动环节重开都会生成新批次），环节状态看最新一批
      batch INTEGER NOT NULL DEFAULT 1,
      change_request_id INTEGER,
      handler_id INTEGER NOT NULL,
      principal_id INTEGER,
      status TEXT NOT NULL,
      arrived_at TEXT NOT NULL, warn_at TEXT, due_at TEXT,
      done_at TEXT, done_by INTEGER,
      comment TEXT,
      evidence_doc_no TEXT,
      offline_approver TEXT, offline_date TEXT,
      from_task_id INTEGER,
      reopen_count INTEGER NOT NULL DEFAULT 0,
      warned_at TEXT, overdue_notified_at TEXT, forwarded_at TEXT,
      urge_count INTEGER NOT NULL DEFAULT 0, last_urged_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_flow_tasks_handler ON contract_flow_tasks(handler_id, status);
    CREATE INDEX IF NOT EXISTS idx_flow_tasks_contract ON contract_flow_tasks(contract_type, contract_id, round_no, step_seq);
    CREATE INDEX IF NOT EXISTS idx_flow_tasks_due ON contract_flow_tasks(status, due_at);

    CREATE TABLE IF NOT EXISTS contract_flow_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id INTEGER NOT NULL, task_id INTEGER,
      action TEXT NOT NULL,
      operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',
      comment TEXT, payload_json TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_flow_logs ON contract_flow_logs(flow_id, id);

    CREATE TABLE IF NOT EXISTS contract_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      change_no TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
      base_version_no INTEGER NOT NULL,
      patch_json TEXT, lines_json TEXT, terms_json TEXT,
      diff_json TEXT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,
      apply_error TEXT,
      steps_snapshot_json TEXT NOT NULL,
      current_seq INTEGER,
      applied_version_no INTEGER, applied_at TEXT,
      created_by_id INTEGER NOT NULL, created_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_change_requests ON contract_change_requests(contract_type, contract_id, status);

    CREATE TABLE IF NOT EXISTS contract_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
      content TEXT NOT NULL, next_action_at TEXT,
      owner_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      reminded_at TEXT, done_at TEXT,
      created_by INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_followups_contract ON contract_followups(contract_type, contract_id);

    CREATE TABLE IF NOT EXISTS work_calendar_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      segments_json TEXT NOT NULL,
      default_workdays TEXT NOT NULL,
      updated_by INTEGER, updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS work_calendar_days (
      date TEXT PRIMARY KEY, is_workday INTEGER NOT NULL, remark TEXT
    );
    CREATE TABLE IF NOT EXISTS work_calendar_seeded_years (
      year INTEGER PRIMARY KEY, seeded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS domain_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      biz_type TEXT, biz_id INTEGER,
      receiver_ids TEXT NOT NULL,
      urgent INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL, processed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_pending ON domain_events(processed_at, id);

    -- 附件（S3 规格的通用附件表；S2 先用于线下签字页与环节必传附件）
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      file_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
      sha256 TEXT NOT NULL, storage_path TEXT NOT NULL,
      remark TEXT,
      uploaded_by INTEGER NOT NULL, uploaded_at TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'PC',
      deleted_at TEXT, deleted_by INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id, kind);
  `);

  for (const table of ['purchase_contracts', 'sales_contracts']) {
    addColumn(db, table, 'flow_id', 'INTEGER');
    addColumn(db, table, 'current_version_no', 'INTEGER');
    addColumn(db, table, 'last_changed_at', 'TEXT');
  }
  addColumn(db, 'purchase_contracts', 'delivery_deadline', 'TEXT');
  addColumn(db, 'contract_versions', 'change_request_id', 'INTEGER');

  db.prepare(`INSERT OR IGNORE INTO work_calendar_settings (id, segments_json, default_workdays) VALUES (1, ?, ?)`).run(
    JSON.stringify(DEFAULT_WORK_CALENDAR.segments),
    JSON.stringify(DEFAULT_WORK_CALENDAR.workdays)
  );
  seedStatutoryHolidays(db);
  seedSampleFlows(db);
}

/** 幂等预置中国法定节假日与调休上班日：每个年份仅自动写入一次，不覆盖管理员手工修改或删除的记录 */
function seedStatutoryHolidays(db: Database.Database) {
  const checkYear = db.prepare('SELECT 1 FROM work_calendar_seeded_years WHERE year = ?');
  const markYear = db.prepare('INSERT INTO work_calendar_seeded_years (year, seeded_at) VALUES (?, ?)');
  const insDay = db.prepare('INSERT OR IGNORE INTO work_calendar_days (date, is_workday, remark) VALUES (?, ?, ?)');
  const now = new Date().toISOString();

  db.transaction(() => {
    for (const year of CHINA_HOLIDAY_YEARS) {
      if (checkYear.get(year)) continue;
      for (const item of chinaHolidaysForYear(year)) {
        insDay.run(item.date, item.is_workday ? 1 : 0, item.remark);
      }
      markYear.run(year, now);
    }
  })();
}

type SeedStep = Partial<FlowStepConfig> & Pick<FlowStepConfig, 'name' | 'kind' | 'handler_type'>;

const approve = (name: string, handler_type: FlowStepConfig['handler_type'], extra: Partial<FlowStepConfig> = {}): SeedStep => ({
  name, kind: 'APPROVE', handler_type, time_limit: 1, time_unit: 'WORK_DAY', ...extra,
});
const handle = (name: string, handler_type: FlowStepConfig['handler_type'], extra: Partial<FlowStepConfig> = {}): SeedStep => ({
  name, kind: 'HANDLE', handler_type, ...extra,
});
const auto = (name: string, auto_condition: string, handler_type: FlowStepConfig['handler_type'], extra: Partial<FlowStepConfig> = {}): SeedStep => ({
  name, kind: 'AUTO', handler_type, auto_condition, ...extra,
});

/** 示例流程（需求 18）：指定人员留空，管理员填好后才能提交 */
export const SAMPLE_FLOWS: Record<'PURCHASE' | 'SALES', SeedStep[]> = {
  PURCHASE: [
    approve('部门负责人审批', 'SUBMITTER_MANAGER', { overdue_action: 'FORWARD', forward_to_type: 'HANDLER_MANAGER', forward_after_work_hours: 7.5 }),
    approve('财务审核', 'USERS'),
    approve('总经理审批', 'USERS'),
    handle('用印', 'USERS', { time_limit: 4, time_unit: 'WORK_HOUR', hint: '盖章后上传我方盖章版' }),
    handle('寄出并跟进供应商签回', 'OWNER', { time_limit: 5, time_unit: 'WORK_DAY', hint: '供应商盖章版收回后点完成' }),
    auto('全部入库', 'INBOUND_ALL', 'USERS', { time_unit: 'CONTRACT_DATE', due_date_field: 'delivery_deadline' }),
    auto('收票', 'INVOICE_ALL', 'USERS', { time_limit: 10, time_unit: 'WORK_DAY' }),
    auto('付款（质保金除外）', 'PAID_RATIO', 'OWNER', { auto_condition_param: '95' }),
    auto('质保期', 'DATE_REACHED', 'OWNER', { auto_condition_param: 'warranty_end_date' }),
    auto('质保金支付', 'PAID_RATIO', 'USERS', { auto_condition_param: '100', time_limit: 30, time_unit: 'NATURAL_DAY' }),
    handle('归档', 'OWNER', { time_limit: 5, time_unit: 'WORK_DAY' }),
  ],
  SALES: [
    approve('部门负责人审批', 'SUBMITTER_MANAGER', { overdue_action: 'FORWARD', forward_to_type: 'HANDLER_MANAGER', forward_after_work_hours: 7.5 }),
    approve('财务审核', 'USERS'),
    approve('总经理审批', 'USERS'),
    handle('用印', 'USERS', { time_limit: 4, time_unit: 'WORK_HOUR', hint: '盖章后上传我方盖章版' }),
    handle('寄出并跟进客户签回', 'OWNER', { time_limit: 5, time_unit: 'WORK_DAY', hint: '客户盖章版收回后点完成' }),
    auto('全部出库', 'OUTBOUND_ALL', 'USERS', { time_unit: 'CONTRACT_DATE', due_date_field: 'delivery_deadline' }),
    handle('客户签收', 'OWNER', { time_limit: 5, time_unit: 'WORK_DAY', required_attachment_kind: 'SIGNOFF', hint: '上传客户签收单后点完成' }),
    handle('安装验收', 'OWNER', { time_limit: 10, time_unit: 'WORK_DAY', required_attachment_kind: 'ACCEPTANCE', hint: '上传验收单后点完成' }),
    auto('开票', 'INVOICE_ALL', 'USERS', { time_limit: 10, time_unit: 'WORK_DAY' }),
    auto('回款', 'RECEIVED_RATIO', 'OWNER', { auto_condition_param: '95' }),
    auto('质保期', 'DATE_REACHED', 'OWNER', { auto_condition_param: 'warranty_end_date' }),
    auto('质保金收回', 'RECEIVED_RATIO', 'OWNER', { auto_condition_param: '100', time_limit: 30, time_unit: 'NATURAL_DAY' }),
    handle('归档', 'OWNER', { time_limit: 5, time_unit: 'WORK_DAY' }),
  ],
};

function seedSampleFlows(db: Database.Database) {
  const insStep = db.prepare(`
    INSERT INTO contract_flow_steps (
      contract_type, seq, name, kind, handler_type, handler_user_ids, pass_mode, time_limit, time_unit, due_date_field,
      overdue_action, forward_to_type, forward_to_user_id, forward_after_work_hours, required_attachment_kind,
      auto_condition, auto_condition_param, hint, enabled
    ) VALUES (?, ?, ?, ?, ?, '[]', 'ANY', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1)
  `);
  db.transaction(() => {
    for (const type of ['PURCHASE', 'SALES'] as const) {
      db.prepare('INSERT OR IGNORE INTO contract_flow_settings (contract_type) VALUES (?)').run(type);
      const count = (db.prepare('SELECT COUNT(*) AS c FROM contract_flow_steps WHERE contract_type = ?').get(type) as any).c;
      if (count > 0) continue;
      SAMPLE_FLOWS[type].forEach((s, i) => {
        insStep.run(
          type, i + 1, s.name, s.kind, s.handler_type, s.time_limit ?? null, s.time_unit ?? null, s.due_date_field ?? null,
          s.overdue_action ?? 'REMIND', s.forward_to_type ?? null, s.forward_after_work_hours ?? null,
          s.required_attachment_kind ?? null, s.auto_condition ?? null, s.auto_condition_param ?? null, s.hint ?? null
        );
      });
    }
  })();
}
