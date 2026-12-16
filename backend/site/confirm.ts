// --------------------------------------------
// 院方确认（S6 需求 8）：现场手写签名，或短信链接（7 天有效、只能用一次，库内只存哈希）
// 巡查养护记录、维修工单关闭、安装验收共用；结果经回调交给各业务。
// WP2 按批确认：同一医院的一批记录一次签名或一条短信。每条记录仍各有一行确认（共用批号 batch_no、签名附件）；
// 短信 token 哈希只存在批内一行（token_hash 唯一），链接、重发、未确认关闭、异议、调度提醒都按整批处理。
// 单条确认就是只有一条记录的批；没有批号的旧数据自成一批。
// --------------------------------------------
import { createHash, randomBytes } from 'node:crypto';
import { CONFIRM_TOKEN_DAYS, normalizeBatchIds, tokenUsable } from '../../shared/domain/siteOps';
import { addWorkHours, dailyWorkHours, workHoursBetween } from '../../shared/domain/workCalendar';
import { FlowError } from '../flow/common';
import { SiteCore } from './core';

export type SiteConfirmBiz = 'INSPECTION' | 'REPAIR' | 'ACCEPTANCE';
export type SiteConfirmResult = 'CONFIRMED' | 'UNCONFIRMED_CLOSED';

export interface SiteConfirmSummary {
  title: string;
  device: string;
  date: string;
  lines: string[];
  terminal_customer_id: number | null;
  engineer_id: number | null;
  /** 有异常（批量确认页汇总用） */
  has_issue?: boolean;
}

export interface SiteConfirmHooks {
  /** 业务摘要（短信确认页显示，只含设备、日期、结果） */
  summary(bizId: number): SiteConfirmSummary;
  /** 能否发起（当前状态、处理人） */
  assertCanRequest(bizId: number): void;
  /** 一批能否一起确认（同一医院等）；不提供时只校验同一医院 */
  validateBatch?(bizIds: number[]): void;
  /** 确认或未确认关闭（同一事务内） */
  done(bizId: number, result: SiteConfirmResult, info: { signer_name?: string | null; note?: string | null }): void;
  /** 有异议 */
  objected?(bizId: number, objection: string): void;
}

