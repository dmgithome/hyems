import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  assertDeviceUsable,
  availableQuantity,
  binManagementEnabled,
  effectiveBinId,
  filterVisibleWarehouses,
  pickReservationSerials,
  planWarehouseDeduction,
  transferAutoReceives,
  transferStatusAfter,
  validateBinMoveInput,
  validateIssueReturn,
  validateReservation,
  validateTrackModeChange,
  validateTransferReceive,
  visibleZoneColumns,
  WAREHOUSE_TYPE_LABELS,
  zoneManagementEnabled,
  zoneManagementOffWarning,
} from '../shared/domain/inventory';
import {
  allowedDiffActions,
  bookRowsWithoutBins,
  computeDiffs,
  computeInputWithoutBins,
  defaultReviewerId,
  effectiveScans,
  needsSuggestion,
  newScansOnly,
  RESTORABLE_STATUSES,
  scheduleDue,
  suggestDiffHandling,
  uncountedItems,
  validateDiffHandling,
  validateStocktakeInput,
  type BookPosition,
  type DiffRow,
  type QtyMove,
  type ScanRow,
  type SerialMove,
  type SnapshotRow,
  type StocktakeDiffType,
  type StocktakeScope,
} from '../shared/domain/stocktake';
import {
  activeConfirmSteps,
  confirmStepsOff,
  DEFAULT_CONFIRM_STEPS,
  DIRECT_EFFECT_TEXT,
  validateConfirmSteps,
  type ConfirmHandlerType,
  type ConfirmStepConfig,
} from '../shared/domain/confirmFlow';

// --------------------------------------------
// 盘点场景生成：仓库 1、2 在范围内，3 不在；库位 0～2；序列号产品 10、11，数量产品 20。
// 盘点人“如实扫码”：每个库位在某一时刻被盘一次，扫到当时实际在那里的全部设备、录入当时的实际数量。
// 业务（出库、调拨、移位、入库、数量增减）与盘点交错发生；账面始终如实记录。
// --------------------------------------------
const SCOPE: StocktakeScope = { warehouse_ids: [1, 2] };
const LOCS = [1, 2].flatMap((w) => [0, 1, 2].map((b) => ({ warehouse_id: w, bin_id: b })));
const ALL_LOCS = [...LOCS, { warehouse_id: 3, bin_id: 0 }, { warehouse_id: 3, bin_id: 1 }];
const QTY_PRODUCT = 20;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ts = (i: number) => new Date(Date.UTC(2026, 9, 1, 0, 0, 0) + i * 1000).toISOString();
const key = (w: number, b: number) => `${w}:${b}`;

interface Scenario {
  snapshotAt: string;
  asOf: string;
  snapshot: SnapshotRow[];
  scans: ScanRow[];
  serialMoves: SerialMove[];
  qtyMoves: QtyMove[];
  devicesNow: Map<string, BookPosition>;
  /** 不参与业务的设备（用于注入差异） */
  staticInScope: string[];
  staticSold: string[];
}

