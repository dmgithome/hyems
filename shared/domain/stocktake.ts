// --------------------------------------------
// 盘点规则（S5，纯函数，前后端与测试共用）
// 盘点不冻结业务：以“扫码 / 录入时刻的账面”比较，盘点期间正常的出入库不会变成差异。
// 账面随时间的变化来自设备变动记录（序列号）与数量余额变动记录（数量），见 backend/warehouse/schema.ts。
// --------------------------------------------
import type { RuleViolation } from './org';

export type StocktakeKind = 'FULL' | 'CYCLE' | 'SPOT';
export type StocktakeStatus = 'DRAFT' | 'COUNTING' | 'REVIEWING' | 'CONFIRMING' | 'DONE' | 'VOID';
export type StocktakeDiffType = 'LOSS' | 'GAIN' | 'LOCATION' | 'STATUS' | 'QTY';
export type DiffReasonCode = 'TEMPORARY' | 'PERMANENT' | 'INPUT_ERROR';
export type DiffAction = 'ADD_DOC' | 'ADJUST' | 'FIX_LOCATION' | 'SCRAP';

export const STOCKTAKE_KIND_LABELS: Record<StocktakeKind, string> = { FULL: '全盘', CYCLE: '循环盘点', SPOT: '抽盘' };
export const STOCKTAKE_STATUS_LABELS: Record<StocktakeStatus, string> = {
  DRAFT: '未开始',
  COUNTING: '盘点中',
  REVIEWING: '待复核',
  CONFIRMING: '确认中',
  DONE: '已完成',
  VOID: '已作废',
};
export const DIFF_TYPE_LABELS: Record<StocktakeDiffType, string> = {
  LOSS: '盘亏',
  GAIN: '盘盈',
  LOCATION: '位置不符',
  STATUS: '状态不符',
  QTY: '数量差异',
};
export const DIFF_REASON_LABELS: Record<DiffReasonCode, string> = {
  TEMPORARY: '暂时性（在途、单据未录、流程未完结）',
  PERMANENT: '永久性（正常损耗、丢失、损坏）',
  INPUT_ERROR: '录入错误（串号、错号）',
};
export const DIFF_ACTION_LABELS: Record<DiffAction, string> = {
  ADD_DOC: '补录单据',
  ADJUST: '调整库存',
  FIX_LOCATION: '更正位置 / 状态',
  SCRAP: '报损（转报废）',
};

/** 每类差异可选的处理方式 */
export const DIFF_ACTIONS_BY_TYPE: Record<StocktakeDiffType, DiffAction[]> = {
  LOSS: ['ADD_DOC', 'ADJUST', 'SCRAP'],
  GAIN: ['ADD_DOC', 'ADJUST'],
  LOCATION: ['ADD_DOC', 'FIX_LOCATION'],
  STATUS: ['ADD_DOC', 'FIX_LOCATION'],
  QTY: ['ADD_DOC', 'ADJUST', 'SCRAP'],
};

// --------------------------------------------
// 输入类型
// --------------------------------------------
export interface StocktakeScope {
  warehouse_ids: number[];
  bin_ids?: number[] | null;
  product_ids?: number[] | null;
}

/** 账面位置；status_id 不是 STOCK 时表示不在库（已售出、借出、已领用、已报废…） */
export interface BookPosition {
  product_id: number;
  warehouse_id: number | null;
  bin_id: number;
  status_id: string;
}

export interface SnapshotRow {
  product_id: number;
  warehouse_id: number;
  bin_id: number;
  /** 序列号物料一台一行；数量物料为空 */
  serial_number?: string | null;
  book_quantity: number;
}

export interface SerialMove {
  serial_number: string;
  at: string;
  from: BookPosition | null;
  to: BookPosition | null;
  doc_no?: string | null;
}

export interface QtyMove {
  product_id: number;
  warehouse_id: number;
  bin_id: number;
  delta: number;
  at: string;
  doc_no?: string | null;
}

