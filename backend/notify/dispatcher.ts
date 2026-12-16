// --------------------------------------------
// 通知分发（S4）：domain_events → 提醒规则 → 接收人 → 消息中心 → 投递 → 渠道
// 写消息与投递在短事务内完成；调用渠道在事务外。规则只决定提醒，不改业务状态。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  addToDeliveries,
  eventDedupeKey,
  expandReceivers,
  isMustReach,
  isQuietTime,
  mergedSummary,
  needSmsFallback,
  nextRetryDelayMs,
  planDelivery,
  renderNotification,
  type NotifyCategory,
  type NotifyChannel,
  type PendingDelivery,
  type ReceiverSpec,
  type UserReach,
} from '../../shared/domain/notify';
import { channelAdapters, channelOf, type RenderedMessage, type UserContact } from './channels';

export interface RuleRow {
  code: string;
  category: NotifyCategory;
  name: string;
  source: string;
  event_type: string | null;
  enabled: number;
  params: Record<string, number | boolean>;
  receivers: ReceiverSpec[];
  must_reach: boolean;
  sms_receipt: boolean;
}

interface UserRow {
  id: number;
  display_name: string;
  mobile: string | null;
  email: string | null;
  wx_openid: string | null;
  status: string;
  quiet_start: string | null;
  quiet_end: string | null;
}

const iso = (ms: number) => new Date(ms).toISOString();
const parse = <T,>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** 针对某个待办的提醒：发出前检查任务是否仍待处理 */
const TASK_EVENTS = new Set(['TASK_ARRIVED', 'WARN', 'OVERDUE', 'OVERDUE_REPEAT']);
const CONFIRM_TASK_EVENTS = new Set(['CONFIRM_ARRIVED', 'CONFIRM_WARN', 'CONFIRM_OVERDUE']);

export const templateOf = (category: NotifyCategory, ruleCode: string | null): RenderedMessage['template'] =>
  category === 'MONEY' ? 'DUE' : category === 'DEVICE' ? (ruleCode?.startsWith('REPAIR') ? 'REPAIR' : 'DUE') : 'TODO';

export class NotifyService {
  constructor(private db: Database.Database) {}

  // ---------------- 基础数据 ----------------
  rules(): RuleRow[] {
    return (this.db.prepare('SELECT * FROM reminder_rules ORDER BY rowid').all() as any[]).map((r) => ({
      ...r,
      params: parse(r.params_json, {}),
      receivers: parse(r.receivers_json, []),
      must_reach: Boolean(r.must_reach),
      sms_receipt: Boolean(r.sms_receipt),
    }));
  }

  rule(code: string): RuleRow | undefined {
    return this.rules().find((r) => r.code === code);
  }

  private rulesByEvent(): Map<string, RuleRow> {
    const map = new Map<string, RuleRow>();
    for (const r of this.rules()) {
      for (const t of String(r.event_type || '').split(',').map((s) => s.trim()).filter(Boolean)) map.set(t, r);
    }
    return map;
  }