function buildScenario(seed: number, opts: { anomalies?: boolean } = {}) {
  const r = rng(seed);
  const pick = <T,>(arr: T[]) => arr[Math.floor(r() * arr.length)];
  let clock = 1;
  const book = new Map<string, BookPosition>();
  const qty = new Map<string, number>();
  // 业务设备、静态设备（静态的不发生任何业务）
  const nBusiness = 4 + Math.floor(r() * 8);
  const nStatic = 4 + Math.floor(r() * 4);
  const businessSns: string[] = [];
  const staticSns: string[] = [];
  for (let i = 0; i < nBusiness + nStatic; i++) {
    const sn = `SN${i}`;
    const loc = pick(ALL_LOCS);
    book.set(sn, { product_id: pick([10, 11]), ...loc, status_id: r() < 0.8 ? 'STOCK' : 'SOLD' });
    (i < nBusiness ? businessSns : staticSns).push(sn);
  }
  for (const l of ALL_LOCS) qty.set(key(l.warehouse_id, l.bin_id), Math.floor(r() * 10));

  const snapshotAt = ts(clock++);
  const snapshot: SnapshotRow[] = [];
  for (const [sn, p] of book) {
    if (p.status_id === 'STOCK' && SCOPE.warehouse_ids.includes(p.warehouse_id!)) snapshot.push({ product_id: p.product_id, warehouse_id: p.warehouse_id!, bin_id: p.bin_id, serial_number: sn, book_quantity: 1 });
  }
  for (const l of LOCS) {
    const q = qty.get(key(l.warehouse_id, l.bin_id))!;
    if (q > 0) snapshot.push({ product_id: QTY_PRODUCT, warehouse_id: l.warehouse_id, bin_id: l.bin_id, book_quantity: q });
  }

  const serialMoves: SerialMove[] = [];
  const qtyMoves: QtyMove[] = [];
  const scans: ScanRow[] = [];
  let docSeq = 0;
  let newSn = 0;
  // 盘点顺序：每个库位一次，随机插在业务之间
  const visitOrder = [...LOCS].sort(() => r() - 0.5);
  const steps: Array<'BIZ' | 'VISIT'> = [...visitOrder.map(() => 'VISIT' as const), ...Array.from({ length: 6 + Math.floor(r() * 12) }, () => 'BIZ' as const)].sort(() => r() - 0.5);
  let visitIdx = 0;
  for (const s of steps) {
    const at = ts(clock++);
    if (s === 'BIZ') {
      const kind = r();
      if (kind < 0.5 && businessSns.length) {
        const sn = pick(businessSns);
        const from = book.get(sn)!;
        const to: BookPosition = r() < 0.3 ? { ...from, status_id: from.status_id === 'STOCK' ? 'SOLD' : 'STOCK' } : { ...from, ...pick(ALL_LOCS), status_id: 'STOCK' };
        book.set(sn, to);
        serialMoves.push({ serial_number: sn, at, from, to, doc_no: `DOC-${++docSeq}` });
      } else if (kind < 0.65) {
        const sn = `NEW${newSn++}`;
        const to: BookPosition = { product_id: 10, ...pick(ALL_LOCS), status_id: 'STOCK' };
        book.set(sn, to);
        businessSns.push(sn);
        serialMoves.push({ serial_number: sn, at, from: null, to, doc_no: `DOC-${++docSeq}` });
      } else {
        // 数量物料只在仓库 1 发生业务
        const l = pick(LOCS.filter((x) => x.warehouse_id === 1));
        const k = key(l.warehouse_id, l.bin_id);
        const cur = qty.get(k)!;
        const delta = r() < 0.5 ? -Math.floor(r() * (cur + 1)) : 1 + Math.floor(r() * 5);
        if (delta === 0) continue;
        qty.set(k, cur + delta);
        qtyMoves.push({ product_id: QTY_PRODUCT, ...l, delta, at, doc_no: `DOC-${++docSeq}` });
      }
    } else {
      const l = visitOrder[visitIdx++];
      for (const [sn, p] of book) {
        if (p.status_id === 'STOCK' && p.warehouse_id === l.warehouse_id && p.bin_id === l.bin_id) {
          scans.push({ scanned_at: at, warehouse_id: l.warehouse_id, bin_id: l.bin_id, serial_number: sn });
        }
      }
      scans.push({ scanned_at: at, warehouse_id: l.warehouse_id, bin_id: l.bin_id, product_id: QTY_PRODUCT, quantity: qty.get(key(l.warehouse_id, l.bin_id))! });
    }
  }
  const asOf = ts(clock++);
  const devicesNow = new Map(book);
  const snapshotSns = new Set(snapshot.filter((s) => s.serial_number).map((s) => s.serial_number!));
  const scenario: Scenario = {
    snapshotAt, asOf, snapshot, scans, serialMoves, qtyMoves, devicesNow,
    staticInScope: staticSns.filter((sn) => snapshotSns.has(sn)),
    staticSold: staticSns.filter((sn) => book.get(sn)!.status_id === 'SOLD'),
  };
  return { scenario, r, clock };
}

const run = (s: Scenario) => computeDiffs({ scope: SCOPE, ...s });
const open = (diffs: DiffRow[]) => diffs.filter((d) => !d.auto_resolved);

describe('Property 1: 盘点期间业务不产生假差异', () => {
  it('如实扫码时没有任何未消除的差异', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const { scenario } = buildScenario(seed);
        expect(open(run(scenario))).toEqual([]);
      }),
      { numRuns: 300 }
    );
  });

  it('盘点期间出库的设备没扫到：自动消除并记录单据号', () => {
    const at0 = ts(0);
    const diffs = computeDiffs({
      scope: SCOPE, snapshotAt: at0, asOf: ts(10),
      snapshot: [{ product_id: 10, warehouse_id: 1, bin_id: 0, serial_number: 'A', book_quantity: 1 }],
      scans: [],
      serialMoves: [{ serial_number: 'A', at: ts(2), from: { product_id: 10, warehouse_id: 1, bin_id: 0, status_id: 'STOCK' }, to: { product_id: 10, warehouse_id: null, bin_id: 0, status_id: 'SOLD' }, doc_no: 'SO-1' }],
      qtyMoves: [],
      devicesNow: new Map(),
    });
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({ diff_type: 'LOSS', auto_resolved: true, resolved_by_doc: 'SO-1' });
  });
});

