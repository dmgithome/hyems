
import {
  calculateLineAmount as calculateSharedLineAmount,
  calculatePaymentStatus as calculateSharedPaymentStatus,
  calculateReceiptStatus as calculateSharedReceiptStatus,
  calculateSuggestedDeduction as calculateSharedSuggestedDeduction,
} from './shared/domain/business';
import type { TriggerEvent as TermTriggerEvent, InvoiceRule as TermInvoiceRule, TermStatus as TermStatusCode } from './shared/domain/paymentTerms';
import type { WarehouseType, TrackMode, TransferStatus, OldPartDisposal, ScrapReason, ScrapStatus } from './shared/domain/inventory';
import type { StocktakeKind, StocktakeStatus, StocktakeDiffType, DiffReasonCode, DiffAction } from './shared/domain/stocktake';
import type { ConfirmBizType, ConfirmHandlerType, ConfirmStatus, ConfirmStepConfig } from './shared/domain/confirmFlow';
import type { AcceptanceTest, CheckKind, DeptType, DeviceCategory, OpenItem, OperationStatus, QuizAnswerDetail, QuizQuestion, ResultType, Severity, SopGuide } from './shared/domain/siteOps';
import type { RepairMode, SlaPart } from './shared/domain/repairSla';
import type { AssessmentCell, CellStatus, Metric } from './shared/domain/assessment';

// Enum Types
export enum StockMovementType {
  PURCHASE_IN = 'PURCHASE_IN',
  SALES_OUT = 'SALES_OUT',
  RETURN_IN = 'RETURN_IN', // Customer Return
  REPAIR_OUT = 'REPAIR_OUT',
  REPAIR_IN = 'REPAIR_IN',
  LOAN_OUT = 'LOAN_OUT', // Lending/Demo out
  LOAN_RETURN = 'LOAN_RETURN', // Lending return
  REPLACE_OUT = 'REPLACE_OUT' // RMA Replacement sent out
}

export interface BOMItem {
  material_id: number;
  material_name: string;
  quantity: number;
}

// Data Interfaces
export interface ProductModel {
  id: number;
  model_code: string;
  version: string;
  model_name: string;
  manufacturer?: string; 
  specs?: string; 
  description?: string; 
  
  // New: Costing
  standard_price?: number; // 标准成本/单价

  // Material Properties
  material_attribute?: 'FINISHED' | 'PART'; // FINISHED=成品, PART=原材料/子件
  bom?: BOMItem[]; // Only relevant if FINISHED

  // 库存设置（S5）：管理方式（成品只能按序列号）、单位、安全 / 最高库存
  track_mode?: TrackMode;
  unit?: string | null;
  safety_qty?: number | null;
  max_qty?: number | null;

  // 现场运维（S6）：设备类别，决定巡查检查项与计划规则
  device_category?: DeviceCategory | null;
}

export interface Company {
  id: number;
  name: string;
  unified_social_credit_code?: string;
  contact_name?: string;
  contact_phone?: string;
  company_type_name?: string;  // 派生显示值，不作为事实源
  type_code?: string;          // 类型事实字段，用于过滤和业务逻辑
  
  // New Fields
  qualification_pdf?: string; // Mock URL
  picture?: string; // Mock URL
  invoice_info?: string; // 开票信息
  payment_info?: string; // 付款信息
  notes?: string;
  address?: string; // 地址（终端客户使用）

  // Dynamic Fields
  custom_fields?: Record<string, any>;

  // 终端客户关联信息（仅 type_code='TERMINAL_CUSTOMER' 时有值）
  // Requirements: 1.2, 2.3
  linked_customers?: LinkedCustomer[];
  primary_customer_name?: string;
}

/**
 * 关联客户信息
 * Requirements: 2.3
 */
export interface LinkedCustomer {
  customer_id: number;
  customer_name: string;
  is_primary: boolean;
}

/**
 * 合作伙伴创建/更新输入类型
 * Requirements: 2.1, 2.3
 */
export interface CompanyInput {
  name: string;
  type_code?: string;
  contact_name?: string;
  contact_phone?: string;
  unified_social_credit_code?: string;
  invoice_info?: string;
  payment_info?: string;
  address?: string;
  notes?: string;
  custom_fields?: Record<string, any>;
  // 终端客户关联字段
  linked_customer_ids?: number[];
  primary_customer_id?: number;
}

// 终端客户（合作伙伴/客户下属档案）
export interface TerminalCustomer {
  id: number;
  company_id: number;
  name: string;
  contact_name?: string;
  contact_phone?: string;
  address?: string;
  notes?: string;
  created_at?: string;
  is_linked?: boolean;
}

// 终端客户业务统计 - Requirements: 7.1, 7.2, 7.3, 7.4
export interface TerminalCustomerStats {
  terminal_customer_id: number;
  terminal_customer_name: string;
  sales_contracts: {
    count: number;
    amount: number;
  };
  repair_tickets: {
    count: number;
  };
  return_orders: {
    count: number;
  };
  loan_orders: {
    count: number;
  };
  improvement_suggestions: {
    count: number;
  };
  inventory: {
    product_models: number;
    total_quantity: number;
  };
}

export interface PurchaseContract {
  id: number;
  contract_no: string;
  supplier_id: number;
  supplier_name: string; 
  total_amount: number;
  goods_amount?: number;
  adjustment_amount?: number;
  created_at: string; // 签订日期
  contract_type_name?: string;
  audit_status?: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID';
  approved_at?: string | null;
  approved_by?: string | null;
  approved_by_id?: number | null;
  // 发起人与合同负责人（S1）
  created_by_id?: number | null;
  created_by_name?: string | null;
  owner_id?: number | null;
  owner_name?: string | null;
  
  // Financial Fields
  paid_amount?: number; // 已付款
  payment_progress_id?: string; // Enum code
  invoiced_amount?: number; // 到票金额
  
  // Terms
  warranty_years?: number | null;
  warranty_start_date?: string;
  warranty_end_date?: string;
  notes?: string;

  // Dynamic Fields
  custom_fields?: Record<string, any>;

  // Derived Inventory Info
  planned_quantity?: number;  // 合同明细行计划总数
  executed_quantity?: number; // 合同明细行执行总数（入库）
  inbound_quantity?: number;
  inbound_status?: string;
}

export interface SalesContract {
  id: number;
  contract_no: string;
  customer_id: number; // 契约冻结：后端字段，前端创建/筛选必需
  terminal_customer_id: number;
  terminal_customer_name?: string;
  sign_company_name?: string;
  end_customer_name?: string;
  total_amount: number;
  goods_amount?: number;
  adjustment_amount?: number;
  signed_date: string;
  status_name?: string;
  audit_status?: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID';
  approved_at?: string | null;
  approved_by?: string | null;
  approved_by_id?: number | null;
  // 发起人与合同负责人（S1）
  created_by_id?: number | null;
  created_by_name?: string | null;
  owner_id?: number | null;
  owner_name?: string | null;
  
  // Enterprise Fields
  project_name?: string;
  
  // Financial Fields
  received_amount?: number; // 已收款
  receivable_amount?: number; // 应收款 (Total)
  invoiced_amount?: number; // 已开票
  pending_invoice_amount?: number; // 待开票
  invoice_progress_id?: string;
  receive_progress_id?: string;
  
  // Logistics & Ops
  shipment_status_id?: string;
  delivery_deadline?: string;
  operation_start_date?: string; // 运维开始
  operation_end_date?: string;   // 运维结束
  
  // Terms
  warranty_period?: string;
  warranty_years?: number | null;
  warranty_start_date?: string;  // 维保开始日期 (验收通过起算)
  warranty_end_date?: string;    // 维保结束日期 (验收通过自动派生)
  currency?: string;
  tax_rate?: number;
  manager_name?: string;
  remarks?: string;

  // Dynamic Fields
  custom_fields?: Record<string, any>;

  // Derived Inventory Info
  planned_quantity?: number;  // 合同明细行计划总数
  executed_quantity?: number; // 合同明细行执行总数（出库）
  outbound_quantity?: number;
  outbound_status?: string;
}

export interface Device {
  id: number;
  serial_number: string;
  product_model_id: number;
  model_name: string; 
  model_code?: string;
  status_id?: string; // DEVICE_STATUS enum code, e.g. STOCK / SOLD / LOAN / REPAIR / RMA / SCRAP
  status_name?: string; 
  current_company_name?: string;
  location?: string;
  install_date?: string;
  
  // New: Warranty Tracking
  warranty_end_date?: string;

  // Relationships
  purchase_contract_id?: number;
  sales_contract_id?: number;

  // S5：所在仓库、库位、入库时间
  warehouse_id?: number | null;
  bin_id?: number | null;
  inbound_at?: string | null;
  // WP4：设备列表随行带出（设备选择用）
  warehouse_name?: string | null;
  warehouse_type?: string | null;
  warehouse_counts_available?: boolean;
  bin_code?: string | null;
  reserved_for?: number | null;
  reserved_contract_no?: string | null;

  // S6：运行状态（独立于库存状态）、安装位置、投用日期
  operation_status?: OperationStatus | null;
  site_location_id?: number | null;
  commissioned_at?: string | null;

  // Dynamic Fields
  custom_fields?: Record<string, any>;
}

export interface DeviceTimelineEvent {
    date: string;
    title: string;
    description: string;
    type: 'INBOUND' | 'OUTBOUND' | 'REPAIR' | 'INFO' | 'LOAN' | 'RMA';
}

export interface StockMovement {
  id: number;
  product_model_id: number;
  model_name?: string;
  warehouse: string;
  movement_date: string;
  movement_type_id: string; // STOCK_MOVEMENT_TYPE enum code, e.g. PURCHASE_IN / SALES_OUT
  movement_type_name?: string;
  quantity: number;

  // Customer / terminal-customer dimensions
  company_id?: number;
  company_name?: string;
  terminal_customer_id?: number;
  terminal_customer_name?: string;
  
  // New: Traceability
  related_document_no?: string; // PO-001, SO-002, RMA-003
  operator?: string;

  // Relationships
  contract_id?: number;
  contract_type?: 'PURCHASE' | 'SALES';
}

export interface StockDocument {
  id: number;
  doc_no: string;
  contract_id?: number;
  contract_type?: 'PURCHASE' | 'SALES';
  company_id?: number;
  company_name?: string;
  terminal_customer_id?: number;
  terminal_customer_name?: string;
  direction?: 'IN' | 'OUT';
  business_type?: string; // PURCHASE_IN / SALES_OUT ...
  warehouse?: string;
  movement_date: string;
  total_quantity?: number;
  remarks?: string;
  /** S3：冲红 */
  reversal_of_doc_id?: number | null;
  reversed?: number;
  reversal_reason?: string | null;
}

// 单据行（执行层，绑定合同明细行）
export interface StockDocumentLine {
  id: number;
  document_id: number;
  contract_line_id?: number;
  product_model_id: number;
  product_name?: string;
  warehouse?: string;
  quantity: number;
}

// 单据 SN 明细（追溯）
export interface StockDocumentLineItem {
  id: number;
  document_line_id: number;
  serial_number: string;
}

export interface StockDocumentDetail extends StockDocument {
  lines: Array<StockDocumentLine & { serial_numbers: string[] }>;
}

export interface RepairTicket {
  id: number;
  ticket_no: string;
  device_id: number;
  device_sn?: string;
  product_name?: string;
  customer_id: number;
  customer_name?: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
  issue_description: string;
  status_id: string; // PENDING, PROCESSING, COMPLETED
  status_name?: string;
  created_at: string;
  technician?: string;
  technician_id?: number | null;
  /** S6：现场维修 / 返厂维修（返厂只能经“返厂完成”关闭，WP5） */
  repair_mode?: 'ONSITE' | 'DEPOT' | null;
  
  // Dynamic Fields
  custom_fields?: Record<string, any>;

  // Repair extension fields
  problem_category?: RepairCategory;
  fault_reason?: string;
  solution?: string;
  parts_replaced?: string;
  repair_cost?: number;
  result_notes?: string;
}

// --- NEW RMA & LOAN INTERFACES ---

export interface ReturnOrder {
    id: number;
    rma_no: string;
    customer_id: number;
    customer_name: string;
    terminal_customer_id: number;
    terminal_customer_name?: string;
    device_sn: string; // The item being returned
    product_model_name?: string;
    product_model_id?: number; // 产品型号ID（用于换货设备型号匹配）
    reason: string;
    type: 'REFUND' | 'REPLACEMENT'; // 退款 or 换货
    status: 'PENDING' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED';
    created_at: string;
    
    // Financial
    contract_deduction?: number; // 合同抵扣金额（兼容旧字段）

    // 销售合同关联字段 - Requirements: 1.4, 2.1
    sales_contract_id?: number;      // 关联销售合同ID
    sales_contract_no?: string;      // 关联销售合同编号
    contract_line_id?: number;       // 关联合同明细行ID
    return_quantity?: number;        // 退货数量
    unit_price?: number;             // 单价（来自明细行）
    suggested_deduction?: number;    // 建议抵扣金额
    actual_deduction?: number;       // 实际抵扣金额
    deduction_reason?: string;       // 抵扣调整原因

    // Processing details
    inbound_date?: string; // 收货日期
    inspection_result?: string; // e.g. "Good", "Damaged", "Scrap"
    replacement_sn?: string; // If type is REPLACEMENT, this is the NEW device sent out

    // 经库存账（收货 → 检验处理 → 换货发出）的单据与去向
    receive_doc_id?: number | null;
    receive_doc_no?: string | null;     // 退货入库单（进待检区）
    target_warehouse_id?: number | null; // 检验合格后放入的仓库
    target_warehouse_name?: string | null;
    process_doc_no?: string | null;     // 检验合格 / 不合格移库单
    scrap_order_id?: number | null;     // 损坏时的报废单
    scrap_no?: string | null;
    scrap_status?: string | null;
    replacement_doc_no?: string | null; // 换货出库单
    completed_at?: string | null;
    cancel_reason?: string | null;
    cancelled_at?: string | null;
    // 设备现状（列表带出）
    device_status_id?: string | null;
    device_status_name?: string | null;
    device_warehouse_name?: string | null;

    // Dynamic Fields
    custom_fields?: Record<string, any>;
}

