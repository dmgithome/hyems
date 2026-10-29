// --------------------------------------------
// 序列号录入（WP4）：拆分粘贴 / 扫码枪内容、从系统打印的设备二维码网址里取出 SN、按使用场景判断每个 SN 能不能用。
// 纯函数，前端录入框、设备查询接口、入库重复提示与测试共用。SN 全局唯一（不分物料）。
// --------------------------------------------
import { parseScanText } from './deviceCode';
import { assertDeviceUsable, DEVICE_STATUS_LABELS, locationText } from './inventory';

/**
 * 使用场景：
 * - in：入库（新 SN 可用；已冲红、已退供应商的档案可沿用；其余已存在的不能再入库）
 * - out：出库、借出、领用、预留（在库、所在仓库计入可用、未预留给其他合同；可限定物料、仓库）
 * - stock：调拨、报废、移库（在库即可，不要求仓库计入可用；默认不能是已预留的；可限定物料、仓库）
 * - returned：客户退货（须为已售出的设备）
 * - any：只要求系统里有这台设备（报修等）；可限定物料
 */
export type SerialEntryMode = 'in' | 'out' | 'stock' | 'returned' | 'any';

export const SERIAL_ENTRY_MODES: SerialEntryMode[] = ['in', 'out', 'stock', 'returned', 'any'];

export interface SerialLookupContext {
  mode: SerialEntryMode;
  /** 限定物料（明细行的物料） */
  product_id?: number | null;
  /** 限定物料的名称（只用于提示文字） */
  product_name?: string | null;
  /** 限定所在仓库 */
  warehouse_id?: number | null;
  /** 出库所属销售合同：预留给本合同的设备可以用 */
  contract_id?: number | null;
  /** stock 场景允许已预留的设备（移库换库位不影响预留） */
  allow_reserved?: boolean;
}

/** 设备查询结果里的设备事实（found = false 时其余字段为空） */
export interface SerialFacts {
  serial_number: string;
  found: boolean;
  device_id: number | null;
  product_id: number | null;
  product_name: string | null;
  model_code: string | null;
  track_mode: string | null;
  status_id: string | null;
  status_name: string | null;
  warehouse_id: number | null;
  warehouse_name: string | null;
  warehouse_type: string | null;
  /** 所在仓库是否计入可用（没有仓库按计入可用，与库存账一致） */
  warehouse_counts_available: boolean;
  bin_id: number | null;
  bin_code: string | null;
  /** 设备档案上的位置文本（不在库时的最后位置） */
  location: string | null;
  inbound_at: string | null;
  reserved_for: number | null;
  reserved_contract_no: string | null;
  /** 进行中的退货单号（待处理 / 已收货待检）；查询没带时视为没有 */
  open_return_no?: string | null;
  purchase_contract_id: number | null;
  sales_contract_id: number | null;
  sales_contract_no: string | null;
  customer_id: number | null;
  customer_name: string | null;
  terminal_customer_id: number | null;
  terminal_customer_name: string | null;
}

export interface SerialVerdict {
  ok: boolean;
  /** 不能用的原因 */
  reason: string | null;
  /** 能用时的补充说明（新设备、本合同预留、沿用档案…） */
  note: string | null;
}

export interface SerialLookupRow extends SerialFacts {
  /** 按共用规则能否用于出库、借出、领用、预留（assertDeviceUsable） */
  usable: boolean;
  verdict: SerialVerdict;
}

/** 入库时可沿用的设备档案状态：已冲红、已退回供应商（之后同一 SN 可重新到货） */
export const INBOUND_REUSABLE_STATUSES = ['REVERSED', 'RETURNED'];

/** 一次查询最多的序列号个数 */
export const SERIAL_LOOKUP_MAX = 1000;

// --------------------------------------------
// 拆分与扫码内容
// --------------------------------------------

/** 拆分粘贴内容：换行、逗号、空格、分号分隔 */
export const splitSerialText = (raw: string): string[] =>
  String(raw ?? '').split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean);

