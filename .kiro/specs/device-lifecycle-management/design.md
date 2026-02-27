# 设计文档

## 概述

设备全生命周期管理功能扩展现有的设备管理模块，以序列号（SN）为核心追踪设备从生产到报废的完整生命周期。核心功能包括：

1. **设备信息扩展** - devices 表只存储设备固有属性，不增加任何与时间/批次相关的字段。
   
   新增 device_runtime_info 表存储设备运行时可变信息：
   - software_version（当前软件版本）
   - firmware_version（当前固件版本）
   - operating_environment（当前运行环境描述）
   - last_updated（最后更新时间）

   所有日期信息（生产日期、入库日期、出库日期）通过 device_lifecycle_events 表查询获取，不在 devices 表中冗余存储。

2. **BOM 级别追踪** - 记录设备的 BOM 组件实例信息，包含以下字段：
   - batch_no（批次号）
   - supplier_id（供应商ID）
   - supplier_name（供应商名称）
   - install_date（安装日期）
   - status（状态：NORMAL/REPLACED/FAULTY）

3. **故障记录管理** - 支持以下 5 种故障分类：
   - HARDWARE（硬件故障）- 必须关联 BOM 组件
   - SOFTWARE（软件问题）- 必须填写软件版本号
   - ENVIRONMENT（运行环境）- 记录环境因素
   - HUMAN_ERROR（人为操作）- 记录操作失误
   - DRIVER（硬件驱动）- 必须填写驱动名称和版本

4. **生命周期事件** - 支持以下 10 种事件类型：
   - PRODUCTION（生产）
   - INBOUND（入库）
   - OUTBOUND（出库/销售）
   - REPAIR_IN（送修）
   - REPAIR_OUT（修复出库）
   - LOAN_OUT（借出）
   - LOAN_RETURN（借出归还）
   - RMA_IN（退货入库）
   - RMA_OUT（换货出库）
   - SCRAP（报废）

5. **质量分析统计** - 提供以下 5 个维度的统计分析：
   - 按故障分类统计
   - 按 BOM 组件统计
   - 按产品型号统计
   - 按软件版本统计
   - 按时间段趋势统计

## 架构

```mermaid
graph TB
    subgraph Frontend["前端组件"]
        DL[DeviceList 设备列表]
        DD[DeviceDetail 设备详情]
        PM[ParameterMonitor 参数监控面板]
        FR[FaultRecordForm 故障记录表单]
        QA[QualityAnalysis 质量分析]
        AR[AnnualReport 年度汇报]
    end
    
    subgraph Backend["后端 API"]
        DA[/api/devices]
        FA[/api/fault-records]
        LE[/api/lifecycle-events]
        QS[/api/quality-stats]
        BI[/api/device-bom-instances]
    end
    
    subgraph Database["数据库"]
        DT[(devices)]
        FT[(fault_records)]
        LT[(device_lifecycle_events)]
        BT[(device_bom_instances)]
    end
    
    DL --> DA
    DD --> DA
    DD --> LE
    DD --> BI
    PM --> DA
    PM --> FA
    FR --> FA
    QA --> QS
    AR --> QS
    
    DA --> DT
    FA --> FT
    LE --> LT
    BI --> BT
```

## 组件和接口

### 1. 数据库表结构

#### 1.1 device_runtime_info 表（新建）

devices 表不做修改，保持只存储设备固有属性。新建运行时信息表存储可变状态：

```sql
CREATE TABLE device_runtime_info (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL UNIQUE,      -- 一对一关联设备
    software_version TEXT,                  -- 当前软件版本
    firmware_version TEXT,                  -- 当前固件版本
    operating_environment TEXT,             -- 当前运行环境描述
    last_updated TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

-- 版本变更历史表（可选，用于追踪版本变更）
CREATE TABLE device_version_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    version_type TEXT NOT NULL,             -- SOFTWARE/FIRMWARE
    old_version TEXT,
    new_version TEXT,
    change_reason TEXT,
    operator TEXT,
    changed_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);
```

注：生产日期、入库日期、出库日期等时间信息通过 device_lifecycle_events 表查询获取：
- 生产日期 = 最早的 PRODUCTION 事件的 event_time
- 入库日期 = 最近的 INBOUND 事件的 event_time
- 出库日期 = 最近的 OUTBOUND 事件的 event_time

#### 1.2 device_bom_instances 表（新建）

