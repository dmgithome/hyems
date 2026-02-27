# 设计文档

## 概述

本设计文档描述退货管理和借出管理功能增强的技术实现方案。主要包括：
1. 退货单关联销售合同和明细行的数据模型扩展
2. 退货退款的财务抵扣处理流程
3. 退货换货的双向库存操作
4. 出借合同的独立管理模块
5. 借出单与出借合同的关联机制
6. 押金管理功能

## 架构

### 系统架构图

```mermaid
graph TB
    subgraph Frontend["前端 (React)"]
        ReturnList["ReturnList.tsx<br/>退货管理"]
        LoanContractList["LoanContractList.tsx<br/>出借合同管理"]
        LoanList["LoanList.tsx<br/>借出管理"]
        Dashboard["Dashboard.tsx<br/>仪表盘"]
    end
    
    subgraph Backend["后端 (Express)"]
        ReturnAPI["退货 API<br/>/api/returns"]
        LoanContractAPI["出借合同 API<br/>/api/loan-contracts"]
        LoanAPI["借出 API<br/>/api/loans"]
        FinancialAPI["财务 API<br/>/api/receipts"]
    end
    
    subgraph Database["数据库 (SQLite)"]
        ReturnOrders["return_orders"]
        LoanContracts["loan_contracts"]
        LoanOrders["loan_orders"]
        SalesContracts["sales_contracts"]
        ReceiptRecords["receipt_records"]
        DepositRecords["deposit_records"]
    end
    
    ReturnList --> ReturnAPI
    LoanContractList --> LoanContractAPI
    LoanList --> LoanAPI
    Dashboard --> ReturnAPI
    Dashboard --> LoanAPI
    
    ReturnAPI --> ReturnOrders
    ReturnAPI --> SalesContracts
    ReturnAPI --> ReceiptRecords
    LoanContractAPI --> LoanContracts
    LoanContractAPI --> DepositRecords
    LoanAPI --> LoanOrders
    LoanAPI --> LoanContracts
```

### 业务流程图

```mermaid
flowchart TD
    subgraph ReturnFlow["退货流程"]
        R1[创建退货单] --> R2{选择退货类型}
        R2 -->|退货退款| R3[关联销售合同明细]
        R2 -->|退货换货| R4[关联销售合同明细]
        R3 --> R5[计算抵扣金额]
        R4 --> R6[选择换货设备]
        R5 --> R7[处理退货入库]
        R6 --> R8[处理退货入库+换货出库]
        R7 --> R9[创建负数收款记录]
        R8 --> R10[更新设备状态]
        R9 --> R11[更新合同财务数据]
    end
    
    subgraph LoanFlow["借出流程"]
        L1[创建出借合同] --> L2{设置押金?}
        L2 -->|是| L3[记录押金收取]
        L2 -->|否| L4[合同生效]
        L3 --> L4
        L4 --> L5[创建借出单]
        L5 --> L6[关联出借合同]
        L6 --> L7[选择借出设备]
        L7 --> L8[设备出库]
        L8 --> L9{设备归还?}
        L9 -->|是| L10[设备入库]
        L10 --> L11{所有借出归还?}
        L11 -->|是| L12[合同结束]
        L12 --> L13{有押金?}
        L13 -->|是| L14[退还押金]
    end
```

## 组件和接口

### 新增数据库表

#### loan_contracts (出借合同表)

| 字段 | 类型 | 说明 |
|------|------|------|
| id | INTEGER | 主键 |
| contract_no | TEXT | 合同编号 (LC-YYYYMMDD-XXX) |
| customer_id | INTEGER | 客户ID |
| customer_name | TEXT | 客户名称 |
| terminal_customer_id | INTEGER | 终端客户ID |
| terminal_customer_name | TEXT | 终端客户名称 |
| start_date | TEXT | 合同开始日期 |
| end_date | TEXT | 合同结束日期 |
| deposit_amount | REAL | 押金金额 |
| deposit_status | TEXT | 押金状态 (PENDING/RECEIVED/RETURNED) |
| status | TEXT | 合同状态 (DRAFT/ACTIVE/COMPLETED/CANCELLED) |
| terms | TEXT | 合同条款 |
| remarks | TEXT | 备注 |
| created_at | TEXT | 创建时间 |
| custom_fields | TEXT | 自定义字段 (JSON) |

#### deposit_records (押金记录表)

| 字段 | 类型 | 说明 |
|------|------|------|
| id | INTEGER | 主键 |
| loan_contract_id | INTEGER | 出借合同ID |
| type | TEXT | 类型 (RECEIVE/RETURN) |
| amount | REAL | 金额 |
| record_date | TEXT | 记录日期 |
| payment_method | TEXT | 支付方式 |
| remarks | TEXT | 备注 |
| operator | TEXT | 操作人 |
| created_at | TEXT | 创建时间 |

