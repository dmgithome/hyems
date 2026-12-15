import {
  CUSTOM_FIELD_BASE_FIELDS,
  CUSTOM_FIELD_COMPARE_OPERATORS,
  CUSTOM_FIELD_DISPLAY_LOCATIONS,
  CUSTOM_FIELD_ENTITY_TYPES,
  CUSTOM_FIELD_FIELD_TYPES,
  CUSTOM_FIELD_VALUE_SOURCES,
  PRODUCT_MATERIAL_ATTRIBUTES,
} from './metadata';

export type FinancialStatus = 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';
export const CONTRACT_AUDIT_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'VOID'] as const;
export type ContractAuditStatus = (typeof CONTRACT_AUDIT_STATUSES)[number];

export interface RuleViolation {
  field: string;
  message: string;
}

interface ProductBomInput {
  material_id?: unknown;
  quantity?: unknown;
}

interface ProductValidationInput {
  model_name?: unknown;
  model_code?: unknown;
  material_attribute?: unknown;
  standard_price?: unknown;
  bom?: unknown;
}

interface ProductValidationOptions {
  currentProductId?: number | null;
  allowAutoCode?: boolean;
}

interface CustomFieldConditionRuleInput {
  condition_field?: unknown;
  operator?: unknown;
  condition_value?: unknown;
  result_value?: unknown;
}

interface CustomFieldValidationInput {
  entity_type?: unknown;
  key?: unknown;
  label?: unknown;
  field_type?: unknown;
  options_code?: unknown;
  display_locations?: unknown;
  display_order?: unknown;
  column_width?: unknown;
  value_source?: unknown;
  condition_rules?: unknown;
  formula?: unknown;
  custom_fields?: unknown;
}

interface CustomFieldValidationOptions {
  availableEnumCodes?: string[];
  knownFieldTypes?: Record<string, string>;
  allowAutoKey?: boolean;
}

interface DateOrderValidationOptions {
  startField: string;
  endField: string;
  startLabel: string;
  endLabel: string;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_SCALE = 100;

function isPresentDate(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  return Number.isFinite(Date.parse(`${value}T00:00:00Z`));
}

export function calculateLineAmount(quantity: number, unitPrice: number): number {
  return quantity * unitPrice;
}

export function roundCurrencyAmount(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * MONEY_SCALE) / MONEY_SCALE;
}

export function calculateAmountTotal(values: Array<unknown>): number {
  return roundCurrencyAmount(
    values.reduce((sum, value) => {
      const num = Number(value);
      return Number.isFinite(num) ? sum + num : sum;
    }, 0)
  );
}

export function validateRequiredText(
  value: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  if (typeof value !== 'string' || value.trim() === '') {
    return [
      {
        field: options.field,
        message: `${options.label}必填`,
      },
    ];
  }

  return [];
}

export function calculateSuggestedDeduction(unitPrice: number, returnQuantity: number): number {
  if (unitPrice < 0 || returnQuantity < 0) {
    return 0;
  }
  return Math.round(unitPrice * returnQuantity * 100) / 100;
}

export function calculatePaymentStatus(paidAmount: number, totalAmount: number): FinancialStatus {
  if (totalAmount <= 0) return 'NOT_STARTED';
  if (paidAmount <= 0) return 'NOT_STARTED';
  if (paidAmount >= totalAmount) return 'COMPLETED';
  return 'PARTIAL';
}

export function calculateReceiptStatus(receivedAmount: number, totalAmount: number): FinancialStatus {
  if (totalAmount <= 0) return 'NOT_STARTED';
  if (receivedAmount <= 0) return 'NOT_STARTED';
  if (receivedAmount >= totalAmount) return 'COMPLETED';
  return 'PARTIAL';
}

export function validateDateOrder(
  startDate: unknown,
  endDate: unknown,
  options: DateOrderValidationOptions
): RuleViolation[] {
  if (!isPresentDate(startDate) || !isPresentDate(endDate)) {
    return [];
  }

  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    return [];
  }

  if (endDate < startDate) {
    return [
      {
        field: options.endField,
        message: `${options.endLabel}不能早于${options.startLabel}`,
      },
    ];
  }

  return [];
}

