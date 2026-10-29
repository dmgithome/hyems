import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import Database from 'better-sqlite3';
import { initWarehouseSchema } from '../backend/warehouse/schema';
import { Ledger, type LedgerLine } from '../backend/warehouse/ledger';
import { FlowError } from '../backend/flow/common';

// --------------------------------------------
// 库存账属性测试（S5 Property 6、7）：内存库 + 最小表结构
// 默认按启用库位管理测（库位维度最严格）；末尾另测未启用（默认配置）时只分仓库
// --------------------------------------------
const setBins = (db: Database.Database, on: boolean) =>
  db.prepare(`INSERT INTO system_settings (key, value) VALUES ('bin_management', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(on ? '1' : '0');

function makeDb(opts: { bins?: boolean } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, display_name TEXT, status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE enum_types (code TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE enum_items (type_code TEXT, id TEXT, label TEXT, color TEXT, PRIMARY KEY (type_code, id));
    CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by INTEGER, updated_at TEXT);
    CREATE TABLE products (id INTEGER PRIMARY KEY, model_code TEXT, model_name TEXT, material_attribute TEXT DEFAULT 'PART', standard_price REAL DEFAULT 0);
    CREATE TABLE sales_contracts (id INTEGER PRIMARY KEY, contract_no TEXT);
    CREATE TABLE devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, serial_number TEXT UNIQUE NOT NULL, product_model_id INTEGER NOT NULL, model_name TEXT, model_code TEXT,
      status_name TEXT DEFAULT '在库', status_id TEXT DEFAULT 'STOCK', location TEXT, current_company_name TEXT, install_date TEXT, warranty_end_date TEXT,
      purchase_contract_id INTEGER, sales_contract_id INTEGER, custom_fields TEXT
    );
    CREATE TABLE stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, product_model_id INTEGER, model_name TEXT, warehouse TEXT, movement_date TEXT, movement_type_id TEXT, movement_type_name TEXT,
      quantity INTEGER, company_id INTEGER, company_name TEXT, terminal_customer_id INTEGER, terminal_customer_name TEXT, contract_id INTEGER, contract_type TEXT,
      related_document_no TEXT, operator TEXT, operator_id INTEGER
    );
    CREATE TABLE stock_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, doc_no TEXT UNIQUE, contract_id INTEGER, contract_type TEXT, company_id INTEGER, company_name TEXT,
      terminal_customer_id INTEGER, terminal_customer_name TEXT, direction TEXT, business_type TEXT, warehouse TEXT, movement_date TEXT, total_quantity INTEGER,
      remarks TEXT, created_by_id INTEGER, operator TEXT, operator_id INTEGER, reversal_of_doc_id INTEGER, reversed INTEGER NOT NULL DEFAULT 0, reversal_reason TEXT
    );
    CREATE TABLE stock_document_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, contract_line_id INTEGER, product_model_id INTEGER NOT NULL, product_name TEXT, warehouse TEXT, quantity INTEGER NOT NULL
    );
    CREATE TABLE stock_document_line_items (id INTEGER PRIMARY KEY AUTOINCREMENT, document_line_id INTEGER NOT NULL, serial_number TEXT NOT NULL, reversed_at TEXT);
  `);
  initWarehouseSchema(db);
  db.prepare(`INSERT INTO products (id, model_code, model_name) VALUES (1, 'CAB', '柜子'), (2, 'SCR', '螺丝')`).run();
  db.prepare(`UPDATE products SET track_mode = 'QUANTITY' WHERE id = 2`).run();
  db.prepare(`INSERT INTO warehouses (code, name, type, counts_available) VALUES ('WH-B', '二号仓', 'HQ', 1)`).run();
  const whs = (db.prepare(`SELECT id FROM warehouses WHERE type = 'HQ' ORDER BY id`).all() as any[]).map((r) => r.id as number);
  for (const w of whs) {
    db.prepare(`INSERT INTO warehouse_bins (warehouse_id, code) VALUES (?, 'X'), (?, 'Y')`).run(w, w);
  }
  const bins = new Map<number, number[]>(whs.map((w) => [w, [0, ...(db.prepare('SELECT id FROM warehouse_bins WHERE warehouse_id = ?').all(w) as any[]).map((b) => b.id)]]));
  setBins(db, opts.bins ?? true);
  let n = 0;
  const ledger = new Ledger(db, (p) => `${p}-${++n}`);
  return { db, ledger, whs, bins };
}