/** PUT /api/returns/:id/process 的返回 */
export interface ReturnProcessResult {
    success: boolean;
    actual_deduction: number | null;
    receive_doc_no: string | null;
    process_doc_no: string | null;
    scrap: { id: number; scrap_no: string; status: string } | null;
    replacement_doc_no: string | null;
    return_order: ReturnOrder | null;
}

export interface LoanOrder {
    id: number;
    loan_no: string;
    borrower_id: number; // Customer or Partner
    borrower_name: string;
    terminal_customer_id: number;
    terminal_customer_name?: string;
    start_date: string;
    due_date: string;
    return_date?: string;
    status: 'ACTIVE' | 'OVERDUE' | 'RETURNED';
    device_sn_list: string[]; // List of SNs
    device_model_names?: string; // Joined string for display
    purpose?: string; // "Demo", "Temporary Use"

    // 出借合同关联字段 - Requirements: 5.4
    loan_contract_id?: number;       // 关联出借合同ID
    loan_contract_no?: string;       // 关联出借合同编号

    // Dynamic Fields
    custom_fields?: Record<string, any>;
}

// --- NEW MODULES ---

export interface OneTimePurchase {
    id: number;
    record_no: string;
    sales_contract_id?: number; // Optional link
    sales_contract_no?: string;
    project_name: string;
    consignee: string;
    address: string;
    expected_date: string;
    item_name: string;
    specification?: string;
    unit?: string;
    quantity: number;
    unit_price: number;
    amount: number;
    notes?: string;
}

export interface ImprovementSuggestion {
    id: number;
    product_model_id: number;
    product_model_name: string;
    customer_id: number;
    customer_name: string;
    terminal_customer_id: number;
    terminal_customer_name?: string;
    reporter: string;
    defect_desc: string;
    suggestion: string;
    status_id: string; // PENDING, ACCEPTED, REJECTED, IMPLEMENTED
    created_at: string;
    handled_at?: string;
}

// Dictionary / Enum Types
export interface EnumItem {
    id: string; 
    label: string; 
    color?: string;
}

export interface EnumType {
    code: string; 
    name: string; 
    items: EnumItem[];
}

// --- CUSTOM FIELDS ---
export type FieldType = 'TEXT' | 'NUMBER' | 'DATE' | 'BOOLEAN' | 'SELECT';
export type EntityType = 'PURCHASE_CONTRACT' | 'SALES_CONTRACT' | 'DEVICE' | 'COMPANY' | 'REPAIR' | 'RETURN' | 'LOAN' | 'IMPROVEMENT';

// ============================================
// 自定义字段增强 - 展示位置和取值方式
// Requirements: 1.1, 3.1
// ============================================

/**
 * 展示位置枚举
 * 定义字段可以显示的位置
 * Requirements: 1.1
 */
export type DisplayLocation = 
  | 'LIST'              // 列表页
  | 'DETAIL_BASIC'      // 详情页-基本信息
  | 'DETAIL_FINANCIAL'  // 详情页-财务记录
  | 'DETAIL_EXTENDED'   // 详情页-扩展信息
  | 'FORM_CREATE'       // 新建表单
  | 'FORM_EDIT';        // 编辑表单

/**
 * 取值方式枚举
 * 定义字段值的来源方式
 * Requirements: 3.1
 */
export type ValueSource = 
  | 'INPUT'      // 手动输入
  | 'CONDITION'  // 条件判断
  | 'FORMULA';   // 计算字段

/**
 * 比较运算符
 * 用于条件规则的比较操作
 * Requirements: 4.2
 */
export type CompareOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'contains';

/**
 * 条件规则接口
 * 定义条件判断字段的规则
 * Requirements: 4.1, 4.2, 4.3
 */
export interface ConditionRule {
  condition_field: string;      // 条件字段key
  operator: CompareOperator;    // 比较运算符
  condition_value: string;      // 条件值
  result_value: string;         // 满足条件时的结果值
}

export interface CustomFieldDefinition {
    id: number;
    entity_type: EntityType;
    key: string; // Internal key, e.g., 'mac_address'
    label: string; // Display label, e.g., 'MAC Address'
    field_type: FieldType;
    options_code?: string; // If type is SELECT, this is the EnumType code
    required?: boolean;
    
    // 展示位置配置 (新增) - Requirements: 1.1
    display_locations?: DisplayLocation[];  // 展示位置数组
    
    // 动态列增强字段 - Requirements: 1.1, 1.3, 3.1, 4.1, 5.1, 6.1
    show_in_list?: boolean;      // 是否在列表显示（兼容旧配置）
    display_order?: number;      // 显示顺序
    sortable?: boolean;          // 是否可排序
    filterable?: boolean;        // 是否可筛选
    condition_field?: string;    // 条件显示字段key
    condition_value?: string;    // 条件显示值
    column_width?: number;       // 列宽(px)
    
    // 取值方式配置 (新增) - Requirements: 3.1
    value_source?: ValueSource;           // 取值方式，默认为 INPUT
    condition_rules?: ConditionRule[];    // 条件规则数组（CONDITION类型使用）
    formula?: string;                     // 计算公式（FORMULA类型使用）
    default_value?: string;               // 默认值
}

// ============================================
// 动态列增强 - 类型定义
// Requirements: 1.1, 2.1, 3.2, 4.5
// ============================================

/**
 * 动态列配置
 * 用于列表页渲染动态列
 */
export interface DynamicColumn {
    key: string;
    label: string;
    field_type: FieldType;
    options_code?: string;
    sortable: boolean;
    width?: number;
}

/**
 * 动态筛选配置
 * 用于列表页筛选面板
 */
export interface DynamicFilter {
    key: string;
    label: string;
    field_type: FieldType;
    options_code?: string;
    value: any;
}

/**
 * 排序状态
 * 用于动态列排序
 */
export interface SortState {
    field: string;
    direction: 'asc' | 'desc';
}

/**
 * 字段值格式化函数类型
 * 根据字段类型格式化显示值
 */
export type FieldValueFormatter = (
    value: any,
    fieldType: FieldType,
    enumItems?: EnumItem[]
) => string;

export interface InventorySummary {
  product_model_id: number;
  model_name: string;
  model_code?: string;
  warehouse: string;
  quantity: number;
  
  // New: Financial
  standard_price?: number; 
  total_value?: number; 
}

export interface DashboardStats {
  totalInventoryCount: number;
  lowStockItems: number;
  pendingReturns: number;
  activeLoans: number;
  monthlyMovement: { name: string; in: number; out: number }[];
}

// ============================================
// 业务逻辑增强 - 新增类型定义
// ============================================

// 合同明细行
export interface ContractLine {
  id: number;
  contract_id: number;
  product_model_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  amount: number;
  delivered_quantity?: number;  // 采购合同 - 已入库数量
  shipped_quantity?: number;    // 销售合同 - 已发货数量
}

// 采购合同明细行
export interface PurchaseContractLine extends ContractLine {
  delivered_quantity: number;
}

// 销售合同明细行
export interface SalesContractLine extends ContractLine {
  shipped_quantity: number;
}

// 付款记录
export interface PaymentRecord {
  id: number;
  contract_id: number;
  amount: number;
  payment_date: string;
  payment_method: string;
  bank_info?: string;
  remarks?: string;
  operator: string;
  created_at: string;
  /** S3：分摊款项、冲销 */
  term_id?: number | null;
  record_kind?: 'NORMAL' | 'REVERSAL' | 'RETURN_DEDUCTION';
  reversal_of_id?: number | null;
  reversed_by_id?: number | null;
  reversal_reason?: string | null;
  reversed_at?: string | null;
}

// 收款记录
export interface ReceiptRecord {
  id: number;
  contract_id: number;
  amount: number;
  receipt_date: string;
  receipt_method: string;
  bank_info?: string;
  remarks?: string;
  operator: string;
  created_at: string;
  /** S3：分摊款项、冲销 */
  term_id?: number | null;
  record_kind?: 'NORMAL' | 'REVERSAL' | 'RETURN_DEDUCTION';
  reversal_of_id?: number | null;
  reversed_by_id?: number | null;
  reversal_reason?: string | null;
  reversed_at?: string | null;
  confirm_status?: 'CONFIRMED' | 'PENDING' | 'RETURNED';
  confirmed_by?: number | null;
  confirmed_at?: string | null;
  confirm_comment?: string | null;
}

// 发票记录
export interface InvoiceRecord {
  id: number;
  contract_id: number;
  contract_type: 'PURCHASE' | 'SALES';
  invoice_no: string;
  amount: number;
  invoice_date: string;
  invoice_type: string;
  remarks?: string;
  operator: string;
  created_at: string;
  /** S3：分摊款项、冲销 */
  term_id?: number | null;
  record_kind?: 'NORMAL' | 'REVERSAL' | 'RETURN_DEDUCTION';
  reversal_of_id?: number | null;
  reversed_by_id?: number | null;
  reversal_reason?: string | null;
  reversed_at?: string | null;
  red_invoice_no?: string | null;
}

// 操作日志
export interface OperationLog {
  id: number;
  entity_type: string;
  entity_id: number;
  action: string;
  field_name?: string;
  old_value?: string;
  new_value?: string;
  description: string;
  operator: string;
  created_at: string;
}

export interface ContractVersionDiffChange {
  field: string;
  before: any;
  after: any;
}

export interface ContractVersionLineUpdate {
  line_id: number;
  product_name?: string;
  changes: ContractVersionDiffChange[];
}

export interface ContractVersionDiff {
  summary?: string;
  contract_changes?: ContractVersionDiffChange[];
  line_changes?: {
    added?: Array<Record<string, any>>;
    removed?: Array<Record<string, any>>;
    updated?: ContractVersionLineUpdate[];
  };
  /** S3：款项变化 */
  term_changes?: {
    added?: Array<Record<string, any>>;
    removed?: Array<Record<string, any>>;
    updated?: Array<{ term_id: number; name?: string; changes: ContractVersionDiffChange[] }>;
  };
}

export interface ContractVersion {
  id: number;
  contract_type: 'PURCHASE' | 'SALES';
  contract_id: number;
  version_no: number;
  action: string;
  reason?: string | null;
  operator?: string | null;
  created_at: string;
  diff?: ContractVersionDiff | null;
}

// 维修问题分类
export type RepairCategory = 'HARDWARE' | 'SOFTWARE' | 'HUMAN_DAMAGE' | 'OTHER';

// 维修工单扩展
export interface RepairTicketExtended extends RepairTicket {
  problem_category: RepairCategory;
  fault_reason?: string;
  solution?: string;
  parts_replaced?: string;
  repair_cost?: number;
  result_notes?: string;
}

// 设备维修历史返回体（/api/devices/:sn/repairs）
export interface DeviceRepairHistory {
  device: {
    serial_number: string;
    model_name: string;
  };
  repairs: RepairTicketExtended[];
  total: number;
}

// Dashboard 增强统计
export interface DashboardEnhancedStats {
  // 采购执行概览
  purchase: {
    pendingDeliveryCount: number;    // 待入库合同数
    pendingPaymentAmount: number;    // 待付款金额
    pendingInvoiceAmount: number;    // 待到票金额
  };
  // 销售执行概览
  sales: {
    pendingShipmentCount: number;    // 待发货合同数
    pendingReceiptAmount: number;    // 待收款金额
    pendingInvoiceAmount: number;    // 待开票金额
  };
  // 维保预警
  warrantyExpiring: Array<{
    contract_id: number;
    contract_no: string;
    customer_name: string;
    warranty_end_date: string;
    days_remaining: number;
  }>;
  // 维修统计
  repairStats: {
    byCategory: Array<{ category: string; count: number }>;
    topProducts: Array<{ product_name: string; count: number }>;
  };
  // 退货统计 (Requirements: 7.1, 7.2)
  returnStats?: {
    pendingCount: number;           // 待处理退货数量
    byType: Array<{                 // 按退货类型分类统计
      type: string;                 // REFUND | REPLACEMENT
      type_label: string;           // 退款 | 换货补发
      count: number;                // 数量
      total_amount: number;         // 金额（仅退款类型有意义）
    }>;
  };
  // 借出统计 (Requirements: 7.3)
  loanStats?: {
    activeCount: number;            // 当前借出设备数量
    overdueCount: number;           // 逾期借出数量
    expiringContracts: Array<{      // 即将到期的出借合同（7天内）
      contract_id: number;
      contract_no: string;
      customer_name: string;
      end_date: string;
      days_remaining: number;
    }>;
  };
}

// ============================================
// 工具函数类型
// ============================================

// 合同明细行金额计算函数
export function calculateLineAmount(quantity: number, unitPrice: number): number {
  return calculateSharedLineAmount(quantity, unitPrice);
}

// 进度状态颜色映射
export type ProgressColor = 'green' | 'yellow' | 'gray';

export function getProgressColor(percentage: number): ProgressColor {
  if (percentage >= 100) return 'green';
  if (percentage === 0) return 'gray';
  return 'yellow';
}

// 计算进度百分比
export function calculateProgress(current: number, total: number): number {
  if (total === 0) return 0;
  return Math.min(100, Math.round((current / total) * 100));
}

// 合同执行状态类型
export type ExecutionStatus = 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';

// 计算合同执行状态
// 根据明细行的执行情况计算整体状态
export function calculateExecutionStatus(
  lines: Array<{ quantity: number; executed_quantity: number }>
): ExecutionStatus {
  if (lines.length === 0) return 'NOT_STARTED';
  
  const totalPlanned = lines.reduce((sum, line) => sum + line.quantity, 0);
  const totalExecuted = lines.reduce((sum, line) => sum + line.executed_quantity, 0);
  
  if (totalPlanned === 0) return 'NOT_STARTED';
  if (totalExecuted === 0) return 'NOT_STARTED';
  if (totalExecuted >= totalPlanned) return 'COMPLETED';
  return 'PARTIAL';
}

// 计算采购合同入库状态
export function calculateDeliveryStatus(
  lines: Array<{ quantity: number; delivered_quantity: number }>
): ExecutionStatus {
  return calculateExecutionStatus(
    lines.map(l => ({ quantity: l.quantity, executed_quantity: l.delivered_quantity }))
  );
}

// 计算销售合同发货状态
export function calculateShipmentStatus(
  lines: Array<{ quantity: number; shipped_quantity: number }>
): ExecutionStatus {
  return calculateExecutionStatus(
    lines.map(l => ({ quantity: l.quantity, executed_quantity: l.shipped_quantity }))
  );
}