export function validatePurchaseContractDates(data: {
  warranty_start_date?: unknown;
  warranty_end_date?: unknown;
}): RuleViolation[] {
  return validateDateOrder(data.warranty_start_date, data.warranty_end_date, {
    startField: 'warranty_start_date',
    endField: 'warranty_end_date',
    startLabel: '维保开始日期',
    endLabel: '维保结束日期',
  });
}

export function validateSalesContractDates(data: {
  warranty_start_date?: unknown;
  warranty_end_date?: unknown;
}): RuleViolation[] {
  return validateDateOrder(data.warranty_start_date, data.warranty_end_date, {
    startField: 'warranty_start_date',
    endField: 'warranty_end_date',
    startLabel: '维保开始日期',
    endLabel: '维保结束日期',
  });
}

export function validateLoanContractDates(data: {
  start_date?: unknown;
  end_date?: unknown;
}): RuleViolation[] {
  return validateDateOrder(data.start_date, data.end_date, {
    startField: 'start_date',
    endField: 'end_date',
    startLabel: '开始日期',
    endLabel: '结束日期',
  });
}

export function validatePositiveQuantity(
  quantity: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  const num = Number(quantity);
  if (!Number.isFinite(num) || num <= 0) {
    return [
      {
        field: options.field,
        message: `${options.label}必须大于0`,
      },
    ];
  }
  return [];
}

export function validateReturnQuantityAgainstShipped(
  returnQuantity: unknown,
  shippedQuantity: unknown
): RuleViolation[] {
  const violations = validatePositiveQuantity(returnQuantity, {
    field: 'return_quantity',
    label: '退货数量',
  });
  if (violations.length > 0) return violations;

  const returnNum = Number(returnQuantity);
  const shippedNum = Number(shippedQuantity);
  if (Number.isFinite(shippedNum) && returnNum > shippedNum) {
    return [
      {
        field: 'return_quantity',
        message: '退货数量不能超过已发货数量',
      },
    ];
  }
  return [];
}

export function validateOptionalNonNegativeAmount(
  amount: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  if (amount === undefined || amount === null || amount === '') {
    return [];
  }

  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return [
      {
        field: options.field,
        message: `${options.label}必须是有效数字`,
      },
    ];
  }

  if (num < 0) {
    return [
      {
        field: options.field,
        message: `${options.label}不能为负数`,
      },
    ];
  }

  return [];
}

export function validateOptionalAmount(
  amount: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  if (amount === undefined || amount === null || amount === '') {
    return [];
  }

  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return [
      {
        field: options.field,
        message: `${options.label}必须是有效数字`,
      },
    ];
  }

  return [];
}

export function validatePositiveAmount(
  amount: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return [
      {
        field: options.field,
        message: `${options.label}必须是有效数字`,
      },
    ];
  }

  if (num <= 0) {
    return [
      {
        field: options.field,
        message: `${options.label}必须大于0`,
      },
    ];
  }

  return [];
}

export function validateAmountNotExceedLimit(
  amount: unknown,
  limit: unknown,
  options: { field: string; label: string; limitLabel: string }
): RuleViolation[] {
  const amountViolations = validatePositiveAmount(amount, {
    field: options.field,
    label: options.label,
  });
  if (amountViolations.length > 0) {
    return amountViolations;
  }

  const amountNum = Number(amount);
  const limitNum = Number(limit);
  if (Number.isFinite(limitNum) && amountNum > limitNum) {
    return [
      {
        field: options.field,
        message: `${options.label}不能超过${options.limitLabel}`,
      },
    ];
  }

  return [];
}

