// --------------------------------------------
// 盘点（S5）：盘点单、快照、扫码（离线去重）、进度、提交、差异计算与处理、退回重盘、确认、调整单、报告；
// 周期生成；年度在用设备资产核对。
// 差异规则在 shared/domain/stocktake.ts；账面变动来自 stock_serial_moves / stock_qty_moves。
// 未启用库位管理（默认）时盘点只分仓库：范围、分工不限库位，扫码库位记 0，账面按仓库合计，位置不符只比仓库。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  allowedDiffActions,
  bookRowsWithoutBins,
  classifySerialScan,
  computeDiffs,
  computeInputWithoutBins,
  defaultReviewerId,
  DIFF_ACTION_LABELS,
  DIFF_REASON_LABELS,
  DIFF_TYPE_LABELS,
  effectiveScans,
  inScope,
  needsConfirm,
  needsSuggestion,
  newScansOnly,
  RESTORABLE_STATUSES,
  scansWithoutBins,
  scheduleDue,
  SCAN_FEEDBACK_TEXT,
  scopeWithoutBins,
  stocktakeNo,
  suggestDiffHandling,
  uncountedItems,
  validateDiffHandling,
  validateReviewComplete,
  validateStocktakeInput,
  type BookPosition,
  type DiffRow,
  type ScanRow,
  type SerialMove,
  type SnapshotRow,
  type StocktakeScope,
} from '../../shared/domain/stocktake';
import { DEVICE_STATUS_LABELS } from '../../shared/domain/inventory';
import { parseScanText } from '../../shared/domain/deviceCode';
import { localDate } from '../../shared/domain/workCalendar';
import { actorCan, actorId, canViewAmounts, currentUser } from '../auth';
import type { ConfirmEngine } from '../confirm/engine';
import { emitEvent, FlowError, nowIso, userName } from '../flow/common';
import type { Ledger } from '../warehouse/ledger';
import { toCsv, type WarehouseService } from '../warehouse/service';

const parseJson = <T,>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** 账面状态为这些时，“更正位置 / 状态”可直接恢复为在库；已售出、借出等须补录单据（规则在 shared） */
const RESTORABLE_STATUS = RESTORABLE_STATUSES;

interface StocktakeRow {
  id: number;
  stocktake_no: string;
  kind: string;
  scope_json: string;
  status: string;
  planned_date: string;
  reviewer_id: number;
  schedule_id: number | null;
  snapshot_at: string | null;
  submitted_at: string | null;
  finished_at: string | null;
  void_reason: string | null;
  created_by: number | null;
  created_at: string;
}

export class StocktakeService {
  constructor(public db: Database.Database, private ledger: Ledger, private wh: WarehouseService, private confirm: ConfirmEngine) {}

  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  private me() {
    const u = currentUser();
    if (!u) throw new FlowError(401, '请先登录');
    return u;
  }