const BIZ_LABEL: Record<SiteConfirmBiz, string> = { INSPECTION: '巡查养护记录', REPAIR: '维修工单', ACCEPTANCE: '安装验收' };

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
    const size = this.db.prepare('SELECT COUNT(*) AS n FROM site_confirmations WHERE batch_no = ?');
    return (this.db.prepare('SELECT * FROM site_confirmations WHERE biz_type = ? AND biz_id = ? ORDER BY id').all(bizType, bizId) as any[])
      .map(({ token_hash, ...r }) => ({
        ...r,
        has_link: r.mode === 'SMS' && r.status === 'SENT',
        batch_size: r.batch_no ? Number((size.get(r.batch_no) as any).n) : 1,
        created_by_name: this.userName(r.created_by),
      }));
  }

  /** 进行中的确认（短信已发、等待中） */
  pending(bizType: string, bizId: number) {
    return this.db.prepare(`SELECT * FROM site_confirmations WHERE biz_type = ? AND biz_id = ? AND status = 'SENT' ORDER BY id DESC LIMIT 1`).get(bizType, bizId) as any;
  }

  private row(id: number) {
    return this.db.prepare('SELECT * FROM site_confirmations WHERE id = ?').get(id) as any;
  }

  /** 同批进行中的行（含自身）；没有批号的旧数据自成一批 */
  private batchRows(c: any): any[] {
    if (!c.batch_no) return [c];
    return this.db.prepare(`SELECT * FROM site_confirmations WHERE batch_no = ? AND status = 'SENT' ORDER BY id`).all(c.batch_no) as any[];
  }

  /** 同批全部行（处理人校验用） */
  batchMembers(id: number): Array<{ biz_type: string; biz_id: number }> {
    const c = this.row(id);
    if (!c) return [];
    return c.batch_no ? (this.db.prepare('SELECT biz_type, biz_id FROM site_confirmations WHERE batch_no = ? ORDER BY id').all(c.batch_no) as any[]) : [c];
  }

  private newToken() {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: hashToken(token), expires: new Date(Date.now() + CONFIRM_TOKEN_DAYS * 86_400_000).toISOString() };
  }

  private newBatchNo() {
    return this.dailyNo('site_confirmations', 'batch_no', 'QR', 3);
  }

  /** 一批的摘要：一条时就是业务摘要；多条时汇总（短信与确认页用） */
  private batchSummary(biz: string, bizIds: number[]) {
    const h = this.hook(biz);
    const items = bizIds.map((id) => ({ biz_id: id, ...h.summary(id) }));
    const first = items[0];
    if (items.length === 1) return { ...first, count: 1, items, engineer_ids: [first.engineer_id ?? 0] };
    const dates = items.map((s) => s.date).filter(Boolean).sort();
    const date = dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} 至 ${dates[dates.length - 1]}`) : '';
    const devices = new Set(items.map((s) => s.device)).size;
    const issues = items.filter((s) => s.has_issue).length;
    return {
      title: `${BIZ_LABEL[biz as SiteConfirmBiz] ?? '记录'} ${items.length} 条`,
      device: `${this.terminalName(first.terminal_customer_id) || ''} ${devices} 台设备`.trim(),
      date,
      lines: [`${items.length - issues} 条全部正常`, ...(issues ? [`${issues} 条有异常（见下方明细）`] : [])],
      terminal_customer_id: first.terminal_customer_id,
      engineer_id: first.engineer_id,
      has_issue: issues > 0,
      count: items.length,
      items,
      engineer_ids: Array.from(new Set(items.map((s) => s.engineer_id ?? 0))),
    };
  }

  private sendSms(phone: string, token: string, s: { title: string; device: string; date: string }) {
    const link = `${this.deps.publicBaseUrl().replace(/\/+$/, '')}/mobile.html#/c/${token}`;
    this.deps.sms(phone, `请确认：${s.title}`, `${s.device} ${s.date}，请点击链接确认：${link}`, link);
  }

  /** 把一行移出进行中的短信批（作废、改为现场签名）：链接在这一行时转给批内其余行，其余记录仍可用原链接确认 */
  private detachRow(row: any, status: string, note: string | null) {
    // 链接可能刚由同批前一行转来：按库里当前值判断，不用调用方事先读出的行
    const token = (this.db.prepare('SELECT token_hash FROM site_confirmations WHERE id = ?').get(row.id) as any)?.token_hash ?? null;
    this.db.prepare(`UPDATE site_confirmations SET status = ?, token_hash = NULL, closed_note = COALESCE(?, closed_note) WHERE id = ? AND status = 'SENT'`).run(status, note, row.id);
    if (token && row.batch_no) {
      const next = this.db.prepare(`SELECT id FROM site_confirmations WHERE batch_no = ? AND status = 'SENT' AND id <> ? ORDER BY id LIMIT 1`).get(row.batch_no, row.id) as any;
      if (next) this.db.prepare('UPDATE site_confirmations SET token_hash = ? WHERE id = ?').run(token, next.id);
    }
  }

  /** 业务作废：该记录未用的短信确认失效（同批其余记录不受影响）；须在调用方事务内 */
  expire(bizType: string, bizId: number) {
    for (const row of this.db.prepare(`SELECT * FROM site_confirmations WHERE biz_type = ? AND biz_id = ? AND status = 'SENT'`).all(bizType, bizId) as any[]) this.detachRow(row, 'EXPIRED', null);
  }

  /**
   * 发起确认：SIGNATURE 现场签名立即生效；SMS 发短信链接到院内设备责任人（可指定手机号）
   */
  request(input: { biz_type?: string; biz_id?: number; mode?: string; signer_name?: string; signature_attachment_id?: number; phone?: string }) {
    const bizId = Number(input.biz_id);
    this.requestBatch({ ...input, biz_ids: [bizId] });
    return this.list(String(input.biz_type), bizId);
  }

  /**
   * 按批发起确认（一条也是一批）：记录须都可发起、属于同一医院；
   * SIGNATURE 一次签名确认整批（每条一行，共用批号与签名附件）；SMS 整批一条短信、一个链接
   */
  requestBatch(input: { biz_type?: string; biz_ids?: unknown; mode?: string; signer_name?: string; signature_attachment_id?: number; phone?: string }) {
    const biz = String(input.biz_type) as SiteConfirmBiz;
    const h = this.hook(biz);
    const { ids, error } = normalizeBatchIds(input.biz_ids, '记录');
    if (error) throw new FlowError(400, error);
    if (ids.length > 1) h.validateBatch?.(ids);
    for (const id of ids) h.assertCanRequest(id);
    const summaries = ids.map((id) => h.summary(id));
    if (ids.length > 1 && new Set(summaries.map((s) => s.terminal_customer_id ?? 0)).size > 1) throw new FlowError(400, '一次确认的记录须属于同一家医院');
    // 短信等待中院方到场：改为现场签名，未用的短信链接作废
    const waiting = ids.map((id) => this.pending(biz, id)).filter(Boolean);
    if (waiting.length && input.mode !== 'SIGNATURE') {
      throw new FlowError(409, ids.length > 1 ? `其中 ${waiting.length} 条已发出短信确认，等待院方处理；可重发、改为现场签名或未确认关闭` : '已发出短信确认，等待院方处理；可重发、改为现场签名或未确认关闭');
    }
    const me = this.me();
    let batchNo = '';
    if (input.mode === 'SIGNATURE') {
      if (!input.signer_name || !String(input.signer_name).trim()) throw new FlowError(400, '请填写签字人姓名');
      if (!input.signature_attachment_id) throw new FlowError(400, '请院方现场签名');
      if (!this.db.prepare(`SELECT 1 FROM attachments WHERE id = ? AND deleted_at IS NULL`).get(Number(input.signature_attachment_id))) throw new FlowError(400, '签名图片不存在');
      const signer = String(input.signer_name).trim();
      this.tx(() => {
        batchNo = this.newBatchNo();
        for (const w of waiting) this.detachRow(w, 'SUPERSEDED', '改为现场签名');
        const ins = this.db.prepare(`INSERT INTO site_confirmations (biz_type, biz_id, mode, status, signer_name, signature_attachment_id, confirmed_at, created_by, created_at, batch_no) VALUES (?, ?, 'SIGNATURE', 'CONFIRMED', ?, ?, ?, ?, ?, ?)`);
        for (const id of ids) {
          ins.run(biz, id, signer, Number(input.signature_attachment_id), this.now(), me.id || null, this.now(), batchNo);
          h.done(id, 'CONFIRMED', { signer_name: signer });
        }
      });
      return this.batchResult(biz, ids, batchNo, 'SIGNATURE');
    }
    if (input.mode !== 'SMS') throw new FlowError(400, '确认方式只能是现场签名或短信');
    const phone = String(input.phone || this.profile(summaries[0].terminal_customer_id)?.hospital_owner_phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) throw new FlowError(400, '院内设备责任人手机未登记，请在运维档案中填写或输入手机号');
    const t = this.newToken();
    this.tx(() => {
      batchNo = this.newBatchNo();
      const ins = this.db.prepare(`INSERT INTO site_confirmations (biz_type, biz_id, mode, phone, token_hash, expires_at, status, sent_at, created_by, created_at, batch_no) VALUES (?, ?, 'SMS', ?, ?, ?, 'SENT', ?, ?, ?, ?)`);
      ids.forEach((id, i) => ins.run(biz, id, phone, i === 0 ? t.hash : null, t.expires, this.now(), me.id || null, this.now(), batchNo));
    });
    this.sendSms(phone, t.token, this.batchSummary(biz, ids));
    return this.batchResult(biz, ids, batchNo, 'SMS');
  }

  private batchResult(biz: string, ids: number[], batchNo: string, mode: 'SIGNATURE' | 'SMS') {
    return {
      batch_no: batchNo, mode, count: ids.length, biz_type: biz, biz_ids: ids,
      confirmations: (this.db.prepare('SELECT * FROM site_confirmations WHERE batch_no = ? ORDER BY id').all(batchNo) as any[]).map(({ token_hash, ...r }) => r),
    };
  }

  /** 重发：整批一条新短信、新链接（旧链接失效） */
  resend(id: number) {
    const c = this.row(id);
    if (!c || c.mode !== 'SMS') throw new FlowError(404, '短信确认不存在');
    if (c.status !== 'SENT') throw new FlowError(409, '该确认已处理');
    const rows = this.batchRows(c);
    const t = this.newToken();
    this.tx(() => {
      // 链接只放在批内第一行（token_hash 唯一）
      const upd = this.db.prepare('UPDATE site_confirmations SET token_hash = ?, expires_at = ?, resent_at = ? WHERE id = ?');
      for (const r of rows) upd.run(null, t.expires, this.now(), r.id);
      upd.run(t.hash, t.expires, this.now(), rows[0].id);
    });
    this.sendSms(c.phone, t.token, this.batchSummary(c.biz_type, rows.map((r) => r.biz_id)));
    return this.list(c.biz_type, c.biz_id);
  }

  /** 未确认关闭（整批）：发起满 5 个工作日，说明联系情况 */
  closeUnconfirmed(id: number, note: string, now = new Date()) {
    const c = this.row(id);
    if (!c || c.mode !== 'SMS') throw new FlowError(404, '短信确认不存在');
    if (c.status !== 'SENT') throw new FlowError(409, '该确认已处理');
    if (!note || !String(note).trim()) throw new FlowError(400, '请说明与院方的联系情况');
    const cal = this.deps.calendar();
    if (workHoursBetween(c.sent_at, now, cal) < 5 * dailyWorkHours(cal)) throw new FlowError(409, '院方确认发起未满 5 个工作日');
    const rows = this.batchRows(c);
    const h = this.hook(c.biz_type);
    this.tx(() => {
      for (const r of rows) {
        this.db.prepare(`UPDATE site_confirmations SET status = 'UNCONFIRMED_CLOSED', closed_note = ?, token_hash = NULL WHERE id = ?`).run(String(note).trim(), r.id);
        h.done(r.biz_id, 'UNCONFIRMED_CLOSED', { note: String(note).trim() });
      }
    });
    return this.list(c.biz_type, c.biz_id);
  }

  // ---------------- 免登录 ----------------
  private byToken(token: string) {
    return this.db.prepare('SELECT * FROM site_confirmations WHERE token_hash = ?').get(hashToken(String(token || ''))) as any;
  }

  /** 确认页内容：一条时同原来；一批时汇总并列出每条记录（只含设备、日期、结果） */
  publicView(token: string) {
    const c = this.byToken(token);
    const state = tokenUsable(c, this.now());
    if (state !== 'OK') throw new FlowError(410, '链接已失效，请联系工程师');
    const rows = this.batchRows(c);
    const s = this.batchSummary(c.biz_type, rows.map((r) => r.biz_id));
    return {
      title: s.title, device: s.device, date: s.date, lines: s.lines, hospital: this.terminalName(s.terminal_customer_id), count: rows.length,
      records: rows.length > 1 ? s.items.map((x) => ({ title: x.title, device: x.device, date: x.date, lines: x.lines, has_issue: Boolean(x.has_issue) })) : [],
    };
  }

  /** 确认 / 有异议：作用于整批 */
  publicAct(token: string, input: { action?: string; objection?: string; signer_name?: string }) {
    const c = this.byToken(token);
    if (tokenUsable(c, this.now()) !== 'OK') throw new FlowError(410, '链接已失效，请联系工程师');
    const h = this.hook(c.biz_type);
    const rows = this.batchRows(c);
    if (input.action === 'CONFIRM') {
      const signer = input.signer_name ? String(input.signer_name).slice(0, 30) : null;
      this.tx(() => {
        for (const r of rows) {
          this.db.prepare(`UPDATE site_confirmations SET status = 'CONFIRMED', confirmed_at = ?, signer_name = ?, token_hash = NULL WHERE id = ? AND status = 'SENT'`).run(this.now(), signer, r.id);
          h.done(r.biz_id, 'CONFIRMED', { signer_name: signer });
        }
      });
      return { success: true, message: rows.length > 1 ? `已确认 ${rows.length} 条记录，谢谢` : '已确认，谢谢' };
    }
    if (input.action === 'OBJECT') {
      if (!input.objection || !String(input.objection).trim()) throw new FlowError(400, '请填写异议内容');
      const objection = String(input.objection).trim();
      const s = this.batchSummary(c.biz_type, rows.map((r) => r.biz_id));
      this.tx(() => {
        for (const r of rows) {
          this.db.prepare(`UPDATE site_confirmations SET status = 'OBJECTED', objection = ?, confirmed_at = ?, token_hash = NULL WHERE id = ? AND status = 'SENT'`).run(objection, this.now(), r.id);
          h.objected?.(r.biz_id, objection);
        }
        this.emit('SITE_CONFIRM_OBJECTED', {
          bizType: `SITE_${c.biz_type}`, bizId: rows[0].biz_id, receivers: [...s.engineer_ids, ...this.deps.siteManagerIds()],
          payload: { biz_type: c.biz_type, biz_id: rows[0].biz_id, biz_ids: rows.map((r) => r.biz_id), count: rows.length, title: s.title, device: s.device, objection },
        });
      });
      return { success: true, message: '已提交异议，工程师会与你联系' };
    }
    throw new FlowError(400, '请选择确认或有异议');
  }

  // ---------------- 调度：1 个工作日重发一次；3 个工作日提醒工程师与驻场（均按批，一批一条） ----------------
  runScheduler(now = new Date()) {
    const cal = this.deps.calendar();
    const day = dailyWorkHours(cal);
    let resent = 0;
    let reminded = 0;
    const rows = this.db.prepare(`SELECT * FROM site_confirmations WHERE status = 'SENT' AND mode = 'SMS' ORDER BY id`).all() as any[];
    const keyOf = (r: any) => r.batch_no ?? `#${r.id}`;
    const groups = new Map<string, any[]>();
    for (const r of rows) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
    for (const group of groups.values()) {
      const c = group[0];
      const hours = workHoursBetween(c.sent_at, now, cal);
      if (!group.some((r) => r.resent_at) && hours >= day) {
        this.resend(c.id);
        resent++;
      }
      if (!group.some((r) => r.reminded_at) && hours >= 3 * day) {
        const s = this.batchSummary(c.biz_type, group.map((r) => r.biz_id));
        this.tx(() => {
          for (const r of group) this.db.prepare('UPDATE site_confirmations SET reminded_at = ? WHERE id = ?').run(now.toISOString(), r.id);
          this.emit('SITE_CONFIRM_PENDING', {
            bizType: `SITE_${c.biz_type}`, bizId: c.biz_id, receivers: [...s.engineer_ids, ...this.siteStaff(s.terminal_customer_id)],
            payload: { biz_type: c.biz_type, biz_id: c.biz_id, count: group.length, title: s.title, device: s.device, close_from: addWorkHours(c.sent_at, 5 * day, cal).toISOString() },
          });
        });
        reminded++;
      }
    }
    return { resent, reminded };
  }
}
