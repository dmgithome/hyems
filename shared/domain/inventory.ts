// --------------------------------------------
// 仓储规则（S5，纯函数，前后端与测试共用）
// 仓库是主数据；待检、不合格、维修、在途都是仓库，用“是否计入可用”表达能不能用，不新增设备状态。
// --------------------------------------------
import type { RuleViolation } from './org';

export type WarehouseType = 'HQ' | 'SITE_SPARE' | 'INSPECTION' | 'NONCONFORMING' | 'REPAIR' | 'IN_TRANSIT';
export type TrackMode = 'SERIAL' | 'QUANTITY';

export const WAREHOUSE_TYPE_LABELS: Record<WarehouseType, string> = {
  HQ: '常规仓',
  SITE_SPARE: '现场备件仓',
  INSPECTION: '待检区',
  NONCONFORMING: '不合格区',
  REPAIR: '维修区',
  IN_TRANSIT: '在途',
};

export const TRACK_MODE_LABELS: Record<TrackMode, string> = { SERIAL: '序列号', QUANTITY: '数量' };

/** 总仓、现场备件仓计入可用；其余（待检、不合格、维修、在途）不计入 */
export const countsAvailableOf = (type: WarehouseType) => type === 'HQ' || type === 'SITE_SPARE';

/** 系统预置仓库（首次启动幂等写入；名称可改，编码与类型不可改） */
export const SEED_WAREHOUSES: Array<{ code: string; name: string; type: WarehouseType }> = [
  { code: 'WH-001', name: '主仓', type: 'HQ' },
  { code: 'WH-TRANSIT', name: '在途', type: 'IN_TRANSIT' },
  { code: 'WH-INSPECT', name: '待检区', type: 'INSPECTION' },
  { code: 'WH-NG', name: '不合格区', type: 'NONCONFORMING' },
  { code: 'WH-REPAIR', name: '维修区', type: 'REPAIR' },
];

/** 系统仓库只有一个（在途、待检、不合格、维修），不能新建同类型，也不能停用 */
export const SINGLETON_WAREHOUSE_TYPES: WarehouseType[] = ['IN_TRANSIT', 'INSPECTION', 'NONCONFORMING', 'REPAIR'];

export const isSystemWarehouseType = (type: WarehouseType) => SINGLETON_WAREHOUSE_TYPES.includes(type);

// --------------------------------------------
// 库存流水类型
// --------------------------------------------
export const STOCK_MOVEMENT_TYPES: Record<string, string> = {
  PURCHASE_IN: '采购入库',
  SALES_OUT: '销售出库',
  PURCHASE_IN_REVERSAL: '入库冲红',
  SALES_OUT_REVERSAL: '出库冲红',
  LOAN_OUT: '借出出库',
  LOAN_RETURN: '归还入库',
  RETURN_IN: '退货入库',
  // 退货检验（backend/stock/returns.ts）：待检区 → 目标仓库 / 不合格区
  RETURN_PASS: '退货检验合格',
  RETURN_FAIL: '退货检验不合格',
  REPLACE_OUT: '换货出库',
  SCRAP_OUT: '报废出库',
  ARRIVAL_IN: '到货待检',
  INSPECT_PASS: '验收合格',
  INSPECT_FAIL: '验收不合格',
  RETURN_SUPPLIER: '退回供应商',
  CONCESSION_IN: '让步接收',
  TRANSFER_OUT: '调拨发出',
  TRANSFER_IN: '调拨签收',
  TRANSFER_REJECT: '调拨拒收',
  ISSUE_OUT: '领用出库',
  ISSUE_RETURN: '退料入库',
  OLD_PART_IN: '旧件入库',
  STOCKTAKE_GAIN: '盘盈入库',
  STOCKTAKE_LOSS: '盘亏出库',
  LOCATION_ADJUST: '位置 / 状态调整',
  BIN_MOVE: '移库',
  // 期初数据导入（WP3）：在库设备、数量余额入库；医院在用设备入库后随即出库到医院
  OPENING: '期初入库',
  OPENING_OUT: '期初在用',
  // 撤销期初导入（批次撤销）：期初单据的反向单据
  OPENING_REVERSAL: '期初入库冲红',
  OPENING_OUT_REVERSAL: '期初在用冲红',
  REVERSAL: '冲红',
};

