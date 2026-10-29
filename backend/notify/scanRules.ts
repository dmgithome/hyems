// --------------------------------------------
// 每日扫描（S4）：维保、借出、出借合同、押金、维修未接单 / 过久、退货未处理
// 扫描结果写入 domain_events（接收人由提醒规则展开），payload.dedupe_key 保证同一对象同一规则不重复
// 款项到期由 S3 调度产生，流程类由 S2 调度产生，此处不重复
// --------------------------------------------
import type Database from 'better-sqlite3';
import { scanDedupeKey } from '../../shared/domain/notify';
import { localDate } from '../../shared/domain/workCalendar';
import type { NotifyService, RuleRow } from './dispatcher';

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const num = (rule: RuleRow, key: string, fallback: number) => {
  const v = Number(rule.params[key]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

function scanEvent(db: Database.Database, eventType: string, bizType: string, bizId: number, payload: Record<string, unknown>, now: Date) {
  db.prepare(`INSERT INTO domain_events (event_type, biz_type, biz_id, receiver_ids, urgent, payload_json, created_at) VALUES (?, ?, ?, '[]', 0, ?, ?)`)
    .run(eventType, bizType, bizId, JSON.stringify(payload), now.toISOString());
}

/** 已经为该去重键发过消息（扫描重复执行时不再写事件） */
const alreadyNotified = (db: Database.Database, key: string) =>
  Boolean(db.prepare('SELECT 1 FROM notifications WHERE dedupe_key = ? LIMIT 1').get(key)) ||
  Boolean(db.prepare(`SELECT 1 FROM domain_events WHERE processed_at IS NULL AND json_extract(payload_json, '$.dedupe_key') = ? LIMIT 1`).get(key));

/** 维修、退货订单的创建时间（老数据只有日期） */
const startOf = (v: string | null | undefined) => (v ? (v.length <= 10 ? `${v}T00:00:00+08:00` : v) : null);

export function runDailyScan(db: Database.Database, service: NotifyService, now = new Date()) {
  const today = localDate(now.getTime());
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const rules = new Map(service.rules().filter((r) => r.enabled && r.source === 'SCAN').map((r) => [r.code, r]));
  let emitted = 0;
  const emit = (rule: RuleRow, bizType: string, bizId: number, keyDate: string, payload: Record<string, unknown>) => {
    const key = scanDedupeKey(rule.code, bizType, bizId, keyDate);
    if (alreadyNotified(db, key)) return;
    scanEvent(db, rule.event_type!, bizType, bizId, { ...payload, dedupe_key: key }, now);
    emitted++;
  };

  db.transaction(() => {
    // 维保到期：按销售合同汇总；没有销售合同的设备按设备
    const w30 = rules.get('WARRANTY_DUE_30');
    const w7 = rules.get('WARRANTY_DUE_7');
    if (w30 || w7) {
      const near = num(w7 ?? ({ params: {} } as RuleRow), 'days', 7);
      const far = num(w30 ?? ({ params: {} } as RuleRow), 'days', 30);
      const pick = (daysLeft: number) => (daysLeft >= 0 && daysLeft <= near ? w7 : daysLeft > near && daysLeft <= far ? w30 : undefined);
      const contracts = db.prepare(`
        SELECT c.*, (SELECT COUNT(*) FROM devices d WHERE d.sales_contract_id = c.id) AS device_count
        FROM sales_contracts c WHERE c.warranty_end_date IS NOT NULL AND COALESCE(c.audit_status, 'DRAFT') = 'APPROVED'
      `).all() as any[];
      for (const c of contracts) {
        const end = String(c.warranty_end_date).slice(0, 10);
        const left = dayDiff(today, end);
        const rule = pick(left);
        if (!rule || Number(c.device_count) === 0) continue;
        emit(rule, 'SALES_CONTRACT', c.id, end, {
          contract_type: 'SALES', contract_id: c.id, contract_no: c.contract_no, owner_id: c.owner_id ?? c.created_by_id,
          terminal_customer_name: c.terminal_customer_name, warranty_end_date: end, days_left: left, device_count: c.device_count,
        });
      }
      const devices = db.prepare(`SELECT * FROM devices WHERE sales_contract_id IS NULL AND warranty_end_date IS NOT NULL AND status_id NOT IN ('REVERSED', 'SCRAPPED')`).all() as any[];
      for (const d of devices) {
        const end = String(d.warranty_end_date).slice(0, 10);
        const left = dayDiff(today, end);
        const rule = pick(left);
        if (!rule) continue;
        emit(rule, 'DEVICE', d.id, end, { sn: d.serial_number, model_name: d.model_name, terminal_customer_name: d.current_company_name, warranty_end_date: end, days_left: left });
      }
    }

    // 借出：3 天内到期；逾期在逾期首日与每周一提醒
    const loanSoon = rules.get('LOAN_DUE_SOON');
    const loanOver = rules.get('LOAN_OVERDUE');
    if (loanSoon || loanOver) {
      for (const l of db.prepare(`SELECT * FROM loan_orders WHERE status = 'ACTIVE' AND due_date IS NOT NULL`).all() as any[]) {
        const due = String(l.due_date).slice(0, 10);
        const left = dayDiff(today, due);
        const contract = l.loan_contract_id ? (db.prepare('SELECT owner_id, created_by_id FROM loan_contracts WHERE id = ?').get(l.loan_contract_id) as any) : null;
        const payload = { loan_no: l.loan_no, borrower_name: l.borrower_name, due_date: due, owner_id: contract?.owner_id ?? contract?.created_by_id ?? l.owner_id ?? l.created_by_id };
        if (loanSoon && left >= 0 && left <= num(loanSoon, 'days', 3)) emit(loanSoon, 'LOAN', l.id, due, payload);
        if (loanOver && left < 0 && (left === -1 || weekday === 1)) emit(loanOver, 'LOAN', l.id, today, payload);
      }
    }

    // 出借合同 7 天内到期
    const lcDue = rules.get('LOAN_CONTRACT_DUE');
    if (lcDue) {
      for (const c of db.prepare(`SELECT * FROM loan_contracts WHERE status = 'ACTIVE' AND end_date IS NOT NULL`).all() as any[]) {
        const end = String(c.end_date).slice(0, 10);
        const left = dayDiff(today, end);
        if (left < 0 || left > num(lcDue, 'days', 7)) continue;
        emit(lcDue, 'LOAN_CONTRACT', c.id, end, { contract_no: c.contract_no, customer_name: c.customer_name, end_date: end, owner_id: c.owner_id ?? c.created_by_id });
      }
    }

    // 押金待退还：出借合同已完成、押金已收未退；每周一提醒
    const deposit = rules.get('DEPOSIT_TO_RETURN');
    if (deposit && weekday === 1) {
      const rows = db.prepare(`
        SELECT c.* FROM loan_contracts c WHERE c.status = 'COMPLETED'
          AND EXISTS (SELECT 1 FROM deposit_records r WHERE r.loan_contract_id = c.id AND r.type = 'RECEIVE')
          AND NOT EXISTS (SELECT 1 FROM deposit_records r WHERE r.loan_contract_id = c.id AND r.type = 'RETURN')
      `).all() as any[];
      for (const c of rows) {
        emit(deposit, 'LOAN_CONTRACT', c.id, today, { contract_no: c.contract_no, customer_name: c.customer_name, deposit_amount: c.deposit_amount, owner_id: c.owner_id ?? c.created_by_id });
      }
    }

    // 退货单超过 N 天未处理（待收货、已收货待检）：每单一次
    const ret = rules.get('RETURN_PENDING_TOO_LONG');
    if (ret) {
      const days = num(ret, 'days', 3);
      for (const r of db.prepare(`SELECT * FROM return_orders WHERE status IN ('PENDING', 'RECEIVED')`).all() as any[]) {
        const created = startOf(r.created_at);
        if (!created) continue;
        const age = Math.floor((now.getTime() - Date.parse(created)) / 86_400_000);
        if (age < days) continue;
        emit(ret, 'RETURN', r.id, String(r.created_at).slice(0, 10), { rma_no: r.rma_no, customer_name: r.customer_name, sn: r.device_sn, days: age, owner_id: r.owner_id ?? r.created_by_id });
      }
    }
  })();

  return { emitted, ...runRepairScan(db, service, now) };
}

/** 维修工单：未接单超过 N 小时、维修中超过 N 天（每小时检查，每单每次接单各一次） */
export function runRepairScan(db: Database.Database, service: NotifyService, now = new Date()) {
  const rules = new Map(service.rules().filter((r) => r.enabled && r.source === 'SCAN').map((r) => [r.code, r]));
  let repairs = 0;
  db.transaction(() => {
    const notAccepted = rules.get('REPAIR_NOT_ACCEPTED');
    if (notAccepted) {
      const hours = num(notAccepted, 'hours', 4);
      for (const t of db.prepare(`SELECT * FROM repair_tickets WHERE status_id = 'PENDING'`).all() as any[]) {
        const start = startOf(t.reported_at ?? t.created_at);
        if (!start) continue;
        const waited = (now.getTime() - Date.parse(start)) / 3_600_000;
        if (waited < hours) continue;
        const key = scanDedupeKey(notAccepted.code, 'REPAIR', t.id, String(t.reported_at ?? t.created_at).slice(0, 10));
        if (alreadyNotified(db, key)) continue;
        scanEvent(db, notAccepted.event_type!, 'REPAIR', t.id, {
          repair_id: t.id, ticket_no: t.ticket_no, terminal_customer_name: t.terminal_customer_name, hours: Math.floor(waited), dedupe_key: key,
        }, now);
        repairs++;
      }
    }
    const tooLong = rules.get('REPAIR_TOO_LONG');
    if (tooLong) {
      const days = num(tooLong, 'days', 3);
      for (const t of db.prepare(`SELECT * FROM repair_tickets WHERE status_id = 'PROCESSING' AND accepted_at IS NOT NULL`).all() as any[]) {
        const age = (now.getTime() - Date.parse(t.accepted_at)) / 86_400_000;
        if (age < days) continue;
        const key = scanDedupeKey(tooLong.code, 'REPAIR', t.id, String(t.accepted_at).slice(0, 19));
        if (alreadyNotified(db, key)) continue;
        scanEvent(db, tooLong.event_type!, 'REPAIR', t.id, {
          repair_id: t.id, ticket_no: t.ticket_no, days: Math.floor(age), handler_id: t.technician_id, dedupe_key: key,
        }, now);
        repairs++;
      }
    }
  })();
  return { repairs };
}

