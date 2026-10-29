// --------------------------------------------
// 权限点、内置角色、金额字段（前后端共用的唯一事实来源）
// 权限点由代码定义，管理员只能把它们分配给角色，不能新增或删除。
// --------------------------------------------

export interface PermissionDef {
  code: string;
  label: string;
  group: string;
}

export const PERMISSIONS: PermissionDef[] = [
  // 系统
  { code: 'system.user.manage', label: '管理用户、部门、他人代理', group: '系统' },
  { code: 'system.role.manage', label: '管理角色与权限', group: '系统' },
  { code: 'system.config.manage', label: '管理枚举、自定义字段、系统设置', group: '系统' },
  { code: 'system.log.view', label: '查看操作日志', group: '系统' },
  // 期初数据导入（WP3）：system. 前缀，内置角色中只有系统管理员具备
  { code: 'system.data.import', label: '期初数据导入', group: '系统' },
  // 合同流程（S2）
  { code: 'flow.config.manage', label: '配置合同流程与工作日历', group: '合同流程' },
  { code: 'flow.intervene', label: '干预在途合同（换人、跳过、退回）', group: '合同流程' },
  { code: 'contract.owner.transfer', label: '移交合同负责人', group: '合同流程' },
  // 合作伙伴、产品
  { code: 'partner.view', label: '查看合作伙伴', group: '合作伙伴' },
  { code: 'partner.edit', label: '编辑合作伙伴', group: '合作伙伴' },
  { code: 'product.view', label: '查看产品', group: '产品' },
  { code: 'product.edit', label: '编辑产品', group: '产品' },
  // 采购合同
  { code: 'purchase_contract.view', label: '查看采购合同', group: '采购合同' },
  { code: 'purchase_contract.create', label: '新建采购合同', group: '采购合同' },
  { code: 'purchase_contract.edit', label: '编辑采购合同（草稿）', group: '采购合同' },
  { code: 'purchase_contract.submit', label: '提交采购合同审核', group: '采购合同' },
  { code: 'purchase_contract.void', label: '作废采购合同', group: '采购合同' },
  { code: 'purchase_contract.change', label: '发起采购合同变更', group: '采购合同' },
  // 销售合同
  { code: 'sales_contract.view', label: '查看销售合同', group: '销售合同' },
  { code: 'sales_contract.create', label: '新建销售合同', group: '销售合同' },
  { code: 'sales_contract.edit', label: '编辑销售合同（草稿）', group: '销售合同' },
  { code: 'sales_contract.submit', label: '提交销售合同审核', group: '销售合同' },
  { code: 'sales_contract.void', label: '作废销售合同', group: '销售合同' },
  { code: 'sales_contract.change', label: '发起销售合同变更', group: '销售合同' },
  // 金额
  { code: 'contract.amount.view', label: '查看合同金额与单价', group: '金额' },
  // 财务
  { code: 'finance.payment.register', label: '登记付款', group: '财务' },
  { code: 'finance.receipt.register', label: '登记收款', group: '财务' },
  { code: 'finance.invoice.register', label: '登记发票', group: '财务' },
  { code: 'finance.confirm', label: '确认收款到账', group: '财务' },
  { code: 'finance.reverse', label: '冲销收付款、红冲发票', group: '财务' },
  // 库存
  { code: 'stock.view', label: '查看库存', group: '库存' },
  { code: 'stock.inbound', label: '入库', group: '库存' },
  { code: 'stock.outbound', label: '出库', group: '库存' },
  { code: 'stock.reverse', label: '入库 / 出库冲红', group: '库存' },
  { code: 'device.view', label: '查看设备', group: '库存' },
  { code: 'device.edit', label: '编辑设备', group: '库存' },
  // 仓储（S5）
  { code: 'warehouse.manage', label: '管理仓库与库位', group: '仓储' },
  { code: 'stock.transfer', label: '调拨', group: '仓储' },
  { code: 'stock.issue', label: '领用与退料', group: '仓储' },
  { code: 'stock.scrap', label: '报废', group: '仓储' },
  { code: 'stock.stocktake.manage', label: '管理盘点', group: '仓储' },
  // 售后
  { code: 'repair.view', label: '查看维修工单', group: '售后' },
  { code: 'repair.edit', label: '编辑维修工单', group: '售后' },
  { code: 'return.view', label: '查看退货', group: '售后' },
  { code: 'return.edit', label: '编辑退货', group: '售后' },
  { code: 'return.process', label: '处理退货', group: '售后' },
  { code: 'loan.view', label: '查看借出单', group: '售后' },
  { code: 'loan.edit', label: '编辑借出单', group: '售后' },
  { code: 'loan_contract.view', label: '查看出借合同', group: '售后' },
  { code: 'loan_contract.edit', label: '编辑出借合同', group: '售后' },
  { code: 'deposit.register', label: '登记押金', group: '售后' },
  // 现场运维（S6）
  { code: 'site.view', label: '查看现场运维', group: '现场运维' },
  { code: 'site.manage', label: '管理运维档案、计划规则', group: '现场运维' },
  { code: 'site.acceptance', label: '安装验收', group: '现场运维' },
  { code: 'site.inspect', label: '巡查养护', group: '现场运维' },
  { code: 'site.training', label: '培训考核', group: '现场运维' },
  // 其他
  { code: 'onetime.view', label: '查看一次性采购', group: '其他' },
  { code: 'onetime.edit', label: '编辑一次性采购', group: '其他' },
  { code: 'improvement.view', label: '查看产品优化建议', group: '其他' },
  { code: 'improvement.edit', label: '编辑产品优化建议', group: '其他' },
  { code: 'report.view', label: '查看报表与看板', group: '其他' },
];

