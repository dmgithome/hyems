import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { BATCH_LIMIT, batchSkipReason, normalizeBatchIds, parseInspectionConfirmMode, validateConfirmBatch } from '../shared/domain/siteOps';
import { ApiClient, TINY_PNG_BASE64 } from './helpers/client';

// 巡查养护一键批量（WP2）：批量完成（跳过原因、权限）、按批院方确认（签名、短信一个链接、重发 / 提醒按批、异议、作废转移链接、
// 未确认关闭）、无需院方确认设置、批量改派 / 调整日期、考核第 36 项与月报第 3 项
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let uploadDir = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const thisMonth = today.slice(0, 7);
const admin = new ApiClient(() => baseUrl);
const anon = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; client: ApiClient }> = {};
let mobileSeq = 0;
let rootDeptId = 0;
let customerId = 0;
const products: Record<string, number> = {};
const hospitals: Record<string, { id: number; location: number }> = {};
let planSeq = 0;

async function createUser(key: string, roles: string[]) {
  const mobile = `135${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', { method: 'POST', body: { display_name: `批量${key}`, mobile, department_id: rootDeptId, roles } });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, client };
}

async function createHospital(key: string, phone: string) {
  const id = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: `批量医院-${key}` } })).id;
  await admin.ok(`/site-profiles/${id}`, { method: 'PUT', body: { hospital_owner_name: `${key}主任`, hospital_owner_phone: phone, engineer_id: U.E.id } });
  const location = (await admin.ok<any>('/site-locations', { method: 'POST', body: { terminal_customer_id: id, campus: '本部', building_floor: '1F', dept_name: `${key}科`, dept_type: 'OR', spot: '护士站' } })).id;
  hospitals[key] = { id, location };
}

/** 直接造一台在医院使用中的设备（S6 运行状态；库存走法在 S5 测试覆盖） */
const makeDevice = (category: string, hospital: string, status = 'IN_USE') => {
  const sn = `SN-WP2-${randomUUID().slice(0, 8)}`;
  rawDb.prepare(`INSERT INTO devices (serial_number, product_model_id, model_name, status_id, status_name, operation_status, site_location_id, commissioned_at) VALUES (?, ?, ?, 'SOLD', '已售', ?, ?, ?)`)
    .run(sn, products[category], `${category} 设备`, status, hospitals[hospital].location, addDays(today, -40));
  return Number((rawDb.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any).id);
};
const makePlan = (deviceId: number, kind: string, engineer: string, hospital: string) => {
  const no = `JH-WP2-${String(++planSeq).padStart(4, '0')}`;
  rawDb.prepare(`INSERT INTO maintenance_plans (plan_no, device_id, terminal_customer_id, kind, period, plan_date, due_date, engineer_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`)
    .run(no, deviceId, hospitals[hospital].id, kind, `${thisMonth}-${no}`, today, addDays(today, 10), U[engineer].id, new Date().toISOString());
  return Number((rawDb.prepare('SELECT id FROM maintenance_plans WHERE plan_no = ?').get(no) as any).id);
};
const plan = (id: number) => rawDb.prepare('SELECT * FROM maintenance_plans WHERE id = ?').get(id) as any;
const rec = (id: number) => rawDb.prepare('SELECT * FROM inspection_records WHERE id = ?').get(id) as any;
const confirmRows = (recordId: number) => rawDb.prepare(`SELECT * FROM site_confirmations WHERE biz_type = 'INSPECTION' AND biz_id = ? ORDER BY id`).all(recordId) as any[];
const smsCount = (phone: string) => Number((rawDb.prepare('SELECT COUNT(*) AS n FROM notification_deliveries WHERE user_id = 0 AND target = ?').get(phone) as any).n);
const smsToken = (phone: string) => {
  const r = rawDb.prepare('SELECT content FROM notification_deliveries WHERE user_id = 0 AND target = ? ORDER BY id DESC LIMIT 1').get(phone) as any;
  return /#\/c\/([A-Za-z0-9_-]+)/.exec(r?.content ?? '')?.[1] ?? '';
};
const events = (type: string) => rawDb.prepare('SELECT * FROM domain_events WHERE event_type = ? ORDER BY id').all(type) as any[];
const upload = (client: ApiClient, entityId: number) =>
  client.ok<{ id: number }>('/attachments', { method: 'POST', body: { entity_type: 'SITE_RECORD', entity_id: entityId, kind: 'SITE_SIGNATURE', file_name: 'sign.png', data_base64: TINY_PNG_BASE64 } });
const batchComplete = (client: ApiClient, planIds: number[], note?: string) =>
  client.ok<{ completed: any[]; skipped: any[]; confirm_mode: string }>('/inspection-records/batch-complete', { method: 'POST', body: { plan_ids: planIds, note } });
const recordOf = (out: { completed: any[] }, planId: number) => out.completed.find((c) => c.plan_id === planId)?.record_id as number;

describe('巡查养护一键批量（WP2）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-wp2-${randomUUID()}.db`);
    uploadDir = path.join(os.tmpdir(), `ems-wp2-uploads-${randomUUID()}`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'on';
    process.env.EMS_ADMIN_MOBILE = '13800000000';
    process.env.EMS_ADMIN_PASSWORD = 'Admin12345';
    process.env.EMS_UPLOAD_DIR = uploadDir;

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as any).port}/api`;
    rawDb = new Database(dbPath);

    await admin.login('13800000000', 'Admin12345');
    rootDeptId = (await admin.ok<any[]>('/departments')).find((d) => d.parent_id === null).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-WP2', type_code: 'CUSTOMER' } })).id;
    await createUser('E', ['ENGINEER']);
    await createUser('E2', ['ENGINEER']);
    await createUser('L', ['ENGINEER']);
    await createUser('S', ['SITE_STAFF']);
    await admin.ok('/notify-settings', { method: 'PUT', body: { ops_lead_user_id: U.L.id } });
    for (const cat of ['GZ', 'GW', 'SJ']) {
      products[cat] = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `WP2-${cat}-${randomUUID().slice(0, 4)}`, model_name: `${cat} 柜`, bom: [], standard_price: 1000 } })).id;
      await admin.ok(`/products/${products[cat]}/device-category`, { method: 'PUT', body: { device_category: cat } });
    }
    // GW 月度巡查加一项数值项：须现场填写，不能一键完成
    await admin.ok('/check-items', { method: 'POST', body: { device_category: 'GW', kind: 'MONTHLY', name: '柜内温度', result_type: 'NUMBER', unit: '℃', range_min: 2, range_max: 30 } });
    await createHospital('甲', '13900000101');
    await createHospital('乙', '13900000102');
    await createHospital('丙', '13900000103');
    await createHospital('丁', '13900000104');
    // 默认不需要院方确认；本文件覆盖“需要院方确认”的按批确认，先改为 BATCH
    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'BATCH' } });
  });

  afterAll(() => {
    try {
      rawDb?.close();
      backend.stopServer();
      backend.closeDb();
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(`${dbPath}${suffix}`); } catch {}
      }
      try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
    }
  });

  let signBatch: number[] = [];
  let otherHospitalRecord = 0;
  let leadRecord = 0;

  it('批量完成：全部正常生成记录并提交，数值项 / 传感器比对 / 停用 / 非执行人 / 已完成跳过并说明原因', async () => {
    const p1 = makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲');
    const p2 = makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲');
    const p3 = makePlan(makeDevice('GZ', '甲'), 'QUARTERLY', 'E', '甲');
    const pNum = makePlan(makeDevice('GW', '甲'), 'MONTHLY', 'E', '甲');
    const pSensor = makePlan(makeDevice('SJ', '甲'), 'SENSOR', 'E', '甲');
    const pOther = makePlan(makeDevice('GZ', '乙'), 'MONTHLY', 'E', '乙');
    const pSuspended = makePlan(makeDevice('GZ', '甲', 'SUSPENDED'), 'MONTHLY', 'E', '甲');
    const pE2 = makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E2', '甲');
    const seenBefore = rawDb.prepare('SELECT last_seen_at FROM devices WHERE id = ?').get(plan(p1).device_id) as any;

    // 驻场有巡查权限，但不是甲院驻场：不能执行甲院的计划（跳过并说明）
    const notStaff = await batchComplete(U.S.client, [p1]);
    expect(notStaff.completed).toHaveLength(0);
    expect(notStaff.skipped[0].reason).toBe('只有执行人、本院驻场或运维负责人可以执行');
    expect((await U.E.client.call('/inspection-records/batch-complete', { method: 'POST', body: { plan_ids: [] } })).status).toBe(400);

    const out = await batchComplete(U.E.client, [p1, p2, p3, pNum, pSensor, pOther, pSuspended, pE2, 999999], '月度例行巡查');
    expect(out.confirm_mode).toBe('BATCH');
    expect(out.completed.map((c) => c.plan_id).sort()).toEqual([p1, p2, p3, pOther].sort());
    const reason = (id: number) => out.skipped.find((s) => s.plan_id === id)?.reason as string;
    expect(reason(pNum)).toContain('数值项须现场填写：柜内温度');
    expect(reason(pSensor)).toContain('传感器比对');
    expect(reason(pSuspended)).toContain('运行状态为“停用”');
    expect(reason(pE2)).toBe('只有执行人、本院驻场或运维负责人可以执行');
    expect(reason(999999)).toBe('计划不存在');
    expect(out.skipped.find((s) => s.plan_id === pNum)).toMatchObject({ kind: 'MONTHLY', terminal_customer_id: hospitals.甲.id });

    const r1 = rec(recordOf(out, p1));
    expect(r1).toMatchObject({ status: 'PENDING_CONFIRM', outcome: 'ALL_OK', entry_mode: 'BATCH', engineer_id: U.E.id, plan_id: p1, note: '月度例行巡查', terminal_customer_id: hospitals.甲.id });
    expect(plan(p1)).toMatchObject({ status: 'DONE', record_id: r1.id });
    const results = rawDb.prepare('SELECT result FROM inspection_results WHERE record_id = ?').all(r1.id) as any[];
    expect(results.length).toBe(JSON.parse(r1.items_snapshot_json).length);
    expect(results.every((x) => x.result === 'OK')).toBe(true);
    // 批量完成没有扫码，不算“当年已见”
    expect(rawDb.prepare('SELECT last_seen_at FROM devices WHERE id = ?').get(plan(p1).device_id)).toEqual(seenBefore);
    // 跳过的计划不变
    expect(plan(pNum).status).toBe('PENDING');
    // 记录视图、列表、打印显示批量标记
    expect((await U.E.client.ok<any>(`/inspection-records/${r1.id}`)).entry_mode).toBe('BATCH');
    expect((await U.E.client.ok<any[]>('/inspection-records?mine=1')).find((x) => x.id === r1.id).entry_mode).toBe('BATCH');
    const printed = await fetch(`${baseUrl}/inspection-records/${r1.id}/print`, { headers: { cookie: U.E.client.cookie } }).then((r) => r.text());
    expect(printed).toContain('一键批量完成');

    // 已完成的计划再批量：跳过；运维负责人可以完成别人的计划，记录执行人是本人
    const again = await batchComplete(U.E.client, [p1]);
    expect(again.completed).toHaveLength(0);
    expect(again.skipped[0].reason).toBe('计划已完成或已取消');
    const byLead = await batchComplete(U.L.client, [pE2]);
    leadRecord = recordOf(byLead, pE2);
    expect(rec(leadRecord)).toMatchObject({ engineer_id: U.L.id, entry_mode: 'BATCH' });

    // 已有执行中的记录：跳过
    const pDraft = makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲');
    await U.E.client.ok('/inspection-records/start', { method: 'POST', body: { plan_id: pDraft, device_id: plan(pDraft).device_id } });
    expect((await batchComplete(U.E.client, [pDraft])).skipped[0].reason).toContain('已有执行中的记录');

    signBatch = [recordOf(out, p1), recordOf(out, p2), recordOf(out, p3)];
    otherHospitalRecord = recordOf(out, pOther);
  });

  it('按批现场签名：一次签名确认整批，共用批号与签名附件；跨医院、不在待确认、非处理人被拒', async () => {
    const sign = await upload(U.E.client, signBatch[0]);
    const body = (ids: number[]) => ({ biz_type: 'INSPECTION', biz_ids: ids, mode: 'SIGNATURE', signer_name: '甲主任', signature_attachment_id: sign.id });
    const cross = await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: body([...signBatch, otherHospitalRecord]) });
    expect(cross.status).toBe(400);
    expect(cross.data.error).toBe('一次确认的记录须属于同一家医院');
    // 运维负责人完成的记录：工程师不是处理人
    expect((await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: body([signBatch[0], leadRecord]) })).status).toBe(403);
    expect((await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: { ...body(signBatch), biz_type: 'REPAIR' } })).status).toBe(400);
    expect((await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: { ...body(signBatch), signer_name: '' } })).status).toBe(400);

    const res = await U.E.client.ok<any>('/site-confirmations/batch', { method: 'POST', body: body(signBatch) });
    expect(res).toMatchObject({ mode: 'SIGNATURE', count: 3 });
    expect(res.batch_no).toMatch(/^QR-\d{8}-\d{3}$/);
    for (const id of signBatch) {
      expect(rec(id).status).toBe('CONFIRMED');
      expect(confirmRows(id)).toEqual([expect.objectContaining({ mode: 'SIGNATURE', status: 'CONFIRMED', batch_no: res.batch_no, signature_attachment_id: sign.id, signer_name: '甲主任' })]);
    }
    const list = await U.E.client.ok<any[]>(`/site-confirmations?biz_type=INSPECTION&biz_id=${signBatch[1]}`);
    expect(list[0].batch_size).toBe(3);
    // 已确认的不能再确认
    const done = await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: body(signBatch) });
    expect(done.status).toBe(409);
    // 单条确认仍可用（一条的批）
    const sign2 = await upload(U.E.client, otherHospitalRecord);
    const single = await U.E.client.ok<any[]>('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: otherHospitalRecord, mode: 'SIGNATURE', signer_name: '乙主任', signature_attachment_id: sign2.id } });
    expect(single.at(-1)).toMatchObject({ status: 'CONFIRMED', batch_size: 1 });
  });

  it('按批短信：整批一条短信、一个链接；确认页列出每条；重发与提醒按批各一次；确认作用于整批', async () => {
    const plans = [0, 1, 2].map(() => makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲'));
    const out = await batchComplete(U.E.client, plans);
    const ids = plans.map((p) => recordOf(out, p));
    const phone = '13900000201';
    const before = smsCount(phone);
    const res = await U.E.client.ok<any>('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids, mode: 'SMS', phone } });
    expect(res).toMatchObject({ mode: 'SMS', count: 3 });
    expect(smsCount(phone)).toBe(before + 1);
    const rows = ids.flatMap(confirmRows);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.batch_no)).size).toBe(1);
    expect(rows.filter((r) => r.token_hash)).toHaveLength(1);
    // 同批再发短信：409
    expect((await U.E.client.call('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids, mode: 'SMS', phone } })).status).toBe(409);

    const t1 = smsToken(phone);
    const view = await anon.ok<any>(`/public/confirm/${t1}`);
    expect(view.count).toBe(3);
    expect(view.records).toHaveLength(3);
    expect(view.title).toBe('巡查养护记录 3 条');
    expect(view.hospital).toBe('批量医院-甲');
    expect(view.records[0].lines[0]).toContain('全部正常');
    expect(JSON.stringify(view)).not.toContain(phone);

    // 7 天后调度：整批重发一次（一条短信、旧链接失效）、提醒一次
    const reminders = events('SITE_CONFIRM_PENDING').length;
    const later = new Date(Date.now() + 7 * 86_400_000);
    expect(backend.siteServices.confirm.runScheduler(later)).toMatchObject({ resent: 1, reminded: 1 });
    expect(smsCount(phone)).toBe(before + 2);
    expect(events('SITE_CONFIRM_PENDING')).toHaveLength(reminders + 1);
    expect(JSON.parse(events('SITE_CONFIRM_PENDING').at(-1).payload_json)).toMatchObject({ count: 3 });
    expect(backend.siteServices.confirm.runScheduler(later)).toMatchObject({ resent: 0, reminded: 0 });
    expect((await anon.call(`/public/confirm/${t1}`)).status).toBe(410);
    const t2 = smsToken(phone);

    // 手动重发：整批一条
    const firstRow = confirmRows(ids[1])[0];
    expect((await U.E2.client.call(`/site-confirmations/${firstRow.id}/resend`, { method: 'POST', body: {} })).status).toBe(403);
    await U.E.client.ok(`/site-confirmations/${firstRow.id}/resend`, { method: 'POST', body: {} });
    expect(smsCount(phone)).toBe(before + 3);
    expect((await anon.call(`/public/confirm/${t2}`)).status).toBe(410);
    const t3 = smsToken(phone);

    const act = await anon.ok<any>(`/public/confirm/${t3}`, { method: 'POST', body: { action: 'CONFIRM', signer_name: '甲主任' } });
    expect(act.message).toBe('已确认 3 条记录，谢谢');
    for (const id of ids) {
      expect(rec(id).status).toBe('CONFIRMED');
      expect(confirmRows(id)[0]).toMatchObject({ status: 'CONFIRMED', signer_name: '甲主任', token_hash: null });
    }
    expect((await anon.call(`/public/confirm/${t3}`, { method: 'POST', body: { action: 'CONFIRM' } })).status).toBe(410);
  });

  it('按批短信：异议整批一条通知；作废一条时链接转给批内其余记录；未确认关闭整批', async () => {
    const plans = [0, 1, 2, 3, 4].map(() => makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲'));
    const out = await batchComplete(U.E.client, plans);
    const ids = plans.map((p) => recordOf(out, p));

    // 异议
    const phoneA = '13900000301';
    await U.E.client.ok('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids.slice(0, 2), mode: 'SMS', phone: phoneA } });
    const objections = events('SITE_CONFIRM_OBJECTED').length;
    await anon.ok(`/public/confirm/${smsToken(phoneA)}`, { method: 'POST', body: { action: 'OBJECT', objection: '第二台标签没贴' } });
    expect(events('SITE_CONFIRM_OBJECTED')).toHaveLength(objections + 1);
    for (const id of ids.slice(0, 2)) {
      expect(rec(id).status).toBe('PENDING_CONFIRM');
      expect(confirmRows(id).at(-1)).toMatchObject({ status: 'OBJECTED', objection: '第二台标签没贴' });
    }

    // 作废持有链接的那条：其余记录仍可用原链接确认
    const phoneB = '13900000302';
    await U.E.client.ok('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids.slice(2, 4), mode: 'SMS', phone: phoneB } });
    const tB = smsToken(phoneB);
    expect(confirmRows(ids[2])[0].token_hash).toBeTruthy();
    await U.L.client.ok(`/inspection-records/${ids[2]}/void`, { method: 'POST', body: { reason: '设备录错' } });
    expect(confirmRows(ids[2])[0]).toMatchObject({ status: 'EXPIRED', token_hash: null });
    expect(confirmRows(ids[3])[0].token_hash).toBeTruthy();
    expect((await anon.ok<any>(`/public/confirm/${tB}`)).count).toBe(1);
    await anon.ok(`/public/confirm/${tB}`, { method: 'POST', body: { action: 'CONFIRM' } });
    expect(rec(ids[3]).status).toBe('CONFIRMED');
    expect(rec(ids[2]).status).toBe('VOID');

    // 未确认关闭：整批
    const phoneC = '13900000303';
    const res = await U.E.client.ok<any>('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: [ids[0], ids[1], ids[4]], mode: 'SMS', phone: phoneC } });
    const row = confirmRows(ids[4]).at(-1);
    const early = await U.E.client.call(`/site-confirmations/${row.id}/close-unconfirmed`, { method: 'POST', body: { note: '电话未接' } });
    expect(early.status).toBe(409);
    rawDb.prepare('UPDATE site_confirmations SET sent_at = ? WHERE batch_no = ?').run(new Date(Date.now() - 12 * 86_400_000).toISOString(), res.batch_no);
    await U.E.client.ok(`/site-confirmations/${row.id}/close-unconfirmed`, { method: 'POST', body: { note: '三次电话未接' } });
    for (const id of [ids[0], ids[1], ids[4]]) {
      expect(rec(id).status).toBe('UNCONFIRMED_CLOSED');
      expect(confirmRows(id).at(-1)).toMatchObject({ status: 'UNCONFIRMED_CLOSED', closed_note: '三次电话未接' });
    }
  });

  it('按批短信：其中两条改为现场签名后，第三条仍可用原链接确认', async () => {
    const plans = [0, 1, 2].map(() => makePlan(makeDevice('GZ', '甲'), 'MONTHLY', 'E', '甲'));
    const out = await batchComplete(U.E.client, plans);
    const ids = plans.map((p) => recordOf(out, p));
    const phone = '13900000304';
    await U.E.client.ok('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids, mode: 'SMS', phone } });
    const token = smsToken(phone);
    const sign = await upload(U.E.client, ids[0]);
    await U.E.client.ok('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids.slice(0, 2), mode: 'SIGNATURE', signer_name: '甲主任', signature_attachment_id: sign.id } });
    expect(confirmRows(ids[2]).at(-1)).toMatchObject({ status: 'SENT' });
    expect(confirmRows(ids[2]).at(-1).token_hash).toBeTruthy();
    expect((await anon.ok<any>(`/public/confirm/${token}`)).count).toBe(1);
    await anon.ok(`/public/confirm/${token}`, { method: 'POST', body: { action: 'CONFIRM' } });
    expect(ids.map((id) => rec(id).status)).toEqual(['CONFIRMED', 'CONFIRMED', 'CONFIRMED']);
  });

  it('批量改派、批量调整日期：沿用单条规则，不能处理的列出原因；新执行人只收到一条提醒', async () => {
    const pa = makePlan(makeDevice('GZ', '乙'), 'MONTHLY', 'E', '乙');
    const pb = makePlan(makeDevice('GZ', '乙'), 'QUARTERLY', 'E', '乙');
    const pDone = makePlan(makeDevice('GZ', '乙'), 'ANNUAL', 'E', '乙');
    rawDb.prepare(`UPDATE maintenance_plans SET status = 'DONE' WHERE id = ?`).run(pDone);

    expect((await U.E.client.call('/maintenance-plans/batch-reassign', { method: 'POST', body: { plan_ids: [pa], to_user_id: U.E2.id } })).status).toBe(400);
    // 不是乙院驻场的驻场、不是执行人的工程师：都不能改派
    const notStaff = await U.S.client.ok<any>('/maintenance-plans/batch-reassign', { method: 'POST', body: { plan_ids: [pa], to_user_id: U.E2.id, reason: 'x' } });
    expect(notStaff.updated).toHaveLength(0);
    const notMine = await U.E2.client.ok<any>('/maintenance-plans/batch-reassign', { method: 'POST', body: { plan_ids: [pa, pb], to_user_id: U.E2.id, reason: '抢活' } });
    expect(notMine.updated).toHaveLength(0);
    expect(notMine.skipped[0].reason).toBe('只有执行人、本院驻场或运维负责人可以调整计划');

    const assigned = events('PLAN_ASSIGNED').length;
    const r = await U.E.client.ok<any>('/maintenance-plans/batch-reassign', { method: 'POST', body: { plan_ids: [pa, pb, pDone], to_user_id: U.E2.id, reason: '休假' } });
    expect(r.updated.sort()).toEqual([pa, pb].sort());
    expect(r.skipped).toEqual([expect.objectContaining({ plan_id: pDone, reason: '计划已完成或已取消' })]);
    expect(plan(pa)).toMatchObject({ engineer_id: U.E2.id, adjust_reason: '改派：休假' });
    expect(events('PLAN_ASSIGNED')).toHaveLength(assigned + 1);
    expect(JSON.parse(events('PLAN_ASSIGNED').at(-1).receiver_ids)).toEqual([U.E2.id]);

    const newDue = addDays(today, 3);
    expect((await U.E2.client.call('/maintenance-plans/batch-adjust', { method: 'POST', body: { plan_ids: [pa], due_date: newDue } })).status).toBe(400);
    expect((await U.E2.client.call('/maintenance-plans/batch-adjust', { method: 'POST', body: { plan_ids: [pa], reason: 'x' } })).status).toBe(400);
    rawDb.prepare('UPDATE maintenance_plans SET plan_date = ? WHERE id = ?').run(addDays(today, 5), pb);
    const a = await U.E2.client.ok<any>('/maintenance-plans/batch-adjust', { method: 'POST', body: { plan_ids: [pa, pb, pDone], due_date: newDue, reason: '院方要求提前' } });
    expect(a.updated.sort()).toEqual([pa, pb].sort());
    expect(a.skipped.map((s: any) => s.plan_id)).toEqual([pDone]);
    expect(plan(pa)).toMatchObject({ due_date: newDue, adjust_reason: '调整：院方要求提前' });
    // 计划日晚于新截止日：一并提前
    expect(plan(pb)).toMatchObject({ due_date: newDue, plan_date: newDue });
  });

  it('设置“不需要院方确认”：提交即院方已确认并留说明；考核第 36 项、月报第 3 项按已确认计', async () => {
    const q = (h: string) => `/assessment/board?from=${thisMonth}&to=${thisMonth}&terminal_customer_id=${hospitals[h].id}`;
    const item36 = async (h: string) => (await admin.ok<any>(q(h))).rows[0].cells.find((c: any) => c.item === 36);

    // 丙：批量完成后未确认 → 缺口；按批签名后 → 达标
    const bing = [0, 1].map(() => makePlan(makeDevice('GZ', '丙'), 'MONTHLY', 'E', '丙'));
    const outBing = await batchComplete(U.E.client, bing);
    expect(await item36('丙')).toMatchObject({ status: 'GAP' });
    expect((await item36('丙')).missing[0]).toContain('有记录未经院方确认');
    const ids = bing.map((p) => recordOf(outBing, p));
    const sign = await upload(U.E.client, ids[0]);
    await U.E.client.ok('/site-confirmations/batch', { method: 'POST', body: { biz_type: 'INSPECTION', biz_ids: ids, mode: 'SIGNATURE', signer_name: '丙主任', signature_attachment_id: sign.id } });
    expect((await item36('丙')).status).toBe('OK');

    // 设置：工程师不能改；运维管理可以
    expect((await U.E.client.ok<any>('/system-settings/inspection-confirm-mode')).value).toBe('BATCH');
    expect((await U.E.client.call('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'NONE' } })).status).toBe(403);
    expect((await admin.call('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'X' } })).status).toBe(400);
    expect((await admin.ok<any>('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'NONE' } })).value).toBe('NONE');

    // 丁：批量完成即确认
    const dingDevice = makeDevice('GZ', '丁');
    const pDing = makePlan(dingDevice, 'MONTHLY', 'E', '丁');
    const outDing = await batchComplete(U.E.client, [pDing]);
    expect(outDing.confirm_mode).toBe('NONE');
    const rDing = recordOf(outDing, pDing);
    expect(rec(rDing).status).toBe('CONFIRMED');
    expect(confirmRows(rDing)).toEqual([expect.objectContaining({ mode: 'NONE', status: 'CONFIRMED', closed_note: '按设置无需院方确认' })]);
    expect((await item36('丁')).status).toBe('OK');
    const printed = await fetch(`${baseUrl}/inspection-records/${rDing}/print`, { headers: { cookie: U.E.client.cookie } }).then((r) => r.text());
    expect(printed).toContain('按设置无需院方确认');
    // 逐台扫码提交同样直接确认
    const pScan = makePlan(makeDevice('GZ', '丁'), 'QUARTERLY', 'E', '丁');
    const started = await U.E.client.ok<any>('/inspection-records/start', { method: 'POST', body: { plan_id: pScan, device_id: plan(pScan).device_id } });
    const submitted = await U.E.client.ok<any>(`/inspection-records/${started.id}/submit`, { method: 'POST', body: {} });
    expect(submitted.status).toBe('CONFIRMED');
    expect(submitted.confirmations[0]).toMatchObject({ mode: 'NONE' });
    // 已确认的记录不能再发起确认
    expect((await U.E.client.call('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: rDing, mode: 'SMS' } })).status).toBe(409);

    // 月报第 3 项：分子为当月已确认且完整的记录
    const m = await admin.ok<any>(`/monthly-reports/${thisMonth}/regenerate`, { method: 'POST', body: {} });
    const metric3 = m.metrics.find((x: any) => x.no === 3);
    const effective = rawDb.prepare(`SELECT status FROM inspection_records WHERE status IN ('PENDING_CONFIRM', 'CONFIRMED', 'UNCONFIRMED_CLOSED')`).all() as any[];
    expect(metric3.denominator).toBe(effective.length);
    expect(metric3.numerator).toBe(effective.filter((r) => r.status === 'CONFIRMED').length);

    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'BATCH' } });
  });

  it('手机设备卡：试运行 / 在用设备可“开始巡查”；没有计划的设备可临时巡查', async () => {
    const id = makeDevice('GZ', '乙');
    const sn = (rawDb.prepare('SELECT serial_number FROM devices WHERE id = ?').get(id) as any).serial_number;
    // 直接造的设备不在工程师的数据范围内，用管理员看设备卡
    const card = await admin.ok<any>(`/devices/by-sn/${encodeURIComponent(sn)}/card`);
    expect(card.operation_status).toBe('IN_USE');
    expect(card.actions).toContain('INSPECT');
    const adhoc = await U.E.client.ok<any>('/inspection-records/start', { method: 'POST', body: { device_code: sn, kind: 'MONTHLY' } });
    expect(adhoc).toMatchObject({ status: 'DRAFT', plan_id: null });
  });
});

describe('批量规则（shared/domain/siteOps）', () => {
  it('batchSkipReason：传感器比对、没有检查项、数值项不能一键完成', () => {
    expect(batchSkipReason('SENSOR', [{ name: 'a', result_type: 'OK_NG' }])).toContain('传感器比对');
    expect(batchSkipReason('MONTHLY', [])).toContain('没有配置');
    expect(batchSkipReason('MONTHLY', [{ name: '温度', result_type: 'NUMBER' }, { name: 'b', result_type: 'OK_NG' }])).toBe('有数值项须现场填写：温度');
    expect(batchSkipReason('QUARTERLY', [{ name: 'a', result_type: 'OK_NG' }, { name: 'b', result_type: 'TEXT' }])).toBeNull();
  });
  it('normalizeBatchIds：去重、正整数、上限', () => {
    expect(normalizeBatchIds([3, '3', 4])).toEqual({ ids: [3, 4], error: null });
    expect(normalizeBatchIds([]).error).toBe('请选择计划');
    expect(normalizeBatchIds('x').error).toBe('请选择计划');
    expect(normalizeBatchIds([1, -2], '记录').error).toBe('记录编号不正确');
    expect(normalizeBatchIds(Array.from({ length: BATCH_LIMIT + 1 }, (_, i) => i + 1)).error).toContain(String(BATCH_LIMIT));
  });
  it('validateConfirmBatch：须待院方确认、同一医院', () => {
    expect(validateConfirmBatch([{ id: 1, status: 'PENDING_CONFIRM', terminal_customer_id: 5 }, { id: 2, status: 'PENDING_CONFIRM', terminal_customer_id: 5 }])).toEqual([]);
    expect(validateConfirmBatch([{ id: 1, status: 'CONFIRMED', terminal_customer_id: 5, record_no: 'XC-1' }])[0].message).toBe('XC-1 不在待院方确认状态');
    expect(validateConfirmBatch([{ id: 1, status: 'PENDING_CONFIRM', terminal_customer_id: 5 }, { id: 2, status: 'PENDING_CONFIRM', terminal_customer_id: 6 }])[0].message).toBe('一次确认的记录须属于同一家医院');
    expect(parseInspectionConfirmMode('NONE')).toBe('NONE');
    expect(parseInspectionConfirmMode('BATCH')).toBe('BATCH');
    // 未设置按“不需要院方确认”
    expect(parseInspectionConfirmMode(undefined)).toBe('NONE');
  });
});