export const movementTypeLabel = (code: string) => STOCK_MOVEMENT_TYPES[code] ?? code;

/** 设备状态（S5 新增：已领用、盘亏） */
export const DEVICE_STATUS_LABELS: Record<string, string> = {
  STOCK: '在库',
  SOLD: '已售出',
  LOAN: '借出中',
  RMA: '退货待检',
  SCRAP: '已报废',
  REVERSED: '已冲红',
  ISSUED: '已领用',
  LOST: '盘亏',
};

// --------------------------------------------
// 仓库与产品设置
// --------------------------------------------
export function validateWarehouseInput(input: {
  code?: unknown;
  name?: unknown;
  type?: unknown;
  terminal_customer_id?: unknown;
  manager_ids?: unknown;
}, opts: { creating: boolean }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (opts.creating) {
    if (!Object.keys(WAREHOUSE_TYPE_LABELS).includes(String(input.type))) v.push({ field: 'type', message: '请选择仓库类型' });
    else if (SINGLETON_WAREHOUSE_TYPES.includes(input.type as WarehouseType) || input.type === 'IN_TRANSIT') {
      v.push({ field: 'type', message: `${WAREHOUSE_TYPE_LABELS[input.type as WarehouseType]}由系统预置，不能新建` });
    }
  }
  if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim())) v.push({ field: 'name', message: '请填写仓库名称' });
  if (opts.creating && input.type === 'SITE_SPARE' && !(Number(input.terminal_customer_id) > 0)) {
    v.push({ field: 'terminal_customer_id', message: '现场备件仓必须选择所属终端客户' });
  }
  if (input.manager_ids !== undefined && (!Array.isArray(input.manager_ids) || input.manager_ids.some((id) => !(Number(id) > 0)))) {
    v.push({ field: 'manager_ids', message: '负责人格式不正确' });
  }
  return v;
}

/** 停用：仍有库存或未完成单据时禁止；系统仓库不能停用 */
export function validateWarehouseDisable(w: { type: WarehouseType; name: string }, usage: { stock: number; openDocs: number }): RuleViolation[] {
  if (w.type === 'IN_TRANSIT' || SINGLETON_WAREHOUSE_TYPES.includes(w.type)) return [{ field: 'status', message: `${w.name}为系统仓库，不能停用` }];
  if (usage.stock > 0) return [{ field: 'status', message: `${w.name}还有 ${usage.stock} 件库存，不能停用` }];
  if (usage.openDocs > 0) return [{ field: 'status', message: `${w.name}还有 ${usage.openDocs} 张未完成的调拨或盘点，不能停用` }];
  return [];
}

/** 管理方式：成品只能按序列号；已有库存或单据后不能修改 */
export function validateTrackModeChange(
  product: { material_attribute?: string | null; track_mode?: string | null },
  next: unknown,
  hasStockOrDocs: boolean
): RuleViolation[] {
  if (next === undefined || next === null) return [];
  if (next !== 'SERIAL' && next !== 'QUANTITY') return [{ field: 'track_mode', message: '管理方式只能是序列号或数量' }];
  if (next === (product.track_mode || 'SERIAL')) return [];
  if (next === 'QUANTITY' && (product.material_attribute || 'FINISHED') === 'FINISHED') return [{ field: 'track_mode', message: '成品只能按序列号管理' }];
  if (hasStockOrDocs) return [{ field: 'track_mode', message: '已有库存或单据，不能修改管理方式' }];
  return [];
}

