# Design Document

## Overview

本设计文档描述 EquipFlow 设备管理系统动态列表字段增强功能的技术实现方案。核心目标是扩展现有自定义字段系统，支持在列表页动态显示自定义字段列，并提供排序、筛选和条件显示能力。

系统采用 React + TypeScript 前端，Express + SQLite 后端的技术栈，通过扩展字段定义表和创建通用动态列组件来实现功能。

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Frontend (React)                        │
├─────────────────────────────────────────────────────────────┤
│  CustomFieldManager     │  List Components (Device/Contract) │
│  (Extended Config)      │  (Dynamic Columns Integration)     │
├─────────────────────────┴───────────────────────────────────┤
│                    Shared Components                         │
│  - DynamicColumnRenderer (列渲染)                            │
│  - DynamicFilterPanel (筛选面板)                             │
│  - useDynamicColumns Hook (列配置管理)                       │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                   Backend (Express + SQLite)                 │
├─────────────────────────────────────────────────────────────┤
│  Extended Tables:                                            │
│  - custom_field_definitions (扩展字段)                       │
│    + show_in_list (是否列表显示)                             │
│    + display_order (显示顺序)                                │
│    + sortable (是否可排序)                                   │
│    + filterable (是否可筛选)                                 │
│    + condition_field (条件字段)                              │
│    + condition_value (条件值)                                │
│    + column_width (列宽)                                     │
└─────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### 1. 数据库 Schema 扩展

#### custom_field_definitions 表扩展
```sql
-- 扩展现有 custom_field_definitions 表
ALTER TABLE custom_field_definitions ADD COLUMN show_in_list INTEGER DEFAULT 0;  -- 是否在列表显示
ALTER TABLE custom_field_definitions ADD COLUMN display_order INTEGER DEFAULT 0;  -- 显示顺序
ALTER TABLE custom_field_definitions ADD COLUMN sortable INTEGER DEFAULT 0;       -- 是否可排序
ALTER TABLE custom_field_definitions ADD COLUMN filterable INTEGER DEFAULT 0;     -- 是否可筛选
ALTER TABLE custom_field_definitions ADD COLUMN condition_field TEXT;             -- 条件字段key
ALTER TABLE custom_field_definitions ADD COLUMN condition_value TEXT;             -- 条件值
ALTER TABLE custom_field_definitions ADD COLUMN column_width INTEGER;             -- 列宽(px)
```

### 2. TypeScript 类型扩展

```typescript
// 扩展 CustomFieldDefinition 接口
interface CustomFieldDefinition {
    id: number;
    entity_type: EntityType;
    key: string;
    label: string;
    field_type: FieldType;
    options_code?: string;
    required?: boolean;
    // 新增字段
    show_in_list?: boolean;      // 是否在列表显示
    display_order?: number;      // 显示顺序
    sortable?: boolean;          // 是否可排序
    filterable?: boolean;        // 是否可筛选
    condition_field?: string;    // 条件字段key
    condition_value?: string;    // 条件值
    column_width?: number;       // 列宽(px)
}

// 动态列配置
interface DynamicColumn {
    key: string;
    label: string;
    field_type: FieldType;
    options_code?: string;
    sortable: boolean;
    width?: number;
}

// 动态筛选配置
interface DynamicFilter {
    key: string;
    label: string;
    field_type: FieldType;
    options_code?: string;
    value: any;
}

// 排序状态
interface SortState {
    field: string;
    direction: 'asc' | 'desc';
}
```

### 3. 新增前端组件

#### useDynamicColumns Hook
```typescript
interface UseDynamicColumnsOptions {
    entityType: EntityType;
    data: any[];  // 当前数据，用于条件显示判断
}

interface UseDynamicColumnsResult {
    columns: DynamicColumn[];           // 可显示的动态列
    filters: DynamicFilter[];           // 可筛选的字段
    loading: boolean;
    // 工具函数
    formatValue: (field: DynamicColumn, value: any) => string;
    sortData: (data: any[], sort: SortState) => any[];
    filterData: (data: any[], filters: Record<string, any>) => any[];
}

function useDynamicColumns(options: UseDynamicColumnsOptions): UseDynamicColumnsResult;
```

#### DynamicColumnRenderer 组件
```typescript
interface DynamicColumnRendererProps {
    column: DynamicColumn;
    value: any;
    enumTypes?: EnumType[];  // 用于SELECT类型显示label
}

// 根据字段类型渲染单元格内容
const DynamicColumnRenderer: React.FC<DynamicColumnRendererProps>;
```

#### DynamicFilterPanel 组件
```typescript
interface DynamicFilterPanelProps {
    filters: DynamicFilter[];
    values: Record<string, any>;
    onChange: (key: string, value: any) => void;
    onClear: () => void;
}

// 渲染动态筛选控件
const DynamicFilterPanel: React.FC<DynamicFilterPanelProps>;
```

