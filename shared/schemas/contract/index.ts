import { z } from 'zod';
import {
  CONTRACT_AUDIT_STATUSES,
  validatePurchaseContractDates,
  validateSalesContractDates,
} from '../../domain/business';

// --------------------------------------------
// 合同域 Shared Contracts (唯一事实来源 v0)
// 说明：
// - 先冻结现有接口“实际被前端使用的”字段。
// - schema 同时可供前端表单校验与后端入参校验复用。
// - 数值字段用 z.coerce.number()，前端表单/后端 JSON 都能稳妥解析。
// --------------------------------------------

// 公共：动态字段
export const customFieldsSchema = z.record(z.any()).optional();

// --------------------------------------------
// Contract Lines
// --------------------------------------------
export const contractLineCreateSchema = z.object({
  product_model_id: z.coerce.number().min(1, '请选择产品型号'),
  product_name: z.string().optional(),
  quantity: z.coerce.number().min(1, '数量必须大于0'),
  unit_price: z.coerce.number().min(0, '单价不能为负数'),
});

export const contractLineUpdateSchema = contractLineCreateSchema.partial();

export const contractLineDraftSchema = contractLineCreateSchema.extend({
  id: z.coerce.number().positive().optional(),
});

const contractLinesPayloadSchema = z.array(contractLineDraftSchema)
  .min(1, '至少添加一条合同明细')
  .optional();

const warrantyYearsField = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : v),
  z.coerce.number().min(0, '维保期限不能为负').max(50, '维保期限不能超过 50 年').nullable().optional()
);

// --------------------------------------------
// Purchase Contracts
// --------------------------------------------
const purchaseContractBaseSchema = z.object({
  contract_no: z.string().min(1, '合同编号必填'),
  supplier_id: z.coerce.number().min(1, '请选择供应商'),
  supplier_name: z.string().optional(),
  total_amount: z.coerce.number().min(0.01, '金额必须大于0'),
  adjustment_amount: z.coerce.number().optional(),
  created_at: z.string().min(1, '签订日期必填'),
  warranty_years: warrantyYearsField,
  warranty_start_date: z.string().nullable().optional(),
  warranty_end_date: z.string().nullable().optional(),
  /** 交货期（S2 自动环节“全部入库”的时限可按它计算） */
  delivery_deadline: z.string().optional(),
  notes: z.string().optional(),
  custom_fields: customFieldsSchema,
  lines: contractLinesPayloadSchema,
});

// 合同负责人：仅新建时可指定（默认发起人）；之后通过“移交合同负责人”修改
const contractOwnerField = {
  owner_id: z.preprocess(
    (v) => (v === '' || v === null ? undefined : v),
    z.coerce.number().int().positive('请选择合同负责人').optional()
  ),
};