export interface ScanRow {
  id?: number;
  client_scan_id?: string;
  user_id?: number;
  scanned_at: string;
  warehouse_id: number;
  bin_id: number;
  serial_number?: string | null;
  /** 数量物料必填；未知序列号可选（盘点人选的型号） */
  product_id?: number | null;
  quantity?: number | null;
  superseded?: boolean | number;
}

export interface DiffRow {
  diff_type: StocktakeDiffType;
  product_id: number | null;
  serial_number: string | null;
  book_quantity: number;
  count_quantity: number;
  book_warehouse_id: number | null;
  book_bin_id: number | null;
  found_warehouse_id: number | null;
  found_bin_id: number | null;
  book_status_id?: string | null;
  /** 期间业务单据已解释该差异（不计入差异） */
  auto_resolved: boolean;
  resolved_by_doc: string | null;
}

export interface ComputeInput {
  scope: StocktakeScope;
  snapshotAt: string;
  /** 比较截止时刻：提交时为提交时刻，补录单据后复算时为当前时刻 */
  asOf: string;
  snapshot: SnapshotRow[];
  scans: ScanRow[];
  /** snapshotAt 之后、asOf 之前（含）的设备变动（只需扫到的与快照中的序列号） */
  serialMoves: SerialMove[];
  /** snapshotAt 之后、asOf 之前（含）的数量余额变动 */
  qtyMoves: QtyMove[];
  /** 不在快照中、又被扫到的序列号的当前账面（系统中不存在则不在表中） */
  devicesNow: Map<string, BookPosition>;
}

// --------------------------------------------
// 工具
// --------------------------------------------
export const inScope = (scope: StocktakeScope, warehouseId: number | null | undefined, binId: number, productId?: number | null) => {
  if (warehouseId == null || !scope.warehouse_ids.includes(warehouseId)) return false;
  if (scope.bin_ids && scope.bin_ids.length > 0 && !scope.bin_ids.includes(binId)) return false;
  if (productId != null && scope.product_ids && scope.product_ids.length > 0 && !scope.product_ids.includes(productId)) return false;
  return true;
};

const qtyKey = (productId: number, warehouseId: number, binId: number) => `${productId}:${warehouseId}:${binId}`;

// --------------------------------------------
// 未启用库位管理：盘点只分仓库——范围不限库位，库位一律按 0，
// 数量物料账面按“产品 + 仓库”合计，位置不符只比仓库（已有数据里的库位不参与比较）
// --------------------------------------------
export const scopeWithoutBins = (scope: StocktakeScope): StocktakeScope => ({ ...scope, bin_ids: null });

const pos0 = <T extends { bin_id: number } | null | undefined>(p: T): T => (p ? { ...p, bin_id: 0 } : p);

/** 账面行（快照 / 当前账面）去掉库位：序列号库位记 0，数量物料同一产品同一仓库合并 */
export function bookRowsWithoutBins(rows: SnapshotRow[]): SnapshotRow[] {
  const out: SnapshotRow[] = [];
  const qty = new Map<string, SnapshotRow>();
  for (const r of rows) {
    if (r.serial_number) {
      out.push({ ...r, bin_id: 0 });
      continue;
    }
    const k = qtyKey(r.product_id, r.warehouse_id, 0);
    const prev = qty.get(k);
    if (prev) prev.book_quantity = Math.round((prev.book_quantity + Number(r.book_quantity)) * 1e6) / 1e6;
    else {
      const row = { ...r, bin_id: 0, book_quantity: Number(r.book_quantity) };
      qty.set(k, row);
      out.push(row);
    }
  }
  return out;
}

export const scansWithoutBins = (scans: ScanRow[]): ScanRow[] => scans.map((s) => ({ ...s, bin_id: 0 }));