export const PERMISSION_CODES: ReadonlySet<string> = new Set(PERMISSIONS.map((p) => p.code));

export const permissionLabel = (code: string) =>
  PERMISSIONS.find((p) => p.code === code)?.label ?? code;

export type DataScopeType = 'ALL' | 'DEPT' | 'DEPT_TREE' | 'SELF' | 'CUSTOMER' | 'TERMINAL_CUSTOMER';
export const DATA_SCOPE_TYPES: DataScopeType[] = ['ALL', 'DEPT', 'DEPT_TREE', 'SELF', 'CUSTOMER', 'TERMINAL_CUSTOMER'];

export interface BuiltinRoleDef {
  code: string;
  name: string;
  description: string;
  permissions: string[] | 'ALL';
  defaultScope: DataScopeType;
}

const codesByPrefix = (...prefixes: string[]) =>
  PERMISSIONS.filter((p) => prefixes.some((prefix) => p.code.startsWith(prefix))).map((p) => p.code);
const viewCodes = () => PERMISSIONS.filter((p) => p.code.endsWith('.view')).map((p) => p.code);

export const ADMIN_ROLE = 'ADMIN';
/** 可担任合同负责人的角色（需求 5.4） */
export const CONTRACT_OWNER_ROLES = ['CONTRACT_OWNER', 'DEPT_HEAD'];

export const BUILTIN_ROLES: BuiltinRoleDef[] = [
  { code: ADMIN_ROLE, name: '系统管理员', description: '全部权限，不可修改', permissions: 'ALL', defaultScope: 'ALL' },
  {
    code: 'DEPT_HEAD',
    name: '部门负责人',
    description: '全部业务查看与编辑、干预在途合同、移交负责人、冲红、报表',
    permissions: PERMISSIONS.map((p) => p.code).filter((c) => !c.startsWith('system.') && c !== 'flow.config.manage'),
    defaultScope: 'DEPT_TREE',
  },
  {
    code: 'CONTRACT_OWNER',
    name: '合同发起人',
    description: '发起与跟进采购、销售合同',
    permissions: [
      ...codesByPrefix('purchase_contract.', 'sales_contract.', 'partner.'),
      'contract.amount.view', 'finance.receipt.register', 'product.view', 'stock.view', 'device.view',
    ],
    defaultScope: 'SELF',
  },
  {
    code: 'FINANCE',
    name: '财务',
    description: '合同查看、金额、收付款与发票',
    permissions: ['purchase_contract.view', 'sales_contract.view', 'contract.amount.view', ...codesByPrefix('finance.'), 'partner.view'],
    defaultScope: 'ALL',
  },
  {
    code: 'CASHIER',
    name: '出纳',
    description: '合同查看、金额、登记付款',
    permissions: ['purchase_contract.view', 'sales_contract.view', 'contract.amount.view', 'finance.payment.register'],
    defaultScope: 'ALL',
  },
  {
    code: 'APPROVER',
    name: '审批人',
    description: '处理分配给自己的审批',
    permissions: ['purchase_contract.view', 'sales_contract.view'],
    defaultScope: 'SELF',
  },
  {
    code: 'SEAL_KEEPER',
    name: '印章管理员',
    description: '处理用印环节',
    permissions: ['purchase_contract.view', 'sales_contract.view'],
    defaultScope: 'SELF',
  },
  {
    code: 'WAREHOUSE',
    name: '库管',
    description: '入库、出库、冲红、仓储作业、退货处理、借出',
    permissions: [
      ...codesByPrefix('stock.', 'device.', 'warehouse.'),
      'purchase_contract.view', 'sales_contract.view', 'product.view', 'return.view', 'return.process', 'loan.view', 'loan.edit',
    ],
    defaultScope: 'ALL',
  },
  {
    code: 'ENGINEER',
    name: '运维工程师',
    description: '设备、维修、现场运维、领用',
    permissions: [
      ...codesByPrefix('device.', 'repair.'), 'stock.view', 'stock.issue', 'loan.view', 'product.view',
      'site.view', 'site.acceptance', 'site.inspect', 'site.training',
    ],
    defaultScope: 'DEPT',
  },
  {
    code: 'SITE_STAFF',
    name: '项目驻场',
    // 巡查养护由驻场完成（site.inspect）；已有数据库经 seedBuiltinRoles 补上这一项，管理员删掉后不再补回
    description: '本院设备、巡查养护、报修跟进、核查',
    permissions: ['device.view', 'repair.view', 'repair.edit', 'sales_contract.view', 'site.view', 'site.inspect'],
    defaultScope: 'TERMINAL_CUSTOMER',
  },
  {
    code: 'READONLY',
    name: '只读',
    description: '全部查看，不含金额',
    permissions: viewCodes(),
    defaultScope: 'ALL',
  },
];

