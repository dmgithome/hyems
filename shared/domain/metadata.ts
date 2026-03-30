export const PRODUCT_MATERIAL_ATTRIBUTES = ['FINISHED', 'PART'] as const;

export const CUSTOM_FIELD_ENTITY_TYPES = [
  'PURCHASE_CONTRACT',
  'SALES_CONTRACT',
  'DEVICE',
  'COMPANY',
  'REPAIR',
  'RETURN',
  'LOAN',
  'IMPROVEMENT',
] as const;

export const CUSTOM_FIELD_FIELD_TYPES = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'SELECT'] as const;

export const CUSTOM_FIELD_DISPLAY_LOCATIONS = [
  'LIST',
  'DETAIL_BASIC',
  'DETAIL_FINANCIAL',
  'DETAIL_EXTENDED',
  'FORM_CREATE',
  'FORM_EDIT',
] as const;

export const CUSTOM_FIELD_VALUE_SOURCES = ['INPUT', 'CONDITION', 'FORMULA'] as const;

export const CUSTOM_FIELD_COMPARE_OPERATORS = ['=', '!=', '>', '<', '>=', '<=', 'contains'] as const;

export type ProductMaterialAttributeCode = (typeof PRODUCT_MATERIAL_ATTRIBUTES)[number];
export type CustomFieldEntityTypeCode = (typeof CUSTOM_FIELD_ENTITY_TYPES)[number];
export type CustomFieldFieldTypeCode = (typeof CUSTOM_FIELD_FIELD_TYPES)[number];
export type CustomFieldDisplayLocationCode = (typeof CUSTOM_FIELD_DISPLAY_LOCATIONS)[number];
export type CustomFieldValueSourceCode = (typeof CUSTOM_FIELD_VALUE_SOURCES)[number];
export type CustomFieldCompareOperatorCode = (typeof CUSTOM_FIELD_COMPARE_OPERATORS)[number];

export interface CustomFieldBaseFieldMeta {
  key: string;
  label: string;
  field_type: CustomFieldFieldTypeCode;
  options_code?: string;
}