### 扩展现有表

#### return_orders 表扩展

| 新增字段 | 类型 | 说明 |
|----------|------|------|
| sales_contract_id | INTEGER | 关联销售合同ID |
| sales_contract_no | TEXT | 关联销售合同编号 |
| contract_line_id | INTEGER | 关联合同明细行ID |
| return_quantity | INTEGER | 退货数量 |
| unit_price | REAL | 单价（来自明细行） |
| suggested_deduction | REAL | 建议抵扣金额 |
| actual_deduction | REAL | 实际抵扣金额 |
| deduction_reason | TEXT | 抵扣调整原因 |

#### loan_orders 表扩展

| 新增字段 | 类型 | 说明 |
|----------|------|------|
| loan_contract_id | INTEGER | 关联出借合同ID |
| loan_contract_no | TEXT | 关联出借合同编号 |

### API 接口设计

#### 出借合同 API

```typescript
// 获取出借合同列表
GET /api/loan-contracts
Response: LoanContract[]

// 创建出借合同
POST /api/loan-contracts
Body: {
  customer_id: number;
  terminal_customer_id: number;
  start_date: string;
  end_date: string;
  deposit_amount?: number;
  terms?: string;
  remarks?: string;
}
Response: { id: number; contract_no: string }

// 获取出借合同详情
GET /api/loan-contracts/:id
Response: LoanContract & { loan_orders: LoanOrder[] }

// 更新出借合同状态
PUT /api/loan-contracts/:id/status
Body: { status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED' }

// 记录押金收取/退还
POST /api/loan-contracts/:id/deposit
Body: {
  type: 'RECEIVE' | 'RETURN';
  amount: number;
  payment_method: string;
  remarks?: string;
}
```

#### 退货 API 扩展

```typescript
// 获取客户的销售合同列表（用于退货关联）
GET /api/customers/:id/sales-contracts
Response: SalesContract[]

// 获取销售合同明细行（用于退货关联）
GET /api/sales-contracts/:id/lines
Response: SalesContractLine[]

// 创建退货单（扩展）
POST /api/returns
Body: {
  rma_no: string;
  customerId: number;
  terminalCustomerId: number;
  deviceSn: string;
  type: 'REFUND' | 'REPLACEMENT';
  reason: string;
  sales_contract_id?: number;      // 新增
  contract_line_id?: number;       // 新增
  return_quantity?: number;        // 新增
  suggested_deduction?: number;    // 新增
}

// 处理退货（扩展）
PUT /api/returns/:id/process
Body: {
  result: 'OK' | 'DAMAGED';
  replacementDeviceSn?: string;
  actual_deduction?: number;       // 新增
  deduction_reason?: string;       // 新增
}
```

### 前端组件设计

#### 新增组件

1. **LoanContractList.tsx** - 出借合同列表页
   - 合同列表展示（编号、客户、状态、押金状态）
   - 创建合同弹窗
   - 合同详情弹窗（含关联借出单列表）
   - 押金操作弹窗（合同结束且押金已收取时可提示退还）

2. **ReturnContractSelector.tsx** - 退货合同选择器
   - 销售合同下拉选择
   - 合同明细行选择
   - 自动计算建议抵扣金额

#### 修改组件

1. **ReturnList.tsx** - 退货管理
   - 创建表单增加合同关联选择
   - 处理弹窗增加抵扣金额调整
   - 详情显示关联合同信息

2. **LoanList.tsx** - 借出管理
   - 创建表单增加出借合同选择
   - 列表显示关联合同编号
   - 详情显示合同信息

3. **Layout.tsx** - 布局组件
   - 侧边栏增加"出借合同"菜单项

4. **App.tsx** - 主应用
   - 增加出借合同 Tab 路由

5. **ContractDetailTabs.tsx** - 合同详情页
   - 销售合同详情新增“退货记录与抵扣汇总”展示区块

6. **Dashboard.tsx** - 仪表盘
   - 借出统计显示“即将到期的出借合同”

## 数据模型

### TypeScript 类型定义