const state = (db: Database.Database) => ({
  devices: db.prepare('SELECT serial_number, status_id, warehouse_id, bin_id FROM devices ORDER BY serial_number').all(),
  balances: db.prepare('SELECT product_id, warehouse_id, bin_id, quantity FROM stock_balances WHERE quantity <> 0 ORDER BY product_id, warehouse_id, bin_id').all(),
});

type Op =
  | { kind: 'IN_QTY'; w: number; b: number; q: number }
  | { kind: 'OUT_QTY'; w: number; b: number; q: number }
  | { kind: 'MOVE_QTY'; w: number; b: number; w2: number; b2: number; q: number }
  | { kind: 'IN_SN'; s: number; w: number; b: number }
  | { kind: 'OUT_SN'; s: number; status: string }
  | { kind: 'MOVE_SN'; s: number; w: number; b: number }
  | { kind: 'REVERSE'; pick: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('IN_QTY' as const), w: fc.nat(1), b: fc.nat(2), q: fc.integer({ min: 1, max: 9 }) }),
  fc.record({ kind: fc.constant('OUT_QTY' as const), w: fc.nat(1), b: fc.nat(2), q: fc.integer({ min: 1, max: 9 }) }),
  fc.record({ kind: fc.constant('MOVE_QTY' as const), w: fc.nat(1), b: fc.nat(2), w2: fc.nat(1), b2: fc.nat(2), q: fc.integer({ min: 1, max: 9 }) }),
  fc.record({ kind: fc.constant('IN_SN' as const), s: fc.nat(4), w: fc.nat(1), b: fc.nat(2) }),
  fc.record({ kind: fc.constant('OUT_SN' as const), s: fc.nat(4), status: fc.constantFrom('SOLD', 'ISSUED', 'LOST', 'SCRAP') }),
  fc.record({ kind: fc.constant('MOVE_SN' as const), s: fc.nat(4), w: fc.nat(1), b: fc.nat(2) }),
  fc.record({ kind: fc.constant('REVERSE' as const), pick: fc.nat(50) })
);

function apply(env: ReturnType<typeof makeDb>, op: Op, posted: number[]) {
  const { db, ledger, whs, bins } = env;
  const place = (w: number, b: number) => ({ warehouse_id: whs[w], bin_id: bins.get(whs[w])![b] });
  const sn = (s: number) => `S${s}`;
  const dev = (s: number) => db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn(s)) as any;
  const line = (l: LedgerLine) => [l];
  try {
    db.transaction(() => {
      let doc: { id: number } | null = null;
      switch (op.kind) {
        case 'IN_QTY':
          doc = ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: line({ product_id: 2, quantity: op.q, from: null, to: place(op.w, op.b) }) });
          break;
        case 'OUT_QTY':
          doc = ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: line({ product_id: 2, quantity: op.q, from: place(op.w, op.b), to: null }) });
          break;
        case 'MOVE_QTY':
          doc = ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: line({ product_id: 2, quantity: op.q, from: place(op.w, op.b), to: place(op.w2, op.b2) }) });
          break;
        case 'IN_SN': {
          const d = dev(op.s);
          doc = ledger.postStockDocument({
            prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN',
            lines: line({ product_id: 1, serial_numbers: [sn(op.s)], from: null, to: place(op.w, op.b), create_devices: !d || d.status_id === 'REVERSED' ? { model_name: '柜子', model_code: 'CAB', source: 'TEST' } : undefined }),
          });
          break;
        }
        case 'OUT_SN': {
          const d = dev(op.s);
          if (!d || d.status_id !== 'STOCK') return;
          doc = ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: line({ product_id: 1, serial_numbers: [sn(op.s)], from: { warehouse_id: d.warehouse_id, bin_id: d.bin_id }, to: null, out_status: op.status }) });
          break;
        }
        case 'MOVE_SN': {
          const d = dev(op.s);
          if (!d || d.status_id !== 'STOCK') return;
          doc = ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: line({ product_id: 1, serial_numbers: [sn(op.s)], from: { warehouse_id: d.warehouse_id, bin_id: d.bin_id }, to: place(op.w, op.b) }) });
          break;
        }
        case 'REVERSE': {
          if (posted.length === 0) return;
          ledger.reverseDocument(posted[op.pick % posted.length], '测试冲红');
          break;
        }
      }
      if (doc) posted.push(doc.id);
    })();
  } catch (e) {
    if (!(e instanceof FlowError)) throw e;
  }
}

