import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { localDate } from '../shared/domain/workCalendar';
import { addDays } from '../shared/domain/paymentTerms';
import { ApiClient, TINY_PNG_BASE64 } from './helpers/client';

// 现场运维（S6）API 测试：设计文档 7 组场景
type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';
let uploadDir = '';
let rawDb: Database.Database;

const NEW_PASSWORD = 'Passw0rd2026';
const today = localDate(Date.now());
const thisMonth = today.slice(0, 7);
const nextYear = localDate(Date.now() + 365 * 86_400_000);
const [ty, tm] = thisMonth.split('-').map(Number);
const nextMonth = tm === 12 ? `${ty + 1}-01` : `${ty}-${String(tm + 1).padStart(2, '0')}`;
const bj = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
const OWNER_PHONE = '13900000001';

const admin = new ApiClient(() => baseUrl);
const anon = new ApiClient(() => baseUrl);
const U: Record<string, { id: number; name: string; client: ApiClient }> = {};
let rootDeptId = 0;
let supplierId = 0;
let customerId = 0;
let terminalId = 0;
let cabinet = 0;
let locationId = 0;
let salesId = 0;
let mobileSeq = 0;
const serials: string[] = [];
let A = '';
let B = '';
let C = '';

async function createUser(key: string, roles: string[], managerKey?: string) {
  const mobile = `136${String(++mobileSeq).padStart(8, '0')}`;
  const created = await admin.ok<{ user: any; initial_password: string }>('/users', {
    method: 'POST',
    body: { display_name: `用户${key}`, mobile, department_id: rootDeptId, roles, manager_id: managerKey ? U[managerKey].id : undefined },
  });
  const client = new ApiClient(() => baseUrl);
  await client.login(mobile, created.initial_password);
  await client.ok('/auth/change-password', { method: 'POST', body: { old_password: created.initial_password, new_password: NEW_PASSWORD } });
  U[key] = { id: created.user.id, name: `用户${key}`, client };
}

