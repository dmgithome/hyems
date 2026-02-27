# 设计文档

## 概述

本设计文档描述终端客户管理优化的技术实现方案。核心思路是将终端客户作为合作伙伴的一种类型（与供应商、客户、物流商并列），在创建时要求选择至少一个关联客户。

### 设计目标

1. 终端客户作为合作伙伴类型之一，复用现有合作伙伴管理功能
2. 终端客户创建时必须选择至少一个关联客户
3. 支持终端客户与多个客户建立关联关系
4. 保持现有业务模块的兼容性

## 架构

### 整体架构

```
┌─────────────────────────────────────────────────────────────┐
│                    合作伙伴模块 (CompanyList)                │
│                                                             │
│  类型筛选: [全部] [供应商] [客户] [物流商] [终端客户]        │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │  合作伙伴列表（包含所有类型）                         │   │
│  │  - 供应商 A                                          │   │
│  │  - 客户 B                                            │   │
│  │  - 终端客户 C  [关联客户: 客户B, 客户D]              │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

### 数据模型变更

```
┌─────────────────────────────────────────────────────────────┐
│                    数据层                                    │
│                                                             │
│  companies 表（现有）                                        │
│  ┌─────────────────────────────────────────────────────┐   │
│  │ id, name, type_code, ...                            │   │
│  │ type_code = 'TERMINAL_CUSTOMER' 表示终端客户        │   │
│  └─────────────────────────────────────────────────────┘   │
│                              │                              │
│                              ▼                              │
│  terminal_customer_links 表（新增）                          │
│  ┌─────────────────────────────────────────────────────┐   │
│  │ terminal_customer_id (指向 companies.id)            │   │
│  │ customer_id (指向 companies.id，type=CUSTOMER)      │   │
│  │ is_primary (是否主关联)                             │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

## 组件和接口

### 前端组件改造

#### 1. CompanyList.tsx 改造

```typescript
// 新增：当选择类型为"终端客户"时，显示关联客户选择器
const [formData, setFormData] = useState({
  name: '',
  type_code: '',
  // ... 其他字段
  linked_customer_ids: [] as number[],  // 新增：关联客户ID列表
  primary_customer_id: 0,               // 新增：主关联客户ID
});

// 表单中根据 type_code 条件显示关联客户选择
{formData.type_code === 'TERMINAL_CUSTOMER' && (
  <CustomerLinkSelector
    selectedIds={formData.linked_customer_ids}
    primaryId={formData.primary_customer_id}
    onChange={(ids, primaryId) => setFormData({
      ...formData,
      linked_customer_ids: ids,
      primary_customer_id: primaryId
    })}
  />
)}
```

#### 2. CustomerLinkSelector 组件（新增）

```typescript
interface CustomerLinkSelectorProps {
  selectedIds: number[];
  primaryId: number;
  onChange: (ids: number[], primaryId: number) => void;
}

// 功能：
// - 多选客户（从 type_code='CUSTOMER' 的合作伙伴中选择）
// - 设置主关联
// - 至少选择一个的校验
```

#### 3. 列表显示改造

```typescript
// 在合作伙伴列表中，终端客户类型显示关联客户信息
{company.type_code === 'TERMINAL_CUSTOMER' && company.linked_customers && (
  <span className="text-xs text-slate-500">
    关联: {company.linked_customers.map(c => c.customer_name).join(', ')}
  </span>
)}
```

### 后端 API 改造

#### 1. 创建合作伙伴 API 改造

```typescript
// POST /api/companies
// 当 type_code = 'TERMINAL_CUSTOMER' 时，需要额外处理关联客户

// Request Body (终端客户):
{
  name: string;
  type_code: 'TERMINAL_CUSTOMER';
  contact_name?: string;
  contact_phone?: string;
  // ... 其他字段
  linked_customer_ids: number[];  // 必须至少包含一个
  primary_customer_id: number;    // 必须在 linked_customer_ids 中
}
```

#### 2. 获取合作伙伴列表 API 改造

```typescript
// GET /api/companies
// 返回数据中，终端客户类型包含关联客户信息

// Response (终端客户项):
{
  id: number;
  name: string;
  type_code: 'TERMINAL_CUSTOMER';
  company_type_name: '终端客户';
  // ... 其他字段
  linked_customers: Array<{
    customer_id: number;
    customer_name: string;
    is_primary: boolean;
  }>;
  primary_customer_name?: string;  // 便于列表显示
}
```

#### 3. 客户关联终端客户查询（保持兼容）

```typescript
// GET /api/customers/:id/terminal-customers
// 改为从关联表查询

// 原逻辑: SELECT * FROM terminal_customers WHERE company_id = ?
// 新逻辑: SELECT c.* FROM companies c 
//         JOIN terminal_customer_links l ON c.id = l.terminal_customer_id
//         WHERE l.customer_id = ? AND c.type_code = 'TERMINAL_CUSTOMER'
```

## 数据模型

### 数据库表结构变更

#### 1. COMPANY_TYPE 枚举新增项

```sql
-- 在 enum_items 表中新增终端客户类型
INSERT INTO enum_items (type_code, id, label, color) 
VALUES ('COMPANY_TYPE', 'TERMINAL_CUSTOMER', '终端客户', 'purple');
```

#### 2. terminal_customer_links 表（新增）