describe('Property 2: 真实差异被识别', () => {
  it('注入的丢失、多出、错位、状态不符、数量差异恰好被识别，类型正确', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const { scenario, r, clock } = buildScenario(seed);
        const expected = new Map<string, string>();
        const scans = [...scenario.scans];
        const pool = [...scenario.staticInScope];
        // 丢失：静态在库设备的扫码去掉
        const lost = pool.shift();
        if (lost) {
          const idx = scans.findIndex((s) => s.serial_number === lost);
          scans.splice(idx, 1);
          expected.set(lost, 'LOSS');
        }
        // 错位：静态在库设备在另一个仓库被扫到
        const moved = pool.shift();
        if (moved) {
          const idx = scans.findIndex((s) => s.serial_number === moved);
          const s = scans[idx];
          scans[idx] = { ...s, warehouse_id: s.warehouse_id === 1 ? 2 : 1 };
          expected.set(moved, 'LOCATION');
        }
        // 状态不符：账面已售出的静态设备被扫到
        const sold = scenario.staticSold[0];
        if (sold) {
          scans.push({ scanned_at: ts(clock + 1), warehouse_id: 2, bin_id: 1, serial_number: sold });
          expected.set(sold, 'STATUS');
        }
        // 多出：系统里没有的序列号
        scans.push({ scanned_at: ts(clock + 2), warehouse_id: 1, bin_id: 2, serial_number: 'UNKNOWN-1', product_id: 11 });
        expected.set('UNKNOWN-1', 'GAIN');
        // 数量差异：仓库 2（无数量业务）某库位多录
        const extra = 1 + Math.floor(r() * 3);
        const qIdx = scans.findIndex((s) => s.product_id === QTY_PRODUCT && s.serial_number == null && s.warehouse_id === 2);
        scans[qIdx] = { ...scans[qIdx], quantity: Number(scans[qIdx].quantity) + extra };
        expected.set(`QTY:${scans[qIdx].warehouse_id}:${scans[qIdx].bin_id}`, 'QTY');

        const diffs = open(computeDiffs({ scope: SCOPE, ...scenario, scans, asOf: ts(clock + 3) }));
        const got = new Map(diffs.map((d) => [d.serial_number ?? `QTY:${d.book_warehouse_id}:${d.book_bin_id}`, d.diff_type]));
        expect(got).toEqual(expected);
        const qtyDiff = diffs.find((d) => d.diff_type === 'QTY')!;
        expect(qtyDiff.count_quantity - qtyDiff.book_quantity).toBe(extra);
      }),
      { numRuns: 300 }
    );
  });

  it('补录单据后复算：账面与实物一致的差异自动消除', () => {
    const p = (w: number, b: number, status = 'STOCK'): BookPosition => ({ product_id: 10, warehouse_id: w, bin_id: b, status_id: status });
    const base = {
      scope: SCOPE, snapshotAt: ts(0),
      snapshot: [{ product_id: 10, warehouse_id: 1, bin_id: 1, serial_number: 'A', book_quantity: 1 }],
      scans: [{ scanned_at: ts(2), warehouse_id: 2, bin_id: 1, serial_number: 'A' }] as ScanRow[],
      qtyMoves: [], devicesNow: new Map<string, BookPosition>(),
    };
    expect(open(computeDiffs({ ...base, asOf: ts(3), serialMoves: [] }))).toHaveLength(1);
    const fixed = computeDiffs({ ...base, asOf: ts(9), serialMoves: [{ serial_number: 'A', at: ts(5), from: p(1, 1), to: p(2, 1), doc_no: 'DB-1' }] });
    expect(fixed[0]).toMatchObject({ diff_type: 'LOCATION', auto_resolved: true, resolved_by_doc: 'DB-1' });
  });
});