export function validateExactAmount(
  amount: unknown,
  expected: unknown,
  options: { field: string; label: string; expectedLabel: string }
): RuleViolation[] {
  const amountViolations = validatePositiveAmount(amount, {
    field: options.field,
    label: options.label,
  });
  if (amountViolations.length > 0) {
    return amountViolations;
  }

  const amountNum = Math.round(Number(amount) * 100);
  const expectedNum = Math.round(Number(expected) * 100);

  if (!Number.isFinite(expectedNum / 100)) {
    return [];
  }

  if (amountNum !== expectedNum) {
    return [
      {
        field: options.field,
        message: `${options.label}必须等于${options.expectedLabel}`,
      },
    ];
  }

  return [];
}

export function validateContractLineAmountWithinTotal(
  goodsAmount: unknown,
  totalAmount: unknown,
  adjustmentAmount: unknown = 0
): RuleViolation[] {
  const goodsNum = roundCurrencyAmount(goodsAmount);
  const totalNum = roundCurrencyAmount(totalAmount);
  const adjustmentNum = roundCurrencyAmount(adjustmentAmount);

  if (!Number.isFinite(Number(totalAmount))) {
    return [];
  }

  if (goodsNum + adjustmentNum > totalNum) {
    return [
      {
        field: 'total_amount',
        message: '合同明细货值合计加调整金额不能超过合同总额',
      },
    ];
  }

  return [];
}

export function validateContractAmountExactMatch(
  goodsAmount: unknown,
  totalAmount: unknown,
  adjustmentAmount: unknown = 0
): RuleViolation[] {
  const goodsNum = roundCurrencyAmount(goodsAmount);
  const totalNum = roundCurrencyAmount(totalAmount);
  const adjustmentNum = roundCurrencyAmount(adjustmentAmount);

  if (!Number.isFinite(Number(totalAmount))) {
    return [];
  }

  if (roundCurrencyAmount(goodsNum + adjustmentNum) !== totalNum) {
    return [
      {
        field: 'total_amount',
        message: '合同总额必须等于明细货值合计加调整金额',
      },
    ];
  }

  return [];
}

export function validateTrackedAmountWithinContractTotal(
  trackedAmount: unknown,
  totalAmount: unknown,
  options: { field: string; label: string }
): RuleViolation[] {
  const trackedNum = roundCurrencyAmount(trackedAmount);
  const totalNum = roundCurrencyAmount(totalAmount);

  if (trackedNum > totalNum) {
    return [
      {
        field: options.field,
        message: `合同总额不能小于${options.label}`,
      },
    ];
  }

  return [];
}

const CONTRACT_AUDIT_TRANSITIONS: Record<ContractAuditStatus, ContractAuditStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'APPROVED', 'VOID'],
  PENDING_APPROVAL: ['DRAFT', 'APPROVED', 'REJECTED', 'VOID'],
  APPROVED: ['VOID'],
  REJECTED: ['DRAFT', 'PENDING_APPROVAL', 'VOID'],
  VOID: [],
};

export function validateContractAuditTransition(
  currentStatus: unknown,
  nextStatus: unknown
): RuleViolation[] {
  const current = String(currentStatus || 'DRAFT') as ContractAuditStatus;
  const next = String(nextStatus || '').trim() as ContractAuditStatus;

  if (!CONTRACT_AUDIT_STATUSES.includes(current)) {
    return [
      {
        field: 'audit_status',
        message: '当前审核状态不合法',
      },
    ];
  }

  if (!CONTRACT_AUDIT_STATUSES.includes(next)) {
    return [
      {
        field: 'audit_status',
        message: '目标审核状态不合法',
      },
    ];
  }

  if (current === next) {
    return [];
  }

  if (!CONTRACT_AUDIT_TRANSITIONS[current].includes(next)) {
    return [
      {
        field: 'audit_status',
        message: `审核状态不允许从 ${current} 变更为 ${next}`,
      },
    ];
  }

  return [];
}

/**
 * 受控转换“撤销审核”（APPROVED → DRAFT）：不在常规转换表内，
 * 只供合同流程引擎在撤销审核申请被确认后调用（S2 需求 12.4）。
 */
export function validateContractRevokeApproval(currentStatus: unknown): RuleViolation[] {
  const current = String(currentStatus || 'DRAFT').trim();
  if (current !== 'APPROVED') {
    return [{ field: 'audit_status', message: '只有已审核的合同可以撤销审核' }];
  }
  return [];
}