// ============================================
// 财务记录相关工具函数
// ============================================

// 财务状态类型
export type FinancialStatus = 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';

/**
 * 计算财务记录金额累加
 * Property 4: 财务记录累加一致性
 * *For any* 合同，其已付款/已收款/已到票/已开票金额应等于对应记录表中该合同所有记录金额之和
 */
export function sumFinancialRecords(records: Array<{ amount: number }>): number {
  return records.reduce((sum, record) => sum + record.amount, 0);
}

/**
 * 计算付款状态
 * Property 5: 财务状态自动计算
 * *For any* 合同，当已付款金额等于合同总额时，财务状态应为"已结清"
 */
export function calculatePaymentStatus(paidAmount: number, totalAmount: number): FinancialStatus {
  return calculateSharedPaymentStatus(paidAmount, totalAmount);
}

/**
 * 计算收款状态
 * Property 5: 财务状态自动计算
 * *For any* 合同，当已收款金额等于合同总额时，财务状态应为"已收齐"
 */
export function calculateReceiptStatus(receivedAmount: number, totalAmount: number): FinancialStatus {
  return calculateSharedReceiptStatus(receivedAmount, totalAmount);
}

/**
 * 验证财务记录是否按时间倒序排列
 * Property 6: 财务记录时间排序
 * *For any* 合同的付款/收款/发票记录列表，记录应按创建时间倒序排列
 */
export function isDescendingByCreatedAt(records: Array<{ created_at: string }>): boolean {
  if (records.length <= 1) return true;
  
  for (let i = 0; i < records.length - 1; i++) {
    const current = new Date(records[i].created_at).getTime();
    const next = new Date(records[i + 1].created_at).getTime();
    if (current < next) return false;
  }
  return true;
}

/**
 * 对财务记录按创建时间倒序排序
 */
export function sortByCreatedAtDesc<T extends { created_at: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => 
    new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

// ============================================
// 操作日志相关类型和工具函数
// ============================================

// 操作类型
export type OperationAction = 
  | 'CREATE'           // 创建
  | 'UPDATE'           // 更新
  | 'DELETE'           // 删除
  | 'PAYMENT'          // 付款
  | 'RECEIPT'          // 收款
  | 'INVOICE_IN'       // 到票（采购）
  | 'INVOICE_OUT'      // 开票（销售）
  | 'STATUS_CHANGE'    // 状态变更
  | 'INBOUND'          // 入库
  | 'OUTBOUND';        // 出库

// 实体类型（用于操作日志）
export type OperationEntityType = 
  | 'PURCHASE_CONTRACT'
  | 'SALES_CONTRACT'
  | 'DEVICE'
  | 'REPAIR_TICKET';

/**
 * 验证操作日志是否包含必要字段
 * Property 7: 操作自动留痕
 * *For any* 付款、收款、到票、开票操作或合同关键字段变更，系统应自动创建包含操作时间、操作人、操作类型的日志记录
 */
export function isValidOperationLog(log: Partial<OperationLog>): boolean {
  return !!(
    log.entity_type &&
    log.entity_id !== undefined &&
    log.action &&
    log.description &&
    log.operator &&
    log.created_at
  );
}

/**
 * 验证财务操作是否生成了对应的日志
 * 用于属性测试验证
 */
export function hasOperationLogForFinancialAction(
  logs: OperationLog[],
  entityType: OperationEntityType,
  entityId: number,
  action: OperationAction
): boolean {
  return logs.some(log => 
    log.entity_type === entityType &&
    log.entity_id === entityId &&
    log.action === action
  );
}

/**
 * 验证字段变更是否生成了对应的日志
 * 用于属性测试验证
 */
export function hasOperationLogForFieldChange(
  logs: OperationLog[],
  entityType: OperationEntityType,
  entityId: number,
  fieldName: string
): boolean {
  return logs.some(log => 
    log.entity_type === entityType &&
    log.entity_id === entityId &&
    log.action === 'UPDATE' &&
    log.field_name === fieldName
  );
}


// ============================================
// 动态列增强 - 工具函数
// Requirements: 2.1, 2.2, 2.3, 2.4
// ============================================

/**
 * 格式化字段值
 * Property 3: 字段值格式化正确性
 * *For any* 字段类型和对应的值，格式化函数应返回符合规则的字符串
 * 
 * @param value - 字段值
 * @param fieldType - 字段类型
 * @param enumItems - 枚举项列表（SELECT类型需要）
 * @returns 格式化后的字符串
 */
export function formatFieldValue(
  value: any,
  fieldType: FieldType,
  enumItems?: EnumItem[]
): string {
  // 空值处理 - Requirements 2.2
  if (value === null || value === undefined || value === '') {
    return '-';
  }

  switch (fieldType) {
    case 'TEXT':
      // 文本直接显示 - Requirements 2.1
      return String(value);

    case 'NUMBER':
      // 数字格式化（千分位） - Requirements 2.1
      const num = Number(value);
      if (isNaN(num)) return '-';
      return num.toLocaleString('zh-CN', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
      });

    case 'DATE':
      // 日期格式化 YYYY-MM-DD - Requirements 2.4
      const dateStr = String(value);
      // 如果已经是 YYYY-MM-DD 格式，直接返回
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return dateStr;
      }
      // 尝试解析日期
      const date = new Date(value);
      if (isNaN(date.getTime())) return '-';
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;

    case 'BOOLEAN':
      // 布尔显示是/否 - Requirements 2.1
      if (value === true || value === 1 || value === '1' || value === 'true') {
        return '是';
      }
      if (value === false || value === 0 || value === '0' || value === 'false') {
        return '否';
      }
      return '-';

    case 'SELECT':
      // SELECT显示枚举label - Requirements 2.3
      if (!enumItems || enumItems.length === 0) {
        return String(value);
      }
      const item = enumItems.find(e => e.id === value);
      return item ? item.label : String(value);

    default:
      return String(value);
  }
}

/**
 * 动态列排序函数
 * Property 5: 动态列排序正确性
 * *For any* 数据集和排序字段，排序后的数据应满足：相邻元素按指定方向有序
 * 
 * @param data - 数据数组
 * @param fieldKey - 排序字段key（在custom_fields中）
 * @param fieldType - 字段类型
 * @param direction - 排序方向
 * @returns 排序后的数据数组
 */
export function sortByDynamicField<T extends { custom_fields?: Record<string, any> }>(
  data: T[],
  fieldKey: string,
  fieldType: FieldType,
  direction: 'asc' | 'desc'
): T[] {
  return [...data].sort((a, b) => {
    const valueA = a.custom_fields?.[fieldKey];
    const valueB = b.custom_fields?.[fieldKey];

    // 空值处理：空值排在最后
    if (valueA === null || valueA === undefined || valueA === '') {
      return direction === 'asc' ? 1 : -1;
    }
    if (valueB === null || valueB === undefined || valueB === '') {
      return direction === 'asc' ? -1 : 1;
    }

    let comparison = 0;

    switch (fieldType) {
      case 'TEXT':
      case 'SELECT':
        // 字符串字典序排序 - Requirements 3.3
        comparison = String(valueA).localeCompare(String(valueB), 'zh-CN');
        break;

      case 'NUMBER':
        // 数值大小排序 - Requirements 3.4
        comparison = Number(valueA) - Number(valueB);
        break;

      case 'DATE':
        // 日期先后排序 - Requirements 3.5
        const dateA = new Date(valueA).getTime();
        const dateB = new Date(valueB).getTime();
        comparison = dateA - dateB;
        break;

      case 'BOOLEAN':
        // 布尔排序：true > false
        const boolA = valueA === true || valueA === 1 || valueA === '1' || valueA === 'true';
        const boolB = valueB === true || valueB === 1 || valueB === '1' || valueB === 'true';
        comparison = (boolA ? 1 : 0) - (boolB ? 1 : 0);
        break;

      default:
        comparison = String(valueA).localeCompare(String(valueB));
    }

    return direction === 'asc' ? comparison : -comparison;
  });
}

/**
 * 动态列筛选函数
 * Property 6: 文本筛选模糊匹配
 * Property 7: 筛选结果完整性
 * 
 * @param data - 数据数组
 * @param filters - 筛选条件
 * @returns 筛选后的数据数组
 */
export function filterByDynamicFields<T extends { custom_fields?: Record<string, any> }>(
  data: T[],
  filters: Array<{
    key: string;
    field_type: FieldType;
    value: any;
    dateRange?: { start?: string; end?: string };
  }>
): T[] {
  if (!filters || filters.length === 0) {
    return data;
  }

  return data.filter(item => {
    return filters.every(filter => {
      const fieldValue = item.custom_fields?.[filter.key];

      // 如果筛选值为空，不过滤
      if (filter.value === null || filter.value === undefined || filter.value === '') {
        // 检查日期范围
        if (filter.field_type === 'DATE' && filter.dateRange) {
          return matchDateRange(fieldValue, filter.dateRange);
        }
        return true;
      }

      switch (filter.field_type) {
        case 'TEXT':
          // 文本模糊匹配（不区分大小写） - Requirements 4.3
          if (fieldValue === null || fieldValue === undefined) return false;
          return String(fieldValue).toLowerCase().includes(String(filter.value).toLowerCase());

        case 'SELECT':
          // SELECT精确匹配 - Requirements 4.2
          return fieldValue === filter.value;

        case 'NUMBER':
          // 数字精确匹配
          return Number(fieldValue) === Number(filter.value);

        case 'BOOLEAN':
          // 布尔精确匹配
          const boolValue = fieldValue === true || fieldValue === 1 || fieldValue === '1' || fieldValue === 'true';
          const filterBool = filter.value === true || filter.value === 1 || filter.value === '1' || filter.value === 'true';
          return boolValue === filterBool;

        case 'DATE':
          // 日期范围筛选 - Requirements 4.4
          if (filter.dateRange) {
            return matchDateRange(fieldValue, filter.dateRange);
          }
          // 单日期精确匹配
          return fieldValue === filter.value;

        default:
          return true;
      }
    });
  });
}

/**
 * 日期范围匹配辅助函数
 */
function matchDateRange(
  fieldValue: any,
  dateRange: { start?: string; end?: string }
): boolean {
  if (!fieldValue) return false;
  
  const fieldDate = new Date(fieldValue).getTime();
  if (isNaN(fieldDate)) return false;

  if (dateRange.start) {
    const startDate = new Date(dateRange.start).getTime();
    if (!isNaN(startDate) && fieldDate < startDate) return false;
  }

  if (dateRange.end) {
    const endDate = new Date(dateRange.end).getTime();
    if (!isNaN(endDate) && fieldDate > endDate) return false;
  }

  return true;
}

/**
 * 条件显示判断函数
 * Property 8: 条件显示规则正确性
 * *For any* 配置了条件显示的字段和数据记录，当条件字段值等于条件值时字段可见
 * 
 * @param fieldDef - 字段定义
 * @param record - 数据记录（支持基础字段和 custom_fields）
 * @returns 是否显示该字段
 */
export function shouldShowField(
  fieldDef: { condition_field?: string; condition_value?: string },
  record: Record<string, any> & { custom_fields?: Record<string, any> }
): boolean {
  // 如果没有配置条件显示规则，始终显示 - Requirements 5.4
  if (!fieldDef.condition_field || fieldDef.condition_field === '') {
    return true;
  }

  // 获取条件字段的值 - 支持基础字段和自定义字段
  // 先从 record 直接获取（基础字段），再从 custom_fields 获取（自定义字段）
  let conditionFieldValue = record[fieldDef.condition_field];
  if (conditionFieldValue === undefined && record.custom_fields) {
    conditionFieldValue = record.custom_fields[fieldDef.condition_field];
  }

  // 如果条件值为空，检查条件字段是否有值
  if (!fieldDef.condition_value || fieldDef.condition_value === '') {
    return conditionFieldValue !== null && conditionFieldValue !== undefined && conditionFieldValue !== '';
  }

  // 比较条件字段值与条件值 - Requirements 5.2
  return String(conditionFieldValue) === String(fieldDef.condition_value);
}

/**
 * 获取默认列宽
 * Property 9: 默认列宽类型映射
 * *For any* 字段类型，获取默认列宽时应返回对应类型的预设宽度值
 * 
 * @param fieldType - 字段类型
 * @returns 默认列宽（px）
 */
export function getDefaultColumnWidth(fieldType: FieldType): number {
  switch (fieldType) {
    case 'TEXT':
      return 150;
    case 'NUMBER':
      return 100;
    case 'DATE':
      return 120;
    case 'BOOLEAN':
      return 80;
    case 'SELECT':
      return 120;
    default:
      return 120;
  }
}


// ============================================
// 自定义字段增强 - 展示位置过滤工具函数
// Requirements: 1.2, 1.3, 1.4, 1.5
// ============================================

/**
 * 判断字段是否应在指定位置显示
 * Property 1: 展示位置过滤正确性
 * *For any* 字段定义和展示位置，shouldDisplayAt 函数应正确判断字段是否包含该位置
 * 
 * @param field - 字段定义
 * @param location - 目标展示位置
 * @returns 是否显示
 * 
 * **Validates: Requirements 1.2, 1.3, 1.4, 1.5**
 */
export function shouldDisplayAt(
  field: CustomFieldDefinition,
  location: DisplayLocation
): boolean {
  // 如果没有配置 display_locations，使用兼容逻辑
  if (!field.display_locations || field.display_locations.length === 0) {
    // 兼容旧的 show_in_list 配置
    if (location === 'LIST') {
      return field.show_in_list === true;
    }
    // 默认在表单中显示
    if (location === 'FORM_CREATE' || location === 'FORM_EDIT') {
      return true;
    }
    return false;
  }
  
  // 检查 display_locations 数组是否包含目标位置
  return field.display_locations.includes(location);
}

/**
 * 根据展示位置过滤字段
 * Property 1: 展示位置过滤正确性
 * *For any* 字段定义数组和展示位置，filterFieldsByLocation 函数应仅返回 display_locations 包含该位置的字段
 * 
 * @param fields - 字段定义数组
 * @param location - 目标展示位置
 * @returns 过滤后的字段数组
 * 
 * **Validates: Requirements 1.2, 1.3, 1.4, 1.5**
 */