describe('Property 6: 数量余额不为负、序列号唯一位置', () => {
  it('任意单据序列之后余额 ≥ 0，在库序列号恰好属于一个仓库，余额等于变动记录之和', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 40 }), (ops) => {
        const env = makeDb();
        const posted: number[] = [];
        for (const op of ops) {
          apply(env, op, posted);
          const neg = env.db.prepare('SELECT COUNT(*) AS c FROM stock_balances WHERE quantity < 0').get() as any;
          expect(neg.c).toBe(0);
          const homeless = env.db.prepare(`SELECT COUNT(*) AS c FROM devices WHERE status_id = 'STOCK' AND warehouse_id IS NULL`).get() as any;
          expect(homeless.c).toBe(0);
        }
        // 账面变动记录与余额一致（盘点据此还原任意时刻账面）
        const byMoves = env.db.prepare('SELECT product_id, warehouse_id, bin_id, ROUND(SUM(delta), 6) AS q FROM stock_qty_moves GROUP BY product_id, warehouse_id, bin_id HAVING q <> 0 ORDER BY product_id, warehouse_id, bin_id').all() as any[];
        const bal = env.db.prepare('SELECT product_id, warehouse_id, bin_id, quantity AS q FROM stock_balances WHERE quantity <> 0 ORDER BY product_id, warehouse_id, bin_id').all() as any[];
        expect(byMoves).toEqual(bal);
        env.db.close();
      }),
      { numRuns: 120 }
    );
  });
});

describe('Property 7: 调整可撤回', () => {
  it('任意单据冲红后，受影响设备的位置、状态与数量余额恢复到单据前', () => {
    fc.assert(
      fc.property(fc.array(opArb.filter((o) => o.kind !== 'REVERSE'), { minLength: 0, maxLength: 20 }), opArb.filter((o) => o.kind !== 'REVERSE'), (setup, target) => {
        const env = makeDb();
        const posted: number[] = [];
        for (const op of setup) apply(env, op, posted);
        const before = state(env.db);
        const count = posted.length;
        apply(env, target, posted);
        if (posted.length === count) {
          // 目标单据不合法（库存不足等），跳过
          env.db.close();
          return;
        }
        const after = state(env.db);
        env.db.transaction(() => env.ledger.reverseDocument(posted[posted.length - 1], '冲红'))();
        const restored = state(env.db);
        // 由目标单据新建的设备档案冲红后为“已冲红”，其余完全还原
        const created = (after.devices as any[]).filter((d) => !(before.devices as any[]).some((b) => b.serial_number === d.serial_number)).map((d) => d.serial_number);
        expect((restored.devices as any[]).filter((d) => !created.includes(d.serial_number))).toEqual(before.devices);
        (restored.devices as any[]).filter((d) => created.includes(d.serial_number)).forEach((d) => expect(d.status_id).toBe('REVERSED'));
        expect(restored.balances).toEqual(before.balances);
        // 再冲一次被拒绝
        expect(() => env.db.transaction(() => env.ledger.reverseDocument(posted[posted.length - 1], '再冲'))()).toThrow();
        env.db.close();
      }),
      { numRuns: 150 }
    );
  });
});

describe('移出与移入相同位置', () => {
  it('拒绝原地移动（否则该单据没有变动记录，之后无法冲红）', () => {
    const env = makeDb();
    const place = { warehouse_id: env.whs[0], bin_id: env.bins.get(env.whs[0])![1] };
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 1, serial_numbers: ['S1'], from: null, to: place, create_devices: { model_name: '柜子', model_code: 'CAB', source: 'TEST' } }] });
    expect(() => env.ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: [{ product_id: 1, serial_numbers: ['S1'], from: place, to: place }] })).toThrow('不需要移动');
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 2, quantity: 3, from: null, to: place }] });
    expect(() => env.ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: [{ product_id: 2, quantity: 1, from: place, to: place }] })).toThrow('位置相同');
    env.db.close();
  });
});