/** 差异计算输入去掉库位 */
export function computeInputWithoutBins(input: ComputeInput): ComputeInput {
  return {
    ...input,
    scope: scopeWithoutBins(input.scope),
    snapshot: bookRowsWithoutBins(input.snapshot),
    scans: scansWithoutBins(input.scans),
    serialMoves: input.serialMoves.map((m) => ({ ...m, from: pos0(m.from), to: pos0(m.to) })),
    qtyMoves: input.qtyMoves.map((m) => ({ ...m, bin_id: 0 })),
    devicesNow: new Map([...input.devicesNow].map(([sn, p]) => [sn, { ...p, bin_id: 0 }])),
  };
}

/** 库位一致：仓库相同；任一侧未指定库位（0）时只比仓库 */
const samePlace = (a: { warehouse_id: number | null; bin_id: number }, b: { warehouse_id: number | null; bin_id: number }) =>
  a.warehouse_id === b.warehouse_id && (a.bin_id === 0 || b.bin_id === 0 || a.bin_id === b.bin_id);

/**
 * 有效扫码：序列号同一台只计一次（取最后一次扫码的位置）；
 * 数量物料每个“产品 + 仓库 + 库位”取最后一次未作废的录入。
 */
export function effectiveScans(scans: ScanRow[]): { serials: Map<string, ScanRow>; quantities: Map<string, ScanRow> } {
  const ordered = [...scans].sort(
    (a, b) =>
      a.scanned_at.localeCompare(b.scanned_at) ||
      Number(a.id ?? 0) - Number(b.id ?? 0) ||
      String(a.client_scan_id ?? '').localeCompare(String(b.client_scan_id ?? '')) ||
      String(a.serial_number ?? '').localeCompare(String(b.serial_number ?? ''))
  );
  const serials = new Map<string, ScanRow>();
  const quantities = new Map<string, ScanRow>();
  for (const s of ordered) {
    if (s.superseded) continue;
    if (s.serial_number) serials.set(s.serial_number, s);
    else if (s.product_id != null && s.quantity != null) quantities.set(qtyKey(s.product_id, s.warehouse_id, s.bin_id), s);
  }
  return { serials, quantities };
}

/** 离线重传去重（Property 3）：只保留 client_scan_id 未出现过的记录，批内重复也只留一条 */
export function newScansOnly<T extends { client_scan_id: string }>(existingIds: ReadonlySet<string>, batch: T[]): T[] {
  const seen = new Set(existingIds);
  const out: T[] = [];
  for (const s of batch) {
    if (!s.client_scan_id || seen.has(s.client_scan_id)) continue;
    seen.add(s.client_scan_id);
    out.push(s);
  }
  return out;
}

/** 序列号在时刻 t 的账面位置 */
function serialBookAt(sn: string, t: string, snapshotPos: BookPosition | undefined, moves: SerialMove[], now: Map<string, BookPosition>): BookPosition | null {
  const before = moves.filter((m) => m.at <= t);
  if (before.length > 0) return before[before.length - 1].to;
  if (moves.length > 0) return moves[0].from;
  if (snapshotPos) return snapshotPos;
  return now.get(sn) ?? null;
}

