# 设计文档

## 概述

本设计增强自定义字段系统，扩展字段定义模型以支持展示位置配置和取值方式配置。通过新增数据库字段和前端组件，实现字段在不同页面/区块的灵活展示，以及手动输入、条件判断、计算字段等多种取值方式。

## 架构

### 系统架构图

```mermaid
graph TB
    subgraph 配置层
        CFM[CustomFieldManager<br/>字段配置界面]
    end
    
    subgraph 数据层
        DB[(custom_field_definitions<br/>字段定义表)]
        API[REST API<br/>/api/custom-fields]
    end
    
    subgraph 展示层
        LIST[列表页<br/>动态列]
        DETAIL[详情页<br/>各区块]
        FORM[表单<br/>输入控件]
    end
    
    subgraph 计算层
        COND[条件判断引擎<br/>evaluateConditionRules]
        CALC[公式计算引擎<br/>evaluateFormula]
    end
    
    CFM --> API
    API --> DB
    DB --> API
    API --> LIST
    API --> DETAIL
    API --> FORM
    COND --> DETAIL
    COND --> FORM
    CALC --> DETAIL
    CALC --> FORM
```

### 数据流

1. 管理员在 CustomFieldManager 配置字段的展示位置和取值方式
2. 配置保存到 custom_field_definitions 表
3. 各展示组件通过 API 获取字段定义
4. 根据 display_locations 决定在哪些位置渲染字段
5. 根据 value_source 决定字段值的获取方式

## 组件和接口

### 1. 数据模型扩展

#### CustomFieldDefinition 扩展

```typescript
// 展示位置枚举
type DisplayLocation = 
  | 'LIST'              // 列表页
  | 'DETAIL_BASIC'      // 详情页-基本信息
  | 'DETAIL_FINANCIAL'  // 详情页-财务记录
  | 'DETAIL_EXTENDED'   // 详情页-扩展信息
  | 'FORM_CREATE'       // 新建表单
  | 'FORM_EDIT';        // 编辑表单

// 取值方式枚举
type ValueSource = 
  | 'INPUT'      // 手动输入
  | 'CONDITION'  // 条件判断
  | 'FORMULA';   // 计算字段

// 比较运算符
type CompareOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'contains';

// 条件规则
interface ConditionRule {
  condition_field: string;      // 条件字段key
  operator: CompareOperator;    // 比较运算符
  condition_value: string;      // 条件值
  result_value: string;         // 满足条件时的结果值
}

// 扩展后的字段定义
interface CustomFieldDefinition {
  // 现有字段
  id: number;
  entity_type: EntityType;
  key: string;
  label: string;
  field_type: FieldType;
  options_code?: string;
  required?: boolean;
  
  // 展示位置配置 (新增)
  display_locations: DisplayLocation[];  // 展示位置数组
  
  // 列表显示配置 (现有，保持兼容)
  show_in_list?: boolean;      // 兼容旧配置
  display_order?: number;
  sortable?: boolean;
  filterable?: boolean;
  column_width?: number;
  
  // 取值方式配置 (新增)
  value_source: ValueSource;           // 取值方式
  condition_rules?: ConditionRule[];   // 条件规则数组
  formula?: string;                    // 计算公式
  default_value?: string;              // 默认值
  
  // 条件显示配置 (现有)
  condition_field?: string;
  condition_value?: string;
}
```

### 2. 数据库迁移

```sql
-- 新增字段
ALTER TABLE custom_field_definitions ADD COLUMN display_locations TEXT DEFAULT '[]';
ALTER TABLE custom_field_definitions ADD COLUMN value_source TEXT DEFAULT 'INPUT';
ALTER TABLE custom_field_definitions ADD COLUMN condition_rules TEXT DEFAULT '[]';
ALTER TABLE custom_field_definitions ADD COLUMN formula TEXT;
ALTER TABLE custom_field_definitions ADD COLUMN default_value TEXT;

-- display_locations 存储 JSON 数组，如 '["LIST","DETAIL_BASIC","FORM_EDIT"]'
-- condition_rules 存储 JSON 数组
```

### 3. 核心工具函数

#### 条件判断引擎

```typescript
/**
 * 评估条件规则，返回匹配的结果值
 * @param rules 条件规则数组
 * @param record 数据记录
 * @param defaultValue 默认值
 * @returns 匹配的结果值或默认值
 */
function evaluateConditionRules(
  rules: ConditionRule[],
  record: Record<string, any>,
  defaultValue?: string
): string | undefined;

/**
 * 比较两个值
 * @param fieldValue 字段值
 * @param operator 比较运算符
 * @param conditionValue 条件值
 * @returns 比较结果
 */
function compareValues(
  fieldValue: any,
  operator: CompareOperator,
  conditionValue: string
): boolean;
```

#### 公式计算引擎

```typescript
/**
 * 评估计算公式
 * @param formula 公式字符串，如 "total_amount - paid_amount"
 * @param record 数据记录
 * @returns 计算结果或错误信息
 */
function evaluateFormula(
  formula: string,
  record: Record<string, any>
): { value: number | null; error?: string };

/**
 * 解析公式中的字段引用
 * @param formula 公式字符串
 * @returns 引用的字段key数组
 */
function parseFormulaFields(formula: string): string[];
```

#### 展示位置过滤