export function validateStockSettings(input: { safety_qty?: unknown; max_qty?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  const num = (x: unknown) => (x === null || x === undefined || x === '' ? null : Number(x));
  const safety = num(input.safety_qty);
  const max = num(input.max_qty);
  if (safety != null && !(safety >= 0)) v.push({ field: 'safety_qty', message: '安全库存不能为负' });
  if (max != null && !(max >= 0)) v.push({ field: 'max_qty', message: '最高库存不能为负' });
  if (safety != null && max != null && max > 0 && safety > max) v.push({ field: 'max_qty', message: '最高库存不能小于安全库存' });
  return v;
}

// --------------------------------------------
// 可用量与预留（Property 4）
// --------------------------------------------
/** 可用 = 计入可用仓库的在库 − 有效预留；不计入可用的仓库为 0 */
export function availableQuantity(onHand: number, reserved: number, countsAvailable: boolean): number {
  return countsAvailable ? Math.max(0, onHand - reserved) : 0;
}

/**
 * 预留数量校验：不超过“明细数量 − 已出库 − 已有有效预留”与可用库存。
 * lineRemaining：明细数量 − 已出库；alreadyReserved：本明细已有的有效预留。
 */
export function validateReservation(input: { lineRemaining: number; available: number; alreadyReserved: number; qty: number }): RuleViolation[] {
  if (!(input.qty > 0)) return [{ field: 'quantity', message: '预留数量必须大于 0' }];
  const unreserved = Math.max(0, input.lineRemaining - input.alreadyReserved);
  const max = Math.min(unreserved, Math.max(0, input.available));
  if (input.qty > max) {
    return [{ field: 'quantity', message: `最多还能预留 ${max}（未出库未预留 ${unreserved}，可用 ${Math.max(0, input.available)}）` }];
  }
  return [];
}

/** 自动选号：按入库先后（先进先出），同日按序列号 */
export function pickReservationSerials(candidates: Array<{ serial_number: string; inbound_at?: string | null }>, n: number): string[] {
  return [...candidates]
    .sort((a, b) => String(a.inbound_at || '').localeCompare(String(b.inbound_at || '')) || a.serial_number.localeCompare(b.serial_number))
    .slice(0, Math.max(0, n))
    .map((c) => c.serial_number);
}

/** 缺口提示：可用不足时给出缺口与采购在途 */
export function shortageHint(need: number, available: number, purchaseOnWay: number): string | null {
  const gap = need - Math.max(0, available);
  if (gap <= 0) return null;
  return `可用库存不足，缺 ${gap}${purchaseOnWay > 0 ? `，采购在途 ${purchaseOnWay}` : '，无采购在途'}`;
}

/**
 * 设备能否用于出库、借出、领用、预留：在库、所在仓库计入可用、未被其他合同预留。
 * forContractId：本次出库所属销售合同（预留给本合同的设备可以出库）。
 */
export function assertDeviceUsable(
  device: {
    serial_number?: string;
    status_id: string;
    status_name?: string | null;
    warehouse_name?: string | null;
    warehouse_counts_available: boolean;
    reserved_for?: number | null;
    reserved_contract_no?: string | null;
  },
  forContractId?: number | null
): RuleViolation[] {
  const sn = device.serial_number ? `${device.serial_number} ` : '';
  if (device.status_id !== 'STOCK') return [{ field: 'serial_numbers', message: `${sn}当前为“${device.status_name || device.status_id}”，不在库` }];
  if (!device.warehouse_counts_available) return [{ field: 'serial_numbers', message: `${sn}设备在${device.warehouse_name || '不可用仓库'}，暂不可用` }];
  if (device.reserved_for != null && device.reserved_for !== forContractId) {
    return [{ field: 'serial_numbers', message: `${sn}设备已预留给合同 ${device.reserved_contract_no || `#${device.reserved_for}`}` }];
  }
  return [];
}

// --------------------------------------------
// 调拨（Property 5）
// --------------------------------------------
export type TransferStatus = 'DRAFT' | 'IN_TRANSIT' | 'PARTIAL' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  DRAFT: '草稿',
  IN_TRANSIT: '在途',
  PARTIAL: '部分签收',
  RECEIVED: '已签收',
  REJECTED: '已拒收',
  CANCELLED: '已撤销',
};

export function validateTransferInput(input: { from_warehouse_id?: unknown; to_warehouse_id?: unknown; reason?: unknown; lines?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!(Number(input.from_warehouse_id) > 0)) v.push({ field: 'from_warehouse_id', message: '请选择源仓库' });
  if (!(Number(input.to_warehouse_id) > 0)) v.push({ field: 'to_warehouse_id', message: '请选择目标仓库' });
  if (Number(input.from_warehouse_id) > 0 && Number(input.from_warehouse_id) === Number(input.to_warehouse_id)) v.push({ field: 'to_warehouse_id', message: '源仓库与目标仓库不能相同' });
  if (typeof input.reason !== 'string' || !input.reason.trim()) v.push({ field: 'reason', message: '请填写调拨原因' });
  if (!Array.isArray(input.lines) || input.lines.length === 0) v.push({ field: 'lines', message: '请添加调拨物料' });
  return v;
}

/** 签收：本次签收 + 拒收 + 已签收 + 已拒收 ≤ 发出；有拒收或少收时原因必填 */
export function validateTransferReceive(
  line: { quantity: number; received: number; rejected: number },
  receive: number,
  reject: number,
  reason?: string | null
): RuleViolation[] {
  if (!(receive >= 0) || !(reject >= 0)) return [{ field: 'lines', message: '签收与拒收数量不能为负' }];
  if (line.received + line.rejected + receive + reject > line.quantity) return [{ field: 'lines', message: '签收与拒收合计不能超过发出数量' }];
  if (reject > 0 && (!reason || !String(reason).trim())) return [{ field: 'reason', message: '请填写原因' }];
  return [];
}

/** 签收后的单据状态：全部处理完 → 已签收（全拒为已拒收）；否则部分签收 */
export function transferStatusAfter(lines: Array<{ quantity: number; received: number; rejected: number }>): TransferStatus {
  const total = lines.reduce((s, l) => s + l.quantity, 0);
  const received = lines.reduce((s, l) => s + l.received, 0);
  const rejected = lines.reduce((s, l) => s + l.rejected, 0);
  if (received + rejected < total) return received + rejected > 0 ? 'PARTIAL' : 'IN_TRANSIT';
  return received === 0 ? 'REJECTED' : 'RECEIVED';
}

/** 发出即签收：发出人本身就是目标仓库负责人（自己发、自己签没有意义），发出时直接签收全部 */
export const transferAutoReceives = (senderId: number | null | undefined, targetManagerIds: readonly number[]) =>
  senderId != null && senderId > 0 && targetManagerIds.includes(senderId);

// --------------------------------------------
// 移库：同一仓库内换库位，一步完成（不经在途、不需要签收）
// --------------------------------------------
export function validateBinMoveInput(input: { warehouse_id?: unknown; to_bin_id?: unknown; serial_numbers?: unknown; lines?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!(Number(input.warehouse_id) > 0)) v.push({ field: 'warehouse_id', message: '请选择仓库' });
  if (input.to_bin_id != null && input.to_bin_id !== '' && !(Number(input.to_bin_id) >= 0)) v.push({ field: 'to_bin_id', message: '目标库位不合法' });
  const serials = Array.isArray(input.serial_numbers) ? input.serial_numbers.map((s) => String(s ?? '').trim()).filter(Boolean) : [];
  const lines = Array.isArray(input.lines) ? (input.lines as any[]) : [];
  if (serials.length === 0 && lines.length === 0) v.push({ field: 'lines', message: '请添加要移库的物料' });
  lines.forEach((l, i) => {
    if (!(Number(l?.product_id) > 0)) v.push({ field: `lines[${i}].product_id`, message: `第 ${i + 1} 行：请选择物料` });
    if (!(Number(l?.quantity) > 0)) v.push({ field: `lines[${i}].quantity`, message: `第 ${i + 1} 行：数量必须大于 0` });
    if (Number(l?.from_bin_id || 0) === Number(input.to_bin_id || 0)) v.push({ field: `lines[${i}].from_bin_id`, message: `第 ${i + 1} 行：原库位与目标库位相同` });
  });
  return v;
}

// --------------------------------------------
// 领用、退料、旧件
// --------------------------------------------
export type IssuePurpose = 'REPAIR' | 'OTHER';
export type OldPartDisposal = 'NONE' | 'REPAIR' | 'SCRAP' | 'RETURN_SUPPLIER';

export const OLD_PART_DISPOSAL_LABELS: Record<OldPartDisposal, string> = {
  NONE: '无旧件',
  REPAIR: '返修',
  SCRAP: '报废',
  RETURN_SUPPLIER: '退供应商',
};

export const ISSUE_STATUS_LABELS: Record<string, string> = {
  ISSUED: '已领用',
  PARTIAL_RETURNED: '部分退料',
  RETURNED: '已全部退料',
  REVERSED: '已冲红',
};

export function validateIssueInput(input: { warehouse_id?: unknown; purpose?: unknown; repair_ticket_id?: unknown; purpose_text?: unknown; lines?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!(Number(input.warehouse_id) > 0)) v.push({ field: 'warehouse_id', message: '请选择领用仓库' });
  if (input.purpose !== 'REPAIR' && input.purpose !== 'OTHER') v.push({ field: 'purpose', message: '请选择用途' });
  if (input.purpose === 'REPAIR' && !(Number(input.repair_ticket_id) > 0)) v.push({ field: 'repair_ticket_id', message: '维修领用必须关联维修工单' });
  if (input.purpose === 'OTHER' && (typeof input.purpose_text !== 'string' || !input.purpose_text.trim())) v.push({ field: 'purpose_text', message: '请填写用途' });
  if (!Array.isArray(input.lines) || input.lines.length === 0) v.push({ field: 'lines', message: '请添加领用物料' });
  else {
    (input.lines as any[]).forEach((l, i) => {
      if (l?.old_part_disposal && !Object.keys(OLD_PART_DISPOSAL_LABELS).includes(l.old_part_disposal)) v.push({ field: `lines[${i}].old_part_disposal`, message: '旧件去向不合法' });
      if (l?.old_part_disposal && l.old_part_disposal !== 'NONE' && input.purpose !== 'REPAIR') v.push({ field: `lines[${i}].old_part_disposal`, message: '只有维修领用可以登记旧件' });
    });
  }
  return v;
}

/** 退料：不超过“领用 − 已退” */
export function validateIssueReturn(line: { quantity: number; returned: number }, qty: number): RuleViolation[] {
  if (!(qty > 0)) return [{ field: 'quantity', message: '退料数量必须大于 0' }];
  if (line.returned + qty > line.quantity) return [{ field: 'quantity', message: `最多还能退 ${Math.max(0, line.quantity - line.returned)}` }];
  return [];
}

export function issueStatusOf(lines: Array<{ quantity: number; returned: number }>): 'ISSUED' | 'PARTIAL_RETURNED' | 'RETURNED' {
  const total = lines.reduce((s, l) => s + l.quantity, 0);
  const returned = lines.reduce((s, l) => s + l.returned, 0);
  if (returned <= 0) return 'ISSUED';
  return returned >= total ? 'RETURNED' : 'PARTIAL_RETURNED';
}

// --------------------------------------------
// 报废
// --------------------------------------------
export type ScrapReason = 'DAMAGED' | 'DISCONTINUED' | 'STOCKTAKE_LOSS' | 'EXPIRED' | 'OTHER';
export type ScrapStatus = 'DRAFT' | 'CONFIRMING' | 'APPROVED' | 'DONE' | 'RETURNED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED';

export const SCRAP_REASON_LABELS: Record<ScrapReason, string> = {
  DAMAGED: '损坏无法修复',
  DISCONTINUED: '停产换代',
  STOCKTAKE_LOSS: '盘亏',
  EXPIRED: '超期',
  OTHER: '其他',
};

export const SCRAP_STATUS_LABELS: Record<ScrapStatus, string> = {
  DRAFT: '草稿',
  CONFIRMING: '确认中',
  APPROVED: '已批准',
  DONE: '已报废出库',
  RETURNED: '已退回',
  REJECTED: '不同意',
  WITHDRAWN: '已撤回',
  CANCELLED: '已撤销',
};

export function validateScrapInput(input: { reason_code?: unknown; opinion?: unknown; lines?: unknown }): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!Object.keys(SCRAP_REASON_LABELS).includes(String(input.reason_code))) v.push({ field: 'reason_code', message: '请选择报废原因' });
  if (typeof input.opinion !== 'string' || !input.opinion.trim()) v.push({ field: 'opinion', message: '请填写鉴定意见' });
  if (!Array.isArray(input.lines) || input.lines.length === 0) v.push({ field: 'lines', message: '请添加报废物料' });
  return v;
}