```sql
CREATE TABLE device_bom_instances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    bom_item_id INTEGER NOT NULL,           -- 关联 BOM 组件
    material_id INTEGER NOT NULL,           -- 物料ID
    material_name TEXT,                     -- 物料名称
    batch_no TEXT,                          -- 批次号
    supplier_id INTEGER,                    -- 供应商ID
    supplier_name TEXT,                     -- 供应商名称
    install_date TEXT,                      -- 安装日期
    status TEXT DEFAULT 'NORMAL',           -- 状态: NORMAL/REPLACED/FAULTY
    remarks TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);
```

#### 1.3 fault_records 表（新建）

```sql
CREATE TABLE fault_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    device_sn TEXT NOT NULL,
    repair_ticket_id INTEGER,               -- 关联维修工单（可选）
    
    -- 故障分类
    fault_category TEXT NOT NULL,           -- HARDWARE/SOFTWARE/ENVIRONMENT/HUMAN_ERROR/DRIVER
    
    -- 硬件故障关联
    bom_instance_id INTEGER,                -- 关联的 BOM 组件实例
    bom_component_name TEXT,                -- BOM 组件名称
    
    -- 软件/驱动故障关联
    software_name TEXT,                     -- 软件/驱动名称
    software_version TEXT,                  -- 软件/驱动版本
    
    -- 故障详情
    symptom TEXT NOT NULL,                  -- 故障现象
    root_cause TEXT,                        -- 根因分析
    solution TEXT,                          -- 解决方案
    result TEXT,                            -- 处理结果
    
    -- 环境信息
    environment_desc TEXT,                  -- 运行环境描述
    
    -- 元数据
    reporter TEXT,                          -- 报告人
    report_date TEXT,                       -- 报告日期
    resolved_date TEXT,                     -- 解决日期
    status TEXT DEFAULT 'OPEN',             -- OPEN/IN_PROGRESS/RESOLVED/CLOSED
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (device_id) REFERENCES devices(id),
    FOREIGN KEY (repair_ticket_id) REFERENCES repair_tickets(id),
    FOREIGN KEY (bom_instance_id) REFERENCES device_bom_instances(id)
);
```

#### 1.4 device_lifecycle_events 表（新建）

```sql
CREATE TABLE device_lifecycle_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    device_sn TEXT NOT NULL,
    event_type TEXT NOT NULL,               -- PRODUCTION/INBOUND/OUTBOUND/REPAIR_IN/REPAIR_OUT/LOAN_OUT/LOAN_RETURN/RMA_IN/RMA_OUT/SCRAP
    event_time TEXT NOT NULL,
    operator TEXT,
    document_no TEXT,                       -- 关联单据号
    remarks TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

CREATE INDEX idx_lifecycle_device ON device_lifecycle_events(device_id);
CREATE INDEX idx_lifecycle_time ON device_lifecycle_events(event_time DESC);
```

### 2. TypeScript 类型定义