```typescript
/**
 * 根据展示位置过滤字段
 * @param fields 字段定义数组
 * @param location 目标展示位置
 * @returns 过滤后的字段数组
 */
function filterFieldsByLocation(
  fields: CustomFieldDefinition[],
  location: DisplayLocation
): CustomFieldDefinition[];

/**
 * 判断字段是否应在指定位置显示
 * @param field 字段定义
 * @param location 目标展示位置
 * @returns 是否显示
 */
function shouldDisplayAt(
  field: CustomFieldDefinition,
  location: DisplayLocation
): boolean;
```

### 4. 前端组件

#### CustomFieldManager 增强

扩展配置界面，新增：
- 展示位置多选控件
- 取值方式选择器
- 条件规则配置面板
- 公式输入框

#### DynamicFieldRenderer 增强

根据 value_source 渲染不同的控件：
- INPUT: 可编辑输入控件
- CONDITION/FORMULA: 只读显示控件

#### DetailCustomFields 组件 (新增)

在详情页各区块渲染自定义字段：
```typescript
interface DetailCustomFieldsProps {
  entityType: EntityType;
  entityId: number;
  record: Record<string, any>;
  location: 'DETAIL_BASIC' | 'DETAIL_EXTENDED' | 'DETAIL_FINANCIAL';
}
```

## 数据模型

### 字段定义存储结构

```json
{
  "id": 1,
  "entity_type": "PURCHASE_CONTRACT",
  "key": "acceptance_status",
  "label": "验收状态",
  "field_type": "SELECT",
  "options_code": "ACCEPTANCE_STATUS",
  "required": false,
  "display_locations": ["LIST", "DETAIL_BASIC", "FORM_EDIT"],
  "value_source": "INPUT",
  "display_order": 1,
  "sortable": true,
  "filterable": true,
  "column_width": 120
}
```

### 条件规则存储结构

```json
{
  "id": 2,
  "entity_type": "PURCHASE_CONTRACT",
  "key": "payment_status_text",
  "label": "付款状态",
  "field_type": "TEXT",
  "display_locations": ["LIST", "DETAIL_BASIC"],
  "value_source": "CONDITION",
  "condition_rules": [
    {
      "condition_field": "paid_amount",
      "operator": ">=",
      "condition_value": "total_amount",
      "result_value": "已结清"
    },
    {
      "condition_field": "paid_amount",
      "operator": ">",
      "condition_value": "0",
      "result_value": "部分付款"
    }
  ],
  "default_value": "未付款"
}
```

### 计算字段存储结构

```json
{
  "id": 3,
  "entity_type": "SALES_CONTRACT",
  "key": "unpaid_amount",
  "label": "待收款",
  "field_type": "NUMBER",
  "display_locations": ["DETAIL_FINANCIAL"],
  "value_source": "FORMULA",
  "formula": "total_amount - received_amount"
}
```

## 正确性属性

*属性是系统在所有有效执行中应保持为真的特征或行为——本质上是关于系统应该做什么的形式化陈述。属性作为人类可读规范和机器可验证正确性保证之间的桥梁。*

### Property 1: 展示位置过滤正确性
*For any* 字段定义和展示位置，filterFieldsByLocation 函数应仅返回 display_locations 包含该位置的字段
**Validates: Requirements 1.2, 1.3, 1.4, 1.5**

### Property 2: 条件规则评估正确性
*For any* 条件规则数组和数据记录，当记录满足某条规则时，evaluateConditionRules 应返回该规则的 result_value
**Validates: Requirements 4.4**

### Property 3: 比较运算符正确性
*For any* 两个值和比较运算符，compareValues 函数应返回正确的比较结果
**Validates: Requirements 4.2**

### Property 4: 公式计算正确性
*For any* 包含加减乘除运算的公式和数据记录，evaluateFormula 应返回正确的计算结果
**Validates: Requirements 5.3**

### Property 5: 公式字段引用解析正确性
*For any* 公式字符串，parseFormulaFields 应正确提取所有引用的字段名
**Validates: Requirements 5.2**

### Property 6: 表单字段可编辑性
*For any* 字段定义，当 value_source 为 INPUT 时字段可编辑，否则为只读
**Validates: Requirements 7.3, 7.4**

### Property 7: 必填字段验证
*For any* 配置为必填的字段，当值为空时验证应失败
**Validates: Requirements 7.2**

## 错误处理

### 公式计算错误

- 除以零：返回 `{ value: null, error: '除数不能为零' }`
- 字段不存在：返回 `{ value: null, error: '字段 xxx 不存在' }`
- 语法错误：返回 `{ value: null, error: '公式语法错误' }`

### 条件规则错误

- 条件字段不存在：跳过该规则，继续评估下一条
- 所有规则都不匹配：返回 default_value 或 undefined

## 测试策略

### 单元测试

- 条件规则评估函数
- 公式计算函数
- 展示位置过滤函数
- 比较运算符函数

### 属性测试

使用 Vitest + fast-check 进行属性测试：

1. **展示位置过滤测试**：生成随机字段定义和位置，验证过滤结果正确
2. **条件规则评估测试**：生成随机规则和数据，验证匹配逻辑正确
3. **公式计算测试**：生成随机数学表达式，验证计算结果正确
4. **比较运算符测试**：生成随机值对，验证各运算符行为正确

### 测试标注格式

每个属性测试必须使用以下格式标注：
```typescript
/**
 * **Feature: custom-field-enhancement, Property 1: 展示位置过滤正确性**
 */
```