// --------------------------------------------
// 差异计算（Property 1、2）
// --------------------------------------------
export function computeDiffs(input: ComputeInput): DiffRow[] {
  const { scope, asOf } = input;
  const { serials, quantities } = effectiveScans(input.scans);
  const movesBySn = new Map<string, SerialMove[]>();
  for (const m of [...input.serialMoves].filter((m) => m.at > input.snapshotAt && m.at <= asOf).sort((a, b) => a.at.localeCompare(b.at))) {
    movesBySn.set(m.serial_number, [...(movesBySn.get(m.serial_number) ?? []), m]);
  }
  const snapSerial = new Map<string, BookPosition>();
  const snapQty = new Map<string, number>();
  for (const r of input.snapshot) {
    if (r.serial_number) snapSerial.set(r.serial_number, { product_id: r.product_id, warehouse_id: r.warehouse_id, bin_id: r.bin_id, status_id: 'STOCK' });
    else snapQty.set(qtyKey(r.product_id, r.warehouse_id, r.bin_id), (snapQty.get(qtyKey(r.product_id, r.warehouse_id, r.bin_id)) ?? 0) + r.book_quantity);
  }
  const diffs: DiffRow[] = [];
  const base = (over: Partial<DiffRow> & Pick<DiffRow, 'diff_type'>): DiffRow => ({
    product_id: null, serial_number: null, book_quantity: 0, count_quantity: 0,
    book_warehouse_id: null, book_bin_id: null, found_warehouse_id: null, found_bin_id: null, book_status_id: null,
    auto_resolved: false, resolved_by_doc: null, ...over,
  });

  // 序列号：扫到的
  for (const [sn, scan] of serials) {
    const moves = movesBySn.get(sn) ?? [];
    const book = serialBookAt(sn, scan.scanned_at, snapSerial.get(sn), moves, input.devicesNow);
    const productId = book?.product_id ?? scan.product_id ?? null;
    if (productId != null && scope.product_ids && scope.product_ids.length > 0 && !scope.product_ids.includes(productId)) continue;
    const found = { warehouse_id: scan.warehouse_id, bin_id: scan.bin_id };
    let row: DiffRow | null = null;
    if (!book) {
      row = base({ diff_type: 'GAIN', product_id: productId, serial_number: sn, count_quantity: 1, found_warehouse_id: found.warehouse_id, found_bin_id: found.bin_id });
    } else if (book.status_id !== 'STOCK') {
      row = base({
        diff_type: 'STATUS', product_id: productId, serial_number: sn, count_quantity: 1, book_status_id: book.status_id,
        book_warehouse_id: book.warehouse_id, book_bin_id: book.bin_id, found_warehouse_id: found.warehouse_id, found_bin_id: found.bin_id,
      });
    } else if (!samePlace(book, found)) {
      row = base({
        diff_type: 'LOCATION', product_id: productId, serial_number: sn, book_quantity: 1, count_quantity: 1, book_status_id: 'STOCK',
        book_warehouse_id: book.warehouse_id, book_bin_id: book.bin_id, found_warehouse_id: found.warehouse_id, found_bin_id: found.bin_id,
      });
    }
    if (!row) continue;
    // 扫码之后补录了单据，账面已与实物一致：自动消除
    const later = moves.filter((m) => m.at > scan.scanned_at);
    const nowBook = later.length ? later[later.length - 1].to : null;
    if (nowBook && nowBook.status_id === 'STOCK' && samePlace(nowBook, found)) {
      row.auto_resolved = true;
      row.resolved_by_doc = later[later.length - 1].doc_no ?? null;
    }
    diffs.push(row);
  }

  // 序列号：快照中有、没扫到
  for (const [sn, pos] of snapSerial) {
    if (serials.has(sn)) continue;
    if (!inScope(scope, pos.warehouse_id, pos.bin_id, pos.product_id)) continue;
    const moves = movesBySn.get(sn) ?? [];
    const row = base({
      diff_type: 'LOSS', product_id: pos.product_id, serial_number: sn, book_quantity: 1, count_quantity: 0,
      book_warehouse_id: pos.warehouse_id, book_bin_id: pos.bin_id, book_status_id: 'STOCK',
    });
    if (moves.length > 0) {
      // 盘点期间有单据变动（出库、调拨、移位…），没扫到不能判定为丢失：不算差异，记录单据号
      row.auto_resolved = true;
      row.resolved_by_doc = moves[moves.length - 1].doc_no ?? null;
    }
    diffs.push(row);
  }

  // 数量物料
  const qtyMovesByKey = new Map<string, QtyMove[]>();
  for (const m of input.qtyMoves.filter((m) => m.at > input.snapshotAt && m.at <= asOf)) {
    const k = qtyKey(m.product_id, m.warehouse_id, m.bin_id);
    qtyMovesByKey.set(k, [...(qtyMovesByKey.get(k) ?? []), m]);
  }
  const bookAt = (k: string, t: string) => (snapQty.get(k) ?? 0) + (qtyMovesByKey.get(k) ?? []).filter((m) => m.at <= t).reduce((s, m) => s + m.delta, 0);
  for (const [k, scan] of quantities) {
    const productId = Number(scan.product_id);
    if (!inScope(scope, scan.warehouse_id, scan.bin_id, productId)) continue;
    const book = bookAt(k, scan.scanned_at);
    const counted = Number(scan.quantity);
    if (Math.abs(counted - book) < 1e-9) continue;
    const row = base({
      diff_type: 'QTY', product_id: productId, book_quantity: book, count_quantity: counted,
      book_warehouse_id: scan.warehouse_id, book_bin_id: scan.bin_id, found_warehouse_id: scan.warehouse_id, found_bin_id: scan.bin_id,
    });
    const later = (qtyMovesByKey.get(k) ?? []).filter((m) => m.at > scan.scanned_at);
    if (later.length && Math.abs(bookAt(k, asOf) - counted) < 1e-9) {
      row.auto_resolved = true;
      row.resolved_by_doc = later[later.length - 1].doc_no ?? null;
    }
    diffs.push(row);
  }
  // 快照中有账面、没有录入的数量物料：按 0 计
  for (const [k, qty] of snapQty) {
    if (quantities.has(k) || qty <= 0) continue;
    const [productId, warehouseId, binId] = k.split(':').map(Number);
    if (!inScope(scope, warehouseId, binId, productId)) continue;
    const book = bookAt(k, asOf);
    if (Math.abs(book) < 1e-9) continue;
    diffs.push(base({
      diff_type: 'QTY', product_id: productId, book_quantity: book, count_quantity: 0,
      book_warehouse_id: warehouseId, book_bin_id: binId, found_warehouse_id: warehouseId, found_bin_id: binId,
    }));
  }
  return diffs;
}