export function filterFieldsByLocation(
  fields: CustomFieldDefinition[],
  location: DisplayLocation
): CustomFieldDefinition[] {
  return fields.filter(field => shouldDisplayAt(field, location));
}


// ============================================
// 自定义字段增强 - 比较运算符工具函数
// Requirements: 4.2
// ============================================

/**
 * 比较两个值
 * Property 3: 比较运算符正确性
 * *For any* 两个值和比较运算符，compareValues 函数应返回正确的比较结果
 * 
 * @param fieldValue - 字段值
 * @param operator - 比较运算符
 * @param conditionValue - 条件值
 * @returns 比较结果
 * 
 * **Validates: Requirements 4.2**
 */
export function compareValues(
  fieldValue: any,
  operator: CompareOperator,
  conditionValue: string
): boolean {
  // 处理空值情况
  if (fieldValue === null || fieldValue === undefined) {
    // 空值只能与空字符串相等
    if (operator === '=') {
      return conditionValue === '' || conditionValue === null || conditionValue === undefined;
    }
    if (operator === '!=') {
      return conditionValue !== '' && conditionValue !== null && conditionValue !== undefined;
    }
    return false;
  }

  // 转换为字符串进行比较
  const fieldStr = String(fieldValue);
  const conditionStr = String(conditionValue);

  switch (operator) {
    case '=':
      // 等于：字符串相等或数值相等
      if (!isNaN(Number(fieldValue)) && !isNaN(Number(conditionValue))) {
        return Number(fieldValue) === Number(conditionValue);
      }
      return fieldStr === conditionStr;

    case '!=':
      // 不等于
      if (!isNaN(Number(fieldValue)) && !isNaN(Number(conditionValue))) {
        return Number(fieldValue) !== Number(conditionValue);
      }
      return fieldStr !== conditionStr;

    case '>':
      // 大于：数值比较
      const numA = Number(fieldValue);
      const numB = Number(conditionValue);
      if (isNaN(numA) || isNaN(numB)) return false;
      return numA > numB;

    case '<':
      // 小于：数值比较
      const numC = Number(fieldValue);
      const numD = Number(conditionValue);
      if (isNaN(numC) || isNaN(numD)) return false;
      return numC < numD;

    case '>=':
      // 大于等于：数值比较
      const numE = Number(fieldValue);
      const numF = Number(conditionValue);
      if (isNaN(numE) || isNaN(numF)) return false;
      return numE >= numF;

    case '<=':
      // 小于等于：数值比较
      const numG = Number(fieldValue);
      const numH = Number(conditionValue);
      if (isNaN(numG) || isNaN(numH)) return false;
      return numG <= numH;

    case 'contains':
      // 包含：字符串包含（不区分大小写）
      return fieldStr.toLowerCase().includes(conditionStr.toLowerCase());

    default:
      return false;
  }
}


// ============================================
// 自定义字段增强 - 条件规则评估工具函数
// Requirements: 4.4, 4.5
// ============================================

/**
 * 评估条件规则，返回匹配的结果值
 * Property 2: 条件规则评估正确性
 * *For any* 条件规则数组和数据记录，当记录满足某条规则时，evaluateConditionRules 应返回该规则的 result_value
 * 
 * @param rules - 条件规则数组
 * @param record - 数据记录
 * @param defaultValue - 默认值
 * @returns 匹配的结果值或默认值
 * 
 * **Validates: Requirements 4.4**
 */
export function evaluateConditionRules(
  rules: ConditionRule[],
  record: Record<string, any>,
  defaultValue?: string
): string | undefined {
  // 如果没有规则，返回默认值
  if (!rules || rules.length === 0) {
    return defaultValue;
  }

  // 按顺序评估每条规则
  for (const rule of rules) {
    // 获取条件字段的值
    // 支持从 record 直接获取或从 custom_fields 获取
    let fieldValue = record[rule.condition_field];
    if (fieldValue === undefined && record.custom_fields) {
      fieldValue = record.custom_fields[rule.condition_field];
    }

    // 特殊处理：条件值可能是另一个字段的引用
    let conditionValue = rule.condition_value;
    // 检查条件值是否是字段引用（不是纯数字且存在于record中）
    if (conditionValue && isNaN(Number(conditionValue))) {
      const refValue = record[conditionValue] ?? record.custom_fields?.[conditionValue];
      if (refValue !== undefined) {
        conditionValue = String(refValue);
      }
    }

    // 使用 compareValues 进行比较
    if (compareValues(fieldValue, rule.operator, conditionValue)) {
      return rule.result_value;
    }
  }

  // 所有规则都不匹配，返回默认值
  return defaultValue;
}


// ============================================
// 自定义字段增强 - 公式解析工具函数
// Requirements: 5.2
// ============================================

/**
 * 解析公式中的字段引用
 * Property 5: 公式字段引用解析正确性
 * *For any* 公式字符串，parseFormulaFields 应正确提取所有引用的字段名
 * 
 * 公式格式示例：
 * - "total_amount - paid_amount"
 * - "quantity * unit_price"
 * - "price1 + price2 - discount"
 * 
 * @param formula - 公式字符串
 * @returns 引用的字段key数组
 * 
 * **Validates: Requirements 5.2**
 */
export function parseFormulaFields(formula: string): string[] {
  if (!formula || typeof formula !== 'string') {
    return [];
  }

  // 移除空格后的公式
  const cleanFormula = formula.trim();
  if (cleanFormula === '') {
    return [];
  }

  // 使用正则表达式提取字段名
  // 字段名规则：以字母或下划线开头，后跟字母、数字或下划线
  // 排除纯数字
  const fieldPattern = /[a-zA-Z_][a-zA-Z0-9_]*/g;
  const matches = cleanFormula.match(fieldPattern);

  if (!matches) {
    return [];
  }

  // 去重并返回
  return [...new Set(matches)];
}


// ============================================
// 自定义字段增强 - 公式计算工具函数
// Requirements: 5.3, 5.5
// ============================================

/**
 * 公式计算结果类型
 */
export interface FormulaResult {
  value: number | null;
  error?: string;
}

/**
 * 评估计算公式
 * Property 4: 公式计算正确性
 * *For any* 包含加减乘除运算的公式和数据记录，evaluateFormula 应返回正确的计算结果
 * 
 * 支持的运算符：+ - * /
 * 支持括号：( )
 * 
 * @param formula - 公式字符串，如 "total_amount - paid_amount"
 * @param record - 数据记录
 * @returns 计算结果或错误信息
 * 
 * **Validates: Requirements 5.3**
 */
export function evaluateFormula(
  formula: string,
  record: Record<string, any>
): FormulaResult {
  // 空公式检查
  if (!formula || typeof formula !== 'string' || formula.trim() === '') {
    return { value: null, error: '公式为空' };
  }

  try {
    // 解析公式中的字段引用
    const fields = parseFormulaFields(formula);
    
    // 替换字段引用为实际值
    let expression = formula;
    
    for (const field of fields) {
      // 从 record 或 custom_fields 获取字段值
      let fieldValue = record[field];
      if (fieldValue === undefined && record.custom_fields) {
        fieldValue = record.custom_fields[field];
      }
      
      // 检查字段是否存在
      if (fieldValue === undefined || fieldValue === null) {
        return { value: null, error: `字段 ${field} 不存在或为空` };
      }
      
      // 转换为数字
      const numValue = Number(fieldValue);
      if (isNaN(numValue)) {
        return { value: null, error: `字段 ${field} 的值不是有效数字` };
      }
      
      // 替换字段名为数值（使用正则确保完整匹配字段名）
      const fieldRegex = new RegExp(`\\b${field}\\b`, 'g');
      expression = expression.replace(fieldRegex, String(numValue));
    }
    
    // 验证表达式只包含合法字符（数字、运算符、括号、空格、小数点）
    if (!/^[\d\s+\-*/().]+$/.test(expression)) {
      return { value: null, error: '公式语法错误' };
    }
    
    // 检查除以零的情况
    // 匹配 / 后面跟着 0（可能有空格）
    if (/\/\s*0(?![.\d])/.test(expression) || /\/\s*0\.0*(?!\d)/.test(expression)) {
      return { value: null, error: '除数不能为零' };
    }
    
    // 安全计算表达式
    const result = safeEvaluate(expression);
    
    if (result === null || isNaN(result) || !isFinite(result)) {
      return { value: null, error: '计算结果无效' };
    }
    
    // 保留两位小数
    return { value: Math.round(result * 100) / 100 };
    
  } catch (error) {
    return { value: null, error: '公式计算错误' };
  }
}

/**
 * 安全计算数学表达式
 * 使用简单的递归下降解析器，避免使用 eval
 * 
 * @param expression - 数学表达式字符串
 * @returns 计算结果
 */
