// --------------------------------------------
// 库存账（S5）：写库存的统一入口 postStockDocument
// 在调用方的短事务内：写单据与明细、增减数量余额或改设备仓库 / 库位 / 状态、写库存流水、校验不变量。
// 规则判断在 shared/domain/inventory.ts；这里只负责读写。
// 库位管理开关（system_settings.bin_management，默认不启用）：不启用时新单据的库位一律按 0，
// 数量物料按仓库合计扣减（各库位的余额都能用），已有库位数据保留但不显示。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  assertDeviceUsable,
  BIN_MANAGEMENT_SETTING,
  binManagementEnabled,
  DEVICE_STATUS_LABELS,
  locationText,
  movementTypeLabel,
  planWarehouseDeduction,
  type TrackMode,
  type WarehouseType,
} from '../../shared/domain/inventory';
import { localDate } from '../../shared/domain/workCalendar';
import { actorId, actorName } from '../auth';
import { FlowError } from '../flow/common';

export interface WarehouseRow {
  id: number;
  code: string;
  name: string;
  type: WarehouseType;
  counts_available: number;
  terminal_customer_id: number | null;
  address: string | null;
  status: string;
}

export interface Place {
  warehouse_id: number;
  bin_id?: number | null;
}

export interface LedgerLine {
  product_id: number;
  /** 序列号物料 */
  serial_numbers?: string[];
  /** 数量物料；序列号物料按序列号个数 */
  quantity?: number;
  /** 移出位置（出库、调拨、领用…）；为空表示从库外进来（入库、盘盈） */
  from?: Place | null;
  /** 移入位置；为空表示离开库存（销售、领用、报废、盘亏…） */
  to?: Place | null;
  /** 序列号离开库存后的状态（SOLD / ISSUED / SCRAP / LOST / REVERSED …），移入时恒为在库 */
  out_status?: string;
  /** 离开库存时记下的“最后所在位置”（冲红还原用；缺省保持移出位置） */
  out_place?: Place | null;
  contract_line_id?: number | null;
  /** 入库时序列号尚无设备档案：新建（已冲红的档案沿用） */
  create_devices?: { model_name: string; model_code: string | null; purchase_contract_id?: number | null; source: string };
}

export interface LedgerDoc {
  prefix: string;
  business_type: string;
  direction: 'IN' | 'OUT' | 'MOVE';
  contract_id?: number | null;
  contract_type?: 'PURCHASE' | 'SALES' | null;
  company_id?: number | null;
  company_name?: string | null;
  terminal_customer_id?: number | null;
  terminal_customer_name?: string | null;
  remarks?: string | null;
  ref_type?: string | null;
  ref_id?: number | null;
  /** 冲红：原单据 id */
  reversal_of_doc_id?: number | null;
  reversal_reason?: string | null;
  lines: LedgerLine[];
}

export interface PostedDoc {
  id: number;
  doc_no: string;
}

/** 是否启用库位管理（不设或读不到时为不启用） */
export function binManagementOn(db: Database.Database): boolean {
  try {
    return binManagementEnabled((db.prepare('SELECT value FROM system_settings WHERE key = ?').get(BIN_MANAGEMENT_SETTING) as any)?.value);
  } catch {
    return false;
  }
}

export class Ledger {
  constructor(public db: Database.Database, private docNo: (prefix: string) => string) {}

  // ---------------- 仓库 ----------------
  warehouse(id: number | null | undefined): WarehouseRow | undefined {
    return id ? (this.db.prepare('SELECT * FROM warehouses WHERE id = ?').get(id) as WarehouseRow | undefined) : undefined;
  }

  requireWarehouse(id: number | null | undefined, label = '仓库'): WarehouseRow {
    const w = this.warehouse(Number(id));
    if (!w) throw new FlowError(400, `${label}不存在`);
    return w;
  }

  systemWarehouse(type: WarehouseType): WarehouseRow {
    return this.db.prepare(`SELECT * FROM warehouses WHERE type = ? ORDER BY id LIMIT 1`).get(type) as WarehouseRow;
  }