describe('冲红还原离库设备的位置', () => {
  it('已售出设备被重新入库到另一库位，冲红后回到已售出且位置为售出前的库位', () => {
    const env = makeDb();
    const [b0, b1] = env.bins.get(env.whs[0])!;
    const w = env.whs[0];
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 1, serial_numbers: ['S0'], from: null, to: { warehouse_id: w, bin_id: b1 }, create_devices: { model_name: '柜子', model_code: 'CAB', source: 'TEST' } }] });
    env.ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: [{ product_id: 1, serial_numbers: ['S0'], from: { warehouse_id: w, bin_id: b1 }, to: null, out_status: 'SOLD' }] });
    const doc = env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 1, serial_numbers: ['S0'], from: null, to: { warehouse_id: w, bin_id: b0 } }] });
    env.ledger.reverseDocument(doc.id, '录错');
    expect(env.db.prepare('SELECT status_id, warehouse_id, bin_id FROM devices WHERE serial_number = ?').get('S0')).toEqual({ status_id: 'SOLD', warehouse_id: w, bin_id: b1 });
    env.db.close();
  });
});

// --------------------------------------------
// 未启用库位管理（默认）：只分仓库
// --------------------------------------------
/** 按仓库看的账面：设备（状态、仓库），数量余额按产品 + 仓库合计 */
const warehouseState = (db: Database.Database) => ({
  devices: db.prepare('SELECT serial_number, status_id, warehouse_id FROM devices ORDER BY serial_number').all(),
  balances: db.prepare('SELECT product_id, warehouse_id, ROUND(SUM(quantity), 6) AS q FROM stock_balances GROUP BY product_id, warehouse_id HAVING q <> 0 ORDER BY product_id, warehouse_id').all(),
});