const step = (over: Record<string, unknown>) => ({ handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true, ...over });
const sn = () => `SN-S6-${randomUUID().slice(0, 8)}`;
const device = (serial: string) => rawDb.prepare('SELECT * FROM devices WHERE serial_number = ?').get(serial) as any;
const events = (type: string) => rawDb.prepare('SELECT * FROM domain_events WHERE event_type = ? ORDER BY id').all(type) as any[];
const flowTask = (contractId: number, stepName: string) =>
  rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_type = 'SALES' AND contract_id = ? AND step_name = ? ORDER BY id DESC LIMIT 1`).get(contractId, stepName) as any;
const serialMoves = (deviceId: number) => Number((rawDb.prepare('SELECT COUNT(*) AS n FROM stock_serial_moves WHERE serial_number = (SELECT serial_number FROM devices WHERE id = ?)').get(deviceId) as any)?.n ?? 0);
const upload = (client: ApiClient, entity_type: string, entity_id: number, kind = 'SITE_PHOTO') =>
  client.ok<{ id: number }>('/attachments', { method: 'POST', body: { entity_type, entity_id, kind, file_name: `${kind}.png`, data_base64: TINY_PNG_BASE64 } });
/** 最近一条发给该手机号的短信里的确认 token */
const smsToken = (phone: string) => {
  const r = rawDb.prepare(`SELECT content FROM notification_deliveries WHERE user_id = 0 AND target = ? ORDER BY id DESC LIMIT 1`).get(phone) as any;
  return /#\/c\/([A-Za-z0-9_-]+)/.exec(r?.content ?? '')?.[1] ?? '';
};
const download = async (client: ApiClient, p: string) => {
  const res = await fetch(`${baseUrl}${p}`, { headers: { cookie: client.cookie } });
  return { status: res.status, type: res.headers.get('content-type') ?? '', buf: Buffer.from(await res.arrayBuffer()) };
};

async function approveIfNeeded(type: 'purchase' | 'sales', id: number) {
  for (let i = 0; i < 5; i++) {
    const c = rawDb.prepare(`SELECT audit_status FROM ${type}_contracts WHERE id = ?`).get(id) as any;
    if (c.audit_status === 'APPROVED') return;
    const t = rawDb.prepare(`SELECT * FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ? AND status = 'PENDING' AND step_kind = 'APPROVE' ORDER BY id LIMIT 1`).get(type.toUpperCase(), id) as any;
    if (!t) break;
    const who = Object.values(U).find((u) => u.id === t.handler_id)?.client ?? admin;
    await who.ok(`/flow-tasks/${t.id}/approve`, { method: 'POST', body: {} });
  }
  expect((rawDb.prepare(`SELECT audit_status FROM ${type}_contracts WHERE id = ?`).get(id) as any).audit_status).toBe('APPROVED');
}

describe('现场运维（S6）', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-s6-${randomUUID()}.db`);
    uploadDir = path.join(os.tmpdir(), `ems-s6-uploads-${randomUUID()}`);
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
    supplierId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '供应商-S6', type_code: 'SUPPLIER' } })).id;
    customerId = (await admin.ok<{ id: number }>('/companies', { method: 'POST', body: { name: '客户-S6', type_code: 'CUSTOMER' } })).id;
    terminalId = (await admin.ok<{ id: number }>(`/companies/${customerId}/terminal-customers`, { method: 'POST', body: { name: '终端医院-S6' } })).id;
    cabinet = (await admin.ok<{ id: number }>('/products', { method: 'POST', body: { model_code: `S6-GZ-${randomUUID().slice(0, 4)}`, model_name: '高值智能柜', bom: [], standard_price: 1000 } })).id;

    await createUser('H', ['DEPT_HEAD']);
    await createUser('O', ['CONTRACT_OWNER'], 'H');
    await createUser('W', ['WAREHOUSE'], 'H');
    await createUser('E', ['ENGINEER'], 'H');
    await createUser('E2', ['ENGINEER'], 'H');
    await createUser('L', ['ENGINEER'], 'H');
    await createUser('S', ['SITE_STAFF'], 'H');
    await admin.ok('/notify-settings', { method: 'PUT', body: { ops_lead_user_id: U.L.id } });
    // 默认不需要院方确认；本文件覆盖巡查记录的院方确认（短信、异议、未确认关闭），改为需要
    await admin.ok('/system-settings/inspection-confirm-mode', { method: 'PUT', body: { value: 'BATCH' } });
    await admin.ok('/contract-flows/config/PURCHASE', { method: 'PUT', body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '全部入库', kind: 'AUTO', auto_condition: 'INBOUND_ALL' })], settings: { change_step_seqs: 'ALL' } } });
    await admin.ok('/contract-flows/config/SALES', {
      method: 'PUT',
      body: { steps: [step({ name: '审批', kind: 'APPROVE' }), step({ name: '全部出库', kind: 'AUTO', auto_condition: 'OUTBOUND_ALL' }), step({ name: '安装验收', kind: 'AUTO', auto_condition: 'ACCEPTANCE_DONE' })], settings: { change_step_seqs: 'ALL' } },
    });

    // 设备类别（产品管理）
    expect((await U.E.client.call(`/products/${cabinet}/device-category`, { method: 'PUT', body: { device_category: 'GZ' } })).status).toBe(403);
    expect((await admin.call(`/products/${cabinet}/device-category`, { method: 'PUT', body: { device_category: 'XX' } })).status).toBe(400);
    await admin.ok(`/products/${cabinet}/device-category`, { method: 'PUT', body: { device_category: 'GZ' } });

    // 采购 3 台入库
    const pc = await U.O.client.ok<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: { contract_no: `PO-S6-${randomUUID().slice(0, 6)}`, supplier_id: supplierId, total_amount: 300, created_at: today, delivery_deadline: nextYear, warranty_end_date: nextYear, lines: [{ product_model_id: cabinet, quantity: 3, unit_price: 100 }] },
    });
    await U.O.client.ok(`/contracts/purchase/${pc.id}/flow/submit`, { method: 'POST', body: {} });
    await approveIfNeeded('purchase', pc.id);
    serials.push(sn(), sn(), sn());
    [A, B, C] = serials;
    const pline = rawDb.prepare('SELECT * FROM purchase_contract_lines WHERE contract_id = ?').get(pc.id) as any;
    await U.W.client.ok(`/purchase-contracts/${pc.id}/inbound`, { method: 'POST', body: { contract_line_id: pline.id, serial_numbers: serials } });

    // 销售 2 台：验收款 100%，验收后 30 天
    const sc = await U.O.client.ok<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: {
        contract_no: `SO-S6-${randomUUID().slice(0, 6)}`, customer_id: customerId, terminal_customer_id: terminalId, project_name: 'S6 项目',
        total_amount: 400, signed_date: today, warranty_start_date: today, warranty_end_date: nextYear, lines: [{ product_model_id: cabinet, quantity: 2, unit_price: 200 }],
      },
    });
    salesId = sc.id;
    await U.O.client.ok(`/contracts/sales/${salesId}/payment-terms`, {
      method: 'PUT', body: { terms: [{ name_code: 'ACCEPTANCE', name: '验收款', ratio: 100, amount: 400, trigger_event: 'ACCEPTANCE', offset_days: 30, invoice_rule: 'INVOICE_FIRST' }] },
    });
    await U.O.client.ok(`/contracts/sales/${salesId}/flow/submit`, { method: 'POST', body: {} });
    await approveIfNeeded('sales', salesId);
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

  it('1. 出库 → 安装验收（不通过重验、有条件通过、撤销、再通过）→ 设备在用、维保截止、S2 环节、S3 款项', async () => {
    // 档案缺责任人不能验收
    const noProfile = await U.E.client.call('/acceptances', { method: 'POST', body: { sales_contract_id: salesId, devices: [] } });
    expect(noProfile.status).toBe(409);
    expect(noProfile.data.error).toContain('请先在运维档案中填写院内责任人和默认工程师');
    expect((await U.E.client.call(`/site-profiles/${terminalId}`, { method: 'PUT', body: { hospital_owner_name: '张主任' } })).status).toBe(403);
    expect((await U.H.client.call(`/site-profiles/${terminalId}`, { method: 'PUT', body: { hospital_owner_phone: '123' } })).status).toBe(400);
    const profile = await U.H.client.ok<any>(`/site-profiles/${terminalId}`, {
      method: 'PUT', body: { hospital_owner_name: '张主任', hospital_owner_phone: OWNER_PHONE, engineer_id: U.E.id, site_staff_ids: [U.S.id], managed_scopes: ['HIGH'], sales_scale: '<3000万' },
    });
    expect(profile).toMatchObject({ hospital_owner_name: '张主任', engineer_id: U.E.id });
    expect(rawDb.prepare(`SELECT COUNT(*) AS n FROM operation_logs WHERE entity_type = 'SITE_PROFILE' AND entity_id = ?`).get(terminalId)).toMatchObject({ n: expect.any(Number) });
    expect((await U.H.client.call('/site-locations', { method: 'POST', body: { terminal_customer_id: terminalId, dept_name: '手术室' } })).status).toBe(400);
    locationId = (await U.H.client.ok<any>('/site-locations', { method: 'POST', body: { terminal_customer_id: terminalId, campus: '本部', building_floor: '3 号楼 2F', dept_name: '手术室', dept_type: 'OR', spot: '护士站旁' } })).id;

    // 出库：待安装
    const sline = rawDb.prepare('SELECT * FROM sales_contract_lines WHERE contract_id = ?').get(salesId) as any;
    await U.W.client.ok(`/sales-contracts/${salesId}/outbound`, { method: 'POST', body: { contract_line_id: sline.id, serial_numbers: [A, B] } });
    expect(device(A).operation_status).toBe('PENDING_INSTALL');
    expect(flowTask(salesId, '全部出库').status).toBe('DONE');
    expect(flowTask(salesId, '安装验收').status).toBe('PENDING');

    expect((await U.E.client.ok<any[]>('/acceptances/contracts')).find((c) => c.id === salesId)).toMatchObject({ pending_devices: 2, terminal_customer_name: '终端医院-S6' });
    expect((await U.E.client.call('/acceptance-tests', { method: 'PUT', body: [] })).status).toBe(403);
    expect((await U.H.client.call('/acceptance-tests', { method: 'PUT', body: { tests: [] } })).status).toBe(400);
    expect((await U.E.client.ok<any[]>('/acceptance-tests')).map((t) => t.code)).toContain('RECOVERY');
    const cands = await U.E.client.ok<any[]>(`/acceptances/candidates?sales_contract_id=${salesId}`);
    expect(cands.map((d) => d.serial_number).sort()).toEqual([A, B].sort());
    const devs = [A, B].map((s) => ({ device_id: device(s).id, site_location_id: locationId }));
    expect((await U.E.client.call('/acceptances', { method: 'POST', body: { sales_contract_id: salesId, devices: [{ device_id: device(C).id, site_location_id: locationId }] } })).status).toBe(400);
    const acc = await U.E.client.ok<any>('/acceptances', { method: 'POST', body: { sales_contract_id: salesId, devices: devs } });
    expect(acc.acceptance_no).toMatch(/^YS-/);
    expect(acc.tests.length).toBeGreaterThanOrEqual(6);
    expect((await U.E2.client.call(`/acceptances/${acc.id}/trial`, { method: 'POST', body: {} })).status).toBe(403);
    expect((await U.E.client.call(`/acceptances/${acc.id}/trial`, { method: 'POST', body: {} })).status).toBe(400);
    await U.E.client.ok(`/acceptances/${acc.id}`, { method: 'PUT', body: { tests: acc.tests.map((t: any) => ({ code: t.code, name: t.name, result: t.code === 'INTERFACE' ? 'NA' : 'PASS' })) } });
    await U.E.client.ok(`/acceptances/${acc.id}/trial`, { method: 'POST', body: {} });
    expect(device(A)).toMatchObject({ operation_status: 'TRIAL', site_location_id: locationId });

    // 不通过 → 整改后第 2 轮
    const failed = await U.E.client.ok<any>(`/acceptances/${acc.id}/request-confirm`, { method: 'POST', body: { conclusion: 'FAIL' } });
    expect(failed.status).toBe('FAILED');
    const round2 = await U.E.client.ok<any>(`/acceptances/${acc.id}/trial`, { method: 'POST', body: {} });
    expect(round2).toMatchObject({ status: 'TRIAL', round_no: 2 });

    // 有条件通过：院方现场签名
    expect((await U.E.client.call(`/acceptances/${acc.id}/request-confirm`, { method: 'POST', body: { conclusion: 'CONDITIONAL', open_items: [] } })).status).toBe(400);
    const sign = await upload(U.E.client, 'ACCEPTANCE', acc.id, 'SITE_SIGNATURE');
    const ok = await U.E.client.ok<any>(`/acceptances/${acc.id}/request-confirm`, {
      method: 'POST',
      body: { conclusion: 'CONDITIONAL', open_items: [{ content: '补贴操作卡', owner_id: U.E.id, due_date: addDays(today, 7) }], hospital_acceptor: '张主任', mode: 'SIGNATURE', signer_name: '张主任', signature_attachment_id: sign.id },
    });
    expect(ok.status).toBe('CONDITIONAL');
    expect(ok.confirmations[0]).toMatchObject({ mode: 'SIGNATURE', status: 'CONFIRMED', signer_name: '张主任' });
    expect(device(A)).toMatchObject({ operation_status: 'IN_USE', commissioned_at: today });
    expect(device(A).warranty_end_date > today).toBe(true);
    expect(ok.issues).toHaveLength(1);
    expect(events('ACCEPTANCE_DONE')).toHaveLength(1);
    expect(flowTask(salesId, '安装验收').status).toBe('DONE');
    const terms = await U.O.client.ok<any>(`/contracts/sales/${salesId}/payment-terms`);
    expect(terms.terms[0].plan_date).toBe(addDays(today, 30));

    // 撤销验收：仅运维负责人；设备回试运行，S2 环节重开，遗留项取消
    expect((await U.E.client.call(`/acceptances/${acc.id}/revoke`, { method: 'POST', body: { reason: '录错' } })).status).toBe(403);
    const revoked = await U.L.client.ok<any>(`/acceptances/${acc.id}/revoke`, { method: 'POST', body: { reason: '院方要求重新验收' } });
    expect(revoked.status).toBe('TRIAL');
    expect(device(A).operation_status).toBe('TRIAL');
    expect(flowTask(salesId, '安装验收').status).toBe('PENDING');
    expect(revoked.issues[0].status).toBe('CANCELLED');

    // 再次通过
    const sign2 = await upload(U.E.client, 'ACCEPTANCE', acc.id, 'SITE_SIGNATURE');
    const again = await U.E.client.ok<any>(`/acceptances/${acc.id}/request-confirm`, { method: 'POST', body: { conclusion: 'PASS', mode: 'SIGNATURE', signer_name: '张主任', signature_attachment_id: sign2.id } });
    expect(again.status).toBe('ACCEPTED');
    expect(device(B).operation_status).toBe('IN_USE');
    expect(flowTask(salesId, '安装验收').status).toBe('DONE');
    expect((await U.S.client.ok<any>(`/devices/${device(A).id}/site`)).operation_status).toBe('IN_USE');
  });

  let planA = 0;
  it('2. 计划生成（幂等、停用取消）→ 执行（关键项转维修、异常跟踪、找不到设备）→ 短信确认（重发、异议、未确认关闭）→ 更正 / 作废', async () => {
    const gen = bj(`${nextMonth}-02`, '09:00');
    await backend.runSiteJobs(gen);
    const plans = rawDb.prepare(`SELECT * FROM maintenance_plans WHERE kind = 'MONTHLY' AND period = ?`).all(nextMonth) as any[];
    expect(plans.map((p) => p.device_id).sort()).toEqual([device(A).id, device(B).id].sort());
    // 执行人驻场优先：档案有驻场 S，计划派给 S
    expect(plans[0]).toMatchObject({ engineer_id: U.S.id, plan_date: `${nextMonth}-01` });
    expect(backend.siteServices.maintenance.generatePlans(gen).created).toBe(0);

    // 停用：取消计划；未满 30 天可直接恢复
    expect((await U.E.client.call(`/devices/${device(B).id}/suspend`, { method: 'POST', body: {} })).status).toBe(400);
    await U.E.client.ok(`/devices/${device(B).id}/suspend`, { method: 'POST', body: { reason: '科室装修' } });
    expect((rawDb.prepare(`SELECT status FROM maintenance_plans WHERE device_id = ? AND kind = 'MONTHLY' AND period = ?`).get(device(B).id, nextMonth) as any).status).toBe('CANCELLED');
    await U.E.client.ok(`/devices/${device(B).id}/resume`, { method: 'POST', body: {} });

    const staffMine = await U.S.client.ok<any[]>('/maintenance-plans?mine=1&status=PENDING');
    planA = staffMine.find((p) => p.device_id === device(A).id).id;
    // 默认工程师不是执行人、也不是驻场：不在“我的计划”，不能执行；驻场改派给工程师
    expect((await U.E.client.ok<any[]>('/maintenance-plans?mine=1&status=PENDING')).some((p) => p.id === planA)).toBe(false);
    expect((await U.E.client.call('/inspection-records/start', { method: 'POST', body: { plan_id: planA, device_code: A } })).status).toBe(403);
    await U.S.client.ok(`/maintenance-plans/${planA}/reassign`, { method: 'POST', body: { to_user_id: U.E.id, reason: '工程师到场处理' } });
    expect((await U.E.client.ok<any[]>('/maintenance-plans?mine=1&status=PENDING')).map((p) => p.id)).toContain(planA);
    const wrong = await U.E.client.call('/inspection-records/start', { method: 'POST', body: { plan_id: planA, device_code: B } });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error).toContain(`扫到的是 ${B}`);
    const rec = await U.E.client.ok<any>('/inspection-records/start', { method: 'POST', body: { plan_id: planA, device_code: A } });
    expect(rec.status).toBe('DRAFT');
    expect(rec.sop?.sop_code).toBe('HW-SOP-04-M');
    expect(rec.items.length).toBe(6);
    expect(rec.items[0].standard).toBeTruthy();
    expect(device(A).last_seen_at).toBeTruthy();
    const keyItem = rec.items.find((i: any) => i.is_key);
    const normal = rec.items.find((i: any) => !i.is_key && i.result_type === 'OK_NG');
    const okTraced = rec.items.find((i: any) => i.id !== keyItem.id && i.id !== normal.id);
    const photo = await upload(U.E.client, 'SITE_RECORD', rec.id);
    const tracePhoto = await upload(U.E.client, 'SITE_RECORD', rec.id);
    await U.E.client.ok(`/inspection-records/${rec.id}`, {
      method: 'PUT',
      body: {
        results: [
          { check_item_id: keyItem.id, result: 'NG', description: '插座发热', action: '已断电', photo_ids: [photo.id] },
          { check_item_id: okTraced.id, result: 'OK', text_value: '抽测盘点无误', photo_ids: [tracePhoto.id] },
        ],
      },
    });
    const keyNoDest = await U.E.client.call(`/inspection-records/${rec.id}/submit`, { method: 'POST', body: {} });
    expect(keyNoDest.status).toBe(400);
    expect(keyNoDest.data.error).toContain('请选择转异常跟踪或维修工单');
    expect((await U.E2.client.call(`/inspection-records/${rec.id}`, { method: 'PUT', body: { results: [] } })).status).toBe(403);
    const before = { status: device(A).status_id, warehouse: device(A).warehouse_id, moves: serialMoves(device(A).id) };
    const submitted = await U.E.client.ok<any>(`/inspection-records/${rec.id}/submit`, {
      method: 'POST',
      body: {
        results: [
          { check_item_id: keyItem.id, result: 'NG', description: '插座发热', action: '已断电', photo_ids: [photo.id], transfer_to: 'REPAIR' },
          { check_item_id: normal.id, result: 'NG', description: '标签翘起', action: '已重贴', photo_ids: [photo.id], transfer_to: 'ISSUE' },
        ],
      },
    });
    expect(submitted).toMatchObject({ status: 'PENDING_CONFIRM', outcome: 'HAS_ISSUE' });
    const repairId = submitted.items.find((i: any) => i.id === keyItem.id).transfer_ref_id;
    expect(rawDb.prepare('SELECT repair_mode FROM repair_tickets WHERE id = ?').get(repairId)).toMatchObject({ repair_mode: 'ONSITE' });
    expect({ status: device(A).status_id, warehouse: device(A).warehouse_id, moves: serialMoves(device(A).id) }).toEqual(before);
    expect((rawDb.prepare('SELECT status, record_id FROM maintenance_plans WHERE id = ?').get(planA) as any)).toMatchObject({ status: 'DONE', record_id: rec.id });
    const issue = (await U.E.client.ok<any[]>('/site-issues?mine=1')).find((i) => i.source_ref === rec.record_no);
    expect(issue).toMatchObject({ owner_id: U.E.id, status: 'OPEN' });
    expect((await U.E.client.call(`/inspection-records/${rec.id}`, { method: 'PUT', body: { results: [] } })).status).toBe(409);

    // 短信确认：发到院内责任人；只存哈希；1 个工作日重发、旧链接失效；异议保持待确认
    await U.E.client.ok('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: rec.id, mode: 'SMS' } });
    expect((await U.E.client.call('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: rec.id, mode: 'SMS' } })).status).toBe(409);
    const t1 = smsToken(OWNER_PHONE);
    expect(t1.length).toBeGreaterThan(20);
    expect(rawDb.prepare('SELECT 1 FROM site_confirmations WHERE token_hash = ?').get(t1)).toBeUndefined();
    const view = await anon.ok<any>(`/public/confirm/${t1}`);
    expect(view.device).toContain(A);
    expect(JSON.stringify(view)).not.toContain(OWNER_PHONE);
    backend.siteServices.confirm.runScheduler(new Date(Date.now() + 3 * 86_400_000));
    const t2 = smsToken(OWNER_PHONE);
    expect(t2).not.toBe(t1);
    expect((await anon.call(`/public/confirm/${t1}`)).status).toBe(410);
    expect((await anon.call(`/public/confirm/${t2}`, { method: 'POST', body: { action: 'OBJECT' } })).status).toBe(400);
    await anon.ok(`/public/confirm/${t2}`, { method: 'POST', body: { action: 'OBJECT', objection: '标签还没贴好' } });
    expect(events('SITE_CONFIRM_OBJECTED').at(-1).receiver_ids).toContain(String(U.L.id));
    expect((rawDb.prepare('SELECT status FROM inspection_records WHERE id = ?').get(rec.id) as any).status).toBe('PENDING_CONFIRM');
    expect((await anon.call(`/public/confirm/${t2}`, { method: 'POST', body: { action: 'CONFIRM' } })).status).toBe(410);
    // 处理后重新发起短信；院方到场改为现场签名，未用的短信链接作废
    await U.E.client.ok('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: rec.id, mode: 'SMS' } });
    const t3 = smsToken(OWNER_PHONE);
    const recSign = await upload(U.E.client, 'SITE_RECORD', rec.id, 'SITE_SIGNATURE');
    const signed = await U.E.client.ok<any[]>('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: rec.id, mode: 'SIGNATURE', signer_name: '张主任', signature_attachment_id: recSign.id } });
    expect(signed.at(-2).status).toBe('SUPERSEDED');
    expect((rawDb.prepare('SELECT status FROM inspection_records WHERE id = ?').get(rec.id) as any).status).toBe('CONFIRMED');
    expect((await anon.call(`/public/confirm/${t3}`, { method: 'POST', body: { action: 'CONFIRM' } })).status).toBe(410);

    // Property 8：追加更正，原记录不变
    const origResults = rawDb.prepare('SELECT * FROM inspection_results WHERE record_id = ? ORDER BY check_item_id').all(rec.id);
    expect((await U.E.client.call(`/inspection-records/${rec.id}/correct`, { method: 'POST', body: {} })).status).toBe(400);
    const fixed = await U.E.client.ok<any>(`/inspection-records/${rec.id}/correct`, { method: 'POST', body: { reason: '标签项录错', results: [{ check_item_id: normal.id, result: 'OK' }] } });
    expect(fixed).toMatchObject({ status: 'CORRECTION', corrects_record_id: rec.id, record_no: `${rec.record_no}-G1` });
    expect(rawDb.prepare('SELECT * FROM inspection_results WHERE record_id = ? ORDER BY check_item_id').all(rec.id)).toEqual(origResults);
    expect((await U.E.client.ok<any>(`/inspection-records/${rec.id}`)).corrections.map((c: any) => c.id)).toEqual([fixed.id]);
    const printed = await download(U.E.client, `/inspection-records/${rec.id}/print`);
    expect(printed.type).toContain('text/html');
    expect(printed.buf.toString('utf8')).toContain(rec.record_no);
    expect(printed.buf.toString('utf8')).toContain('HW-SOP-04-M');

    // 追加留痕附件（只增不删，不改原结果）与 SOP 作业卡配置
    const extraPhoto = await upload(U.E.client, 'SITE_RECORD', rec.id);
    const withExtra = await U.E.client.ok<any>(`/inspection-records/${rec.id}/attachments`, { method: 'POST', body: { photo_ids: [extraPhoto.id] } });
    expect(withExtra.photo_ids).toContain(extraPhoto.id);
    expect((await U.E.client.ok<any[]>('/inspection-records?mine=1')).find((x) => x.id === rec.id)).toMatchObject({ sop_code: 'HW-SOP-04-M', trace_count: 3 });
    expect((await U.E.client.call('/sop-guides', { method: 'PUT', body: { device_category: 'GZ', kind: 'MONTHLY', sop_code: 'X', title: 'X', steps: ['1'] } })).status).toBe(403);
    const sopDoc = await upload(U.H.client, 'SITE_SETTING', 1, 'SOP_DOC');
    const savedSop = await U.H.client.ok<any>('/sop-guides', {
      method: 'PUT',
      body: { device_category: 'GZ', kind: 'MONTHLY', sop_code: 'HW-SOP-04-M', title: '高值柜月度巡查 SOP', version: 'V2.1', prep_notes: '先确认无连台手术', steps: ['查供电', '查门锁', '查盘点'], attachment_id: sopDoc.id },
    });
    expect(savedSop).toMatchObject({ version: 'V2.1', attachment_id: sopDoc.id });

    // 找不到设备：记录关闭，生成在用设备核对任务
    await U.E.client.ok('/inspection-records/not-found', { method: 'POST', body: { device_code: B, description: '科室说已搬走，现场没看到' } });
    expect(rawDb.prepare(`SELECT reason FROM asset_checks WHERE device_id = ?`).get(device(B).id)).toMatchObject({ reason: 'NOT_FOUND' });
    expect(events('DEVICE_NOT_FOUND')).toHaveLength(1);

    // 未确认关闭：未满 5 个工作日拒绝；满后可关并说明；作废仅运维负责人
    const recB = await U.E.client.ok<any>('/inspection-records/start', { method: 'POST', body: { kind: 'MONTHLY', device_code: B } });
    await U.E.client.ok(`/inspection-records/${recB.id}/submit`, { method: 'POST', body: {} });
    const conf = await U.E.client.ok<any[]>('/site-confirmations', { method: 'POST', body: { biz_type: 'INSPECTION', biz_id: recB.id, mode: 'SMS', phone: '13900000002' } });
    const cid = conf.at(-1).id;
    const early = await U.E.client.call(`/site-confirmations/${cid}/close-unconfirmed`, { method: 'POST', body: { note: '电话未接' } });
    expect(early.status).toBe(409);
    expect(early.data.error).toContain('未满 5 个工作日');
    rawDb.prepare('UPDATE site_confirmations SET sent_at = ? WHERE id = ?').run(new Date(Date.now() - 12 * 86_400_000).toISOString(), cid);
    expect((await U.E2.client.call(`/site-confirmations/${cid}/close-unconfirmed`, { method: 'POST', body: { note: 'x' } })).status).toBe(403);
    await U.E.client.ok(`/site-confirmations/${cid}/close-unconfirmed`, { method: 'POST', body: { note: '三次电话未接，已微信留言' } });
    expect((rawDb.prepare('SELECT status FROM inspection_records WHERE id = ?').get(recB.id) as any).status).toBe('UNCONFIRMED_CLOSED');
    expect((await U.E.client.call(`/inspection-records/${recB.id}/void`, { method: 'POST', body: { reason: '重做' } })).status).toBe(403);
    await U.L.client.ok(`/inspection-records/${recB.id}/void`, { method: 'POST', body: { reason: '设备编号录错，重做' } });
    expect((rawDb.prepare('SELECT status FROM inspection_records WHERE id = ?').get(recB.id) as any).status).toBe('VOID');

    // 异常关闭
    expect((await U.E.client.call(`/site-issues/${issue.id}/close`, { method: 'POST', body: {} })).status).toBe(400);
    expect((await U.E2.client.call(`/site-issues/${issue.id}/close`, { method: 'POST', body: { verify_result: '已贴好' } })).status).toBe(403);
    const closed = await U.E.client.ok<any>(`/site-issues/${issue.id}/close`, { method: 'POST', body: { verify_result: '已重新张贴并复核' } });
    expect(closed.status).toBe('DONE');
  });

  it('3. 扫码报修一级故障 → 必达 → 两级升级 → 响应、到场扫码、挂起 / 恢复、已恢复、院方确认关闭；现场维修不改库存', async () => {
    const k = backend.deviceCodeSig(A);
    const reported = await anon.ok<any>('/public/repairs', { method: 'POST', body: { sn: A, k, symptom: '冒烟 / 进水', reporter_name: '王护士', reporter_phone: '13912345678' } });
    const t = rawDb.prepare('SELECT * FROM repair_tickets WHERE ticket_no = ?').get(reported.ticket_no) as any;
    expect(t).toMatchObject({ level: 1, repair_mode: 'ONSITE' });
    const lv1 = events('REPAIR_LEVEL1').at(-1);
    expect(lv1.urgent).toBe(1);
    expect(JSON.parse(lv1.receiver_ids)).toEqual(expect.arrayContaining([U.E.id, U.L.id, U.S.id]));
    await backend.runDispatcherOnce(new Date());
    expect(rawDb.prepare(`SELECT urgent FROM notifications WHERE user_id = ? AND rule_code = 'REPAIR_LEVEL1' ORDER BY id DESC LIMIT 1`).get(U.L.id)).toMatchObject({ urgent: 1 });
    const stock = { status: device(A).status_id, warehouse: device(A).warehouse_id, moves: serialMoves(device(A).id), movements: Number((rawDb.prepare('SELECT COUNT(*) AS n FROM stock_movements').get() as any).n) };

    // 无人响应：2 小时后升级运维负责人，再 2 小时升级部门负责人
    const rep = Date.parse(t.reported_at);
    backend.siteServices.repairOps.runScheduler(new Date(rep + 2 * 3_600_000 + 60_000));
    expect((rawDb.prepare('SELECT escalation_level FROM repair_tickets WHERE id = ?').get(t.id) as any).escalation_level).toBe(1);
    expect(JSON.parse(events('REPAIR_ESCALATED').at(-1).receiver_ids)).toContain(U.L.id);
    backend.siteServices.repairOps.runScheduler(new Date(rep + 4 * 3_600_000 + 120_000));
    expect((rawDb.prepare('SELECT escalation_level FROM repair_tickets WHERE id = ?').get(t.id) as any).escalation_level).toBe(2);
    expect(JSON.parse(events('REPAIR_ESCALATED').at(-1).receiver_ids)).toContain(U.H.id);

    const bad = await U.E.client.call(`/repairs/${t.id}/respond`, { method: 'POST', body: { judgement: '电源故障' } });
    expect(bad.data?.error ?? bad.data).toBe('请填写临时措施');
    await U.E.client.ok(`/repairs/${t.id}/respond`, { method: 'POST', body: { judgement: '电源模块冒烟', workaround: '已断电，物品转移至备用柜', need_onsite: true } });
    expect((await U.E2.client.call(`/repairs/${t.id}/onsite`, { method: 'POST', body: { device_code: A } })).status).toBe(403);
    const wrongScan = await U.E.client.call(`/repairs/${t.id}/onsite`, { method: 'POST', body: { device_code: B } });
    expect(wrongScan.status).toBe(400);
    expect(wrongScan.data.error).toBe('请扫描故障设备的二维码');
    await U.E.client.ok(`/repairs/${t.id}/onsite`, { method: 'POST', body: { device_code: A } });
    await U.E.client.ok(`/repairs/${t.id}/hold`, { method: 'POST', body: { reason: 'WAIT_PARTS', note: '电源模块已下单' } });
    expect((await U.E.client.call(`/repairs/${t.id}/recover`, { method: 'POST', body: {} })).status).toBe(400);
    await U.E.client.ok(`/repairs/${t.id}/resume`, { method: 'POST', body: {} });
    const p = await upload(U.E.client, 'REPAIR', t.id);
    // 未恢复不能发起确认
    expect((await U.E.client.call('/site-confirmations', { method: 'POST', body: { biz_type: 'REPAIR', biz_id: t.id, mode: 'SMS' } })).status).toBe(409);
    const rec = await U.E.client.ok<any>(`/repairs/${t.id}/recover`, { method: 'POST', body: { cause_code: 'POWER', measure: '更换电源模块，复测正常', photo_ids: [p.id] } });
    expect(rec.sla).toMatchObject({ level: 1, mode: 'ONSITE' });
    // 实际在报修后立即响应（上面的升级是用未来时间驱动调度模拟的）
    expect(rec.sla.response.met).toBe(true);
    expect(rec.sla.onsite.met).toBe(true);
    const sign = await upload(U.E.client, 'REPAIR', t.id, 'SITE_SIGNATURE');
    await U.E.client.ok('/site-confirmations', { method: 'POST', body: { biz_type: 'REPAIR', biz_id: t.id, mode: 'SIGNATURE', signer_name: '王护士长', signature_attachment_id: sign.id } });
    const done = await U.E.client.ok<any>(`/repairs/${t.id}/site`);
    expect(done).toMatchObject({ status_id: 'COMPLETED', close_mode: 'CONFIRMED' });
    expect(done.logs.map((l: any) => l.action)).toEqual(expect.arrayContaining(['ESCALATE', 'RESPOND', 'ONSITE', 'HOLD', 'RESUME', 'RECOVER', 'CLOSE']));
    // Property 5：现场维修前后库存不变
    expect({ status: device(A).status_id, warehouse: device(A).warehouse_id, moves: serialMoves(device(A).id), movements: Number((rawDb.prepare('SELECT COUNT(*) AS n FROM stock_movements').get() as any).n) }).toEqual(stock);

    // 调级、改派
    const t2 = backend.siteServices.repairOps.db.prepare('SELECT id FROM repair_tickets WHERE status_id IN (\'PENDING\', \'PROCESSING\') ORDER BY id LIMIT 1').get() as any;
    expect((await U.L.client.call(`/repairs/${t2.id}/set-level`, { method: 'POST', body: { level: 1 } })).status).toBe(400);
    await U.L.client.ok(`/repairs/${t2.id}/set-level`, { method: 'POST', body: { level: 1, reason: '涉及电气安全' } });
    await U.L.client.ok(`/repairs/${t2.id}/reassign`, { method: 'POST', body: { to_user_id: U.E2.id, reason: '就近处理' } });
    expect(JSON.parse(events('REPAIR_ASSIGNED').at(-1).receiver_ids)).toEqual([U.E2.id]);
    expect(events('REPAIR_ASSIGNED').at(-1).urgent).toBe(1);
  });

  it('5. 培训签到（扫码、补录、作废、过期）→ 考核、成绩更正、补考提醒、新进人员', async () => {
    const tr = await U.E.client.ok<any>('/trainings', { method: 'POST', body: { terminal_customer_id: terminalId, dept_name: '手术室', topic: '高值柜取用归还', start_at: new Date().toISOString(), minutes: 60, device_categories: ['GZ'], material_version: 'V1.0' } });
    expect(tr.signin_url).toContain('#/t/');
    const token = tr.signin_token;
    const pubInfo = await anon.ok<any>(`/public/trainings/${token}`);
    expect(pubInfo.open).toBe(true);
    expect(pubInfo.quiz_enabled).toBe(true);
    expect(pubInfo.quiz_questions.length).toBeGreaterThanOrEqual(4);
    // 公开接口不泄露答案
    expect(pubInfo.quiz_questions[0].answer_index).toBeUndefined();
    await anon.ok(`/public/trainings/${token}/signin`, { method: 'POST', body: { name: '李护士', dept_name: '手术室', phone: '13711110001', is_new: true } });
    expect((await anon.call(`/public/trainings/${token}/signin`, { method: 'POST', body: { name: '李护士', dept_name: '手术室', phone: '13711110001' } })).status).toBe(409);
    await anon.ok(`/public/trainings/${token}/signin`, { method: 'POST', body: { name: '赵护士', dept_name: '手术室', phone: '13711110002' } });
    await anon.ok(`/public/trainings/${token}/signin`, { method: 'POST', body: { name: '孙护士随堂考', dept_name: '手术室', phone: '13711110008' } });
    expect((await U.E2.client.call(`/trainings/${tr.id}/attendees`, { method: 'POST', body: { name: '钱', dept_name: '手术室', phone: '13711110003' } })).status).toBe(403);
    const added = await U.E.client.ok<any>(`/trainings/${tr.id}/attendees`, { method: 'POST', body: { name: '钱医生', dept_name: '手术室', phone: '13711110003' } });
    expect(added.attendees.find((a: any) => a.phone === '13711110003').source).toBe('TRAINER_ADDED');
    const zhao = added.attendees.find((a: any) => a.phone === '13711110002');
    expect((await U.E.client.call(`/training-attendees/${zhao.id}/void`, { method: 'POST', body: {} })).status).toBe(400);
    const voided = await U.E.client.ok<any>(`/training-attendees/${zhao.id}/void`, { method: 'POST', body: { reason: '重复签到' } });
    expect(voided.counts.signed).toBe(3);

    // 参训人扫码随堂答题：自动判分并留存答卷；合格后重复提交返回 409
    const fullQuizAnswers = Object.fromEntries((tr.quiz_questions as any[]).map((q) => [q.code, q.answer_index]));
    const quizRes = await anon.ok<any>(`/public/trainings/${token}/quiz`, { method: 'POST', body: { phone: '13711110008', answers: fullQuizAnswers } });
    expect(quizRes).toMatchObject({ total_score: 100, passed: true });
    expect((await anon.call(`/public/trainings/${token}/quiz`, { method: 'POST', body: { phone: '13711110008', answers: fullQuizAnswers } })).status).toBe(409);

    // 上传培训课件附件与现场照片后，留痕状态完整
    const matDoc = await upload(U.E.client, 'TRAINING', tr.id, 'TRAINING_MATERIAL');
    await U.E.client.ok(`/trainings/${tr.id}/attachments`, { method: 'POST', body: { attachment_ids: [matDoc.id] } });

    const li = voided.attendees.find((a: any) => a.phone === '13711110001');
    const qian = voided.attendees.find((a: any) => a.phone === '13711110003');
    const full = { THEORY: 30, LOGIN: 10, TAKE_RETURN: 30, STOCK_QUERY: 10, EXCEPTION: 20 };
    expect((await U.E.client.call(`/training-attendees/${li.id}/scores`, { method: 'POST', body: { scores: { ...full, THEORY: 31 } } })).status).toBe(400);
    const s1 = await U.E.client.ok<any>(`/training-attendees/${li.id}/scores`, { method: 'POST', body: { scores: full, exam_note: '独立取还操作规范' } });
    expect(s1.result).toMatchObject({ total: 100, passed: true });
    const again = await U.E.client.call(`/training-attendees/${li.id}/scores`, { method: 'POST', body: { scores: full } });
    expect(again.status).toBe(409);
    expect(again.data.error).toBe('成绩不可修改，请使用“更正”');
    // 更正：登录与安全 10 → 5（关键项低于 60%）→ 不合格；原成绩行不变
    const loginRow = rawDb.prepare(`SELECT * FROM exam_scores WHERE attendee_id = ? AND item_code = 'LOGIN'`).get(li.id) as any;
    await U.E.client.ok(`/exam-scores/${loginRow.id}/correct`, { method: 'POST', body: { score: 5, reason: '录入错误' } });
    expect(rawDb.prepare('SELECT * FROM exam_scores WHERE id = ?').get(loginRow.id)).toEqual(loginRow);
    expect(rawDb.prepare('SELECT corrects_score_id FROM exam_scores WHERE attendee_id = ? ORDER BY id DESC LIMIT 1').get(li.id)).toMatchObject({ corrects_score_id: loginRow.id });
    const liRow = rawDb.prepare('SELECT * FROM training_attendees WHERE id = ?').get(li.id) as any;
    expect(liRow).toMatchObject({ exam_passed: 0, exam_total: 95 });
    expect(liRow.retest_due > today).toBe(true);

    // 补考提醒（补考截止前 2 天）、补考通过；钱医生用批量实操考核录入
    backend.siteServices.training.runReminders(bj(addDays(liRow.retest_due, -1), '09:00'));
    expect(events('RETEST_DUE').at(-1)).toMatchObject({ biz_id: tr.id });
    const retest = await U.E.client.ok<any>(`/training-attendees/${li.id}/scores`, { method: 'POST', body: { scores: full, retest: true } });
    expect(retest.result.passed).toBe(true);
    expect(rawDb.prepare('SELECT exam_round, exam_passed FROM training_attendees WHERE id = ?').get(li.id)).toMatchObject({ exam_round: 2, exam_passed: 1 });
    const batched = await U.E.client.ok<any>(`/trainings/${tr.id}/batch-score`, { method: 'POST', body: { attendee_ids: [qian.id, li.id], scores: full, exam_note: '现场实操抽检通过' } });
    expect(batched.scored_count).toBe(1);
    expect(batched.training.trace.ready).toBe(true);

    // 新进人员：已合格的手机号直接覆盖；未培训的 7 天后提醒
    expect((await U.E2.client.call('/new-staff', { method: 'POST', body: { terminal_customer_id: terminalId, name: '李护士', phone: '13711110001' } })).status).toBe(403);
    expect((await U.S.client.ok<any>('/new-staff', { method: 'POST', body: { terminal_customer_id: terminalId, name: '李护士', dept_name: '手术室', phone: '13711110001' } })).passed_attendee_id).toBe(li.id);
    await U.S.client.ok('/new-staff', { method: 'POST', body: { terminal_customer_id: terminalId, name: '孙护士', dept_name: '手术室', phone: '13711110009' } });
    backend.siteServices.training.runReminders(new Date(Date.now() + 8 * 86_400_000));
    expect(JSON.parse(events('NEW_STAFF_UNTRAINED').at(-1).receiver_ids)).toEqual(expect.arrayContaining([U.S.id, U.E.id]));

    const printed = await download(U.E.client, `/trainings/${tr.id}/print`);
    expect(printed.buf.toString('utf8')).toContain('HW-BD-09');
    expect(printed.buf.toString('utf8')).not.toContain('赵护士');

    // 签到结束后扫码：410
    rawDb.prepare('UPDATE trainings SET start_at = ? WHERE id = ?').run(new Date(Date.now() - 5 * 3_600_000).toISOString(), tr.id);
    const late = await anon.call(`/public/trainings/${token}/signin`, { method: 'POST', body: { name: '周', dept_name: '手术室', phone: '13711110005' } });
    expect(late.status).toBe(410);
    expect(late.data.error).toBe('签到已结束，请联系讲师补录');
  });

  it('6. SPD 核查：每月 5 日生成待办 → 驻场填写、附件校验、提交、转异常', async () => {
    expect(backend.siteServices.spd.generate(bj(`${nextMonth}-05`, '09:30'))).toBe(1);
    expect(backend.siteServices.spd.generate(bj(`${nextMonth}-05`, '09:30'))).toBe(0);
    expect(JSON.parse(events('SPD_CHECK_TODO').at(-1).receiver_ids)).toEqual([U.S.id]);
    const [check] = await U.S.client.ok<any[]>('/spd-checks?mine=1');
    expect(check).toMatchObject({ month: thisMonth, status: 'PENDING' });
    expect((await U.S.client.ok<any>(`/spd-checks/${check.id}`)).terminal_customer_name).toBe('终端医院-S6');
    expect((await U.E2.client.call(`/spd-checks/${check.id}`, { method: 'PUT', body: { daily_diff_total: 3 } })).status).toBe(403);
    expect((await U.S.client.call(`/spd-checks/${check.id}/submit`, { method: 'POST', body: {} })).status).toBe(400);
    expect((await U.S.client.call(`/spd-checks/${check.id}`, { method: 'PUT', body: { daily_diff_total: 3, daily_diff_same_day: 4 } })).status).toBe(400);
    await U.S.client.ok(`/spd-checks/${check.id}`, { method: 'PUT', body: { daily_diff_total: 3, daily_diff_same_day: 3 } });
    const noShot = await U.S.client.call(`/spd-checks/${check.id}/submit`, { method: 'POST', body: { monthly_reconciled: true } });
    expect(noShot.status).toBe(400);
    expect(noShot.data.error).toBe('月结已完成须上传三方确认附件');
    const shot = await upload(U.S.client, 'SPD_CHECK', check.id, 'SCREENSHOT');
    const shot2 = await upload(U.S.client, 'SPD_CHECK', check.id, 'SCREENSHOT');
    const submitted = await U.S.client.ok<any>(`/spd-checks/${check.id}/submit`, { method: 'POST', body: { monthly_reconciled: true, monthly_attachment_id: shot.id, push_expiry: true, push_expiry_attachment_id: shot2.id, push_low_stock: false, push_offline: false } });
    expect(submitted.status).toBe('SUBMITTED');
    expect((await U.S.client.call(`/spd-checks/${check.id}`, { method: 'PUT', body: { note: '补充' } })).status).toBe(409);
    const iss = await U.S.client.ok<any>(`/spd-checks/${check.id}/to-issue`, { method: 'POST', body: { description: '库存下限预警未推送到科室', severity: 'MEDIUM' } });
    expect(iss).toMatchObject({ source: 'SPD_CHECK', owner_id: U.E.id });
  });

  it('7. 考核看板（判定、补充证据不倒退）、证据包、月报（编辑、定稿、撤回）、台账、年度计划', async () => {
    const q = `from=${thisMonth}&to=${thisMonth}&terminal_customer_id=${terminalId}`;
    expect((await U.S.client.call(`/assessment/board?${q}`)).status).toBe(403);
    const board = await U.H.client.ok<any>(`/assessment/board?${q}`);
    const cell = (b: any, no: number) => b.rows[0].cells.find((c: any) => c.item === no);
    expect(board.rows[0].terminal_customer_name).toBe('终端医院-S6');
    expect(cell(board, 29).status).toBe('OK');
    expect(cell(board, 31).status).toBe('OK');
    expect(cell(board, 32)).toMatchObject({ status: 'GAP', missing: ['缺责任确认书（HW-BD-13）'] });
    expect(cell(board, 34).status).toBe('OK');
    expect(cell(board, 35).status).toBe('GAP');
    expect(cell(board, 37).status).toBe('FAIL');
    expect(cell(board, 38).status).not.toBe('NOT_STARTED');

    // 补充证据：责任确认书、应急制度 → 状态不倒退
    const resp = await upload(U.H.client, 'SITE_PROFILE', terminalId, 'RESPONSIBILITY');
    await U.H.client.ok(`/site-profiles/${terminalId}`, { method: 'PUT', body: { responsibility_attachment_id: resp.id } });
    const plan = await upload(U.H.client, 'SITE_SETTING', 1, 'EMERGENCY_PLAN');
    expect((await U.E.client.call('/system-settings/emergency-plan', { method: 'PUT', body: { attachment_id: plan.id } })).status).toBe(403);
    await U.H.client.ok('/system-settings/emergency-plan', { method: 'PUT', body: { attachment_id: plan.id } });
    const board2 = await U.H.client.ok<any>(`/assessment/board?${q}`);
    const rank: Record<string, number> = { NOT_STARTED: 0, FAIL: 1, GAP: 2, OK: 3 };
    for (const c of board.rows[0].cells) expect(rank[cell(board2, c.item).status]).toBeGreaterThanOrEqual(rank[c.status]);
    expect(cell(board2, 32).status).toBe('OK');
    expect(cell(board2, 37).status).not.toBe('FAIL');

    const zip = await download(U.H.client, `/assessment/evidence?${q}`);
    expect(zip.status).toBe(200);
    expect(zip.type).toContain('application/zip');
    expect(zip.buf.subarray(0, 2).toString()).toBe('PK');
    const names = zip.buf.toString('utf8');
    for (const f of ['00_看板结果.csv', '缺口说明.txt', 'HW-TZ-01 设备台账.csv', 'HW-TZ-02 故障闭环台账.csv', 'HW-TZ-03 操作考核.csv', '32_责任人明确/RESPONSIBILITY.png', '_照片与附件/SITE_PHOTO.png', '_课件与考核附件/TRAINING_MATERIAL.png', '_随堂考核答卷留痕.csv']) expect(names).toContain(f);

    // 月报
    // 月初调度已生成草稿（当时数据不全）；重新计算取当月全部记录
    expect((await U.H.client.ok<any>(`/monthly-reports/${thisMonth}`)).status).toBe('DRAFT');
    const m = await U.H.client.ok<any>(`/monthly-reports/${thisMonth}/regenerate`, { method: 'POST', body: {} });
    expect(m.metrics).toHaveLength(13);
    expect(m.metrics[0]).toMatchObject({ no: 1, name: '月度巡查覆盖率' });
    expect(m.metrics[8]).toMatchObject({ no: 9, numerator: 3, denominator: 3 });
    expect(m.metrics[11]).toMatchObject({ no: 12, numerator: 1, denominator: 1 });
    expect(m.works.map((w: any) => w.category)).toEqual(expect.arrayContaining(['安装验收', '培训', '故障处理', '巡查养护']));
    expect((await U.S.client.call(`/monthly-reports/${thisMonth}`)).status).toBe(403);
    expect((await U.E.client.call(`/monthly-reports/${thisMonth}/finalize`, { method: 'POST', body: {} })).status).toBe(403);
    const unmet = m.metrics.filter((x: any) => x.value != null && x.value < (x.target === '≥95%' ? 0.95 : x.target === '100%' ? 1 : 0));
    if (unmet.length) expect((await U.H.client.call(`/monthly-reports/${thisMonth}/finalize`, { method: 'POST', body: {} })).status).toBe(400);
    const edited = await U.H.client.ok<any>(`/monthly-reports/${thisMonth}`, {
      method: 'PUT',
      body: { reasons: Object.fromEntries(m.metrics.map((x: any) => [x.no, '设备 11 月起计入'])), works: [{ manual: true, hospital: '终端医院-S6', content: '固件升级至 V2.3', category: '升级改造' }] },
    });
    expect(edited.works.at(-1)).toMatchObject({ manual: true, category: '升级改造' });
    // 重新计算保留人工条目与原因
    const regen = await U.H.client.ok<any>(`/monthly-reports/${thisMonth}/regenerate`, { method: 'POST', body: {} });
    expect(regen.works.some((w: any) => w.manual && w.content === '固件升级至 V2.3')).toBe(true);
    expect(regen.metrics[0].reason).toBe('设备 11 月起计入');
    const fin = await U.H.client.ok<any>(`/monthly-reports/${thisMonth}/finalize`, { method: 'POST', body: {} });
    expect(fin.status).toBe('FINAL');
    expect((await U.H.client.call(`/monthly-reports/${thisMonth}`, { method: 'PUT', body: { notes: 'x' } })).status).toBe(409);
    expect((await U.H.client.call(`/monthly-reports/${thisMonth}/reopen`, { method: 'POST', body: {} })).status).toBe(400);
    const reopened = await U.H.client.ok<any>(`/monthly-reports/${thisMonth}/reopen`, { method: 'POST', body: { reason: '工单数有误' } });
    expect(reopened.status).toBe('DRAFT');
    expect(reopened.notes).toContain('撤回定稿：工单数有误');
    expect((await download(U.H.client, `/monthly-reports/${thisMonth}/print`)).buf.toString('utf8')).toContain('HW-TZ-04');

    const ledger = await download(U.H.client, `/ledgers/hw-tz-02?from=${thisMonth}&to=${thisMonth}`);
    expect(ledger.buf.subarray(0, 2).toString()).toBe('PK');
    expect(ledger.buf.toString('utf8')).toContain('故障闭环台账.csv');
    expect((await U.H.client.call('/ledgers/hw-tz-09')).status).toBe(404);
    const annual = await U.E.client.ok<any>(`/annual-plan?year=${ty + 1}`);
    expect(annual.rows).toHaveLength(12);
    expect(annual.rows[2][2]).toContain('季度');
    expect(annual.rows[9][2]).toContain('年度');
  });

  it('4. 返厂维修三种去向（送回、入库、报废）、旧流程完成被拦截、送修单超期、误报取消', async () => {
    const pcRepair = (serial: string) => U.E.client.ok<any>('/repairs', { method: 'POST', body: { deviceSn: serial, issue: '主板故障', problem_category: 'HARDWARE', customerId, terminalCustomerId: terminalId } });

    // 送回原医院
    const r1 = await pcRepair(A);
    expect(rawDb.prepare('SELECT repair_mode FROM repair_tickets WHERE id = ?').get(r1.id)).toMatchObject({ repair_mode: 'ONSITE' });
    const prevA = { status: device(A).status_id, warehouse: device(A).warehouse_id };
    expect((await U.E.client.call(`/repairs/${r1.id}/set-mode`, { method: 'POST', body: { mode: 'DEPOT' } })).status).toBe(400);
    await U.E.client.ok(`/repairs/${r1.id}/set-mode`, { method: 'POST', body: { mode: 'DEPOT', reason: '现场无法修复，取回', pickup_at: today } });
    expect(device(A).status_id).toBe('REPAIR');
    const legacy = await U.E.client.call(`/repairs/${r1.id}/complete`, { method: 'POST', body: { result_notes: '修好' } });
    expect(legacy.status).toBe(409);
    expect((await U.E.client.call(`/repairs/${r1.id}/recover`, { method: 'POST', body: { cause_code: 'HARDWARE', measure: 'x', photo_ids: [1] } })).status).toBe(409);
    const back = await U.E.client.ok<any>(`/repairs/${r1.id}/depot-complete`, { method: 'POST', body: { destination: 'BACK_TO_SITE', result_notes: '更换主板后送回' } });
    expect(back).toMatchObject({ status_id: 'COMPLETED', depot_destination: 'BACK_TO_SITE' });
    expect({ status: device(A).status_id, warehouse: device(A).warehouse_id }).toEqual(prevA);
    expect(device(A).warehouse_id).not.toBe(rawDb.prepare(`SELECT id FROM warehouses WHERE code = 'WH-REPAIR'`).pluck().get());
    expect(device(A).operation_status).toBe('IN_USE');

    // 入库：经库存账进总仓，设备撤出运维
    const r2 = await pcRepair(B);
    await U.E.client.ok(`/repairs/${r2.id}/set-mode`, { method: 'POST', body: { mode: 'DEPOT', reason: '整机返厂' } });
    await U.E.client.ok(`/repairs/${r2.id}/depot-complete`, { method: 'POST', body: { destination: 'TO_STOCK', result_notes: '修复后入库' } });
    expect(device(B)).toMatchObject({ status_id: 'STOCK', operation_status: 'WITHDRAWN', sales_contract_id: null });
    expect(rawDb.prepare(`SELECT 1 FROM stock_documents WHERE business_type = 'REPAIR_STOCK_IN' AND ref_id = ?`).get(r2.id)).toBeTruthy();
    expect((rawDb.prepare(`SELECT COUNT(*) AS n FROM maintenance_plans WHERE device_id = ? AND status IN ('PENDING', 'OVERDUE') AND kind <> 'SPECIAL'`).get(device(B).id) as any).n).toBe(0);

    // 送修单：未填预计返回日期不能发出；超期提醒；返回
    const out = await U.E.client.ok<any>('/repair-outs', { method: 'POST', body: { ticket_id: r2.id, supplier_id: supplierId } });
    expect(out).toMatchObject({ in_supplier_warranty: 1, device_sn: B });
    expect((await U.E.client.call(`/repair-outs/${out.id}/send`, { method: 'POST', body: {} })).status).toBe(400);
    await U.E.client.ok(`/repair-outs/${out.id}/send`, { method: 'POST', body: { eta: addDays(today, -1), waybill: 'SF123' } });
    expect(backend.siteServices.repairOps.runOutReminders(new Date())).toBe(1);
    expect(events('REPAIR_OUT_OVERDUE')).toHaveLength(1);
    expect((await U.E.client.ok<any>(`/repair-outs/${out.id}/return`, { method: 'POST', body: { result: '更换电容', fee: 0 } })).status).toBe('RETURNED');

    // 报废：进维修区后生成报废单（走报废确认）
    const r3 = await pcRepair(A);
    await U.E.client.ok(`/repairs/${r3.id}/set-mode`, { method: 'POST', body: { mode: 'DEPOT', reason: '整机返厂' } });
    const scrap = await U.E.client.ok<any>(`/repairs/${r3.id}/depot-complete`, { method: 'POST', body: { destination: 'SCRAP', result_notes: '主板烧毁无法修复' } });
    expect(scrap.depot_scrap_order_id).toBeTruthy();
    expect(device(A).operation_status).toBe('WITHDRAWN');
    expect(rawDb.prepare('SELECT 1 FROM scrap_lines WHERE scrap_id = ? AND serial_number = ?').get(scrap.depot_scrap_order_id, A)).toBeTruthy();

    // 误报取消：返厂中的库存设备恢复原状态，通知报修人
    const r4 = await U.E.client.ok<any>('/repairs', { method: 'POST', body: { deviceSn: C, issue: '库内设备开机检查', problem_category: 'HARDWARE', customerId, terminalCustomerId: terminalId, reporter_phone: '13912340000' } });
    expect(device(C).status_id).toBe('REPAIR');
    expect((await U.E.client.call(`/repairs/${r4.id}/cancel`, { method: 'POST', body: {} })).status).toBe(400);
    const cancelled = await U.E.client.ok<any>(`/repairs/${r4.id}/cancel`, { method: 'POST', body: { reason: '误报，设备正常' } });
    expect(cancelled.status_id).toBe('CANCELLED');
    expect(device(C).status_id).toBe('STOCK');
  });

  it('权限：免登录只开放确认与签到；驻场不能管理档案与计划规则；接口都已登记权限', async () => {
    expect((await anon.call('/site-profiles')).status).toBe(401);
    expect((await anon.call('/public/confirm/not-a-token')).status).toBe(410);
    expect((await anon.call('/public/trainings/not-a-token')).status).toBe(404);
    expect((await U.S.client.call('/plan-rules', { method: 'PUT', body: [] })).status).toBe(403);
    expect((await U.S.client.call(`/site-profiles/${terminalId}`, { method: 'PUT', body: {} })).status).toBe(403);
    expect((await U.S.client.ok<any[]>('/check-items?kind=MONTHLY&device_category=GZ')).length).toBe(6);
    const rules = await U.S.client.ok<any[]>('/plan-rules');
    expect(rules.some((r) => r.kind === 'QUARTERLY')).toBe(true);
    expect((await U.H.client.call('/plan-rules', { method: 'PUT', body: { rules: [{ device_category: 'ALL', kind: 'MONTHLY', frequency: 'MONTHLY', generate_rule: 'X9', due_rule: 'M25' }] } })).status).toBe(400);
  });
});