```sql
CREATE TABLE IF NOT EXISTS terminal_customer_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    terminal_customer_id INTEGER NOT NULL,  -- 指向 companies.id
    customer_id INTEGER NOT NULL,           -- 指向 companies.id (type=CUSTOMER)
    is_primary INTEGER DEFAULT 0,           -- 0=否, 1=是
    created_at TEXT,
    FOREIGN KEY (terminal_customer_id) REFERENCES companies(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES companies(id) ON DELETE CASCADE,
    UNIQUE(terminal_customer_id, customer_id)
);

-- 索引优化
CREATE INDEX IF NOT EXISTS idx_tcl_terminal ON terminal_customer_links(terminal_customer_id);
CREATE INDEX IF NOT EXISTS idx_tcl_customer ON terminal_customer_links(customer_id);
```

### TypeScript 类型定义更新

```typescript
// types.ts 更新

// Company 接口扩展
export interface Company {
  id: number;
  name: string;
  type_code?: string;
  company_type_name?: string;
  contact_name?: string;
  contact_phone?: string;
  // ... 其他现有字段
  
  // 新增：终端客户关联信息（仅 type_code='TERMINAL_CUSTOMER' 时有值）
  linked_customers?: Array<{
    customer_id: number;
    customer_name: string;
    is_primary: boolean;
  }>;
  primary_customer_name?: string;
}

// 可以移除原有的 TerminalCustomer 接口，或保留作为兼容
// export interface TerminalCustomer { ... }
```

### 数据迁移

```sql
-- 1. 新增枚举项
INSERT OR IGNORE INTO enum_items (type_code, id, label, color) 
VALUES ('COMPANY_TYPE', 'TERMINAL_CUSTOMER', '终端客户', 'purple');

-- 2. 创建关联表
CREATE TABLE IF NOT EXISTS terminal_customer_links (...);

-- 3. 迁移现有终端客户数据到 companies 表
INSERT INTO companies (name, type_code, contact_name, contact_phone, notes)
SELECT name, 'TERMINAL_CUSTOMER', contact_name, contact_phone, notes
FROM terminal_customers;

-- 4. 创建关联记录
INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
SELECT 
    (SELECT id FROM companies WHERE name = tc.name AND type_code = 'TERMINAL_CUSTOMER'),
    tc.company_id,
    1,
    datetime('now')
FROM terminal_customers tc;

-- 5. 更新业务表中的 terminal_customer_id 引用
-- (需要将原 terminal_customers.id 映射到新的 companies.id)
```



## 正确性属性

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. 
Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: 终端客户必须至少关联一个客户

*For any* 创建或更新类型为"终端客户"的合作伙伴时，当关联客户列表为空，系统应拒绝该操作并返回错误。

**Validates: Requirements 2.1, 2.2, 2.5**

### Property 2: 关联客户查询完整性

*For any* 客户ID，查询该客户关联的终端客户列表时，返回的所有终端客户都应在关联表中存在与该客户的关联记录。

**Validates: Requirements 3.1, 3.4, 4.1, 4.2, 4.3, 4.4, 5.1**

### Property 3: 主关联客户唯一性

*For any* 终端客户，其关联客户列表中有且仅有一个客户被标记为主关联（is_primary=1）。

**Validates: Requirements 2.3, 2.4**

### Property 4: 终端客户搜索正确性

*For any* 搜索关键词，合作伙伴搜索结果中类型为"终端客户"的每一项都应在名称、联系人或地址字段中包含该关键词（不区分大小写）。

**Validates: Requirements 1.3**

### Property 5: 数据迁移完整性

*For any* 迁移前存在的终端客户记录，迁移后应在 companies 表中存在对应记录（type_code='TERMINAL_CUSTOMER'），且在关联表中存在一条关联记录。

**Validates: Requirements 6.1, 6.2**

## 错误处理

### 前端错误处理

| 错误场景 | 处理方式 |
|---------|---------|
| 终端客户未选择关联客户 | 表单验证阻止提交，显示"请至少选择一个关联客户" |
| 删除最后一个关联 | 弹窗提示"终端客户必须保留至少一个关联客户"，阻止操作 |
| 网络请求失败 | Toast 提示错误信息，保持当前状态 |

### 后端错误处理

| 错误场景 | HTTP 状态码 | 错误响应 |
|---------|------------|---------|
| 终端客户关联客户列表为空 | 400 | `{ error: "请至少选择一个关联客户" }` |
| 主关联客户不在关联列表中 | 400 | `{ error: "主关联客户必须在关联客户列表中" }` |
| 关联的客户不存在或类型不是客户 | 400 | `{ error: "关联客户不存在或类型错误" }` |
| 删除最后一个关联 | 400 | `{ error: "终端客户必须保留至少一个关联客户" }` |

## 测试策略

### 单元测试

使用 Vitest 进行单元测试，覆盖以下场景：

1. **关联验证逻辑**
   - 空关联列表验证
   - 主关联客户验证
   - 关联客户类型验证

2. **搜索过滤逻辑**
   - 按类型筛选
   - 关键词搜索

### 属性测试

使用 Vitest + fast-check 进行属性测试，每个属性测试运行至少 100 次迭代。

测试文件命名规范：`tests/terminal-customer-*.property.test.ts`

每个属性测试必须使用以下格式的注释标记：
```typescript
// **Feature: terminal-customer-enhancement, Property {number}: {property_text}**
```