/** 可编辑（含重提）的报废状态 */
export const SCRAP_EDITABLE: ScrapStatus[] = ['DRAFT', 'RETURNED', 'WITHDRAWN'];

// --------------------------------------------
// 到货验收
// --------------------------------------------
export const ARRIVAL_CHECK_ITEMS = [
  { code: 'APPEARANCE', label: '外观完好' },
  { code: 'ACCESSORIES', label: '配件齐全' },
  { code: 'CERTIFICATE', label: '合格证明' },
  { code: 'POWER_ON', label: '通电自检' },
] as const;

/** 整机合格须四项开箱检查全部通过；不合格须写原因 */
export function validateInspectionResult(input: {
  result?: unknown;
  is_finished: boolean;
  checks?: Record<string, boolean> | null;
  reason?: unknown;
  target_warehouse_id?: unknown;
}): RuleViolation[] {
  if (input.result !== 'PASS' && input.result !== 'FAIL') return [{ field: 'result', message: '请选择验收结论' }];
  if (input.result === 'PASS') {
    if (input.is_finished) {
      const missing = ARRIVAL_CHECK_ITEMS.filter((c) => !input.checks?.[c.code]).map((c) => c.label);
      if (missing.length) return [{ field: 'checks', message: `整机合格须完成开箱检查：${missing.join('、')}` }];
    }
    if (!(Number(input.target_warehouse_id) > 0)) return [{ field: 'target_warehouse_id', message: '请选择合格后放入的仓库' }];
    return [];
  }
  if (typeof input.reason !== 'string' || !input.reason.trim()) return [{ field: 'reason', message: '请填写不合格原因' }];
  return [];
}