```typescript
// 故障分类枚举
export type FaultCategory = 
  | 'HARDWARE'      // 硬件故障
  | 'SOFTWARE'      // 软件问题
  | 'ENVIRONMENT'   // 运行环境
  | 'HUMAN_ERROR'   // 人为操作
  | 'DRIVER';       // 硬件驱动

// 生命周期事件类型
export type LifecycleEventType = 
  | 'PRODUCTION'    // 生产
  | 'INBOUND'       // 入库
  | 'OUTBOUND'      // 出库（销售）
  | 'REPAIR_IN'     // 送修
  | 'REPAIR_OUT'    // 修复出库
  | 'LOAN_OUT'      // 借出
  | 'LOAN_RETURN'   // 借出归还
  | 'RMA_IN'        // 退货入库
  | 'RMA_OUT'       // 换货出库
  | 'SCRAP';        // 报废

// 设备运行时信息（与 devices 表一对一关联）
export interface DeviceRuntimeInfo {
  id: number;
  device_id: number;
  software_version?: string;        // 当前软件版本
  firmware_version?: string;        // 当前固件版本
  operating_environment?: string;   // 当前运行环境描述
  last_updated: string;
}

// 设备版本变更历史
export interface DeviceVersionHistory {
  id: number;
  device_id: number;
  version_type: 'SOFTWARE' | 'FIRMWARE';
  old_version?: string;
  new_version?: string;
  change_reason?: string;
  operator?: string;
  changed_at: string;
}

// 设备扩展视图（聚合查询结果，非数据库表）
export interface DeviceExtendedView extends Device {
  // 运行时信息（来自 device_runtime_info 表）
  software_version?: string;
  firmware_version?: string;
  operating_environment?: string;
  
  // 生命周期日期（从 device_lifecycle_events 表查询获取）
  production_date?: string;         // 最早的 PRODUCTION 事件时间
  first_inbound_date?: string;      // 最早的 INBOUND 事件时间
  last_inbound_date?: string;       // 最近的 INBOUND 事件时间
  last_outbound_date?: string;      // 最近的 OUTBOUND 事件时间
}

// BOM 组件实例
export interface DeviceBomInstance {
  id: number;
  device_id: number;
  bom_item_id: number;
  material_id: number;
  material_name: string;
  batch_no?: string;
  supplier_id?: number;
  supplier_name?: string;
  install_date?: string;
  status: 'NORMAL' | 'REPLACED' | 'FAULTY';
  remarks?: string;
  created_at: string;
}

// 故障记录
export interface FaultRecord {
  id: number;
  device_id: number;
  device_sn: string;
  repair_ticket_id?: number;
  fault_category: FaultCategory;
  bom_instance_id?: number;
  bom_component_name?: string;
  software_name?: string;
  software_version?: string;
  symptom: string;
  root_cause?: string;
  solution?: string;
  result?: string;
  environment_desc?: string;
  reporter?: string;
  report_date?: string;
  resolved_date?: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
  created_at: string;
}

// 生命周期事件
export interface LifecycleEvent {
  id: number;
  device_id: number;
  device_sn: string;
  event_type: LifecycleEventType;
  event_time: string;
  operator?: string;
  document_no?: string;
  remarks?: string;
  created_at: string;
}

// 质量统计
export interface QualityStats {
  byCategory: Array<{ category: FaultCategory; count: number; percentage: number }>;
  byBomComponent: Array<{ component_name: string; count: number; fault_rate: number }>;
  byProductModel: Array<{ model_name: string; device_count: number; fault_count: number; fault_rate: number }>;
  bySoftwareVersion: Array<{ software_name: string; version: string; count: number }>;
  trend: Array<{ period: string; count: number }>;
}

// 年度报告
export interface AnnualReport {
  year: number;
  totalDevices: number;
  totalFaults: number;
  faultsByCategory: Array<{ category: FaultCategory; count: number; percentage: number }>;
  totalRepairCost: number;
  topFaultyProducts: Array<{ model_name: string; fault_count: number; fault_rate: number }>;
  topFaultyComponents: Array<{ component_name: string; fault_count: number }>;
  improvementSuggestions: Array<{ id: number; suggestion: string; status: string }>;
}
```

### 3. API 接口设计

#### 3.1 设备运行时信息 API

```typescript
// GET /api/devices/:id/runtime-info - 获取设备运行时信息
// Response: DeviceRuntimeInfo

// PATCH /api/devices/:id/runtime-info - 更新设备运行时信息
// Body: { software_version?, firmware_version?, operating_environment? }
// 注：更新版本时会自动记录版本变更历史

// GET /api/devices/:id/version-history - 获取设备版本变更历史
// Response: DeviceVersionHistory[]

// GET /api/devices/:id/extended-view - 获取设备扩展视图（聚合运行时信息和生命周期日期）
// Response: DeviceExtendedView
```

#### 3.2 BOM 实例 API

```typescript
// GET /api/devices/:id/bom-instances - 获取设备 BOM 组件实例列表
// Response: DeviceBomInstance[]

// POST /api/devices/:id/bom-instances - 创建 BOM 组件实例
// Body: Omit<DeviceBomInstance, 'id' | 'created_at'>

// PATCH /api/device-bom-instances/:id - 更新 BOM 组件实例
// Body: Partial<DeviceBomInstance>
```

#### 3.3 故障记录 API

```typescript
// GET /api/fault-records - 获取故障记录列表
// Query: { device_id?, device_sn?, fault_category?, start_date?, end_date?, product_model_id?, bom_component_id? }
// Response: { data: FaultRecord[], total: number }

// GET /api/fault-records/:id - 获取故障记录详情
// Response: FaultRecord

// POST /api/fault-records - 创建故障记录
// Body: Omit<FaultRecord, 'id' | 'created_at'>

// PATCH /api/fault-records/:id - 更新故障记录
// Body: Partial<FaultRecord>

// GET /api/devices/:sn/fault-history - 获取设备故障历史
// Response: FaultRecord[]
```

#### 3.4 生命周期事件 API

```typescript
// GET /api/devices/:id/lifecycle-events - 获取设备生命周期事件
// Response: LifecycleEvent[] (按时间倒序)

// POST /api/devices/:id/lifecycle-events - 创建生命周期事件
// Body: Omit<LifecycleEvent, 'id' | 'created_at'>
```