### 4. API 扩展

```typescript
// 更新字段定义 API 支持新字段
PUT /api/custom-fields/:id
{
    label: string;
    required: boolean;
    options_code?: string;
    show_in_list?: boolean;
    display_order?: number;
    sortable?: boolean;
    filterable?: boolean;
    condition_field?: string;
    condition_value?: string;
    column_width?: number;
}

// 获取列表显示字段（优化查询）
GET /api/custom-fields/list-columns?type=DEVICE
// 返回 show_in_list=true 的字段，按 display_order 排序
```

## Data Models

### 字段值格式化规则

| 字段类型 | 格式化规则 | 示例输入 | 示例输出 |
|---------|-----------|---------|---------|
| TEXT | 直接显示，超长截断 | "Hello World" | "Hello World" |
| NUMBER | 数字格式化（千分位） | 12345.67 | "12,345.67" |
| DATE | YYYY-MM-DD 格式 | "2024-01-15" | "2024-01-15" |
| BOOLEAN | 是/否 | true | "是" |
| SELECT | 显示枚举label | "ACTIVE" | "活跃" |
| 空值 | 占位符 | null/undefined/"" | "-" |

### 默认列宽规则

| 字段类型 | 默认宽度 |
|---------|---------|
| TEXT | 150px |
| NUMBER | 100px |
| DATE | 120px |
| BOOLEAN | 80px |
| SELECT | 120px |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: 列表显示字段过滤
*For any* 自定义字段定义集合，获取列表显示字段时，返回的字段应仅包含 show_in_list=true 的字段
**Validates: Requirements 1.2**

### Property 2: 字段显示顺序一致性
*For any* 启用列表显示的字段集合，返回的字段顺序应与 display_order 升序一致
**Validates: Requirements 1.3**

### Property 3: 字段值格式化正确性
*For any* 字段类型和对应的值，格式化函数应返回符合规则的字符串（TEXT直接显示、NUMBER千分位、DATE为YYYY-MM-DD、BOOLEAN为是/否、空值为"-"）
**Validates: Requirements 2.1, 2.2, 2.4**

### Property 4: SELECT字段枚举标签显示
*For any* SELECT类型字段和枚举code值，格式化后应显示对应的枚举label而非code
**Validates: Requirements 2.3**

### Property 5: 动态列排序正确性
*For any* 数据集和排序字段，排序后的数据应满足：相邻元素按指定方向有序（升序时前<=后，降序时前>=后）
**Validates: Requirements 3.2, 3.3, 3.4, 3.5**

### Property 6: 文本筛选模糊匹配
*For any* 数据集和文本筛选条件，筛选结果中的每条记录的对应字段值应包含筛选关键词（不区分大小写）
**Validates: Requirements 4.3**

### Property 7: 筛选结果完整性
*For any* 数据集和筛选条件，筛选结果应包含且仅包含满足条件的所有记录
**Validates: Requirements 4.5**

### Property 8: 条件显示规则正确性
*For any* 配置了条件显示的字段和数据记录，当条件字段值等于条件值时字段可见，否则不可见
**Validates: Requirements 5.2**

### Property 9: 默认列宽类型映射
*For any* 字段类型，获取默认列宽时应返回对应类型的预设宽度值
**Validates: Requirements 6.1**

## Error Handling

### 1. 数据验证错误
- display_order 为负数时，自动设为 0
- column_width 超出合理范围（50-500px）时，使用默认值
- condition_field 引用不存在的字段时，忽略条件显示规则

### 2. 渲染错误
- 枚举code找不到对应label时，显示原始code值
- 日期格式无效时，显示原始字符串
- 数字格式无效时，显示原始值

### 3. 性能考虑
- 动态列数量限制：最多显示 10 个动态列
- 筛选防抖：文本筛选输入防抖 300ms
- 缓存枚举数据：避免重复请求

## Testing Strategy

### 单元测试
- 测试字段值格式化函数（formatFieldValue）
- 测试排序函数（sortByField）
- 测试筛选函数（filterByCondition）
- 测试条件显示判断函数（shouldShowField）

### 属性测试 (Property-Based Testing)
使用 fast-check 库进行属性测试，验证核心业务逻辑的正确性：

1. **列表显示字段过滤** - 生成随机字段定义，验证过滤结果
2. **字段显示顺序** - 生成随机顺序值，验证排序结果
3. **字段值格式化** - 生成各类型随机值，验证格式化输出
4. **排序正确性** - 生成随机数据集，验证排序后有序性
5. **筛选完整性** - 生成随机数据和条件，验证筛选结果

每个属性测试配置运行 100 次迭代。

测试文件命名格式：`tests/dynamic-column-*.property.test.ts`

每个属性测试必须使用注释标注对应的设计文档属性：
`// **Feature: dynamic-column-enhancement, Property {number}: {property_text}**`