  private get(id: number): StocktakeRow {
    const s = this.db.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id) as StocktakeRow | undefined;
    if (!s) throw new FlowError(404, '盘点单不存在');
    return s;
  }

  scopeOf(s: StocktakeRow): StocktakeScope {
    return parseJson<StocktakeScope>(s.scope_json, { warehouse_ids: [] });
  }

  private binsOn() {
    return this.ledger.binsEnabled();
  }

  /** 比较用的范围：未启用库位管理时不限库位 */
  private effectiveScope(s: StocktakeRow): StocktakeScope {
    const scope = this.scopeOf(s);
    return this.binsOn() ? scope : scopeWithoutBins(scope);
  }

  private assignments(id: number) {
    return (this.db.prepare('SELECT * FROM stocktake_assignments WHERE stocktake_id = ? ORDER BY user_id').all(id) as any[]).map((a) => ({
      ...a, bin_ids: parseJson<number[]>(a.bin_ids, []), user_name: userName(this.db, a.user_id), submitted_by_name: a.submitted_by ? userName(this.db, a.submitted_by) : null,
    }));
  }

  private isManager() {
    return actorCan('stock.stocktake.manage') || this.me().id === 0;
  }

  private isCounter(id: number, userId: number) {
    return Boolean(this.db.prepare('SELECT 1 FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').get(id, userId));
  }

  private assertReviewer(s: StocktakeRow) {
    const me = this.me();
    if (me.id !== s.reviewer_id && me.id !== 0) throw new FlowError(403, '只有复核人可以操作');
  }

  // ==========================================================
  // 查看
  // ==========================================================
  view(id: number) {
    const s = this.get(id);
    const me = currentUser();
    const scope = this.scopeOf(s);
    const confirm = this.confirm.view('STOCKTAKE', id);
    const adjustDocs = this.db.prepare(`SELECT id, doc_no, business_type, reversed FROM stock_documents WHERE ref_type = 'STOCKTAKE' AND ref_id = ? AND reversal_of_doc_id IS NULL ORDER BY id`).all(id) as any[];
    return {
      ...s,
      scope,
      warehouse_names: scope.warehouse_ids.map((w) => this.ledger.warehouse(w)?.name ?? `仓库#${w}`),
      reviewer_name: userName(this.db, s.reviewer_id),
      created_by_name: s.created_by ? userName(this.db, s.created_by) : null,
      assignments: this.assignments(id),
      confirm,
      adjust_docs: adjustDocs,
      partially_reversed: adjustDocs.some((d) => d.reversed),
      me: me ? {
        is_counter: this.isCounter(id, me.id),
        is_reviewer: me.id === s.reviewer_id,
        can_manage: this.isManager(),
      } : null,
    };
  }

  list(filter: { status?: string | null; mine?: boolean }) {
    const me = currentUser();
    const rows = this.db.prepare(`SELECT * FROM stocktakes ${filter.status ? 'WHERE status = ?' : ''} ORDER BY id DESC LIMIT 300`).all(...(filter.status ? [filter.status] : [])) as StocktakeRow[];
    const out = rows.map((s) => {
      const a = this.assignments(s.id);
      return {
        ...s, scope: this.scopeOf(s), reviewer_name: userName(this.db, s.reviewer_id),
        counter_names: a.map((x) => x.user_name), submitted: a.filter((x) => x.submitted_at).length, counters: a.length,
        warehouse_names: this.scopeOf(s).warehouse_ids.map((w) => this.ledger.warehouse(w)?.name ?? `仓库#${w}`),
        my_role: me ? (a.some((x) => x.user_id === me.id) ? 'COUNTER' : s.reviewer_id === me.id ? 'REVIEWER' : null) : null,
      };
    });
    return filter.mine ? out.filter((s) => s.my_role && !['DONE', 'VOID'].includes(s.status)) : out;
  }

  // ==========================================================
  // 盘点单
  // ==========================================================
  create(input: any, opts: { scheduleId?: number | null } = {}) {
    const v = validateStocktakeInput(input);
    if (v.length) throw new FlowError(400, v[0].message, v);
    const whs = (input.scope.warehouse_ids as unknown[]).map(Number);
    whs.forEach((w) => this.ledger.requireWarehouse(w));
    const active = new Set((this.db.prepare(`SELECT id FROM users WHERE status = 'ACTIVE'`).all() as any[]).map((u) => u.id));
    const binsOn = this.binsOn();
    const counters = (input.assignments as any[]).map((a) => ({ user_id: Number(a.user_id), bin_ids: binsOn && Array.isArray(a.bin_ids) ? a.bin_ids.map(Number) : [] }));
    if (new Set(counters.map((c) => c.user_id)).size !== counters.length) throw new FlowError(400, '盘点人重复');
    // 复核人可不填：由创建人复核（计划生成时为第一位盘点人）；复核人也可以是盘点人（一人盘点）
    const reviewerId = defaultReviewerId({ reviewer_id: input.reviewer_id, creator_id: currentUser()?.id ?? null, counter_ids: counters.map((c) => c.user_id) })!;
    if ([...counters.map((c) => c.user_id), reviewerId].some((id) => !active.has(id))) throw new FlowError(400, '盘点人、复核人需为在职用户');
    const scope: StocktakeScope = {
      warehouse_ids: whs,
      bin_ids: binsOn && Array.isArray(input.scope.bin_ids) && input.scope.bin_ids.length ? input.scope.bin_ids.map(Number) : null,
      product_ids: Array.isArray(input.scope.product_ids) && input.scope.product_ids.length ? input.scope.product_ids.map(Number) : null,
    };
    const ym = String(input.planned_date).slice(0, 7).replace('-', '');
    const id = this.tx(() => {
      const last = this.db.prepare(`SELECT stocktake_no FROM stocktakes WHERE stocktake_no LIKE ? ORDER BY id DESC LIMIT 1`).get(`PD-${ym}-%`) as any;
      const seq = last ? Number(String(last.stocktake_no).split('-')[2]) + 1 : 1;
      const newId = Number(this.db.prepare(`
        INSERT INTO stocktakes (stocktake_no, kind, scope_json, status, planned_date, reviewer_id, schedule_id, created_by, created_at) VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?)
      `).run(stocktakeNo(ym, seq), input.kind, JSON.stringify(scope), input.planned_date, reviewerId, opts.scheduleId ?? null, actorId(), nowIso()).lastInsertRowid);
      const ins = this.db.prepare('INSERT INTO stocktake_assignments (stocktake_id, user_id, bin_ids) VALUES (?, ?, ?)');
      for (const c of counters) ins.run(newId, c.user_id, c.bin_ids.length ? JSON.stringify(c.bin_ids) : null);
      return newId;
    });
    return this.view(id);
  }

  /** 当前账面（范围内）：序列号一台一行，数量物料按“产品 + 仓库 + 库位” */
  private bookNow(scope: StocktakeScope): SnapshotRow[] {
    const ph = scope.warehouse_ids.map(() => '?').join(',');
    const serial = (this.db.prepare(`SELECT product_model_id AS product_id, warehouse_id, COALESCE(bin_id, 0) AS bin_id, serial_number FROM devices WHERE status_id = 'STOCK' AND warehouse_id IN (${ph})`).all(...scope.warehouse_ids) as any[])
      .map((d) => ({ ...d, book_quantity: 1 }));
    const qty = (this.db.prepare(`SELECT product_id, warehouse_id, bin_id, quantity AS book_quantity FROM stock_balances WHERE quantity > 0 AND warehouse_id IN (${ph})`).all(...scope.warehouse_ids) as any[])
      .map((b) => ({ ...b, serial_number: null }));
    return [...serial, ...qty].filter((r) => inScope(scope, r.warehouse_id, r.bin_id, r.product_id));
  }

  start(id: number) {
    const s = this.get(id);
    const me = this.me();
    if (!this.isManager() && !this.isCounter(id, me.id)) throw new FlowError(403, '只有盘点人或盘点管理员可以开始盘点');
    if (s.status !== 'DRAFT') throw new FlowError(409, '盘点已开始');
    const scope = this.effectiveScope(s);
    this.tx(() => {
      const at = nowIso();
      const ins = this.db.prepare('INSERT INTO stocktake_snapshot (stocktake_id, product_id, warehouse_id, bin_id, serial_number, book_quantity) VALUES (?, ?, ?, ?, ?, ?)');
      for (const r of this.bookNow(scope)) ins.run(id, r.product_id, r.warehouse_id, r.bin_id, r.serial_number ?? null, r.book_quantity);
      this.db.prepare(`UPDATE stocktakes SET status = 'COUNTING', snapshot_at = ? WHERE id = ?`).run(at, id);
    });
    return this.view(id);
  }

  void(id: number, reason: string) {
    const s = this.get(id);
    if (!this.isManager()) throw new FlowError(403, '只有盘点管理员可以作废');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写作废原因');
    if (s.status === 'DONE') throw new FlowError(409, '盘点已确认，请对调整单冲红');
    if (s.status === 'VOID') throw new FlowError(409, '盘点单已作废');
    this.tx(() => {
      this.confirm.cancel('STOCKTAKE', id, `盘点单作废：${reason}`);
      this.db.prepare(`UPDATE stocktakes SET status = 'VOID', void_reason = ?, finished_at = ? WHERE id = ?`).run(String(reason).trim(), nowIso(), id);
    });
    return this.view(id);
  }

  // ==========================================================
  // 扫码（批量上传、去重）
  // ==========================================================
  uploadScans(id: number, batch: any[]) {
    const s = this.get(id);
    const me = this.me();
    if (!this.isCounter(id, me.id) && !this.isManager()) throw new FlowError(403, '只有盘点人可以上传扫码');
    if (s.status !== 'COUNTING') throw new FlowError(409, s.status === 'DRAFT' ? '盘点还没开始' : '盘点已提交，不能再上传');
    if (!Array.isArray(batch)) throw new FlowError(400, '扫码记录格式不正确');
    const binsOn = this.binsOn();
    const scope = this.effectiveScope(s);
    const existing = new Set((this.db.prepare(`SELECT client_scan_id FROM stocktake_scans WHERE client_scan_id IN (${batch.map(() => '?').join(',') || "''"})`).all(...batch.map((b) => String(b?.client_scan_id ?? ''))) as any[]).map((r) => r.client_scan_id));
    const fresh = newScansOnly(existing, batch.filter((b) => b && b.client_scan_id).map((b) => ({ ...b, client_scan_id: String(b.client_scan_id) })));
    const results: Array<{ client_scan_id: string; accepted: boolean; feedback: string; message: string; serial_number?: string | null; scan_id?: number }> = [];
    batch.filter((b) => b?.client_scan_id && existing.has(String(b.client_scan_id))).forEach((b) => {
      const prev = this.db.prepare('SELECT id, serial_number FROM stocktake_scans WHERE client_scan_id = ?').get(String(b.client_scan_id)) as any;
      results.push({ client_scan_id: String(b.client_scan_id), accepted: true, feedback: 'ALREADY_UPLOADED', message: '已上传过', serial_number: prev?.serial_number ?? null, scan_id: prev?.id });
    });
    const now = nowIso();
    this.tx(() => {
      for (const b of fresh) {
        const warehouseId = Number(b.warehouse_id);
        const binId = binsOn ? Number(b.bin_id || 0) : 0;
        let scannedAt = typeof b.scanned_at === 'string' && !Number.isNaN(Date.parse(b.scanned_at)) ? new Date(b.scanned_at).toISOString() : now;
        if (s.snapshot_at && scannedAt < s.snapshot_at) scannedAt = s.snapshot_at;
        if (scannedAt > now) scannedAt = now;
        if (!scope.warehouse_ids.includes(warehouseId) || (scope.bin_ids?.length && !scope.bin_ids.includes(binId))) {
          results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback: 'OUT_OF_SCOPE', message: binsOn ? '当前库位不在本次盘点范围内' : '当前仓库不在本次盘点范围内' });
          continue;
        }
        const raw = String(b.raw_text ?? b.serial_number ?? '').trim();
        let sn: string | null = b.serial_number ? String(b.serial_number).trim() : null;
        let productId: number | null = b.product_id ? Number(b.product_id) : null;
        const quantity = b.quantity === undefined || b.quantity === null || b.quantity === '' ? null : Number(b.quantity);
        if (!sn && quantity == null && raw) {
          const parsed = parseScanText(raw);
          sn = parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value;
        }
        const insert = (fields: { serial_number: string | null; product_id: number | null; quantity: number | null; feedback: string; superseded?: number }) =>
          Number(this.db.prepare(`
            INSERT INTO stocktake_scans (stocktake_id, client_scan_id, user_id, scanned_at, uploaded_at, warehouse_id, bin_id, product_id, serial_number, quantity, raw_text, photo_attachment_id, feedback, superseded)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, b.client_scan_id, me.id, scannedAt, now, warehouseId, binId, fields.product_id, fields.serial_number, fields.quantity, raw || null, b.photo_attachment_id ?? null, fields.feedback, fields.superseded ?? 0).lastInsertRowid);

        if (quantity != null) {
          // 数量物料：录入数量（重录时旧记录作废）
          if (!productId && raw) productId = (this.db.prepare('SELECT id FROM products WHERE model_code = ? OR model_name = ?').get(raw, raw) as any)?.id ?? null;
          if (!productId) {
            results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback: 'UNKNOWN_PRODUCT', message: '没有找到该物料' });
            continue;
          }
          const p = this.ledger.product(productId);
          if (p.track_mode !== 'QUANTITY') {
            results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback: 'SERIAL_PRODUCT', message: `${p.model_name}按序列号管理，请逐台扫码` });
            continue;
          }
          if (!(quantity >= 0)) {
            results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback: 'BAD_QUANTITY', message: '数量不能为负' });
            continue;
          }
          this.db.prepare('UPDATE stocktake_scans SET superseded = 1 WHERE stocktake_id = ? AND serial_number IS NULL AND product_id = ? AND warehouse_id = ? AND bin_id = ? AND superseded = 0 AND scanned_at <= ?')
            .run(id, productId, warehouseId, binId, scannedAt);
          const scanId = insert({ serial_number: null, product_id: productId, quantity, feedback: 'OK' });
          results.push({ client_scan_id: b.client_scan_id, accepted: true, feedback: 'OK', message: `${p.model_name} 记 ${quantity}`, scan_id: scanId });
          continue;
        }
        if (!sn) {
          results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback: 'EMPTY', message: '没有识别到序列号' });
          continue;
        }
        let d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
        if (!d) {
          d = this.db.prepare('SELECT * FROM devices WHERE UPPER(serial_number) = UPPER(?)').get(sn) as any;
          if (d) sn = d.serial_number;
        }
        const already = Boolean(this.db.prepare('SELECT 1 FROM stocktake_scans WHERE stocktake_id = ? AND serial_number = ? AND superseded = 0').get(id, sn));
        const book: BookPosition | null = d ? { product_id: d.product_model_id, warehouse_id: d.warehouse_id ?? null, bin_id: binsOn ? d.bin_id ?? 0 : 0, status_id: d.status_id } : null;
        const feedback = classifySerialScan({ warehouse_id: warehouseId, bin_id: binId }, book, already, scope);
        if (feedback === 'OUT_OF_SCOPE') {
          results.push({ client_scan_id: b.client_scan_id, accepted: false, feedback, message: SCAN_FEEDBACK_TEXT[feedback], serial_number: sn });
          continue;
        }
        const scanId = insert({ serial_number: sn, product_id: d?.product_model_id ?? productId, quantity: null, feedback, superseded: feedback === 'DUPLICATE' ? 1 : 0 });
        if (d) this.wh.markSeen(sn);
        const where = d?.warehouse_id ? this.ledger.warehouse(d.warehouse_id)?.name : null;
        const extra = feedback === 'LOCATION_MISMATCH' ? `（账面在 ${[where, this.ledger.binCode(d.bin_id)].filter(Boolean).join(' / ')}）` : feedback === 'STATUS_MISMATCH' ? `（账面“${DEVICE_STATUS_LABELS[d.status_id] ?? d.status_id}”）` : '';
        results.push({ client_scan_id: b.client_scan_id, accepted: true, feedback, message: `${sn}：${SCAN_FEEDBACK_TEXT[feedback]}${extra}`, serial_number: sn, scan_id: scanId });
      }
    });
    return { results, progress: this.progress(id, me.id) };
  }

  /** 未知序列号补选型号、照片 */
  updateScan(id: number, scanId: number, input: { product_id?: number; photo_attachment_id?: number }) {
    const s = this.get(id);
    if (!['COUNTING', 'REVIEWING'].includes(s.status)) throw new FlowError(409, '盘点已结束');
    const scan = this.db.prepare('SELECT * FROM stocktake_scans WHERE id = ? AND stocktake_id = ?').get(scanId, id) as any;
    if (!scan) throw new FlowError(404, '扫码记录不存在');
    if (input.product_id) this.ledger.product(Number(input.product_id));
    this.db.prepare('UPDATE stocktake_scans SET product_id = COALESCE(?, product_id), photo_attachment_id = COALESCE(?, photo_attachment_id) WHERE id = ?').run(input.product_id ?? null, input.photo_attachment_id ?? null, scanId);
    return { success: true };
  }

  private scans(id: number): ScanRow[] {
    return (this.db.prepare('SELECT * FROM stocktake_scans WHERE stocktake_id = ? ORDER BY scanned_at, id').all(id) as any[]).map((r) => ({ ...r, superseded: Boolean(r.superseded) }));
  }

  /** 进度：已盘、未盘清单（本人负责的库位）、当前差异数 */
  progress(id: number, userId?: number | null) {
    const s = this.get(id);
    const binsOn = this.binsOn();
    const scope = this.effectiveScope(s);
    const scans = binsOn ? this.scans(id) : scansWithoutBins(this.scans(id));
    const eff = effectiveScans(scans);
    const assignment = userId ? (this.db.prepare('SELECT * FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').get(id, userId) as any) : null;
    const binIds = assignment && binsOn ? parseJson<number[]>(assignment.bin_ids, []) : [];
    const book = s.status === 'DRAFT' ? [] : binsOn ? this.bookNow(scope) : bookRowsWithoutBins(this.bookNow(scope));
    const uncounted = s.status === 'DRAFT' ? [] : uncountedItems({ scope, bookNow: book, scans, binIds });
    const diffs = s.snapshot_at && ['COUNTING', 'REVIEWING'].includes(s.status) ? this.compute(s, nowIso()).filter((d) => !d.auto_resolved) : [];
    const productNames = new Map((this.db.prepare('SELECT id, model_name FROM products').all() as any[]).map((p) => [p.id, p.model_name]));
    return {
      status: s.status,
      counted: eff.serials.size + eff.quantities.size,
      uncounted: uncounted.length,
      diffs: diffs.length,
      diff_breakdown: Object.fromEntries(Object.keys(DIFF_TYPE_LABELS).map((t) => [t, diffs.filter((d) => d.diff_type === t).length])),
      my_scans: userId ? scans.filter((x) => x.user_id === userId && !x.superseded).length : null,
      my_submitted_at: assignment?.submitted_at ?? null,
      uncounted_list: uncounted.slice(0, 500).map((u) => ({
        product_id: u.product_id, product_name: productNames.get(u.product_id) ?? `型号#${u.product_id}`, serial_number: u.serial_number ?? null,
        warehouse_id: u.warehouse_id, bin_id: u.bin_id,
        warehouse_name: this.ledger.warehouse(u.warehouse_id)?.name, bin_code: this.ledger.binCode(u.bin_id), book_quantity: u.book_quantity,
      })),
      recent: scans.filter((x) => !userId || x.user_id === userId).slice(-30).reverse().map((x: any) => ({
        id: x.id, serial_number: x.serial_number, product_name: x.product_id ? productNames.get(x.product_id) : null, quantity: x.quantity, feedback: x.feedback,
        warehouse_name: this.ledger.warehouse(x.warehouse_id)?.name, bin_code: this.ledger.binCode(x.bin_id), scanned_at: x.scanned_at, superseded: x.superseded,
      })),
    };
  }

  // ==========================================================
  // 差异
  // ==========================================================
  private compute(s: StocktakeRow, asOf: string): DiffRow[] {
    const scope = this.scopeOf(s);
    const binsOn = this.binsOn();
    const snapshot = this.db.prepare('SELECT * FROM stocktake_snapshot WHERE stocktake_id = ?').all(s.id) as SnapshotRow[];
    const scans = this.scans(s.id);
    const sns = new Set<string>([...snapshot.filter((r) => r.serial_number).map((r) => r.serial_number!), ...scans.filter((x) => x.serial_number).map((x) => x.serial_number!)]);
    const snList = [...sns];
    const serialMoves: SerialMove[] = [];
    for (let i = 0; i < snList.length; i += 400) {
      const chunk = snList.slice(i, i + 400);
      const rows = this.db.prepare(`SELECT * FROM stock_serial_moves WHERE at > ? AND at <= ? AND serial_number IN (${chunk.map(() => '?').join(',')}) ORDER BY at, id`).all(s.snapshot_at, asOf, ...chunk) as any[];
      for (const m of rows) {
        serialMoves.push({
          serial_number: m.serial_number, at: m.at, doc_no: m.doc_no,
          from: m.from_status ? { product_id: m.product_id, warehouse_id: m.from_warehouse_id, bin_id: m.from_bin_id ?? 0, status_id: m.from_status } : null,
          to: { product_id: m.product_id, warehouse_id: m.to_warehouse_id, bin_id: m.to_bin_id ?? 0, status_id: m.to_status },
        });
      }
    }
    const qtyMoves = (this.db.prepare(`SELECT * FROM stock_qty_moves WHERE at > ? AND at <= ? ORDER BY at, id`).all(s.snapshot_at, asOf) as any[])
      .map((m) => ({ product_id: m.product_id, warehouse_id: m.warehouse_id, bin_id: m.bin_id, delta: Number(m.delta), at: m.at, doc_no: m.doc_no }));
    const snapSet = new Set(snapshot.filter((r) => r.serial_number).map((r) => r.serial_number));
    const devicesNow = new Map<string, BookPosition>();
    for (const sn of scans.filter((x) => x.serial_number && !snapSet.has(x.serial_number)).map((x) => x.serial_number!)) {
      const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
      if (d) devicesNow.set(sn, { product_id: d.product_model_id, warehouse_id: d.warehouse_id ?? null, bin_id: d.bin_id ?? 0, status_id: d.status_id });
    }
    const input = { scope, snapshotAt: s.snapshot_at!, asOf, snapshot, scans, serialMoves, qtyMoves, devicesNow };
    return computeDiffs(binsOn ? input : computeInputWithoutBins(input));
  }

  private diffKey(d: { diff_type: string; serial_number?: string | null; product_id?: number | null; book_warehouse_id?: number | null; book_bin_id?: number | null }) {
    return d.serial_number ? `SN:${d.serial_number}` : `Q:${d.product_id}:${d.book_warehouse_id}:${d.book_bin_id}`;
  }

  /** 重新计算并保存差异：同一对象（序列号 / 产品 + 位置）沿用原记录与复核人已填的原因、处理方式、备注 */
  private refreshDiffs(s: StocktakeRow, asOf: string) {
    const prev = new Map((this.db.prepare('SELECT * FROM stocktake_diffs WHERE stocktake_id = ?').all(s.id) as any[]).map((d) => [this.diffKey(d), d]));
    const prices = new Map((this.db.prepare('SELECT id, standard_price FROM products').all() as any[]).map((p) => [p.id, Number(p.standard_price || 0)]));
    const diffs = this.compute(s, asOf);
    const keep = new Set<number>();
    const ins = this.db.prepare(`
      INSERT INTO stocktake_diffs (stocktake_id, diff_type, product_id, serial_number, book_quantity, count_quantity, book_warehouse_id, book_bin_id, found_warehouse_id, found_bin_id,
        book_status_id, amount, auto_resolved, resolved_by_doc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upd = this.db.prepare(`
      UPDATE stocktake_diffs SET diff_type = ?, product_id = COALESCE(product_id, ?), book_quantity = ?, count_quantity = ?, book_warehouse_id = ?, book_bin_id = ?,
        found_warehouse_id = ?, found_bin_id = ?, book_status_id = ?, amount = ?, auto_resolved = ?, resolved_by_doc = ?,
        reason_code = CASE WHEN diff_type = ? THEN reason_code ELSE NULL END, action = CASE WHEN diff_type = ? THEN action ELSE NULL END
      WHERE id = ?
    `);
    for (const d of diffs) {
      const qty = d.serial_number ? 1 : Math.abs(d.count_quantity - d.book_quantity);
      const amount = Math.round(qty * (prices.get(d.product_id ?? -1) ?? 0) * 100) / 100;
      const old = prev.get(this.diffKey(d));
      const base = [d.book_quantity, d.count_quantity, d.book_warehouse_id, d.book_bin_id, d.found_warehouse_id, d.found_bin_id, d.book_status_id ?? null, amount, d.auto_resolved ? 1 : 0, d.resolved_by_doc];
      if (old) {
        upd.run(d.diff_type, d.product_id, ...base, d.diff_type, d.diff_type, old.id);
        keep.add(old.id);
      } else {
        keep.add(Number(ins.run(s.id, d.diff_type, d.product_id, d.serial_number, ...base).lastInsertRowid));
      }
    }
    for (const old of prev.values()) if (!keep.has(old.id)) this.db.prepare('DELETE FROM stocktake_diffs WHERE id = ?').run(old.id);
  }

  diffs(id: number) {
    const s = this.get(id);
    const user = currentUser();
    const showAmount = user ? canViewAmounts(user) : false;
    const binsOn = this.binsOn();
    const rows = this.db.prepare(`
      SELECT d.*, p.model_name, p.model_code, bw.name AS book_warehouse_name, fw.name AS found_warehouse_name, bb.code AS book_bin_code, fb.code AS found_bin_code
      FROM stocktake_diffs d LEFT JOIN products p ON p.id = d.product_id
      LEFT JOIN warehouses bw ON bw.id = d.book_warehouse_id LEFT JOIN warehouses fw ON fw.id = d.found_warehouse_id
      LEFT JOIN warehouse_bins bb ON bb.id = d.book_bin_id LEFT JOIN warehouse_bins fb ON fb.id = d.found_bin_id
      WHERE d.stocktake_id = ? ORDER BY d.auto_resolved, d.diff_type, d.id
    `).all(id) as any[];
    return {
      status: s.status,
      amount_visible: showAmount,
      diffs: rows.map((d) => ({
        ...d,
        book_bin_code: binsOn ? d.book_bin_code : null,
        found_bin_code: binsOn ? d.found_bin_code : null,
        auto_resolved: Boolean(d.auto_resolved),
        recount_requested: Boolean(d.recount_requested),
        amount: showAmount ? d.amount : null,
        type_label: DIFF_TYPE_LABELS[d.diff_type as keyof typeof DIFF_TYPE_LABELS],
        allowed_actions: allowedDiffActions(d),
        suggestion: needsSuggestion(d) ? suggestDiffHandling(d) : null,
        book_status_name: d.book_status_id ? DEVICE_STATUS_LABELS[d.book_status_id] ?? d.book_status_id : null,
      })),
      reason_labels: DIFF_REASON_LABELS,
      action_labels: DIFF_ACTION_LABELS,
    };
  }

  updateDiff(id: number, diffId: number, input: { reason_code?: string; action?: string; note?: string; product_id?: number }) {
    const s = this.get(id);
    this.assertReviewer(s);
    if (s.status !== 'REVIEWING') throw new FlowError(409, '只有待复核的盘点单可以处理差异');
    const d = this.db.prepare('SELECT * FROM stocktake_diffs WHERE id = ? AND stocktake_id = ?').get(diffId, id) as any;
    if (!d) throw new FlowError(404, '差异不存在');
    const v = validateDiffHandling(d, input);
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (input.action === 'FIX_LOCATION' && d.diff_type === 'STATUS' && !RESTORABLE_STATUS.includes(d.book_status_id)) {
      throw new FlowError(400, `账面为“${DEVICE_STATUS_LABELS[d.book_status_id] ?? d.book_status_id}”，请补录单据（如出库冲红、借出归还）`);
    }
    if (input.product_id !== undefined) {
      if (d.diff_type !== 'GAIN') throw new FlowError(400, '只有未知序列号可以选择型号');
      this.ledger.product(Number(input.product_id));
    }
    this.db.prepare('UPDATE stocktake_diffs SET reason_code = COALESCE(?, reason_code), action = COALESCE(?, action), note = COALESCE(?, note), product_id = COALESCE(?, product_id) WHERE id = ?')
      .run(input.reason_code ?? null, input.action ?? null, input.note ?? null, input.product_id ?? null, diffId);
    return this.diffs(id);
  }

  /**
   * 全部按建议处理：还没填原因或处理方式的差异，按 suggestDiffHandling 补上（已填的不覆盖，备注为空时写“按实盘调整”等）。
   * 之后照常复核确认：未知序列号仍须选型号、“补录单据”仍须先补录。
   */
  applySuggestions(id: number) {
    const s = this.get(id);
    this.assertReviewer(s);
    if (s.status !== 'REVIEWING') throw new FlowError(409, '只有待复核的盘点单可以处理差异');
    const open = (this.db.prepare('SELECT * FROM stocktake_diffs WHERE stocktake_id = ?').all(id) as any[]).filter((d) => needsSuggestion(d));
    const upd = this.db.prepare(`
      UPDATE stocktake_diffs SET reason_code = COALESCE(reason_code, ?), action = COALESCE(action, ?),
        note = CASE WHEN note IS NULL OR TRIM(note) = '' THEN ? ELSE note END
      WHERE id = ?
    `);
    this.tx(() => {
      for (const d of open) {
        const sug = suggestDiffHandling(d);
        upd.run(sug.reason_code, sug.action, sug.note, d.id);
      }
    });
    return { applied: open.length, ...this.diffs(id) };
  }

  // ==========================================================
  // 提交、复核、退回重盘、确认
  // ==========================================================
  /** 盘点人提交；库管负责人可代提交（userId 为被代提交的盘点人） */
  submit(id: number, input: { user_id?: number; confirm?: boolean }) {
    const s = this.get(id);
    const me = this.me();
    if (s.status !== 'COUNTING') throw new FlowError(409, '盘点不在进行中');
    const target = input.user_id ? Number(input.user_id) : me.id;
    if (target !== me.id && !this.isManager()) throw new FlowError(403, '只有盘点管理员可以代提交');
    const a = this.db.prepare('SELECT * FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').get(id, target) as any;
    if (!a) throw new FlowError(403, '你不是本次盘点的盘点人');
    if (a.submitted_at) throw new FlowError(409, '已提交');
    const p = this.progress(id, target);
    if (p.uncounted > 0 && !input.confirm) {
      return { need_confirm: true, uncounted: p.uncounted, message: `还有 ${p.uncounted} 项未盘，确认提交将计为差异`, uncounted_list: p.uncounted_list };
    }
    this.tx(() => {
      this.db.prepare('UPDATE stocktake_assignments SET submitted_at = ?, submitted_by = ? WHERE stocktake_id = ? AND user_id = ?').run(nowIso(), me.id || null, id, target);
      const left = Number((this.db.prepare('SELECT COUNT(*) AS c FROM stocktake_assignments WHERE stocktake_id = ? AND submitted_at IS NULL').get(id) as any).c);
      if (left === 0) {
        const at = nowIso();
        this.db.prepare(`UPDATE stocktakes SET status = 'REVIEWING', submitted_at = ? WHERE id = ?`).run(at, id);
        this.db.prepare('UPDATE stocktake_diffs SET recount_requested = 0 WHERE stocktake_id = ?').run(id);
        this.refreshDiffs(this.get(id), at);
        emitEvent(this.db, 'STOCKTAKE_TO_REVIEW', {
          bizType: 'STOCKTAKE', bizId: id, receivers: [s.reviewer_id],
          payload: { stocktake_id: id, stocktake_no: s.stocktake_no, diffs: Number((this.db.prepare('SELECT COUNT(*) AS c FROM stocktake_diffs WHERE stocktake_id = ? AND auto_resolved = 0').get(id) as any).c) },
        });
      }
    });
    return { need_confirm: false, stocktake: this.view(id) };
  }

  /** 复核人退回重盘：指定库位 / 物料（不指定为全部）的扫码作废，相关盘点人重新提交 */
  recount(id: number, input: { bin_ids?: number[]; product_ids?: number[]; reason?: string }) {
    const s = this.get(id);
    this.assertReviewer(s);
    if (s.status !== 'REVIEWING') throw new FlowError(409, '只有待复核的盘点单可以退回重盘');
    const bins = this.binsOn() ? (input.bin_ids ?? []).map(Number) : [];
    const products = (input.product_ids ?? []).map(Number);
    this.tx(() => {
      const where: string[] = ['stocktake_id = ?'];
      const params: any[] = [id];
      if (bins.length) {
        where.push(`bin_id IN (${bins.map(() => '?').join(',')})`);
        params.push(...bins);
      }
      if (products.length) {
        where.push(`product_id IN (${products.map(() => '?').join(',')})`);
        params.push(...products);
      }
      this.db.prepare(`UPDATE stocktake_scans SET superseded = 1 WHERE ${where.join(' AND ')}`).run(...params);
      const diffWhere = ['stocktake_id = ?'];
      const dParams: any[] = [id];
      if (bins.length) {
        diffWhere.push(`(COALESCE(book_bin_id, -1) IN (${bins.map(() => '?').join(',')}) OR COALESCE(found_bin_id, -1) IN (${bins.map(() => '?').join(',')}))`);
        dParams.push(...bins, ...bins);
      }
      if (products.length) {
        diffWhere.push(`product_id IN (${products.map(() => '?').join(',')})`);
        dParams.push(...products);
      }
      this.db.prepare(`UPDATE stocktake_diffs SET recount_requested = 1 WHERE ${diffWhere.join(' AND ')}`).run(...dParams);
      // 负责这些库位的盘点人（没有分库位的全部）重新提交
      for (const a of this.assignments(id)) {
        if (!bins.length || a.bin_ids.length === 0 || a.bin_ids.some((b: number) => bins.includes(b))) {
          this.db.prepare('UPDATE stocktake_assignments SET submitted_at = NULL, submitted_by = NULL WHERE stocktake_id = ? AND user_id = ?').run(id, a.user_id);
          emitEvent(this.db, 'STOCKTAKE_RECOUNT', { bizType: 'STOCKTAKE', bizId: id, receivers: [a.user_id], payload: { stocktake_id: id, stocktake_no: s.stocktake_no, reason: input.reason ?? null } });
        }
      }
      this.db.prepare(`UPDATE stocktakes SET status = 'COUNTING' WHERE id = ?`).run(id);
    });
    return this.view(id);
  }

  /** 复核确认：补录单据后复算；有调整库存或报损的差异进入确认环节，否则直接完成 */
  reviewConfirm(id: number) {
    const s = this.get(id);
    this.assertReviewer(s);
    if (s.status !== 'REVIEWING') throw new FlowError(409, '盘点单不在待复核状态');
    this.tx(() => this.refreshDiffs(s, nowIso()));
    const diffs = this.db.prepare('SELECT * FROM stocktake_diffs WHERE stocktake_id = ?').all(id) as any[];
    const v = validateReviewComplete(diffs);
    if (v.length) throw new FlowError(400, v[0].message, v);
    const open = diffs.filter((d) => !d.auto_resolved);
    const pendingDoc = open.filter((d) => d.action === 'ADD_DOC').length;
    if (pendingDoc) throw new FlowError(409, `还有 ${pendingDoc} 条差异选择了“补录单据”但尚未消除，请先到对应业务补录`);
    const noModel = open.filter((d) => d.diff_type === 'GAIN' && d.action === 'ADJUST' && !d.product_id).length;
    if (noModel) throw new FlowError(400, `还有 ${noModel} 个未知序列号没有选择型号`);
    const amount = open.filter((d) => d.action === 'ADJUST' || d.action === 'SCRAP').reduce((sum, d) => sum + Math.abs(Number(d.amount || 0)), 0);
    this.tx(() => {
      this.db.prepare('UPDATE stocktakes SET reviewed_at = ?, diff_amount = ? WHERE id = ?').run(nowIso(), amount, id);
      if (needsConfirm(open)) {
        this.db.prepare(`UPDATE stocktakes SET status = 'CONFIRMING' WHERE id = ?`).run(id);
        this.confirm.start('STOCKTAKE', id, { submitterId: s.reviewer_id, amount, warehouseId: this.scopeOf(s).warehouse_ids[0], bizNo: s.stocktake_no, title: `盘点差异 ${s.stocktake_no}（${open.length} 条）` });
      } else {
        this.applyAdjustments(id);
      }
    });
    return this.view(id);
  }

  /** 确认通过（或无需确认）：生成调整单，盘点完成 */
  applyAdjustments(id: number) {
    const s = this.get(id);
    const diffs = this.db.prepare('SELECT * FROM stocktake_diffs WHERE stocktake_id = ? AND auto_resolved = 0').all(id) as any[];
    const base = { ref_type: 'STOCKTAKE', ref_id: id } as const;
    const binsOn = this.binsOn();
    for (const d of diffs) {
      const note = `盘点 ${s.stocktake_no}`;
      const bookPlace = d.book_warehouse_id ? { warehouse_id: d.book_warehouse_id, bin_id: d.book_bin_id ?? 0 } : null;
      const foundPlace = d.found_warehouse_id ? { warehouse_id: d.found_warehouse_id, bin_id: d.found_bin_id ?? 0 } : null;
      const delta = Number(d.count_quantity) - Number(d.book_quantity);
      let docId: number | null = null;
      if (d.action === 'ADJUST') {
        if (d.diff_type === 'LOSS' || (d.diff_type === 'QTY' && delta < 0)) {
          docId = this.ledger.postStockDocument({ ...base, prefix: 'PK', business_type: 'STOCKTAKE_LOSS', direction: 'OUT', remarks: `${note} 盘亏`, lines: [{ product_id: d.product_id, serial_numbers: d.serial_number ? [d.serial_number] : undefined, quantity: d.serial_number ? undefined : -delta, from: bookPlace, to: null, out_status: 'LOST' }] }).id;
        } else if (d.diff_type === 'GAIN' || (d.diff_type === 'QTY' && delta > 0)) {
          const p = this.ledger.product(d.product_id);
          docId = this.ledger.postStockDocument({
            ...base, prefix: 'PY', business_type: 'STOCKTAKE_GAIN', direction: 'IN', remarks: `${note} 盘盈`,
            lines: [{ product_id: d.product_id, serial_numbers: d.serial_number ? [d.serial_number] : undefined, quantity: d.serial_number ? undefined : delta, from: null, to: foundPlace, create_devices: d.serial_number ? { model_name: p.model_name, model_code: p.model_code ?? null, source: 'STOCKTAKE_GAIN' } : undefined }],
          }).id;
        }
      } else if (d.action === 'FIX_LOCATION' && d.serial_number) {
        const dev = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(d.serial_number) as any;
        if (d.diff_type === 'LOCATION') {
          // 已不在库，或已被其他单据移到实盘位置：无需更正
          if (!dev || dev.status_id !== 'STOCK') continue;
          if (foundPlace && dev.warehouse_id === foundPlace.warehouse_id && (!binsOn || (dev.bin_id ?? 0) === foundPlace.bin_id)) continue;
          docId = this.ledger.postStockDocument({ ...base, prefix: 'WZ', business_type: 'LOCATION_ADJUST', direction: 'MOVE', remarks: `${note} 位置更正`, lines: [{ product_id: dev.product_model_id, serial_numbers: [d.serial_number], from: { warehouse_id: dev.warehouse_id, bin_id: dev.bin_id ?? 0 }, to: foundPlace }] }).id;
        } else if (dev && RESTORABLE_STATUS.includes(dev.status_id)) {
          docId = this.ledger.postStockDocument({ ...base, prefix: 'WZ', business_type: 'LOCATION_ADJUST', direction: 'IN', remarks: `${note} 状态更正为在库`, lines: [{ product_id: dev.product_model_id, serial_numbers: [d.serial_number], from: null, to: foundPlace }] }).id;
        }
      } else if (d.action === 'SCRAP') {
        const dev = d.serial_number ? (this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(d.serial_number) as any) : null;
        const line = d.serial_number
          ? { serial_number: d.serial_number }
          : { product_id: d.product_id, quantity: Math.abs(delta), warehouse_id: d.book_warehouse_id, bin_id: d.book_bin_id ?? 0 };
        if (d.serial_number && (!dev || dev.status_id !== 'STOCK')) continue;
        const scrapId = this.wh.createApprovedScrap({ reason_code: 'STOCKTAKE_LOSS', opinion: `${note} 报损${d.note ? `：${d.note}` : ''}`, lines: [line] }, 'STOCKTAKE', s.stocktake_no);
        this.db.prepare('UPDATE stocktake_diffs SET scrap_order_id = ? WHERE id = ?').run(scrapId, d.id);
      }
      if (docId) this.db.prepare('UPDATE stocktake_diffs SET adjust_doc_id = ? WHERE id = ?').run(docId, d.id);
    }
    this.db.prepare(`UPDATE stocktakes SET status = 'DONE', finished_at = ? WHERE id = ?`).run(nowIso(), id);
  }

  /** 确认环节退回 / 撤回：回到待复核 */
  backToReview(id: number) {
    this.db.prepare(`UPDATE stocktakes SET status = 'REVIEWING' WHERE id = ? AND status = 'CONFIRMING'`).run(id);
  }

  /** 确认环节不同意：作废，不产生调整 */
  rejectedByConfirm(id: number, comment: string) {
    this.db.prepare(`UPDATE stocktakes SET status = 'VOID', void_reason = ?, finished_at = ? WHERE id = ?`).run(`确认环节不同意：${comment}`, nowIso(), id);
  }

  withdrawConfirm(id: number) {
    const s = this.get(id);
    this.assertReviewer(s);
    this.tx(() => this.confirm.withdraw('STOCKTAKE', id));
    return this.view(id);
  }

  // ==========================================================
  // 报告
  // ==========================================================
  report(id: number): { filename: string; csv: string } {
    const v = this.view(id);
    const d = this.diffs(id);
    const snapshot = this.db.prepare('SELECT COUNT(*) AS lines, COALESCE(SUM(book_quantity), 0) AS qty FROM stocktake_snapshot WHERE stocktake_id = ?').get(id) as any;
    const counted = this.progress(id).counted;
    const confirmers = ((v.confirm?.tasks ?? []) as any[]).filter((t) => t.status === 'DONE').map((t) => `${t.step_name}：${t.handler_name}`).join('；');
    const rows: unknown[][] = [
      ['盘点单号', v.stocktake_no, '类型', v.kind, '仓库', v.warehouse_names.join('、')],
      ['计划日期', v.planned_date, '开始', v.snapshot_at ?? '', '完成', v.finished_at ?? ''],
      ['账存（项 / 数量）', `${snapshot.lines} / ${snapshot.qty}`, '实盘（项）', counted, '状态', v.status],
      ['盘点人', v.assignments.map((a: any) => a.user_name).join('、'), '复核人', v.reviewer_name, '确认人', confirmers],
      v.partially_reversed ? ['注', '调整已部分冲红'] : [],
      [],
      ['差异类型', '产品', '序列号', '账面位置', '实盘位置', '账存', '实盘', '盈亏', d.amount_visible ? '金额' : '', '原因', '处理方式', '备注', '自动消除单据'],
      ...d.diffs.map((x: any) => [
        x.type_label, x.model_name ?? '', x.serial_number ?? '',
        [x.book_warehouse_name, x.book_bin_code].filter(Boolean).join(' / '), [x.found_warehouse_name, x.found_bin_code].filter(Boolean).join(' / '),
        x.book_quantity, x.count_quantity, Number(x.count_quantity) - Number(x.book_quantity), d.amount_visible ? x.amount : '',
        x.reason_code ? DIFF_REASON_LABELS[x.reason_code as keyof typeof DIFF_REASON_LABELS] : '', x.action ? DIFF_ACTION_LABELS[x.action as keyof typeof DIFF_ACTION_LABELS] : '',
        x.note ?? '', x.auto_resolved ? x.resolved_by_doc ?? '已消除' : '',
      ]),
    ];
    return { filename: `盘点报告-${v.stocktake_no}.csv`, csv: toCsv(rows) };
  }

  // ==========================================================
  // 周期生成
  // ==========================================================
  listSchedules() {
    return (this.db.prepare('SELECT * FROM stocktake_schedules ORDER BY id').all() as any[]).map((r) => ({
      ...r, scope: parseJson(r.scope_json, {}), counter_ids: parseJson<number[]>(r.counter_ids, []), enabled: Boolean(r.enabled), reviewer_name: userName(this.db, r.reviewer_id),
    }));
  }

  saveSchedule(id: number | null, input: any) {
    const v = validateStocktakeInput({ kind: input.kind, scope: input.scope, planned_date: '2000-01-01', reviewer_id: input.reviewer_id, assignments: (input.counter_ids ?? []).map((u: number) => ({ user_id: u })) });
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (!input.name || !String(input.name).trim()) throw new FlowError(400, '请填写名称');
    if (!['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(input.period)) throw new FlowError(400, '周期只能是每月、每季或每年');
    const day = Math.min(28, Math.max(1, Number(input.day_of_period) || 1));
    const counterIds = (input.counter_ids as number[]).map(Number);
    // 复核人可不填：由建计划的人复核
    const reviewerId = defaultReviewerId({ reviewer_id: input.reviewer_id, creator_id: currentUser()?.id ?? null, counter_ids: counterIds })!;
    const params = [String(input.name).trim(), input.kind, JSON.stringify(input.scope), input.period, day, JSON.stringify(counterIds), reviewerId, input.enabled === false ? 0 : 1];
    if (id) this.db.prepare('UPDATE stocktake_schedules SET name = ?, kind = ?, scope_json = ?, period = ?, day_of_period = ?, counter_ids = ?, reviewer_id = ?, enabled = ? WHERE id = ?').run(...params, id);
    else id = Number(this.db.prepare('INSERT INTO stocktake_schedules (name, kind, scope_json, period, day_of_period, counter_ids, reviewer_id, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...params).lastInsertRowid);
    return this.listSchedules().find((s) => s.id === id);
  }

  /** 每日：到期的周期规则生成盘点单（计划日期为当天） */
  runSchedules(now = new Date()) {
    const today = localDate(now.getTime());
    let created = 0;
    for (const r of this.db.prepare('SELECT * FROM stocktake_schedules WHERE enabled = 1').all() as any[]) {
      if (!scheduleDue(r, today)) continue;
      try {
        this.create({ kind: r.kind, scope: parseJson(r.scope_json, {}), planned_date: today, reviewer_id: r.reviewer_id, assignments: parseJson<number[]>(r.counter_ids, []).map((u) => ({ user_id: u })) }, { scheduleId: r.id });
        created++;
      } catch (e) {
        console.error(`盘点计划「${r.name}」生成失败`, e);
      }
      this.db.prepare('UPDATE stocktake_schedules SET last_generated_at = ? WHERE id = ?').run(now.toISOString(), r.id);
    }
    return created;
  }

  // ==========================================================
  // 年度在用设备资产核对
  // ==========================================================
  /** 每年 12 月 1 日：全年未扫到的在用设备，按终端客户生成核对任务 */
  generateAssetChecks(year: number, handlerOf: (terminalCustomerId: number | null, customerId: number | null) => number | null) {
    const from = `${year}-01-01`;
    const devices = this.db.prepare(`
      SELECT d.*, c.terminal_customer_id, c.customer_id FROM devices d LEFT JOIN sales_contracts c ON c.id = d.sales_contract_id
      WHERE d.status_id = 'SOLD' AND (d.last_seen_at IS NULL OR d.last_seen_at < ?)
    `).all(from) as any[];
    let created = 0;
    this.tx(() => {
      const ins = this.db.prepare(`INSERT OR IGNORE INTO asset_checks (year, terminal_customer_id, device_id, reason, handler_id) VALUES (?, ?, ?, 'NOT_SEEN', ?)`);
      for (const d of devices) created += ins.run(year, d.terminal_customer_id ?? null, d.id, handlerOf(d.terminal_customer_id ?? null, d.customer_id ?? null)).changes;
      const byHandler = new Map<number, number>();
      for (const r of this.db.prepare(`SELECT handler_id, COUNT(*) AS c FROM asset_checks WHERE year = ? AND status = 'PENDING' GROUP BY handler_id`).all(year) as any[]) if (r.handler_id) byHandler.set(r.handler_id, r.c);
      for (const [handler, count] of byHandler) emitEvent(this.db, 'ASSET_CHECK_ASSIGNED', { bizType: 'ASSET_CHECK', bizId: year, receivers: [handler], payload: { year, count, dedupe_key: `ASSET_CHECK:${year}:${handler}` } });
    });
    return created;
  }

  listAssetChecks(year: number) {
    return (this.db.prepare(`
      SELECT a.*, d.serial_number, d.model_name, d.location, d.current_company_name, d.last_seen_at, t.name AS terminal_customer_name
      FROM asset_checks a JOIN devices d ON d.id = a.device_id LEFT JOIN companies t ON t.id = a.terminal_customer_id
      WHERE a.year = ? ORDER BY a.status, t.name, d.serial_number
    `).all(year) as any[]).map((r) => ({ ...r, handler_name: r.handler_id ? userName(this.db, r.handler_id) : null }));
  }

  /** 核对结果：找到（扫码确认）、位置更正、确认丢失（可转报废 / 追责）、已撤回（补录撤回单据） */
  assetCheckResult(id: number, input: { status?: string; note?: string; location?: string }) {
    const a = this.db.prepare('SELECT * FROM asset_checks WHERE id = ?').get(id) as any;
    if (!a) throw new FlowError(404, '核对任务不存在');
    const me = this.me();
    if (a.handler_id && a.handler_id !== me.id && !actorCan('device.edit') && me.id !== 0) throw new FlowError(403, '只有核对人可以登记结果');
    const status = String(input.status || '');
    if (!['FOUND', 'LOCATION_FIXED', 'LOST', 'WITHDRAWN'].includes(status)) throw new FlowError(400, '核对结果不合法');
    if (status === 'LOCATION_FIXED' && !String(input.location ?? '').trim()) throw new FlowError(400, '请填写正确位置');
    if (['LOST', 'WITHDRAWN'].includes(status) && !String(input.note ?? '').trim()) throw new FlowError(400, '请填写说明');
    const d = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(a.device_id) as any;
    this.tx(() => {
      this.db.prepare('UPDATE asset_checks SET status = ?, result_note = ?, result_at = ?, result_by = ? WHERE id = ?').run(status, input.note ?? null, nowIso(), me.id || null, id);
      if (status === 'FOUND' || status === 'LOCATION_FIXED') this.wh.markSeen(d.serial_number);
      if (status === 'LOCATION_FIXED') this.db.prepare('UPDATE devices SET location = ? WHERE id = ?').run(String(input.location).trim(), d.id);
      if (status === 'LOST') this.db.prepare(`UPDATE devices SET status_id = 'LOST', status_name = '盘亏' WHERE id = ?`).run(d.id);
    });
    return this.listAssetChecks(a.year).find((x) => x.id === id);
  }
}

