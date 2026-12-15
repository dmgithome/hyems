import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { autoCodeSpec, formatAutoCode } from '../shared/domain/codeRules';

const dbFile = path.join(os.tmpdir(), `ems-autocode-${randomUUID()}.db`);
let baseUrl = '';
let backend: typeof import('../backend/server');

async function req<T = any>(p: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl}/api${p}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data as T;
}

describe('全局自动唯一编码（无手填编码字段）', () => {
  beforeAll(async () => {
    process.env.EMS_DB_PATH = dbFile;
    process.env.EMS_NO_LISTEN = '1';
    process.env.EMS_AUTH_MODE = 'off';
    backend = await import('../backend/server');
    const server = backend.startServer(0);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    backend?.stopServer();
    backend?.closeDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(`${dbFile}${suffix}`); } catch {}
    }
  });

  it('共享规则按资料类型与子类型输出正确前缀与格式', () => {
    expect(formatAutoCode(autoCodeSpec('WAREHOUSE', 'HQ'), 2)).toBe('WH-002');
    expect(formatAutoCode(autoCodeSpec('WAREHOUSE', 'SITE_SPARE'), 1)).toBe('SP-001');
    expect(formatAutoCode(autoCodeSpec('WAREHOUSE_BIN'), 7)).toBe('BIN-0007');
    expect(formatAutoCode(autoCodeSpec('PRODUCT', 'FINISHED'), 1)).toBe('PRD-0001');
    expect(formatAutoCode(autoCodeSpec('PRODUCT', 'PART'), 12)).toBe('PRT-0012');
    expect(formatAutoCode(autoCodeSpec('ROLE'), 1)).toBe('ROLE_0001');
    expect(formatAutoCode(autoCodeSpec('CUSTOM_FIELD', 'DEVICE'), 3)).toBe('cf_dev_0003');
    expect(formatAutoCode(autoCodeSpec('ACCEPTANCE_TEST'), 1)).toBe('AT-0001');
    expect(formatAutoCode(autoCodeSpec('EXAM_ITEM'), 1)).toBe('EX-0001');
  });

  it('全系统 9 类资料省略编码时自动按类型发号且跨表全局唯一', async () => {
    const generated: string[] = [];

    // 1. 仓库：常规仓（自动跳过预置 WH-001）+ 现场备件仓
    const wh1 = await req<any>('/warehouses', { method: 'POST', body: JSON.stringify({ name: '华北常规仓', type: 'HQ' }) });
    const wh2 = await req<any>('/warehouses', { method: 'POST', body: JSON.stringify({ name: '华东常规仓', type: 'HQ' }) });
    expect(wh1.code).toMatch(/^WH-\d{3,}$/);
    expect(wh1.code).not.toBe('WH-001');
    expect(wh2.code).toMatch(/^WH-\d{3,}$/);
    generated.push(wh1.code, wh2.code);

    const customer = await req<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({ name: '测试签约客户', type_code: 'CUSTOMER' }),
    });
    const hospital = await req<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '测试附属医院',
        type_code: 'TERMINAL_CUSTOMER',
        linked_customer_ids: [customer.id],
        primary_customer_id: customer.id,
      }),
    });
    const sp = await req<any>('/warehouses', {
      method: 'POST',
      body: JSON.stringify({ name: '附院备件仓', type: 'SITE_SPARE', terminal_customer_id: hospital.id }),
    });
    expect(sp.code).toMatch(/^SP-\d{3,}$/);
    generated.push(sp.code);

    // 2. 库位
    const whWithBin = await req<any>(`/warehouses/${wh1.id}/bins`, { method: 'POST', body: JSON.stringify({ remark: 'A区货架' }) });
    const binCode = whWithBin.bins[0]?.code;
    expect(binCode).toMatch(/^BIN-\d{4,}$/);
    generated.push(binCode);

    // 3. 产品型号 SKU 保持手动维护必填
    const badProductRes = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_name: '无SKU商品', material_attribute: 'FINISHED', standard_price: 1000 }),
    });
    expect(badProductRes.status).toBe(400);
    const manualProduct = await req<any>('/products', {
      method: 'POST',
      body: JSON.stringify({ model_name: '手填SKU整机', model_code: 'SKU-MANUAL-001', material_attribute: 'FINISHED', standard_price: 1000 }),
    });
    expect(manualProduct.model_code).toBe('SKU-MANUAL-001');
    generated.push(manualProduct.model_code);

    // 4. 角色
    const role = await req<any>('/roles', { method: 'POST', body: JSON.stringify({ name: '驻场主管', permissions: ['stock.view'] }) });
    expect(role.code).toMatch(/^ROLE_\d{4,}$/);
    generated.push(role.code);

    // 5. 字典类型 & 字典项
    const et = await req<any>('/enums', { method: 'POST', body: JSON.stringify({ name: '自动编码测试字典' }) });
    expect(et.code).toMatch(/^DICT_\d{4,}$/);
    generated.push(et.code);
    const ei = await req<any>(`/enums/${et.code}/items`, { method: 'POST', body: JSON.stringify({ label: '测试枚举项', color: 'info' }) });
    expect(ei.id).toMatch(/^ENUM_\d{4,}$/);
    generated.push(ei.id);

    // 6. 自定义字段 Key
    const cf = await req<any>('/custom-fields', {
      method: 'POST',
      body: JSON.stringify({ entity_type: 'DEVICE', label: '自动标识字段', field_type: 'TEXT' }),
    });
    expect(cf.key).toMatch(/^cf_dev_\d{4,}$/);
    generated.push(cf.key);

    // 7. 验收测试项 & 考核评分项
    const testsSaved = await req<any[]>('/acceptance-tests', {
      method: 'PUT',
      body: JSON.stringify({ tests: [{ code: '', name: '开机自检', content: '通电正常' }, { code: '', name: '压力测试', content: '连续运行' }] }),
    });
    expect(testsSaved[0].code).toMatch(/^AT-\d{4,}$/);
    expect(testsSaved[1].code).toMatch(/^AT-\d{4,}$/);
    generated.push(testsSaved[0].code, testsSaved[1].code);

    const examSaved = await req<any[]>('/exam-items', {
      method: 'PUT',
      body: JSON.stringify({ items: [{ code: '', name: '基础操作', full_score: 60, is_key: true }, { code: '', name: '故障排查', full_score: 40, is_key: false }] }),
    });
    expect(examSaved[0].code).toMatch(/^EX-\d{4,}$/);
    expect(examSaved[1].code).toMatch(/^EX-\d{4,}$/);
    generated.push(examSaved[0].code, examSaved[1].code);

    // 全局唯一性不变量（忽略大小写）
    const upper = generated.map((c) => c.toUpperCase());
    expect(new Set(upper).size).toBe(upper.length);
  });
});