/** 单个扫码 / 输入内容 → SN：设备二维码网址取出其中的 SN，微信条码去掉码制前缀，其余原样 */
export const serialFromScan = (token: string): string => {
  const parsed = parseScanText(token);
  return (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim();
};

/**
 * 粘贴 / 扫码枪内容 → 去重后的 SN（保持首次出现顺序）。
 * existing：录入框里已有的 SN；重复的（本次内容内部或与已有重复）计入 duplicates，不再加入。
 */
export function parseSerialEntry(raw: string, existing: readonly string[] = []): { serials: Array<{ sn: string; raw: string }>; duplicates: string[] } {
  const seen = new Set(existing);
  const serials: Array<{ sn: string; raw: string }> = [];
  const duplicates: string[] = [];
  for (const token of splitSerialText(raw)) {
    const sn = serialFromScan(token);
    if (!sn) continue;
    if (seen.has(sn)) {
      duplicates.push(sn);
      continue;
    }
    seen.add(sn);
    serials.push({ sn, raw: token });
  }
  return { serials, duplicates };
}

// --------------------------------------------
// 按场景判断
// --------------------------------------------

export const serialStatusLabel = (d: Pick<SerialFacts, 'status_id' | 'status_name'>) =>
  d.status_name || (d.status_id ? DEVICE_STATUS_LABELS[d.status_id] ?? d.status_id : '未知状态');

/** 设备在哪：在库为仓库 / 库位；已售出为医院（或客户）与合同；其余用档案上的位置 */
export function serialPlaceText(d: SerialFacts): string {
  if (d.status_id === 'STOCK' && d.warehouse_name) return locationText(d.warehouse_name, d.bin_code);
  const party = d.terminal_customer_name || d.customer_name;
  if (d.sales_contract_no || party) return [party, d.sales_contract_no ? `合同 ${d.sales_contract_no}` : ''].filter(Boolean).join(' · ');
  return d.location || (d.warehouse_name ? locationText(d.warehouse_name, d.bin_code) : '');
}

/** “物料，状态，位置”：用于“已存在”等提示 */
export function serialOwnerText(d: SerialFacts): string {
  const place = serialPlaceText(d);
  return [d.product_name || '未知物料', serialStatusLabel(d), place].filter(Boolean).join('，');
}

/** 按共用规则能否用于出库、借出、领用、预留 */
export function serialUsable(d: SerialFacts, forContractId?: number | null): boolean {
  if (!d.found || !d.status_id) return false;
  return assertDeviceUsable(
    {
      status_id: d.status_id, status_name: d.status_name, warehouse_name: d.warehouse_name,
      warehouse_counts_available: d.warehouse_counts_available, reserved_for: d.reserved_for, reserved_contract_no: d.reserved_contract_no,
    },
    forContractId ?? null
  ).length === 0;
}

const ok = (note: string | null = null): SerialVerdict => ({ ok: true, reason: null, note });
const bad = (reason: string): SerialVerdict => ({ ok: false, reason, note: null });

const productMismatch = (d: SerialFacts, ctx: SerialLookupContext): string | null => {
  if (!ctx.product_id || d.product_id === ctx.product_id) return null;
  return `物料为“${d.product_name || '未知物料'}”${ctx.product_name ? `，不是“${ctx.product_name}”` : '，与要求的物料不一致'}`;
};

const warehouseMismatch = (d: SerialFacts, ctx: SerialLookupContext): string | null => {
  if (!ctx.warehouse_id || d.warehouse_id === ctx.warehouse_id) return null;
  const place = d.warehouse_name ? locationText(d.warehouse_name, d.bin_code) : '';
  return place ? `不在所选仓库（在${place}）` : '不在所选仓库';
};

/** 某个 SN 在该场景下能不能用；d 为空或 found = false 表示系统里没有这个 SN */
export function serialVerdict(d: SerialFacts | null | undefined, ctx: SerialLookupContext): SerialVerdict {
  const found = Boolean(d && d.found);
  switch (ctx.mode) {
    case 'in': {
      if (!found) return ok('新设备');
      if (INBOUND_REUSABLE_STATUSES.includes(String(d!.status_id))) return ok(`沿用${serialStatusLabel(d!)}的设备档案`);
      return bad(`已存在：${serialOwnerText(d!)}`);
    }
    case 'out': {
      if (!found) return bad('系统中没有这个序列号');
      const v = assertDeviceUsable(
        {
          status_id: String(d!.status_id), status_name: d!.status_name, warehouse_name: d!.warehouse_name,
          warehouse_counts_available: d!.warehouse_counts_available, reserved_for: d!.reserved_for, reserved_contract_no: d!.reserved_contract_no,
        },
        ctx.contract_id ?? null
      );
      if (v.length) return bad(v[0].message);
      const wrong = productMismatch(d!, ctx) ?? warehouseMismatch(d!, ctx);
      if (wrong) return bad(wrong);
      return ok(d!.reserved_for != null && ctx.contract_id != null && d!.reserved_for === ctx.contract_id ? '本合同预留' : null);
    }
    case 'stock': {
      if (!found) return bad('系统中没有这个序列号');
      if (d!.status_id !== 'STOCK') return bad(`当前为“${serialStatusLabel(d!)}”，不在库`);
      const wrong = warehouseMismatch(d!, ctx) ?? productMismatch(d!, ctx);
      if (wrong) return bad(wrong);
      if (!ctx.allow_reserved && d!.reserved_for != null) return bad(`已预留给合同 ${d!.reserved_contract_no || `#${d!.reserved_for}`}，请先释放`);
      return ok(d!.reserved_for != null ? `已预留给合同 ${d!.reserved_contract_no || `#${d!.reserved_for}`}` : null);
    }
    case 'returned': {
      if (!found) return bad('系统中没有这个序列号');
      if (d!.status_id === 'RMA') return bad('已有退货单在处理');
      if (d!.open_return_no) return bad(`已有退货单 ${d!.open_return_no} 在处理`);
      if (d!.status_id !== 'SOLD') return bad(`当前为“${serialStatusLabel(d!)}”，只有已售出的设备可以退货`);
      const wrong = productMismatch(d!, ctx);
      if (wrong) return bad(wrong);
      return ok(null);
    }
    case 'any':
    default: {
      if (!found) return bad('系统中没有这个序列号');
      const wrong = productMismatch(d!, ctx);
      if (wrong) return bad(wrong);
      return ok(null);
    }
  }
}

/** 查询结果：事实 + 共用可用性 + 场景判断 */
export function toLookupRow(facts: SerialFacts, ctx: SerialLookupContext): SerialLookupRow {
  return { ...facts, usable: serialUsable(facts, ctx.contract_id ?? null), verdict: serialVerdict(facts, ctx) };
}

/** 系统里没有的 SN */
export function missingSerialFacts(sn: string): SerialFacts {
  return {
    serial_number: sn, found: false, device_id: null, product_id: null, product_name: null, model_code: null, track_mode: null,
    status_id: null, status_name: null, warehouse_id: null, warehouse_name: null, warehouse_type: null, warehouse_counts_available: false,
    bin_id: null, bin_code: null, location: null, inbound_at: null, reserved_for: null, reserved_contract_no: null,
    purchase_contract_id: null, sales_contract_id: null, sales_contract_no: null, customer_id: null, customer_name: null,
    terminal_customer_id: null, terminal_customer_name: null,
  };
}

/** 入库 SN 重复（E4）：说明每个 SN 已被哪个物料、什么状态、在哪占用 */
export function duplicateSerialMessage(existing: SerialFacts[]): string {
  return `以下 SN 已存在，无法重复入库：${existing.map((d) => `${d.serial_number}（${serialOwnerText(d)}）`).join('；')}`;
}

/** 校验查询场景入参（接口用） */
export function normalizeLookupContext(raw: unknown): SerialLookupContext {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode = SERIAL_ENTRY_MODES.includes(c.mode as SerialEntryMode) ? (c.mode as SerialEntryMode) : 'any';
  const pos = (v: unknown) => (v === null || v === undefined || v === '' || !(Number(v) > 0) ? null : Number(v));
  return {
    mode,
    product_id: pos(c.product_id),
    product_name: typeof c.product_name === 'string' ? c.product_name : null,
    warehouse_id: pos(c.warehouse_id),
    contract_id: pos(c.contract_id),
    allow_reserved: c.allow_reserved === true,
  };
}