export function permissionsOfRoles(
  roleCodes: string[],
  rolePermissions: Map<string, Set<string>>
): Set<string> {
  if (roleCodes.includes(ADMIN_ROLE)) return new Set(PERMISSION_CODES);
  const result = new Set<string>();
  for (const role of roleCodes) {
    for (const p of rolePermissions.get(role) ?? []) {
      if (PERMISSION_CODES.has(p)) result.add(p);
    }
  }
  return result;
}

export function hasPermission(permissions: ReadonlySet<string> | string[], code: string): boolean {
  const set = Array.isArray(permissions) ? new Set(permissions) : permissions;
  return set.has(code);
}

// --------------------------------------------
// 金额字段：无 contract.amount.view 时响应置空、写入拒绝
// --------------------------------------------
export const AMOUNT_FIELDS: Record<string, string[]> = {
  PURCHASE_CONTRACT: ['total_amount', 'goods_amount', 'adjustment_amount', 'paid_amount', 'invoiced_amount'],
  SALES_CONTRACT: ['total_amount', 'goods_amount', 'adjustment_amount', 'received_amount', 'receivable_amount', 'invoiced_amount', 'pending_invoice_amount'],
  CONTRACT_LINE: ['unit_price', 'amount'],
  PAYMENT_RECORD: ['amount'],
  RECEIPT_RECORD: ['amount'],
  INVOICE_RECORD: ['amount'],
  RETURN_ORDER: ['unit_price', 'suggested_deduction', 'actual_deduction', 'contract_deduction'],
  LOAN_CONTRACT: ['deposit_amount'],
  DEPOSIT_RECORD: ['amount'],
  ONE_TIME_PURCHASE: ['unit_price', 'amount'],
  PRODUCT: ['standard_price'],
  INVENTORY: ['standard_price', 'total_value'],
};

/** 全部金额字段名（并集），用于对整份响应递归脱敏与写入检查 */
export const AMOUNT_FIELD_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(AMOUNT_FIELDS).flat(),
  // 仪表盘统计中的合同金额汇总
  'pendingPaymentAmount', 'pendingReceiptAmount', 'pendingInvoiceAmount',
]);

export function maskAmounts<T extends Record<string, unknown>>(entity: string, row: T, canView: boolean): T {
  if (canView) return row;
  const fields = AMOUNT_FIELDS[entity] ?? [];
  const copy: Record<string, unknown> = { ...row };
  for (const f of fields) if (f in copy) copy[f] = null;
  return copy as T;
}

/** 递归脱敏：对象中所有名为金额字段的键置为 null；数组逐项处理 */
export function maskAmountsDeep<T>(value: T, canView: boolean, extraKeys: ReadonlySet<string> = new Set()): T {
  if (canView) return value;
  const visit = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(visit);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        out[k] = AMOUNT_FIELD_KEYS.has(k) || extraKeys.has(k) ? (child === undefined ? undefined : null) : visit(child);
      }
      return out;
    }
    return v;
  };
  return visit(value) as T;
}

/** 写入请求是否包含金额字段（含明细数组），值为空的不算 */
export function containsAmountField(payload: unknown, extraKeys: ReadonlySet<string> = new Set()): boolean {
  const visit = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(visit);
    if (v && typeof v === 'object') {
      return Object.entries(v as Record<string, unknown>).some(([k, child]) => {
        if ((AMOUNT_FIELD_KEYS.has(k) || extraKeys.has(k)) && child !== undefined && child !== null && child !== '') return true;
        return visit(child);
      });
    }
    return false;
  };
  return visit(payload);
}