describe('Property 3: 扫码幂等', () => {
  it('同一批扫码以任意顺序、任意重复多次上传，结果与只上传一次相同', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), fc.array(fc.nat(), { minLength: 1, maxLength: 40 }), (seed, picks) => {
        const { scenario } = buildScenario(seed);
        const tagged = scenario.scans.map((s, i) => ({ ...s, client_scan_id: `c-${i}` }));
        // 一次上传
        const once = newScansOnly(new Set(), tagged);
        // 多批：每批是原始记录的任意子集（含重复），最后补一批全量（联网后补传）
        const stored: typeof tagged = [];
        const batches = [picks.map((p) => tagged[p % tagged.length]), tagged, [...tagged].reverse()];
        for (const b of batches) stored.push(...newScansOnly(new Set(stored.map((s) => s.client_scan_id)), b));
        expect(stored.length).toBe(once.length);
        const a = computeDiffs({ scope: SCOPE, ...scenario, scans: once });
        const b = computeDiffs({ scope: SCOPE, ...scenario, scans: stored });
        expect(b).toEqual(a);
      }),
      { numRuns: 200 }
    );
  });

  it('多人扫到同一序列号只计一次', () => {
    const eff = effectiveScans([
      { scanned_at: ts(1), warehouse_id: 1, bin_id: 1, serial_number: 'X', user_id: 1 },
      { scanned_at: ts(2), warehouse_id: 1, bin_id: 1, serial_number: 'X', user_id: 2 },
    ]);
    expect(eff.serials.size).toBe(1);
  });

  it('未盘清单只列出账面在范围内、还没扫到的', () => {
    const list = uncountedItems({
      scope: SCOPE,
      bookNow: [
        { product_id: 10, warehouse_id: 1, bin_id: 1, serial_number: 'A', book_quantity: 1 },
        { product_id: 10, warehouse_id: 1, bin_id: 2, serial_number: 'B', book_quantity: 1 },
        { product_id: 20, warehouse_id: 2, bin_id: 0, book_quantity: 5 },
        { product_id: 10, warehouse_id: 3, bin_id: 0, serial_number: 'C', book_quantity: 1 },
      ],
      scans: [{ scanned_at: ts(1), warehouse_id: 1, bin_id: 1, serial_number: 'A' }],
    });
    expect(list.map((x) => x.serial_number ?? `Q${x.product_id}`)).toEqual(['B', 'Q20']);
  });
});

describe('Property 4: 可用与预留', () => {
  it('可用 = 计入可用仓库的在库 − 有效预留 ≥ 0；预留不超过未出库未预留与可用', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 50 }), fc.boolean(),
        fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 50 }), fc.integer({ min: -5, max: 60 }),
        (onHand, reservedRaw, counts, lineRemaining, alreadyRaw, qty) => {
          const reserved = Math.min(onHand, reservedRaw);
          const available = availableQuantity(onHand, reserved, counts);
          expect(available).toBeGreaterThanOrEqual(0);
          expect(available).toBe(counts ? onHand - reserved : 0);
          const alreadyReserved = Math.min(lineRemaining, alreadyRaw);
          const ok = validateReservation({ lineRemaining, available, alreadyReserved, qty }).length === 0;
          expect(ok).toBe(qty > 0 && qty <= Math.min(lineRemaining - alreadyReserved, available));
        }
      )
    );
  });

  it('自动选号按入库先后，不重复，不超过候选数', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 0, maxLength: 20 }),
        fc.integer({ min: 0, max: 30 }),
        (sns, n) => {
          const candidates = sns.map((sn, i) => ({ serial_number: sn, inbound_at: ts(sns.length - i) }));
          const picked = pickReservationSerials(candidates, n);
          expect(new Set(picked).size).toBe(picked.length);
          expect(picked.length).toBe(Math.min(n, sns.length));
          // 先入库的先选
          const order = [...candidates].sort((a, b) => a.inbound_at.localeCompare(b.inbound_at)).map((c) => c.serial_number);
          expect(picked).toEqual(order.slice(0, picked.length));
        }
      )
    );
  });

  it('预留给其他合同、在不可用仓库、不在库的设备不能用', () => {
    const d = { serial_number: 'A', status_id: 'STOCK', warehouse_counts_available: true, reserved_for: 7, reserved_contract_no: 'SO-7' };
    expect(assertDeviceUsable(d, 7)).toEqual([]);
    expect(assertDeviceUsable(d, 8)[0].message).toBe('A 设备已预留给合同 SO-7');
    expect(assertDeviceUsable({ ...d, reserved_for: null }, null)).toEqual([]);
    expect(assertDeviceUsable({ ...d, warehouse_counts_available: false, warehouse_name: '待检区' })[0].message).toBe('A 设备在待检区，暂不可用');
    expect(assertDeviceUsable({ ...d, status_id: 'LOAN', status_name: '借出中' })[0].message).toBe('A 当前为“借出中”，不在库');
  });

  it('成品只能按序列号；有库存后不能改管理方式', () => {
    expect(validateTrackModeChange({ material_attribute: 'FINISHED' }, 'QUANTITY', false)[0].message).toBe('成品只能按序列号管理');
    expect(validateTrackModeChange({ material_attribute: 'PART' }, 'QUANTITY', true)[0].message).toBe('已有库存或单据，不能修改管理方式');
    expect(validateTrackModeChange({ material_attribute: 'PART' }, 'QUANTITY', false)).toEqual([]);
    expect(validateTrackModeChange({ material_attribute: 'PART', track_mode: 'QUANTITY' }, 'QUANTITY', true)).toEqual([]);
  });
});

