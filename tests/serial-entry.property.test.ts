import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createHmac } from 'node:crypto';
import { deviceCodeUrl, signDeviceCode } from '../shared/domain/deviceCode';
import { assertDeviceUsable } from '../shared/domain/inventory';
import {
  duplicateSerialMessage,
  INBOUND_REUSABLE_STATUSES,
  missingSerialFacts,
  normalizeLookupContext,
  parseSerialEntry,
  serialVerdict,
  serialUsable,
  type SerialFacts,
  type SerialLookupContext,
} from '../shared/domain/serialEntry';

// WP4 序列号录入：拆分 / 扫码内容解析、按场景判断（纯函数）

const STATUSES = ['STOCK', 'SOLD', 'LOAN', 'RMA', 'SCRAP', 'REVERSED', 'ISSUED', 'LOST', 'RETURNED', 'REPAIR'];

const factsArb: fc.Arbitrary<SerialFacts> = fc.record({
  serial_number: fc.stringMatching(/^[A-Z0-9-]{3,12}$/),
  product_id: fc.integer({ min: 1, max: 4 }),
  status_id: fc.constantFrom(...STATUSES),
  warehouse_id: fc.integer({ min: 1, max: 4 }),
  warehouse_counts_available: fc.boolean(),
  reserved_for: fc.option(fc.integer({ min: 1, max: 4 }), { nil: null }),
  bin_code: fc.option(fc.constantFrom('A-01', 'B-02'), { nil: null }),
}).map((r) => ({
  ...missingSerialFacts(r.serial_number),
  found: true, device_id: 1, product_id: r.product_id, product_name: `物料${r.product_id}`, status_id: r.status_id, status_name: null,
  warehouse_id: r.warehouse_id, warehouse_name: `仓库${r.warehouse_id}`, warehouse_counts_available: r.warehouse_counts_available,
  bin_code: r.bin_code, reserved_for: r.reserved_for, reserved_contract_no: r.reserved_for ? `SO-${r.reserved_for}` : null,
}));

const ctxArb = (mode: SerialLookupContext['mode']): fc.Arbitrary<SerialLookupContext> => fc.record({
  mode: fc.constant(mode),
  product_id: fc.option(fc.integer({ min: 1, max: 4 }), { nil: null }),
  warehouse_id: fc.option(fc.integer({ min: 1, max: 4 }), { nil: null }),
  contract_id: fc.option(fc.integer({ min: 1, max: 4 }), { nil: null }),
  allow_reserved: fc.boolean(),
});

describe('序列号录入解析', () => {
  it('拆分换行、逗号、空格、分号；去重保持首次顺序；与已有重复的计入 duplicates', () => {
    const r = parseSerialEntry('A1\nA2, A3；A1 A4;A2', ['A4']);
    expect(r.serials.map((x) => x.sn)).toEqual(['A1', 'A2', 'A3']);
    expect(r.duplicates).toEqual(['A1', 'A4', 'A2']);
  });

  it('系统打印的设备二维码网址取出 SN（扫码枪扫标签）', () => {
    const hmac = (key: string, msg: string) => new Uint8Array(createHmac('sha256', key).update(msg).digest());
    const sn = 'SN 中文/01';
    const url = deviceCodeUrl('https://ems.example.com', sn, signDeviceCode(sn, 'test-secret', hmac));
    // 网址本身不含空格（SN 经编码）
    expect(/\s/.test(url)).toBe(false);
    const r = parseSerialEntry(`${url}\nRAW-2`);
    expect(r.serials.map((x) => x.sn)).toEqual([sn, 'RAW-2']);
    expect(r.serials[0].raw).toBe(url);
  });

  it('任意 SN 列表：结果无重复、都来自输入、每个输入 SN 都出现在结果或重复里', () => {
    fc.assert(fc.property(fc.array(fc.stringMatching(/^[A-Z0-9]{1,6}$/), { maxLength: 30 }), fc.constantFrom('\n', ',', ' ', '；'), (list, sep) => {
      const r = parseSerialEntry(list.join(sep));
      const out = r.serials.map((x) => x.sn);
      expect(new Set(out).size).toBe(out.length);
      expect(out.every((sn) => list.includes(sn))).toBe(true);
      expect(new Set(list)).toEqual(new Set(out));
      expect(out.length + r.duplicates.length).toBe(list.length);
    }));
  });
});

