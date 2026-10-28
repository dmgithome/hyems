// --------------------------------------------
// 院方确认（S6 需求 8）：现场手写签名，或短信链接（7 天有效、只能用一次，库内只存哈希）
// 巡查养护记录、维修工单关闭、安装验收共用；结果经回调交给各业务。
// --------------------------------------------
import { createHash, randomBytes } from 'node:crypto';
import { CONFIRM_TOKEN_DAYS, tokenUsable } from '../../shared/domain/siteOps';
import { addWorkHours, dailyWorkHours, workHoursBetween } from '../../shared/domain/workCalendar';
import { FlowError } from '../flow/common';
import { SiteCore } from './core';

export type SiteConfirmBiz = 'INSPECTION' | 'REPAIR' | 'ACCEPTANCE';
export type SiteConfirmResult = 'CONFIRMED' | 'UNCONFIRMED_CLOSED';

export interface SiteConfirmHooks {
  /** 业务摘要（短信确认页显示，只含设备、日期、结果） */
  summary(bizId: number): { title: string; device: string; date: string; lines: string[]; terminal_customer_id: number | null; engineer_id: number | null };
  /** 能否发起（当前状态、处理人） */
  assertCanRequest(bizId: number): void;
  /** 确认或未确认关闭（同一事务内） */
  done(bizId: number, result: SiteConfirmResult, info: { signer_name?: string | null; note?: string | null }): void;
  /** 有异议 */
  objected?(bizId: number, objection: string): void;
}

export const hashToken = (token: string) => createHash('sha256').update(`ems-site-confirm:${token}`).digest('hex');

export class SiteConfirmService extends SiteCore {
  private hooks = new Map<SiteConfirmBiz, SiteConfirmHooks>();

  register(biz: SiteConfirmBiz, hooks: SiteConfirmHooks) {
    this.hooks.set(biz, hooks);
  }

  private hook(biz: string) {
    const h = this.hooks.get(biz as SiteConfirmBiz);
    if (!h) throw new FlowError(400, '确认对象类型不合法');
    return h;
  }

  list(bizType: string, bizId: number) {
    return (this.db.prepare('SELECT * FROM site_confirmations WHERE biz_type = ? AND biz_id = ? ORDER BY id').all(bizType, bizId) as any[])
      .map(({ token_hash, ...r }) => ({ ...r, has_link: Boolean(token_hash), created_by_name: this.userName(r.created_by) }));
  }

  /** 进行中的确认（短信已发、等待中） */
  pending(bizType: string, bizId: number) {
    return this.db.prepare(`SELECT * FROM site_confirmations WHERE biz_type = ? AND biz_id = ? AND status = 'SENT' ORDER BY id DESC LIMIT 1`).get(bizType, bizId) as any;
  }