function safeEvaluate(expression: string): number | null {
  // 移除空格
  const expr = expression.replace(/\s+/g, '');
  
  let pos = 0;
  
  function parseExpression(): number {
    let result = parseTerm();
    
    while (pos < expr.length) {
      const op = expr[pos];
      if (op === '+') {
        pos++;
        result += parseTerm();
      } else if (op === '-') {
        pos++;
        result -= parseTerm();
      } else {
        break;
      }
    }
    
    return result;
  }
  
  function parseTerm(): number {
    let result = parseFactor();
    
    while (pos < expr.length) {
      const op = expr[pos];
      if (op === '*') {
        pos++;
        result *= parseFactor();
      } else if (op === '/') {
        pos++;
        const divisor = parseFactor();
        if (divisor === 0) {
          throw new Error('除数不能为零');
        }
        result /= divisor;
      } else {
        break;
      }
    }
    
    return result;
  }
  
  function parseFactor(): number {
    // 处理负号
    if (expr[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    
    // 处理正号
    if (expr[pos] === '+') {
      pos++;
      return parseFactor();
    }
    
    // 处理括号
    if (expr[pos] === '(') {
      pos++;
      const result = parseExpression();
      if (expr[pos] === ')') {
        pos++;
      }
      return result;
    }
    
    // 解析数字
    let numStr = '';
    while (pos < expr.length && (/\d/.test(expr[pos]) || expr[pos] === '.')) {
      numStr += expr[pos];
      pos++;
    }
    
    if (numStr === '') {
      throw new Error('语法错误');
    }
    
    return parseFloat(numStr);
  }
  
  try {
    const result = parseExpression();
    // 确保解析完整个表达式
    if (pos < expr.length) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}


// ============================================
// 自定义字段增强 - 必填字段验证工具函数
// Requirements: 7.1, 7.2
// ============================================

/**
 * 字段验证结果
 */
export interface FieldValidationResult {
  valid: boolean;
  errors: Array<{
    key: string;
    label: string;
    message: string;
  }>;
}

/**
 * 验证必填字段
 * Property 7: 必填字段验证
 * *For any* 配置为必填的字段，当值为空时验证应失败
 * 
 * @param fields - 字段定义数组
 * @param values - 字段值对象
 * @returns 验证结果
 * 
 * **Validates: Requirements 7.2**
 */
export function validateRequiredFields(
  fields: CustomFieldDefinition[],
  values: Record<string, any>
): FieldValidationResult {
  const errors: Array<{ key: string; label: string; message: string }> = [];
  
  for (const field of fields) {
    // 只验证必填字段
    if (!field.required) continue;
    
    // 计算字段和条件判断字段不需要用户输入，跳过验证
    const valueSource = field.value_source || 'INPUT';
    if (valueSource !== 'INPUT') continue;
    
    const value = values[field.key];
    
    // 检查值是否为空
    if (isEmptyValue(value)) {
      errors.push({
        key: field.key,
        label: field.label,
        message: `${field.label}不能为空`
      });
    }
  }
  
  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * 判断值是否为空
 * 
 * @param value - 要检查的值
 * @returns 是否为空
 */
export function isEmptyValue(value: any): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  return false;
}

/**
 * 验证单个字段是否为空
 * 
 * @param field - 字段定义
 * @param value - 字段值
 * @returns 错误信息，如果验证通过则返回 undefined
 */
export function validateSingleField(
  field: CustomFieldDefinition,
  value: any
): string | undefined {
  // 非必填字段不验证
  if (!field.required) return undefined;
  
  // 计算字段和条件判断字段不需要用户输入
  const valueSource = field.value_source || 'INPUT';
  if (valueSource !== 'INPUT') return undefined;
  
  // 检查值是否为空
  if (isEmptyValue(value)) {
    return `${field.label}不能为空`;
  }
  
  return undefined;
}


// ============================================
// 出借合同和押金管理 - 类型定义
// Requirements: 4.1, 6.1
// ============================================

/**
 * 出借合同状态枚举
 * Requirements: 4.1
 */
export const LOAN_CONTRACT_STATUS = {
  DRAFT: { id: 'DRAFT', label: '草稿', color: 'neutral' },
  ACTIVE: { id: 'ACTIVE', label: '生效中', color: 'success' },
  COMPLETED: { id: 'COMPLETED', label: '已结束', color: 'info' },
  CANCELLED: { id: 'CANCELLED', label: '已取消', color: 'danger' }
} as const;

export type LoanContractStatus = keyof typeof LOAN_CONTRACT_STATUS;

/**
 * 押金状态枚举
 * Requirements: 6.1
 */
export const DEPOSIT_STATUS = {
  NONE: { id: 'NONE', label: '免押金', color: 'neutral' },
  PENDING: { id: 'PENDING', label: '待收取', color: 'warning' },
  RECEIVED: { id: 'RECEIVED', label: '已收取', color: 'success' },
  RETURNED: { id: 'RETURNED', label: '已退还', color: 'info' }
} as const;

export type DepositStatus = keyof typeof DEPOSIT_STATUS;

/**
 * 押金记录类型枚举
 * Requirements: 6.1
 */
export type DepositRecordType = 'RECEIVE' | 'RETURN';

/**
 * 出借合同接口
 * Requirements: 4.1, 4.2
 */
export interface LoanContract {
  id: number;
  contract_no: string;
  customer_id: number;
  customer_name: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
  start_date: string;
  end_date: string;
  deposit_amount: number;
  deposit_status: DepositStatus;
  status: LoanContractStatus;
  terms?: string;
  remarks?: string;
  created_at: string;
  custom_fields?: Record<string, any>;
  
  // 关联数据（查询时填充）
  loan_orders?: LoanOrder[];
  active_loan_count?: number;
}

/**
 * 押金记录接口
 * Requirements: 6.1, 6.3, 6.5
 */
export interface DepositRecord {
  id: number;
  loan_contract_id: number;
  type: DepositRecordType;
  amount: number;
  record_date: string;
  payment_method: string;
  remarks?: string;
  operator: string;
  created_at: string;
}

// ============================================
// 出借合同和押金管理 - 工具函数
// Requirements: 6.1, 6.2, 6.3, 6.5, 7.4, 7.5
// ============================================

/**
 * 计算押金状态
 * Property 15: 押金状态计算正确性
 * *For any* 出借合同：
 * - 若 deposit_amount = 0，押金状态应为 'NONE'
 * - 若 deposit_amount > 0 且无押金收取记录，状态应为 'PENDING'
 * - 若有押金收取记录且无退还记录，状态应为 'RECEIVED'
 * - 若有押金退还记录，状态应为 'RETURNED'
 * 
 * @param depositAmount - 押金金额
 * @param depositRecords - 押金记录列表
 * @returns 押金状态
 * 
 * **Validates: Requirements 6.1, 6.2, 6.3, 6.5**
 */
export function calculateDepositStatus(
  depositAmount: number,
  depositRecords: DepositRecord[]
): DepositStatus {
  // 免押金情况
  if (depositAmount <= 0) {
    return 'NONE';
  }
  
  // 检查是否有退还记录
  const hasReturnRecord = depositRecords.some(r => r.type === 'RETURN');
  if (hasReturnRecord) {
    return 'RETURNED';
  }
  
  // 检查是否有收取记录
  const hasReceiveRecord = depositRecords.some(r => r.type === 'RECEIVE');
  if (hasReceiveRecord) {
    return 'RECEIVED';
  }
  
  // 有押金但未收取
  return 'PENDING';
}

/**
 * 判断借出单是否逾期
 * Property 16: 逾期借出判断正确性
 * *For any* 借出单，若状态为 'ACTIVE' 且当前日期 > due_date，则应标记为逾期
 * 
 * @param loanOrder - 借出单
 * @param currentDate - 当前日期（可选，默认为今天）
 * @returns 是否逾期
 * 
 * **Validates: Requirements 7.4**
 */
export function isLoanOverdue(
  loanOrder: { status: string; due_date: string },
  currentDate?: Date
): boolean {
  // 只有 ACTIVE 状态的借出单才可能逾期
  if (loanOrder.status !== 'ACTIVE') {
    return false;
  }
  
  return localDayNumber(currentDate || new Date()) > localDayNumber(loanOrder.due_date);
}

/**
 * 日期按本地日历换算成“第几天”，只比较日期。
 * 'YYYY-MM-DD' 按本地日期解析（new Date('YYYY-MM-DD') 是 UTC 零点，在西半球时区会差一天）；
 * 不改动传入的 Date；按日历日计算，跨夏令时也不差一天。
 */
function localDayNumber(value: Date | string): number {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

/**
 * 判断出借合同是否即将到期
 * Property 17: 合同到期预警判断正确性
 * *For any* 出借合同，若状态为 'ACTIVE' 且 end_date 与当前日期相差 ≤ 7 天，则应显示预警
 * 
 * @param contract - 出借合同
 * @param warningDays - 预警天数（默认7天）
 * @param currentDate - 当前日期（可选，默认为今天）
 * @returns 是否需要预警
 * 
 * **Validates: Requirements 7.5**
 */
export function isContractExpiringSoon(
  contract: { status: LoanContractStatus; end_date: string },
  warningDays: number = 7,
  currentDate?: Date
): boolean {
  // 只有 ACTIVE 状态的合同才需要预警
  if (contract.status !== 'ACTIVE') {
    return false;
  }
  
  // 剩余天数（按本地日历日）
  const diffDays = localDayNumber(contract.end_date) - localDayNumber(currentDate || new Date());

  // 剩余天数 <= warningDays 且 >= 0（未过期）
  return diffDays >= 0 && diffDays <= warningDays;
}

/**
 * 生成出借合同编号
 * Property 10: 出借合同编号格式正确性
 * *For any* 创建的出借合同，合同编号应符合格式 LC-YYYYMMDD-XXX（LC-日期-序号）
 * 
 * @param date - 日期
 * @param sequence - 序号
 * @returns 合同编号
 * 
 * **Validates: Requirements 4.3**
 */
export function generateLoanContractNo(date: Date, sequence: number): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const seq = String(sequence).padStart(3, '0');
  
  return `LC-${year}${month}${day}-${seq}`;
}

/**
 * 验证出借合同编号格式
 * 
 * @param contractNo - 合同编号
 * @returns 是否符合格式
 */
export function isValidLoanContractNo(contractNo: string): boolean {
  // 格式：LC-YYYYMMDD-XXX
  const pattern = /^LC-\d{8}-\d{3}$/;
  return pattern.test(contractNo);
}


// ============================================
// 退货管理 - 工具函数
// Requirements: 1.3, 2.1, 3.2
// ============================================

/**
 * 计算退货建议抵扣金额
 * Property 3: 退货抵扣金额计算正确性
 * *For any* 合同明细行（包含单价）和退货数量，建议抵扣金额应等于 单价 × 退货数量
 * 
 * @param unitPrice - 单价
 * @param returnQuantity - 退货数量
 * @returns 建议抵扣金额
 * 
 * **Validates: Requirements 1.3, 2.1**
 */
export function calculateSuggestedDeduction(
  unitPrice: number,
  returnQuantity: number
): number {
  return calculateSharedSuggestedDeduction(unitPrice, returnQuantity);
}

/**
 * 验证换货设备型号是否匹配
 * Property 6: 换货设备型号一致性
 * *For any* 退货换货操作，换货设备的 product_model_id 应等于退回设备的 product_model_id
 * 
 * @param returnDeviceModelId - 退回设备的产品型号ID
 * @param replacementDeviceModelId - 换货设备的产品型号ID
 * @returns 是否匹配
 * 
 * **Validates: Requirements 3.2**
 */
export function isReplacementDeviceModelMatch(
  returnDeviceModelId: number,
  replacementDeviceModelId: number
): boolean {
  return returnDeviceModelId === replacementDeviceModelId;
}

// --------------------------------------------
// 用户体系（S1 user-role-foundation）
// --------------------------------------------
export type DataScopeType = 'ALL' | 'DEPT' | 'DEPT_TREE' | 'SELF' | 'CUSTOMER' | 'TERMINAL_CUSTOMER';

export interface DataScope {
  scope_type: DataScopeType;
  ref_id?: number | null;
  ref_name?: string;
}

export interface CurrentUser {
  id: number;
  display_name: string;
  mobile: string;
  department_id: number | null;
  department_name: string | null;
  title?: string | null;
  manager_id?: number | null;
  roles: string[];
  permissions: string[];
  data_scopes: DataScope[];
  must_change_password: boolean;
  acting_delegation?: { delegate_user_id: number; delegate_name: string; end_at: string } | null;
  auth_mode: 'on' | 'off';
}

export interface UserSummary {
  id: number;
  display_name: string;
  department_id: number;
  department_name: string;
  title?: string | null;
  status: 'ACTIVE' | 'DISABLED';
  roles: string[];
}

export interface UserDetail extends UserSummary {
  /** S4：已绑定微信 */
  wx_bound?: boolean;
  mobile: string;
  email?: string | null;
  manager_id?: number | null;
  manager_name?: string | null;
  must_change_password: boolean;
  locked_until?: string | null;
  last_login_at?: string | null;
  data_scopes: DataScope[];
}

export interface UserInput {
  display_name: string;
  mobile: string;
  email?: string | null;
  department_id: number;
  title?: string | null;
  manager_id?: number | null;
  roles: string[];
  data_scopes?: DataScope[];
}

export interface Department {
  id: number;
  name: string;
  parent_id: number | null;
  sort_order: number;
  status: 'ACTIVE' | 'DISABLED';
  user_count: number;
}

export interface Role {
  code: string;
  name: string;
  description?: string | null;
  builtin: boolean;
  default_scope?: DataScopeType | null;
  permissions: string[];
  user_count: number;
}

export interface Delegation {
  id: number;
  user_id: number;
  user_name: string;
  delegate_user_id: number;
  delegate_name: string;
  start_at: string;
  end_at: string;
  reason?: string | null;
  status: 'ACTIVE' | 'CANCELLED';
}

export interface HandoverPreview {
  pending_task_count: number;
  contracts: Array<{ contract_type: 'PURCHASE' | 'SALES'; id: number; contract_no: string; partner_name?: string; audit_status?: string }>;
  subordinates: Array<{ id: number; display_name: string; title?: string | null }>;
  delegations: Array<{ id: number; user_name: string; delegate_name: string; start_at: string; end_at: string }>;
  assignment_count?: number;
  assignments?: string[];
}

export const DATA_SCOPE_LABELS: Record<DataScopeType, string> = {
  ALL: '全部',
  DEPT: '本部门',
  DEPT_TREE: '本部门及下级',
  SELF: '仅本人',
  CUSTOMER: '指定客户',
  TERMINAL_CUSTOMER: '指定终端客户',
};

// --------------------------------------------
// 合同流程（S2 contract-flow）
// --------------------------------------------
export type { FlowStepConfig, FlowStepKind, AutoConditionDef, ContractDateField } from './shared/domain/contractFlow';

export type FlowContractType = 'purchase' | 'sales';
export type SlaState = 'OK' | 'WARN' | 'OVERDUE';

export interface CurrentStepView {
  source: 'DRAFT' | 'RETURNED' | 'FLOW' | 'CHANGE';
  step_name: string;
  step_kind?: string;
  task_type?: string;
  handlers: Array<{ id: number; name: string; on_behalf_of?: string | null }>;
  arrived_at: string | null;
  due_at?: string | null;
  stay_work_hours: number;
  sla: SlaState;
  overdue_work_hours: number;
  urgent: boolean;
}

export interface FlowTaskView {
  id: number;
  flow_id: number;
  contract_type: 'PURCHASE' | 'SALES';
  contract_id: number;
  round_no: number;
  step_seq: number;
  step_name: string;
  step_kind: 'APPROVE' | 'HANDLE' | 'AUTO';
  task_type: 'NORMAL' | 'RESUBMIT' | 'CHANGE' | 'REVOKE_CONFIRM';
  batch: number;
  change_request_id: number | null;
  handler_id: number;
  handler_name: string;
  principal_id: number | null;
  principal_name: string | null;
  status: string;
  status_label: string;
  arrived_at: string;
  warn_at: string | null;
  due_at: string | null;
  done_at: string | null;
  done_by: number | null;
  done_by_name: string | null;
  comment: string | null;
  evidence_doc_no: string | null;
  offline_approver: string | null;
  offline_date: string | null;
  reopen_count: number;
  sla: SlaState;
  used_work_hours: number;
  attachments: Array<{ id: number; kind: string; kind_label: string; file_name: string; mime: string; size: number }>;
}

export interface MyFlowTask extends FlowTaskView {
  ops: string[];
  return_targets: Array<{ value: string | number; label: string }>;
  required_attachment_kind: string | null;
  hint: string | null;
}

export interface FlowStepView {
  seq: number;
  name: string;
  kind: 'APPROVE' | 'HANDLE' | 'AUTO';
  handler_type: string;
  pass_mode: string;
  time_limit?: number | null;
  time_unit?: string | null;
  due_date_field?: string | null;
  required_attachment_kind?: string | null;
  required_attachment_label?: string | null;
  auto_condition?: string | null;
  auto_condition_name?: string | null;
  hint?: string | null;
  state: string;
  tasks: FlowTaskView[];
}

export interface ChangeRequestView {
  id: number;
  change_no: string;
  kind: 'MODIFY' | 'TERMINATE' | 'REVOKE_APPROVAL';
  kind_label: string;
  status: string;
  reason: string;
  apply_error: string | null;
  created_by_name: string;
  created_at: string;
  diff: any;
  tasks: FlowTaskView[];
}

export interface FollowupView {
  id: number;
  content: string;
  next_action_at: string | null;
  owner_id: number;
  owner_name: string;
  status: 'OPEN' | 'DONE';
  created_at: string;
  done_at: string | null;
}

export interface FlowAxis {
  contract: { type: 'PURCHASE' | 'SALES'; id: number; contract_no: string; title: string; audit_status: string; owner_id: number | null; owner_name: string };
  flow: null | { id: number; round_no: number; status: string; phase: string; urgent: number; submitter_id: number; submitter_name: string; submitted_at: string; returned_at: string | null; finished_at: string | null };
  steps: FlowStepView[];
  history: FlowTaskView[];
  logs: Array<{ id: number; action: string; operator: string; comment: string | null; payload: any; created_at: string; source: string }>;
  change_requests: ChangeRequestView[];
  followups: FollowupView[];
  current_steps: CurrentStepView[];
  progress: { done: number; total: number };
  stuck: { stuck: boolean; reasons: string[] };
  my_tasks: MyFlowTask[];
  actions: {
    can_submit: boolean;
    can_withdraw: boolean;
    can_urge: boolean;
    offline_tasks: Array<{ id: number; step_name: string; handler_name: string }>;
    can_intervene: boolean;
    can_revoke: boolean;
    can_change: boolean;
    can_terminate: boolean;
    can_withdraw_request: number | null;
    intervene_return_targets: Array<{ seq: number; name: string }>;
  };
}

export interface FlowPreview {
  steps: Array<{
    seq: number; name: string; kind: string; pass_mode: string; time_limit?: number | null; time_unit?: string | null;
    due_date_field?: string | null; auto_condition?: string | null; auto_condition_param?: string | null;
    handlers: Array<{ id: number; name: string; on_behalf_of: string | null }>;
    no_handler: boolean; unconfigured: boolean; auto_pass: string | null;
  }>;
  violations: Array<{ field: string; message: string }>;
  unconfigured: boolean;
  resume: { seq: number; name: string } | null;
  audit_status: string;
}

export interface ContractTrackingRow {
  contract_type: 'PURCHASE' | 'SALES';
  contract_id: number;
  contract_no: string;
  partner_name: string;
  project_name: string | null;
  terminal_customer_name: string | null;
  total_amount: number | null;
  audit_status: string;
  owner_id: number | null;
  owner_name: string;
  current_steps: CurrentStepView[];
  progress: { done: number; total: number };
  stuck: boolean;
  stuck_reasons: string[];
  flow_status: string | null;
}

export interface MyTaskItem extends FlowTaskView {
  contract_no: string;
  contract_title: string;
  total_amount: number | null;
  urgent: boolean;
  submitter_name: string;
  change_no: string | null;
  change_kind_label: string | null;
  stay_work_hours: number;
}

export interface TrackingBoard {
  by_handler: Array<{
    handler_id: number; handler_name: string; contract_count: number; task_count: number; overdue_count: number; max_stay_work_hours: number;
    tasks: Array<{ task_id: number; contract_type: 'PURCHASE' | 'SALES'; contract_id: number; contract_no: string; step_name: string; sla: SlaState; stay_work_hours: number }>;
  }>;
  by_step: Array<{ step_name: string; done_count: number; avg_work_hours: number; overdue_ratio: number }>;
}

export interface WorkCalendarView {
  segments: Array<[string, string]>;
  workdays: number[];
  utc_offset_minutes: number;
  daily_work_hours: number;
  days: Array<{ date: string; is_workday: boolean; remark: string | null }>;
}

// --------------------------------------------
// S3：附件、款项、冲红
// --------------------------------------------
export interface AttachmentItem {
  id: number;
  entity_type: string;
  entity_id: number;
  kind: string;
  kind_label: string;
  file_name: string;
  mime: string;
  size: number;
  remark: string | null;
  uploaded_by: number;
  uploaded_by_name: string | null;
  uploaded_at: string;
  source: 'PC' | 'MOBILE';
}

export type { TermTriggerEvent, TermInvoiceRule, TermStatusCode };

export interface PaymentTermDraft {
  id?: number;
  name_code: string;
  name: string;
  ratio?: number | null;
  amount: number;
  trigger_event: TermTriggerEvent;
  offset_days: number;
  fixed_date?: string | null;
  invoice_rule: TermInvoiceRule;
  remarks?: string | null;
}

export interface PaymentTermView extends PaymentTermDraft {
  id: number;
  seq: number;
  trigger_date: string | null;
  plan_date: string | null;
  status: TermStatusCode;
  settled_amount: number;
  unsettled_amount: number;
  invoiced_amount: number;
  uninvoiced_amount: number;
}

export interface PaymentTermsView {
  terms: PaymentTermView[];
  has_terms: boolean;
  total_amount: number;
  terms_total: number;
  total_matches: boolean;
  unallocated_settled: number;
  unallocated_invoiced: number;
  warnings?: string[];
}

export interface PaymentTermPresets {
  presets: Array<{ label: string; terms: Array<Omit<PaymentTermDraft, 'amount'> & { ratio: number }> }>;
  names: Array<{ code: string; label: string }>;
  triggers: Array<{ code: TermTriggerEvent; label: string }>;
  invoice_rules: Array<{ code: TermInvoiceRule; label: string }>;
}

export interface StockReverseCheck {
  document: StockDocument;
  direction: 'IN' | 'OUT';
  can_reverse: boolean;
  items: Array<{ serial_number: string; product_name: string; reversed_at: string | null; device_status: string; downstream: string[]; eligible: boolean; reason: string | null }>;
  /** S5：经库存账的单据（领用、盘点调整、数量物料出入库）按通用冲红，数量行可部分冲红 */
  generic?: boolean;
  quantity_lines?: Array<{ line_id: number; product_id: number; product_name: string; quantity: number; remaining: number }>;
}

// ============================================
// 仓储作业（S5）：仓库与库位、库存查看、验收、预留、调拨、领用、报废、确认环节、盘点、资产核对
// 枚举与中文名在 shared/domain/inventory.ts、stocktake.ts、confirmFlow.ts
// ============================================

export type { WarehouseType, TrackMode, ConfirmBizType, ConfirmStepConfig };

export interface WarehouseBin {
  id: number;
  warehouse_id: number;
  code: string;
  remark?: string | null;
  status: 'ACTIVE' | 'DISABLED';
}

export interface Warehouse {
  id: number;
  code: string;
  name: string;
  type: WarehouseType;
  counts_available: boolean;
  terminal_customer_id?: number | null;
  terminal_customer_name?: string | null;
  address?: string | null;
  status: 'ACTIVE' | 'DISABLED';
  created_at?: string;
  manager_ids: number[];
  manager_names: string[];
  bin_count: number;
  stock_quantity: number;
  /** 系统仓库（在途、待检、不合格、维修）：不能新建同类、不能停用 */
  system: boolean;
}

export interface WarehouseDetail extends Warehouse {
  bins: WarehouseBin[];
}

export interface WarehouseInput {
  code?: string;
  name?: string;
  type?: WarehouseType;
  terminal_customer_id?: number | null;
  address?: string | null;
  manager_ids?: number[];
  status?: 'ACTIVE' | 'DISABLED';
}

export interface BinLabels {
  warehouse: { id: number; code: string; name: string };
  labels: Array<{ bin_id: number; code: string; text: string; title: string }>;
}

export interface StockSummaryWarehouseRow {
  warehouse_id: number;
  warehouse_name: string;
  warehouse_type: WarehouseType;
  counts_available: boolean;
  on_hand: number;
  reserved: number;
  available: number;
}

export interface StockSummaryProduct {
  product_id: number;
  model_name: string;
  model_code?: string | null;
  track_mode: TrackMode;
  unit?: string | null;
  on_hand: number;
  reserved: number;
  available: number;
  inspecting: number;
  nonconforming: number;
  in_repair: number;
  in_transit: number;
  purchase_on_way: number;
  safety_qty: number | null;
  max_qty: number | null;
  below_safety: boolean;
  above_max: boolean;
  /** 无金额权限时为 null */
  amount: number | null;
  warehouses: StockSummaryWarehouseRow[];
}

export interface StockSummary {
  products: StockSummaryProduct[];
  amount_visible: boolean;
}

export interface StockSerialRow {
  id: number;
  serial_number: string;
  product_model_id: number;
  model_name: string;
  warehouse_id: number;
  warehouse_name: string | null;
  warehouse_type: WarehouseType | null;
  bin_id: number | null;
  bin_code: string | null;
  inbound_at: string | null;
  source: string | null;
  reserved_contract_id: number | null;
  reserved_contract_no: string | null;
  reservation_id: number | null;
  age_days: number | null;
}

export interface StockSettingsInput {
  track_mode?: TrackMode;
  unit?: string | null;
  safety_qty?: number | null;
  max_qty?: number | null;
}

// ---------------- 确认环节 ----------------
export interface ConfirmTaskRow {
  id: number;
  flow_id: number;
  biz_type: ConfirmBizType;
  biz_id: number;
  round_no: number;
  step_seq: number;
  step_name: string;
  handler_id: number;
  principal_id: number | null;
  status: string;
  arrived_at: string;
  warn_at: string | null;
  due_at: string | null;
  done_at: string | null;
  comment: string | null;
}

export interface ConfirmTaskView extends ConfirmTaskRow {
  handler_name: string;
  principal_name: string | null;
  mine: boolean;
}

export interface ConfirmLog {
  id: number;
  biz_type: ConfirmBizType;
  biz_id: number;
  task_id: number | null;
  action: string;
  operator_id: number | null;
  operator: string | null;
  source: string;
  comment: string | null;
  created_at: string;
}

export interface ConfirmFlowView {
  id: number;
  biz_type: ConfirmBizType;
  biz_id: number;
  round_no: number;
  status: ConfirmStatus;
  current_seq: number | null;
  submitter_id: number;
  submitter_name: string;
  amount: number | null;
  warehouse_id: number | null;
  biz_no: string | null;
  title: string | null;
  started_at: string;
  finished_at: string | null;
  steps: ConfirmStepConfig[];
  tasks: ConfirmTaskView[];
  logs: ConfirmLog[];
  can_withdraw: boolean;
}

export interface MyConfirmTask extends ConfirmTaskRow {
  biz_no: string | null;
  title: string | null;
  submitter_id: number;
  amount: number | null;
  biz_label: string;
  submitter_name: string;
}

export interface ConfirmTaskDetail {
  task: ConfirmTaskRow;
  flow: ConfirmFlowView | null;
  biz_label: string;
}

export interface ConfirmConfigs {
  biz_types: Record<ConfirmBizType, string>;
  handler_types: Record<ConfirmHandlerType, string>;
  configs: Record<ConfirmBizType, ConfirmStepConfig[]>;
}

// ---------------- 到货验收 ----------------
export type InspectionCheckCode = 'APPEARANCE' | 'ACCESSORIES' | 'CERTIFICATE' | 'POWER_ON';

export interface InspectionLine {
  id: number;
  arrival_doc_id: number;
  contract_id: number;
  contract_line_id: number;
  product_id: number;
  serial_number: string | null;
  quantity: number;
  /** null = 待检；PASS / FAIL / CONCESSION（让步接收后）/ RETURNED（已退供应商）/ REVERSED（入库已冲红） */
  result: 'PASS' | 'FAIL' | 'CONCESSION' | 'RETURNED' | 'REVERSED' | null;
  checks: Partial<Record<InspectionCheckCode, boolean>> | null;
  reason: string | null;
  target_warehouse_id: number | null;
  target_bin_id: number | null;
  intended_warehouse_id: number | null;
  inspector_id: number | null;
  inspected_at: string | null;
  disposal: 'RETURN_SUPPLIER' | 'CONCESSION' | null;
  disposal_doc_id: number | null;
  created_at: string;
  model_name: string;
  model_code?: string | null;
  material_attribute?: string | null;
  track_mode: TrackMode;
  contract_no: string | null;
  supplier_name: string | null;
  arrival_doc_no: string | null;
  intended_warehouse_name: string | null;
  target_warehouse_name: string | null;
  waiting_days: number | null;
  confirm: ConfirmFlowView | null;
}

export interface InspectionResultInput {
  line_id: number;
  result: 'PASS' | 'FAIL';
  quantity?: number;
  checks?: Partial<Record<InspectionCheckCode, boolean>>;
  reason?: string;
  target_warehouse_id?: number;
  target_bin_id?: number;
}

// ---------------- 预留 ----------------
export interface ReservationLine {
  id: number;
  product_model_id: number;
  product_name: string;
  track_mode: TrackMode;
  quantity: number;
  shipped: number;
  reserved: number;
  need: number;
  available: number;
  purchase_on_way: number;
  shortage: string | null;
  warehouses: StockSummaryWarehouseRow[];
}

export interface StockReservation {
  id: number;
  contract_id: number;
  contract_line_id: number;
  product_id: number;
  serial_number: string | null;
  quantity: number;
  warehouse_id: number;
  warehouse_name: string | null;
  status: 'ACTIVE' | 'CONSUMED' | 'RELEASED';
  created_by: number;
  created_at: string;
  closed_at: string | null;
  release_reason: string | null;
  consumed_doc_no?: string | null;
}

export interface ReservationsView {
  contract: { id: number; contract_no: string; audit_status: string | null; owner_id: number | null };
  lines: ReservationLine[];
  reservations: StockReservation[];
}

export interface ReservationCreateInput {
  line_id: number;
  warehouse_id?: number;
  quantity?: number;
  serial_numbers?: string[];
}

// ---------------- 调拨 ----------------
export interface TransferLine {
  id: number;
  transfer_id: number;
  product_id: number;
  serial_number: string | null;
  quantity: number;
  received_quantity: number;
  rejected_quantity: number;
  diff_reason: string | null;
  from_bin_id: number | null;
  from_bin_code: string | null;
  model_name: string;
  model_code?: string | null;
  track_mode: TrackMode;
}

export interface TransferOrder {
  id: number;
  transfer_no: string;
  from_warehouse_id: number;
  to_warehouse_id: number;
  reason: string;
  eta: string | null;
  status: TransferStatus;
  receiver_id: number | null;
  out_doc_id: number | null;
  reverse_of_id?: number | null;
  cancel_reason?: string | null;
  proxy_reason?: string | null;
  created_by: number;
  created_at: string;
  sent_at: string | null;
  finished_at: string | null;
  from_warehouse_name: string;
  to_warehouse_name: string;
  created_by_name: string;
  receiver_names: string[];
  lines: TransferLine[];
  can_receive: boolean;
  can_proxy_receive: boolean;
  can_reassign: boolean;
  /** 发出人同时是目标仓库负责人：发出即签收 */
  auto_received?: boolean;
}

/** 移库：同一仓库内换库位（to_bin_id 为空 = 不分库位） */
export interface BinMoveInput {
  warehouse_id: number;
  to_bin_id: number | null;
  serial_numbers?: string[];
  lines?: Array<{ product_id: number; quantity: number; from_bin_id: number | null }>;
  remarks?: string;
}

export interface TransferCreateInput {
  from_warehouse_id: number;
  to_warehouse_id: number;
  reason: string;
  eta?: string | null;
  lines: Array<{ serial_number?: string; serial_numbers?: string[]; product_id?: number; quantity?: number; from_bin_id?: number | null }>;
  send?: boolean;
}

export interface TransferReceiveInput {
  lines: Array<{ id: number; received?: number; rejected?: number; reason?: string; to_bin_id?: number | null }>;
  proxy_reason?: string;
}

// ---------------- 领用 ----------------
export interface MaterialIssueLine {
  id: number;
  issue_id: number;
  product_id: number;
  serial_number: string | null;
  quantity: number;
  returned_quantity: number;
  bin_id: number | null;
  old_part_sn: string | null;
  old_part_disposal: OldPartDisposal;
  old_part_received_at: string | null;
  old_part_doc_id: number | null;
  model_name: string;
  model_code?: string | null;
  track_mode: TrackMode;
}

export interface MaterialIssue {
  id: number;
  issue_no: string;
  warehouse_id: number;
  purpose: 'REPAIR' | 'OTHER';
  repair_ticket_id: number | null;
  purpose_text: string | null;
  status: string;
  out_doc_id: number | null;
  created_by: number;
  created_at: string;
  warehouse_name: string | null;
  created_by_name: string;
  repair_ticket: { id: number; ticket_no: string; device_sn: string | null; terminal_customer_name: string | null } | null;
  out_doc: { id: number; doc_no: string; reversed: number } | null;
  lines: MaterialIssueLine[];
}

export interface MaterialIssueCreateInput {
  warehouse_id?: number;
  purpose: 'REPAIR' | 'OTHER';
  repair_ticket_id?: number | null;
  purpose_text?: string;
  lines: Array<{ serial_number?: string; product_id?: number; quantity?: number; bin_id?: number | null; old_part_sn?: string; old_part_disposal?: OldPartDisposal }>;
}

// ---------------- 报废 ----------------
export interface ScrapLine {
  id: number;
  scrap_id: number;
  product_id: number;
  serial_number: string | null;
  quantity: number;
  warehouse_id: number;
  bin_id: number | null;
  amount: number | null;
  model_name: string;
  model_code?: string | null;
  warehouse_name: string | null;
}

export interface ScrapOrder {
  id: number;
  scrap_no: string;
  reason_code: ScrapReason;
  opinion: string;
  data_cleared: number;
  photo_attachment_ids: number[];
  source: string;
  source_ref: string | null;
  status: ScrapStatus;
  out_doc_id: number | null;
  out_doc_no: string | null;
  disposal_mode: string | null;
  disposal_date: string | null;
  disposal_note?: string | null;
  cancel_reason?: string | null;
  created_by: number;
  created_by_name: string;
  created_at: string;
  total_amount: number | null;
  lines: ScrapLine[];
  confirm: ConfirmFlowView | null;
}

export interface ScrapInput {
  reason_code: ScrapReason;
  opinion: string;
  data_cleared?: boolean;
  photo_attachment_ids?: number[];
  lines: Array<{ serial_number?: string; product_id?: number; quantity?: number; warehouse_id?: number; bin_id?: number | null }>;
  submit?: boolean;
}

// ---------------- 盘点 ----------------
export interface StocktakeScope {
  warehouse_ids: number[];
  bin_ids?: number[] | null;
  product_ids?: number[] | null;
}

export interface StocktakeAssignment {
  stocktake_id: number;
  user_id: number;
  bin_ids: number[];
  submitted_at: string | null;
  submitted_by: number | null;
  user_name: string;
  submitted_by_name: string | null;
}

interface StocktakeBase {
  id: number;
  stocktake_no: string;
  kind: StocktakeKind;
  scope: StocktakeScope;
  status: StocktakeStatus;
  planned_date: string;
  reviewer_id: number;
  reviewer_name: string;
  schedule_id: number | null;
  snapshot_at: string | null;
  submitted_at: string | null;
  finished_at: string | null;
  void_reason: string | null;
  created_by: number | null;
  created_at: string;
  warehouse_names: string[];
}

export interface StocktakeListItem extends StocktakeBase {
  counter_names: string[];
  submitted: number;
  counters: number;
  my_role: 'COUNTER' | 'REVIEWER' | null;
}

export interface StocktakeDetail extends StocktakeBase {
  created_by_name: string | null;
  reviewed_at?: string | null;
  diff_amount?: number | null;
  assignments: StocktakeAssignment[];
  confirm: ConfirmFlowView | null;
  adjust_docs: Array<{ id: number; doc_no: string; business_type: string; reversed: number }>;
  partially_reversed: boolean;
  me: { is_counter: boolean; is_reviewer: boolean; can_manage: boolean } | null;
}

export interface StocktakeProgress {
  status: StocktakeStatus;
  counted: number;
  uncounted: number;
  diffs: number;
  diff_breakdown: Record<string, number>;
  my_scans: number | null;
  my_submitted_at: string | null;
  uncounted_list: Array<{ product_id: number; product_name: string; serial_number: string | null; warehouse_id?: number; bin_id?: number; warehouse_name?: string | null; bin_code: string | null; book_quantity: number }>;
  recent: Array<{ id: number; serial_number: string | null; product_name: string | null; quantity: number | null; feedback: string | null; warehouse_name?: string | null; bin_code: string | null; scanned_at: string; superseded: boolean }>;
}

export interface StocktakeDiff {
  id: number;
  stocktake_id: number;
  diff_type: StocktakeDiffType;
  product_id: number | null;
  serial_number: string | null;
  book_quantity: number;
  count_quantity: number;
  book_warehouse_id: number | null;
  book_bin_id: number | null;
  found_warehouse_id: number | null;
  found_bin_id: number | null;
  book_status_id: string | null;
  reason_code: DiffReasonCode | null;
  action: DiffAction | null;
  note: string | null;
  amount: number | null;
  auto_resolved: boolean;
  resolved_by_doc: string | null;
  recount_requested: boolean;
  adjust_doc_id?: number | null;
  scrap_order_id?: number | null;
  model_name: string | null;
  model_code?: string | null;
  book_warehouse_name: string | null;
  found_warehouse_name: string | null;
  book_bin_code: string | null;
  found_bin_code: string | null;
  type_label: string;
  allowed_actions: DiffAction[];
  book_status_name: string | null;
  /** 未处理时的建议（“全部按建议处理”按此填写） */
  suggestion?: { reason_code: DiffReasonCode; action: DiffAction; note: string } | null;
}

/** 盘点录入（电脑端粘贴 / 扫码枪、手机扫码共用） */
export interface StocktakeScanInput {
  client_scan_id: string;
  scanned_at: string;
  warehouse_id: number;
  bin_id: number;
  serial_number?: string;
  raw_text?: string;
  product_id?: number;
  quantity?: number;
}

export interface StocktakeScanResult {
  client_scan_id: string;
  accepted: boolean;
  feedback: string;
  message: string;
  serial_number?: string | null;
  scan_id?: number;
}

export interface StocktakeDiffsView {
  status: StocktakeStatus;
  amount_visible: boolean;
  diffs: StocktakeDiff[];
  reason_labels: Record<DiffReasonCode, string>;
  action_labels: Record<DiffAction, string>;
}

export interface StocktakeCreateInput {
  kind: StocktakeKind;
  scope: StocktakeScope;
  planned_date: string;
  /** 不填由创建人复核；可以是盘点人 */
  reviewer_id?: number | null;
  assignments: Array<{ user_id: number; bin_ids?: number[] }>;
}

export interface StocktakeSchedule {
  id: number;
  name: string;
  kind: StocktakeKind;
  scope: StocktakeScope;
  period: 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  day_of_period: number;
  counter_ids: number[];
  reviewer_id: number;
  reviewer_name: string;
  enabled: boolean;
  last_generated_at: string | null;
}

export interface StocktakeScheduleInput {
  name: string;
  kind: StocktakeKind;
  scope: StocktakeScope;
  period: 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  day_of_period: number;
  counter_ids: number[];
  /** 不填由建计划的人复核 */
  reviewer_id?: number | null;
  enabled: boolean;
}

// ---------------- 年度在用设备核对 ----------------
export interface AssetCheck {
  id: number;
  year: number;
  terminal_customer_id: number | null;
  terminal_customer_name: string | null;
  device_id: number;
  reason: 'NOT_SEEN' | 'LOCATION_MISMATCH';
  handler_id: number | null;
  handler_name: string | null;
  status: 'PENDING' | 'FOUND' | 'LOCATION_FIXED' | 'LOST' | 'WITHDRAWN';
  result_note: string | null;
  result_at: string | null;
  serial_number: string;
  model_name: string | null;
  location: string | null;
  current_company_name: string | null;
  last_seen_at: string | null;
}

// ============================================
// 现场运维（S6）：运维档案、安装位置、安装验收、巡查养护、院方确认、异常跟踪、维修时限、培训考核、SPD 核查、看板、月报
// 结构与 backend/site/*.ts 的 view() / list() 返回一致
// ============================================

export interface SiteProfileRow {
  terminal_customer_id: number;
  terminal_customer_name: string;
  has_profile: boolean;
  hospital_owner_name: string | null;
  engineer_id: number | null;
  engineer_name: string | null;
  site_staff_names: string[];
  /** 缺的必填项（院内责任人、手机、默认工程师） */
  gaps: string[];
  /** 试运行 + 在用设备数 */
  in_use: number;
}

export interface SiteLocation {
  id: number;
  terminal_customer_id: number;
  campus: string | null;
  building_floor: string | null;
  dept_name: string;
  dept_type: DeptType;
  dept_type_label: string;
  spot: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  status: 'ACTIVE' | 'DISABLED';
  /** 院区 / 楼层 / 科室 / 具体位置 */
  text: string | null;
}

export interface SiteLocationInput {
  terminal_customer_id?: number;
  campus?: string | null;
  building_floor?: string | null;
  dept_name: string;
  dept_type: DeptType;
  spot?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  status?: 'ACTIVE' | 'DISABLED';
}

export interface SiteProfile {
  terminal_customer_id: number;
  terminal_customer_name: string;
  hospital_owner_name?: string | null;
  hospital_owner_phone?: string | null;
  site_staff_ids: number[];
  engineer_id?: number | null;
  dispatcher_id?: number | null;
  service_phone?: string | null;
  sales_scale?: string | null;
  managed_scopes: string[];
  responsibility_attachment_id?: number | null;
  self_check_attachment_id?: number | null;
  self_check_year?: number | null;
  updated_at?: string | null;
  engineer_name: string | null;
  dispatcher_name: string | null;
  site_staff_names: string[];
  gaps: string[];
  /** 运行状态 → 台数（NONE 为未投用） */
  device_counts: Record<string, number>;
  locations: SiteLocation[];
}

export interface SiteProfileInput {
  hospital_owner_name?: string | null;
  hospital_owner_phone?: string | null;
  site_staff_ids?: number[];
  engineer_id?: number | null;
  dispatcher_id?: number | null;
  service_phone?: string | null;
  sales_scale?: string | null;
  managed_scopes?: string[];
  responsibility_attachment_id?: number | null;
  self_check_attachment_id?: number | null;
  /** 默认工程师变更时，把未完成的计划、工单、异常一并转给新工程师 */
  transfer_open_work?: boolean;
}

export interface SiteOpenWork {
  plans: number;
  tickets: number;
  issues: number;
}

export interface DeviceSiteView {
  device_id: number;
  serial_number: string;
  operation_status: OperationStatus | null;
  operation_status_label: string | null;
  category: DeviceCategory;
  site_location_id: number | null;
  location_text: string | null;
  terminal_customer_id: number | null;
  terminal_customer_name: string;
  commissioned_at: string | null;
  suspended_at: string | null;
  suspend_reason: string | null;
  expected_resume_at: string | null;
  /** 一级、二级未关闭工单：显示“维修中”标记，不改运行状态 */
  repairing: boolean;
  open_repair: { id: number; ticket_no: string; level: number | null } | null;
  pending_plans: Array<{ id: number; plan_no: string; kind: CheckKind; due_date: string; status: string }>;
  recent_records: Array<{ id: number; record_no: string; kind: CheckKind; submitted_at: string | null; status: string; outcome: string | null }>;
}

export type { QuizAnswerDetail, QuizQuestion, SopGuide };

export interface SiteAttachmentBrief {
  id: number;
  file_name: string;
  mime: string;
  size: number;
  kind: string;
  kind_label: string;
  uploaded_at: string;
}

export interface CheckItem {
  id: number;
  device_category: string;
  kind: CheckKind;
  seq: number;
  item_group: string | null;
  name: string;
  standard: string | null;
  abnormal_guide?: string | null;
  evidence_hint?: string | null;
  code: string | null;
  is_key: number;
  result_type: ResultType;
  unit: string | null;
  range_min: number | null;
  range_max: number | null;
  basis: string | null;
  enabled: number;
}

export interface CheckItemInput {
  device_category?: string;
  kind?: CheckKind;
  seq?: number;
  item_group?: string | null;
  name: string;
  standard?: string | null;
  abnormal_guide?: string | null;
  evidence_hint?: string | null;
  is_key?: boolean;
  result_type?: ResultType;
  unit?: string | null;
  range_min?: number | string | null;
  range_max?: number | string | null;
  basis?: string | null;
  enabled?: boolean;
}

export interface PlanRule {
  id?: number;
  /** 设备类别，或 ALL（全部类别） */
  device_category: string;
  kind: CheckKind;
  frequency: 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  generate_rule: string;
  due_rule: string;
  enabled: number | boolean;
}

export interface RepairLevelRule {
  device_category: string;
  symptom: string;
  level: number;
}

export interface EmergencyPlanSetting {
  attachment_id: number | null;
  file_name: string | null;
  uploaded_at: string | null;
}

export interface AnnualPlanView {
  year: number;
  /** 月份、巡查、维护保养 / 检查、培训、其他重点工作、责任人 */
  rows: string[][];
}

export interface SiteConfirmation {
  id: number;
  biz_type: 'INSPECTION' | 'REPAIR' | 'ACCEPTANCE';
  biz_id: number;
  /** NONE：按设置无需院方确认（巡查养护，提交即确认） */
  mode: 'SIGNATURE' | 'SMS' | 'NONE';
  phone: string | null;
  expires_at: string | null;
  status: 'SENT' | 'CONFIRMED' | 'OBJECTED' | 'EXPIRED' | 'UNCONFIRMED_CLOSED';
  signer_name: string | null;
  signature_attachment_id: number | null;
  objection: string | null;
  sent_at: string | null;
  resent_at: string | null;
  reminded_at: string | null;
  confirmed_at: string | null;
  closed_note: string | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
  has_link: boolean;
  /** 按批确认的批号；同批记录共用一次签名或一条短信 */
  batch_no: string | null;
  batch_size: number;
}

/** 巡查养护院方确认设置（WP2） */
export interface InspectionConfirmModeSetting {
  value: 'BATCH' | 'NONE';
  label: string;
  options: Record<'BATCH' | 'NONE', string>;
  updated_by_name: string | null;
  updated_at: string | null;
}

/** 批量处理结果中的计划（WP2） */
export interface BatchPlanBrief {
  plan_id: number;
  plan_no: string | null;
  device_sn: string | null;
  device: string;
  kind: CheckKind | null;
  kind_label: string | null;
  terminal_customer_id: number | null;
  terminal_customer_name: string;
}

export interface BatchCompleteResult {
  completed: Array<BatchPlanBrief & { record_id: number; record_no: string }>;
  skipped: Array<BatchPlanBrief & { reason: string }>;
  confirm_mode: 'BATCH' | 'NONE';
}

export interface BatchPlanUpdateResult {
  updated: number[];
  skipped: Array<BatchPlanBrief & { reason: string }>;
}

export interface BatchConfirmResult {
  batch_no: string;
  mode: 'SIGNATURE' | 'SMS';
  count: number;
  biz_ids: number[];
}

export interface SiteConfirmRequest {
  mode: 'SIGNATURE' | 'SMS';
  signer_name?: string;
  signature_attachment_id?: number;
  /** 不填时发到运维档案的院内设备责任人手机 */
  phone?: string;
}

export interface SiteLog {
  id: number;
  action: string;
  operator_id: number | null;
  operator: string | null;
  comment: string | null;
  created_at: string;
  source?: string;
}

export type AcceptanceStatus = 'INSTALLING' | 'TRIAL' | 'PENDING_CONFIRM' | 'ACCEPTED' | 'CONDITIONAL' | 'FAILED';

export interface AcceptanceDevice {
  acceptance_id: number;
  device_id: number;
  site_location_id: number;
  result: 'PASS' | 'FAIL';
  serial_number: string;
  model_name: string | null;
  operation_status: OperationStatus | null;
  commissioned_at: string | null;
  warranty_end_date: string | null;
  location: string | null;
}

export interface Acceptance {
  id: number;
  acceptance_no: string;
  sales_contract_id: number;
  terminal_customer_id: number;
  terminal_customer_name: string;
  lead_engineer_id: number;
  lead_engineer_name: string | null;
  round_no: number;
  tests: AcceptanceTest[];
  open_items: OpenItem[];
  training_id: number | null;
  conclusion: 'PASS' | 'CONDITIONAL' | 'FAIL' | null;
  hospital_acceptor: string | null;
  status: AcceptanceStatus;
  status_label: string;
  trial_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  contract: { id: number; contract_no: string; project_name: string | null } | null;
  devices: AcceptanceDevice[];
  device_count?: number;
  confirmations: SiteConfirmation[];
  logs?: SiteLog[];
  issues: Array<{ id: number; issue_no: string; description: string; status: string; due_date: string }>;
}

export interface AcceptanceCandidate {
  id: number;
  serial_number: string;
  model_name: string | null;
  operation_status: OperationStatus | null;
  site_location_id: number | null;
  location: string | null;
}

/** GET /api/acceptances/contracts：已审核、还有待验收设备的销售合同 */
export interface AcceptanceContract {
  id: number;
  contract_no: string;
  project_name: string | null;
  terminal_customer_id: number;
  terminal_customer_name: string;
  pending_devices: number;
}

export interface AcceptanceCreateInput {
  sales_contract_id: number;
  lead_engineer_id?: number;
  devices: Array<{ device_id: number; site_location_id: number }>;
  training_id?: number;
}

export interface AcceptanceConfirmInput extends Partial<SiteConfirmRequest> {
  conclusion: 'PASS' | 'CONDITIONAL' | 'FAIL';
  open_items?: OpenItem[];
  hospital_acceptor?: string;
}

export type PlanStatus = 'PENDING' | 'DONE' | 'OVERDUE' | 'CANCELLED' | 'EXEMPT';

export interface MaintenancePlan {
  id: number;
  plan_no: string;
  device_id: number;
  terminal_customer_id: number | null;
  terminal_customer_name: string | null;
  kind: CheckKind;
  kind_label: string;
  period: string;
  plan_date: string;
  due_date: string;
  engineer_id: number | null;
  engineer_name: string | null;
  status: PlanStatus;
  record_id: number | null;
  cancel_reason: string | null;
  adjust_reason: string | null;
  device_sn: string;
  model_name: string | null;
  location: string | null;
  /** 设备库存状态；REPAIR = 返厂维修中（WP5，截止时仍在返厂的计划记为返厂免检） */
  device_status_id?: string | null;
}

export type InspectionStatus = 'DRAFT' | 'PENDING_CONFIRM' | 'CONFIRMED' | 'UNCONFIRMED_CLOSED' | 'VOID' | 'CORRECTION' | 'CLOSED';

export interface InspectionRecordRow {
  id: number;
  record_no: string;
  kind: CheckKind;
  kind_label: string;
  device_id: number;
  terminal_customer_id: number | null;
  terminal_customer_name: string | null;
  engineer_id: number;
  engineer_name: string | null;
  started_at: string;
  submitted_at: string | null;
  outcome: 'ALL_OK' | 'HAS_ISSUE' | 'DEVICE_NOT_FOUND' | null;
  status: InspectionStatus;
  corrects_record_id: number | null;
  device_sn: string;
  model_name: string | null;
  /** BATCH：一键批量完成（全部正常） */
  entry_mode: 'BATCH' | null;
  /** 已确认时的确认方式；NONE 为按设置不需要院方确认（提交即完成） */
  confirm_mode?: 'SIGNATURE' | 'SMS' | 'NONE' | null;
  /** 快照 SOP 编号与整单留痕附件数 */
  sop_code?: string | null;
  trace_count?: number;
}

export interface InspectionItemResult extends CheckItem {
  result: 'OK' | 'NG' | 'NA';
  value: number | null;
  text_value: string | null;
  description: string | null;
  action: string | null;
  photo_ids: number[];
  transfer_to: 'NONE' | 'ISSUE' | 'REPAIR';
  transfer_ref_id: number | null;
}

export interface InspectionRecord extends InspectionRecordRow {
  plan_id: number | null;
  geo: string | null;
  sop?: SopGuide | null;
  attachments?: SiteAttachmentBrief[];
  ref_tool_name: string | null;
  ref_tool_no: string | null;
  ref_tool_cert_no: string | null;
  ref_tool_cert_expire: string | null;
  note: string | null;
  photo_ids: number[];
  correct_reason: string | null;
  void_reason: string | null;
  location: string | null;
  items: InspectionItemResult[];
  confirmations: SiteConfirmation[];
  corrections: Array<{ id: number; record_no: string; correct_reason: string | null; submitted_at: string | null }>;
}

export type SiteIssueStatus = 'OPEN' | 'DONE' | 'TO_REPAIR' | 'CANCELLED';

export interface SiteIssue {
  id: number;
  issue_no: string;
  source: 'INSPECTION' | 'ACCEPTANCE' | 'SPD_CHECK' | 'MANUAL';
  source_ref: string | null;
  device_id: number | null;
  terminal_customer_id: number | null;
  terminal_customer_name: string;
  severity: Severity;
  severity_label: string;
  description: string;
  workaround: string | null;
  owner_id: number;
  owner_name: string | null;
  due_date: string;
  status: SiteIssueStatus;
  verify_result: string | null;
  verify_photo_ids: number[];
  closed_at: string | null;
  repair_ticket_id: number | null;
  adjust_reason: string | null;
  created_at: string;
  device_sn: string | null;
  model_name: string | null;
  overdue: boolean;
  logs: SiteLog[];
}

export interface SiteIssueInput {
  device_id?: number | null;
  terminal_customer_id?: number | null;
  severity: Severity;
  description: string;
  workaround?: string | null;
  owner_id?: number | null;
  due_date?: string | null;
}

export interface RepairSlaView {
  response: SlaPart;
  onsite: SlaPart;
  recovery_minutes: number;
  close_due: string | null;
  on_hold: boolean;
  level: number;
  level_label: string;
  mode: RepairMode;
  mode_label: string;
  escalation_level: number;
}

export interface RepairOut {
  id: number;
  out_no: string;
  ticket_id: number | null;
  ticket_no: string | null;
  device_id: number | null;
  part_product_id: number | null;
  part_sn: string | null;
  supplier_id: number;
  supplier_name: string | null;
  /** 送修设备的序列号、型号（只送部件时为空） */
  device_sn: string | null;
  model_name: string | null;
  in_supplier_warranty: number;
  sent_at: string | null;
  waybill: string | null;
  eta: string | null;
  returned_at: string | null;
  result: string | null;
  fee: number | null;
  status: 'PENDING' | 'SENT' | 'RETURNED' | 'CLOSED';
  created_at: string;
  overdue: boolean;
}

/** GET /api/repairs/:id/site：工单原字段 + 时限、日志、确认、送修单 */
export interface RepairSiteView {
  id: number;
  ticket_no: string;
  device_sn: string;
  product_name: string | null;
  status_id: string;
  status_name: string | null;
  technician_id: number | null;
  technician: string | null;
  terminal_customer_id: number | null;
  repair_mode: RepairMode | null;
  level: number | null;
  level_reason: string | null;
  reported_at: string | null;
  responded_at: string | null;
  judgement: string | null;
  workaround: string | null;
  need_onsite: number | null;
  onsite_at: string | null;
  hold_reason: string | null;
  hold_reason_label: string | null;
  hold_started_at: string | null;
  hold_minutes: number;
  recovered_at: string | null;
  cause_code: string | null;
  cause_label: string | null;
  measure: string | null;
  recover_photo_ids: number[];
  closed_at: string | null;
  close_mode: string | null;
  cancel_reason: string | null;
  depot_pickup_at: string | null;
  depot_destination: string | null;
  depot_destination_label: string | null;
  sla: RepairSlaView;
  logs: SiteLog[];
  confirmations: SiteConfirmation[];
  repair_outs: RepairOut[];
}

export interface TrainingAttendee {
  id: number;
  training_id: number;
  name: string;
  dept_name: string;
  post: string | null;
  phone: string;
  is_new: number;
  signed_at: string;
  source: 'SCAN' | 'TRAINER_ADDED';
  void_reason: string | null;
  voided_at: string | null;
  exam_total: number | null;
  exam_passed: number | null;
  exam_at: string | null;
  exam_round: number;
  exam_mode?: 'PRACTICAL' | 'QUIZ' | null;
  exam_note?: string | null;
  exam_photo_ids?: number[];
  quiz_result?: {
    submitted_at?: string;
    total_score: number;
    correct_count: number;
    question_count: number;
    passed: boolean;
    details: QuizAnswerDetail[];
  } | null;
  retest_due: string | null;
  scores: Array<{ id: number; attendee_id: number; exam_round: number; item_code: string; score: number; corrects_score_id: number | null; correct_reason: string | null; created_at: string }>;
}

export interface Training {
  id: number;
  training_no: string;
  terminal_customer_id: number;
  terminal_customer_name: string;
  dept_name: string | null;
  device_categories: string[];
  topic: string;
  trainer_id: number;
  trainer_name: string | null;
  start_at: string;
  minutes: number;
  place: string | null;
  material_version: string | null;
  signin_token: string;
  signin_url: string;
  signin_open: boolean;
  photo_ids: number[];
  attachment_ids?: number[];
  attachments?: SiteAttachmentBrief[];
  quiz_enabled?: boolean;
  quiz_questions?: QuizQuestion[];
  attendees?: TrainingAttendee[];
  counts: { signed: number; examined: number; passed: number; quiz_examined?: number };
  trace?: { ready: boolean; gaps: string[] };
  exam_items: Array<{ code: string; name: string; full_score: number; is_key: boolean }>;
  created_at: string;
}

export interface TrainingInput {
  terminal_customer_id: number;
  dept_name?: string;
  device_categories?: string[];
  topic: string;
  trainer_id?: number;
  start_at: string;
  minutes: number;
  place?: string;
  material_version?: string;
  quiz_enabled?: boolean;
}

export interface AttendeeInput {
  name: string;
  dept_name: string;
  post?: string;
  phone: string;
  is_new?: boolean;
}

export interface NewStaff {
  id: number;
  terminal_customer_id: number;
  terminal_customer_name: string;
  name: string;
  dept_name: string | null;
  phone: string | null;
  registered_at: string;
  passed_attendee_id: number | null;
  passed: boolean;
}

export interface SpdCheck {
  id: number;
  terminal_customer_id: number;
  terminal_customer_name: string;
  month: string;
  daily_diff_total: number | null;
  daily_diff_same_day: number | null;
  monthly_reconciled: number | null;
  monthly_attachment_id: number | null;
  push_expiry: number | null;
  push_expiry_attachment_id: number | null;
  push_low_stock: number | null;
  push_low_stock_attachment_id: number | null;
  push_offline: number | null;
  push_offline_attachment_id: number | null;
  note: string | null;
  status: 'PENDING' | 'SUBMITTED';
  checker_id: number | null;
  checker_name: string | null;
  submitted_at: string | null;
}

export interface SpdCheckInput {
  daily_diff_total?: number | null;
  daily_diff_same_day?: number | null;
  monthly_reconciled?: boolean;
  monthly_attachment_id?: number | null;
  push_expiry?: boolean;
  push_expiry_attachment_id?: number | null;
  push_low_stock?: boolean;
  push_low_stock_attachment_id?: number | null;
  push_offline?: boolean;
  push_offline_attachment_id?: number | null;
  note?: string | null;
}

export interface AssessmentBoard {
  period: { from: string; to: string };
  items: Array<{ no: number; name: string }>;
  status_labels: Record<CellStatus, string>;
  rows: Array<{ terminal_customer_id: number; terminal_customer_name: string; cells: AssessmentCell[] }>;
}

export interface MonthlyMetric extends Metric {
  /** 未达标原因及措施 */
  reason?: string;
}

export interface MonthlyWork {
  hospital?: string;
  content: string;
  category?: string;
  ref_no?: string;
  note?: string;
  /** 补充条目（自动条目不可删，只能加备注） */
  manual?: boolean;
}

export interface MonthlyPlanRow {
  hospital?: string;
  content: string;
  category?: string;
  owner?: string;
  due_date?: string;
  note?: string;
  manual?: boolean;
}

export interface MonthlyReportListItem {
  month: string;
  status: 'DRAFT' | 'FINAL';
  generated_at: string;
  finalized_at: string | null;
  finalized_by: number | null;
  finalized_by_name: string | null;
}

export interface MonthlyReport extends MonthlyReportListItem {
  metrics: MonthlyMetric[];
  works: MonthlyWork[];
  plan: MonthlyPlanRow[];
  notes: string | null;
  updated_by: number | null;
  updated_by_name: string | null;
  updated_at: string | null;
}

export interface MonthlyReportInput {
  reasons?: Record<number, string>;
  /** 自动条目传 { key: 自动条目序号, note }；补充条目传 { manual: true, ... } */
  works?: Array<Partial<MonthlyWork> & { key?: number }>;
  plan?: Array<Partial<MonthlyPlanRow> & { key?: number }>;
  notes?: string;
}