/** 未盘清单：账面在范围内（截至现在）、还没扫到或录入的 */
export function uncountedItems(input: {
  scope: StocktakeScope;
  /** 当前账面：序列号一台一行，数量物料按“产品 + 仓库 + 库位” */
  bookNow: SnapshotRow[];
  scans: ScanRow[];
  /** 只看这些库位（盘点人分配的库位）；空为全部 */
  binIds?: number[] | null;
}): SnapshotRow[] {
  const { serials, quantities } = effectiveScans(input.scans);
  return input.bookNow.filter((r) => {
    if (!inScope(input.scope, r.warehouse_id, r.bin_id, r.product_id)) return false;
    if (input.binIds && input.binIds.length > 0 && !input.binIds.includes(r.bin_id)) return false;
    if (r.serial_number) return !serials.has(r.serial_number);
    return r.book_quantity > 0 && !quantities.has(qtyKey(r.product_id, r.warehouse_id, r.bin_id));
  });
}

/** 单次扫码的即时提示（手机端）：已盘过、位置不符、状态不符、未知序列号 */
export type ScanFeedback = 'OK' | 'DUPLICATE' | 'LOCATION_MISMATCH' | 'STATUS_MISMATCH' | 'UNKNOWN' | 'OUT_OF_SCOPE';

export function classifySerialScan(
  scan: { warehouse_id: number; bin_id: number },
  book: BookPosition | null,
  alreadyScanned: boolean,
  scope: StocktakeScope
): ScanFeedback {
  if (alreadyScanned) return 'DUPLICATE';
  if (!book) return 'UNKNOWN';
  if (scope.product_ids && scope.product_ids.length > 0 && !scope.product_ids.includes(book.product_id)) return 'OUT_OF_SCOPE';
  if (book.status_id !== 'STOCK') return 'STATUS_MISMATCH';
  return samePlace(book, scan) ? 'OK' : 'LOCATION_MISMATCH';
}

export const SCAN_FEEDBACK_TEXT: Record<ScanFeedback, string> = {
  OK: '已记录',
  DUPLICATE: '已盘过，不重复计数',
  LOCATION_MISMATCH: '账面位置不符，已记为位置不符',
  STATUS_MISMATCH: '账面不在库，已记为状态不符',
  UNKNOWN: '系统中没有这个序列号，已记为未知序列号，请选型号、拍照',
  OUT_OF_SCOPE: '不在本次盘点范围内的产品，未计入',
};