describe('Property 5: 调拨守恒', () => {
  it('任意签收、拒收序列：签收 + 拒收 ≤ 发出；源仓库 + 在途 + 目标仓库 = 发出前源仓库', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }), fc.integer({ min: 0, max: 30 }),
        fc.array(fc.record({ receive: fc.integer({ min: 0, max: 12 }), reject: fc.integer({ min: 0, max: 12 }), reason: fc.boolean() }), { maxLength: 8 }),
        (sent, extraSource, ops) => {
          const origin = sent + extraSource;
          const line = { quantity: sent, received: 0, rejected: 0 };
          for (const op of ops) {
            const v = validateTransferReceive(line, op.receive, op.reject, op.reason ? '包装破损' : '');
            if (v.length) continue;
            line.received += op.receive;
            line.rejected += op.reject;
          }
          expect(line.received + line.rejected).toBeLessThanOrEqual(line.quantity);
          const source = origin - sent + line.rejected;
          const transit = sent - line.received - line.rejected;
          const target = line.received;
          expect(transit).toBeGreaterThanOrEqual(0);
          expect(source + transit + target).toBe(origin);
          const status = transferStatusAfter([line]);
          if (transit === 0) expect(['RECEIVED', 'REJECTED']).toContain(status);
          else expect(['IN_TRANSIT', 'PARTIAL']).toContain(status);
        }
      )
    );
  });

  it('拒收必须填原因；退料不超过领用未退数量', () => {
    expect(validateTransferReceive({ quantity: 3, received: 0, rejected: 0 }, 1, 1, '')[0].message).toBe('请填写原因');
    expect(validateTransferReceive({ quantity: 3, received: 2, rejected: 0 }, 2, 0)[0].message).toBe('签收与拒收合计不能超过发出数量');
    expect(validateIssueReturn({ quantity: 5, returned: 3 }, 3)[0].message).toBe('最多还能退 2');
    expect(validateIssueReturn({ quantity: 5, returned: 3 }, 2)).toEqual([]);
  });
});

describe('确认环节与盘点计划', () => {
  it('金额门槛：差异金额不足时跳过财务环节', () => {
    const steps = DEFAULT_CONFIRM_STEPS.STOCKTAKE.map((s) => ({ ...s, enabled: true }));
    expect(activeConfirmSteps(steps, 5000).steps.map((s) => s.name)).toEqual(['差异审批']);
    expect(activeConfirmSteps(steps, 10000).steps.map((s) => s.name)).toEqual(['差异审批', '财务确认']);
  });

  it('周期生成：每月 / 每季 / 每年在指定日之后生成一次', () => {
    expect(scheduleDue({ period: 'MONTHLY', day_of_period: 1 }, '2026-11-01')).toBe(true);
    expect(scheduleDue({ period: 'MONTHLY', day_of_period: 1, last_generated_at: '2026-11-01T00:00:00Z' }, '2026-11-15')).toBe(false);
    expect(scheduleDue({ period: 'MONTHLY', day_of_period: 5 }, '2026-11-04')).toBe(false);
    expect(scheduleDue({ period: 'QUARTERLY', day_of_period: 1 }, '2026-11-01')).toBe(false);
    expect(scheduleDue({ period: 'QUARTERLY', day_of_period: 1 }, '2026-10-02')).toBe(true);
    expect(scheduleDue({ period: 'YEARLY', day_of_period: 1, last_generated_at: '2026-01-01' }, '2026-01-20')).toBe(false);
  });
});

