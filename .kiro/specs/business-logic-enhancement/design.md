# Design Document

## Overview

本设计文档描述 EquipFlow 设备管理系统业务逻辑补全的技术实现方案。核心目标是在现有架构基础上，增强合同执行跟踪、财务管理、维修分析和数据可视化能力，同时确保操作留痕和良好的用户体验。

系统采用 React + TypeScript 前端，Express + SQLite 后端的技术栈，通过新增数据表和 API 端点来支持业务逻辑扩展。

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Frontend (React)                        │
├─────────────────────────────────────────────────────────────┤
│  Dashboard    │  Contract Detail  │  Repair Detail          │
│  (Enhanced)   │  (Tabbed View)    │  (Problem Tracking)     │
├───────────────┴───────────────────┴─────────────────────────┤
│                    API Service Layer                         │
│  - Contract Lines API                                        │
│  - Payment/Receipt Records API                               │
│  - Invoice Records API                                       │
│  - Operation Logs API                                        │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                   Backend (Express + SQLite)                 │
├─────────────────────────────────────────────────────────────┤
│  New Tables:                                                 │
│  - purchase_contract_lines (采购合同明细)                    │
│  - sales_contract_lines (销售合同明细)                       │
│  - payment_records (付款记录)                                │
│  - receipt_records (收款记录)                                │
│  - invoice_records (发票记录)                                │
│  - operation_logs (操作日志)                                 │
│  - repair_details (维修详情)                                 │
└─────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### 1. 新增数据表

#### purchase_contract_lines (采购合同明细)
```sql
CREATE TABLE purchase_contract_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL,
    product_model_id INTEGER NOT NULL,
    product_name TEXT,
    quantity INTEGER NOT NULL,        -- 计划数量
    unit_price REAL NOT NULL,         -- 单价
    amount REAL,                       -- 小计金额
    delivered_quantity INTEGER DEFAULT 0, -- 已入库数量
    FOREIGN KEY (contract_id) REFERENCES purchase_contracts(id),
    FOREIGN KEY (product_model_id) REFERENCES products(id)
);
```

#### sales_contract_lines (销售合同明细)
```sql
CREATE TABLE sales_contract_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL,
    product_model_id INTEGER NOT NULL,
    product_name TEXT,
    quantity INTEGER NOT NULL,        -- 计划数量
    unit_price REAL NOT NULL,         -- 单价
    amount REAL,                       -- 小计金额
    shipped_quantity INTEGER DEFAULT 0, -- 已发货数量
    FOREIGN KEY (contract_id) REFERENCES sales_contracts(id),
    FOREIGN KEY (product_model_id) REFERENCES products(id)
);
```

#### payment_records (付款记录)
```sql
CREATE TABLE payment_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    payment_date TEXT NOT NULL,
    payment_method TEXT,              -- 银行转账/支票/现金
    bank_info TEXT,                   -- 银行流水号
    remarks TEXT,
    operator TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (contract_id) REFERENCES purchase_contracts(id)
);
```

#### receipt_records (收款记录)
```sql
CREATE TABLE receipt_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    receipt_date TEXT NOT NULL,
    receipt_method TEXT,              -- 银行转账/支票/现金
    bank_info TEXT,
    remarks TEXT,
    operator TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (contract_id) REFERENCES sales_contracts(id)
);
```

#### invoice_records (发票记录)
```sql
CREATE TABLE invoice_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL,
    contract_type TEXT NOT NULL,      -- PURCHASE/SALES
    invoice_no TEXT NOT NULL,
    amount REAL NOT NULL,
    invoice_date TEXT NOT NULL,
    invoice_type TEXT,                -- 增值税专用发票/普通发票
    remarks TEXT,
    operator TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
```

#### operation_logs (操作日志)
```sql
CREATE TABLE operation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,        -- PURCHASE_CONTRACT/SALES_CONTRACT/DEVICE/REPAIR
    entity_id INTEGER NOT NULL,
    action TEXT NOT NULL,             -- CREATE/UPDATE/PAYMENT/RECEIPT/INVOICE/STATUS_CHANGE
    field_name TEXT,
    old_value TEXT,
    new_value TEXT,
    description TEXT,
    operator TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
```

