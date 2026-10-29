// --------------------------------------------
// 序列号查询（WP4）：录入框、设备选择、入库重复提示共用。
// 读设备事实（物料、状态、仓库 / 库位、预留、销售合同与医院），按 shared/domain/serialEntry.ts 判断能否用。
// 只读；销售合同、医院等信息只对数据范围内能看到的设备返回；未启用库位管理时不返回库位编码（位置只显示仓库）。
// --------------------------------------------
import type Database from 'better-sqlite3';
import {
  missingSerialFacts,
  SERIAL_LOOKUP_MAX,
  toLookupRow,
  type SerialFacts,
  type SerialLookupContext,
  type SerialLookupRow,
} from '../../shared/domain/serialEntry';
import { scopeCanSee } from '../auth';
import { FlowError } from '../flow/common';
import { binManagementOn } from './ledger';

const CHUNK = 400;

/** 读一批序列号的设备事实（不做数据范围过滤）；返回 Map<SN, 事实>，没有的 SN 不在 Map 里 */
export function readSerialFacts(db: Database.Database, sns: string[]): Map<string, SerialFacts & { _scope: { purchase_contract_id: number | null; sales_contract_id: number | null; site_location_id: number | null } }> {
  const out = new Map<string, SerialFacts & { _scope: { purchase_contract_id: number | null; sales_contract_id: number | null; site_location_id: number | null } }>();
  const unique = Array.from(new Set(sns.map((s) => String(s).trim()).filter(Boolean)));
  const binsOn = binManagementOn(db);
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK);
    const rows = db.prepare(`
      SELECT d.id, d.serial_number, d.product_model_id, COALESCE(p.model_name, d.model_name) AS product_name, COALESCE(p.model_code, d.model_code) AS model_code,
        COALESCE(p.track_mode, 'SERIAL') AS track_mode, d.status_id, d.status_name, d.warehouse_id, w.name AS warehouse_name, w.type AS warehouse_type,
        COALESCE(w.counts_available, 1) AS counts_available, d.bin_id, b.code AS bin_code, d.location, d.inbound_at,
        r.contract_id AS reserved_for, rc.contract_no AS reserved_contract_no,
        (SELECT ro.rma_no FROM return_orders ro WHERE ro.device_sn = d.serial_number AND ro.status IN ('PENDING', 'RECEIVED') ORDER BY ro.id DESC LIMIT 1) AS open_return_no,
        d.purchase_contract_id, d.sales_contract_id, sc.contract_no AS sales_contract_no, sc.customer_id, sc.sign_company_name AS customer_name,
        sc.terminal_customer_id, sc.terminal_customer_name,
        d.site_location_id, sl.terminal_customer_id AS site_terminal_id, st.name AS site_terminal_name, sl_cust.id AS site_customer_id, sl_cust.name AS site_customer_name
      FROM devices d
      LEFT JOIN products p ON p.id = d.product_model_id
      LEFT JOIN warehouses w ON w.id = d.warehouse_id
      LEFT JOIN warehouse_bins b ON b.id = d.bin_id AND d.bin_id > 0
      LEFT JOIN stock_reservations r ON r.serial_number = d.serial_number AND r.status = 'ACTIVE'
      LEFT JOIN sales_contracts rc ON rc.id = r.contract_id
      LEFT JOIN sales_contracts sc ON sc.id = d.sales_contract_id
      -- 没有销售合同的医院在用设备（期初导入）：医院取安装位置，客户取医院的主客户
      LEFT JOIN site_locations sl ON sl.id = d.site_location_id
      LEFT JOIN companies st ON st.id = sl.terminal_customer_id
      LEFT JOIN companies sl_cust ON sl_cust.id = (SELECT l.customer_id FROM terminal_customer_links l WHERE l.terminal_customer_id = sl.terminal_customer_id ORDER BY l.is_primary DESC, l.id LIMIT 1)
      WHERE d.serial_number IN (${part.map(() => '?').join(',')})
    `).all(...part) as any[];
    for (const r of rows) {
      out.set(r.serial_number, {
        serial_number: r.serial_number, found: true, device_id: r.id,
        product_id: r.product_model_id ?? null, product_name: r.product_name ?? null, model_code: r.model_code ?? null, track_mode: r.track_mode ?? null,
        status_id: r.status_id ?? null, status_name: r.status_name ?? null,
        warehouse_id: r.warehouse_id ?? null, warehouse_name: r.warehouse_name ?? null, warehouse_type: r.warehouse_type ?? null,
        warehouse_counts_available: Boolean(r.counts_available),
        bin_id: r.bin_id ?? null, bin_code: binsOn ? r.bin_code ?? null : null, location: r.location ?? null, inbound_at: r.inbound_at ?? null,
        reserved_for: r.reserved_for ?? null, reserved_contract_no: r.reserved_contract_no ?? null,
        open_return_no: r.open_return_no ?? null,
        purchase_contract_id: r.purchase_contract_id ?? null, sales_contract_id: r.sales_contract_id ?? null, sales_contract_no: r.sales_contract_no ?? null,
        customer_id: r.sales_contract_id ? r.customer_id ?? null : r.site_customer_id ?? null,
        customer_name: r.sales_contract_id ? r.customer_name ?? null : r.site_customer_name ?? null,
        terminal_customer_id: r.sales_contract_id ? r.terminal_customer_id ?? null : r.site_terminal_id ?? null,
        terminal_customer_name: r.sales_contract_id ? r.terminal_customer_name ?? null : r.site_terminal_name ?? null,
        _scope: { purchase_contract_id: r.purchase_contract_id ?? null, sales_contract_id: r.sales_contract_id ?? null, site_location_id: r.site_location_id ?? null },
      });
    }
  }
  return out;
}

/** 数据范围外的设备：不返回合同、客户、医院（物料、状态、位置照常，入库查重、出库可用性需要） */
const hideOutOfScope = (f: SerialFacts & { _scope: { purchase_contract_id: number | null; sales_contract_id: number | null; site_location_id: number | null } }): SerialFacts => {
  const { _scope, ...facts } = f;
  if (scopeCanSee('DEVICE', _scope)) return facts;
  return {
    ...facts, purchase_contract_id: null, sales_contract_id: null, sales_contract_no: null, customer_id: null, customer_name: null,
    terminal_customer_id: null, terminal_customer_name: null,
    location: facts.status_id === 'STOCK' ? facts.location : null,
  };
};

/** POST /api/devices/lookup：按输入顺序返回每个 SN 的事实与判断 */
export function lookupSerials(db: Database.Database, input: unknown, ctx: SerialLookupContext): { context: SerialLookupContext; results: SerialLookupRow[] } {
  if (!Array.isArray(input)) throw new FlowError(400, '请提供序列号列表');
  const sns: string[] = [];
  const seen = new Set<string>();
  for (const v of input) {
    const sn = String(v ?? '').trim();
    if (!sn || seen.has(sn)) continue;
    seen.add(sn);
    sns.push(sn);
  }
  if (sns.length > SERIAL_LOOKUP_MAX) throw new FlowError(400, `一次最多查询 ${SERIAL_LOOKUP_MAX} 个序列号`);
  const facts = readSerialFacts(db, sns);
  return {
    context: ctx,
    results: sns.map((sn) => {
      const f = facts.get(sn);
      return toLookupRow(f ? hideOutOfScope(f) : missingSerialFacts(sn), ctx);
    }),
  };
}