// --------------------------------------------
// WP4 仓储简化：确认环节可全部关闭、一人盘点、全部按建议处理、发出即签收、移库
// --------------------------------------------
describe('WP4 仓储简化规则', () => {
  const stepArb = fc.record({
    seq: fc.nat(5),
    name: fc.constantFrom('鉴定', '审批', '财务确认'),
    handler_type: fc.constantFrom<ConfirmHandlerType>('SUBMITTER_MANAGER', 'WAREHOUSE_MANAGER', 'OPS_LEAD'),
    handler_user_ids: fc.constant([] as number[]),
    overdue_action: fc.constant('REMIND' as const),
    min_amount: fc.option(fc.integer({ min: 0, max: 20000 }), { nil: null }),
    enabled: fc.boolean(),
  });

  it('确认环节可以一个都不启用（直接生效）：校验通过，本次没有要走的环节', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { maxLength: 4 }), fc.integer({ min: 0, max: 50000 }), (raw, amount) => {
        const steps = raw.map((s) => ({ ...s, enabled: false })) as ConfirmStepConfig[];
        expect(validateConfirmSteps(steps, { activeUserIds: new Set() })).toEqual([]);
        expect(confirmStepsOff(steps)).toBe(true);
        expect(activeConfirmSteps(steps, amount).steps).toEqual([]);
        // 有任一启用的环节就不是“直接生效”
        if (raw.some((s) => s.enabled)) expect(confirmStepsOff(raw as ConfirmStepConfig[])).toBe(false);
      })
    );
    expect(validateConfirmSteps([], { activeUserIds: new Set() })).toEqual([]);
    expect(DIRECT_EFFECT_TEXT).toBe('未配置确认环节，直接生效');
    // 启用的“指定人员”环节仍须选人
    expect(validateConfirmSteps([{ seq: 1, name: '审批', handler_type: 'USERS', handler_user_ids: [], overdue_action: 'REMIND', enabled: true }], { activeUserIds: new Set() })[0].message).toContain('请选择处理人');
  });

  it('盘点单：复核人可不填、可以是盘点人；不填时由创建人复核，计划生成时由第一位盘点人复核', () => {
    const base = { kind: 'SPOT', scope: { warehouse_ids: [1] }, planned_date: '2026-10-28' };
    expect(validateStocktakeInput({ ...base, assignments: [{ user_id: 5 }] })).toEqual([]);
    expect(validateStocktakeInput({ ...base, reviewer_id: 5, assignments: [{ user_id: 5 }] })).toEqual([]);
    expect(validateStocktakeInput({ ...base, reviewer_id: -1, assignments: [{ user_id: 5 }] })[0].field).toBe('reviewer_id');
    expect(validateStocktakeInput({ ...base, assignments: [] })[0].message).toBe('请至少指定一名盘点人');
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 4 }),
        (reviewer, creator, counters) => {
          const r = defaultReviewerId({ reviewer_id: reviewer, creator_id: creator, counter_ids: counters });
          if (reviewer) expect(r).toBe(reviewer);
          else if (creator) expect(r).toBe(creator);
          else expect(r).toBe(counters[0]);
          expect(r).toBeGreaterThan(0);
        }
      )
    );
  });

  it('全部按建议处理：建议的处理方式一定是该差异允许的，且通过处理校验；以实盘为准', () => {
    const statusArb = fc.constantFrom('SOLD', 'LOAN', 'ISSUED', 'SCRAP', 'REVERSED', 'LOST', 'RETURNED', 'RMA', null);
    fc.assert(
      fc.property(
        fc.constantFrom<StocktakeDiffType>('LOSS', 'GAIN', 'LOCATION', 'STATUS', 'QTY'),
        fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 50 }), statusArb,
        (diff_type, book, count, status) => {
          const diff = { diff_type, book_quantity: book, count_quantity: count, book_status_id: status };
          const sug = suggestDiffHandling(diff);
          expect(allowedDiffActions(diff)).toContain(sug.action);
          expect(validateDiffHandling(diff, sug)).toEqual([]);
          expect(sug.note.length).toBeGreaterThan(0);
          if (diff_type === 'LOSS' || diff_type === 'GAIN' || diff_type === 'QTY') expect(sug).toMatchObject({ action: 'ADJUST', note: '按实盘调整' });
          if (diff_type === 'LOCATION') expect(sug.action).toBe('FIX_LOCATION');
          if (diff_type === 'STATUS') expect(sug.action).toBe(RESTORABLE_STATUSES.includes(String(status)) ? 'FIX_LOCATION' : 'ADD_DOC');
          if (diff_type === 'QTY') expect(sug.reason_code).toBe(count < book ? 'PERMANENT' : 'INPUT_ERROR');
        }
      )
    );
    // 已填好、已自动消除、退回重盘中的不填
    expect(needsSuggestion({ auto_resolved: 0, reason_code: null, action: null })).toBe(true);
    expect(needsSuggestion({ auto_resolved: 0, reason_code: 'PERMANENT', action: null })).toBe(true);
    expect(needsSuggestion({ auto_resolved: 0, reason_code: 'PERMANENT', action: 'ADJUST' })).toBe(false);
    expect(needsSuggestion({ auto_resolved: 1, reason_code: null, action: null })).toBe(false);
    expect(needsSuggestion({ auto_resolved: 0, recount_requested: 1, reason_code: null, action: null })).toBe(false);
  });

  it('发出即签收：只有发出人本人是目标仓库负责人时', () => {
    fc.assert(
      fc.property(fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }), fc.uniqueArray(fc.integer({ min: 1, max: 20 }), { maxLength: 5 }), (sender, managers) => {
        expect(transferAutoReceives(sender, managers)).toBe(sender != null && sender > 0 && managers.includes(sender));
      })
    );
  });

  it('移库：须选仓库、至少一项物料；数量行须选物料、数量大于 0、原库位与目标库位不同', () => {
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: 2, serial_numbers: ['A'] })).toEqual([]);
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: null, lines: [{ product_id: 3, quantity: 2, from_bin_id: 5 }] })).toEqual([]);
    expect(validateBinMoveInput({ to_bin_id: 2, serial_numbers: ['A'] })[0].message).toBe('请选择仓库');
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: 2, serial_numbers: [' '] })[0].message).toBe('请添加要移库的物料');
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: 2, lines: [{ product_id: 3, quantity: 0, from_bin_id: 1 }] })[0].message).toContain('数量必须大于 0');
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: 2, lines: [{ product_id: 3, quantity: 1, from_bin_id: 2 }] })[0].message).toContain('原库位与目标库位相同');
    expect(validateBinMoveInput({ warehouse_id: 1, to_bin_id: null, lines: [{ product_id: 3, quantity: 1, from_bin_id: null }] })[0].message).toContain('原库位与目标库位相同');
  });
});

