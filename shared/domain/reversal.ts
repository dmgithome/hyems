// --------------------------------------------
// 冲销、红冲、冲红的前置校验（S3，纯函数）
// 已确认的财务与执行记录只追加：错了用反向记录更正，原记录不改不删。
// --------------------------------------------
import type { RuleViolation } from './org';

/** OPENING：期初数据导入写入的已收付款、发票（WP3），与正常记录一样计入合计、可冲销 */
export type FinancialRecordKind = 'NORMAL' | 'REVERSAL' | 'RETURN_DEDUCTION' | 'OPENING';

export const RECORD_KIND_LABELS: Record<FinancialRecordKind, string> = {
  NORMAL: '正常',
  REVERSAL: '冲销',
  RETURN_DEDUCTION: '退货抵扣',
  OPENING: '期初',
};

export interface FinanceReversalViolation extends RuleViolation {
  /** 409：状态冲突（已冲销）；其余 400 */
  conflict?: boolean;
}

export function validateFinanceReversal(
  record: { record_kind?: string | null; reversed_by_id?: number | null; reversed_at?: string | null; amount: number; confirm_status?: string | null },
  input: { reason?: string | null; red_invoice_no?: string | null; isInvoice: boolean }
): FinanceReversalViolation[] {
  const kind = (record.record_kind || 'NORMAL') as FinancialRecordKind;
  if (kind === 'REVERSAL') return [{ field: 'id', message: input.isInvoice ? '红冲记录不能再红冲' : '冲销记录不能再冲销' }];
  if (kind === 'RETURN_DEDUCTION') return [{ field: 'id', message: '退货抵扣记录不能冲销，请在退货单处理' }];
  if (record.reversed_by_id) {
    return [{ field: 'id', message: `该记录已于 ${record.reversed_at ? record.reversed_at.slice(0, 10) : '之前'}${input.isInvoice ? '红冲' : '冲销'}`, conflict: true }];
  }
  if (record.confirm_status && record.confirm_status !== 'CONFIRMED') {
    return [{ field: 'id', message: '未确认到账的收款不能冲销，请财务先确认或退回', conflict: true }];
  }
  const v: FinanceReversalViolation[] = [];
  if (!(Number(record.amount) > 0)) v.push({ field: 'amount', message: '只能冲销金额为正的记录' });
  if (!input.reason || !String(input.reason).trim()) v.push({ field: 'reason', message: '请填写原因' });
  if (input.isInvoice && (!input.red_invoice_no || !String(input.red_invoice_no).trim())) v.push({ field: 'red_invoice_no', message: '请填写红字发票号' });
  return v;
}

export interface StockReversalDevice {
  serial_number: string;
  status_id: string;
  status_name?: string | null;
  /** 出库冲红：设备当前关联的销售合同 */
  sales_contract_id?: number | null;
  /** 冲红单据之后是否有出库、借出、维修、退货、报废等后续单据 */
  downstream?: string[];
  /** S5：客户已签收 */
  signed_off?: boolean;
}

/**
 * 冲红前置（Property 6）：被冲的序列号属于原单且未冲过；
 * 入库冲红要求设备仍在库且无后续单据；出库冲红要求设备仍为该合同已售出、无后续单据、未签收。
 */
export function validateStockReversal(
  doc: { business_type: string; contract_id: number | null },
  items: Array<{ serial_number: string; reversed_at?: string | null }>,
  devices: StockReversalDevice[],
  direction: 'IN' | 'OUT',
  reason?: string | null
): RuleViolation[] {
  const v: RuleViolation[] = [];
  const expected = direction === 'IN' ? 'PURCHASE_IN' : 'SALES_OUT';
  if (doc.business_type !== expected) return [{ field: 'document', message: '只能冲红采购入库单或销售出库单' }];
  if (!reason || !String(reason).trim()) v.push({ field: 'reason', message: '请填写冲红原因' });
  if (items.length === 0) v.push({ field: 'serial_numbers', message: '请选择要冲红的序列号' });
  const reversed = items.filter((i) => i.reversed_at).map((i) => i.serial_number);
  if (reversed.length) v.push({ field: 'serial_numbers', message: `以下序列号已冲红过：${reversed.join('、')}` });

  const bySn = new Map(devices.map((d) => [d.serial_number, d]));
  const blocked: string[] = [];
  for (const item of items) {
    if (item.reversed_at) continue;
    const d = bySn.get(item.serial_number);
    if (!d) {
      blocked.push(`${item.serial_number}（设备档案不存在）`);
      continue;
    }
    if (direction === 'IN') {
      if (d.status_id !== 'STOCK') blocked.push(`${d.serial_number}（${d.status_name || d.status_id}）`);
      else if (d.downstream?.length) blocked.push(`${d.serial_number}（已有${d.downstream.join('、')}）`);
    } else {
      if (d.signed_off) blocked.push(`${d.serial_number}（客户已签收）`);
      else if (d.status_id !== 'SOLD' || d.sales_contract_id !== doc.contract_id) blocked.push(`${d.serial_number}（${d.status_name || d.status_id}）`);
      else if (d.downstream?.length) blocked.push(`${d.serial_number}（已有${d.downstream.join('、')}）`);
    }
  }
  if (blocked.length) {
    v.push({
      field: 'serial_numbers',
      message: direction === 'IN'
        ? `以下设备已不在库或已有后续单据，不能冲红：${blocked.join('、')}`
        : `以下设备已有后续单据或已签收，不能冲红，请走退货流程：${blocked.join('、')}`,
    });
  }
  return v;
}