  private newToken() {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: hashToken(token), expires: new Date(Date.now() + CONFIRM_TOKEN_DAYS * 86_400_000).toISOString() };
  }

  private sendSms(phone: string, token: string, biz: SiteConfirmBiz, bizId: number) {
    const s = this.hook(biz).summary(bizId);
    const link = `${this.deps.publicBaseUrl().replace(/\/+$/, '')}/mobile.html#/c/${token}`;
    this.deps.sms(phone, `请确认：${s.title}`, `${s.device} ${s.date}，请点击链接确认：${link}`, link);
  }

  /**
   * 发起确认：SIGNATURE 现场签名立即生效；SMS 发短信链接到院内设备责任人（可指定手机号）
   */
  request(input: { biz_type?: string; biz_id?: number; mode?: string; signer_name?: string; signature_attachment_id?: number; phone?: string }) {
    const biz = String(input.biz_type) as SiteConfirmBiz;
    const bizId = Number(input.biz_id);
    const h = this.hook(biz);
    h.assertCanRequest(bizId);
    // 短信等待中院方到场：改为现场签名，未用的短信链接作废
    const waiting = this.pending(biz, bizId);
    if (waiting && input.mode !== 'SIGNATURE') throw new FlowError(409, '已发出短信确认，等待院方处理；可重发、改为现场签名或未确认关闭');
    const me = this.me();
    if (input.mode === 'SIGNATURE') {
      if (!input.signer_name || !String(input.signer_name).trim()) throw new FlowError(400, '请填写签字人姓名');
      if (!input.signature_attachment_id) throw new FlowError(400, '请院方现场签名');
      if (!this.db.prepare(`SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL`).get(Number(input.signature_attachment_id))) throw new FlowError(400, '签名图片不存在');
      this.tx(() => {
        if (waiting) this.db.prepare(`UPDATE site_confirmations SET status = 'SUPERSEDED', token_hash = NULL, closed_note = '改为现场签名' WHERE id = ? AND status = 'SENT'`).run(waiting.id);
        this.db.prepare(`INSERT INTO site_confirmations (biz_type, biz_id, mode, status, signer_name, signature_attachment_id, confirmed_at, created_by, created_at) VALUES (?, ?, 'SIGNATURE', 'CONFIRMED', ?, ?, ?, ?, ?)`)
          .run(biz, bizId, String(input.signer_name).trim(), Number(input.signature_attachment_id), this.now(), me.id || null, this.now());
        h.done(bizId, 'CONFIRMED', { signer_name: String(input.signer_name).trim() });
      });
      return this.list(biz, bizId);
    }
    if (input.mode !== 'SMS') throw new FlowError(400, '确认方式只能是现场签名或短信');
    const s = h.summary(bizId);
    const phone = String(input.phone || this.profile(s.terminal_customer_id)?.hospital_owner_phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) throw new FlowError(400, '院内设备责任人手机未登记，请在运维档案中填写或输入手机号');
    const t = this.newToken();
    this.tx(() => {
      this.db.prepare(`INSERT INTO site_confirmations (biz_type, biz_id, mode, phone, token_hash, expires_at, status, sent_at, created_by, created_at) VALUES (?, ?, 'SMS', ?, ?, ?, 'SENT', ?, ?, ?)`)
        .run(biz, bizId, phone, t.hash, t.expires, this.now(), me.id || null, this.now());
    });
    this.sendSms(phone, t.token, biz, bizId);
    return this.list(biz, bizId);
  }

  /** 重发：新链接（旧链接失效） */
  resend(id: number) {
    const c = this.db.prepare('SELECT * FROM site_confirmations WHERE id = ?').get(id) as any;
    if (!c || c.mode !== 'SMS') throw new FlowError(404, '短信确认不存在');
    if (c.status !== 'SENT') throw new FlowError(409, '该确认已处理');
    const t = this.newToken();
    this.db.prepare('UPDATE site_confirmations SET token_hash = ?, expires_at = ?, resent_at = ? WHERE id = ?').run(t.hash, t.expires, this.now(), id);
    this.sendSms(c.phone, t.token, c.biz_type, c.biz_id);
    return this.list(c.biz_type, c.biz_id);
  }

  /** 未确认关闭：发起满 5 个工作日，说明联系情况 */
  closeUnconfirmed(id: number, note: string, now = new Date()) {
    const c = this.db.prepare('SELECT * FROM site_confirmations WHERE id = ?').get(id) as any;
    if (!c || c.mode !== 'SMS') throw new FlowError(404, '短信确认不存在');
    if (c.status !== 'SENT') throw new FlowError(409, '该确认已处理');
    if (!note || !String(note).trim()) throw new FlowError(400, '请说明与院方的联系情况');
    const cal = this.deps.calendar();
    if (workHoursBetween(c.sent_at, now, cal) < 5 * dailyWorkHours(cal)) throw new FlowError(409, '院方确认发起未满 5 个工作日');
    this.tx(() => {
      this.db.prepare(`UPDATE site_confirmations SET status = 'UNCONFIRMED_CLOSED', closed_note = ?, token_hash = NULL WHERE id = ?`).run(String(note).trim(), id);
      this.hook(c.biz_type).done(c.biz_id, 'UNCONFIRMED_CLOSED', { note: String(note).trim() });
    });
    return this.list(c.biz_type, c.biz_id);
  }

  // ---------------- 免登录 ----------------
  private byToken(token: string) {
    return this.db.prepare('SELECT * FROM site_confirmations WHERE token_hash = ?').get(hashToken(String(token || ''))) as any;
  }

  publicView(token: string) {
    const c = this.byToken(token);
    const state = tokenUsable(c, this.now());
    if (state !== 'OK') throw new FlowError(410, '链接已失效，请联系工程师');
    const s = this.hook(c.biz_type).summary(c.biz_id);
    return { title: s.title, device: s.device, date: s.date, lines: s.lines, hospital: this.terminalName(s.terminal_customer_id) };
  }

  publicAct(token: string, input: { action?: string; objection?: string; signer_name?: string }) {
    const c = this.byToken(token);
    if (tokenUsable(c, this.now()) !== 'OK') throw new FlowError(410, '链接已失效，请联系工程师');
    const h = this.hook(c.biz_type);
    if (input.action === 'CONFIRM') {
      this.tx(() => {
        this.db.prepare(`UPDATE site_confirmations SET status = 'CONFIRMED', confirmed_at = ?, signer_name = ?, token_hash = NULL WHERE id = ? AND status = 'SENT'`)
          .run(this.now(), input.signer_name ? String(input.signer_name).slice(0, 30) : null, c.id);
        h.done(c.biz_id, 'CONFIRMED', { signer_name: input.signer_name ?? null });
      });
      return { success: true, message: '已确认，谢谢' };
    }
    if (input.action === 'OBJECT') {
      if (!input.objection || !String(input.objection).trim()) throw new FlowError(400, '请填写异议内容');
      const s = h.summary(c.biz_id);
      this.tx(() => {
        this.db.prepare(`UPDATE site_confirmations SET status = 'OBJECTED', objection = ?, confirmed_at = ?, token_hash = NULL WHERE id = ? AND status = 'SENT'`).run(String(input.objection).trim(), this.now(), c.id);
        h.objected?.(c.biz_id, String(input.objection).trim());
        this.emit('SITE_CONFIRM_OBJECTED', {
          bizType: `SITE_${c.biz_type}`, bizId: c.biz_id, receivers: [s.engineer_id ?? 0, this.deps.opsLeadId() ?? 0],
          payload: { biz_type: c.biz_type, biz_id: c.biz_id, title: s.title, device: s.device, objection: String(input.objection).trim() },
        });
      });
      return { success: true, message: '已提交异议，工程师会与你联系' };
    }
    throw new FlowError(400, '请选择确认或有异议');
  }

  // ---------------- 调度：1 个工作日重发一次；3 个工作日提醒工程师与驻场 ----------------
  runScheduler(now = new Date()) {
    const cal = this.deps.calendar();
    const day = dailyWorkHours(cal);
    let resent = 0;
    let reminded = 0;
    for (const c of this.db.prepare(`SELECT * FROM site_confirmations WHERE status = 'SENT' AND mode = 'SMS'`).all() as any[]) {
      const hours = workHoursBetween(c.sent_at, now, cal);
      if (!c.resent_at && hours >= day) {
        this.resend(c.id);
        resent++;
      }
      if (!c.reminded_at && hours >= 3 * day) {
        const s = this.hook(c.biz_type).summary(c.biz_id);
        this.db.prepare('UPDATE site_confirmations SET reminded_at = ? WHERE id = ?').run(now.toISOString(), c.id);
        this.emit('SITE_CONFIRM_PENDING', {
          bizType: `SITE_${c.biz_type}`, bizId: c.biz_id, receivers: [s.engineer_id ?? 0, ...this.siteStaff(s.terminal_customer_id)],
          payload: { biz_type: c.biz_type, biz_id: c.biz_id, title: s.title, device: s.device, close_from: addWorkHours(c.sent_at, 5 * day, cal).toISOString() },
        });
        reminded++;
      }
    }
    return { resent, reminded };
  }
}
