import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { PUBLIC_DEVICE_FIELDS } from '../shared/domain/repairFlow';
import { ApiClient, TINY_PNG_BASE64 } from './helpers/client';

// 手机端与通知（S4）API 测试：事件 → 消息 → 投递（渠道用测试替身）、合并、免打扰、必达兜底、每日扫描、
// 早报周报、扫码与设备卡、公开报修、维修接单 / 完成 / 重新打开、出入库待办与幂等、微信解绑
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const admin = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; mobile: string; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let customerId = 0;
let terminalId = 0;
let productId = 0;
let mobileSeq = 0;

/** 北京时间某日某时（UTC+8）——调度与免打扰都按北京时间判断 */
const bj = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
const WORK = bj(today, '10:00');

// ---------------- 渠道测试替身 ----------------
type Sent = { channel: string; user_id: number; mobile?: string | null; title: string; content: string; link: string };
const sent: Sent[] = [];
const fail = { WECHAT: false };
const double = (channel: 'WECHAT' | 'SMS' | 'EMAIL', canDeliver: (u: any) => boolean) => ({
  channel,
  available: () => true,
  canDeliver,
  send: async (u: any, m: any) => {
    if (channel === 'WECHAT' && fail.WECHAT) return { ok: false, error: '模拟微信失败' };
    sent.push({ channel, user_id: u.user_id, mobile: u.mobile, title: m.title, content: m.content, link: m.link_path });
    return { ok: true, provider_msg_id: `${channel}-${sent.length}` };
  },
});