export const purchaseContractCreateSchema = purchaseContractBaseSchema.extend(contractOwnerField).superRefine((data, ctx) => {
  for (const violation of validatePurchaseContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

export const purchaseContractUpdateSchema = purchaseContractBaseSchema.partial().superRefine((data, ctx) => {
  for (const violation of validatePurchaseContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

export const purchaseContractSchema = purchaseContractBaseSchema.extend({
  id: z.number(),
  goods_amount: z.number().optional(),
  adjustment_amount: z.number().optional(),
  audit_status: z.enum(CONTRACT_AUDIT_STATUSES).optional(),
  approved_at: z.string().nullable().optional(),
  approved_by: z.string().nullable().optional(),
  // 财务金额由“财务登记子域”累加生成，创建/编辑合同不允许手填
  paid_amount: z.number().optional(),
  invoiced_amount: z.number().optional(),
  payment_progress_id: z.string().optional(),
  contract_type_name: z.string().optional(),
  // 执行汇总：由合同明细行计划/执行汇总得出（用于列表筛选/展示）
  planned_quantity: z.number().optional(),
  executed_quantity: z.number().optional(),
  inbound_quantity: z.number().optional(),
  inbound_status: z.string().optional(),
});

// --------------------------------------------
// Sales Contracts
// --------------------------------------------
const salesContractBaseSchema = z.object({
  contract_no: z.string().min(1, '合同编号必填'),
  customer_id: z.coerce.number().min(1, '请选择客户'),
  terminal_customer_id: z.coerce.number().min(1, '请选择终端客户'),
  sign_company_name: z.string().optional(),
  project_name: z.string().min(1, '项目名称必填'),
  total_amount: z.coerce.number().min(0.01, '金额必须大于0'),
  adjustment_amount: z.coerce.number().optional(),
  signed_date: z.string().min(1, '签约日期必填'),
  // 维保期限（年，自验收合格日起算；起止日期由验收通过自动回填）
  warranty_years: warrantyYearsField,
  warranty_start_date: z.string().nullable().optional(),
  warranty_end_date: z.string().nullable().optional(),
  delivery_deadline: z.string().optional(),
  remarks: z.string().optional(),
  custom_fields: customFieldsSchema,
  lines: contractLinesPayloadSchema,
});

export const salesContractCreateSchema = salesContractBaseSchema.extend(contractOwnerField).superRefine((data, ctx) => {
  for (const violation of validateSalesContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

export const salesContractUpdateSchema = salesContractBaseSchema.partial().superRefine((data, ctx) => {
  for (const violation of validateSalesContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

export const salesContractSchema = salesContractBaseSchema.extend({
  id: z.number(),
  terminal_customer_name: z.string().optional(),
  goods_amount: z.number().optional(),
  adjustment_amount: z.number().optional(),
  audit_status: z.enum(CONTRACT_AUDIT_STATUSES).optional(),
  approved_at: z.string().nullable().optional(),
  approved_by: z.string().nullable().optional(),
  // 财务金额由“财务登记子域”累加生成，创建/编辑合同不允许手填
  received_amount: z.number().optional(),
  invoiced_amount: z.number().optional(),
  receivable_amount: z.number().optional(),
  pending_invoice_amount: z.number().optional(),
  receive_progress_id: z.string().optional(),
  invoice_progress_id: z.string().optional(),
  // 执行汇总：由合同明细行计划/执行汇总得出（用于列表筛选/展示）
  planned_quantity: z.number().optional(),
  executed_quantity: z.number().optional(),
  outbound_quantity: z.number().optional(),
  outbound_status: z.string().optional(),
});

// --------------------------------------------
// Stock Inbound / Outbound
// --------------------------------------------
// 序列号物料传 serial_numbers；数量物料（S5）传 quantity。仓库优先 warehouse_id，兼容按名称传 warehouse
export const purchaseInboundSchema = z.object({
  contract_line_id: z.coerce.number().min(1),
  warehouse: z.string().optional(),
  warehouse_id: z.coerce.number().min(1).optional(),
  bin_id: z.coerce.number().min(0).optional(),
  serial_numbers: z.array(z.string().min(1)).optional(),
  quantity: z.coerce.number().positive().optional(),
}).refine((v) => (v.serial_numbers?.length ?? 0) > 0 || v.quantity != null, { message: '请提供序列号或数量', path: ['serial_numbers'] });

export const salesOutboundSchema = z.object({
  contract_line_id: z.coerce.number().min(1),
  serial_numbers: z.array(z.string().min(1)).optional(),
  quantity: z.coerce.number().positive().optional(),
  warehouse_id: z.coerce.number().min(1).optional(),
  bin_id: z.coerce.number().min(0).optional(),
}).refine((v) => (v.serial_numbers?.length ?? 0) > 0 || v.quantity != null, { message: '请提供序列号或数量', path: ['serial_numbers'] });

/** 整单入库 / 出库（WP4）：一次提交合同的多行；没有填写序列号或数量的行跳过 */
export const stockExecBatchLineSchema = z.object({
  contract_line_id: z.coerce.number().min(1),
  serial_numbers: z.array(z.string()).optional(),
  quantity: z.coerce.number().min(0).optional().nullable(),
  warehouse_id: z.coerce.number().min(1).optional().nullable(),
  bin_id: z.coerce.number().min(0).optional().nullable(),
});

export const stockExecBatchSchema = z.object({
  lines: z.array(stockExecBatchLineSchema).min(1, '请至少填写一行'),
  remarks: z.string().max(500).optional().nullable(),
});

export const stockOperationResultSchema = z.object({
  success: z.boolean(),
  count: z.number().optional(),
});

// --------------------------------------------
// Financial Records
// --------------------------------------------
export const paymentCreateSchema = z.object({
  amount: z.coerce.number().min(0.01, '付款金额必须大于0'),
  payment_date: z.string().min(1, '付款日期必填'),
  payment_method: z.string().optional(),
  bank_info: z.string().optional(),
  remarks: z.string().optional(),
  /** 已废弃：操作人取自登录会话，后端忽略该字段 */
  operator: z.string().optional(),
  /** S3：分摊到哪一笔款项（可选） */
  term_id: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().positive().optional()),
});

export const receiptCreateSchema = z.object({
  amount: z.coerce.number().min(0.01, '收款金额必须大于0'),
  receipt_date: z.string().min(1, '收款日期必填'),
  receipt_method: z.string().optional(),
  bank_info: z.string().optional(),
  remarks: z.string().optional(),
  /** 已废弃：操作人取自登录会话，后端忽略该字段 */
  operator: z.string().optional(),
  /** S3：分摊到哪一笔款项（可选） */
  term_id: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().positive().optional()),
});

export const invoiceCreateSchema = z.object({
  contract_type: z.enum(['PURCHASE', 'SALES']),
  invoice_no: z.string().min(1, '发票号必填'),
  amount: z.coerce.number().min(0.01, '发票金额必须大于0'),
  invoice_date: z.string().min(1, '开票/到票日期必填'),
  invoice_type: z.string().optional(),
  remarks: z.string().optional(),
  /** 已废弃：操作人取自登录会话，后端忽略该字段 */
  operator: z.string().optional(),
  /** S3：分摊到哪一笔款项（可选） */
  term_id: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().positive().optional()),
});

export const contractAuditUpdateSchema = z.object({
  audit_status: z.enum(CONTRACT_AUDIT_STATUSES),
  /** 已废弃：操作人取自登录会话，后端忽略该字段 */
  operator: z.string().optional(),
  reason: z.string().optional(),
});

const contractChangeMetaSchema = {
  reason: z.string({
    required_error: '变更原因必填',
    invalid_type_error: '变更原因必填',
  }).trim().min(1, '变更原因必填'),
  /** 已废弃：操作人取自登录会话，后端忽略该字段 */
  operator: z.string().optional(),
};

export const purchaseContractChangeSchema = purchaseContractBaseSchema.partial().extend(contractChangeMetaSchema).superRefine((data, ctx) => {
  for (const violation of validatePurchaseContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

export const salesContractChangeSchema = salesContractBaseSchema.partial().extend(contractChangeMetaSchema).superRefine((data, ctx) => {
  for (const violation of validateSalesContractDates(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [violation.field],
      message: violation.message,
    });
  }
});

// --------------------------------------------
// Operation Results (Create/Update)
// --------------------------------------------
export const contractLineCreateResultSchema = z.object({
  id: z.number(),
  amount: z.number(),
});

export const contractLineUpdateResultSchema = z.object({
  success: z.boolean(),
  amount: z.number(),
});

export const paymentCreateResultSchema = z.object({
  id: z.number(),
  paid_amount: z.number(),
  payment_status: z.string(),
});

export const receiptCreateResultSchema = z.object({
  id: z.number(),
  received_amount: z.number(),
  receipt_status: z.string(),
});

export const invoiceCreateResultSchema = z.object({
  id: z.number(),
  invoiced_amount: z.number(),
  invoice_status: z.string(),
});

// --------------------------------------------
// Export Types
// --------------------------------------------
export type PurchaseContractCreateInput = z.infer<typeof purchaseContractCreateSchema>;
export type PurchaseContractUpdateInput = z.infer<typeof purchaseContractUpdateSchema>;
export type PurchaseContractDTO = z.infer<typeof purchaseContractSchema>;
export type PurchaseContractChangeInput = z.infer<typeof purchaseContractChangeSchema>;

export type SalesContractCreateInput = z.infer<typeof salesContractCreateSchema>;
export type SalesContractUpdateInput = z.infer<typeof salesContractUpdateSchema>;
export type SalesContractDTO = z.infer<typeof salesContractSchema>;
export type SalesContractChangeInput = z.infer<typeof salesContractChangeSchema>;

export type ContractLineCreateInput = z.infer<typeof contractLineCreateSchema>;
export type ContractLineUpdateInput = z.infer<typeof contractLineUpdateSchema>;
export type ContractLineDraftInput = z.infer<typeof contractLineDraftSchema>;

export type PurchaseInboundInput = z.infer<typeof purchaseInboundSchema>;
export type SalesOutboundInput = z.infer<typeof salesOutboundSchema>;
export type StockOperationResult = z.infer<typeof stockOperationResultSchema>;
export type StockExecBatchLineInput = z.infer<typeof stockExecBatchLineSchema>;
export type StockExecBatchInput = z.infer<typeof stockExecBatchSchema>;

export type PaymentCreateInput = z.infer<typeof paymentCreateSchema>;
export type ReceiptCreateInput = z.infer<typeof receiptCreateSchema>;
export type InvoiceCreateInput = z.infer<typeof invoiceCreateSchema>;
export type ContractAuditUpdateInput = z.infer<typeof contractAuditUpdateSchema>;

export type ContractLineCreateResult = z.infer<typeof contractLineCreateResultSchema>;
export type ContractLineUpdateResult = z.infer<typeof contractLineUpdateResultSchema>;
export type PaymentCreateResult = z.infer<typeof paymentCreateResultSchema>;
export type ReceiptCreateResult = z.infer<typeof receiptCreateResultSchema>;
export type InvoiceCreateResult = z.infer<typeof invoiceCreateResultSchema>;
