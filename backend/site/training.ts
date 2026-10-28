// --------------------------------------------
// 培训签到与操作考核（S6 需求 14、15）、驻场新进人员登记；SPD 对接核查（需求 16）
// 签到免登录扫码；成绩录入后不可改，录错追加更正；不合格 10 个工作日内补考
// --------------------------------------------
import { randomBytes } from 'node:crypto';
import { examResult, previousMonth, signinOpen, validateSpdCheck, type ExamItem } from '../../shared/domain/siteOps';
import { EXAM_ITEM_SEEDS } from '../../shared/domain/siteSeeds';
import { addWorkHours, dailyWorkHours, localDate } from '../../shared/domain/workCalendar';
import { addDays } from '../../shared/domain/paymentTerms';
import { isMobilePhone } from '../../shared/domain/repairFlow';
import { FlowError } from '../flow/common';
import { parseJson, SiteCore } from './core';
import type { IssueService } from './maintenance';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export class TrainingService extends SiteCore {
  examItems(): ExamItem[] {
    return parseJson<ExamItem[]>((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'exam_items'`).get() as any)?.value, EXAM_ITEM_SEEDS);
  }

  saveExamItems(items: ExamItem[]) {
    if (!Array.isArray(items) || items.length === 0) throw new FlowError(400, '请至少设置一项考核评分项');
    const codes = new Set<string>();
    for (const it of items) {
      if (!it.code || !it.name || !(Number(it.full_score) > 0)) throw new FlowError(400, '每项须有编码、名称和满分');
      if (codes.has(it.code)) throw new FlowError(400, `编码 ${it.code} 重复`);
      codes.add(it.code);
    }
    const total = items.reduce((s, it) => s + Number(it.full_score), 0);
    if (total !== 100) throw new FlowError(400, `各项满分合计须为 100（当前 ${total}）`);
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('exam_items', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(JSON.stringify(items.map((it) => ({ code: it.code, name: it.name, full_score: Number(it.full_score), is_key: Boolean(it.is_key) }))), this.actor().id, this.now());
    return this.examItems();
  }

  private training(id: number) {
    const t = this.db.prepare('SELECT * FROM trainings WHERE id = ?').get(id) as any;
    if (!t) throw new FlowError(404, '培训不存在');
    return t;
  }

  view(id: number) {
    const t = this.training(id);
    const attendees = (this.db.prepare('SELECT * FROM training_attendees WHERE training_id = ? ORDER BY id').all(id) as any[]).map((a) => ({
      ...a,
      scores: this.db.prepare('SELECT * FROM exam_scores WHERE attendee_id = ? ORDER BY id').all(a.id),
    }));
    const valid = attendees.filter((a) => !a.void_reason);
    return {
      ...t,
      device_categories: parseJson<string[]>(t.device_categories, []),
      photo_ids: parseJson<number[]>(t.photo_ids, []),
      terminal_customer_name: this.terminalName(t.terminal_customer_id),
      trainer_name: this.userName(t.trainer_id),
      signin_url: `${this.deps.publicBaseUrl().replace(/\/+$/, '')}/mobile.html#/t/${t.signin_token}`,
      signin_open: signinOpen(t, this.now()),
      attendees,
      counts: { signed: valid.length, examined: valid.filter((a) => a.exam_round > 0).length, passed: valid.filter((a) => a.exam_passed).length },
      exam_items: this.examItems(),
    };
  }

  list(filter: { terminal_customer_id?: number | null; mine?: boolean }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.terminal_customer_id) { where.push('terminal_customer_id = ?'); params.push(filter.terminal_customer_id); }
    if (filter.mine) { where.push('trainer_id = ?'); params.push(this.me().id); }
    return (this.db.prepare(`SELECT id FROM trainings ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY start_at DESC LIMIT 300`).all(...params) as any[]).map((r) => {
      const v = this.view(r.id);
      return { ...v, attendees: undefined };
    });
  }

  create(input: Record<string, any>) {
    if (!(Number(input.terminal_customer_id) > 0)) throw new FlowError(400, '请选择医院');
    if (!input.topic || !String(input.topic).trim()) throw new FlowError(400, '请填写培训主题');
    if (!input.start_at || Number.isNaN(Date.parse(input.start_at))) throw new FlowError(400, '请填写开始时间');
    if (!(Number(input.minutes) > 0)) throw new FlowError(400, '请填写时长');
    const trainer = Number(input.trainer_id || this.me().id);
    const id = Number(this.db.prepare(`
      INSERT INTO trainings (training_no, terminal_customer_id, dept_name, device_categories, topic, trainer_id, start_at, minutes, place, material_version, signin_token, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(this.dailyNo('trainings', 'training_no', 'PX'), Number(input.terminal_customer_id), input.dept_name ?? null, JSON.stringify(input.device_categories ?? []), String(input.topic).trim(),
      trainer, new Date(input.start_at).toISOString(), Number(input.minutes), input.place ?? null, input.material_version ?? null, randomBytes(16).toString('base64url'), this.actor().id, this.now()).lastInsertRowid);
    return this.view(id);
  }

  private assertTrainer(t: any) {
    if (t.trainer_id !== this.me().id && !this.isOpsLead()) throw new FlowError(403, '只有讲师或运维负责人可以操作');
  }

  addPhotos(id: number, photoIds: number[]) {
    const t = this.training(id);
    this.assertTrainer(t);
    const all = Array.from(new Set([...parseJson<number[]>(t.photo_ids, []), ...(photoIds ?? []).map(Number)]));
    this.db.prepare('UPDATE trainings SET photo_ids = ? WHERE id = ?').run(JSON.stringify(all), id);
    return this.view(id);
  }

  private insertAttendee(trainingId: number, input: Record<string, any>, source: 'SCAN' | 'TRAINER_ADDED') {
    const name = String(input.name ?? '').trim();
    const dept = String(input.dept_name ?? '').trim();
    const phone = String(input.phone ?? '').trim();
    if (!name) throw new FlowError(400, '请填写姓名');
    if (!dept) throw new FlowError(400, '请填写科室');
    if (!isMobilePhone(phone)) throw new FlowError(400, '请填写 11 位手机号');
    if (this.db.prepare('SELECT 1 FROM training_attendees WHERE training_id = ? AND phone = ? AND void_reason IS NULL').get(trainingId, phone)) throw new FlowError(409, '该手机号已签到');
    return Number(this.db.prepare(`INSERT INTO training_attendees (training_id, name, dept_name, post, phone, is_new, signed_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(trainingId, name, dept, input.post ?? null, phone, input.is_new ? 1 : 0, this.now(), source).lastInsertRowid);
  }

  /** 讲师补录未扫码人员（标注“讲师补录”） */
  addAttendee(id: number, input: Record<string, any>) {
    const t = this.training(id);
    this.assertTrainer(t);
    this.insertAttendee(id, input, 'TRAINER_ADDED');
    return this.view(id);
  }

  voidAttendee(attendeeId: number, reason: string) {
    const a = this.db.prepare('SELECT * FROM training_attendees WHERE id = ?').get(attendeeId) as any;
    if (!a) throw new FlowError(404, '签到记录不存在');
    this.assertTrainer(this.training(a.training_id));
    if (a.void_reason) throw new FlowError(409, '签到已作废');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写作废原因');
    this.db.prepare('UPDATE training_attendees SET void_reason = ?, voided_at = ? WHERE id = ?').run(String(reason).trim(), this.now(), attendeeId);
    return this.view(a.training_id);
  }

  // ---------------- 免登录签到 ----------------
  private byToken(token: string) {
    const t = this.db.prepare('SELECT * FROM trainings WHERE signin_token = ?').get(String(token || '')) as any;
    if (!t) throw new FlowError(404, '签到码无效');
    return t;
  }

  publicInfo(token: string) {
    const t = this.byToken(token);
    return { topic: t.topic, hospital: this.terminalName(t.terminal_customer_id), dept_name: t.dept_name, start_at: t.start_at, minutes: t.minutes, place: t.place, open: signinOpen(t, this.now()) };
  }

  publicSignin(token: string, input: Record<string, any>) {
    const t = this.byToken(token);
    if (!signinOpen(t, this.now())) throw new FlowError(410, '签到已结束，请联系讲师补录');
    this.insertAttendee(t.id, input, 'SCAN');
    return { success: true, message: '签到成功' };
  }

  // ---------------- 考核 ----------------
  private latestScores(attendeeId: number, round: number): Record<string, number> {
    const rows = this.db.prepare('SELECT * FROM exam_scores WHERE attendee_id = ? AND exam_round = ? ORDER BY id').all(attendeeId, round) as any[];
    const out: Record<string, number> = {};
    for (const r of rows) out[r.item_code] = Number(r.score); // 更正记录在后，覆盖原分
    return out;
  }

  private applyResult(a: any, round: number) {
    const items = this.examItems();
    const r = examResult(items, this.latestScores(a.id, round));
    const cal = this.deps.calendar();
    const retest = r.passed ? null : localDate(addWorkHours(this.now(), 10 * dailyWorkHours(cal), cal).getTime(), cal);
    this.db.prepare('UPDATE training_attendees SET exam_total = ?, exam_passed = ?, exam_at = ?, examiner_id = ?, exam_round = ?, retest_due = ?, retest_reminded_at = NULL WHERE id = ?')
      .run(r.total, r.passed ? 1 : 0, this.now(), this.actor().id, round, retest, a.id);
    // 新进人员：同一医院同一手机号考核合格即覆盖
    if (r.passed) {
      const t = this.training(a.training_id);
      this.db.prepare('UPDATE new_staff SET passed_attendee_id = ? WHERE terminal_customer_id = ? AND phone = ? AND passed_attendee_id IS NULL').run(a.id, t.terminal_customer_id, a.phone);
    }
    return r;
  }

  /** 录入成绩（首次或补考新一轮）；已录入的不能再改，请用更正 */
  score(attendeeId: number, input: { scores?: Record<string, number>; retest?: boolean }) {
    const a = this.db.prepare('SELECT * FROM training_attendees WHERE id = ?').get(attendeeId) as any;
    if (!a) throw new FlowError(404, '签到记录不存在');
    if (a.void_reason) throw new FlowError(409, '签到已作废');
    this.assertTrainer(this.training(a.training_id));
    if (a.exam_round > 0 && !input.retest) throw new FlowError(409, '成绩不可修改，请使用“更正”');
    if (input.retest && !(a.exam_round > 0 && !a.exam_passed)) throw new FlowError(409, '只有不合格的人员可以补考');
    const items = this.examItems();
    const scores = input.scores ?? {};
    const check = examResult(items, scores);
    if (check.violations.length) throw new FlowError(400, check.violations[0].message, check.violations);
    const round = a.exam_round + 1;
    let r: ReturnType<typeof examResult> | null = null;
    this.tx(() => {
      const ins = this.db.prepare('INSERT INTO exam_scores (attendee_id, exam_round, item_code, score, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const it of items) ins.run(attendeeId, round, it.code, Number(scores[it.code]), this.actor().id, this.now());
      r = this.applyResult(a, round);
    });
    return { result: r, training: this.view(a.training_id) };
  }

  /** 成绩更正（Property 8）：追加一条更正记录，原记录不变 */
  correctScore(scoreId: number, input: { score?: number; reason?: string }) {
    const s = this.db.prepare('SELECT * FROM exam_scores WHERE id = ?').get(scoreId) as any;
    if (!s) throw new FlowError(404, '成绩记录不存在');
    const a = this.db.prepare('SELECT * FROM training_attendees WHERE id = ?').get(s.attendee_id) as any;
    this.assertTrainer(this.training(a.training_id));
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写更正原因');
    const item = this.examItems().find((it) => it.code === s.item_code);
    if (!item || !(Number(input.score) >= 0) || Number(input.score) > item.full_score) throw new FlowError(400, `得分需在 0～${item?.full_score ?? 100} 之间`);
    if (s.exam_round !== a.exam_round) throw new FlowError(409, '只能更正最近一轮的成绩');
    this.tx(() => {
      this.db.prepare('INSERT INTO exam_scores (attendee_id, exam_round, item_code, score, corrects_score_id, correct_reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(s.attendee_id, s.exam_round, s.item_code, Number(input.score), s.id, String(input.reason).trim(), this.actor().id, this.now());
      this.applyResult(a, s.exam_round);
    });
    return this.view(a.training_id);
  }

  // ---------------- 新进人员 ----------------
  registerNewStaff(input: { terminal_customer_id?: number; name?: string; dept_name?: string; phone?: string }) {
    if (!(Number(input.terminal_customer_id) > 0)) throw new FlowError(400, '请选择医院');
    if (!input.name || !String(input.name).trim()) throw new FlowError(400, '请填写姓名');
    if (!isMobilePhone(String(input.phone ?? '').trim())) throw new FlowError(400, '请填写 11 位手机号');
    const me = this.me();
    if (!this.siteStaff(Number(input.terminal_customer_id)).includes(me.id) && !this.isOpsLead()) throw new FlowError(403, '只有该医院的驻场人员可以登记');
    // 已经考核合格的直接关联
    const passed = this.db.prepare(`SELECT a.id FROM training_attendees a JOIN trainings t ON t.id = a.training_id WHERE t.terminal_customer_id = ? AND a.phone = ? AND a.exam_passed = 1 AND a.void_reason IS NULL ORDER BY a.id DESC LIMIT 1`).get(Number(input.terminal_customer_id), String(input.phone).trim()) as any;
    const id = Number(this.db.prepare('INSERT INTO new_staff (terminal_customer_id, name, dept_name, phone, registered_by, registered_at, passed_attendee_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Number(input.terminal_customer_id), String(input.name).trim(), input.dept_name ?? null, String(input.phone).trim(), me.id || null, this.now(), passed?.id ?? null).lastInsertRowid);
    return this.db.prepare('SELECT * FROM new_staff WHERE id = ?').get(id);
  }

  listNewStaff(terminalId: number | null) {
    return (this.db.prepare(`SELECT * FROM new_staff ${terminalId ? 'WHERE terminal_customer_id = ?' : ''} ORDER BY id DESC`).all(...(terminalId ? [terminalId] : [])) as any[])
      .map((s) => ({ ...s, terminal_customer_name: this.terminalName(s.terminal_customer_id), passed: Boolean(s.passed_attendee_id) }));
  }

  /** HW-BD-09 签到表 / HW-BD-10 培训实施记录（打印版式） */
  printSignin(id: number) {
    const v = this.view(id);
    const rows = v.attendees.filter((a: any) => !a.void_reason).map((a: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(a.name)}</td><td>${esc(a.dept_name)}</td><td>${esc(a.post ?? '')}</td><td>${a.is_new ? '是' : '否'}</td><td>${esc(a.phone)}</td><td>${a.source === 'TRAINER_ADDED' ? '讲师补录' : `扫码 ${esc(String(a.signed_at).slice(11, 16))}`}</td><td>${a.exam_round ? `${a.exam_total} 分 ${a.exam_passed ? '合格' : '不合格'}` : ''}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.training_no)}</title><style>body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;font-size:12px;margin:16px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:4px 6px}h2{text-align:center}@media print{button{display:none}}</style></head><body>
      <div>表单编号：HW-BD-09 / HW-BD-10　记录编号：${esc(v.training_no)}</div><h2>培训签到表及实施记录</h2>
      <p>医院：${esc(v.terminal_customer_name)}　科室：${esc(v.dept_name ?? '')}　地点：${esc(v.place ?? '')}</p>
      <p>主题：${esc(v.topic)}　讲师：${esc(v.trainer_name)}　时间：${esc(String(v.start_at).replace('T', ' ').slice(0, 16))}（${v.minutes} 分钟）　材料版本：${esc(v.material_version ?? '')}</p>
      <table><tr><th>序号</th><th>姓名</th><th>科室</th><th>岗位/角色</th><th>新进人员</th><th>联系方式</th><th>签到</th><th>考核</th></tr>${rows}</table>
      <p>实到人数：${v.counts.signed}　考核：${v.counts.examined} 人，合格 ${v.counts.passed} 人　现场照片：${v.photo_ids.length} 张</p>
      <button onclick="window.print()">打印 / 存为 PDF</button></body></html>`;
  }

  /** 补考前 2 天提醒讲师与驻场；新进人员 7 天内未考核合格提醒驻场与讲师 */
  runReminders(now = new Date()) {
    const today = localDate(now.getTime(), this.deps.calendar());
    let n = 0;
    for (const a of this.db.prepare(`SELECT a.*, t.trainer_id, t.terminal_customer_id, t.training_no FROM training_attendees a JOIN trainings t ON t.id = a.training_id WHERE a.exam_passed = 0 AND a.retest_due IS NOT NULL AND a.retest_reminded_at IS NULL AND a.void_reason IS NULL`).all() as any[]) {
      if (addDays(today, 2) < a.retest_due) continue;
      this.db.prepare('UPDATE training_attendees SET retest_reminded_at = ? WHERE id = ?').run(now.toISOString(), a.id);
      this.emit('RETEST_DUE', { bizType: 'TRAINING', bizId: a.training_id, receivers: [a.trainer_id, ...this.siteStaff(a.terminal_customer_id)], payload: { training_id: a.training_id, training_no: a.training_no, name: a.name, dept_name: a.dept_name, retest_due: a.retest_due } });
      n++;
    }
    for (const s of this.db.prepare(`SELECT * FROM new_staff WHERE passed_attendee_id IS NULL AND reminded_at IS NULL`).all() as any[]) {
      if (Date.parse(s.registered_at) + 7 * 86_400_000 > now.getTime()) continue;
      this.db.prepare('UPDATE new_staff SET reminded_at = ? WHERE id = ?').run(now.toISOString(), s.id);
      const trainers = (this.db.prepare(`SELECT DISTINCT trainer_id FROM trainings WHERE terminal_customer_id = ? ORDER BY start_at DESC LIMIT 3`).all(s.terminal_customer_id) as any[]).map((r) => r.trainer_id);
      this.emit('NEW_STAFF_UNTRAINED', { bizType: 'NEW_STAFF', bizId: s.id, receivers: [...this.siteStaff(s.terminal_customer_id), ...trainers, this.deps.opsLeadId() ?? 0], payload: { name: s.name, dept_name: s.dept_name, terminal_customer_name: this.terminalName(s.terminal_customer_id), registered_at: s.registered_at } });
      n++;
    }
    return n;
  }
}

// ==========================================================
// SPD 对接核查（需求 16）
// ==========================================================
export class SpdService extends SiteCore {
  issues!: IssueService;

  private check(id: number) {
    const c = this.db.prepare('SELECT * FROM spd_checks WHERE id = ?').get(id) as any;
    if (!c) throw new FlowError(404, '核查记录不存在');
    return c;
  }

  view(c: any) {
    return { ...c, terminal_customer_name: this.terminalName(c.terminal_customer_id), checker_name: c.checker_id ? this.userName(c.checker_id) : null };
  }

  get(id: number) {
    return this.view(this.check(id));
  }

  list(filter: { month?: string | null; terminal_customer_id?: number | null; mine?: boolean }) {
    const rows = this.db.prepare(`SELECT * FROM spd_checks WHERE 1 = 1 ${filter.month ? 'AND month = ?' : ''} ${filter.terminal_customer_id ? 'AND terminal_customer_id = ?' : ''} ORDER BY month DESC, id`)
      .all(...[filter.month, filter.terminal_customer_id].filter((x) => x != null)) as any[];
    const me = filter.mine ? this.me().id : null;
    return rows.filter((c) => !me || this.siteStaff(c.terminal_customer_id).includes(me)).map((c) => this.view(c));
  }

  private assertStaff(c: any) {
    const me = this.me();
    if (!this.siteStaff(c.terminal_customer_id).includes(me.id) && !this.isOpsLead()) throw new FlowError(403, '只有该医院的驻场人员可以填写');
  }

  save(id: number, input: Record<string, any>, submit = false) {
    const c = this.check(id);
    this.assertStaff(c);
    if (c.status === 'SUBMITTED') throw new FlowError(409, '核查记录已提交');
    const fields = ['daily_diff_total', 'daily_diff_same_day', 'monthly_reconciled', 'monthly_attachment_id', 'push_expiry', 'push_expiry_attachment_id', 'push_low_stock', 'push_low_stock_attachment_id', 'push_offline', 'push_offline_attachment_id', 'note'];
    const next: Record<string, any> = { ...c };
    for (const f of fields) if (input[f] !== undefined) next[f] = typeof input[f] === 'boolean' ? (input[f] ? 1 : 0) : input[f] === '' ? null : input[f];
    const v = validateSpdCheck(next, submit);
    if (v.length) throw new FlowError(400, v[0].message, v);
    this.db.prepare(`UPDATE spd_checks SET ${fields.map((f) => `${f} = ?`).join(', ')}, status = ?, checker_id = ?, submitted_at = ? WHERE id = ?`)
      .run(...fields.map((f) => next[f] ?? null), submit ? 'SUBMITTED' : 'PENDING', this.actor().id, submit ? this.now() : null, id);
    return this.view(this.check(id));
  }

  toIssue(id: number, input: { description?: string; severity?: string }) {
    const c = this.check(id);
    this.assertStaff(c);
    return this.issues.createIssue({ source: 'SPD_CHECK', source_ref: `${c.month}#${c.id}`, terminal_customer_id: c.terminal_customer_id, severity: input.severity || 'MEDIUM', description: input.description, owner_id: this.engineerOf(c.terminal_customer_id) });
  }

  /** 每月 5 日：为有在用设备的终端客户生成上月核查待办，给驻场人员 */
  generate(now = new Date()) {
    const today = localDate(now.getTime(), this.deps.calendar());
    const month = previousMonth(today);
    const terminals = this.db.prepare(`
      SELECT DISTINCT COALESCE(l.terminal_customer_id, c.terminal_customer_id) AS tid FROM devices d
      LEFT JOIN site_locations l ON l.id = d.site_location_id LEFT JOIN sales_contracts c ON c.id = d.sales_contract_id
      WHERE d.operation_status = 'IN_USE' AND COALESCE(l.terminal_customer_id, c.terminal_customer_id) IS NOT NULL
    `).all() as any[];
    let created = 0;
    this.tx(() => {
      for (const t of terminals) {
        const r = this.db.prepare(`INSERT OR IGNORE INTO spd_checks (terminal_customer_id, month, created_at) VALUES (?, ?, ?)`).run(t.tid, month, now.toISOString());
        if (r.changes === 0) continue;
        created++;
        this.emit('SPD_CHECK_TODO', { bizType: 'SPD_CHECK', bizId: Number(r.lastInsertRowid), receivers: this.siteStaff(t.tid).length ? this.siteStaff(t.tid) : [this.deps.opsLeadId() ?? 0], payload: { month, terminal_customer_name: this.terminalName(t.tid), check_id: Number(r.lastInsertRowid) } });
      }
    });
    return created;
  }
}
