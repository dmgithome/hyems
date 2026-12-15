// --------------------------------------------
// 仓储作业服务（S5）：仓库与库位、库存查看、产品库存设置、到货验收、预留、调拨、领用 / 退料 / 旧件、报废
// 写库存一律经 Ledger.postStockDocument；需要确认的单据经 ConfirmEngine。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  ARRIVAL_CHECK_ITEMS,
  BIN_MANAGEMENT_SETTING,
  ZONE_MANAGEMENT_SETTING,
  binManagementOffWarning,
  isSystemWarehouseType,
  issueStatusOf,
  pickReservationSerials,
  SCRAP_EDITABLE,
  shortageHint,
  stockAgeDays,
  transferStatusAfter,
  transferAutoReceives,
  validateBinMoveInput,
  validateInspectionResult,
  validateIssueInput,
  validateIssueReturn,
  validateReservation,
  validateScrapInput,
  validateStockSettings,
  validateTrackModeChange,
  validateTransferInput,
  validateTransferReceive,
  validateWarehouseDisable,
  validateWarehouseInput,
  zoneManagementEnabled,
  zoneManagementOffWarning,
  countsAvailableOf,
  type WarehouseType,
} from '../../shared/domain/inventory';
import { localDate } from '../../shared/domain/workCalendar';
import { actorCan, actorId, canViewAmounts, currentUser } from '../auth';
import type { ConfirmEngine } from '../confirm/engine';
import { emitEvent, FlowError, nowIso, userName } from '../flow/common';
import { allocateCode, registerCode } from '../codeGen';
import { applyContractWarrantyOnAcceptance } from '../warranty';
import { Ledger, type LedgerLine, type Place, type WarehouseRow } from './ledger';

export interface WarehouseDeps {
  /** 合同执行数量变化后重新判断自动环节 */
  recheck(type: 'PURCHASE' | 'SALES', id: number): void;
  logContract(type: 'PURCHASE' | 'SALES', id: number, description: string): void;
  logDevice(deviceId: number, description: string): void;
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
const parseIds = (s: string | null | undefined): number[] => {
  try {
    const v = s ? JSON.parse(s) : [];
    return Array.isArray(v) ? v.map(Number).filter((n) => n > 0) : [];
  } catch {
    return [];
  }
};

export class WarehouseService {
  confirm!: ConfirmEngine;

  constructor(public db: Database.Database, public ledger: Ledger, private deps: WarehouseDeps) {}

  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  private me() {
    const u = currentUser();
    if (!u) throw new FlowError(401, '请先登录');
    return u;
  }

  setting(key: string, fallback = ''): string {
    return ((this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as any)?.value as string) ?? fallback;
  }

  arrivalInspectionOn(): boolean {
    return this.setting('arrival_inspection', '0') === '1';
  }

  setArrivalInspection(on: boolean) {
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('arrival_inspection', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(on ? '1' : '0', actorId(), nowIso());
    return { enabled: on };
  }

  /** 记在库位上的库存件数（在库设备 + 数量余额，库位 ≠ 0） */
  private stockInBins(): number {
    return Number((this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM devices WHERE status_id = 'STOCK' AND COALESCE(bin_id, 0) > 0)
        + (SELECT COALESCE(SUM(quantity), 0) FROM stock_balances WHERE bin_id > 0) AS c
    `).get() as any).c);
  }

  /** 库位管理开关（默认不启用）；stock_in_bins：已记在库位上的库存件数（关闭时提示用） */
  binManagementSetting() {
    const enabled = this.ledger.binsEnabled();
    const stockInBins = this.stockInBins();
    return { enabled, stock_in_bins: stockInBins, warning: enabled ? binManagementOffWarning(stockInBins) : null };
  }

  /** 开关库位管理：关闭时库位上的库存照常可用（按仓库合计），只是不再显示库位；返回提示 */
  setBinManagement(on: boolean) {
    const stockInBins = this.stockInBins();
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(BIN_MANAGEMENT_SETTING, on ? '1' : '0', actorId(), nowIso());
    return { enabled: on, stock_in_bins: stockInBins, warning: on ? null : binManagementOffWarning(stockInBins) };
  }

  /** 记在系统功能区（待检 / 不合格 / 维修 / 在途）上的库存件数 */
  private stockInZones(): number {
    return Number((this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM devices d JOIN warehouses w ON w.id = d.warehouse_id WHERE d.status_id = 'STOCK' AND w.counts_available = 0)
        + (SELECT COALESCE(SUM(sb.quantity), 0) FROM stock_balances sb JOIN warehouses w ON w.id = sb.warehouse_id WHERE w.counts_available = 0) AS c
    `).get() as any).c);
  }

  zoneManagementOn(): boolean {
    return zoneManagementEnabled(this.setting(ZONE_MANAGEMENT_SETTING, '0'));
  }

  /** 功能区管理开关（默认不启用：仓库与库存视图聚焦常规仓和现场备件仓） */
  zoneManagementSetting() {
    const enabled = this.zoneManagementOn();
    const stockInZones = this.stockInZones();
    return { enabled, stock_in_zones: stockInZones, warning: enabled ? zoneManagementOffWarning(stockInZones) : null };
  }

  /** 开关功能区管理：关闭时不删除底层系统仓记录，不影响在途调拨/退货/维修平账 */
  setZoneManagement(on: boolean) {
    const stockInZones = this.stockInZones();
    this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(ZONE_MANAGEMENT_SETTING, on ? '1' : '0', actorId(), nowIso());
    return { enabled: on, stock_in_zones: stockInZones, warning: on ? null : zoneManagementOffWarning(stockInZones) };
  }

  /** 有某权限的在职用户 */
  usersWithPermission(permission: string): number[] {
    return (this.db.prepare(`
      SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE u.status = 'ACTIVE' AND (ur.role_code = 'ADMIN' OR rp.permission_code = ?)
      ORDER BY u.id
    `).all(permission) as any[]).map((r) => r.id);
  }

  usersOfRole(role: string): number[] {
    return (this.db.prepare(`SELECT ur.user_id FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_code = ? AND u.status = 'ACTIVE' ORDER BY ur.user_id`).all(role) as any[]).map((r) => r.user_id);
  }

  // ==========================================================
  // 仓库与库位
  // ==========================================================
  private warehouseView(w: WarehouseRow) {
    const managers = this.ledger.managerIds(w.id);
    const stock = this.warehouseStock(w.id);
    const terminal = w.terminal_customer_id ? (this.db.prepare('SELECT name FROM companies WHERE id = ?').get(w.terminal_customer_id) as any)?.name ?? null : null;
    return {
      ...w,
      counts_available: Boolean(w.counts_available),
      manager_ids: managers,
      manager_names: managers.map((id) => userName(this.db, id)),
      terminal_customer_name: terminal,
      bin_count: Number((this.db.prepare(`SELECT COUNT(*) AS c FROM warehouse_bins WHERE warehouse_id = ? AND status = 'ACTIVE'`).get(w.id) as any).c),
      stock_quantity: stock,
      system: isSystemWarehouseType(w.type),
    };
  }