```typescript
// 出借合同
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
  deposit_status: 'PENDING' | 'RECEIVED' | 'RETURNED' | 'NONE';
  status: 'DRAFT' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  terms?: string;
  remarks?: string;
  created_at: string;
  custom_fields?: Record<string, any>;
  
  // 关联数据
  loan_orders?: LoanOrder[];
  active_loan_count?: number;
}

// 押金记录
export interface DepositRecord {
  id: number;
  loan_contract_id: number;
  type: 'RECEIVE' | 'RETURN';
  amount: number;
  record_date: string;
  payment_method: string;
  remarks?: string;
  operator: string;
  created_at: string;
}

// 退货单扩展
export interface ReturnOrderExtended extends ReturnOrder {
  sales_contract_id?: number;
  sales_contract_no?: string;
  contract_line_id?: number;
  return_quantity?: number;
  unit_price?: number;
  suggested_deduction?: number;
  actual_deduction?: number;
  deduction_reason?: string;
}

// 借出单扩展
export interface LoanOrderExtended extends LoanOrder {
  loan_contract_id?: number;
  loan_contract_no?: string;
}
```

### 枚举定义

```typescript
// 出借合同状态
export const LOAN_CONTRACT_STATUS = {
  DRAFT: { id: 'DRAFT', label: '草稿', color: 'slate' },
  ACTIVE: { id: 'ACTIVE', label: '生效中', color: 'emerald' },
  COMPLETED: { id: 'COMPLETED', label: '已结束', color: 'blue' },
  CANCELLED: { id: 'CANCELLED', label: '已取消', color: 'red' }
};

// 押金状态
export const DEPOSIT_STATUS = {
  NONE: { id: 'NONE', label: '免押金', color: 'slate' },
  PENDING: { id: 'PENDING', label: '待收取', color: 'amber' },
  RECEIVED: { id: 'RECEIVED', label: '已收取', color: 'emerald' },
  RETURNED: { id: 'RETURNED', label: '已退还', color: 'blue' }
};
```



## 正确性属性

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: 客户销售合同过滤正确性

*For any* 客户ID和销售合同数据集，查询该客户的销售合同时，返回的所有合同的 customer_id 都应等于查询的客户ID。

**Validates: Requirements 1.1**

### Property 2: 合同明细行归属正确性

*For any* 销售合同ID和明细行数据集，查询该合同的明细行时，返回的所有明细行的 contract_id 都应等于查询的合同ID。

**Validates: Requirements 1.2**

### Property 3: 退货抵扣金额计算正确性

*For any* 合同明细行（包含单价）和退货数量，建议抵扣金额应等于 单价 × 退货数量。

**Validates: Requirements 1.3, 2.1**

### Property 4: 退货单合同关联持久化

*For any* 创建的退货单（包含销售合同ID和明细行ID），创建后查询该退货单应能获取到相同的关联信息。

**Validates: Requirements 1.4**

### Property 5: 退货退款财务数据一致性

*For any* 退货退款处理（包含实际抵扣金额），处理完成后：
- 销售合同的已收款金额应减少抵扣金额
- 应创建一条金额为负数的收款记录，绝对值等于抵扣金额

**Validates: Requirements 2.3, 2.4**

### Property 6: 换货设备型号一致性

*For any* 退货换货操作，换货设备的 product_model_id 应等于退回设备的 product_model_id。

**Validates: Requirements 3.2**

### Property 7: 换货库存流水完整性

*For any* 换货处理完成后，应同时存在：
- 一条退货入库流水（movement_type_id = 'RETURN_IN'）
- 一条换货出库流水（movement_type_id = 'REPLACE_OUT'）

**Validates: Requirements 3.3**

### Property 8: 换货设备状态一致性

*For any* 换货处理完成后：
- 退回设备的状态应为 'STOCK' 或 'RMA'
- 换货设备的状态应为 'SOLD'

**Validates: Requirements 3.4**

### Property 9: 换货无财务记录

*For any* 退货换货类型的处理，不应创建收款记录（receipt_records）。

**Validates: Requirements 3.5**

### Property 10: 出借合同编号格式正确性

*For any* 创建的出借合同，合同编号应符合格式 LC-YYYYMMDD-XXX（LC-日期-序号）。

**Validates: Requirements 4.3**

### Property 11: 借出单必须关联生效合同

*For any* 创建的借出单，必须关联一个状态为 'ACTIVE' 的出借合同。

**Validates: Requirements 4.4, 5.1**

### Property 12: 合同结束条件验证

*For any* 出借合同状态变更为 'COMPLETED'，该合同下所有借出单的状态都应为 'RETURNED'。

**Validates: Requirements 4.5**

### Property 13: 借出单客户信息继承

*For any* 创建的借出单，其 borrower_id 和 terminal_customer_id 应与关联的出借合同一致。

**Validates: Requirements 5.2, 5.4**

### Property 14: 借出设备状态验证

*For any* 借出单创建时选择的设备，设备状态必须为 'STOCK'。

**Validates: Requirements 5.3**

### Property 15: 押金状态计算正确性