function hasBalancedParentheses(formula: string): boolean {
  let depth = 0;
  for (const char of formula) {
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function extractFormulaTokens(formula: string): string[] {
  return Array.from(new Set(formula.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []));
}

export function validateProductPayload(
  data: ProductValidationInput,
  options: ProductValidationOptions = {}
): RuleViolation[] {
  const violations: RuleViolation[] = [
    ...validateRequiredText(data.model_name, { field: 'model_name', label: '型号名称' }),
    ...(options.allowAutoCode ? [] : validateRequiredText(data.model_code, { field: 'model_code', label: '型号编码' })),
    ...validateOptionalNonNegativeAmount(data.standard_price, {
      field: 'standard_price',
      label: '标准单价',
    }),
  ];

  const materialAttribute =
    typeof data.material_attribute === 'string' && data.material_attribute.trim()
      ? data.material_attribute.trim()
      : 'FINISHED';

  if (!PRODUCT_MATERIAL_ATTRIBUTES.includes(materialAttribute as (typeof PRODUCT_MATERIAL_ATTRIBUTES)[number])) {
    violations.push({
      field: 'material_attribute',
      message: '物料属性必须为 FINISHED 或 PART',
    });
  }

  const bom = data.bom ?? [];
  if (!Array.isArray(bom)) {
    violations.push({
      field: 'bom',
      message: 'BOM 必须是数组',
    });
    return violations;
  }

  if (materialAttribute !== 'FINISHED' && bom.length > 0) {
    violations.push({
      field: 'bom',
      message: '只有成品才允许维护 BOM',
    });
  }

  const seenMaterialIds = new Set<number>();
  bom.forEach((item: ProductBomInput, index) => {
    if (!isPlainObject(item)) {
      violations.push({
        field: `bom[${index}]`,
        message: 'BOM 子件结构不合法',
      });
      return;
    }

    const materialId = Number(item.material_id);
    if (!Number.isInteger(materialId) || materialId <= 0) {
      violations.push({
        field: `bom[${index}].material_id`,
        message: 'BOM 子件物料不能为空',
      });
    } else {
      if (options.currentProductId && materialId === options.currentProductId) {
        violations.push({
          field: `bom[${index}].material_id`,
          message: 'BOM 子件不能引用自身',
        });
      }
      if (seenMaterialIds.has(materialId)) {
        violations.push({
          field: `bom[${index}].material_id`,
          message: 'BOM 子件不能重复',
        });
      }
      seenMaterialIds.add(materialId);
    }

    violations.push(
      ...validatePositiveQuantity(item.quantity, {
        field: `bom[${index}].quantity`,
        label: 'BOM 子件数量',
      })
    );
  });

  return violations;
}

export function validateEnumTypePayload(
  data: { code?: unknown; name?: unknown },
  options: { allowAutoCode?: boolean } = {}
): RuleViolation[] {
  return [
    ...(options.allowAutoCode ? [] : validateRequiredText(data.code, { field: 'code', label: '字典类型编码' })),
    ...validateRequiredText(data.name, { field: 'name', label: '字典类型名称' }),
  ];
}

export function validateEnumItemPayload(
  data: { id?: unknown; label?: unknown },
  options: { allowAutoCode?: boolean } = {}
): RuleViolation[] {
  return [
    ...(options.allowAutoCode ? [] : validateRequiredText(data.id, { field: 'id', label: '字典项编码' })),
    ...validateRequiredText(data.label, { field: 'label', label: '字典项名称' }),
  ];
}

export function validateCustomFieldPayload(
  data: CustomFieldValidationInput,
  options: CustomFieldValidationOptions = {}
): RuleViolation[] {
  const violations: RuleViolation[] = [
    ...validateRequiredText(data.entity_type, { field: 'entity_type', label: '实体类型' }),
    ...(options.allowAutoKey ? [] : validateRequiredText(data.key, { field: 'key', label: '字段 Key' })),
    ...validateRequiredText(data.label, { field: 'label', label: '字段名称' }),
    ...validateRequiredText(data.field_type, { field: 'field_type', label: '字段类型' }),
  ];

  const entityType = String(data.entity_type || '').trim();
  if (
    entityType &&
    !CUSTOM_FIELD_ENTITY_TYPES.includes(entityType as (typeof CUSTOM_FIELD_ENTITY_TYPES)[number])
  ) {
    violations.push({
      field: 'entity_type',
      message: '实体类型不合法',
    });
  }

  const key = String(data.key || '').trim();
  if (key && !/^[a-z][a-z0-9_]*$/.test(key)) {
    violations.push({
      field: 'key',
      message: '字段 Key 只能使用小写字母、数字和下划线，且必须以字母开头',
    });
  }

  const fieldType = String(data.field_type || '').trim();
  if (
    fieldType &&
    !CUSTOM_FIELD_FIELD_TYPES.includes(fieldType as (typeof CUSTOM_FIELD_FIELD_TYPES)[number])
  ) {
    violations.push({
      field: 'field_type',
      message: '字段类型不合法',
    });
  }

  if (data.display_order !== undefined && data.display_order !== null && data.display_order !== '') {
    const displayOrder = Number(data.display_order);
    if (!Number.isInteger(displayOrder) || displayOrder < 0) {
      violations.push({
        field: 'display_order',
        message: '显示顺序必须为大于等于 0 的整数',
      });
    }
  }

  if (data.column_width !== undefined && data.column_width !== null && data.column_width !== '') {
    const columnWidth = Number(data.column_width);
    if (!Number.isInteger(columnWidth) || columnWidth <= 0) {
      violations.push({
        field: 'column_width',
        message: '列宽必须为大于 0 的整数',
      });
    }
  }

  if (data.display_locations !== undefined) {
    if (!Array.isArray(data.display_locations)) {
      violations.push({
        field: 'display_locations',
        message: 'display_locations 必须是数组',
      });
    } else {
      const seenLocations = new Set<string>();
      data.display_locations.forEach((location, index) => {
        if (
          typeof location !== 'string' ||
          !CUSTOM_FIELD_DISPLAY_LOCATIONS.includes(
            location as (typeof CUSTOM_FIELD_DISPLAY_LOCATIONS)[number]
          )
        ) {
          violations.push({
            field: `display_locations[${index}]`,
            message: '展示位置不合法',
          });
          return;
        }
        if (seenLocations.has(location)) {
          violations.push({
            field: `display_locations[${index}]`,
            message: '展示位置不能重复',
          });
        }
        seenLocations.add(location);
      });
    }
  }

  const valueSource =
    typeof data.value_source === 'string' && data.value_source.trim()
      ? data.value_source.trim()
      : 'INPUT';
  if (
    !CUSTOM_FIELD_VALUE_SOURCES.includes(valueSource as (typeof CUSTOM_FIELD_VALUE_SOURCES)[number])
  ) {
    violations.push({
      field: 'value_source',
      message: '取值方式不合法',
    });
  }

  if (fieldType === 'SELECT') {
    violations.push(
      ...validateRequiredText(data.options_code, {
        field: 'options_code',
        label: '关联字典编码',
      })
    );
    const optionsCode = String(data.options_code || '').trim();
    if (optionsCode && options.availableEnumCodes && !options.availableEnumCodes.includes(optionsCode)) {
      violations.push({
        field: 'options_code',
        message: '关联字典不存在',
      });
    }
  }

  if (valueSource === 'CONDITION') {
    if (!Array.isArray(data.condition_rules) || data.condition_rules.length === 0) {
      violations.push({
        field: 'condition_rules',
        message: '条件取值至少需要一条规则',
      });
    } else {
      data.condition_rules.forEach((rule: CustomFieldConditionRuleInput, index) => {
        if (!isPlainObject(rule)) {
          violations.push({
            field: `condition_rules[${index}]`,
            message: '条件规则结构不合法',
          });
          return;
        }

        violations.push(
          ...validateRequiredText(rule.condition_field, {
            field: `condition_rules[${index}].condition_field`,
            label: '条件字段',
          })
        );

        const conditionField = String(rule.condition_field || '').trim();
        if (conditionField && options.knownFieldTypes && !options.knownFieldTypes[conditionField]) {
          violations.push({
            field: `condition_rules[${index}].condition_field`,
            message: '条件字段不存在',
          });
        }

        const operator = String(rule.operator || '').trim();
        if (
          !CUSTOM_FIELD_COMPARE_OPERATORS.includes(
            operator as (typeof CUSTOM_FIELD_COMPARE_OPERATORS)[number]
          )
        ) {
          violations.push({
            field: `condition_rules[${index}].operator`,
            message: '条件运算符不合法',
          });
        }

        if (typeof rule.condition_value !== 'string') {
          violations.push({
            field: `condition_rules[${index}].condition_value`,
            message: '条件值必须为字符串',
          });
        }

        if (typeof rule.result_value !== 'string') {
          violations.push({
            field: `condition_rules[${index}].result_value`,
            message: '结果值必须为字符串',
          });
        }
      });
    }
  }

  if (valueSource === 'FORMULA') {
    if (fieldType && fieldType !== 'NUMBER') {
      violations.push({
        field: 'field_type',
        message: '计算字段必须使用 NUMBER 类型',
      });
    }

    const formulaViolations = validateRequiredText(data.formula, {
      field: 'formula',
      label: '计算公式',
    });
    violations.push(...formulaViolations);

    const formula = String(data.formula || '').trim();
    if (formula) {
      if (!/^[A-Za-z0-9_+\-*/().\s]+$/.test(formula)) {
        violations.push({
          field: 'formula',
          message: '计算公式只支持字段名、数字、空格、括号和 + - * / 运算符',
        });
      }

      if (!hasBalancedParentheses(formula)) {
        violations.push({
          field: 'formula',
          message: '计算公式括号不匹配',
        });
      }

      const knownFieldTypes = options.knownFieldTypes || {};
      const tokens = extractFormulaTokens(formula);
      tokens.forEach((token) => {
        const fieldRefType = knownFieldTypes[token];
        if (!fieldRefType) {
          violations.push({
            field: 'formula',
            message: `计算公式引用了不存在的字段: ${token}`,
          });
          return;
        }
        if (fieldRefType !== 'NUMBER') {
          violations.push({
            field: 'formula',
            message: `计算公式只能引用数字字段: ${token}`,
          });
        }
      });
    }
  }

  return violations;
}

export function validateDeviceUpdatePayload(data: Record<string, unknown>): RuleViolation[] {
  const violations: RuleViolation[] = [];
  const allowedKeys = new Set(['location', 'custom_fields']);

  Object.keys(data).forEach((key) => {
    if (!allowedKeys.has(key)) {
      violations.push({
        field: key,
        message: '设备编辑接口仅允许更新 location 和 custom_fields',
      });
    }
  });

  if (Object.prototype.hasOwnProperty.call(data, 'location')) {
    const location = data.location;
    if (location !== null && location !== undefined && typeof location !== 'string') {
      violations.push({
        field: 'location',
        message: '存放位置必须为字符串',
      });
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, 'custom_fields')) {
    const customFields = data.custom_fields;
    if (
      customFields !== null &&
      customFields !== undefined &&
      !isPlainObject(customFields)
    ) {
      violations.push({
        field: 'custom_fields',
        message: 'custom_fields 必须为对象',
      });
    }
  }

  return violations;
}

export function buildKnownFieldTypes(
  entityType: string,
  customFields: Array<{ key: string; field_type: string }>
): Record<string, string> {
  const baseFields =
    CUSTOM_FIELD_BASE_FIELDS[entityType as keyof typeof CUSTOM_FIELD_BASE_FIELDS] || [];

  return [...baseFields, ...customFields].reduce<Record<string, string>>((acc, field) => {
    acc[field.key] = field.field_type;
    return acc;
  }, {});
}