  defaultWarehouse(): WarehouseRow {
    return (this.db.prepare(`SELECT * FROM warehouses WHERE code = 'WH-001'`).get() as WarehouseRow) ?? this.systemWarehouse('HQ');
  }

  /**
   * 入参中的仓库：优先 warehouse_id；其次按名称或编码匹配 warehouse 文本；
   * 文本对不上任何仓库（旧接口自由填写的仓库名）时归入默认总仓。
   */
  resolveWarehouse(input: { warehouse_id?: unknown; warehouse?: unknown }): WarehouseRow {
    if (input.warehouse_id != null && input.warehouse_id !== '') return this.requireWarehouse(Number(input.warehouse_id));
    const text = String(input.warehouse ?? '').trim();
    if (!text) return this.defaultWarehouse();
    const w = this.db.prepare('SELECT * FROM warehouses WHERE name = ? OR code = ? ORDER BY id LIMIT 1').get(text, text) as WarehouseRow | undefined;
    return w ?? this.defaultWarehouse();
  }

  /** 现场备件仓（终端客户对应），没有时返回默认总仓 */
  siteWarehouseOf(terminalCustomerId: number | null | undefined): WarehouseRow {
    if (terminalCustomerId) {
      const w = this.db.prepare(`SELECT * FROM warehouses WHERE type = 'SITE_SPARE' AND terminal_customer_id = ? AND status = 'ACTIVE' ORDER BY id LIMIT 1`).get(terminalCustomerId) as WarehouseRow | undefined;
      if (w) return w;
    }
    return this.defaultWarehouse();
  }

  managerIds(warehouseId: number): number[] {
    return (this.db.prepare(`SELECT m.user_id FROM warehouse_managers m JOIN users u ON u.id = m.user_id WHERE m.warehouse_id = ? AND u.status = 'ACTIVE' ORDER BY m.user_id`).all(warehouseId) as any[]).map((r) => r.user_id);
  }

  /** 是否启用库位管理（默认不启用） */
  binsEnabled(): boolean {
    return binManagementOn(this.db);
  }

  /** 库位编码；未启用库位管理时不显示库位（返回 null） */
  binCode(binId: number | null | undefined): string | null {
    if (!binId || !this.binsEnabled()) return null;
    return ((this.db.prepare('SELECT code FROM warehouse_bins WHERE id = ?').get(binId) as any)?.code as string) ?? null;
  }

  /** 入参中的库位：须属于该仓库；未启用库位管理时忽略，一律 0（不分库位） */
  requireBin(warehouseId: number, binId: number | null | undefined): number {
    if (!binId || !this.binsEnabled()) return 0;
    const bin = this.db.prepare('SELECT * FROM warehouse_bins WHERE id = ?').get(binId) as any;
    if (!bin || bin.warehouse_id !== warehouseId) throw new FlowError(400, '库位不属于该仓库');
    return bin.id;
  }

  // ---------------- 产品、余额、预留 ----------------
  product(id: number) {
    const p = this.db.prepare('SELECT * FROM products WHERE id = ?').get(id) as any;
    if (!p) throw new FlowError(404, '产品不存在');
    return { ...p, track_mode: (p.track_mode || 'SERIAL') as TrackMode };
  }

  /** 某位置的数量余额；未启用库位管理时为该仓库全部库位合计 */
  balance(productId: number, warehouseId: number, binId = 0): number {
    if (!this.binsEnabled()) return this.balanceInWarehouse(productId, warehouseId);
    return this.binBalance(productId, warehouseId, binId);
  }

  private binBalance(productId: number, warehouseId: number, binId: number): number {
    return Number((this.db.prepare('SELECT quantity FROM stock_balances WHERE product_id = ? AND warehouse_id = ? AND bin_id = ?').get(productId, warehouseId, binId) as any)?.quantity ?? 0);
  }