*For any* 出借合同：
- 若 deposit_amount = 0，押金状态应为 'NONE'
- 若 deposit_amount > 0 且无押金收取记录，状态应为 'PENDING'
- 若有押金收取记录且无退还记录，状态应为 'RECEIVED'
- 若有押金退还记录，状态应为 'RETURNED'

**Validates: Requirements 6.1, 6.2, 6.3, 6.5**

### Property 16: 逾期借出判断正确性

*For any* 借出单，若状态为 'ACTIVE' 且当前日期 > due_date，则应标记为逾期。

**Validates: Requirements 7.4**

### Property 17: 合同到期预警判断正确性

*For any* 出借合同，若状态为 'ACTIVE' 且 end_date 与当前日期相差 ≤ 7 天，则应显示预警。

**Validates: Requirements 7.5**

### Property 18: 数据序列化往返一致性

*For any* 退货单、出借合同或借出单对象，序列化为JSON后再反序列化，应得到与原对象等价的数据。

**Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**

## 错误处理

### 退货模块错误处理

| 错误场景 | 错误码 | 处理方式 |
|----------|--------|----------|
| 退货设备不存在 | 404 | 返回"设备SN不存在"错误 |
| 退货设备状态不允许 | 400 | 返回"设备状态不允许退货"错误 |
| 关联合同不存在 | 404 | 返回"销售合同不存在"错误 |
| 关联明细行不存在 | 404 | 返回"合同明细行不存在"错误 |
| 换货设备型号不匹配 | 400 | 返回"换货设备型号必须与退回设备一致"错误 |
| 换货设备不在库 | 400 | 返回"换货设备不在库"错误 |

### 出借合同模块错误处理

| 错误场景 | 错误码 | 处理方式 |
|----------|--------|----------|
| 客户不存在 | 404 | 返回"客户不存在"错误 |
| 终端客户不存在 | 404 | 返回"终端客户不存在"错误 |
| 合同日期无效 | 400 | 返回"结束日期必须晚于开始日期"错误 |
| 押金金额无效 | 400 | 返回"押金金额不能为负数"错误 |
| 合同状态不允许操作 | 400 | 返回"当前合同状态不允许此操作"错误 |
| 存在未归还借出单 | 400 | 返回"存在未归还的借出单，无法结束合同"错误 |

### 借出模块错误处理

| 错误场景 | 错误码 | 处理方式 |
|----------|--------|----------|
| 出借合同不存在 | 404 | 返回"出借合同不存在"错误 |
| 出借合同未生效 | 400 | 返回"出借合同未生效，无法创建借出单"错误 |
| 设备不在库 | 400 | 返回"设备不在库，无法借出"错误 |
| 未选择设备 | 400 | 返回"请至少选择一台设备"错误 |

## 测试策略

### 单元测试

使用 Vitest 进行单元测试，覆盖以下场景：

1. **计算函数测试**
   - 抵扣金额计算
   - 逾期判断
   - 到期预警判断
   - 押金状态计算

2. **数据验证测试**
   - 合同编号格式验证
   - 必填字段验证
   - 设备型号匹配验证

### 属性测试

使用 Vitest + fast-check 进行属性测试，每个属性测试运行至少 100 次迭代。

测试文件命名规范：`tests/return-loan-*.property.test.ts`

属性测试标注格式：
```typescript
// **Feature: return-loan-enhancement, Property {number}: {property_text}**
```

### 测试数据生成策略

```typescript
// 生成随机销售合同
const salesContractArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  contract_no: fc.string({ minLength: 5, maxLength: 20 }),
  customer_id: fc.integer({ min: 1, max: 1000 }),
  total_amount: fc.float({ min: 0, max: 1000000 }),
});

// 生成随机合同明细行
const contractLineArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  contract_id: fc.integer({ min: 1, max: 10000 }),
  product_model_id: fc.integer({ min: 1, max: 100 }),
  quantity: fc.integer({ min: 1, max: 100 }),
  unit_price: fc.float({ min: 0.01, max: 100000 }),
});

// 生成随机出借合同
const loanContractArb = fc.record({
  id: fc.integer({ min: 1, max: 10000 }),
  contract_no: fc.string({ minLength: 10, maxLength: 20 }),
  customer_id: fc.integer({ min: 1, max: 1000 }),
  deposit_amount: fc.float({ min: 0, max: 100000 }),
  status: fc.constantFrom('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED'),
});
```

### 集成测试

1. **退货流程集成测试**
   - 创建退货单 → 关联合同 → 处理退货 → 验证财务数据

2. **借出流程集成测试**
   - 创建出借合同 → 收取押金 → 创建借出单 → 归还设备 → 结束合同 → 退还押金