  private warehouseStock(warehouseId: number): number {
    const serial = Number((this.db.prepare(`SELECT COUNT(*) AS c FROM devices WHERE warehouse_id = ? AND status_id = 'STOCK'`).get(warehouseId) as any).c);
    const qty = Number((this.db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_balances WHERE warehouse_id = ?`).get(warehouseId) as any).q);
    return serial + qty;
  }

  listWarehouses(opts: { includeDisabled?: boolean } = {}) {
    const rows = this.db.prepare(`SELECT * FROM warehouses ${opts.includeDisabled ? '' : "WHERE status = 'ACTIVE'"} ORDER BY CASE type WHEN 'HQ' THEN 0 WHEN 'SITE_SPARE' THEN 1 ELSE 2 END, id`).all() as WarehouseRow[];
    return rows.map((w) => this.warehouseView(w));
  }

  getWarehouse(id: number) {
    const w = this.ledger.requireWarehouse(id);
    const bins = this.db.prepare('SELECT * FROM warehouse_bins WHERE warehouse_id = ? ORDER BY code').all(id);
    return { ...this.warehouseView(w), bins };
  }

  private saveManagers(warehouseId: number, ids: unknown) {
    if (!Array.isArray(ids)) return;
    const active = new Set((this.db.prepare(`SELECT id FROM users WHERE status = 'ACTIVE'`).all() as any[]).map((u) => u.id));
    const list = Array.from(new Set(ids.map(Number))).filter((id) => id > 0);
    const bad = list.filter((id) => !active.has(id));
    if (bad.length) throw new FlowError(400, '负责人中有已停用或不存在的用户');
    this.db.prepare('DELETE FROM warehouse_managers WHERE warehouse_id = ?').run(warehouseId);
    const ins = this.db.prepare('INSERT INTO warehouse_managers (warehouse_id, user_id) VALUES (?, ?)');
    list.forEach((id) => ins.run(warehouseId, id));
  }

  createWarehouse(input: any) {
    const v = validateWarehouseInput(input, { creating: true });
    if (v.length) throw new FlowError(400, v[0].message, v);
    const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
    if (rawCode && this.db.prepare('SELECT 1 FROM warehouses WHERE code = ?').get(rawCode)) {
      throw new FlowError(409, `仓库编码 ${rawCode} 已存在`);
    }
    if (input.type === 'SITE_SPARE') {
      const t = this.db.prepare(`SELECT id FROM companies WHERE id = ?`).get(Number(input.terminal_customer_id));
      if (!t) throw new FlowError(400, '所属终端客户不存在');
    }
    const id = this.tx(() => {
      const code = rawCode || allocateCode(this.db, 'WAREHOUSE', input.type);
      if (rawCode) registerCode(this.db, code, 'WAREHOUSE');
      const newId = Number(this.db.prepare(`
        INSERT INTO warehouses (code, name, type, counts_available, terminal_customer_id, address, status) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')
      `).run(code, String(input.name).trim(), input.type, countsAvailableOf(input.type as WarehouseType) ? 1 : 0, input.type === 'SITE_SPARE' ? Number(input.terminal_customer_id) : null, input.address ?? null).lastInsertRowid);
      this.saveManagers(newId, input.manager_ids ?? []);
      return newId;
    });
    return this.getWarehouse(id);
  }

  updateWarehouse(id: number, input: any) {
    const w = this.ledger.requireWarehouse(id);
    const v = validateWarehouseInput(input, { creating: false });
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (input.status === 'DISABLED' && w.status !== 'DISABLED') {
      const openDocs = Number((this.db.prepare(`
        SELECT (SELECT COUNT(*) FROM transfer_orders WHERE status IN ('DRAFT', 'IN_TRANSIT', 'PARTIAL') AND (from_warehouse_id = ? OR to_warehouse_id = ?))
          + (SELECT COUNT(*) FROM stocktakes WHERE status NOT IN ('DONE', 'VOID') AND EXISTS (SELECT 1 FROM json_each(json_extract(scope_json, '$.warehouse_ids')) WHERE value = ?)) AS c
      `).get(id, id, id) as any).c);
      const dv = validateWarehouseDisable(w, { stock: this.warehouseStock(id), openDocs });
      if (dv.length) throw new FlowError(409, dv[0].message, dv);
    }
    if (input.status !== undefined && !['ACTIVE', 'DISABLED'].includes(input.status)) throw new FlowError(400, '状态不合法');
    this.tx(() => {
      this.db.prepare(`UPDATE warehouses SET name = COALESCE(?, name), address = ?, status = COALESCE(?, status), terminal_customer_id = CASE WHEN type = 'SITE_SPARE' THEN COALESCE(?, terminal_customer_id) ELSE NULL END WHERE id = ?`)
        .run(input.name ? String(input.name).trim() : null, input.address !== undefined ? input.address : w.address, input.status ?? null, num(input.terminal_customer_id), id);
      if (input.manager_ids !== undefined) this.saveManagers(id, input.manager_ids);
      // 仓库改名：在库设备的位置文本同步
      if (input.name && String(input.name).trim() !== w.name) {
        const devices = this.db.prepare(`SELECT id, bin_id FROM devices WHERE warehouse_id = ? AND status_id = 'STOCK'`).all(id) as any[];
        const upd = this.db.prepare('UPDATE devices SET location = ? WHERE id = ?');
        devices.forEach((d) => upd.run([String(input.name).trim(), this.ledger.binCode(d.bin_id)].filter(Boolean).join(' / '), d.id));
      }
    });
    return this.getWarehouse(id);
  }

  addBin(warehouseId: number, input: { code?: unknown; remark?: unknown }) {
    const w = this.ledger.requireWarehouse(warehouseId);
    if (w.type === 'IN_TRANSIT') throw new FlowError(400, '在途仓不设库位');
    const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
    if (rawCode && this.db.prepare('SELECT 1 FROM warehouse_bins WHERE warehouse_id = ? AND code = ?').get(warehouseId, rawCode)) {
      throw new FlowError(409, `库位 ${rawCode} 已存在`);
    }
    this.tx(() => {
      const code = rawCode || allocateCode(this.db, 'WAREHOUSE_BIN');
      if (rawCode) registerCode(this.db, code, 'WAREHOUSE_BIN');
      this.db.prepare('INSERT INTO warehouse_bins (warehouse_id, code, remark) VALUES (?, ?, ?)').run(warehouseId, code, input.remark ?? null);
    });
    return this.getWarehouse(warehouseId);
  }

  updateBin(warehouseId: number, binId: number, input: { remark?: unknown; status?: unknown }) {
    const bin = this.db.prepare('SELECT * FROM warehouse_bins WHERE id = ? AND warehouse_id = ?').get(binId, warehouseId) as any;
    if (!bin) throw new FlowError(404, '库位不存在');
    if (input.status === 'DISABLED') {
      const used = Number((this.db.prepare(`SELECT (SELECT COUNT(*) FROM devices WHERE bin_id = ? AND status_id = 'STOCK') + (SELECT COALESCE(SUM(quantity), 0) FROM stock_balances WHERE bin_id = ?) AS c`).get(binId, binId) as any).c);
      if (used > 0) throw new FlowError(409, `库位 ${bin.code} 还有库存，不能停用`);
    }
    this.db.prepare('UPDATE warehouse_bins SET remark = COALESCE(?, remark), status = COALESCE(?, status) WHERE id = ?').run(input.remark ?? null, input.status ?? null, binId);
    return this.getWarehouse(warehouseId);
  }

  /** 库位码打印数据：二维码内容 EMS-BIN:{仓库编码}:{库位编码} */
  binLabels(warehouseId: number) {
    const w = this.ledger.requireWarehouse(warehouseId);
    const bins = this.db.prepare(`SELECT * FROM warehouse_bins WHERE warehouse_id = ? AND status = 'ACTIVE' ORDER BY code`).all(warehouseId) as any[];
    return { warehouse: { id: w.id, code: w.code, name: w.name }, labels: bins.map((b) => ({ bin_id: b.id, code: b.code, text: `EMS-BIN:${w.code}:${b.code}`, title: `${w.name} / ${b.code}` })) };
  }

  /** 解析库位码 */
  resolveBinCode(text: string): { warehouse_id: number; bin_id: number; warehouse_name: string; bin_code: string } | null {
    const m = /^EMS-BIN:([^:]+):(.+)$/.exec(String(text).trim());
    if (!m) return null;
    const row = this.db.prepare(`SELECT w.id AS warehouse_id, w.name AS warehouse_name, b.id AS bin_id, b.code AS bin_code FROM warehouses w JOIN warehouse_bins b ON b.warehouse_id = w.id WHERE w.code = ? AND b.code = ?`).get(m[1], m[2]) as any;
    return row ?? null;
  }

  // ==========================================================
  // 库存查看
  // ==========================================================
  /** 需求 3.1：按产品、仓库；金额按金额权限 */
  stockSummary(filter: { product_id?: number | null; warehouse_id?: number | null; q?: string | null }) {
    const user = currentUser();
    const showAmount = user ? canViewAmounts(user) : false;
    const warehouses = new Map((this.db.prepare('SELECT * FROM warehouses').all() as WarehouseRow[]).map((w) => [w.id, w]));
    const cells = new Map<string, { product_id: number; warehouse_id: number; on_hand: number; reserved: number }>();
    const cell = (p: number, w: number) => {
      const k = `${p}:${w}`;
      if (!cells.has(k)) cells.set(k, { product_id: p, warehouse_id: w, on_hand: 0, reserved: 0 });
      return cells.get(k)!;
    };
    for (const r of this.db.prepare(`SELECT product_model_id AS p, warehouse_id AS w, COUNT(*) AS n FROM devices WHERE status_id = 'STOCK' AND warehouse_id IS NOT NULL GROUP BY product_model_id, warehouse_id`).all() as any[]) cell(r.p, r.w).on_hand += Number(r.n);
    for (const r of this.db.prepare(`SELECT product_id AS p, warehouse_id AS w, SUM(quantity) AS n FROM stock_balances GROUP BY product_id, warehouse_id HAVING SUM(quantity) <> 0`).all() as any[]) cell(r.p, r.w).on_hand += Number(r.n);
    for (const r of this.db.prepare(`
      SELECT d.product_model_id AS p, d.warehouse_id AS w, COUNT(*) AS n FROM stock_reservations s JOIN devices d ON d.serial_number = s.serial_number
      WHERE s.status = 'ACTIVE' AND d.status_id = 'STOCK' GROUP BY d.product_model_id, d.warehouse_id
    `).all() as any[]) cell(r.p, r.w).reserved += Number(r.n);
    for (const r of this.db.prepare(`SELECT product_id AS p, warehouse_id AS w, SUM(quantity) AS n FROM stock_reservations WHERE status = 'ACTIVE' AND serial_number IS NULL GROUP BY product_id, warehouse_id`).all() as any[]) cell(r.p, r.w).reserved += Number(r.n);
    const onWay = new Map((this.db.prepare(`
      SELECT l.product_model_id AS p, SUM(MAX(0, COALESCE(l.quantity, 0) - COALESCE(l.delivered_quantity, 0))) AS n
      FROM purchase_contract_lines l JOIN purchase_contracts c ON c.id = l.contract_id
      LEFT JOIN contract_flows f ON f.contract_type = 'PURCHASE' AND f.contract_id = c.id
      WHERE COALESCE(c.audit_status, 'DRAFT') = 'APPROVED' AND COALESCE(f.status, 'RUNNING') NOT IN ('TERMINATED', 'CANCELLED')
      GROUP BY l.product_model_id
    `).all() as any[]).map((r) => [r.p as number, Number(r.n)]));
    const productIds = new Set<number>([...Array.from(cells.values()).map((c) => c.product_id), ...onWay.keys()]);
    if (filter.product_id) [...productIds].forEach((id) => id !== filter.product_id && productIds.delete(id));
    const products = productIds.size
      ? (this.db.prepare(`SELECT * FROM products WHERE id IN (${[...productIds].map(() => '?').join(',')})`).all(...productIds) as any[])
      : [];
    const q = (filter.q || '').trim().toLowerCase();
    const out = products
      .filter((p) => !q || String(p.model_name || '').toLowerCase().includes(q) || String(p.model_code || '').toLowerCase().includes(q))
      .map((p) => {
        const rows = Array.from(cells.values())
          .filter((c) => c.product_id === p.id && (!filter.warehouse_id || c.warehouse_id === filter.warehouse_id))
          .map((c) => {
            const w = warehouses.get(c.warehouse_id);
            const usable = Boolean(w?.counts_available);
            return {
              warehouse_id: c.warehouse_id, warehouse_name: w?.name ?? `仓库#${c.warehouse_id}`, warehouse_type: w?.type ?? 'HQ', counts_available: usable,
              on_hand: c.on_hand, reserved: c.reserved, available: usable ? Math.max(0, c.on_hand - c.reserved) : 0,
            };
          })
          .sort((a, b) => Number(b.counts_available) - Number(a.counts_available) || a.warehouse_id - b.warehouse_id);
        const sumType = (type: WarehouseType) => rows.filter((r) => r.warehouse_type === type).reduce((s, r) => s + r.on_hand, 0);
        const usableRows = rows.filter((r) => r.counts_available);
        const onHand = usableRows.reduce((s, r) => s + r.on_hand, 0);
        const reserved = usableRows.reduce((s, r) => s + r.reserved, 0);
        const safety = p.safety_qty != null ? Number(p.safety_qty) : null;
        return {
          product_id: p.id, model_name: p.model_name, model_code: p.model_code, track_mode: p.track_mode || 'SERIAL', unit: p.unit ?? null,
          on_hand: onHand, reserved, available: Math.max(0, onHand - reserved),
          inspecting: sumType('INSPECTION'), nonconforming: sumType('NONCONFORMING'), in_repair: sumType('REPAIR'), in_transit: sumType('IN_TRANSIT'),
          purchase_on_way: onWay.get(p.id) ?? 0,
          safety_qty: safety, max_qty: p.max_qty != null ? Number(p.max_qty) : null,
          below_safety: safety != null && safety > 0 && onHand < safety,
          above_max: p.max_qty != null && Number(p.max_qty) > 0 && onHand > Number(p.max_qty),
          amount: showAmount ? Math.round((onHand + sumType('INSPECTION') + sumType('NONCONFORMING') + sumType('REPAIR') + sumType('IN_TRANSIT')) * Number(p.standard_price || 0) * 100) / 100 : null,
          warehouses: rows,
        };
      })
      .filter((r) => !filter.warehouse_id || r.warehouses.length > 0)
      .sort((a, b) => Number(b.below_safety) - Number(a.below_safety) || String(a.model_name).localeCompare(String(b.model_name)));
    return { products: out, amount_visible: showAmount };
  }

  /** 需求 3.2：序列号明细 */
  stockSerials(filter: { product_id?: number | null; warehouse_id?: number | null }) {
    const where = [`d.status_id = 'STOCK'`, 'd.warehouse_id IS NOT NULL'];
    const params: any[] = [];
    if (filter.product_id) {
      where.push('d.product_model_id = ?');
      params.push(filter.product_id);
    }
    if (filter.warehouse_id) {
      where.push('d.warehouse_id = ?');
      params.push(filter.warehouse_id);
    }
    const today = localDate(Date.now());
    const binsOn = this.ledger.binsEnabled();
    return (this.db.prepare(`
      SELECT d.id, d.serial_number, d.product_model_id, d.model_name, d.warehouse_id, w.name AS warehouse_name, w.type AS warehouse_type, d.bin_id, b.code AS bin_code,
        d.inbound_at, d.source, r.contract_id AS reserved_contract_id, c.contract_no AS reserved_contract_no, r.id AS reservation_id
      FROM devices d
      LEFT JOIN warehouses w ON w.id = d.warehouse_id
      LEFT JOIN warehouse_bins b ON b.id = d.bin_id
      LEFT JOIN stock_reservations r ON r.serial_number = d.serial_number AND r.status = 'ACTIVE'
      LEFT JOIN sales_contracts c ON c.id = r.contract_id
      WHERE ${where.join(' AND ')}
      ORDER BY d.inbound_at, d.serial_number
    `).all(...params) as any[]).map((d) => ({ ...d, bin_code: binsOn ? d.bin_code : null, age_days: stockAgeDays(d.inbound_at, today) }));
  }

  /** 产品库存设置：管理方式、单位、安全 / 最高库存 */
  updateStockSettings(productId: number, input: { track_mode?: unknown; unit?: unknown; safety_qty?: unknown; max_qty?: unknown }) {
    const p = this.ledger.product(productId);
    const hasStock = Boolean(
      this.db.prepare('SELECT 1 FROM devices WHERE product_model_id = ? LIMIT 1').get(productId) ||
      this.db.prepare('SELECT 1 FROM stock_balances WHERE product_id = ? AND quantity <> 0 LIMIT 1').get(productId) ||
      this.db.prepare('SELECT 1 FROM stock_document_lines WHERE product_model_id = ? LIMIT 1').get(productId)
    );
    const v = [...validateTrackModeChange(p, input.track_mode, hasStock), ...validateStockSettings(input)];
    if (v.length) throw new FlowError(v[0].field === 'track_mode' && hasStock ? 409 : 400, v[0].message, v);
    this.db.prepare('UPDATE products SET track_mode = COALESCE(?, track_mode), unit = ?, safety_qty = ?, max_qty = ? WHERE id = ?').run(
      input.track_mode ?? null, input.unit !== undefined ? (String(input.unit || '').trim() || null) : p.unit ?? null,
      input.safety_qty !== undefined ? num(input.safety_qty) : p.safety_qty ?? null, input.max_qty !== undefined ? num(input.max_qty) : p.max_qty ?? null, productId
    );
    return this.ledger.product(productId);
  }

  // ==========================================================
  // 到货验收
  // ==========================================================
  /** 开关开启时采购入库调用：为每台 / 每批生成待检记录 */
  createInspectionLines(arrivalDocId: number, contractId: number, contractLineId: number, productId: number, input: { serials?: string[]; quantity?: number; intendedWarehouseId: number }) {
    const ins = this.db.prepare(`
      INSERT INTO inspection_lines (arrival_doc_id, contract_id, contract_line_id, product_id, serial_number, quantity, intended_warehouse_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    if (input.serials?.length) input.serials.forEach((sn) => ins.run(arrivalDocId, contractId, contractLineId, productId, sn, 1, input.intendedWarehouseId, nowIso()));
    else ins.run(arrivalDocId, contractId, contractLineId, productId, null, Number(input.quantity), input.intendedWarehouseId, nowIso());
  }

  /** 采购合同仍在待检或不合格（未处置）的数量（S2 全部入库判定） */
  uninspectedQuantity(contractId: number): number {
    return Number((this.db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM inspection_lines WHERE contract_id = ? AND (result IS NULL OR result = 'FAIL')`).get(contractId) as any).q);
  }

  listInspections(filter: { status?: string | null }) {
    const status = String(filter.status || 'PENDING').toUpperCase();
    const where = status === 'PENDING' ? 'i.result IS NULL' : status === 'FAIL' ? `i.result = 'FAIL'` : '1 = 1';
    const today = localDate(Date.now());
    return (this.db.prepare(`
      SELECT i.*, p.model_name, p.model_code, p.material_attribute, p.track_mode, c.contract_no, c.supplier_name, s.doc_no AS arrival_doc_no,
        w.name AS intended_warehouse_name, tw.name AS target_warehouse_name
      FROM inspection_lines i
      JOIN products p ON p.id = i.product_id
      LEFT JOIN purchase_contracts c ON c.id = i.contract_id
      LEFT JOIN stock_documents s ON s.id = i.arrival_doc_id
      LEFT JOIN warehouses w ON w.id = i.intended_warehouse_id
      LEFT JOIN warehouses tw ON tw.id = i.target_warehouse_id
      WHERE ${where} AND COALESCE(i.result, '') <> 'REVERSED'
      ORDER BY i.id DESC LIMIT 500
    `).all() as any[]).map((r) => ({
      ...r,
      checks: (() => { try { return r.checks_json ? JSON.parse(r.checks_json) : null; } catch { return null; } })(),
      waiting_days: stockAgeDays(r.created_at, today),
      confirm: r.disposal === 'CONCESSION' ? this.confirm.view('CONCESSION', r.id) : null,
    }));
  }

  /** 验收结论：逐台或按数量（数量物料可拆分：部分合格、部分不合格） */
  recordInspection(arrivalDocId: number, results: Array<{ line_id: number; result: string; quantity?: number; checks?: Record<string, boolean>; reason?: string; target_warehouse_id?: number; target_bin_id?: number; photo_attachment_ids?: number[] }>) {
    if (!Array.isArray(results) || results.length === 0) throw new FlowError(400, '请填写验收结论');
    const inspection = this.ledger.systemWarehouse('INSPECTION');
    const ng = this.ledger.systemWarehouse('NONCONFORMING');
    const docs: string[] = [];
    this.tx(() => {
      for (const r of results) {
        const line = this.db.prepare('SELECT * FROM inspection_lines WHERE id = ? AND arrival_doc_id = ?').get(Number(r.line_id), arrivalDocId) as any;
        if (!line) throw new FlowError(404, '待检记录不存在');
        if (line.result) throw new FlowError(409, `${line.serial_number || '该批'}已验收`);
        const product = this.ledger.product(line.product_id);
        const target = num(r.target_warehouse_id) ?? (r.result === 'PASS' ? line.intended_warehouse_id : null);
        const v = validateInspectionResult({ result: r.result, is_finished: (product.material_attribute || 'FINISHED') === 'FINISHED' && product.track_mode === 'SERIAL', checks: r.checks ?? null, reason: r.reason, target_warehouse_id: target });
        if (v.length) throw new FlowError(400, `${line.serial_number || product.model_name}：${v[0].message}`, v);
        let qty = Number(line.quantity);
        if (!line.serial_number && r.quantity != null) {
          qty = Number(r.quantity);
          if (!(qty > 0) || qty > Number(line.quantity)) throw new FlowError(400, `${product.model_name}：验收数量需在 1～${line.quantity} 之间`);
          if (qty < Number(line.quantity)) {
            // 拆分：剩余数量仍待检
            this.db.prepare(`INSERT INTO inspection_lines (arrival_doc_id, contract_id, contract_line_id, product_id, serial_number, quantity, intended_warehouse_id, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`)
              .run(line.arrival_doc_id, line.contract_id, line.contract_line_id, line.product_id, Number(line.quantity) - qty, line.intended_warehouse_id, line.created_at);
            this.db.prepare('UPDATE inspection_lines SET quantity = ? WHERE id = ?').run(qty, line.id);
          }
        }
        let toPlace: Place;
        if (r.result === 'PASS') {
          const w = this.ledger.requireWarehouse(target, '目标仓库');
          if (!w.counts_available) throw new FlowError(400, '合格品须放入总仓或现场备件仓');
          toPlace = { warehouse_id: w.id, bin_id: this.ledger.requireBin(w.id, num(r.target_bin_id)) };
        } else toPlace = { warehouse_id: ng.id, bin_id: 0 };
        const posted = this.ledger.postStockDocument({
          prefix: r.result === 'PASS' ? 'IP' : 'IF', business_type: r.result === 'PASS' ? 'INSPECT_PASS' : 'INSPECT_FAIL', direction: 'MOVE',
          contract_id: line.contract_id, contract_type: 'PURCHASE', ref_type: 'INSPECTION', ref_id: line.id,
          remarks: r.result === 'PASS' ? '验收合格' : `验收不合格：${r.reason}`,
          lines: [{ product_id: line.product_id, serial_numbers: line.serial_number ? [line.serial_number] : undefined, quantity: line.serial_number ? undefined : qty, from: { warehouse_id: inspection.id, bin_id: 0 }, to: toPlace, contract_line_id: line.contract_line_id }],
        });
        docs.push(posted.doc_no);
        this.db.prepare(`UPDATE inspection_lines SET result = ?, checks_json = ?, reason = ?, photo_attachment_ids = ?, target_warehouse_id = ?, target_bin_id = ?, inspector_id = ?, inspected_at = ?, disposal_doc_id = ? WHERE id = ?`)
          .run(r.result, r.checks ? JSON.stringify(r.checks) : null, r.reason ?? null, r.photo_attachment_ids ? JSON.stringify(r.photo_attachment_ids) : null,
            r.result === 'PASS' ? toPlace.warehouse_id : null, r.result === 'PASS' ? toPlace.bin_id ?? 0 : null, actorId(), nowIso(), posted.id, line.id);
        this.deps.logContract('PURCHASE', line.contract_id, `到货验收${r.result === 'PASS' ? '合格' : '不合格'}：${line.serial_number || `${product.model_name} × ${qty}`}（${posted.doc_no}）`);
        if (r.result === 'PASS' && line.contract_id) {
          applyContractWarrantyOnAcceptance(this.db, 'PURCHASE', Number(line.contract_id), localDate(Date.now()));
        }
      }
    });
    const contractIds = new Set((this.db.prepare('SELECT DISTINCT contract_id FROM inspection_lines WHERE arrival_doc_id = ?').all(arrivalDocId) as any[]).map((r) => r.contract_id));
    contractIds.forEach((id) => this.deps.recheck('PURCHASE', id));
    return { success: true, doc_nos: docs };
  }

  private failedLine(lineId: number) {
    const line = this.db.prepare('SELECT * FROM inspection_lines WHERE id = ?').get(lineId) as any;
    if (!line) throw new FlowError(404, '验收记录不存在');
    if (line.result !== 'FAIL') throw new FlowError(409, '只有验收不合格、尚未处理的可以退回供应商或让步接收');
    if (line.disposal === 'CONCESSION') throw new FlowError(409, '让步接收确认中');
    return line;
  }

  /** 不合格退回供应商：出库，减少合同已入库数量 */
  returnToSupplier(lineId: number, reason: string) {
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写退回原因');
    const line = this.failedLine(lineId);
    const ng = this.ledger.systemWarehouse('NONCONFORMING');
    const contract = this.db.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(line.contract_id) as any;
    let docNo = '';
    this.tx(() => {
      const posted = this.ledger.postStockDocument({
        prefix: 'RS', business_type: 'RETURN_SUPPLIER', direction: 'OUT', contract_id: line.contract_id, contract_type: 'PURCHASE',
        company_id: contract?.supplier_id ?? null, company_name: contract?.supplier_name ?? null, ref_type: 'INSPECTION', ref_id: line.id, remarks: `退回供应商：${reason}`,
        lines: [{ product_id: line.product_id, serial_numbers: line.serial_number ? [line.serial_number] : undefined, quantity: line.serial_number ? undefined : Number(line.quantity), from: { warehouse_id: ng.id, bin_id: 0 }, to: null, out_status: 'RETURNED', contract_line_id: line.contract_line_id }],
      });
      docNo = posted.doc_no;
      this.db.prepare('UPDATE purchase_contract_lines SET delivered_quantity = MAX(0, COALESCE(delivered_quantity, 0) - ?) WHERE id = ?').run(Number(line.quantity), line.contract_line_id);
      if (line.serial_number) this.db.prepare('UPDATE devices SET purchase_contract_id = NULL WHERE serial_number = ?').run(line.serial_number);
      this.db.prepare(`UPDATE inspection_lines SET result = 'RETURNED', disposal = 'RETURN_SUPPLIER', disposal_doc_id = ?, disposal_at = ? WHERE id = ?`).run(posted.id, nowIso(), line.id);
      this.deps.logContract('PURCHASE', line.contract_id, `不合格退回供应商：${line.serial_number || `数量 ${line.quantity}`}（${posted.doc_no}）：${reason}`);
    });
    this.deps.recheck('PURCHASE', line.contract_id);
    return { success: true, doc_no: docNo };
  }

  /** 让步接收：经确认环节，同意后移入目标仓库 */
  requestConcession(lineId: number, input: { reason?: string; target_warehouse_id?: number; target_bin_id?: number }) {
    if (!input.reason || !String(input.reason).trim()) throw new FlowError(400, '请填写让步接收理由');
    const line = this.failedLine(lineId);
    const w = this.ledger.requireWarehouse(num(input.target_warehouse_id) ?? line.intended_warehouse_id, '目标仓库');
    if (!w.counts_available) throw new FlowError(400, '让步接收后须放入总仓或现场备件仓');
    const bin = this.ledger.requireBin(w.id, num(input.target_bin_id));
    const product = this.ledger.product(line.product_id);
    this.tx(() => {
      this.db.prepare(`UPDATE inspection_lines SET disposal = 'CONCESSION', target_warehouse_id = ?, target_bin_id = ?, reason = reason || '；让步理由：' || ? WHERE id = ?`).run(w.id, bin, String(input.reason).trim(), line.id);
      this.confirm.start('CONCESSION', line.id, {
        submitterId: this.me().id, amount: Number(line.quantity) * Number(product.standard_price || 0), warehouseId: w.id,
        bizNo: line.serial_number || `验收#${line.id}`, title: `让步接收：${product.model_name}${line.serial_number ? ` ${line.serial_number}` : ` × ${line.quantity}`}`,
      });
    });
    return { success: true, confirm: this.confirm.view('CONCESSION', line.id) };
  }

  /** 确认环节回调：让步接收同意 → 不合格区移入目标仓库 */
  concessionApproved(lineId: number) {
    const line = this.db.prepare('SELECT * FROM inspection_lines WHERE id = ?').get(lineId) as any;
    const ng = this.ledger.systemWarehouse('NONCONFORMING');
    const posted = this.ledger.postStockDocument({
      prefix: 'CI', business_type: 'CONCESSION_IN', direction: 'MOVE', contract_id: line.contract_id, contract_type: 'PURCHASE', ref_type: 'INSPECTION', ref_id: line.id, remarks: '让步接收',
      lines: [{ product_id: line.product_id, serial_numbers: line.serial_number ? [line.serial_number] : undefined, quantity: line.serial_number ? undefined : Number(line.quantity), from: { warehouse_id: ng.id, bin_id: 0 }, to: { warehouse_id: line.target_warehouse_id, bin_id: line.target_bin_id ?? 0 }, contract_line_id: line.contract_line_id }],
    });
    this.db.prepare(`UPDATE inspection_lines SET result = 'CONCESSION', disposal_doc_id = ?, disposal_at = ? WHERE id = ?`).run(posted.id, nowIso(), line.id);
    this.deps.logContract('PURCHASE', line.contract_id, `让步接收：${line.serial_number || `数量 ${line.quantity}`}（${posted.doc_no}）`);
    this.afterCommit(() => this.deps.recheck('PURCHASE', line.contract_id));
  }

  concessionClosed(lineId: number) {
    this.db.prepare(`UPDATE inspection_lines SET disposal = NULL WHERE id = ? AND result = 'FAIL'`).run(lineId);
  }

  /** 事务提交后要做的事（重新判断自动环节需在事务外读事实） */
  private pendingAfter: Array<() => void> = [];
  afterCommit(fn: () => void) {
    this.pendingAfter.push(fn);
  }
  flushAfterCommit() {
    const list = this.pendingAfter.splice(0);
    list.forEach((fn) => fn());
  }
  discardAfterCommit() {
    this.pendingAfter.length = 0;
  }

  // ==========================================================
  // 预留
  // ==========================================================
  private salesContract(contractId: number) {
    const c = this.db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(contractId) as any;
    if (!c) throw new FlowError(404, '销售合同不存在');
    return c;
  }

  /** 合同负责人或有出库权限的人可操作预留 */
  private assertCanReserve(c: any) {
    const me = this.me();
    if (actorCan('stock.outbound') || me.id === (c.owner_id ?? c.created_by_id) || me.id === 0) return;
    throw new FlowError(403, '只有合同负责人或库管可以预留');
  }

  reservationsView(contractId: number) {
    const c = this.salesContract(contractId);
    const lines = this.db.prepare(`SELECT l.*, p.model_name, p.model_code, p.track_mode FROM sales_contract_lines l LEFT JOIN products p ON p.id = l.product_model_id WHERE l.contract_id = ? ORDER BY l.id`).all(contractId) as any[];
    const reservations = this.db.prepare(`
      SELECT r.*, w.name AS warehouse_name FROM stock_reservations r LEFT JOIN warehouses w ON w.id = r.warehouse_id WHERE r.contract_id = ? ORDER BY r.id DESC
    `).all(contractId) as any[];
    const onWay = this.stockSummary({}).products;
    return {
      contract: { id: c.id, contract_no: c.contract_no, audit_status: c.audit_status, owner_id: c.owner_id ?? c.created_by_id },
      lines: lines.map((l) => {
        const active = reservations.filter((r) => r.contract_line_id === l.id && r.status === 'ACTIVE');
        const reserved = active.reduce((s, r) => s + Number(r.quantity), 0);
        const remaining = Math.max(0, Number(l.quantity || 0) - Number(l.shipped_quantity || 0));
        const summary = onWay.find((p) => p.product_id === l.product_model_id);
        const available = summary?.available ?? 0;
        return {
          id: l.id, product_model_id: l.product_model_id, product_name: l.model_name ?? l.product_name, track_mode: l.track_mode || 'SERIAL',
          quantity: Number(l.quantity || 0), shipped: Number(l.shipped_quantity || 0), reserved, need: Math.max(0, remaining - reserved),
          available, purchase_on_way: summary?.purchase_on_way ?? 0,
          shortage: shortageHint(Math.max(0, remaining - reserved), available, summary?.purchase_on_way ?? 0),
          warehouses: (summary?.warehouses ?? []).filter((w) => w.counts_available),
        };
      }),
      reservations,
    };
  }

  createReservation(contractId: number, input: { line_id?: unknown; warehouse_id?: unknown; serial_numbers?: unknown; quantity?: unknown }) {
    const c = this.salesContract(contractId);
    this.assertCanReserve(c);
    if ((c.audit_status || 'DRAFT') !== 'APPROVED') throw new FlowError(409, '销售合同审核通过后才能预留');
    const flow = this.db.prepare(`SELECT status FROM contract_flows WHERE contract_type = 'SALES' AND contract_id = ?`).get(contractId) as any;
    if (flow && ['TERMINATED', 'CANCELLED'].includes(flow.status)) throw new FlowError(409, '合同已终止或作废，不能预留');
    const line = this.db.prepare('SELECT * FROM sales_contract_lines WHERE id = ? AND contract_id = ?').get(Number(input.line_id), contractId) as any;
    if (!line) throw new FlowError(404, '合同明细不存在');
    const product = this.ledger.product(line.product_model_id);
    const lineRemaining = Math.max(0, Number(line.quantity || 0) - Number(line.shipped_quantity || 0));
    const alreadyReserved = Number((this.db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_reservations WHERE contract_line_id = ? AND status = 'ACTIVE'`).get(line.id) as any).q);
    const warehouseId = num(input.warehouse_id);
    const created: number[] = [];
    this.tx(() => {
      if (product.track_mode === 'SERIAL') {
        const given = Array.isArray(input.serial_numbers) ? Array.from(new Set((input.serial_numbers as unknown[]).map((s) => String(s).trim()).filter(Boolean))) : [];
        const candidates = this.db.prepare(`
          SELECT d.serial_number, d.inbound_at, d.warehouse_id FROM devices d JOIN warehouses w ON w.id = d.warehouse_id
          WHERE d.status_id = 'STOCK' AND w.counts_available = 1 AND d.product_model_id = ? ${warehouseId ? 'AND d.warehouse_id = ?' : ''}
            AND NOT EXISTS (SELECT 1 FROM stock_reservations r WHERE r.serial_number = d.serial_number AND r.status = 'ACTIVE')
        `).all(...[product.id, ...(warehouseId ? [warehouseId] : [])]) as any[];
        let picked: string[];
        if (given.length) {
          this.ledger.assertUsable(given, null);
          const wrong = given.filter((sn) => !candidates.some((c2) => c2.serial_number === sn));
          if (wrong.length) throw new FlowError(409, `以下序列号型号不符或不在所选仓库：${wrong.join('、')}`);
          picked = given;
        } else {
          const n = Number(input.quantity ?? lineRemaining - alreadyReserved);
          const v = validateReservation({ lineRemaining, available: candidates.length, alreadyReserved, qty: n });
          if (v.length) throw new FlowError(400, this.withShortage(v[0].message, product.id, n, candidates.length), v);
          picked = pickReservationSerials(candidates, n);
        }
        const v = validateReservation({ lineRemaining, available: candidates.length, alreadyReserved, qty: picked.length });
        if (v.length) throw new FlowError(400, this.withShortage(v[0].message, product.id, picked.length, candidates.length), v);
        const ins = this.db.prepare(`INSERT INTO stock_reservations (contract_id, contract_line_id, product_id, serial_number, quantity, warehouse_id, created_by, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`);
        for (const sn of picked) {
          const d = candidates.find((x) => x.serial_number === sn)!;
          created.push(Number(ins.run(contractId, line.id, product.id, sn, d.warehouse_id, actorId(), nowIso()).lastInsertRowid));
        }
      } else {
        if (!warehouseId) throw new FlowError(400, '请选择预留的仓库');
        const qty = Number(input.quantity);
        const available = this.ledger.availableQty(product.id, warehouseId, null);
        const v = validateReservation({ lineRemaining, available, alreadyReserved, qty });
        if (v.length) throw new FlowError(400, this.withShortage(v[0].message, product.id, qty, available), v);
        created.push(Number(this.db.prepare(`INSERT INTO stock_reservations (contract_id, contract_line_id, product_id, serial_number, quantity, warehouse_id, created_by, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`)
          .run(contractId, line.id, product.id, qty, warehouseId, actorId(), nowIso()).lastInsertRowid));
      }
      this.deps.logContract('SALES', contractId, `预留库存：${product.model_name} × ${created.length && product.track_mode === 'SERIAL' ? created.length : input.quantity}`);
    });
    this.deps.recheck('SALES', contractId);
    return this.reservationsView(contractId);
  }

  /** 可用不足时在提示后附上缺口与采购在途（需求 5.6） */
  private withShortage(message: string, productId: number, need: number, available: number) {
    const onWay = this.stockSummary({ product_id: productId }).products[0]?.purchase_on_way ?? 0;
    const hint = shortageHint(need, available, onWay);
    return hint ? `${message}；${hint}` : message;
  }

  releaseReservation(id: number, reason: string) {
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写释放原因');
    const r = this.db.prepare('SELECT * FROM stock_reservations WHERE id = ?').get(id) as any;
    if (!r) throw new FlowError(404, '预留不存在');
    if (r.status !== 'ACTIVE') throw new FlowError(409, '该预留已释放或已出库');
    this.assertCanReserve(this.salesContract(r.contract_id));
    this.tx(() => {
      this.db.prepare(`UPDATE stock_reservations SET status = 'RELEASED', closed_at = ?, release_reason = ? WHERE id = ?`).run(nowIso(), String(reason).trim(), id);
      this.deps.logContract('SALES', r.contract_id, `释放预留${r.serial_number ? ` ${r.serial_number}` : ` 数量 ${r.quantity}`}：${reason}`);
    });
    this.deps.recheck('SALES', r.contract_id);
    return this.reservationsView(r.contract_id);
  }

  /** 释放多余预留：每条明细的有效预留不超过“数量 − 已出库”（后预留的先释放）；all=true 时全部释放 */
  releaseExcessReservations(contractId: number, reason: string, opts: { all?: boolean } = {}) {
    const lines = this.db.prepare('SELECT * FROM sales_contract_lines WHERE contract_id = ?').all(contractId) as any[];
    const lineIds = new Set(lines.map((l) => l.id));
    let released = 0;
    const active = this.db.prepare(`SELECT * FROM stock_reservations WHERE contract_id = ? AND status = 'ACTIVE' ORDER BY id DESC`).all(contractId) as any[];
    const upd = this.db.prepare(`UPDATE stock_reservations SET status = 'RELEASED', closed_at = ?, release_reason = ? WHERE id = ?`);
    for (const r of active) {
      if (opts.all || !lineIds.has(r.contract_line_id)) {
        upd.run(nowIso(), reason, r.id);
        released++;
      }
    }
    if (!opts.all) {
      for (const l of lines) {
        const remaining = Math.max(0, Number(l.quantity || 0) - Number(l.shipped_quantity || 0));
        let reserved = active.filter((r) => r.contract_line_id === l.id).reduce((s, r) => s + Number(r.quantity), 0);
        for (const r of active.filter((x) => x.contract_line_id === l.id)) {
          if (reserved <= remaining) break;
          const excess = reserved - remaining;
          if (!r.serial_number && Number(r.quantity) > excess) {
            this.db.prepare('UPDATE stock_reservations SET quantity = ? WHERE id = ?').run(Number(r.quantity) - excess, r.id);
            reserved -= excess;
          } else {
            upd.run(nowIso(), reason, r.id);
            reserved -= Number(r.quantity);
          }
          released++;
        }
      }
    }
    return released;
  }

  /** 销售出库时：本合同预留的设备记为已出库；数量物料按出库数量扣减本合同该明细在该仓库的预留 */
  consumeReservations(contractId: number, lineId: number, input: { serials?: string[]; warehouseId?: number; quantity?: number; docNo: string }) {
    if (input.serials?.length) {
      const upd = this.db.prepare(`UPDATE stock_reservations SET status = 'CONSUMED', closed_at = ?, consumed_doc_no = ? WHERE serial_number = ? AND contract_id = ? AND status = 'ACTIVE'`);
      input.serials.forEach((sn) => upd.run(nowIso(), input.docNo, sn, contractId));
    } else if (input.quantity && input.warehouseId) {
      let left = input.quantity;
      for (const r of this.db.prepare(`SELECT * FROM stock_reservations WHERE contract_id = ? AND contract_line_id = ? AND warehouse_id = ? AND serial_number IS NULL AND status = 'ACTIVE' ORDER BY id`).all(contractId, lineId, input.warehouseId) as any[]) {
        if (left <= 0) break;
        const take = Math.min(left, Number(r.quantity));
        if (take >= Number(r.quantity)) this.db.prepare(`UPDATE stock_reservations SET status = 'CONSUMED', closed_at = ?, consumed_doc_no = ? WHERE id = ?`).run(nowIso(), input.docNo, r.id);
        else this.db.prepare('UPDATE stock_reservations SET quantity = ? WHERE id = ?').run(Number(r.quantity) - take, r.id);
        left -= take;
      }
    }
    this.releaseExcessReservations(contractId, '出库了未预留的库存，释放等量预留');
  }

  /** S2 自动条件“库存已全部预留”：已出库 + 有效预留 */
  reservedQuantity(contractId: number): number {
    return Number((this.db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM stock_reservations WHERE contract_id = ? AND status = 'ACTIVE'`).get(contractId) as any).q);
  }

  // ==========================================================
  // 调拨
  // ==========================================================
  private transfer(id: number) {
    const t = this.db.prepare('SELECT * FROM transfer_orders WHERE id = ?').get(id) as any;
    if (!t) throw new FlowError(404, '调拨单不存在');
    return t;
  }

  /** 签收人：转交后的签收人；否则目标仓库负责人；没有负责人时有调拨权限的人 */
  receiverIds(t: any): number[] {
    if (t.receiver_id) return [t.receiver_id];
    const managers = this.ledger.managerIds(t.to_warehouse_id);
    return managers.length ? managers : this.usersWithPermission('stock.transfer');
  }

  transferView(id: number) {
    const t = this.transfer(id);
    const binsOn = this.ledger.binsEnabled();
    const lines = (this.db.prepare(`SELECT l.*, p.model_name, p.model_code, p.track_mode, b.code AS from_bin_code FROM transfer_lines l JOIN products p ON p.id = l.product_id LEFT JOIN warehouse_bins b ON b.id = l.from_bin_id WHERE l.transfer_id = ? ORDER BY l.id`).all(id) as any[])
      .map((l) => (binsOn ? l : { ...l, from_bin_code: null }));
    const me = currentUser();
    const receivers = this.receiverIds(t);
    const sentDays = t.sent_at ? (Date.now() - Date.parse(t.sent_at)) / 86_400_000 : 0;
    const open = ['IN_TRANSIT', 'PARTIAL'].includes(t.status);
    return {
      ...t,
      auto_received: Boolean(t.auto_received),
      from_warehouse_name: this.ledger.warehouse(t.from_warehouse_id)?.name,
      to_warehouse_name: this.ledger.warehouse(t.to_warehouse_id)?.name,
      created_by_name: userName(this.db, t.created_by),
      receiver_names: receivers.map((r) => userName(this.db, r)),
      lines,
      can_receive: Boolean(me && open && (receivers.includes(me.id) || me.id === 0)),
      can_proxy_receive: Boolean(me && open && sentDays >= 7 && actorCan('warehouse.manage')),
      can_reassign: Boolean(me && open && (this.ledger.managerIds(t.to_warehouse_id).includes(me.id) || t.receiver_id === me.id || actorCan('warehouse.manage'))),
    };
  }

  listTransfers(filter: { status?: string | null; mine?: boolean }) {
    const rows = this.db.prepare(`SELECT id FROM transfer_orders ${filter.status ? 'WHERE status = ?' : ''} ORDER BY id DESC LIMIT 300`).all(...(filter.status ? [filter.status] : [])) as any[];
    const views = rows.map((r) => this.transferView(r.id));
    return filter.mine ? views.filter((v) => v.can_receive) : views;
  }

  createTransfer(input: any) {
    const v = validateTransferInput(input);
    if (v.length) throw new FlowError(400, v[0].message, v);
    const from = this.ledger.requireWarehouse(Number(input.from_warehouse_id), '源仓库');
    const to = this.ledger.requireWarehouse(Number(input.to_warehouse_id), '目标仓库');
    if (from.type === 'IN_TRANSIT' || to.type === 'IN_TRANSIT') throw new FlowError(400, '在途仓不能作为调拨的源或目标');
    if (to.status !== 'ACTIVE') throw new FlowError(400, '目标仓库已停用');
    const no = this.ledger.nextDailyNo('transfer_orders', 'transfer_no', 'DB');
    const id = this.tx(() => {
      const newId = Number(this.db.prepare(`INSERT INTO transfer_orders (transfer_no, from_warehouse_id, to_warehouse_id, reason, eta, status, reverse_of_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)`)
        .run(no, from.id, to.id, String(input.reason).trim(), input.eta || null, num(input.reverse_of_id), actorId(), nowIso()).lastInsertRowid);
      const ins = this.db.prepare('INSERT INTO transfer_lines (transfer_id, product_id, serial_number, quantity, from_bin_id) VALUES (?, ?, ?, ?, ?)');
      for (const l of input.lines as any[]) {
        const sns: string[] = Array.isArray(l.serial_numbers) ? l.serial_numbers.map((s: unknown) => String(s).trim()).filter(Boolean) : l.serial_number ? [String(l.serial_number).trim()] : [];
        if (sns.length) {
          for (const sn of sns) {
            const d = this.ledger.deviceState(sn);
            if (!d) throw new FlowError(404, `未找到序列号 ${sn}`);
            ins.run(newId, d.product_model_id, sn, 1, d.bin_id ?? 0);
          }
        } else {
          const product = this.ledger.product(Number(l.product_id));
          if (product.track_mode !== 'QUANTITY') throw new FlowError(400, `${product.model_name}按序列号管理，请扫描序列号`);
          if (!(Number(l.quantity) > 0)) throw new FlowError(400, `${product.model_name}：数量必须大于 0`);
          ins.run(newId, product.id, null, Number(l.quantity), this.ledger.requireBin(from.id, num(l.from_bin_id)));
        }
      }
      return newId;
    });
    if (input.send) return this.sendTransfer(id);
    return this.transferView(id);
  }

  sendTransfer(id: number) {
    const t = this.transfer(id);
    if (t.status !== 'DRAFT') throw new FlowError(409, '调拨单已发出');
    const transit = this.ledger.systemWarehouse('IN_TRANSIT');
    const lines = this.db.prepare('SELECT * FROM transfer_lines WHERE transfer_id = ?').all(id) as any[];
    const from = this.ledger.requireWarehouse(t.from_warehouse_id);
    const to = this.ledger.requireWarehouse(t.to_warehouse_id);
    // 发出人同时是目标仓库负责人：发出即签收（不用自己再签一次）
    const autoReceive = transferAutoReceives(currentUser()?.id ?? null, this.ledger.managerIds(to.id));
    this.tx(() => {
      const ledgerLines: LedgerLine[] = [];
      const serials = lines.filter((l) => l.serial_number);
      // 序列号：按产品、库位分组
      const groups = new Map<string, { product_id: number; bin: number; sns: string[] }>();
      for (const l of serials) {
        const d = this.ledger.deviceState(l.serial_number);
        if (!d || d.status_id !== 'STOCK' || d.warehouse_id !== t.from_warehouse_id) throw new FlowError(409, `${l.serial_number} 不在${from.name}`);
        if (d.reserved_for) throw new FlowError(409, `${l.serial_number} 已预留给合同 ${d.reserved_contract_no}，请先释放`);
        const k = `${d.product_model_id}:${d.bin_id ?? 0}`;
        const g = groups.get(k) ?? { product_id: d.product_model_id, bin: d.bin_id ?? 0, sns: [] };
        g.sns.push(l.serial_number);
        groups.set(k, g);
      }
      for (const g of groups.values()) ledgerLines.push({ product_id: g.product_id, serial_numbers: g.sns, from: { warehouse_id: from.id, bin_id: g.bin }, to: { warehouse_id: transit.id, bin_id: 0 } });
      for (const l of lines.filter((x) => !x.serial_number)) {
        if (from.counts_available) {
          const available = this.ledger.availableQty(l.product_id, from.id, null);
          if (Number(l.quantity) > available) throw new FlowError(409, `${this.ledger.product(l.product_id).model_name}在${from.name}可用只有 ${available}（含已预留不可调走）`);
        }
        ledgerLines.push({ product_id: l.product_id, quantity: Number(l.quantity), from: { warehouse_id: from.id, bin_id: l.from_bin_id ?? 0 }, to: { warehouse_id: transit.id, bin_id: 0 } });
      }
      const posted = this.ledger.postStockDocument({ prefix: 'TO', business_type: 'TRANSFER_OUT', direction: 'MOVE', ref_type: 'TRANSFER', ref_id: id, remarks: `调拨 ${t.transfer_no} 发出：${t.reason}`, lines: ledgerLines });
      this.db.prepare(`UPDATE transfer_orders SET status = 'IN_TRANSIT', out_doc_id = ?, sent_at = ? WHERE id = ?`).run(posted.id, nowIso(), id);
      if (autoReceive) {
        // 在途 → 目标仓库（不分库位），全部签收；单据备注留痕
        this.ledger.postStockDocument({
          prefix: 'TI', business_type: 'TRANSFER_IN', direction: 'MOVE', ref_type: 'TRANSFER', ref_id: id,
          remarks: `调拨 ${t.transfer_no} 发出即签收（发出人为${to.name}负责人）`,
          lines: ledgerLines.map((l) => ({ ...l, from: { warehouse_id: transit.id, bin_id: 0 }, to: { warehouse_id: to.id, bin_id: 0 } })),
        });
        this.db.prepare('UPDATE transfer_lines SET received_quantity = quantity WHERE transfer_id = ?').run(id);
        this.db.prepare(`UPDATE transfer_orders SET status = 'RECEIVED', finished_at = ?, auto_received = 1 WHERE id = ?`).run(nowIso(), id);
        return;
      }
      emitEvent(this.db, 'TRANSFER_TO_RECEIVE', {
        bizType: 'TRANSFER', bizId: id, receivers: this.receiverIds(t),
        payload: { transfer_id: id, transfer_no: t.transfer_no, from_name: from.name, to_name: this.ledger.warehouse(t.to_warehouse_id)?.name, eta: t.eta, count: lines.reduce((s, l) => s + Number(l.quantity), 0) },
      });
    });
    return this.transferView(id);
  }

  cancelTransfer(id: number, reason: string) {
    const t = this.transfer(id);
    if (t.status !== 'DRAFT') throw new FlowError(409, '已发出的调拨不能撤销，请由目标仓库拒收');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写撤销原因');
    this.db.prepare(`UPDATE transfer_orders SET status = 'CANCELLED', cancel_reason = ?, finished_at = ? WHERE id = ?`).run(String(reason).trim(), nowIso(), id);
    return this.transferView(id);
  }

  /** 签收：可部分签收、拒收（原因必填）；目标负责人不在时可转交；超过 7 天库管负责人可代签（原因必填） */
  receiveTransfer(id: number, input: { lines?: Array<{ id: number; received?: number; rejected?: number; reason?: string; to_bin_id?: number }>; proxy_reason?: string }) {
    const t = this.transfer(id);
    if (!['IN_TRANSIT', 'PARTIAL'].includes(t.status)) throw new FlowError(409, '调拨单不在待签收状态');
    const view = this.transferView(id);
    let proxy = false;
    if (!view.can_receive) {
      if (!view.can_proxy_receive) throw new FlowError(403, '只有目标仓库负责人（或被转交的签收人）可以签收；超过 7 天未签收时库管负责人可代签');
      if (!input.proxy_reason || !String(input.proxy_reason).trim()) throw new FlowError(400, '代签请填写原因');
      proxy = true;
    }
    const transit = this.ledger.systemWarehouse('IN_TRANSIT');
    const lines = this.db.prepare('SELECT * FROM transfer_lines WHERE transfer_id = ?').all(id) as any[];
    const req = Array.isArray(input.lines) ? input.lines : [];
    if (req.length === 0) throw new FlowError(400, '请选择签收的物料');
    const receiveLines: LedgerLine[] = [];
    const rejectLines: LedgerLine[] = [];
    this.tx(() => {
      for (const r of req) {
        const l = lines.find((x) => x.id === Number(r.id));
        if (!l) throw new FlowError(400, '调拨明细不存在');
        const receive = Number(r.received || 0);
        const reject = Number(r.rejected || 0);
        if (l.serial_number && (receive > 1 || reject > 1)) throw new FlowError(400, '序列号物料每行只有 1 台');
        const v = validateTransferReceive({ quantity: Number(l.quantity), received: Number(l.received_quantity), rejected: Number(l.rejected_quantity) }, receive, reject, r.reason);
        if (v.length) throw new FlowError(400, `${l.serial_number || this.ledger.product(l.product_id).model_name}：${v[0].message}`, v);
        if (receive > 0) {
          receiveLines.push({ product_id: l.product_id, serial_numbers: l.serial_number ? [l.serial_number] : undefined, quantity: l.serial_number ? undefined : receive, from: { warehouse_id: transit.id, bin_id: 0 }, to: { warehouse_id: t.to_warehouse_id, bin_id: this.ledger.requireBin(t.to_warehouse_id, num(r.to_bin_id)) } });
        }
        if (reject > 0) {
          rejectLines.push({ product_id: l.product_id, serial_numbers: l.serial_number ? [l.serial_number] : undefined, quantity: l.serial_number ? undefined : reject, from: { warehouse_id: transit.id, bin_id: 0 }, to: { warehouse_id: t.from_warehouse_id, bin_id: l.from_bin_id ?? 0 } });
        }
        this.db.prepare('UPDATE transfer_lines SET received_quantity = received_quantity + ?, rejected_quantity = rejected_quantity + ?, diff_reason = COALESCE(?, diff_reason) WHERE id = ?')
          .run(receive, reject, r.reason ? String(r.reason).trim() : null, l.id);
      }
      if (receiveLines.length) this.ledger.postStockDocument({ prefix: 'TI', business_type: 'TRANSFER_IN', direction: 'MOVE', ref_type: 'TRANSFER', ref_id: id, remarks: `调拨 ${t.transfer_no} 签收${proxy ? `（代签：${input.proxy_reason}）` : ''}`, lines: receiveLines });
      if (rejectLines.length) this.ledger.postStockDocument({ prefix: 'TR', business_type: 'TRANSFER_REJECT', direction: 'MOVE', ref_type: 'TRANSFER', ref_id: id, remarks: `调拨 ${t.transfer_no} 拒收退回`, lines: rejectLines });
      const after = this.db.prepare('SELECT quantity, received_quantity AS received, rejected_quantity AS rejected FROM transfer_lines WHERE transfer_id = ?').all(id) as any[];
      const status = transferStatusAfter(after.map((a) => ({ quantity: Number(a.quantity), received: Number(a.received), rejected: Number(a.rejected) })));
      const done = status === 'RECEIVED' || status === 'REJECTED';
      this.db.prepare(`UPDATE transfer_orders SET status = ?, finished_at = ?, proxy_reason = COALESCE(?, proxy_reason) WHERE id = ?`).run(status, done ? nowIso() : null, proxy ? String(input.proxy_reason).trim() : null, id);
      if (rejectLines.length || proxy) {
        emitEvent(this.db, 'TRANSFER_RESULT', {
          bizType: 'TRANSFER', bizId: id, receivers: [t.created_by ?? 0, ...this.ledger.managerIds(t.from_warehouse_id)],
          payload: { transfer_id: id, transfer_no: t.transfer_no, status, proxy, rejected: rejectLines.length > 0 },
        });
      }
    });
    return this.transferView(id);
  }

  reassignReceiver(id: number, toUserId: number, reason: string) {
    const view = this.transferView(id);
    if (!view.can_reassign) throw new FlowError(403, '只有目标仓库负责人或当前签收人可以转交签收');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写转交原因');
    const u = this.db.prepare(`SELECT id FROM users WHERE id = ? AND status = 'ACTIVE'`).get(Number(toUserId));
    if (!u) throw new FlowError(400, '接手人需为在职用户');
    this.tx(() => {
      this.db.prepare('UPDATE transfer_orders SET receiver_id = ? WHERE id = ?').run(Number(toUserId), id);
      emitEvent(this.db, 'TRANSFER_TO_RECEIVE', {
        bizType: 'TRANSFER', bizId: id, receivers: [Number(toUserId)],
        payload: { transfer_id: id, transfer_no: view.transfer_no, from_name: view.from_warehouse_name, to_name: view.to_warehouse_name, reassigned: true, reason },
      });
    });
    return this.transferView(id);
  }

  /** 签收后发现问题：生成反向调拨草稿（已签收的物料从目标仓库调回） */
  reverseTransfer(id: number, reason: string) {
    const t = this.transfer(id);
    if (!['RECEIVED', 'PARTIAL'].includes(t.status)) throw new FlowError(409, '只有已签收的调拨可以反向调拨');
    const lines = (this.db.prepare('SELECT * FROM transfer_lines WHERE transfer_id = ? AND received_quantity > 0').all(id) as any[]);
    if (lines.length === 0) throw new FlowError(409, '没有已签收的物料');
    return this.createTransfer({
      from_warehouse_id: t.to_warehouse_id, to_warehouse_id: t.from_warehouse_id, reason: `反向调拨（原 ${t.transfer_no}）：${reason || ''}`.trim(), reverse_of_id: id,
      lines: lines.map((l) => (l.serial_number ? { serial_number: l.serial_number } : { product_id: l.product_id, quantity: l.received_quantity })),
    });
  }

  // ==========================================================
  // 移库：同一仓库内换库位，一步完成（不经在途、不需要签收），经库存账留痕、可冲红
  // ==========================================================
  moveBins(input: { warehouse_id?: unknown; to_bin_id?: unknown; serial_numbers?: unknown; lines?: unknown; remarks?: unknown }) {
    if (!this.ledger.binsEnabled()) throw new FlowError(409, '未启用库位管理，不能移库；可在仓储设置中开启');
    const v = validateBinMoveInput(input);
    if (v.length) throw new FlowError(400, v[0].message, v);
    const w = this.ledger.requireWarehouse(Number(input.warehouse_id));
    if (w.type === 'IN_TRANSIT') throw new FlowError(400, '在途仓不设库位');
    if (w.status !== 'ACTIVE') throw new FlowError(400, `${w.name}已停用`);
    const toBin = this.ledger.requireBin(w.id, num(input.to_bin_id));
    if (toBin && (this.db.prepare('SELECT status FROM warehouse_bins WHERE id = ?').get(toBin) as any)?.status !== 'ACTIVE') throw new FlowError(400, '目标库位已停用');
    const to: Place = { warehouse_id: w.id, bin_id: toBin };
    const serials = Array.from(new Set((Array.isArray(input.serial_numbers) ? input.serial_numbers : []).map((s) => String(s ?? '').trim()).filter(Boolean)));
    const ledgerLines: LedgerLine[] = [];
    const groups = new Map<string, { product_id: number; bin: number; sns: string[] }>();
    for (const sn of serials) {
      const d = this.ledger.deviceState(sn);
      if (!d) throw new FlowError(404, `未找到序列号 ${sn}`);
      if (d.status_id !== 'STOCK' || d.warehouse_id !== w.id) throw new FlowError(409, `${sn} 不在${w.name}`);
      if ((d.bin_id ?? 0) === toBin) throw new FlowError(400, `${sn} 已在目标库位`);
      const k = `${d.product_model_id}:${d.bin_id ?? 0}`;
      const g = groups.get(k) ?? { product_id: d.product_model_id, bin: d.bin_id ?? 0, sns: [] };
      g.sns.push(sn);
      groups.set(k, g);
    }
    for (const g of groups.values()) ledgerLines.push({ product_id: g.product_id, serial_numbers: g.sns, from: { warehouse_id: w.id, bin_id: g.bin }, to });
    for (const l of (Array.isArray(input.lines) ? input.lines : []) as any[]) {
      const product = this.ledger.product(Number(l.product_id));
      if (product.track_mode !== 'QUANTITY') throw new FlowError(400, `${product.model_name}按序列号管理，请填写序列号`);
      ledgerLines.push({ product_id: product.id, quantity: Number(l.quantity), from: { warehouse_id: w.id, bin_id: this.ledger.requireBin(w.id, num(l.from_bin_id)) }, to });
    }
    const target = [w.name, this.ledger.binCode(toBin) ?? '不分库位'].join(' / ');
    const remarks = String(input.remarks ?? '').trim();
    const posted = this.tx(() => this.ledger.postStockDocument({
      prefix: 'YK', business_type: 'BIN_MOVE', direction: 'MOVE', ref_type: 'BIN_MOVE',
      remarks: `移库到 ${target}${remarks ? `：${remarks}` : ''}`, lines: ledgerLines,
    }));
    return { success: true, doc_no: posted.doc_no, doc_id: posted.id, count: ledgerLines.reduce((s, l) => s + (l.serial_numbers?.length || Number(l.quantity || 0)), 0) };
  }

  // ==========================================================
  // 领用、退料、旧件
  // ==========================================================
  private issue(id: number) {
    const i = this.db.prepare('SELECT * FROM material_issues WHERE id = ?').get(id) as any;
    if (!i) throw new FlowError(404, '领用单不存在');
    return i;
  }

  issueView(id: number) {
    const i = this.issue(id);
    const lines = this.db.prepare(`SELECT l.*, p.model_name, p.model_code, p.track_mode FROM material_issue_lines l JOIN products p ON p.id = l.product_id WHERE l.issue_id = ? ORDER BY l.id`).all(id) as any[];
    const ticket = i.repair_ticket_id ? (this.db.prepare('SELECT id, ticket_no, device_sn, terminal_customer_name FROM repair_tickets WHERE id = ?').get(i.repair_ticket_id) as any) : null;
    const doc = i.out_doc_id ? (this.db.prepare('SELECT id, doc_no, reversed FROM stock_documents WHERE id = ?').get(i.out_doc_id) as any) : null;
    return { ...i, warehouse_name: this.ledger.warehouse(i.warehouse_id)?.name, created_by_name: userName(this.db, i.created_by), repair_ticket: ticket, out_doc: doc, lines };
  }

  listIssues(filter: { repair_ticket_id?: number | null; mine?: boolean }) {
    const where: string[] = [];
    const params: any[] = [];
    if (filter.repair_ticket_id) {
      where.push('repair_ticket_id = ?');
      params.push(filter.repair_ticket_id);
    }
    if (filter.mine) {
      where.push('created_by = ?');
      params.push(currentUser()?.id ?? -1);
    }
    return (this.db.prepare(`SELECT id FROM material_issues ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 300`).all(...params) as any[]).map((r) => this.issueView(r.id));
  }

  /** 默认领用仓库：维修工单终端客户的现场备件仓，没有则总仓 */
  defaultIssueWarehouse(repairTicketId: number | null): WarehouseRow {
    const t = repairTicketId ? (this.db.prepare('SELECT terminal_customer_id FROM repair_tickets WHERE id = ?').get(repairTicketId) as any) : null;
    return this.ledger.siteWarehouseOf(t?.terminal_customer_id ?? null);
  }

  createIssue(input: any) {
    const ticket = input.purpose === 'REPAIR' && input.repair_ticket_id ? (this.db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(Number(input.repair_ticket_id)) as any) : null;
    const warehouseId = num(input.warehouse_id) ?? this.defaultIssueWarehouse(ticket?.id ?? null).id;
    const v = validateIssueInput({ ...input, warehouse_id: warehouseId });
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (input.purpose === 'REPAIR' && !ticket) throw new FlowError(404, '维修工单不存在');
    if (ticket && ticket.status_id === 'COMPLETED') throw new FlowError(409, '维修工单已完成，如需领用请重新打开');
    const w = this.ledger.requireWarehouse(warehouseId, '领用仓库');
    if (!w.counts_available) throw new FlowError(400, `${w.name}的库存不能领用`);
    const no = this.ledger.nextDailyNo('material_issues', 'issue_no', 'LY');
    const id = this.tx(() => {
      const newId = Number(this.db.prepare(`INSERT INTO material_issues (issue_no, warehouse_id, purpose, repair_ticket_id, purpose_text, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'ISSUED', ?, ?)`)
        .run(no, w.id, input.purpose, ticket?.id ?? null, input.purpose_text ?? null, actorId(), nowIso()).lastInsertRowid);
      const ledgerLines: LedgerLine[] = [];
      const ins = this.db.prepare('INSERT INTO material_issue_lines (issue_id, product_id, serial_number, quantity, bin_id, old_part_sn, old_part_disposal) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const l of input.lines as any[]) {
        const disposal = input.purpose === 'REPAIR' ? l.old_part_disposal || 'NONE' : 'NONE';
        const oldSn = l.old_part_sn ? String(l.old_part_sn).trim() : null;
        if (l.serial_number) {
          const sn = String(l.serial_number).trim();
          this.ledger.assertUsable([sn], null);
          const d = this.ledger.deviceState(sn);
          if (d.warehouse_id !== w.id) throw new FlowError(409, `${sn} 不在${w.name}`);
          ins.run(newId, d.product_model_id, sn, 1, d.bin_id ?? 0, oldSn, disposal);
          ledgerLines.push({ product_id: d.product_model_id, serial_numbers: [sn], from: { warehouse_id: w.id, bin_id: d.bin_id ?? 0 }, to: null, out_status: 'ISSUED' });
        } else {
          const product = this.ledger.product(Number(l.product_id));
          const qty = Number(l.quantity);
          if (product.track_mode !== 'QUANTITY') throw new FlowError(400, `${product.model_name}按序列号管理，请扫描序列号`);
          const available = this.ledger.availableQty(product.id, w.id, null);
          if (!(qty > 0)) throw new FlowError(400, `${product.model_name}：数量必须大于 0`);
          if (qty > available) throw new FlowError(409, `${product.model_name}在${w.name}可用只有 ${available}`);
          const bin = this.ledger.requireBin(w.id, num(l.bin_id));
          ins.run(newId, product.id, null, qty, bin, oldSn, disposal);
          ledgerLines.push({ product_id: product.id, quantity: qty, from: { warehouse_id: w.id, bin_id: bin }, to: null });
        }
      }
      const posted = this.ledger.postStockDocument({
        prefix: 'LY', business_type: 'ISSUE_OUT', direction: 'OUT', ref_type: 'MATERIAL_ISSUE', ref_id: newId,
        company_id: ticket?.customer_id ?? null, company_name: ticket?.customer_name ?? null, terminal_customer_id: ticket?.terminal_customer_id ?? null, terminal_customer_name: ticket?.terminal_customer_name ?? null,
        remarks: ticket ? `维修领用 ${ticket.ticket_no}` : `领用：${input.purpose_text}`, lines: ledgerLines,
      });
      this.db.prepare('UPDATE material_issues SET out_doc_id = ? WHERE id = ?').run(posted.id, newId);
      return newId;
    });
    return this.issueView(id);
  }

  private assertIssueOwner(i: any) {
    const me = this.me();
    if (me.id === i.created_by || me.id === 0 || actorCan('warehouse.manage')) return;
    throw new FlowError(403, '只有领用人或库管可以操作');
  }

  /** 退料：未使用的退回原仓库 */
  returnIssue(id: number, input: { lines?: Array<{ id: number; quantity?: number }> }) {
    const i = this.issue(id);
    this.assertIssueOwner(i);
    if (i.status === 'REVERSED') throw new FlowError(409, '领用单已冲红');
    const req = Array.isArray(input.lines) ? input.lines : [];
    if (req.length === 0) throw new FlowError(400, '请选择退料的物料');
    this.tx(() => {
      const ledgerLines: LedgerLine[] = [];
      for (const r of req) {
        const l = this.db.prepare('SELECT * FROM material_issue_lines WHERE id = ? AND issue_id = ?').get(Number(r.id), id) as any;
        if (!l) throw new FlowError(400, '领用明细不存在');
        const qty = l.serial_number ? 1 : Number(r.quantity);
        const v = validateIssueReturn({ quantity: Number(l.quantity), returned: Number(l.returned_quantity) }, qty);
        if (v.length) throw new FlowError(400, `${l.serial_number || this.ledger.product(l.product_id).model_name}：${v[0].message}`, v);
        if (l.serial_number) {
          const d = this.ledger.deviceState(l.serial_number);
          if (!d || d.status_id !== 'ISSUED') throw new FlowError(409, `${l.serial_number} 当前为“${d?.status_name ?? '不存在'}”，不能退料`);
        }
        ledgerLines.push({ product_id: l.product_id, serial_numbers: l.serial_number ? [l.serial_number] : undefined, quantity: l.serial_number ? undefined : qty, from: null, to: { warehouse_id: i.warehouse_id, bin_id: l.bin_id ?? 0 } });
        this.db.prepare('UPDATE material_issue_lines SET returned_quantity = returned_quantity + ? WHERE id = ?').run(qty, l.id);
      }
      this.ledger.postStockDocument({ prefix: 'TL', business_type: 'ISSUE_RETURN', direction: 'IN', ref_type: 'MATERIAL_ISSUE', ref_id: id, remarks: `退料（${i.issue_no}）`, lines: ledgerLines });
      const all = this.db.prepare('SELECT quantity, returned_quantity AS returned FROM material_issue_lines WHERE issue_id = ?').all(id) as any[];
      this.db.prepare('UPDATE material_issues SET status = ? WHERE id = ?').run(issueStatusOf(all.map((a) => ({ quantity: Number(a.quantity), returned: Number(a.returned) }))), id);
    });
    return this.issueView(id);
  }

  /** 旧件交回：入维修区（序列号旧件沿用或新建设备档案；无序列号按数量） */
  receiveOldParts(id: number, input: { lines?: Array<{ id: number; old_part_sn?: string }> }) {
    const i = this.issue(id);
    this.assertIssueOwner(i);
    const repair = this.ledger.systemWarehouse('REPAIR');
    const req = Array.isArray(input.lines) ? input.lines : [];
    if (req.length === 0) throw new FlowError(400, '请选择交回的旧件');
    this.tx(() => {
      for (const r of req) {
        const l = this.db.prepare('SELECT * FROM material_issue_lines WHERE id = ? AND issue_id = ?').get(Number(r.id), id) as any;
        if (!l) throw new FlowError(400, '领用明细不存在');
        if (l.old_part_disposal === 'NONE') throw new FlowError(400, '该明细没有登记旧件');
        if (l.old_part_received_at) throw new FlowError(409, '旧件已交回');
        const product = this.ledger.product(l.product_id);
        const sn = String(r.old_part_sn ?? l.old_part_sn ?? '').trim();
        let line: LedgerLine;
        if (product.track_mode === 'SERIAL') {
          if (!sn) throw new FlowError(400, `${product.model_name}：请填写旧件序列号`);
          const d = this.ledger.deviceState(sn);
          if (d && d.status_id === 'STOCK') throw new FlowError(409, `${sn} 已在库，不能作为旧件交回`);
          if (d && d.product_model_id !== product.id) throw new FlowError(400, `${sn} 是 ${d.model_name}，与领用的 ${product.model_name} 型号不一致`);
          line = { product_id: d?.product_model_id ?? product.id, serial_numbers: [sn], from: null, to: { warehouse_id: repair.id, bin_id: 0 }, create_devices: d ? undefined : { model_name: product.model_name, model_code: product.model_code ?? null, source: 'OLD_PART' } };
        } else {
          line = { product_id: product.id, quantity: Number(l.quantity), from: null, to: { warehouse_id: repair.id, bin_id: 0 } };
        }
        const posted = this.ledger.postStockDocument({ prefix: 'JJ', business_type: 'OLD_PART_IN', direction: 'IN', ref_type: 'MATERIAL_ISSUE', ref_id: id, remarks: `旧件交回（${i.issue_no}）`, lines: [line] });
        this.db.prepare('UPDATE material_issue_lines SET old_part_sn = COALESCE(?, old_part_sn), old_part_received_at = ?, old_part_doc_id = ? WHERE id = ?').run(sn || null, nowIso(), posted.id, l.id);
      }
    });
    return this.issueView(id);
  }

  /** 领用冲红后：明细视为已退回，全部冲完则单据为已冲红 */
  afterIssueReversed(issueId: number, reversed: { serials: string[]; quantities: Array<{ product_id: number; quantity: number }> }) {
    for (const sn of reversed.serials) this.db.prepare('UPDATE material_issue_lines SET returned_quantity = quantity WHERE issue_id = ? AND serial_number = ?').run(issueId, sn);
    for (const q of reversed.quantities) {
      let left = q.quantity;
      for (const l of this.db.prepare('SELECT * FROM material_issue_lines WHERE issue_id = ? AND product_id = ? AND serial_number IS NULL ORDER BY id').all(issueId, q.product_id) as any[]) {
        const take = Math.min(left, Number(l.quantity) - Number(l.returned_quantity));
        if (take <= 0) continue;
        this.db.prepare('UPDATE material_issue_lines SET returned_quantity = returned_quantity + ? WHERE id = ?').run(take, l.id);
        left -= take;
      }
    }
    const all = this.db.prepare('SELECT quantity, returned_quantity AS returned FROM material_issue_lines WHERE issue_id = ?').all(issueId) as any[];
    const status = issueStatusOf(all.map((a) => ({ quantity: Number(a.quantity), returned: Number(a.returned) })));
    this.db.prepare('UPDATE material_issues SET status = ? WHERE id = ?').run(status === 'RETURNED' ? 'REVERSED' : status, issueId);
  }

  // ==========================================================
  // 报废
  // ==========================================================
  private scrap(id: number) {
    const s = this.db.prepare('SELECT * FROM scrap_orders WHERE id = ?').get(id) as any;
    if (!s) throw new FlowError(404, '报废单不存在');
    return s;
  }

  scrapView(id: number) {
    const s = this.scrap(id);
    const user = currentUser();
    const showAmount = user ? canViewAmounts(user) : false;
    const lines = (this.db.prepare(`SELECT l.*, p.model_name, p.model_code, w.name AS warehouse_name FROM scrap_lines l JOIN products p ON p.id = l.product_id LEFT JOIN warehouses w ON w.id = l.warehouse_id WHERE l.scrap_id = ? ORDER BY l.id`).all(id) as any[])
      .map((l) => ({ ...l, amount: showAmount ? l.amount : null }));
    return {
      ...s,
      photo_attachment_ids: parseIds(s.photo_attachment_ids),
      created_by_name: userName(this.db, s.created_by),
      total_amount: showAmount ? Math.round(lines.reduce((sum, l) => sum + Number(l.amount || 0), 0) * 100) / 100 : null,
      lines,
      confirm: this.confirm.view('SCRAP', id),
      out_doc_no: s.out_doc_id ? (this.db.prepare('SELECT doc_no FROM stock_documents WHERE id = ?').get(s.out_doc_id) as any)?.doc_no : null,
    };
  }

  listScraps(filter: { status?: string | null }) {
    return (this.db.prepare(`SELECT id FROM scrap_orders ${filter.status ? 'WHERE status = ?' : ''} ORDER BY id DESC LIMIT 300`).all(...(filter.status ? [filter.status] : [])) as any[]).map((r) => this.scrapView(r.id));
  }

  private writeScrapLines(scrapId: number, lines: any[]) {
    this.db.prepare('DELETE FROM scrap_lines WHERE scrap_id = ?').run(scrapId);
    const ins = this.db.prepare('INSERT INTO scrap_lines (scrap_id, product_id, serial_number, quantity, warehouse_id, bin_id, amount) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const l of lines) {
      if (l.serial_number) {
        const sn = String(l.serial_number).trim();
        const d = this.ledger.deviceState(sn);
        if (!d) throw new FlowError(404, `未找到序列号 ${sn}`);
        if (d.status_id !== 'STOCK') throw new FlowError(409, `${sn} 当前为“${d.status_name}”，不在库，不能报废`);
        if (d.reserved_for) throw new FlowError(409, `${sn} 已预留给合同 ${d.reserved_contract_no}，请先释放`);
        const p = this.ledger.product(d.product_model_id);
        ins.run(scrapId, p.id, sn, 1, d.warehouse_id, d.bin_id ?? 0, Number(p.standard_price || 0));
      } else {
        const p = this.ledger.product(Number(l.product_id));
        if (p.track_mode !== 'QUANTITY') throw new FlowError(400, `${p.model_name}按序列号管理，请填写序列号`);
        const w = this.ledger.requireWarehouse(Number(l.warehouse_id), '所在仓库');
        const bin = this.ledger.requireBin(w.id, num(l.bin_id));
        const qty = Number(l.quantity);
        if (!(qty > 0)) throw new FlowError(400, `${p.model_name}：数量必须大于 0`);
        const have = this.ledger.balance(p.id, w.id, bin);
        if (qty > have) throw new FlowError(409, `${p.model_name}在${w.name}只剩 ${have}`);
        ins.run(scrapId, p.id, null, qty, w.id, bin, Math.round(qty * Number(p.standard_price || 0) * 100) / 100);
      }
    }
  }

  createScrap(input: any, opts: { source?: string; sourceRef?: string | null } = {}) {
    const v = validateScrapInput(input);
    if (v.length) throw new FlowError(400, v[0].message, v);
    const no = this.ledger.nextDailyNo('scrap_orders', 'scrap_no', 'BF');
    const id = this.tx(() => {
      const newId = Number(this.db.prepare(`INSERT INTO scrap_orders (scrap_no, reason_code, opinion, data_cleared, photo_attachment_ids, source, source_ref, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`)
        .run(no, input.reason_code, String(input.opinion).trim(), input.data_cleared ? 1 : 0, JSON.stringify(input.photo_attachment_ids ?? []), opts.source ?? 'MANUAL', opts.sourceRef ?? null, actorId(), nowIso()).lastInsertRowid);
      this.writeScrapLines(newId, input.lines);
      return newId;
    });
    if (input.submit) return this.submitScrap(id);
    return this.scrapView(id);
  }

  updateScrap(id: number, input: any) {
    const s = this.scrap(id);
    if (!SCRAP_EDITABLE.includes(s.status)) throw new FlowError(409, '报废单确认中或已处理，不能修改');
    if (s.created_by !== this.me().id && !actorCan('warehouse.manage')) throw new FlowError(403, '只有申请人可以修改');
    const merged = { reason_code: input.reason_code ?? s.reason_code, opinion: input.opinion ?? s.opinion, lines: input.lines ?? [{}] };
    const v = validateScrapInput(merged);
    if (v.length && (input.lines || v[0].field !== 'lines')) throw new FlowError(400, v[0].message, v);
    this.tx(() => {
      this.db.prepare('UPDATE scrap_orders SET reason_code = ?, opinion = ?, data_cleared = COALESCE(?, data_cleared), photo_attachment_ids = COALESCE(?, photo_attachment_ids) WHERE id = ?')
        .run(merged.reason_code, String(merged.opinion).trim(), input.data_cleared === undefined ? null : input.data_cleared ? 1 : 0, input.photo_attachment_ids ? JSON.stringify(input.photo_attachment_ids) : null, id);
      if (input.lines) this.writeScrapLines(id, input.lines);
    });
    return this.scrapView(id);
  }

  submitScrap(id: number) {
    const s = this.scrap(id);
    if (!SCRAP_EDITABLE.includes(s.status)) throw new FlowError(409, '报废单已提交');
    const lines = this.db.prepare('SELECT * FROM scrap_lines WHERE scrap_id = ?').all(id) as any[];
    if (lines.length === 0) throw new FlowError(400, '请添加报废物料');
    const amount = lines.reduce((sum, l) => sum + Number(l.amount || 0), 0);
    this.tx(() => {
      // 重新校验物料仍在库（退回重提时库存可能已变化）
      this.writeScrapLines(id, lines.map((l) => ({ serial_number: l.serial_number, product_id: l.product_id, warehouse_id: l.warehouse_id, bin_id: l.bin_id, quantity: l.quantity })));
      this.db.prepare(`UPDATE scrap_orders SET status = 'CONFIRMING' WHERE id = ?`).run(id);
      this.confirm.start('SCRAP', id, { submitterId: s.created_by ?? this.me().id, amount, warehouseId: lines[0].warehouse_id, bizNo: s.scrap_no, title: `报废 ${s.scrap_no}（${lines.length} 项）` });
    });
    return this.scrapView(id);
  }

  withdrawScrap(id: number) {
    this.tx(() => this.confirm.withdraw('SCRAP', id));
    return this.scrapView(id);
  }

  /** 撤销：草稿 / 被退回 / 已撤回时，或（旧数据）审批通过但未出库时（原因必填） */
  cancelScrap(id: number, reason: string) {
    const s = this.scrap(id);
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写撤销原因');
    if (!['APPROVED', ...SCRAP_EDITABLE].includes(s.status)) throw new FlowError(409, s.status === 'DONE' ? '已报废出库，不能撤销' : '确认中的报废单请先撤回');
    this.db.prepare(`UPDATE scrap_orders SET status = 'CANCELLED', cancel_reason = ? WHERE id = ?`).run(String(reason).trim(), id);
    return this.scrapView(id);
  }

  /**
   * 确认环节全部通过（或未配置确认环节直接生效）的回调，在确认的同一短事务内：
   * 记为已批准并自动报废出库。出库失败（如期间设备已出库）整个确认回滚，提示退回修改。
   */
  scrapApproved(id: number) {
    this.db.prepare(`UPDATE scrap_orders SET status = 'APPROVED', approved_at = ? WHERE id = ?`).run(nowIso(), id);
    try {
      this.postScrapOut(this.scrap(id));
    } catch (e) {
      if (e instanceof FlowError) throw new FlowError(e.status, `报废出库失败：${e.message}；请退回申请人修改报废单`, e.details);
      throw e;
    }
  }

  /** 补做报废出库：只用于旧数据（审批通过后需手工出库时期留下的“已批准未出库”单据） */
  executeScrap(id: number) {
    const s = this.scrap(id);
    if (s.status !== 'APPROVED') throw new FlowError(409, s.status === 'DONE' ? '已报废出库' : '报废单审批通过后才能出库');
    this.tx(() => this.postScrapOut(s));
    return this.scrapView(id);
  }

  private postScrapOut(s: any) {
    const lines = this.db.prepare('SELECT * FROM scrap_lines WHERE scrap_id = ?').all(s.id) as any[];
    const ledgerLines: LedgerLine[] = lines.map((l) => ({
      product_id: l.product_id, serial_numbers: l.serial_number ? [l.serial_number] : undefined, quantity: l.serial_number ? undefined : Number(l.quantity),
      from: { warehouse_id: l.warehouse_id, bin_id: l.bin_id ?? 0 }, to: null, out_status: 'SCRAP',
    }));
    const posted = this.ledger.postStockDocument({ prefix: 'BF', business_type: 'SCRAP_OUT', direction: 'OUT', ref_type: 'SCRAP', ref_id: s.id, remarks: `报废 ${s.scrap_no}：${s.opinion}`, lines: ledgerLines });
    this.db.prepare(`UPDATE scrap_orders SET status = 'DONE', out_doc_id = ? WHERE id = ?`).run(posted.id, s.id);
    for (const l of lines.filter((x) => x.serial_number)) {
      const d = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(l.serial_number) as any;
      if (d) this.deps.logDevice(d.id, `报废出库 ${posted.doc_no}（${s.scrap_no}）`);
    }
    return posted;
  }

  /** 盘点报损、资产核对确认丢失：已经过确认的直接生成并执行报废 */
  createApprovedScrap(input: { reason_code: string; opinion: string; lines: any[] }, source: string, sourceRef: string) {
    const no = this.ledger.nextDailyNo('scrap_orders', 'scrap_no', 'BF');
    const id = Number(this.db.prepare(`INSERT INTO scrap_orders (scrap_no, reason_code, opinion, source, source_ref, status, created_by, created_at, approved_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?)`)
      .run(no, input.reason_code, input.opinion, source, sourceRef, actorId(), nowIso(), nowIso()).lastInsertRowid);
    this.writeScrapLines(id, input.lines);
    this.postScrapOut(this.scrap(id));
    return id;
  }

  scrapDisposal(id: number, input: { disposal_mode?: string; disposal_date?: string; note?: string }) {
    const s = this.scrap(id);
    if (s.status !== 'DONE') throw new FlowError(409, '报废出库后才能登记处置');
    if (!input.disposal_mode || !String(input.disposal_mode).trim()) throw new FlowError(400, '请填写处置方式');
    this.db.prepare('UPDATE scrap_orders SET disposal_mode = ?, disposal_date = ?, disposal_note = ? WHERE id = ?').run(String(input.disposal_mode).trim(), input.disposal_date || localDate(Date.now()), input.note ?? null, id);
    return this.scrapView(id);
  }

  /** 《报废情况说明》附表（CSV，Excel 可直接打开） */
  scrapExport(id: number): { filename: string; csv: string } {
    const v = this.scrapView(id);
    const rows = [
      ['报废单号', v.scrap_no, '原因', v.reason_code, '鉴定意见', v.opinion],
      ['含数据部件已清除', v.data_cleared ? '是' : '否', '状态', v.status, '处置方式', v.disposal_mode ?? ''],
      [],
      ['序号', '产品型号', '编码', '序列号', '数量', '所在仓库', '账面金额'],
      ...v.lines.map((l: any, i: number) => [i + 1, l.model_name, l.model_code ?? '', l.serial_number ?? '', l.quantity, l.warehouse_name ?? '', l.amount ?? '']),
      [],
      ['申请人', v.created_by_name, '申请时间', String(v.created_at).slice(0, 10)],
      ...((v.confirm?.tasks ?? []) as any[]).filter((t) => ['DONE', 'AUTO_PASSED', 'SKIPPED'].includes(t.status)).map((t) => [t.step_name, t.handler_name, String(t.done_at ?? '').slice(0, 10), t.comment ?? '']),
    ];
    return { filename: `报废情况说明附表-${v.scrap_no}.csv`, csv: toCsv(rows) };
  }

  /** 设备最近一次被看见（巡查、维修、扫码）；年度资产核对用 */
  markSeen(sn: string) {
    this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE serial_number = ?').run(nowIso(), sn);
  }

  /** 到货验收的开箱检查项（前端用） */
  checkItems() {
    return ARRIVAL_CHECK_ITEMS;
  }
}

export const toCsv = (rows: unknown[][]) =>
  '\uFEFF' + rows.map((r) => r.map((c) => {
    const s = c == null ? '' : String(c);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