export const CUSTOM_FIELD_BASE_FIELDS: Record<CustomFieldEntityTypeCode, CustomFieldBaseFieldMeta[]> = {
  SALES_CONTRACT: [
    { key: 'contract_no', label: '合同编号', field_type: 'TEXT' },
    { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
    { key: 'sign_company_name', label: '签约公司', field_type: 'TEXT' },
    { key: 'end_customer_name', label: '最终客户', field_type: 'TEXT' },
    { key: 'project_name', label: '项目名称', field_type: 'TEXT' },
    { key: 'manager_name', label: '负责人', field_type: 'TEXT' },
    { key: 'status_name', label: '合同状态', field_type: 'TEXT' },
    { key: 'total_amount', label: '合同总额', field_type: 'NUMBER' },
    { key: 'received_amount', label: '已收款', field_type: 'NUMBER' },
    { key: 'invoiced_amount', label: '已开票', field_type: 'NUMBER' },
    { key: 'tax_rate', label: '税率', field_type: 'NUMBER' },
    { key: 'shipment_status_id', label: '发货状态', field_type: 'SELECT', options_code: 'SHIPMENT_STATUS' },
    { key: 'invoice_progress_id', label: '开票进度', field_type: 'SELECT', options_code: 'INVOICE_PROGRESS' },
    { key: 'receive_progress_id', label: '收款进度', field_type: 'SELECT', options_code: 'RECEIVE_PROGRESS' },
    { key: 'signed_date', label: '签订日期', field_type: 'DATE' },
    { key: 'delivery_deadline', label: '交付期限', field_type: 'DATE' },
    { key: 'warranty_start_date', label: '维保开始', field_type: 'DATE' },
    { key: 'warranty_end_date', label: '维保结束', field_type: 'DATE' },
    { key: 'operation_start_date', label: '运维开始', field_type: 'DATE' },
    { key: 'operation_end_date', label: '运维结束', field_type: 'DATE' },
    { key: 'currency', label: '币种', field_type: 'TEXT' },
  ],
  PURCHASE_CONTRACT: [
    { key: 'contract_no', label: '合同编号', field_type: 'TEXT' },
    { key: 'supplier_name', label: '供应商', field_type: 'TEXT' },
    { key: 'contract_type_name', label: '合同类型', field_type: 'TEXT' },
    { key: 'total_amount', label: '合同总额', field_type: 'NUMBER' },
    { key: 'paid_amount', label: '已付款', field_type: 'NUMBER' },
    { key: 'invoiced_amount', label: '已到票', field_type: 'NUMBER' },
    { key: 'payment_progress_id', label: '付款进度', field_type: 'SELECT', options_code: 'PAYMENT_PROGRESS' },
    { key: 'inbound_status', label: '入库状态', field_type: 'TEXT' },
    { key: 'created_at', label: '签订日期', field_type: 'DATE' },
    { key: 'warranty_start_date', label: '维保开始', field_type: 'DATE' },
    { key: 'warranty_end_date', label: '维保结束', field_type: 'DATE' },
  ],
  DEVICE: [
    { key: 'serial_number', label: '序列号', field_type: 'TEXT' },
    { key: 'model_name', label: '产品名称', field_type: 'TEXT' },
    { key: 'model_code', label: '产品型号', field_type: 'TEXT' },
    { key: 'current_company_name', label: '当前持有方', field_type: 'TEXT' },
    { key: 'location', label: '存放位置', field_type: 'TEXT' },
    { key: 'status_id', label: '设备状态', field_type: 'SELECT', options_code: 'DEVICE_STATUS' },
    { key: 'install_date', label: '安装日期', field_type: 'DATE' },
    { key: 'warranty_end_date', label: '保修到期', field_type: 'DATE' },
  ],
  COMPANY: [
    { key: 'name', label: '企业名称', field_type: 'TEXT' },
    { key: 'unified_social_credit_code', label: '统一社会信用代码', field_type: 'TEXT' },
    { key: 'contact_name', label: '联系人', field_type: 'TEXT' },
    { key: 'contact_phone', label: '联系电话', field_type: 'TEXT' },
    { key: 'type_code', label: '企业类型', field_type: 'SELECT', options_code: 'COMPANY_TYPE' },
  ],
  REPAIR: [
    { key: 'ticket_no', label: '工单编号', field_type: 'TEXT' },
    { key: 'device_sn', label: '设备序列号', field_type: 'TEXT' },
    { key: 'product_name', label: '产品名称', field_type: 'TEXT' },
    { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
    { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
    { key: 'technician', label: '维修技师', field_type: 'TEXT' },
    { key: 'issue_description', label: '问题描述', field_type: 'TEXT' },
    { key: 'status_id', label: '维修状态', field_type: 'SELECT', options_code: 'REPAIR_STATUS' },
    { key: 'created_at', label: '创建日期', field_type: 'DATE' },
  ],
  RETURN: [
    { key: 'rma_no', label: 'RMA编号', field_type: 'TEXT' },
    { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
    { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
    { key: 'device_sn', label: '设备序列号', field_type: 'TEXT' },
    { key: 'product_model_name', label: '产品型号', field_type: 'TEXT' },
    { key: 'reason', label: '退货原因', field_type: 'TEXT' },
    { key: 'inspection_result', label: '检验结果', field_type: 'TEXT' },
    { key: 'replacement_sn', label: '换货序列号', field_type: 'TEXT' },
    { key: 'contract_deduction', label: '合同抵扣金额', field_type: 'NUMBER' },
    { key: 'status', label: '退货状态', field_type: 'SELECT', options_code: 'RETURN_STATUS' },
    { key: 'type', label: '退货类型', field_type: 'SELECT', options_code: 'RETURN_TYPE' },
    { key: 'created_at', label: '创建日期', field_type: 'DATE' },
    { key: 'inbound_date', label: '入库日期', field_type: 'DATE' },
  ],
  LOAN: [
    { key: 'loan_no', label: '借出单号', field_type: 'TEXT' },
    { key: 'borrower_name', label: '借用方', field_type: 'TEXT' },
    { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
    { key: 'device_model_names', label: '设备型号', field_type: 'TEXT' },
    { key: 'purpose', label: '借出用途', field_type: 'TEXT' },
    { key: 'status', label: '借出状态', field_type: 'SELECT', options_code: 'LOAN_STATUS' },
    { key: 'start_date', label: '借出日期', field_type: 'DATE' },
    { key: 'due_date', label: '预计归还', field_type: 'DATE' },
    { key: 'return_date', label: '实际归还', field_type: 'DATE' },
  ],
  IMPROVEMENT: [
    { key: 'product_model_name', label: '产品型号', field_type: 'TEXT' },
    { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
    { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
    { key: 'reporter', label: '反馈人', field_type: 'TEXT' },
    { key: 'status_id', label: '状态', field_type: 'SELECT', options_code: 'IMPROVEMENT_STATUS' },
    { key: 'created_at', label: '创建日期', field_type: 'DATE' },
  ],
};