  /** 某仓库全部库位合计 */
  balanceInWarehouse(productId: number, warehouseId: number): number {
    return Number((this.db.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE product_id = ? AND warehouse_id = ?').get(productId, warehouseId) as any).q);
  }

  /** 有效的数量预留（不含 excludeContractId 合同的） */
  reservedQty(productId: number, warehouseId: number, excludeContractId?: number | null): number {
    return Number((this.db.prepare(`
      SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_reservations
      WHERE status = 'ACTIVE' AND serial_number IS NULL AND product_id = ? AND warehouse_id = ? AND contract_id IS NOT ?
    `).get(productId, warehouseId, excludeContractId ?? null) as any).q);
  }

  /** 数量物料可用：计入可用仓库的余额 − 其他合同的有效预留 */
  availableQty(productId: number, warehouseId: number, forContractId?: number | null): number {
    const w = this.warehouse(warehouseId);
    if (!w || !w.counts_available) return 0;
    return Math.max(0, this.balanceInWarehouse(productId, warehouseId) - this.reservedQty(productId, warehouseId, forContractId));
  }

  /** 设备及其仓库、预留信息（用于 assertDeviceUsable） */
  deviceState(sn: string) {
    return this.db.prepare(`
      SELECT d.*, w.name AS warehouse_name, w.type AS warehouse_type, COALESCE(w.counts_available, 1) AS warehouse_counts_available,
        r.contract_id AS reserved_for, r.id AS reservation_id, c.contract_no AS reserved_contract_no
      FROM devices d
      LEFT JOIN warehouses w ON w.id = d.warehouse_id
      LEFT JOIN stock_reservations r ON r.serial_number = d.serial_number AND r.status = 'ACTIVE'
      LEFT JOIN sales_contracts c ON c.id = r.contract_id
      WHERE d.serial_number = ?
    `).get(sn) as any;
  }

  /** 设备能否出库 / 借出 / 领用 / 调拨（不能时抛 409） */
  assertUsable(sns: string[], forContractId?: number | null) {
    const bad: string[] = [];
    for (const sn of sns) {
      const d = this.deviceState(sn);
      if (!d) throw new FlowError(404, `未找到序列号 ${sn}`);
      const v = assertDeviceUsable({ ...d, warehouse_counts_available: Boolean(d.warehouse_counts_available) }, forContractId ?? null);
      if (v.length) bad.push(v[0].message);
    }
    if (bad.length) throw new FlowError(409, bad.join('；'));
  }

  // ---------------- 写库存 ----------------
  private placeName(place: Place | null | undefined): string {
    if (!place) return '';
    return locationText(this.warehouse(place.warehouse_id)?.name, this.binCode(place.bin_id));
  }

  private movement(doc: LedgerDoc, docNo: string, line: LedgerLine, productName: string, place: Place, qty: number) {
    this.db.prepare(`
      INSERT INTO stock_movements (product_model_id, model_name, warehouse, warehouse_id, bin_id, movement_date, movement_type_id, movement_type_name, quantity,
        company_id, company_name, terminal_customer_id, terminal_customer_name, contract_id, contract_type, related_document_no, operator, operator_id, internal)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      line.product_id, productName, this.warehouse(place.warehouse_id)?.name ?? '', place.warehouse_id, place.bin_id ?? 0, localDate(Date.now()),
      doc.business_type, movementTypeLabel(doc.business_type), qty,
      doc.company_id ?? null, doc.company_name ?? null, doc.terminal_customer_id ?? null, doc.terminal_customer_name ?? null,
      doc.contract_id ?? null, doc.contract_type ?? null, docNo, actorName(), actorId(), doc.direction === 'MOVE' ? 1 : 0
    );
  }

  /**
   * 数量余额增减（不足时抛 409）。
   * byWarehouse（未启用库位管理）：扣减按仓库合计，先扣不分库位的余额，再扣各库位的（planWarehouseDeduction）。
   */
  private addBalance(productId: number, productName: string, place: Place, delta: number, docNo: string, byWarehouse = false) {
    const bin = place.bin_id ?? 0;
    const dec = this.db.prepare('UPDATE stock_balances SET quantity = ROUND(quantity + ?, 6), last_doc_no = ? WHERE product_id = ? AND warehouse_id = ? AND bin_id = ?');
    if (delta < 0 && byWarehouse) {
      const rows = this.db.prepare('SELECT bin_id, quantity FROM stock_balances WHERE product_id = ? AND warehouse_id = ?').all(productId, place.warehouse_id) as Array<{ bin_id: number; quantity: number }>;
      const plan = planWarehouseDeduction(rows, -delta);
      if (!plan) throw new FlowError(409, `${productName}在${this.placeName({ warehouse_id: place.warehouse_id })}只剩 ${this.balanceInWarehouse(productId, place.warehouse_id)}`);
      for (const p of plan) dec.run(-p.take, docNo, productId, place.warehouse_id, p.bin_id);
      return;
    }
    if (delta < 0) {
      const have = this.binBalance(productId, place.warehouse_id, bin);
      if (have + delta < -1e-9) throw new FlowError(409, `${productName}在${this.placeName(place)}只剩 ${have}`);
      dec.run(delta, docNo, productId, place.warehouse_id, bin);
      return;
    }
    this.db.prepare(`
      INSERT INTO stock_balances (product_id, warehouse_id, bin_id, quantity, last_doc_no) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (product_id, warehouse_id, bin_id) DO UPDATE SET quantity = ROUND(quantity + excluded.quantity, 6), last_doc_no = excluded.last_doc_no
    `).run(productId, place.warehouse_id, bin, delta, docNo);
  }

  /**
   * 写一张库存单据并改账（在调用方事务内调用）。
   * 序列号：移出时设备须在库且在 from 仓库；移入时设为在库、写仓库 / 库位 / 位置文本；离开库存时设 out_status。
   */
  postStockDocument(doc: LedgerDoc): PostedDoc {
    const docNo = this.docNo(doc.prefix);
    // 未启用库位管理：库位一律 0，同一仓库内不再区分位置
    const binsOn = this.binsEnabled();
    const at0 = (p: Place | null | undefined) => (p ? { ...p, bin_id: 0 } : p);
    const docLines = binsOn ? doc.lines : doc.lines.map((l) => ({ ...l, from: at0(l.from), to: at0(l.to), out_place: at0(l.out_place) }));
    const samePlace = (a: Place, b: { warehouse_id: number | null; bin_id?: number | null }) => a.warehouse_id === b.warehouse_id && (!binsOn || (a.bin_id ?? 0) === (b.bin_id ?? 0));
    const firstFrom = docLines.find((l) => l.from)?.from ?? null;
    const firstTo = docLines.find((l) => l.to)?.to ?? null;
    const total = docLines.reduce((s, l) => s + (l.serial_numbers?.length || Number(l.quantity || 0)), 0);
    const mainPlace = doc.direction === 'IN' ? firstTo : firstFrom ?? firstTo;
    const docId = Number(this.db.prepare(`
      INSERT INTO stock_documents (doc_no, contract_id, contract_type, company_id, company_name, terminal_customer_id, terminal_customer_name,
        direction, business_type, warehouse, warehouse_id, to_warehouse_id, movement_date, total_quantity, remarks, created_by_id, operator, operator_id,
        ref_type, ref_id, reversal_of_doc_id, reversal_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      docNo, doc.contract_id ?? null, doc.contract_type ?? null, doc.company_id ?? null, doc.company_name ?? null,
      doc.terminal_customer_id ?? null, doc.terminal_customer_name ?? null,
      doc.direction, doc.business_type, mainPlace ? this.warehouse(mainPlace.warehouse_id)?.name ?? '' : '',
      mainPlace?.warehouse_id ?? null, doc.direction === 'MOVE' ? firstTo?.warehouse_id ?? null : null,
      localDate(Date.now()), total, doc.remarks ?? '', actorId(), actorName(), actorId(),
      doc.ref_type ?? null, doc.ref_id ?? null, doc.reversal_of_doc_id ?? null, doc.reversal_reason ?? null
    ).lastInsertRowid);

    const today = localDate(Date.now());
    for (const line of docLines) {
      const product = this.product(line.product_id);
      const serials = line.serial_numbers ?? [];
      const qty = serials.length > 0 ? serials.length : Number(line.quantity || 0);
      if (!(qty > 0)) throw new FlowError(400, `${product.model_name}：数量必须大于 0`);
      if (product.track_mode === 'SERIAL' && serials.length === 0) throw new FlowError(400, `${product.model_name}按序列号管理，请扫描序列号`);
      if (product.track_mode === 'QUANTITY' && serials.length > 0) throw new FlowError(400, `${product.model_name}按数量管理，请填写数量`);
      const lineId = Number(this.db.prepare(`
        INSERT INTO stock_document_lines (document_id, contract_line_id, product_model_id, product_name, warehouse, warehouse_id, bin_id, to_warehouse_id, to_bin_id, quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        docId, line.contract_line_id ?? null, product.id, product.model_name, this.placeName(line.from ?? line.to),
        line.from?.warehouse_id ?? line.to?.warehouse_id ?? null, (line.from ?? line.to)?.bin_id ?? 0,
        line.from && line.to ? line.to.warehouse_id : null, line.from && line.to ? line.to.bin_id ?? 0 : null, qty
      ).lastInsertRowid);

      if (serials.length > 0) {
        const insItem = this.db.prepare('INSERT INTO stock_document_line_items (document_line_id, serial_number) VALUES (?, ?)');
        for (const sn of serials) {
          const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
          if (line.from) {
            if (!d) throw new FlowError(404, `未找到序列号 ${sn}`);
            if (d.status_id !== 'STOCK') throw new FlowError(409, `${sn} 当前为“${d.status_name || d.status_id}”，不在库`);
            if (Number(d.warehouse_id) !== line.from.warehouse_id) throw new FlowError(409, `${sn} 不在${this.warehouse(line.from.warehouse_id)?.name ?? '该仓库'}`);
            if (line.to && samePlace(line.to, d)) {
              throw new FlowError(400, `${sn} 已在${this.placeName(line.to)}，不需要移动`);
            }
          }
          if (line.to) {
            const place = line.to;
            const loc = this.placeName(place);
            if (!d) {
              if (!line.create_devices) throw new FlowError(404, `未找到序列号 ${sn}`);
              this.db.prepare(`
                INSERT INTO devices (serial_number, product_model_id, model_name, model_code, status_name, status_id, location, install_date, purchase_contract_id,
                  custom_fields, warehouse_id, bin_id, inbound_at, source, last_doc_no)
                VALUES (?, ?, ?, ?, '在库', 'STOCK', ?, ?, ?, '{}', ?, ?, ?, ?, ?)
              `).run(sn, product.id, line.create_devices.model_name, line.create_devices.model_code, loc, today, line.create_devices.purchase_contract_id ?? null,
                place.warehouse_id, place.bin_id ?? 0, today, line.create_devices.source, docNo);
            } else if (!line.from && line.create_devices && !['REVERSED', 'RETURNED'].includes(d.status_id)) {
              throw new FlowError(409, `${sn} 已存在（${d.status_name || d.status_id}）`);
            } else if (!line.from && d.status_id === 'STOCK') {
              throw new FlowError(409, `${sn} 已在库`);
            } else {
              const reuse = !line.from && line.create_devices;
              this.db.prepare(`
                UPDATE devices SET status_id = 'STOCK', status_name = '在库', warehouse_id = ?, bin_id = ?, location = ?, last_doc_no = ?
                  ${line.from ? '' : reuse ? ', inbound_at = ?' : ', inbound_at = COALESCE(inbound_at, ?)'}
                  ${reuse ? ', product_model_id = ?, model_name = ?, model_code = ?, purchase_contract_id = ?, sales_contract_id = NULL, current_company_name = NULL, install_date = ?, source = ?' : ''}
                WHERE id = ?
              `).run(...[
                place.warehouse_id, place.bin_id ?? 0, loc, docNo,
                ...(line.from ? [] : [today]),
                ...(reuse ? [product.id, line.create_devices!.model_name, line.create_devices!.model_code, line.create_devices!.purchase_contract_id ?? null, today, line.create_devices!.source] : []),
                d.id,
              ]);
            }
          } else {
            const status = line.out_status || 'SOLD';
            if (line.out_place) {
              this.db.prepare('UPDATE devices SET status_id = ?, status_name = ?, warehouse_id = ?, bin_id = ?, last_doc_no = ? WHERE id = ?')
                .run(status, DEVICE_STATUS_LABELS[status] ?? status, line.out_place.warehouse_id, line.out_place.bin_id ?? 0, docNo, d.id);
            } else {
              this.db.prepare('UPDATE devices SET status_id = ?, status_name = ?, last_doc_no = ? WHERE id = ?').run(status, DEVICE_STATUS_LABELS[status] ?? status, docNo, d.id);
            }
          }
          insItem.run(lineId, sn);
        }
      } else {
        if (line.from && line.to && samePlace(line.from, line.to)) {
          throw new FlowError(400, `${product.model_name}：移出与移入位置相同`);
        }
        if (line.from) this.addBalance(product.id, product.model_name, line.from, -qty, docNo, !binsOn);
        if (line.to) this.addBalance(product.id, product.model_name, line.to, qty, docNo);
      }
      if (line.from) this.movement(doc, docNo, line, product.model_name, line.from, -qty);
      if (line.to) this.movement(doc, docNo, line, product.model_name, line.to, qty);
    }
    return { id: docId, doc_no: docNo };
  }

  /** 单据明细（含序列号），用于冲红、撤回 */
  documentLines(docId: number) {
    const lines = this.db.prepare('SELECT * FROM stock_document_lines WHERE document_id = ? ORDER BY id').all(docId) as any[];
    return lines.map((l) => ({
      ...l,
      serial_numbers: (this.db.prepare('SELECT serial_number FROM stock_document_line_items WHERE document_line_id = ? AND reversed_at IS NULL ORDER BY id').all(l.id) as any[]).map((i) => i.serial_number as string),
    }));
  }

  /** 按日序号的业务单号：DB-YYYYMMDD-NN */
  nextDailyNo(table: string, column: string, prefix: string): string {
    const day = localDate(Date.now()).replace(/-/g, '');
    const head = `${prefix}-${day}-`;
    const last = this.db.prepare(`SELECT ${column} AS no FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`).get(`${head}%`) as any;
    const n = last ? Number(String(last.no).slice(head.length)) + 1 : 1;
    return `${head}${String(n).padStart(2, '0')}`;
  }

  // ---------------- 冲红（通用）----------------
  /**
   * 冲红检查：序列号须仍是本单据最后改动的（之后没有其他单据动过它）；数量不超过未冲部分。
   * 返回每个序列号能否冲红及原因，以及数量行剩余可冲数量。
   */
  reversalCheck(docId: number) {
    const doc = this.db.prepare('SELECT * FROM stock_documents WHERE id = ?').get(docId) as any;
    if (!doc) throw new FlowError(404, '单据不存在');
    const lines = this.db.prepare('SELECT * FROM stock_document_lines WHERE document_id = ? ORDER BY id').all(docId) as any[];
    const items: Array<{ line_id: number; item_id: number; serial_number: string; product_name: string; reversed_at: string | null; eligible: boolean; reason: string | null; device_status: string | null }> = [];
    const qtyLines: Array<{ line_id: number; product_id: number; product_name: string; quantity: number; remaining: number }> = [];
    for (const l of lines) {
      const its = this.db.prepare('SELECT * FROM stock_document_line_items WHERE document_line_id = ? ORDER BY id').all(l.id) as any[];
      if (its.length === 0) {
        qtyLines.push({ line_id: l.id, product_id: l.product_model_id, product_name: l.product_name, quantity: Number(l.quantity), remaining: Math.max(0, Number(l.quantity) - Number(l.reversed_quantity || 0)) });
        continue;
      }
      for (const it of its) {
        const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(it.serial_number) as any;
        let reason: string | null = null;
        if (it.reversed_at) reason = '已冲红过';
        else if (!d) reason = '设备档案不存在';
        else if (d.last_doc_no !== doc.doc_no) reason = `之后已有单据 ${d.last_doc_no || ''}（${d.status_name || d.status_id}）`.trim();
        else {
          const move = this.db.prepare('SELECT * FROM stock_serial_moves WHERE serial_number = ? AND doc_no = ? ORDER BY id DESC LIMIT 1').get(it.serial_number, doc.doc_no) as any;
          const same = move && move.to_status === d.status_id && (move.to_status !== 'STOCK' || (move.to_warehouse_id === d.warehouse_id && (move.to_bin_id ?? 0) === (d.bin_id ?? 0)));
          if (!same) reason = `设备已变为“${d.status_name || d.status_id}”`;
          else if (this.db.prepare(`SELECT 1 FROM stock_reservations WHERE serial_number = ? AND status = 'ACTIVE'`).get(it.serial_number)) reason = '设备已被预留，请先释放';
        }
        items.push({ line_id: l.id, item_id: it.id, serial_number: it.serial_number, product_name: l.product_name, reversed_at: it.reversed_at, eligible: !reason, reason, device_status: d?.status_name ?? null });
      }
    }
    return { doc, lines, items, qtyLines };
  }

  /**
   * 冲红：生成反向单据，按原单据的变动记录把设备与数量恢复到原单据之前（Property 7）。
   * serials 为空且 quantities 为空时冲整张单的未冲部分。原单据由本单据创建的设备档案置为“已冲红”。
   */
  reverseDocument(docId: number, reason: string, sel: { serial_numbers?: string[]; quantities?: Record<number, number> } = {}): PostedDoc & { count: number } {
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写冲红原因');
    const { doc, lines, items, qtyLines } = this.reversalCheck(docId);
    const wantSerials = sel.serial_numbers && sel.serial_numbers.length ? new Set(sel.serial_numbers) : null;
    const wantQty = sel.quantities && Object.keys(sel.quantities).length ? sel.quantities : null;
    const fullDoc = !wantSerials && !wantQty;
    const pickedItems = items.filter((i) => !i.reversed_at && (fullDoc || wantSerials?.has(i.serial_number)));
    if (wantSerials) {
      const unknown = [...wantSerials].filter((sn) => !items.some((i) => i.serial_number === sn));
      if (unknown.length) throw new FlowError(400, `以下序列号不在该单据中：${unknown.join('、')}`);
    }
    const blocked = pickedItems.filter((i) => !i.eligible);
    if (blocked.length) throw new FlowError(409, `以下设备不能冲红：${blocked.map((b) => `${b.serial_number}（${b.reason}）`).join('、')}`);
    const pickedQty = qtyLines
      .map((q) => ({ ...q, take: fullDoc ? q.remaining : Number(wantQty?.[q.line_id] ?? 0) }))
      .filter((q) => q.take > 0);
    for (const q of pickedQty) if (q.take > q.remaining + 1e-9) throw new FlowError(400, `${q.product_name}最多还能冲红 ${q.remaining}`);
    if (pickedItems.length === 0 && pickedQty.length === 0) throw new FlowError(400, '没有可冲红的内容');

    const lineById = new Map(lines.map((l) => [l.id, l]));
    const revLines: LedgerLine[] = [];
    // 序列号：按原单据记下的“改动前”分组还原
    const groups = new Map<string, { line: any; from: Place | null; to: Place | null; out: string; outPlace: Place | null; sns: string[] }>();
    for (const it of pickedItems) {
      const move = this.db.prepare('SELECT * FROM stock_serial_moves WHERE serial_number = ? AND doc_no = ? ORDER BY id DESC LIMIT 1').get(it.serial_number, doc.doc_no) as any;
      const line = lineById.get(it.line_id);
      const wasIn = move && move.from_status === 'STOCK' && move.from_warehouse_id != null;
      const nowIn = move && move.to_status === 'STOCK' && move.to_warehouse_id != null;
      const from = nowIn ? { warehouse_id: move.to_warehouse_id, bin_id: move.to_bin_id ?? 0 } : null;
      const to = wasIn ? { warehouse_id: move.from_warehouse_id, bin_id: move.from_bin_id ?? 0 } : null;
      const out = move?.from_status && move.from_status !== 'STOCK' ? move.from_status : 'REVERSED';
      // 回到“不在库”状态时，位置也还原为原单据之前记下的位置
      const outPlace = !to && move?.from_warehouse_id != null ? { warehouse_id: move.from_warehouse_id, bin_id: move.from_bin_id ?? 0 } : null;
      const key = `${it.line_id}:${from?.warehouse_id}:${from?.bin_id}:${to?.warehouse_id}:${to?.bin_id}:${out}:${outPlace?.warehouse_id}:${outPlace?.bin_id}`;
      const g = groups.get(key) ?? { line, from, to, out, outPlace, sns: [] };
      g.sns.push(it.serial_number);
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      if (!g.from && !g.to) continue;
      revLines.push({ product_id: g.line.product_model_id, serial_numbers: g.sns, from: g.from, to: g.to, out_status: g.out, out_place: g.outPlace, contract_line_id: g.line.contract_line_id });
    }
    for (const q of pickedQty) {
      const l = lineById.get(q.line_id);
      // 数量行：原单据移入的位置 → 原单据移出的位置
      const origFrom = doc.direction === 'IN' ? null : { warehouse_id: l.warehouse_id, bin_id: l.bin_id ?? 0 };
      const origTo = doc.direction === 'OUT' ? null : doc.direction === 'IN' ? { warehouse_id: l.warehouse_id, bin_id: l.bin_id ?? 0 } : { warehouse_id: l.to_warehouse_id, bin_id: l.to_bin_id ?? 0 };
      revLines.push({ product_id: l.product_model_id, quantity: q.take, from: origTo, to: origFrom, contract_line_id: l.contract_line_id });
    }
    const posted = this.postStockDocument({
      prefix: 'RV',
      business_type: `${doc.business_type}_REVERSAL`,
      direction: doc.direction === 'IN' ? 'OUT' : doc.direction === 'OUT' ? 'IN' : 'MOVE',
      contract_id: doc.contract_id, contract_type: doc.contract_type, company_id: doc.company_id, company_name: doc.company_name,
      terminal_customer_id: doc.terminal_customer_id, terminal_customer_name: doc.terminal_customer_name,
      remarks: `冲红 ${doc.doc_no}：${reason}`, ref_type: doc.ref_type, ref_id: doc.ref_id,
      reversal_of_doc_id: doc.id, reversal_reason: reason, lines: revLines,
    });
    const stamp = new Date().toISOString();
    for (const it of pickedItems) this.db.prepare('UPDATE stock_document_line_items SET reversed_at = ? WHERE id = ?').run(stamp, it.item_id);
    for (const q of pickedQty) this.db.prepare('UPDATE stock_document_lines SET reversed_quantity = reversed_quantity + ? WHERE id = ?').run(q.take, q.line_id);
    this.db.prepare('UPDATE stock_documents SET reversed = 1 WHERE id = ?').run(doc.id);
    return { ...posted, count: pickedItems.length + pickedQty.reduce((s, q) => s + q.take, 0) };
  }
}