  setting(key: string): string {
    return ((this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string) ?? '';
  }

  /** 现场运维主管：按权限点解析——优先专职现场运维主管（有 site.manage 且非全流程主管），未设专职时退回具备 site.manage 的主管，再兜底系统管理员 */
  siteManagerIds(): number[] {
    const dedicated = (this.db.prepare(`
      SELECT DISTINCT u.id FROM users u
      JOIN user_roles ur ON ur.user_id = u.id
      JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE u.status = 'ACTIVE' AND rp.permission_code = 'site.manage'
        AND NOT EXISTS (SELECT 1 FROM user_roles ar WHERE ar.user_id = u.id AND ar.role_code = 'ADMIN')
        AND NOT EXISTS (
          SELECT 1 FROM user_roles ur2 JOIN role_permissions rp2 ON rp2.role_code = ur2.role_code
          WHERE ur2.user_id = u.id AND rp2.permission_code = 'flow.intervene'
        )
      ORDER BY u.id
    `).all() as any[]).map((r) => r.id as number);
    if (dedicated.length > 0) return dedicated;
    const managers = (this.db.prepare(`
      SELECT DISTINCT u.id FROM users u
      JOIN user_roles ur ON ur.user_id = u.id
      JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE u.status = 'ACTIVE' AND rp.permission_code = 'site.manage'
        AND NOT EXISTS (SELECT 1 FROM user_roles ar WHERE ar.user_id = u.id AND ar.role_code = 'ADMIN')
      ORDER BY u.id
    `).all() as any[]).map((r) => r.id as number);
    if (managers.length > 0) return managers;
    return (this.db.prepare(`
      SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
      WHERE u.status = 'ACTIVE' AND ur.role_code = 'ADMIN'
      ORDER BY u.id
    `).all() as any[]).map((r) => r.id as number);
  }

  private users(): Map<number, UserRow> {
    return new Map((this.db.prepare('SELECT id, display_name, mobile, email, wx_openid, status, quiet_start, quiet_end FROM users').all() as UserRow[]).map((u) => [u.id, u]));
  }

  usersOfRole(role: string): number[] {
    return (this.db.prepare(`SELECT ur.user_id FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_code = ? AND u.status = 'ACTIVE' ORDER BY ur.user_id`).all(role) as any[]).map((r) => r.user_id);
  }

  contact(user: UserRow): UserContact {
    return { user_id: user.id, display_name: user.display_name, mobile: user.mobile, email: user.email, wx_openid: user.wx_openid };
  }

  private available(): Partial<Record<NotifyChannel, boolean>> {
    const out: Partial<Record<NotifyChannel, boolean>> = {};
    for (const a of channelAdapters(this.db)) out[a.channel] = a.available();
    return out;
  }

  private reach(user: UserRow): UserReach {
    const prefs: UserReach['prefs'] = {};
    for (const p of this.db.prepare('SELECT * FROM user_notify_prefs WHERE user_id = ?').all(user.id) as any[]) {
      prefs[p.category as NotifyCategory] = { wechat: Boolean(p.wechat), sms: Boolean(p.sms) };
    }
    const contact = this.contact(user);
    return {
      wechat_bound: Boolean(channelOf(this.db, 'WECHAT')?.canDeliver(contact)),
      has_mobile: Boolean(channelOf(this.db, 'SMS')?.canDeliver(contact)),
      has_email: Boolean(user.email),
      prefs,
      quiet_start: user.quiet_start ?? '20:00',
      quiet_end: user.quiet_end ?? '08:00',
    };
  }

  /** 业务对象负责人、流程发起人 */
  private ownerAndSubmitter(bizType: string | null, bizId: number | null, payload: Record<string, any>) {
    let ownerId: number | null = payload.owner_id ?? null;
    let submitterId: number | null = payload.submitter_id ?? null;
    const type = bizType === 'PURCHASE_CONTRACT' ? 'PURCHASE' : bizType === 'SALES_CONTRACT' ? 'SALES' : null;
    if (type && bizId) {
      const c = this.db.prepare(`SELECT owner_id, created_by_id FROM ${type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(bizId) as any;
      ownerId ??= c?.owner_id ?? c?.created_by_id ?? null;
      const f = this.db.prepare('SELECT submitter_id FROM contract_flows WHERE contract_type = ? AND contract_id = ?').get(type, bizId) as any;
      submitterId ??= f?.submitter_id ?? null;
    }
    return { ownerId, submitterId };
  }

  // ---------------- 写消息与投递 ----------------
  /** 写一条消息；同一用户同一去重键已存在时返回 null */
  insertNotification(userId: number, n: {
    category: NotifyCategory; rule_code: string | null; title: string; content: string; link_path: string;
    biz_type?: string | null; biz_id?: number | null; biz_no?: string | null; urgent?: boolean; dedupe_key: string | null;
    event_id?: number | null; held_by_quiet?: boolean; created_at: string;
  }): number | null {
    const info = this.db.prepare(`
      INSERT OR IGNORE INTO notifications (user_id, category, rule_code, title, content, biz_type, biz_id, biz_no, link_path, urgent, dedupe_key, event_id, held_by_quiet, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId, n.category, n.rule_code, n.title, n.content, n.biz_type ?? null, n.biz_id ?? null, n.biz_no ?? null, n.link_path,
      n.urgent ? 1 : 0, n.dedupe_key, n.event_id ?? null, n.held_by_quiet ? 1 : 0, n.created_at
    );
    return info.changes > 0 ? Number(info.lastInsertRowid) : null;
  }

  private waitingFor(userId: number, nowMs: number): PendingDelivery[] {
    return (this.db.prepare(`
      SELECT * FROM notification_deliveries WHERE user_id = ? AND status = 'WAITING' AND merge_key IS NOT NULL AND attempts = 0 AND send_after > ?
    `).all(userId, iso(nowMs)) as any[]).map((d) => ({
      id: d.id, user_id: d.user_id, channel: d.channel, merge_key: d.merge_key, notification_ids: parse<number[]>(d.notification_ids, []), send_after: Date.parse(d.send_after),
    }));
  }

  private saveDeliveries(list: PendingDelivery[], mustReach: boolean, nowMs: number) {
    for (const d of list) {
      if (d.id) {
        this.db.prepare('UPDATE notification_deliveries SET notification_ids = ? WHERE id = ?').run(JSON.stringify(d.notification_ids), d.id);
      } else {
        this.db.prepare(`
          INSERT INTO notification_deliveries (user_id, channel, merge_key, notification_ids, must_reach, status, send_after, created_at)
          VALUES (?, ?, ?, ?, ?, 'WAITING', ?, ?)
        `).run(d.user_id, d.channel, d.merge_key, JSON.stringify(d.notification_ids), mustReach ? 1 : 0, iso(d.send_after), iso(nowMs));
      }
    }
  }

  /** 消息写入后按个人设置、免打扰、合并规则建投递 */
  private deliver(user: UserRow, notificationId: number, category: NotifyCategory, mustReach: boolean, nowMs: number) {
    const plans = planDelivery({ category, must_reach: mustReach }, this.reach(user), nowMs, this.available());
    const changed = addToDeliveries(this.waitingFor(user.id, nowMs), { id: notificationId, user_id: user.id, category, must_reach: mustReach }, plans, nowMs);
    this.saveDeliveries(changed, mustReach, nowMs);
  }

  /** 直接给用户发一条（早报、周报、公开报修通知等）：写消息，立即投递指定渠道，不合并、不受免打扰限制 */
  notifyDirect(userId: number, n: { category: NotifyCategory; rule_code: string; title: string; content: string; link_path: string; dedupe_key: string; channels: NotifyChannel[]; biz_type?: string | null; biz_id?: number | null; biz_no?: string | null }, now = new Date()) {
    const user = this.users().get(userId);
    if (!user || user.status !== 'ACTIVE') return null;
    const id = this.insertNotification(userId, { ...n, urgent: false, created_at: now.toISOString() });
    if (!id) return null;
    const reach = this.reach(user);
    const pref = reach.prefs[n.category] ?? { wechat: true, sms: false };
    const available = this.available();
    for (const channel of n.channels) {
      if (!available[channel]) continue;
      if (channel === 'WECHAT' && !(pref.wechat && reach.wechat_bound)) continue;
      if (channel === 'EMAIL' && !reach.has_email) continue;
      if (channel === 'SMS' && !reach.has_mobile) continue;
      this.saveDeliveries([{ user_id: userId, channel, merge_key: null, notification_ids: [id], send_after: now.getTime() }], false, now.getTime());
    }
    return id;
  }

  /** 发给非用户手机号的短信（扫码报修回执） */
  smsToPhone(phone: string, title: string, content: string, link_path: string, now = new Date()) {
    this.db.prepare(`
      INSERT INTO notification_deliveries (user_id, channel, merge_key, notification_ids, must_reach, target, title, content, status, send_after, created_at)
      VALUES (0, 'SMS', NULL, ?, 0, ?, ?, ?, 'WAITING', ?, ?)
    `).run(JSON.stringify({ link_path }), phone, title, content, now.toISOString(), now.toISOString());
  }

  // ---------------- 事件处理 ----------------
  processEvents(now = new Date()): number {
    const nowMs = now.getTime();
    const events = this.db.prepare('SELECT * FROM domain_events WHERE processed_at IS NULL ORDER BY id LIMIT 500').all() as any[];
    if (events.length === 0) return 0;
    const byEvent = this.rulesByEvent();
    const users = this.users();
    const active = new Set(Array.from(users.values()).filter((u) => u.status === 'ACTIVE').map((u) => u.id));
    const siteManagers = this.siteManagerIds();
    let created = 0;
    for (const ev of events) {
      this.db.transaction(() => {
        const rule = byEvent.get(ev.event_type);
        const payload = parse<Record<string, any>>(ev.payload_json, {});
        // 待办类提醒发出前任务已办结（如自动通过、已被他人处理）时不再提醒
        const staleTask = (TASK_EVENTS.has(ev.event_type) && payload.task_id
          && (this.db.prepare('SELECT status FROM contract_flow_tasks WHERE id = ?').get(payload.task_id) as any)?.status !== 'PENDING')
          || (CONFIRM_TASK_EVENTS.has(ev.event_type) && payload.confirm_task_id
          && (this.db.prepare('SELECT status FROM confirm_tasks WHERE id = ?').get(payload.confirm_task_id) as any)?.status !== 'PENDING');
        if (rule && rule.enabled && !staleTask) {
          const { ownerId, submitterId } = this.ownerAndSubmitter(ev.biz_type, ev.biz_id, payload);
          const receivers = expandReceivers(rule.receivers, {
            eventReceivers: parse<number[]>(ev.receiver_ids, []),
            ownerId, submitterId, handlerId: payload.handler_id ?? null, siteManagerIds: siteManagers,
            usersOfRole: (role) => this.usersOfRole(role), activeUserIds: active,
          });
          const mustReach = isMustReach(rule, { urgent: Boolean(ev.urgent), payload });
          const r = renderNotification(ev.event_type, payload, ev.biz_type, ev.biz_id);
          for (const userId of receivers) {
            const user = users.get(userId)!;
            const quiet = !mustReach && isQuietTime(nowMs, { start: user.quiet_start ?? '20:00', end: user.quiet_end ?? '08:00' });
            const id = this.insertNotification(userId, {
              category: rule.category, rule_code: rule.code, title: r.title, content: r.content, link_path: r.link_path,
              biz_type: ev.biz_type, biz_id: ev.biz_id, biz_no: r.biz_no ?? null, urgent: mustReach,
              dedupe_key: payload.dedupe_key ? String(payload.dedupe_key) : eventDedupeKey(ev.id), event_id: ev.id,
              held_by_quiet: quiet, created_at: now.toISOString(),
            });
            if (!id) continue;
            created++;
            this.deliver(user, id, rule.category, mustReach, nowMs);
          }
        }
        this.db.prepare('UPDATE domain_events SET processed_at = ? WHERE id = ?').run(now.toISOString(), ev.id);
      })();
    }
    return created;
  }

  // ---------------- 发送 ----------------
  private fallbackToSms(d: any, nowMs: number) {
    const sms = channelOf(this.db, 'SMS');
    const user = d.user_id ? this.users().get(d.user_id) : null;
    if (!user || !sms) return;
    if (!needSmsFallback(Boolean(d.must_reach), d.channel, { has_mobile: sms.canDeliver(this.contact(user)) }, sms.available())) return;
    this.db.prepare(`
      INSERT INTO notification_deliveries (user_id, channel, merge_key, notification_ids, must_reach, status, send_after, created_at)
      VALUES (?, 'SMS', NULL, ?, 1, 'WAITING', ?, ?)
    `).run(d.user_id, d.notification_ids, iso(nowMs), iso(nowMs));
  }

  private messageOf(d: any): RenderedMessage | null {
    if (d.title) {
      const meta = parse<{ link_path?: string }>(d.notification_ids, {});
      return { title: d.title, content: d.content ?? '', link_path: meta.link_path ?? '#/', category: 'DEVICE', urgent: false, template: 'REPAIR' };
    }
    const ids = parse<number[]>(d.notification_ids, []);
    if (ids.length === 0) return null;
    const rows = this.db.prepare(`SELECT * FROM notifications WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids) as any[];
    if (rows.length === 0) return null;
    const first = rows[0];
    const summary = rows.length === 1 ? { title: first.title, content: first.content } : mergedSummary(rows);
    return {
      title: summary.title,
      content: summary.content,
      link_path: rows.length === 1 ? first.link_path : `#/messages?category=${first.category}`,
      category: first.category,
      urgent: rows.some((r) => r.urgent),
      template: templateOf(first.category, first.rule_code),
      html: rows.length === 1 && first.rule_code === 'DIGEST_WEEKLY' ? `<pre style="font-family:inherit">${escapeHtml(first.content)}</pre>` : undefined,
    };
  }

  async sendDue(now = new Date()): Promise<{ sent: number; failed: number; skipped: number }> {
    const nowMs = now.getTime();
    const users = this.users();
    const result = { sent: 0, failed: 0, skipped: 0 };
    const seen = new Set<number>();
    // 第二轮发送本轮产生的短信兜底
    for (let pass = 0; pass < 2; pass++) {
    const due = (this.db.prepare(`SELECT * FROM notification_deliveries WHERE status = 'WAITING' AND send_after <= ? ORDER BY id LIMIT 200`).all(iso(nowMs)) as any[])
      .filter((d) => !seen.has(d.id));
    if (due.length === 0) break;
    for (const d of due) {
      seen.add(d.id);
      const adapter = channelOf(this.db, d.channel);
      const user = d.user_id ? users.get(d.user_id) : null;
      const contact: UserContact | null = user ? this.contact(user) : d.target ? { user_id: 0, mobile: d.target } : null;
      const msg = this.messageOf(d);
      const skip = (reason: string) => {
        this.db.prepare(`UPDATE notification_deliveries SET status = 'SKIPPED', last_error = ? WHERE id = ?`).run(reason, d.id);
        this.fallbackToSms(d, nowMs);
        result.skipped++;
      };
      if (!adapter || !adapter.available()) {
        skip('渠道未配置');
        continue;
      }
      if (!contact || !adapter.canDeliver(contact) || (user && user.status !== 'ACTIVE')) {
        skip(d.channel === 'WECHAT' ? '未绑定微信' : d.channel === 'SMS' ? '没有手机号' : '没有邮箱');
        continue;
      }
      if (!msg) {
        skip('消息不存在');
        continue;
      }
      const res = await adapter.send(contact, msg);
      const attempts = Number(d.attempts) + 1;
      if (res.ok) {
        this.db.prepare(`UPDATE notification_deliveries SET status = 'SENT', attempts = ?, sent_at = ?, provider_msg_id = ?, last_error = NULL WHERE id = ?`)
          .run(attempts, iso(Date.now()), res.provider_msg_id ?? null, d.id);
        result.sent++;
        continue;
      }
      const delay = nextRetryDelayMs(attempts);
      if (delay != null) {
        this.db.prepare(`UPDATE notification_deliveries SET attempts = ?, send_after = ?, last_error = ? WHERE id = ?`).run(attempts, iso(nowMs + delay), res.error ?? '发送失败', d.id);
      } else {
        this.db.prepare(`UPDATE notification_deliveries SET status = 'FAILED', attempts = ?, last_error = ? WHERE id = ?`).run(attempts, res.error ?? '发送失败', d.id);
        this.fallbackToSms(d, nowMs);
        result.failed++;
      }
    }
    }
    return result;
  }

  async runOnce(now = new Date()) {
    const created = this.processEvents(now);
    const sent = await this.sendDue(now);
    return { created, ...sent };
  }

  /** 清理：消息保留 180 天；幂等记录 24 小时；限流窗口 2 小时 */
  cleanup(now = new Date()) {
    const nowMs = now.getTime();
    this.db.prepare('DELETE FROM notifications WHERE created_at < ?').run(iso(nowMs - 180 * 86_400_000));
    this.db.prepare(`DELETE FROM notification_deliveries WHERE created_at < ? AND status != 'WAITING'`).run(iso(nowMs - 180 * 86_400_000));
    this.db.prepare('DELETE FROM idempotency_keys WHERE created_at < ?').run(iso(nowMs - 86_400_000));
    this.db.prepare('DELETE FROM public_report_limits WHERE window_start < ?').run(iso(nowMs - 2 * 3_600_000));
    // 24 小时内未关联工单的公开报修照片
    this.db.prepare(`UPDATE attachments SET deleted_at = ? WHERE source = 'PUBLIC' AND entity_id = 0 AND deleted_at IS NULL AND uploaded_at < ?`).run(iso(nowMs), iso(nowMs - 86_400_000));
  }

  /** 渠道状态与最近失败（管理员页面） */
  channelStatus() {
    const avail = this.available();
    const failures = this.db.prepare(`SELECT channel, COUNT(*) AS n FROM notification_deliveries WHERE status = 'FAILED' AND created_at >= ? GROUP BY channel`).all(iso(Date.now() - 7 * 86_400_000)) as any[];
    return (['WECHAT', 'SMS', 'EMAIL'] as NotifyChannel[]).map((c) => ({ channel: c, configured: Boolean(avail[c]), failed_7d: Number(failures.find((f) => f.channel === c)?.n ?? 0) }));
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