describe('库位管理未启用：只分仓库', () => {
  it('开关：只有 \'1\' 为启用；未启用时库位一律 0', () => {
    expect([binManagementEnabled('1'), binManagementEnabled(' 1 '), binManagementEnabled('0'), binManagementEnabled(undefined), binManagementEnabled(null), binManagementEnabled('true')]).toEqual([true, true, false, false, false, false]);
    expect([effectiveBinId(5, true), effectiveBinId(null, true), effectiveBinId(5, false)]).toEqual([5, 0, 0]);
  });

  it('按仓库扣减：合计够才扣，先扣不分库位，再按库位顺序；每个库位不超过余额，合计等于要扣的数量', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ bin_id: fc.nat(6), quantity: fc.integer({ min: 0, max: 20 }) }), { maxLength: 6 }), fc.integer({ min: 1, max: 60 }), (raw, qty) => {
        const balances = [...new Map(raw.map((b) => [b.bin_id, b])).values()];
        const total = balances.reduce((s, b) => s + b.quantity, 0);
        const plan = planWarehouseDeduction(balances, qty);
        if (total < qty) {
          expect(plan).toBeNull();
          return;
        }
        expect(plan).not.toBeNull();
        expect(plan!.reduce((s, p) => s + p.take, 0)).toBe(qty);
        for (const p of plan!) {
          expect(p.take).toBeGreaterThan(0);
          expect(p.take).toBeLessThanOrEqual(balances.find((b) => b.bin_id === p.bin_id)!.quantity);
        }
        // 只有最后一个库位可能没扣完；不分库位的有余额时最先扣
        plan!.slice(0, -1).forEach((p) => expect(p.take).toBe(balances.find((b) => b.bin_id === p.bin_id)!.quantity));
        const zero = balances.find((b) => b.bin_id === 0 && b.quantity > 0);
        if (zero) expect(plan![0].bin_id).toBe(0);
        expect(plan!.filter((p) => p.bin_id !== 0).map((p) => p.bin_id)).toEqual([...plan!.filter((p) => p.bin_id !== 0).map((p) => p.bin_id)].sort((a, b) => a - b));
      }),
      { numRuns: 300 }
    );
  });

  it('账面行去掉库位：序列号保留、库位为 0；数量物料按产品 + 仓库合计', () => {
    const rows = bookRowsWithoutBins([
      { product_id: 10, warehouse_id: 1, bin_id: 2, serial_number: 'A', book_quantity: 1 },
      { product_id: 20, warehouse_id: 1, bin_id: 0, book_quantity: 3 },
      { product_id: 20, warehouse_id: 1, bin_id: 2, book_quantity: 4.5 },
      { product_id: 20, warehouse_id: 2, bin_id: 1, book_quantity: 1 },
    ]);
    expect(rows).toEqual([
      { product_id: 10, warehouse_id: 1, bin_id: 0, serial_number: 'A', book_quantity: 1 },
      { product_id: 20, warehouse_id: 1, bin_id: 0, book_quantity: 7.5 },
      { product_id: 20, warehouse_id: 2, bin_id: 0, book_quantity: 1 },
    ]);
  });

  it('不分库位盘点：扫码时库位随便选、范围里的库位忽略、数量按仓库盘一次，如实盘点时没有差异；换了仓库仍是位置不符', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const { scenario, r, clock } = buildScenario(seed);
        // 序列号扫码的库位随意（不按库位管理时盘点人不选库位）；数量物料每个仓库最后按合计盘一次
        const scans: ScanRow[] = scenario.scans.filter((x) => x.serial_number).map((x) => ({ ...x, bin_id: Math.floor(r() * 3) }));
        const at = ts(clock);
        for (const w of SCOPE.warehouse_ids) {
          const total = scenario.snapshot.filter((x) => !x.serial_number && x.warehouse_id === w).reduce((s, x) => s + x.book_quantity, 0)
            + scenario.qtyMoves.filter((m) => m.warehouse_id === w).reduce((s, m) => s + m.delta, 0);
          scans.push({ scanned_at: at, warehouse_id: w, bin_id: Math.floor(r() * 3), product_id: QTY_PRODUCT, quantity: total });
        }
        const input = { ...scenario, scope: { ...SCOPE, bin_ids: [1] }, scans, asOf: ts(clock + 1) };
        expect(open(computeDiffs(computeInputWithoutBins(input)))).toEqual([]);
        // 真实差异仍被识别：静态在库设备在另一个仓库被扫到
        const moved = scenario.staticInScope[0];
        if (moved) {
          const wrong = scans.map((x) => (x.serial_number === moved ? { ...x, warehouse_id: x.warehouse_id === 1 ? 2 : 1 } : x));
          const diffs = open(computeDiffs(computeInputWithoutBins({ ...input, scans: wrong })));
          expect(diffs.map((d) => [d.serial_number, d.diff_type, d.book_bin_id, d.found_bin_id])).toEqual([[moved, 'LOCATION', 0, 0]]);
        }
      }),
      { numRuns: 300 }
    );
  });
});