async function createUser(key: string, roles: string[], extra: Record<string, unknown> = {}) {
  const mobile = `135${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, ...extra },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, mobile, client };
}

const notes = (userId: number) => rawDb.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id').all(userId) as any[];
const deliveries = (userId: number) => rawDb.prepare('SELECT * FROM notification_deliveries WHERE user_id = ? ORDER BY id').all(userId) as any[];
const clearSent = () => sent.splice(0, sent.length);
const sn = () => `SN-S4-${randomUUID().slice(0, 8)}`;

const step = (over: Record<string, unknown>) => ({ handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over });

/** 采购入库 + 销售出库：得到一台已售给终端客户的设备 */
async function soldDevice(warrantyEnd = addDays(today, 365)) {
  const serial = sn();
  const p = await admin.ok<{ id: number }>('/purchase-contracts', {
    method: 'POST',
    body: { contract_no: `PO-S4-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
  });
  await admin.ok(`/contracts/purchase/${p.id}/flow/submit`, { method: 'POST', body: {} });
  const pl = (rawDb.prepare('SELECT id FROM purchase_contract_lines WHERE contract_id = ?').get(p.id) as any).id;
  await admin.ok(`/purchase-contracts/${p.id}/inbound`, { method: 'POST', body: { contract_line_id: pl, warehouse: '主仓', serial_numbers: [serial] } });
  const s = await admin.ok<{ id: number }>('/sales-contracts', {
    method: 'POST',
    body: {
      contract_no: `SO-S4-${randomUUID().slice(0, 8)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: 'S4 医院项目',
      total_amount: 200, signed_date: today, warranty_start_date: today, warranty_end_date: warrantyEnd, lines: [{ product_model_id: productId, quantity: 1, unit_price: 200 }],
    },
  });
  await admin.ok(`/contracts/sales/${s.id}/flow/submit`, { method: 'POST', body: {} });
  const sl = (rawDb.prepare('SELECT id FROM sales_contract_lines WHERE contract_id = ?').get(s.id) as any).id;
  await admin.ok(`/sales-contracts/${s.id}/outbound`, { method: 'POST', body: { contract_line_id: sl, serial_numbers: [serial] } });
  return { serial, purchaseId: p.id, salesId: s.id, deviceId: (rawDb.prepare('SELECT id FROM devices WHERE serial_number = ?').get(serial) as any).id };
}

/** 免登录请求 */
async function anon(apiPath: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method: init.method || 'GET', headers: { 'Content-Type': 'application/json' }, body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

describe('手机端与通知（S4）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-s4-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = path.join(os.tmpdir(), `ems-s4-uploads-${randomUUID()}`);

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);
    backend.setChannelAdapters([
      double('WECHAT', (u) => Boolean(u.wx_openid)),
      double('SMS', (u) => /^1\d{10}$/.test(String(u.mobile || ''))),
      double('EMAIL', (u) => Boolean(u.email)),
    ] as any);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-S4', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-S4', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '第一人民医院', type_code: 'TERMINAL_CUSTOMER', linked_customer_ids: [customerId], primary_customer_id: customerId } })).id;
    productId = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S4-${randomUUID().slice(0, 6)}`, model_name: '智能耗材柜', bom: [], standard_price: 100 } })).id;
    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' })], settings: { change_step_seqs: 'ALL' } } });
    await admin.ok('/contract-flows/config/SALES', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' })], settings: { change_step_seqs: 'ALL' } } });

    await createUser('A', ['APPROVER']);
    await createUser('B', ['APPROVER']);
    await createUser('O', ['CONTRACT_OWNER']);
    await createUser('E', ['ENGINEER'], { data_scopes: [{ scope_type: 'TERMINAL_CUSTOMER', ref_id: terminalId }] });
    await createUser('L', ['ENGINEER']);
    await createUser('W', ['WAREHOUSE']);
    await createUser('H', ['DEPT_HEAD'], { email: 'head@example.com' });
    // A、E、H 绑定了微信；B 没绑定（必达走短信）
    for (const k of ['A', 'E', 'H']) rawDb.prepare('UPDATE users SET wx_openid = ? WHERE id = ?').run(`openid-${k}`, U[k].id);
    await admin.ok('/notify-settings', { method: 'PUT', body: { after_sales_phone: '400-800-1234', ops_lead_user_id: U.L.id } });
    // 把之前产生的事件处理掉，避免影响下面的计数
    await backend.runDispatcherOnce(WORK);
    clearSent();
  });

  afterAll(() => {
    backend.setChannelAdapters(null);
    try {
      rawDb?.close();
      backend.stopServer();
      backend.closeDb();
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
      }
    }
  });

  it('流程事件 → 消息中心 → 10 分钟合并后推送一条；消息可标为已读', async () => {
    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '部门审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [U.A.id] })], settings: { change_step_seqs: 'ALL' } } });
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
      const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
        method: 'POST',
        body: { contract_no: `PO-N-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
      });
      await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
      ids.push(c.id);
    }
    await backend.runDispatcherOnce(WORK);
    const mine = notes(U.A.id).filter((n) => n.rule_code === 'FLOW_TASK_ARRIVED');
    expect(mine).toHaveLength(2);
    expect(mine[0].title).toContain('待你处理');
    expect(mine[0].link_path).toMatch(/^#\/task\/\d+$/);
    const d = deliveries(U.A.id).filter((x) => x.channel === 'WECHAT');
    expect(d).toHaveLength(1);
    expect(JSON.parse(d[0].notification_ids)).toHaveLength(2);
    expect(sent).toHaveLength(0); // 合并窗口内未发送

    await backend.runDispatcherOnce(new Date(WORK.getTime() + 11 * 60_000));
    expect(sent.filter((s) => s.user_id === U.A.id)).toEqual([expect.objectContaining({ channel: 'WECHAT', title: '你有 2 条审批与流程提醒' })]);
    expect(deliveries(U.A.id)[0].status).toBe('SENT');

    const center = await U.A.client.ok<any>('/notifications?unread=1');
    expect(center.unread).toBeGreaterThanOrEqual(2);
    expect(center.unread_by_category.FLOW).toBeGreaterThanOrEqual(2);
    await U.A.client.ok('/notifications/read', { method: 'POST', body: { all: true } });
    expect((await U.A.client.ok<any>('/notifications?unread=1')).items).toHaveLength(0);
    // 别人看不到我的消息
    expect((await U.O.client.ok<any>('/notifications')).items.some((n: any) => n.rule_code === 'FLOW_TASK_ARRIVED')).toBe(false);
    clearSent();
  });

  it('免打扰时段的普通消息不推送，并入次日早报；早报没有内容的人不发', async () => {
    const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-Q-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
    });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
    const night = bj(today, '22:00');
    const before = deliveries(U.A.id).length;
    await backend.runDispatcherOnce(night);
    const held = notes(U.A.id).at(-1);
    expect(held.held_by_quiet).toBe(1);
    expect(deliveries(U.A.id)).toHaveLength(before);

    const morning = bj(addDays(today, 1), '08:30');
    await backend.runDigest('DAILY', morning);
    const digest = notes(U.A.id).find((n) => n.rule_code === 'DIGEST_DAILY');
    expect(digest.title).toMatch(/^早报：待我处理 \d+ 项/);
    expect(digest.content).toContain('昨晚有 1 条消息');
    await backend.runDispatcherOnce(morning);
    expect(sent.some((s) => s.user_id === U.A.id && s.title.startsWith('早报'))).toBe(true);
    // 工程师 L 没有待办、没有负责的合同：不发早报
    expect(notes(U.L.id).some((n) => n.rule_code === 'DIGEST_DAILY')).toBe(false);
    clearSent();
  });

  it('必达：加急合同的环节到达立即推送；未绑定微信改发短信；微信最终失败补发短信', async () => {
    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '部门审批', kind: 'APPROVE', handler_type: 'USERS', handler_user_ids: [U.B.id] })], settings: { change_step_seqs: 'ALL' } } });
    const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-U-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
    });
    await U.O.client.ok(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: { urgent: true } });
    // 夜里也照发（必达不受免打扰限制）
    await backend.runDispatcherOnce(bj(today, '23:00'));
    const urgentNote = notes(U.B.id).at(-1);
    expect(urgentNote.urgent).toBe(1);
    expect(urgentNote.title).toContain('【加急】');
    expect(sent.filter((s) => s.user_id === U.B.id)).toEqual([expect.objectContaining({ channel: 'SMS', mobile: U.B.mobile })]);
    clearSent();

    // 绑定微信但微信一直失败：1、5、30 分钟后重试，第 4 次失败后补发短信
    rawDb.prepare(`INSERT INTO domain_events (event_type, biz_type, biz_id, receiver_ids, urgent, payload_json, created_at) VALUES ('FORWARDED', 'PURCHASE_CONTRACT', ?, ?, 0, ?, ?)`)
      .run(c.id, JSON.stringify([U.A.id]), JSON.stringify({ contract_type: 'PURCHASE', contract_id: c.id, contract_no: 'PO-X', step_name: '部门审批' }), new Date().toISOString());
    fail.WECHAT = true;
    try {
      let t = WORK.getTime() + 60 * 60_000;
      await backend.runDispatcherOnce(new Date(t));
      for (const wait of [60_000, 5 * 60_000, 30 * 60_000]) {
        t += wait;
        await backend.runDispatcherOnce(new Date(t));
      }
    } finally {
      fail.WECHAT = false;
    }
    const forwarded = deliveries(U.A.id).filter((d) => d.must_reach === 1);
    expect(forwarded.map((d) => [d.channel, d.status, d.attempts])).toEqual([['WECHAT', 'FAILED', 4], ['SMS', 'SENT', 1]]);
    expect(forwarded[0].last_error).toBe('模拟微信失败');
    expect(sent.filter((x) => x.user_id === U.A.id)).toEqual([expect.objectContaining({ channel: 'SMS', title: '超时转交：「部门审批」' })]);
    clearSent();
  });

  it('提醒规则只控制提醒：关闭后不再产生消息；非管理员不能修改', async () => {
    expect((await U.A.client.call('/reminder-rules/FLOW_COMMENT', { method: 'PUT', body: { enabled: false } })).status).toBe(403);
    const rules = await admin.ok<any>('/reminder-rules');
    expect(rules.rules.find((r: any) => r.code === 'REPAIR_NOT_ACCEPTED').param_labels.hours).toBe('超过多少小时');
    expect(rules.channels.map((c: any) => c.channel)).toEqual(['WECHAT', 'SMS', 'EMAIL']);
    await admin.ok('/reminder-rules/FLOW_APPROVED', { method: 'PUT', body: { enabled: false } });
    try {
      await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' })], settings: { change_step_seqs: 'ALL' } } });
      const c = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
        method: 'POST',
        body: { contract_no: `PO-R-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 100, created_at: today, lines: [{ product_model_id: productId, quantity: 1, unit_price: 100 }] },
      });
      const axis = await U.O.client.ok<any>(`/contracts/purchase/${c.id}/flow/submit`, { method: 'POST', body: {} });
      expect(axis.contract.audit_status).toBe('APPROVED'); // 业务照常
      await backend.runDispatcherOnce(WORK);
      expect(notes(U.O.id).some((n) => n.rule_code === 'FLOW_APPROVED' && n.biz_id === c.id)).toBe(false);
      // 发起人本人审批自动通过：已办结的待办不再提醒“待你处理”
      expect(notes(U.O.id).some((n) => n.rule_code === 'FLOW_TASK_ARRIVED' && n.biz_id === c.id)).toBe(false);
    } finally {
      await admin.ok('/reminder-rules/FLOW_APPROVED', { method: 'PUT', body: { enabled: true } });
    }
    expect((await admin.call('/reminder-rules/WARRANTY_DUE_7', { method: 'PUT', body: { params: { days: -1 } } })).status).toBe(400);
  });

  it('个人设置：类别关闭微信后普通消息不推送；免打扰时间可改', async () => {
    const prefs = await U.A.client.ok<any>('/me/notify-prefs');
    expect(prefs.wechat_bound).toBe(true);
    expect(prefs.quiet_start).toBe('20:00');
    await U.A.client.ok('/me/notify-prefs', { method: 'PUT', body: { categories: [{ code: 'FLOW', wechat: false, sms: false }], quiet_start: '22:00', quiet_end: '07:00' } });
    expect((await U.A.client.call('/me/notify-prefs', { method: 'PUT', body: { quiet_start: '25:00' } })).status).toBe(400);
    rawDb.prepare(`INSERT INTO domain_events (event_type, biz_type, biz_id, receiver_ids, urgent, payload_json, created_at) VALUES ('COMMENT', 'PURCHASE_CONTRACT', 1, ?, 0, '{}', ?)`)
      .run(JSON.stringify([U.A.id]), new Date().toISOString());
    const before = deliveries(U.A.id).length;
    await backend.runDispatcherOnce(bj(today, '21:00')); // 新免打扰从 22:00 开始
    expect(notes(U.A.id).at(-1).held_by_quiet).toBe(0);
    expect(deliveries(U.A.id)).toHaveLength(before);
    await U.A.client.ok('/me/notify-prefs', { method: 'PUT', body: { categories: [{ code: 'FLOW', wechat: true, sms: false }], quiet_start: '20:00', quiet_end: '08:00' } });
  });

  it('扫码与设备卡：设备码校验、原始序列号、未找到、按权限给操作；更新位置写入时间线', async () => {
    const dev = await soldDevice();
    const sig = backend.deviceCodeSig(dev.serial);
    const url = `https://ems.example.com/mobile.html#/d/${encodeURIComponent(dev.serial)}?k=${sig}`;
    expect(await U.E.client.ok<any>(`/scan/resolve?text=${encodeURIComponent(url)}`)).toMatchObject({ found: true, sn: dev.serial });
    expect((await U.E.client.call(`/scan/resolve?text=${encodeURIComponent(url.replace(/k=\w+/, 'k=AAAAAAAA'))}`)).status).toBe(404);
    expect(await U.E.client.ok<any>(`/scan/resolve?text=${encodeURIComponent(dev.serial.toLowerCase())}`)).toMatchObject({ found: true, sn: dev.serial });
    expect(await U.W.client.ok<any>('/scan/resolve?text=NOT-EXIST-1')).toMatchObject({ found: false, can_inbound: true });

    const card = await U.E.client.ok<any>(`/devices/by-sn/${encodeURIComponent(dev.serial)}/card`);
    expect(card).toMatchObject({ serial_number: dev.serial, terminal_customer_name: '第一人民医院', status_id: 'SOLD' });
    expect(card.warranty_days_left).toBe(365);
    expect(card.actions).toEqual(expect.arrayContaining(['REPAIR', 'LOCATION']));
    expect(card.actions).not.toContain('LOAN');
    expect(card.sales_contract).toBeNull(); // 工程师没有销售合同查看权限
    // 数据范围外的工程师（仅本人）看不到
    await createUser('X', ['ENGINEER'], { data_scopes: [{ scope_type: 'SELF' }] });
    expect((await U.X.client.call(`/devices/by-sn/${encodeURIComponent(dev.serial)}/card`)).status).toBe(404);
    expect(await U.X.client.ok<any>(`/scan/resolve?text=${encodeURIComponent(url)}`)).toMatchObject({ found: false });

    await U.E.client.ok(`/devices/${dev.deviceId}/location`, { method: 'POST', body: { location: '三楼 ICU 护士站' } });
    const timeline = await U.E.client.ok<any[]>(`/device-history/${encodeURIComponent(dev.serial)}`);
    expect(timeline.find((e) => e.type === 'LOCATION').description).toContain('三楼 ICU 护士站');
    expect(timeline.map((e) => e.title)).toEqual(expect.arrayContaining(['采购入库', '销售出库']));
  });

  it('医院人员免登录报修：只看白名单字段、拍照、创建工单并通知负责工程师、短信回执、重复与限流', async () => {
    const dev = await soldDevice();
    const k = backend.deviceCodeSig(dev.serial);
    expect((await anon(`/public/devices/${encodeURIComponent(dev.serial)}?k=WRONGSIG`)).status).toBe(404);
    const pub = await anon(`/public/devices/${encodeURIComponent(dev.serial)}?k=${k}`);
    expect(pub.status).toBe(200);
    expect(Object.keys(pub.data.card).sort()).toEqual([...PUBLIC_DEVICE_FIELDS].sort());
    expect(pub.data.card).toMatchObject({ unit_name: '第一人民医院', after_sales_phone: '400-800-1234', open_report_no: null });
    expect(JSON.stringify(pub.data)).not.toMatch(/contract|amount|SO-S4/);

    const form = new FormData();
    form.append('sn', dev.serial);
    form.append('k', k);
    form.append('file', new Blob([Buffer.from(TINY_PNG_BASE64, 'base64')]), '故障.png');
    const photo = await (await fetch(`${baseUrl}/public/attachments`, { method: 'POST', body: form })).json();
    expect(photo.id).toBeGreaterThan(0);

    expect((await anon('/public/repairs', { method: 'POST', body: { sn: dev.serial, k, symptom: '无法开机', reporter_name: '王护士', reporter_phone: '1234' } })).status).toBe(400);
    const r = await anon('/public/repairs', {
      method: 'POST', body: { sn: dev.serial, k, symptom: '无法开机', description: '按电源没反应', reporter_name: '王护士', reporter_phone: '13912345678', photo_ids: [photo.id] },
    });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ duplicate: false });
    expect(r.data.ticket_no).toMatch(/^BX-\d{8}-\d{3}$/);
    const ticket = rawDb.prepare('SELECT * FROM repair_tickets WHERE ticket_no = ?').get(r.data.ticket_no) as any;
    expect(ticket).toMatchObject({ source: 'PUBLIC_SCAN', customer_id: customerId, terminal_customer_id: terminalId, problem_category: null, reporter_phone: '13912345678', status_id: 'PENDING' });
    expect((rawDb.prepare('SELECT entity_id FROM attachments WHERE id = ?').get(photo.id) as any).entity_id).toBe(ticket.id);

    // 回执按真实时间排队，用不早于当前的时间发送
    await backend.runDispatcherOnce(new Date(Math.max(Date.now() + 1000, WORK.getTime())));
    const toE = notes(U.E.id).find((n) => n.rule_code === 'REPAIR_CREATED' && n.biz_id === ticket.id);
    expect(toE.title).toContain('扫码');
    expect(notes(U.L.id).some((n) => n.rule_code === 'REPAIR_CREATED' && n.biz_id === ticket.id)).toBe(false); // 有负责工程师时不打扰运维负责人
    expect(sent).toEqual(expect.arrayContaining([expect.objectContaining({ channel: 'SMS', mobile: '13912345678', title: `报修已受理 ${r.data.ticket_no}` })]));

    // 10 分钟内重复提交：返回原工单
    const again = await anon('/public/repairs', { method: 'POST', body: { sn: dev.serial, k, symptom: '无法开机', reporter_name: '王护士', reporter_phone: '13912345678' } });
    expect(again.data).toMatchObject({ duplicate: true, ticket_no: r.data.ticket_no });
    expect((await anon(`/public/devices/${encodeURIComponent(dev.serial)}?k=${k}`)).data.card.open_report_no).toBe(r.data.ticket_no);

    // 同一手机号 1 小时最多 5 次（不同设备）
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const d = await soldDevice();
      statuses.push((await anon('/public/repairs', { method: 'POST', body: { sn: d.serial, k: backend.deviceCodeSig(d.serial), symptom: '其他', reporter_name: '李', reporter_phone: '13700000001' } })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    const d6 = await soldDevice();
    const limited = await anon('/public/repairs', { method: 'POST', body: { sn: d6.serial, k: backend.deviceCodeSig(d6.serial), symptom: '其他', reporter_name: '李', reporter_phone: '13700000001' } });
    expect(limited.status).toBe(429);
    clearSent();
  });

  it('维修工单：接单 → 记录 → 完成（分类与结果必填）→ 重新打开（原因必填），状态流转受控', async () => {
    const dev = await soldDevice();
    // 电脑端创建仍须选问题分类；手机端可暂不填
    expect((await U.E.client.call('/repairs', { method: 'POST', body: { deviceSn: dev.serial, issue: '屏幕不亮' } })).status).toBe(400);
    const mobileE = new ApiClient(() => baseUrl);
    await mobileE.login(U.E.mobile, NEW_PASSWORD, 'MOBILE');
    const created = await mobileE.ok<{ id: number; ticket_no: string }>('/repairs', { method: 'POST', body: { deviceSn: dev.serial, issue: '屏幕不亮' } });
    expect(created.ticket_no).toMatch(/^BX-/);
    const id = created.id;
    expect((rawDb.prepare('SELECT source FROM repair_tickets WHERE id = ?').get(id) as any).source).toBe('MOBILE');

    expect((await mobileE.call(`/repairs/${id}/complete`, { method: 'POST', body: {} })).status).toBe(409); // 未接单
    const accepted = await mobileE.ok<any>(`/repairs/${id}/accept`, { method: 'POST', body: {} });
    expect(accepted).toMatchObject({ status_id: 'PROCESSING', technician_id: U.E.id, technician: '用户E' });
    expect((await mobileE.call(`/repairs/${id}/accept`, { method: 'POST', body: {} })).status).toBe(409);
    const noCategory = await mobileE.call(`/repairs/${id}/complete`, { method: 'POST', body: { result_notes: '已修复' } });
    expect(noCategory.status).toBe(400);
    expect(noCategory.data.error).toBe('请先选择问题分类');
    await mobileE.ok(`/repairs/${id}/progress`, { method: 'POST', body: { problem_category: 'HARDWARE', fault_reason: '背光板损坏', parts_replaced: '背光板', repair_cost: 80 } });
    expect((await mobileE.call(`/repairs/${id}/complete`, { method: 'POST', body: {} })).data.error).toBe('请填写结果说明');
    const done = await mobileE.ok<any>(`/repairs/${id}/complete`, { method: 'POST', body: { result_notes: '更换背光板后正常' } });
    expect(done.status_id).toBe('COMPLETED');
    expect(done.completed_at).toBeTruthy();
    // S6：手机报修默认现场维修，修好不回库（设备仍为已售出）
    expect(done.repair_mode).toBe('ONSITE');
    expect((rawDb.prepare('SELECT status_id FROM devices WHERE id = ?').get(dev.deviceId) as any).status_id).toBe('SOLD');

    expect((await mobileE.call(`/repairs/${id}/reopen`, { method: 'POST', body: {} })).data.error).toBe('请填写重新打开的原因');
    const reopened = await mobileE.ok<any>(`/repairs/${id}/reopen`, { method: 'POST', body: { reason: '第二天又不亮了' } });
    expect(reopened).toMatchObject({ status_id: 'PROCESSING', reopen_count: 1 });
    expect((rawDb.prepare('SELECT status_id FROM devices WHERE id = ?').get(dev.deviceId) as any).status_id).toBe('SOLD');
    const logs = rawDb.prepare(`SELECT description FROM operation_logs WHERE entity_type = 'REPAIR_TICKET' AND entity_id = ? ORDER BY id`).all(id) as any[];
    expect(logs.every((l) => l.description.includes('（手机）'))).toBe(true);
    const timeline = await U.E.client.ok<any[]>(`/device-history/${encodeURIComponent(dev.serial)}`);
    expect(timeline.some((e) => e.title === '维修重新打开' && e.description.includes('第二天又不亮了'))).toBe(true);
    await backend.runDispatcherOnce(WORK);
    expect(notes(U.L.id).some((n) => n.rule_code === 'REPAIR_REOPENED' && n.biz_id === id)).toBe(true);

    // 旧状态接口同样受控：不能退回待处理
    expect((await U.E.client.call(`/repairs/${id}/status`, { method: 'PUT', body: { status: '待处理' } })).status).toBe(409);
  });

  it('每日扫描：维保到期与维修未接单各提醒一次（重复扫描不重复）', async () => {
    const dev = await soldDevice(addDays(today, 5));
    const ticket = await U.E.client.ok<{ id: number }>('/repairs', { method: 'POST', body: { deviceSn: dev.serial, issue: '扫码失败', problem_category: 'SOFTWARE' } });
    rawDb.prepare('UPDATE repair_tickets SET reported_at = ? WHERE id = ?').run(new Date(Date.now() - 5 * 3_600_000).toISOString(), ticket.id);
    for (let i = 0; i < 2; i++) {
      backend.runNotifyScan(new Date());
      await backend.runDispatcherOnce(WORK);
    }
    const warranty = notes(U.L.id).filter((n) => n.rule_code === 'WARRANTY_DUE_7' && n.biz_id === dev.salesId);
    expect(warranty).toHaveLength(1);
    expect(warranty[0].title).toBe('维保 5 天后到期');
    expect(notes(1).some((n) => n.rule_code === 'WARRANTY_DUE_7' && n.biz_id === dev.salesId)).toBe(true); // 合同负责人（admin）
    const waiting = notes(U.L.id).filter((n) => n.rule_code === 'REPAIR_NOT_ACCEPTED' && n.biz_id === ticket.id);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].link_path).toBe(`#/repair/${ticket.id}`);
  });

  it('首页：待办分组、待接单维修、消息未读数、按权限的快捷入口', async () => {
    const homeE = await U.E.client.ok<any>('/mobile/home');
    const repairTodos = [...homeE.todos.overdue, ...homeE.todos.today, ...homeE.todos.other].filter((t: any) => t.kind === 'REPAIR');
    expect(repairTodos.length).toBeGreaterThan(0);
    expect(homeE.shortcuts).toMatchObject({ scan: true, repair: true, receipt: false, stock_in: false });
    expect(homeE.unread).toBeGreaterThan(0);
    const homeB = await U.B.client.ok<any>('/mobile/home');
    const flow = [...homeB.todos.overdue, ...homeB.todos.today, ...homeB.todos.other].filter((t: any) => t.kind === 'FLOW_TASK');
    expect(flow.length).toBeGreaterThan(0);
    const ref = await U.B.client.ok<any>(`/mobile/task-ref/${flow[0].id}`);
    expect(ref).toMatchObject({ contract_type: 'PURCHASE', status: 'PENDING', mine: true });
    // 审批人通过待办能看合同摘要（含金额）
    const summary = await U.B.client.ok<any>(`/mobile/contracts/purchase/${ref.contract_id}/summary`);
    expect(summary.contract.total_amount).toBe(100);
    expect(summary.lines).toHaveLength(1);
    expect((await U.E.client.call(`/mobile/contracts/purchase/${ref.contract_id}/summary`)).status).toBe(404);
  });

  it('手机出入库：待入库合同与剩余数量；扫码校验；同一请求号重复提交只入库一次（幂等）', async () => {
    const p = await admin.ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-M-${randomUUID().slice(0, 8)}`, supplier_id: supplierId, total_amount: 300, created_at: today, lines: [{ product_model_id: productId, quantity: 3, unit_price: 100 }] },
    });
    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' })], settings: { change_step_seqs: 'ALL' } } });
    await admin.ok(`/contracts/purchase/${p.id}/flow/submit`, { method: 'POST', body: {} });
    const tasks = await U.W.client.ok<any>('/mobile/stock-tasks?direction=IN');
    const entry = tasks.contracts.find((c: any) => c.contract_id === p.id);
    expect(entry.lines[0]).toMatchObject({ quantity: 3, done: 0, remaining: 3 });
    expect((await U.E.client.call('/mobile/stock-tasks?direction=IN')).status).toBe(403);
    const existing = (rawDb.prepare(`SELECT serial_number FROM devices WHERE status_id = 'SOLD' LIMIT 1`).get() as any).serial_number;
    expect((await U.W.client.ok<any>(`/mobile/stock-check?direction=IN&sn=${encodeURIComponent(existing)}`)).ok).toBe(false);
    expect((await U.W.client.ok<any>(`/mobile/stock-check?direction=OUT&sn=${encodeURIComponent(existing)}`)).message).toContain('不在库');

    const requestId = randomUUID();
    const serials = [sn(), sn()];
    // 校验失败不记录：改正后用同一请求号重试会重新执行
    const invalid = await fetch(`${baseUrl}/purchase-contracts/${p.id}/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId, cookie: U.W.client.cookie },
      body: JSON.stringify({ contract_line_id: entry.lines[0].id, warehouse: '主仓', serial_numbers: [serials[0], serials[0]] }),
    });
    expect(invalid.status).toBe(400);
    const post = () => fetch(`${baseUrl}/purchase-contracts/${p.id}/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId, cookie: U.W.client.cookie },
      body: JSON.stringify({ contract_line_id: entry.lines[0].id, warehouse: '主仓', serial_numbers: serials }),
    });
    const first = await post();
    const second = await post();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers.get('x-idempotent-replay')).toBe('1');
    expect(await second.json()).toEqual(await first.json());
    expect((rawDb.prepare(`SELECT COUNT(*) AS n FROM stock_documents WHERE contract_id = ? AND business_type = 'PURCHASE_IN'`).get(p.id) as any).n).toBe(1);
    expect((rawDb.prepare('SELECT delivered_quantity FROM purchase_contract_lines WHERE id = ?').get(entry.lines[0].id) as any).delivered_quantity).toBe(2);

    // 入库后打印本批标签
    const labels = await U.W.client.ok<any>('/device-labels', { method: 'POST', body: { serial_numbers: serials } });
    expect(labels.count).toBe(2);
    expect(labels.html).toContain('<svg');
    expect(labels.html).toContain('售后 400-800-1234');
    expect((rawDb.prepare('SELECT qr_printed_at FROM devices WHERE serial_number = ?').get(serials[0]) as any).qr_printed_at).toBeTruthy();
  });

  it('周报：部门负责人收到卡点周报（微信 + 邮件）', async () => {
    clearSent();
    const monday = (() => {
      let d = today;
      while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1);
      return d;
    })();
    await backend.runDigest('WEEKLY', bj(monday, '09:00'));
    await backend.runDispatcherOnce(bj(monday, '09:00'));
    const weekly = notes(U.H.id).find((n) => n.rule_code === 'DIGEST_WEEKLY');
    expect(weekly.title).toContain('卡点周报');
    expect(sent.filter((s) => s.user_id === U.H.id).map((s) => s.channel).sort()).toEqual(['EMAIL', 'WECHAT']);
  });

  it('微信：未在微信内打开不能绑定；解绑后手机端会话立即失效', async () => {
    expect((await anon('/wechat/status')).data).toEqual({ enabled: false });
    expect((await U.O.client.call('/wechat/bind', { method: 'POST', body: {} })).status).toBe(400);
    rawDb.prepare('UPDATE users SET wx_openid = ? WHERE id = ?').run('openid-O', U.O.id);
    const phone = new ApiClient(() => baseUrl);
    await phone.login(U.O.mobile, NEW_PASSWORD, 'MOBILE');
    expect((await phone.call('/mobile/home')).status).toBe(200);
    expect((await U.A.client.call('/wechat/unbind', { method: 'POST', body: { user_id: U.O.id } })).status).toBe(403);
    await U.O.client.ok('/wechat/unbind', { method: 'POST', body: {} });
    expect((rawDb.prepare('SELECT wx_openid FROM users WHERE id = ?').get(U.O.id) as any).wx_openid).toBeNull();
    expect((await phone.call('/mobile/home')).status).toBe(401);
    expect((await U.O.client.call('/mobile/home')).status).toBe(200); // 电脑端会话不受影响
  });
});