#### 3.5 质量统计 API

```typescript
// GET /api/quality-stats - 获取质量统计
// Query: { start_date?, end_date?, product_model_id? }
// Response: QualityStats

// GET /api/annual-report/:year - 获取年度报告
// Response: AnnualReport
```

## 数据模型

### 实体关系图

```mermaid
erDiagram
    devices ||--o| device_runtime_info : has
    devices ||--o{ device_version_history : has
    devices ||--o{ device_bom_instances : has
    devices ||--o{ fault_records : has
    devices ||--o{ device_lifecycle_events : has
    products ||--o{ devices : has
    repair_tickets ||--o{ fault_records : has
    device_bom_instances ||--o{ fault_records : related_to
    
    devices {
        int id PK
        string serial_number UK
        int product_model_id FK
        string status_id
        string location
    }
    
    device_runtime_info {
        int id PK
        int device_id FK UK
        string software_version
        string firmware_version
        string operating_environment
        string last_updated
    }
    
    device_version_history {
        int id PK
        int device_id FK
        string version_type
        string old_version
        string new_version
        string changed_at
    }
    
    device_bom_instances {
        int id PK
        int device_id FK
        int material_id
        string material_name
        string batch_no
        int supplier_id
        string supplier_name
        string status
    }
    
    fault_records {
        int id PK
        int device_id FK
        string device_sn
        int repair_ticket_id FK
        string fault_category
        int bom_instance_id FK
        string symptom
        string root_cause
        string solution
        string result
        string status
    }
    
    device_lifecycle_events {
        int id PK
        int device_id FK
        string device_sn
        string event_type
        string event_time
        string operator
        string document_no
    }
```

## 正确性属性

*正确性属性是一种应该在系统所有有效执行中保持为真的特征或行为——本质上是关于系统应该做什么的形式化陈述。属性作为人类可读规范和机器可验证正确性保证之间的桥梁。*

### Property 1: 设备固有属性与运行时信息分离

*For any* 设备，devices 表只存储设备固有属性（serial_number, product_model_id, status_id 等），不存储任何与时间/批次相关的信息。运行时可变信息（software_version, firmware_version, operating_environment）存储在 device_runtime_info 表中。

**Validates: Requirements 1.4, 1.5, 1.6**

### Property 2: 生命周期日期从事件表查询

*For any* 设备的生产日期、入库日期、出库日期，应通过查询 device_lifecycle_events 表获取：
- production_date = 该设备最早的 PRODUCTION 事件的 event_time
- inbound_date = 该设备最近的 INBOUND 事件的 event_time
- outbound_date = 该设备最近的 OUTBOUND 事件的 event_time

**Validates: Requirements 1.1, 1.2, 1.3, 1.7, 1.8**

### Property 3: BOM 组件实例完整性

*For any* 设备 BOM 组件实例，应包含 batch_no（批次号）和 supplier_name（供应商名称）字段，且当设备关联产品型号有 BOM 清单时，应能获取到对应的 BOM 组件实例列表。

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 4: 故障记录分类验证

*For any* 故障记录：
- 当 fault_category 为 'HARDWARE' 时，bom_instance_id 或 bom_component_name 不能为空
- 当 fault_category 为 'SOFTWARE' 时，software_version 不能为空
- 当 fault_category 为 'DRIVER' 时，software_name 和 software_version 不能为空

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

### Property 5: 故障记录字段完整性

*For any* 故障记录对象，应包含 symptom（故障现象）、root_cause（根因分析）、solution（解决方案）、result（处理结果）字段，且 symptom 为必填字段。

**Validates: Requirements 3.5, 3.6, 3.7, 3.8**

### Property 6: 生命周期事件类型完整性

*For any* 生命周期事件，event_type 应为以下值之一：PRODUCTION, INBOUND, OUTBOUND, REPAIR_IN, REPAIR_OUT, LOAN_OUT, LOAN_RETURN, RMA_IN, RMA_OUT, SCRAP。

**Validates: Requirements 4.1**

### Property 7: 生命周期事件字段完整性

*For any* 生命周期事件对象，应包含 event_time（事件时间）、operator（操作人）、document_no（关联单据号）、remarks（事件备注）字段，且 event_time 为必填字段。

**Validates: Requirements 4.2, 4.3, 4.4, 4.5**

### Property 8: 生命周期事件时间排序

*For any* 设备的生命周期事件列表，返回的事件应按 event_time 倒序排列（最新的事件在前）。