describe('功能区管理默认关闭：聚焦多仓管理', () => {
  it('开关解析与 HQ 标签：只有 "1" 为启用，HQ 显示为常规仓', () => {
    expect([
      zoneManagementEnabled('1'),
      zoneManagementEnabled(' 1 '),
      zoneManagementEnabled('0'),
      zoneManagementEnabled(undefined),
      zoneManagementEnabled(null),
      zoneManagementEnabled('true'),
    ]).toEqual([true, true, false, false, false, false]);
    expect(WAREHOUSE_TYPE_LABELS.HQ).toBe('常规仓');
    expect(zoneManagementOffWarning(0)).toBeNull();
    expect(zoneManagementOffWarning(3)).toContain('3 件库存');
  });

  it('仓库列表过滤：功能区关闭时隐藏 0 库存系统功能区，勾选后仅展开非零系统区，开启后全展示', () => {
    const sample = [
      { id: 1, status: 'ACTIVE', type: 'HQ' as const, system: false, stock_quantity: 25 },
      { id: 2, status: 'ACTIVE', type: 'SITE_SPARE' as const, system: false, stock_quantity: 0 },
      { id: 3, status: 'DISABLED', type: 'HQ' as const, system: false, stock_quantity: 0 },
      { id: 4, status: 'ACTIVE', type: 'IN_TRANSIT' as const, system: true, stock_quantity: 2 },
      { id: 5, status: 'ACTIVE', type: 'INSPECTION' as const, system: true, stock_quantity: 0 },
      { id: 6, status: 'ACTIVE', type: 'NONCONFORMING' as const, system: true, stock_quantity: 0 },
      { id: 7, status: 'ACTIVE', type: 'REPAIR' as const, system: true, stock_quantity: 0 },
    ];
    expect(filterVisibleWarehouses(sample, { showDisabled: false, zonesOn: false }).map((w) => w.id)).toEqual([1, 2]);
    expect(filterVisibleWarehouses(sample, { showDisabled: true, zonesOn: false }).map((w) => w.id)).toEqual([1, 2, 3]);
    expect(filterVisibleWarehouses(sample, { showDisabled: false, zonesOn: false, showNonZeroZones: true }).map((w) => w.id)).toEqual([1, 2, 4]);
    expect(filterVisibleWarehouses(sample, { showDisabled: false, zonesOn: true }).map((w) => w.id)).toEqual([1, 2, 4, 5, 6, 7]);
  });

  it('库存总览功能区列显隐：关闭时全 0 隐藏，有非零库存自动显示对应列；开启时全部显示', () => {
    expect(visibleZoneColumns({ inspecting: 0, nonconforming: 0, inRepair: 0, inTransit: 0 }, false)).toEqual({
      inspecting: false,
      nonconforming: false,
      inRepair: false,
      inTransit: false,
    });
    expect(visibleZoneColumns({ inspecting: 0, nonconforming: 0, inRepair: 1, inTransit: 2 }, false)).toEqual({
      inspecting: false,
      nonconforming: false,
      inRepair: true,
      inTransit: true,
    });
    expect(visibleZoneColumns({ inspecting: 0, nonconforming: 0, inRepair: 0, inTransit: 0 }, true)).toEqual({
      inspecting: true,
      nonconforming: true,
      inRepair: true,
      inTransit: true,
    });
  });
});