#### repair_details (维修详情扩展)
```sql
-- 扩展现有 repair_tickets 表
ALTER TABLE repair_tickets ADD COLUMN problem_category TEXT;  -- 硬件故障/软件问题/人为损坏/其他
ALTER TABLE repair_tickets ADD COLUMN fault_reason TEXT;      -- 故障原因
ALTER TABLE repair_tickets ADD COLUMN solution TEXT;          -- 处理方案
ALTER TABLE repair_tickets ADD COLUMN parts_replaced TEXT;    -- 更换配件
ALTER TABLE repair_tickets ADD COLUMN repair_cost REAL;       -- 维修费用
ALTER TABLE repair_tickets ADD COLUMN result_notes TEXT;      -- 维修结果说明
```

### 2. 新增 API 端点

#### 合同明细行 API
```typescript
// 采购合同明细
GET    /api/purchase-contracts/:id/lines
POST   /api/purchase-contracts/:id/lines
PUT    /api/purchase-contracts/:id/lines/:lineId
DELETE /api/purchase-contracts/:id/lines/:lineId

// 销售合同明细
GET    /api/sales-contracts/:id/lines
POST   /api/sales-contracts/:id/lines
PUT    /api/sales-contracts/:id/lines/:lineId
DELETE /api/sales-contracts/:id/lines/:lineId
```

#### 财务记录 API
```typescript
// 付款记录
GET    /api/purchase-contracts/:id/payments
POST   /api/purchase-contracts/:id/payments

// 收款记录
GET    /api/sales-contracts/:id/receipts
POST   /api/sales-contracts/:id/receipts

// 发票记录
GET    /api/contracts/:id/invoices?type=PURCHASE|SALES
POST   /api/contracts/:id/invoices
```

#### 操作日志 API
```typescript
GET /api/operation-logs?entityType=xxx&entityId=xxx
```

#### Dashboard 统计 API
```typescript
GET /api/stats/dashboard-enhanced
// 返回: 采购执行概览、销售执行概览、维保预警、维修统计
```

### 3. 前端组件

#### ContractDetailTabs (合同详情标签页)
```typescript
interface ContractDetailTabsProps {
    contract: PurchaseContract | SalesContract;
    type: 'purchase' | 'sales';
}

// 标签页结构:
// - 基本信息 (现有字段)
// - 合同明细 (产品列表)
// - 财务记录 (付款/收款 + 发票)
// - 操作日志 (变更历史)
```

#### PaymentModal / ReceiptModal (付款/收款弹窗)
```typescript
interface PaymentModalProps {
    contractId: number;
    contractTotal: number;
    paidAmount: number;
    onSuccess: () => void;
}
```

#### ProgressBar (进度条组件)
```typescript
interface ProgressBarProps {
    current: number;
    total: number;
    label: string;
    colorScheme: 'green' | 'yellow' | 'gray';
}
```

#### RepairDetailPanel (维修详情面板)
```typescript
interface RepairDetailPanelProps {
    ticket: RepairTicket;
    onUpdate: (data: RepairUpdateData) => void;
}
```

## Data Models

### TypeScript 类型定义