**Validates: Requirements 4.6**

### Property 9: 质量统计正确性

*For any* 质量统计查询：
- 按故障分类的统计总数应等于查询范围内的故障记录总数
- 按 BOM 组件的故障统计应只包含 fault_category 为 'HARDWARE' 的记录
- 按软件版本的故障统计应只包含 fault_category 为 'SOFTWARE' 或 'DRIVER' 的记录

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5**

### Property 10: 年度报告数据完整性

*For any* 年度报告，应包含：totalDevices（年度设备总量）、totalFaults（年度故障总量）、faultsByCategory（故障分类占比）、totalRepairCost（维修成本）、topFaultyProducts（Top 10 故障产品）、topFaultyComponents（Top 10 故障组件）。

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5, 7.6**

### Property 11: 故障记录与维修工单关联

*For any* 故障记录，repair_ticket_id 可以为空（独立创建）或关联到有效的维修工单；当关联维修工单时，应能通过维修工单查询到关联的故障记录。

**Validates: Requirements 8.1, 8.2, 8.4**

### Property 12: 设备故障历史查询

*For any* 设备，通过 device_sn 查询故障历史时，应返回该设备的所有故障记录，且记录数量应等于该设备在 fault_records 表中的记录数。

**Validates: Requirements 8.5, 9.2**

### Property 13: 故障记录序列化 Round-Trip

*For any* 有效的故障记录对象，序列化为 JSON 后再反序列化应产生等价的对象（所有字段值相等）。

**Validates: Requirements 9.4**

### Property 14: 故障记录筛选正确性

*For any* 故障记录筛选查询：
- 按 fault_category 筛选时，返回的所有记录的 fault_category 应等于筛选值
- 按时间范围筛选时，返回的所有记录的 report_date 应在指定范围内
- 按 product_model_id 筛选时，返回的所有记录关联的设备应属于该产品型号

**Validates: Requirements 9.3**

### Property 15: BOM 组件故障查询

*For any* BOM 组件 ID，通过该 ID 查询故障记录时，应返回所有 bom_instance_id 等于该 ID 的故障记录。

**Validates: Requirements 2.5, 9.5**

## 错误处理

### 验证错误

| 错误场景 | 错误码 | 错误信息 |
|---------|--------|---------|
| 硬件故障未关联 BOM 组件 | 400 | 硬件故障必须关联 BOM 组件 |
| 软件故障未填写版本号 | 400 | 软件故障必须填写软件版本号 |
| 驱动故障未填写驱动信息 | 400 | 驱动故障必须填写驱动名称和版本 |
| 故障现象为空 | 400 | 故障现象不能为空 |
| 无效的故障分类 | 400 | 无效的故障分类: {category} |
| 无效的事件类型 | 400 | 无效的生命周期事件类型: {type} |
| 设备不存在 | 404 | 设备不存在: {sn} |
| BOM 组件实例不存在 | 404 | BOM 组件实例不存在: {id} |

### 业务错误

| 错误场景 | 错误码 | 错误信息 |
|---------|--------|---------|
| 重复创建生命周期事件 | 409 | 该设备已存在相同类型的事件 |
| 关联的维修工单不存在 | 404 | 维修工单不存在: {id} |

## 测试策略

### 单元测试

1. **类型验证测试**
   - 测试 FaultCategory 枚举值完整性
   - 测试 LifecycleEventType 枚举值完整性
   - 测试数据模型字段验证

2. **业务逻辑测试**
   - 测试故障分类条件验证逻辑
   - 测试入库/出库日期自动设置逻辑
   - 测试质量统计计算逻辑

3. **边界条件测试**
   - 空值处理
   - 日期格式验证
   - 数值范围验证

### 属性测试

使用 Vitest + fast-check 进行属性测试，每个属性测试至少运行 100 次迭代。

1. **Property 1-2**: 设备扩展字段和日期自动记录
2. **Property 3**: BOM 组件实例完整性
3. **Property 4-5**: 故障记录分类和字段验证
4. **Property 6-8**: 生命周期事件验证
5. **Property 9-10**: 质量统计和年度报告
6. **Property 11-12**: 故障记录关联和查询
7. **Property 13**: 序列化 Round-Trip
8. **Property 14-15**: 筛选和查询正确性

### 集成测试

1. **API 集成测试**
   - 故障记录 CRUD 操作
   - 生命周期事件创建和查询
   - 质量统计 API 响应验证

2. **数据库集成测试**
   - 外键约束验证
   - 索引性能验证
   - 事务一致性验证