describe('按场景判断 serialVerdict', () => {
  it('入库：没有的 SN 可用；已冲红、已退供应商的沿用；其余已存在的不能用，并说明物料、状态、位置', () => {
    expect(serialVerdict(null, { mode: 'in' })).toMatchObject({ ok: true, note: '新设备' });
    fc.assert(fc.property(factsArb, (d) => {
      const v = serialVerdict(d, { mode: 'in' });
      expect(v.ok).toBe(INBOUND_REUSABLE_STATUSES.includes(String(d.status_id)));
      if (!v.ok) {
        expect(v.reason).toContain('已存在：');
        expect(v.reason).toContain(String(d.product_name));
      }
    }));
    const stock = { ...missingSerialFacts('X'), found: true, product_name: '高值智能柜', status_id: 'STOCK', status_name: '在库', warehouse_name: '主仓', bin_code: 'A-01', warehouse_counts_available: true };
    expect(serialVerdict(stock, { mode: 'in' }).reason).toBe('已存在：高值智能柜，在库，主仓 / A-01');
    expect(duplicateSerialMessage([stock])).toBe('以下 SN 已存在，无法重复入库：X（高值智能柜，在库，主仓 / A-01）');
  });

  it('出库：可用 ⇔ 共用可用规则通过且物料、仓库相符', () => {
    fc.assert(fc.property(factsArb, ctxArb('out'), (d, ctx) => {
      const usable = assertDeviceUsable({ ...d, status_id: String(d.status_id) }, ctx.contract_id ?? null).length === 0;
      const matches = (!ctx.product_id || ctx.product_id === d.product_id) && (!ctx.warehouse_id || ctx.warehouse_id === d.warehouse_id);
      expect(serialVerdict(d, ctx).ok).toBe(usable && matches);
      expect(serialUsable(d, ctx.contract_id)).toBe(usable);
    }));
    expect(serialVerdict(null, { mode: 'out' })).toMatchObject({ ok: false, reason: '系统中没有这个序列号' });
  });

  it('调拨 / 报废：须在库、在所选仓库、物料相符，不要求仓库计入可用；预留的只有允许时可用', () => {
    fc.assert(fc.property(factsArb, ctxArb('stock'), (d, ctx) => {
      const expected = d.status_id === 'STOCK'
        && (!ctx.warehouse_id || ctx.warehouse_id === d.warehouse_id)
        && (!ctx.product_id || ctx.product_id === d.product_id)
        && (ctx.allow_reserved || d.reserved_for == null);
      expect(serialVerdict(d, ctx).ok).toBe(Boolean(expected));
    }));
  });

  it('退货：只有已售出的设备；没有的 SN 不能用；已有进行中的退货单不能再退', () => {
    fc.assert(fc.property(factsArb, (d) => {
      expect(serialVerdict(d, { mode: 'returned' }).ok).toBe(d.status_id === 'SOLD');
      const again = serialVerdict({ ...d, open_return_no: 'TH-001' }, { mode: 'returned' });
      expect(again.ok).toBe(false);
      if (d.status_id === 'SOLD') expect(again.reason).toContain('TH-001');
    }));
    expect(serialVerdict(null, { mode: 'returned' }).ok).toBe(false);
  });

  it('任意：有就能用（可限定物料）', () => {
    fc.assert(fc.property(factsArb, fc.option(fc.integer({ min: 1, max: 4 }), { nil: null }), (d, productId) => {
      expect(serialVerdict(d, { mode: 'any', product_id: productId }).ok).toBe(!productId || productId === d.product_id);
    }));
  });

  it('不能用时一定有原因，能用时没有原因', () => {
    fc.assert(fc.property(fc.option(factsArb, { nil: null }), fc.constantFrom('in', 'out', 'stock', 'returned', 'any') as fc.Arbitrary<SerialLookupContext['mode']>, (d, mode) => {
      const v = serialVerdict(d, { mode });
      expect(v.ok ? v.reason === null : Boolean(v.reason)).toBe(true);
    }));
  });

  it('接口入参：未知场景按 any，非正数的 id 忽略', () => {
    expect(normalizeLookupContext({ mode: 'x', product_id: '3', warehouse_id: 0, contract_id: -1 })).toMatchObject({ mode: 'any', product_id: 3, warehouse_id: null, contract_id: null, allow_reserved: false });
    expect(normalizeLookupContext(undefined).mode).toBe('any');
  });
});
