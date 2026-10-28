// --------------------------------------------
// 消息中心、个人提醒设置、提醒规则管理（S4）
// --------------------------------------------
import type { Express, Response } from 'express';
import type Database from 'better-sqlite3';
import { NOTIFY_CATEGORY_LABELS, REMINDER_RULE_SEEDS, isValidHhmm, type NotifyCategory, type ReceiverSpec } from '../../shared/domain/notify';
import { currentUser } from '../auth';
import { FlowError, nowIso } from '../flow/common';
import type { NotifyService } from './dispatcher';

const CATEGORIES = Object.keys(NOTIFY_CATEGORY_LABELS) as NotifyCategory[];

const validReceiver = (s: unknown): s is ReceiverSpec =>
  (typeof s === 'string' && ['EVENT_RECEIVERS', 'OWNER', 'SUBMITTER', 'HANDLER', 'OPS_LEAD'].includes(s)) ||
  (typeof s === 'object' && s !== null && ((typeof (s as any).role === 'string' && (s as any).role) || Number.isInteger((s as any).user)));

export function registerNotifyRoutes(app: Express, db: Database.Database, service: NotifyService) {
  const handle = (res: Response, fn: () => unknown) => {
    try {
      res.json(fn() ?? { success: true });
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      console.error('通知接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };
  const me = () => currentUser()!;

  // ---------------- 消息中心 ----------------
  app.get('/api/notifications', (req, res) => handle(res, () => {
    const userId = me().id;
    const where = ['user_id = ?'];
    const params: unknown[] = [userId];
    const category = String(req.query.category || '');
    if (CATEGORIES.includes(category as NotifyCategory)) {
      where.push('category = ?');
      params.push(category);
    }
    if (req.query.unread === '1') where.push('read_at IS NULL');
    const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size) || 30));
    const page = Math.max(1, Number(req.query.page) || 1);
    const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE ${where.join(' AND ')}`).get(...params) as any).n);
    const items = (db.prepare(`
      SELECT id, category, rule_code, title, content, biz_type, biz_id, biz_no, link_path, urgent, created_at, read_at
      FROM notifications WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?
    `).all(...params, pageSize, (page - 1) * pageSize) as any[]).map((n) => ({ ...n, urgent: Boolean(n.urgent) }));
    const unreadRows = db.prepare('SELECT category, COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL GROUP BY category').all(userId) as any[];
    const unreadBy = Object.fromEntries(CATEGORIES.map((c) => [c, Number(unreadRows.find((r) => r.category === c)?.n ?? 0)]));
    return { items, total, page, page_size: pageSize, unread: Object.values(unreadBy).reduce((s, n) => s + n, 0), unread_by_category: unreadBy };
  }));

  app.post('/api/notifications/read', (req, res) => handle(res, () => {
    const userId = me().id;
    const stamp = nowIso();
    if (req.body?.all) {
      const category = String(req.body?.category || '');
      const info = CATEGORIES.includes(category as NotifyCategory)
        ? db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND category = ?').run(stamp, userId, category)
        : db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(stamp, userId);
      return { updated: info.changes };
    }
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) throw new FlowError(400, '请选择消息');
    const info = db.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(stamp, userId, ...ids);
    return { updated: info.changes };
  }));

  // ---------------- 个人提醒设置 ----------------
  const prefsView = (userId: number) => {
    const rows = db.prepare('SELECT * FROM user_notify_prefs WHERE user_id = ?').all(userId) as any[];
    const user = db.prepare('SELECT quiet_start, quiet_end, wx_openid, wx_bound_at FROM users WHERE id = ?').get(userId) as any;
    return {
      categories: CATEGORIES.map((c) => {
        const r = rows.find((x) => x.category === c);
        return { code: c, label: NOTIFY_CATEGORY_LABELS[c], wechat: r ? Boolean(r.wechat) : true, sms: r ? Boolean(r.sms) : false };
      }),
      quiet_start: user?.quiet_start ?? '20:00',
      quiet_end: user?.quiet_end ?? '08:00',
      wechat_bound: Boolean(user?.wx_openid),
      wechat_bound_at: user?.wx_bound_at ?? null,
      channels: service.channelStatus(),
    };
  };

  app.get('/api/me/notify-prefs', (_req, res) => handle(res, () => prefsView(me().id)));

  app.put('/api/me/notify-prefs', (req, res) => handle(res, () => {
    const userId = me().id;
    if (userId <= 0) throw new FlowError(400, '测试模式下没有登录用户');
    const { quiet_start, quiet_end } = req.body || {};
    if ((quiet_start != null && !isValidHhmm(quiet_start)) || (quiet_end != null && !isValidHhmm(quiet_end))) throw new FlowError(400, '免打扰时间格式为 HH:MM');
    db.transaction(() => {
      for (const c of Array.isArray(req.body?.categories) ? req.body.categories : []) {
        if (!CATEGORIES.includes(c?.code)) continue;
        db.prepare(`INSERT INTO user_notify_prefs (user_id, category, wechat, sms) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, category) DO UPDATE SET wechat = excluded.wechat, sms = excluded.sms`).run(userId, c.code, c.wechat ? 1 : 0, c.sms ? 1 : 0);
      }
      if (quiet_start != null) db.prepare('UPDATE users SET quiet_start = ? WHERE id = ?').run(quiet_start, userId);
      if (quiet_end != null) db.prepare('UPDATE users SET quiet_end = ? WHERE id = ?').run(quiet_end, userId);
    })();
    return prefsView(userId);
  }));

  // ---------------- 提醒规则（只控制提醒，不改业务流程） ----------------
  const settingsView = () => ({
    after_sales_phone: service.setting('after_sales_phone'),
    ops_lead_user_id: service.opsLeadId(),
  });

  app.get('/api/reminder-rules', (_req, res) => handle(res, () => ({
    rules: service.rules().map((r) => ({
      ...r,
      enabled: Boolean(r.enabled),
      param_labels: REMINDER_RULE_SEEDS.find((s) => s.code === r.code)?.param_labels ?? {},
    })),
    channels: service.channelStatus(),
    settings: settingsView(),
  })));

  app.put('/api/reminder-rules/:code', (req, res) => handle(res, () => {
    const rule = service.rule(String(req.params.code));
    if (!rule) throw new FlowError(404, '提醒规则不存在');
    const body = req.body || {};
    const params = { ...rule.params };
    for (const [k, v] of Object.entries(body.params ?? {})) {
      if (!(k in rule.params)) continue;
      if (typeof rule.params[k] === 'boolean') params[k] = Boolean(v);
      else {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new FlowError(400, '参数必须为不小于 0 的数字');
        params[k] = n;
      }
    }
    let receivers = rule.receivers;
    if (body.receivers !== undefined) {
      if (!Array.isArray(body.receivers) || !body.receivers.every(validReceiver)) throw new FlowError(400, '接收人设置不正确');
      if (rule.source !== 'RECEIPT' && rule.code !== 'DIGEST_DAILY' && body.receivers.length === 0) throw new FlowError(400, '至少选择一类接收人');
      receivers = body.receivers;
    }
    db.prepare(`
      UPDATE reminder_rules SET enabled = ?, params_json = ?, receivers_json = ?, must_reach = ?, sms_receipt = ?, updated_by = ?, updated_at = ? WHERE code = ?
    `).run(
      body.enabled === undefined ? rule.enabled : body.enabled ? 1 : 0, JSON.stringify(params), JSON.stringify(receivers),
      body.must_reach === undefined ? (rule.must_reach ? 1 : 0) : body.must_reach ? 1 : 0,
      body.sms_receipt === undefined ? (rule.sms_receipt ? 1 : 0) : body.sms_receipt ? 1 : 0,
      me().id, nowIso(), rule.code
    );
    return { ...service.rule(rule.code), param_labels: REMINDER_RULE_SEEDS.find((s) => s.code === rule.code)?.param_labels ?? {} };
  }));

  app.put('/api/notify-settings', (req, res) => handle(res, () => {
    const { after_sales_phone, ops_lead_user_id } = req.body || {};
    const put = db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
    if (after_sales_phone !== undefined) put.run('after_sales_phone', String(after_sales_phone ?? '').trim().slice(0, 40), me().id, nowIso());
    if (ops_lead_user_id !== undefined) {
      const id = ops_lead_user_id ? Number(ops_lead_user_id) : null;
      if (id && !db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(id)) throw new FlowError(400, '运维负责人需为在职用户');
      put.run('ops_lead_user_id', id ? String(id) : '', me().id, nowIso());
    }
    return settingsView();
  }));
}