// --------------------------------------------
// 库龄、呆滞
// --------------------------------------------
export const STALE_DAYS = 180;

export function stockAgeDays(inboundAt: string | null | undefined, today: string): number | null {
  if (!inboundAt) return null;
  const a = Date.parse(`${String(inboundAt).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** 库存流水中的位置文本：仓库名 + 库位 */
export const locationText = (warehouseName: string | null | undefined, binCode?: string | null) =>
  [warehouseName || '', binCode || ''].filter(Boolean).join(' / ');

// --------------------------------------------
// 库位管理开关：默认不启用，库存只分仓库
// 不启用时：接口收到的库位一律按 0（不分库位），数量物料按仓库合计出库（各库位余额都能用），
// 已有数据里的库位保留但不显示、不参与判断；移库（同一仓库内换库位）不可用。
// --------------------------------------------
/** system_settings 键：'1' 启用；不设或 '0' 不启用（默认） */
export const BIN_MANAGEMENT_SETTING = 'bin_management';

export const binManagementEnabled = (value: unknown) => String(value ?? '').trim() === '1';

/** 实际使用的库位：未启用时一律 0 */
export const effectiveBinId = (binId: unknown, enabled: boolean): number => (enabled ? Number(binId) || 0 : 0);

export const BIN_MANAGEMENT_OFF_TEXT = '未启用库位管理，可在仓储设置中开启';

/** 设备的位置文本：在库设备取所在仓库（启用库位管理时加库位），其余用档案上的位置 */
export const devicePlaceText = (
  d: { status_id?: string | null; warehouse_name?: string | null; bin_code?: string | null; location?: string | null },
  binsOn: boolean
): string => (d.status_id === 'STOCK' && d.warehouse_name ? locationText(d.warehouse_name, binsOn ? d.bin_code : null) : d.location || '');

/** 关闭开关时的提示：已有库存放在库位上时，关闭后这些库存按所在仓库管理（库位不再显示） */
export function binManagementOffWarning(stockInBins: number): string | null {
  return stockInBins > 0 ? `还有 ${stockInBins} 件库存记在库位上；关闭后按所在仓库管理，库位不再显示、不参与出入库和盘点` : null;
}

/**
 * 不分库位时数量物料从某仓库扣减：先扣“不分库位”（0）的余额，再按库位顺序扣其他库位。
 * 返回每个库位扣多少；合计不够时返回 null。
 */
export function planWarehouseDeduction(balances: Array<{ bin_id: number; quantity: number }>, qty: number): Array<{ bin_id: number; take: number }> | null {
  const rows = balances
    .filter((b) => Number(b.quantity) > 1e-9)
    .sort((a, b) => (a.bin_id === 0 ? -1 : b.bin_id === 0 ? 1 : a.bin_id - b.bin_id));
  const total = rows.reduce((s, b) => s + Number(b.quantity), 0);
  if (!(qty > 0) || total + 1e-9 < qty) return null;
  const out: Array<{ bin_id: number; take: number }> = [];
  let left = qty;
  for (const b of rows) {
    if (left <= 1e-9) break;
    const take = Math.min(Number(b.quantity), left);
    out.push({ bin_id: b.bin_id, take: Math.round(take * 1e6) / 1e6 });
    left = Math.round((left - take) * 1e6) / 1e6;
  }
  return out;
}

// --------------------------------------------
// 功能区管理开关：默认不启用，界面聚焦多仓管理（常规仓、现场备件仓）
// 底层仍保留系统功能区（在途、待检区、不合格区、维修区）作为内部过账科目，不破坏调拨/退货/维修平账；
// 关闭时默认隐藏 0 库存的系统功能区，有非零库存时仍会保留提示与展示入口，避免黑箱丢账。
// --------------------------------------------
/** system_settings 键：'1' 启用；不设或 '0' 不启用（默认） */
export const ZONE_MANAGEMENT_SETTING = 'zone_management';

export const zoneManagementEnabled = (value: unknown) => String(value ?? '').trim() === '1';

export const ZONE_MANAGEMENT_OFF_TEXT = '未启用功能区管理，可在仓储设置中开启';

/** 关闭开关时的提示：系统功能区上仍有库存时提示用户仍可通过库存总览或展开项查看 */
export function zoneManagementOffWarning(stockInZones: number): string | null {
  return stockInZones > 0
    ? `当前有 ${stockInZones} 件库存位于待检 / 不合格 / 维修 / 在途功能区；关闭后仓库列表默认隐藏这些系统区域（有库存的仍会提示查看），不影响在途调拨、退货和维修业务`
    : null;
}

/** 仓库管理页展示过滤：功能区关闭时默认只列业务仓；勾选查看非零系统区时可展开 */
export function filterVisibleWarehouses<T extends { status: string; type: WarehouseType; system?: boolean; stock_quantity?: number }>(
  list: T[],
  opts: { showDisabled: boolean; zonesOn: boolean; showNonZeroZones?: boolean }
): T[] {
  return list.filter((w) => {
    if (!opts.showDisabled && w.status !== 'ACTIVE') return false;
    const isSys = w.system ?? isSystemWarehouseType(w.type);
    if (!isSys || opts.zonesOn) return true;
    return Boolean(opts.showNonZeroZones) && Number(w.stock_quantity ?? 0) > 0;
  });
}

/** 库存总览中 4 个功能区列的显隐口径：功能区开启时全显示；关闭时仅显示合计大于 0 的列 */
export function visibleZoneColumns(
  totals: { inspecting: number; nonconforming: number; inRepair: number; inTransit: number },
  zonesOn: boolean
) {
  return {
    inspecting: zonesOn || totals.inspecting > 0,
    nonconforming: zonesOn || totals.nonconforming > 0,
    inRepair: zonesOn || totals.inRepair > 0,
    inTransit: zonesOn || totals.inTransit > 0,
  };
}