// --------------------------------------------
// 盘点单、差异处理校验
// --------------------------------------------
/**
 * 盘点单输入：类型、仓库、计划日期、至少一名盘点人。
 * 复核人可不填（由创建人复核），也可以是盘点人——1～2 人的仓库一个人就能盘完、复核完。
 */
export function validateStocktakeInput(input: {
  kind?: unknown;
  scope?: { warehouse_ids?: unknown } | null;
  planned_date?: unknown;
  reviewer_id?: unknown;
  assignments?: Array<{ user_id?: unknown }> | null;
}): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!Object.keys(STOCKTAKE_KIND_LABELS).includes(String(input.kind))) v.push({ field: 'kind', message: '请选择盘点类型' });
  const whs = input.scope?.warehouse_ids;
  if (!Array.isArray(whs) || whs.length === 0) v.push({ field: 'scope', message: '请选择盘点仓库' });
  if (typeof input.planned_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.planned_date)) v.push({ field: 'planned_date', message: '请填写计划日期' });
  if (input.reviewer_id != null && input.reviewer_id !== '' && !(Number(input.reviewer_id) > 0)) v.push({ field: 'reviewer_id', message: '复核人不合法' });
  const counters = (input.assignments ?? []).map((a) => Number(a.user_id)).filter((id) => id > 0);
  if (counters.length === 0) v.push({ field: 'assignments', message: '请至少指定一名盘点人' });
  return v;
}

/** 复核人：指定了用指定的；没指定由创建人复核；系统按计划生成（没有创建人）时由第一位盘点人复核 */
export function defaultReviewerId(input: { reviewer_id?: unknown; creator_id?: number | null; counter_ids: number[] }): number | null {
  if (Number(input.reviewer_id) > 0) return Number(input.reviewer_id);
  if (input.creator_id != null && input.creator_id > 0) return input.creator_id;
  return input.counter_ids.find((id) => id > 0) ?? null;
}

/** 账面状态为这些时，“更正位置 / 状态”可直接恢复为在库；已售出、借出等须补录单据 */
export const RESTORABLE_STATUSES = ['SCRAP', 'REVERSED', 'LOST', 'RETURNED'];

/** 某条差异可选的处理方式（状态不符且账面不可直接恢复时不能“更正位置 / 状态”） */
export function allowedDiffActions(diff: { diff_type: StocktakeDiffType; book_status_id?: string | null }): DiffAction[] {
  return DIFF_ACTIONS_BY_TYPE[diff.diff_type].filter((a) => a !== 'FIX_LOCATION' || diff.diff_type !== 'STATUS' || RESTORABLE_STATUSES.includes(String(diff.book_status_id ?? '')));
}

export interface DiffSuggestion {
  reason_code: DiffReasonCode;
  action: DiffAction;
  note: string;
}

/** “全部按建议处理”的默认备注 */
export const SUGGESTED_NOTE = '按实盘调整';

/**
 * 建议处理（“全部按建议处理”）：以实盘为准——
 * 盘亏 / 数量少 → 调整库存（永久性）；盘盈 / 数量多 → 调整库存（录入错误）；
 * 位置不符 → 更正位置；状态不符（账面已报废、已冲红、盘亏、已退回）→ 更正为在库；
 * 状态不符（账面已售出、借出等）只能补录单据（暂时性）。
 * 返回的处理方式一定在 allowedDiffActions 之内。
 */