describe('库位管理未启用：只分仓库', () => {
  it('启用期间放在库位上的库存关闭后照常可用：新单据一律不分库位，数量按仓库合计扣减，余额 ≥ 0 且等于变动之和', () => {
    fc.assert(
      fc.property(fc.array(opArb.filter((o) => o.kind !== 'REVERSE'), { minLength: 1, maxLength: 15 }), fc.array(opArb, { minLength: 1, maxLength: 30 }), (setup, ops) => {
        const env = makeDb({ bins: true });
        const posted: number[] = [];
        for (const op of setup) apply(env, op, posted);
        setBins(env.db, false);
        const firstNew = Number((env.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM stock_documents').get() as any).id);
        for (const op of ops) {
          // 按仓库合计够就能扣（不看库位）
          if (op.kind === 'OUT_QTY') {
            const w = env.whs[op.w];
            const total = Number((env.db.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = 2 AND warehouse_id = ?').get(w) as any).q);
            const before = posted.length;
            apply(env, op, posted);
            expect(posted.length > before).toBe(total >= op.q);
          } else apply(env, op, posted);
          expect((env.db.prepare('SELECT COUNT(*) AS c FROM stock_balances WHERE quantity < 0').get() as any).c).toBe(0);
        }
        // 关闭后的新单据：明细与流水的库位都是 0
        const newLines = env.db.prepare('SELECT bin_id, to_bin_id FROM stock_document_lines WHERE document_id > ?').all(firstNew) as any[];
        newLines.forEach((l) => {
          expect(l.bin_id).toBe(0);
          expect([0, null]).toContain(l.to_bin_id);
        });
        const newDocs = (env.db.prepare('SELECT doc_no FROM stock_documents WHERE id > ?').all(firstNew) as any[]).map((d) => d.doc_no);
        if (newDocs.length) {
          const bins = env.db.prepare(`SELECT DISTINCT bin_id FROM stock_movements WHERE related_document_no IN (${newDocs.map(() => '?').join(',')})`).all(...newDocs) as any[];
          bins.forEach((b) => expect(b.bin_id).toBe(0));
        }
        const byMoves = env.db.prepare('SELECT product_id, warehouse_id, bin_id, ROUND(SUM(delta), 6) AS q FROM stock_qty_moves GROUP BY product_id, warehouse_id, bin_id HAVING q <> 0 ORDER BY product_id, warehouse_id, bin_id').all() as any[];
        const bal = env.db.prepare('SELECT product_id, warehouse_id, bin_id, quantity AS q FROM stock_balances WHERE quantity <> 0 ORDER BY product_id, warehouse_id, bin_id').all() as any[];
        expect(byMoves).toEqual(bal);
        env.db.close();
      }),
      { numRuns: 120 }
    );
  });

  it('冲红后按仓库看恢复到单据前（设备状态与所在仓库、各仓库数量合计）', () => {
    fc.assert(
      fc.property(
        fc.array(opArb.filter((o) => o.kind !== 'REVERSE'), { minLength: 0, maxLength: 12 }),
        fc.array(opArb.filter((o) => o.kind !== 'REVERSE'), { minLength: 0, maxLength: 12 }),
        opArb.filter((o) => o.kind !== 'REVERSE'),
        (enabledSetup, disabledSetup, target) => {
          const env = makeDb({ bins: true });
          const posted: number[] = [];
          for (const op of enabledSetup) apply(env, op, posted);
          setBins(env.db, false);
          for (const op of disabledSetup) apply(env, op, posted);
          const before = warehouseState(env.db);
          const count = posted.length;
          apply(env, target, posted);
          if (posted.length === count) {
            env.db.close();
            return;
          }
          const after = warehouseState(env.db);
          env.db.transaction(() => env.ledger.reverseDocument(posted[posted.length - 1], '冲红'))();
          const restored = warehouseState(env.db);
          const created = (after.devices as any[]).filter((d) => !(before.devices as any[]).some((b) => b.serial_number === d.serial_number)).map((d) => d.serial_number);
          expect((restored.devices as any[]).filter((d) => !created.includes(d.serial_number))).toEqual(before.devices);
          expect(restored.balances).toEqual(before.balances);
          env.db.close();
        }
      ),
      { numRuns: 150 }
    );
  });

  it('同一仓库内换库位不算移动；数量按仓库扣减时先扣不分库位的', () => {
    const env = makeDb({ bins: true });
    const w = env.whs[0];
    const [b0, b1, b2] = env.bins.get(w)!;
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 1, serial_numbers: ['S1'], from: null, to: { warehouse_id: w, bin_id: b1 }, create_devices: { model_name: '柜子', model_code: 'CAB', source: 'TEST' } }] });
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 2, quantity: 3, from: null, to: { warehouse_id: w, bin_id: b2 } }, { product_id: 2, quantity: 2, from: null, to: { warehouse_id: w, bin_id: b1 } }] });
    setBins(env.db, false);
    expect(env.ledger.binsEnabled()).toBe(false);
    expect(env.ledger.requireBin(w, b1)).toBe(0);
    expect(env.ledger.requireBin(w, 999)).toBe(0);
    expect(env.ledger.binCode(b1)).toBeNull();
    expect(env.ledger.balance(2, w, b1)).toBe(5);
    expect(() => env.ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: [{ product_id: 1, serial_numbers: ['S1'], from: { warehouse_id: w, bin_id: b1 }, to: { warehouse_id: w, bin_id: b2 } }] })).toThrow('不需要移动');
    expect(() => env.ledger.postStockDocument({ prefix: 'M', business_type: 'LOCATION_ADJUST', direction: 'MOVE', lines: [{ product_id: 2, quantity: 1, from: { warehouse_id: w, bin_id: b1 }, to: { warehouse_id: w, bin_id: b2 } }] })).toThrow('位置相同');
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 2, quantity: 1, from: null, to: { warehouse_id: w, bin_id: b2 } }] });
    const q = (b: number) => Number((env.db.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = 2 AND warehouse_id = ? AND bin_id = ?').get(w, b) as any).q);
    expect([q(b0), q(b1), q(b2)]).toEqual([1, 2, 3]);
    env.ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: [{ product_id: 2, quantity: 4, from: { warehouse_id: w, bin_id: b2 }, to: null }] });
    expect([q(b0), q(b1), q(b2)]).toEqual([0, 0, 2]);
    expect(() => env.ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: [{ product_id: 2, quantity: 3, from: { warehouse_id: w, bin_id: 0 }, to: null }] })).toThrow('只剩 2');
    // 设备照常出库，位置文本只有仓库
    env.ledger.postStockDocument({ prefix: 'O', business_type: 'ISSUE_OUT', direction: 'OUT', lines: [{ product_id: 1, serial_numbers: ['S1'], from: { warehouse_id: w, bin_id: 0 }, to: null, out_status: 'SOLD' }] });
    env.ledger.postStockDocument({ prefix: 'I', business_type: 'STOCKTAKE_GAIN', direction: 'IN', lines: [{ product_id: 1, serial_numbers: ['S1'], from: null, to: { warehouse_id: w, bin_id: b2 } }] });
    expect(env.db.prepare('SELECT status_id, warehouse_id, bin_id, location FROM devices WHERE serial_number = ?').get('S1')).toEqual({ status_id: 'STOCK', warehouse_id: w, bin_id: 0, location: '主仓' });
    env.db.close();
  });
});