```typescript
// 合同明细行
interface ContractLine {
    id: number;
    contract_id: number;
    product_model_id: number;
    product_name: string;
    quantity: number;
    unit_price: number;
    amount: number;
    delivered_quantity?: number;  // 采购合同
    shipped_quantity?: number;    // 销售合同
}

// 付款记录
interface PaymentRecord {
    id: number;
    contract_id: number;
    amount: number;
    payment_date: string;
    payment_method: string;
    bank_info?: string;
    remarks?: string;
    operator: string;
    created_at: string;
}

// 收款记录
interface ReceiptRecord {
    id: number;
    contract_id: number;
    amount: number;
    receipt_date: string;
    receipt_method: string;
    bank_info?: string;
    remarks?: string;
    operator: string;
    created_at: string;
}

// 发票记录
interface InvoiceRecord {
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
}

// 操作日志
interface OperationLog {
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

// 维修工单扩展
interface RepairTicketExtended extends RepairTicket {
    problem_category: 'HARDWARE' | 'SOFTWARE' | 'HUMAN_DAMAGE' | 'OTHER';
    fault_reason?: string;
    solution?: string;
    parts_replaced?: string;
    repair_cost?: number;
    result_notes?: string;
}

// Dashboard 增强统计
interface DashboardEnhancedStats {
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
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: 合同明细行金额计算一致性
*For any* 合同明细行，其小计金额(amount)应等于计划数量(quantity)乘以单价(unit_price)
**Validates: Requirements 1.1, 3.1**

### Property 2: 入库/出库数量更新正确性
*For any* 合同明细行，当关联N台设备入库/出库后，已入库/已发货数量应增加N
**Validates: Requirements 1.3, 3.3**

### Property 3: 合同执行状态自动计算
*For any* 合同，当所有明细行的已执行数量等于计划数量时，执行状态应为"已完成"；当存在部分执行时，状态应为"部分执行"
**Validates: Requirements 1.4, 1.5, 3.4**

### Property 4: 财务记录累加一致性
*For any* 合同，其已付款/已收款/已到票/已开票金额应等于对应记录表中该合同所有记录金额之和
**Validates: Requirements 2.1, 2.2, 4.1, 4.2**

### Property 5: 财务状态自动计算
*For any* 合同，当已付款/已收款金额等于合同总额时，财务状态应为"已结清/已收齐"
**Validates: Requirements 2.4, 4.4**

### Property 6: 财务记录时间排序
*For any* 合同的付款/收款/发票记录列表，记录应按创建时间倒序排列
**Validates: Requirements 2.5, 4.5**

### Property 7: 操作自动留痕
*For any* 付款、收款、到票、开票操作或合同关键字段变更，系统应自动创建包含操作时间、操作人、操作类型的日志记录
**Validates: Requirements 5.3, 6.1, 6.2, 6.4**

### Property 8: 维修工单问题分类必填
*For any* 新创建的维修工单，问题分类(problem_category)字段不能为空
**Validates: Requirements 5.1**

### Property 9: 维保预警筛选正确性
*For any* 维保到期预警查询，返回的合同应满足维保结束日期在当前日期后30天内
**Validates: Requirements 7.3**

### Property 10: Dashboard 统计数据一致性
*For any* Dashboard 统计查询，待付款金额应等于所有采购合同的(合同总额 - 已付款金额)之和
**Validates: Requirements 7.1, 7.2**

### Property 11: 进度状态颜色映射
*For any* 进度值，100%应返回"green"，0%应返回"gray"，其他应返回"yellow"
**Validates: Requirements 8.4**



## Error Handling

### 1. 数据验证错误
- 合同明细行数量或单价为负数时，返回 400 错误
- 付款/收款金额超过剩余应付/应收金额时，显示警告但允许操作（可能存在预付款场景）
- 发票号重复时，返回 409 冲突错误

### 2. 业务逻辑错误
- 尝试删除已有入库记录的合同明细行时，返回 409 错误
- 尝试删除已有财务记录的合同时，返回 409 错误并提示先删除关联记录

### 3. 并发处理
- 使用数据库事务确保财务记录创建和合同金额更新的原子性
- 乐观锁处理合同更新冲突

## Testing Strategy

### 单元测试
- 测试进度计算函数（calculateProgress）
- 测试状态判断函数（determineStatus）
- 测试金额累加函数（sumRecordAmounts）

### 属性测试 (Property-Based Testing)
使用 fast-check 库进行属性测试，验证核心业务逻辑的正确性：

1. **合同明细行金额计算** - 生成随机数量和单价，验证金额计算
2. **财务记录累加** - 生成随机付款记录序列，验证累加结果
3. **状态自动计算** - 生成随机执行进度，验证状态判断
4. **时间排序** - 生成随机时间戳记录，验证排序结果

每个属性测试配置运行 100 次迭代。

### 集成测试
- 测试完整的入库流程：创建合同 → 添加明细 → 入库设备 → 验证状态更新
- 测试完整的付款流程：创建合同 → 登记付款 → 验证金额累加 → 验证日志记录