export function suggestDiffHandling(diff: { diff_type: StocktakeDiffType; book_quantity: number; count_quantity: number; book_status_id?: string | null }): DiffSuggestion {
  switch (diff.diff_type) {
    case 'LOSS':
      return { reason_code: 'PERMANENT', action: 'ADJUST', note: SUGGESTED_NOTE };
    case 'GAIN':
      return { reason_code: 'INPUT_ERROR', action: 'ADJUST', note: SUGGESTED_NOTE };
    case 'QTY':
      return { reason_code: Number(diff.count_quantity) < Number(diff.book_quantity) ? 'PERMANENT' : 'INPUT_ERROR', action: 'ADJUST', note: SUGGESTED_NOTE };
    case 'LOCATION':
      return { reason_code: 'INPUT_ERROR', action: 'FIX_LOCATION', note: '按实盘更正位置' };
    case 'STATUS':
    default:
      return allowedDiffActions({ diff_type: 'STATUS', book_status_id: diff.book_status_id }).includes('FIX_LOCATION')
        ? { reason_code: 'INPUT_ERROR', action: 'FIX_LOCATION', note: '按实盘更正为在库' }
        : { reason_code: 'TEMPORARY', action: 'ADD_DOC', note: '账面不在库，请补录对应单据（如出库冲红、借出归还）' };
  }
}

/** 需要填建议的差异：未自动消除、未退回重盘、原因或处理方式还空着 */
export const needsSuggestion = (d: { auto_resolved: boolean | number; recount_requested?: boolean | number; reason_code?: string | null; action?: string | null }) =>
  !d.auto_resolved && !d.recount_requested && (!d.reason_code || !d.action);

export function validateDiffHandling(diff: { diff_type: StocktakeDiffType }, input: { reason_code?: unknown; action?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (input.reason_code !== undefined && !Object.keys(DIFF_REASON_LABELS).includes(String(input.reason_code))) v.push({ field: 'reason_code', message: '差异原因不合法' });
  if (input.action !== undefined && !DIFF_ACTIONS_BY_TYPE[diff.diff_type].includes(input.action as DiffAction)) {
    v.push({ field: 'action', message: `${DIFF_TYPE_LABELS[diff.diff_type]}不能选择“${DIFF_ACTION_LABELS[input.action as DiffAction] ?? input.action}”` });
  }
  return v;
}

/** 复核确认前：每条未自动消除的差异都要有原因与处理方式 */
export function validateReviewComplete(diffs: Array<{ auto_resolved: boolean | number; reason_code?: string | null; action?: string | null; recount_requested?: boolean | number }>): RuleViolation[] {
  const open = diffs.filter((d) => !d.auto_resolved);
  if (open.some((d) => d.recount_requested)) return [{ field: 'diffs', message: '还有退回重盘的差异未完成' }];
  const missing = open.filter((d) => !d.reason_code || !d.action).length;
  return missing > 0 ? [{ field: 'diffs', message: `还有 ${missing} 条差异未填写原因或处理方式` }] : [];
}

/** 有“调整库存”或“报损”的差异时需走确认环节 */
export const needsConfirm = (diffs: Array<{ auto_resolved: boolean | number; action?: string | null }>) =>
  diffs.some((d) => !d.auto_resolved && (d.action === 'ADJUST' || d.action === 'SCRAP'));

/** 盘点编号 PD-YYYYMM-NN */
export const stocktakeNo = (yyyymm: string, seq: number) => `PD-${yyyymm}-${String(seq).padStart(2, '0')}`;

/** 周期生成：本周期是否该生成（MONTHLY 每月 day 日、QUARTERLY 每季首月 day 日、YEARLY 每年 1 月 day 日） */
export function scheduleDue(schedule: { period: 'MONTHLY' | 'QUARTERLY' | 'YEARLY'; day_of_period: number; last_generated_at?: string | null }, today: string): boolean {
  const [y, m, d] = today.split('-').map(Number);
  const day = Math.min(28, Math.max(1, Number(schedule.day_of_period) || 1));
  if (d < day) return false;
  if (schedule.period === 'QUARTERLY' && (m - 1) % 3 !== 0) return false;
  if (schedule.period === 'YEARLY' && m !== 1) return false;
  const periodKey = schedule.period === 'YEARLY' ? `${y}` : `${y}-${String(m).padStart(2, '0')}`;
  const last = schedule.last_generated_at ? String(schedule.last_generated_at).slice(0, schedule.period === 'YEARLY' ? 4 : 7) : '';
  return last !== periodKey;
}
