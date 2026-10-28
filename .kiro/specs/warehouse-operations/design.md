# 设计文档

## 概述

本规格在 hyems 现有“库存单据 → 单据行 → 序列号明细”结构上扩展，不另起一套库存账：

- **账的来源不变**：序列号物料的库存仍由 `devices` 表的状态与所在仓库决定；新增的数量物料用 `stock_balances` 记余额。两者的每一次变化都有库存单据与库存流水。
- **仓库从文本变为主数据**：`devices`、库存单据、流水增加 `warehouse_id`，原 `location` / `warehouse` 文本列保留并同步写入，兼容现有页面与测试。
- **待检、不合格、在途都是仓库**：用“仓库是否计入可用”表达设备能不能用，不新增设备状态，现有出库、借出的“设备必须在库”校验继续有效，再加一条“所在仓库计入可用”。
- **确认环节复用 S2 的规则**：报废、让步接收、盘点差异用同一个小引擎（`backend/confirm/`），处理人解析、自动通过、代理、转交、超时转交、管理员干预、事件全部复用 `shared/domain/contractFlow.ts` 与 `workCalendar.ts`。
- **盘点不冻结**：以“扫码 / 录入时刻的账面”比较，盘点期间的正常出入库不会变成差异。

代码组织：`backend/warehouse/`（仓库、库存查询、验收、预留、调拨、领用、报废）、`backend/stocktake/`（盘点）、`backend/confirm/`（确认环节）；纯函数在 `shared/domain/inventory.ts`、`shared/domain/stocktake.ts`。

## 架构

```mermaid
graph TB
    subgraph PC["电脑端"]
        WH["仓库与库位"]
        INV["库存查看"]
        OPS["验收 / 预留 / 调拨 / 领用 / 报废"]
        ST["盘点单、差异处理、报告"]
    end
    subgraph MB["手机端（S4 新增页面）"]
        MST["扫码盘点"]
        MTR["调拨签收"]
        MIS["维修领用 / 旧件交回"]
        MIN["到货验收"]
    end
    subgraph BE["backend"]
        W["warehouse/"]
        S["stocktake/"]
        C["confirm/（确认环节）"]
        SD["已有：入库 / 出库 / 借出 / 退货 / 维修"]
    end
    subgraph Ledger["库存账"]
        DEV["devices（序列号）"]
        BAL["stock_balances（数量）"]
        DOC["stock_documents / lines / line_items"]
        MOV["stock_movements"]
    end
    PC --> W
    PC --> S
    MB --> W
    MB --> S
    W --> Ledger
    S --> Ledger
    SD --> Ledger
    W --> C
    S --> C
    C -->|domain_events| N["S4 提醒"]
```

**写库存的唯一入口**：`backend/warehouse/ledger.ts` 的 `postStockDocument(doc)`。它在一个短事务内：写单据与明细、增减 `stock_balances` 或改设备所在仓库 / 状态、写流水、校验不变量（数量余额不为负、序列号设备不在两个仓库）。现有入库、出库、借出、退货、维修接口逐步改为调用它（任务 3.3），改造前后返回结果一致。

## 组件和接口

### 新增数据库表

```sql
CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    type TEXT NOT NULL,                     -- HQ 总仓 / SITE_SPARE 现场备件仓 / INSPECTION 待检区 / NONCONFORMING 不合格区 / REPAIR 维修区 / IN_TRANSIT 在途
    counts_available INTEGER NOT NULL,      -- HQ、SITE_SPARE 为 1，其余为 0
    terminal_customer_id INTEGER,           -- SITE_SPARE 必填
    address TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS warehouse_managers (
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (warehouse_id, user_id)
);
CREATE TABLE IF NOT EXISTS warehouse_bins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    code TEXT NOT NULL, remark TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE',
    UNIQUE (warehouse_id, code)
);

-- 数量物料余额（bin_id 为 0 表示不分库位）
CREATE TABLE IF NOT EXISTS stock_balances (
    product_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
    quantity REAL NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    PRIMARY KEY (product_id, warehouse_id, bin_id)
);

CREATE TABLE IF NOT EXISTS stock_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL, contract_line_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    serial_number TEXT,                     -- 序列号物料
    quantity REAL NOT NULL,                 -- 序列号物料恒为 1
    warehouse_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE / CONSUMED / RELEASED
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL,
    closed_at TEXT, release_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_reservations_active ON stock_reservations(status, product_id, warehouse_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_reservation_sn ON stock_reservations(serial_number) WHERE status = 'ACTIVE' AND serial_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS inspection_lines (       -- 到货验收
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    arrival_doc_id INTEGER NOT NULL,                -- 进待检区的入库单
    contract_id INTEGER NOT NULL, contract_line_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
    result TEXT,                                    -- PASS / FAIL / CONCESSION（让步接收）
    checks_json TEXT,                               -- 开箱检查项结果
    reason TEXT, target_warehouse_id INTEGER, target_bin_id INTEGER,
    inspector_id INTEGER, inspected_at TEXT,
    disposal TEXT,                                  -- 不合格：RETURN_SUPPLIER / CONCESSION
    disposal_doc_id INTEGER
);

CREATE TABLE IF NOT EXISTS transfer_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transfer_no TEXT NOT NULL UNIQUE,               -- DB-YYYYMMDD-NN
    from_warehouse_id INTEGER NOT NULL, to_warehouse_id INTEGER NOT NULL,
    reason TEXT NOT NULL, eta TEXT,
    status TEXT NOT NULL,                           -- DRAFT / IN_TRANSIT / PARTIAL / RECEIVED / REJECTED / CANCELLED
    receiver_id INTEGER,                            -- 实际签收人
    out_doc_id INTEGER, created_by INTEGER NOT NULL, created_at TEXT NOT NULL,
    sent_at TEXT, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS transfer_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transfer_id INTEGER NOT NULL REFERENCES transfer_orders(id),
    product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
    received_quantity REAL NOT NULL DEFAULT 0, rejected_quantity REAL NOT NULL DEFAULT 0,
    diff_reason TEXT
);

CREATE TABLE IF NOT EXISTS material_issues (       -- 领用
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_no TEXT NOT NULL UNIQUE,                  -- LY-YYYYMMDD-NN
    warehouse_id INTEGER NOT NULL,
    purpose TEXT NOT NULL,                          -- REPAIR / OTHER
    repair_ticket_id INTEGER, purpose_text TEXT,
    status TEXT NOT NULL,                           -- ISSUED / PARTIAL_RETURNED / RETURNED / REVERSED
    out_doc_id INTEGER, created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS material_issue_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES material_issues(id),
    product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
    returned_quantity REAL NOT NULL DEFAULT 0,
    old_part_sn TEXT,
    old_part_disposal TEXT NOT NULL DEFAULT 'NONE', -- NONE / REPAIR / SCRAP / RETURN_SUPPLIER
    old_part_received_at TEXT, old_part_doc_id INTEGER
);

CREATE TABLE IF NOT EXISTS scrap_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scrap_no TEXT NOT NULL UNIQUE,                  -- BF-YYYYMMDD-NN
    reason_code TEXT NOT NULL, opinion TEXT NOT NULL, data_cleared INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'MANUAL',          -- MANUAL / STOCKTAKE / ASSET_CHECK / RMA
    source_ref TEXT,
    status TEXT NOT NULL,                           -- DRAFT / CONFIRMING / APPROVED / DONE / RETURNED / REJECTED / WITHDRAWN / CANCELLED
    out_doc_id INTEGER, disposal_mode TEXT, disposal_date TEXT,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scrap_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scrap_id INTEGER NOT NULL REFERENCES scrap_orders(id),
    product_id INTEGER NOT NULL, serial_number TEXT, quantity REAL NOT NULL,
    warehouse_id INTEGER NOT NULL, amount REAL                 -- 账面金额（按金额权限显示）
);

-- 盘点
CREATE TABLE IF NOT EXISTS stocktake_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, kind TEXT NOT NULL, scope_json TEXT NOT NULL,
    period TEXT NOT NULL,                           -- MONTHLY / QUARTERLY / YEARLY
    day_of_period INTEGER NOT NULL DEFAULT 1,
    counter_ids TEXT NOT NULL, reviewer_id INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, last_generated_at TEXT
);
CREATE TABLE IF NOT EXISTS stocktakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stocktake_no TEXT NOT NULL UNIQUE,              -- PD-YYYYMM-NN
    kind TEXT NOT NULL,                             -- FULL / CYCLE / SPOT
    scope_json TEXT NOT NULL,                       -- { warehouse_ids, bin_ids?, product_ids? }
    status TEXT NOT NULL,                           -- DRAFT / COUNTING / REVIEWING / CONFIRMING / DONE / VOID
    planned_date TEXT NOT NULL,
    reviewer_id INTEGER NOT NULL,
    schedule_id INTEGER,
    snapshot_at TEXT, submitted_at TEXT, finished_at TEXT,
    void_reason TEXT,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stocktake_assignments (
    stocktake_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    bin_ids TEXT,                                   -- 空 = 全部范围
    submitted_at TEXT,
    PRIMARY KEY (stocktake_id, user_id)
);
CREATE TABLE IF NOT EXISTS stocktake_snapshot (
    stocktake_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
    serial_number TEXT,                             -- 序列号物料一台一行
    book_quantity REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshot ON stocktake_snapshot(stocktake_id, serial_number);
CREATE TABLE IF NOT EXISTS stocktake_scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stocktake_id INTEGER NOT NULL,
    client_scan_id TEXT NOT NULL UNIQUE,            -- 手机生成，离线重传去重
    user_id INTEGER NOT NULL,
    scanned_at TEXT NOT NULL, uploaded_at TEXT NOT NULL,
    warehouse_id INTEGER NOT NULL, bin_id INTEGER NOT NULL DEFAULT 0,
    product_id INTEGER, serial_number TEXT, quantity REAL,
    raw_text TEXT, photo_attachment_id INTEGER,
    superseded INTEGER NOT NULL DEFAULT 0           -- 数量物料重录时旧记录作废
);
CREATE TABLE IF NOT EXISTS stocktake_diffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stocktake_id INTEGER NOT NULL,
    diff_type TEXT NOT NULL,                        -- LOSS / GAIN / LOCATION / STATUS / QTY
    product_id INTEGER, serial_number TEXT,
    book_quantity REAL, count_quantity REAL,
    book_warehouse_id INTEGER, book_bin_id INTEGER, found_warehouse_id INTEGER, found_bin_id INTEGER,
    reason_code TEXT, action TEXT,                  -- ADD_DOC / ADJUST / FIX_LOCATION / SCRAP
    note TEXT, amount REAL,
    auto_resolved INTEGER NOT NULL DEFAULT 0, resolved_by_doc TEXT,
    recount_requested INTEGER NOT NULL DEFAULT 0
);

-- 在用设备年度核对
CREATE TABLE IF NOT EXISTS asset_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    year INTEGER NOT NULL, terminal_customer_id INTEGER, device_id INTEGER NOT NULL,
    reason TEXT NOT NULL,                           -- NOT_SEEN / LOCATION_MISMATCH
    handler_id INTEGER,
    status TEXT NOT NULL DEFAULT 'PENDING',         -- PENDING / FOUND / LOCATION_FIXED / LOST / WITHDRAWN
    result_note TEXT, result_at TEXT,
    UNIQUE (year, device_id)
);

-- 确认环节（报废、让步接收、盘点差异）
CREATE TABLE IF NOT EXISTS confirm_flow_configs (
    biz_type TEXT PRIMARY KEY,                      -- SCRAP / CONCESSION / STOCKTAKE
    steps_json TEXT NOT NULL,                       -- 同 S2 环节结构的子集：name、handler_type、handler_user_ids、time_limit、time_unit、overdue_action、forward_*、min_amount
    updated_by INTEGER, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS confirm_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL, round_no INTEGER NOT NULL DEFAULT 1,
    step_seq INTEGER NOT NULL, step_name TEXT NOT NULL,
    handler_id INTEGER NOT NULL, principal_id INTEGER,
    status TEXT NOT NULL,                           -- PENDING / DONE / RETURNED / REJECTED / TRANSFERRED / AUTO_PASSED / SKIPPED / CANCELLED
    arrived_at TEXT NOT NULL, warn_at TEXT, due_at TEXT, done_at TEXT, comment TEXT,
    warned_at TEXT, overdue_notified_at TEXT, forwarded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_confirm_tasks ON confirm_tasks(handler_id, status);
CREATE TABLE IF NOT EXISTS confirm_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL, task_id INTEGER,
    action TEXT NOT NULL, operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',
    comment TEXT, created_at TEXT NOT NULL
);
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `products` | `track_mode TEXT DEFAULT 'SERIAL'`、`unit TEXT`、`safety_qty REAL`、`max_qty REAL` | 成品强制 `SERIAL` |
| `devices` | `warehouse_id INTEGER`、`bin_id INTEGER`、`inbound_at TEXT`、`last_seen_at TEXT`、`source TEXT DEFAULT 'PURCHASE'` | `location` 文本继续同步写仓库名；`last_seen_at` 由 S6 扫码更新 |
| `stock_documents` | `warehouse_id INTEGER`、`to_warehouse_id INTEGER`、`ref_type TEXT`、`ref_id INTEGER` | `ref_*` 指向调拨、领用、报废、盘点等来源单 |
| `stock_document_lines` | `warehouse_id INTEGER`、`bin_id INTEGER`、`to_warehouse_id INTEGER`、`to_bin_id INTEGER` | |
| `stock_movements` | `warehouse_id INTEGER`、`bin_id INTEGER` | |
| `purchase_contract_lines`、`sales_contract_lines` | 无 | 数量物料的入库 / 出库仍累加 `delivered_quantity` / `shipped_quantity` |

`STOCK_MOVEMENT_TYPE` 枚举追加：`ARRIVAL_IN` 到货待检、`INSPECT_PASS` 验收合格、`INSPECT_FAIL` 验收不合格、`RETURN_SUPPLIER` 退回供应商、`CONCESSION_IN` 让步接收、`TRANSFER_OUT` 调拨发出、`TRANSFER_IN` 调拨签收、`TRANSFER_REJECT` 调拨拒收、`ISSUE_OUT` 领用、`ISSUE_RETURN` 退料、`OLD_PART_IN` 旧件入库、`STOCKTAKE_GAIN` 盘盈、`STOCKTAKE_LOSS` 盘亏、`LOCATION_ADJUST` 位置调整。`SCRAP_OUT` 已有。

### 初始化

系统首次启动时，`initSchema` 之后执行 `seedWarehouses()`（幂等）：预置默认总仓 `WH-001`、在途 `WH-TRANSIT`、待检区 `WH-INSPECT`、不合格区 `WH-NG`、维修区 `WH-REPAIR`；产品 `track_mode` 默认 `SERIAL`。现有入库、出库接口未传仓库时使用默认总仓。

### 库存规则（`shared/domain/inventory.ts`）

```typescript
export function availableQuantity(onHand: number, reserved: number, countsAvailable: boolean): number;   // countsAvailable ? onHand - reserved : 0
export function validateReservation(input: { lineRemaining: number; available: number; alreadyReserved: number; qty: number }): RuleViolation[];
export function pickReservationSerials(candidates: Array<{ serial_number: string; inbound_at: string }>, n: number): string[];   // 入库先后
export function validateTransferReceive(line: { quantity: number; received: number; rejected: number }, receive: number, reject: number, reason?: string): RuleViolation[];
export function validateIssueReturn(line: { quantity: number; returned: number }, qty: number): RuleViolation[];
export function assertDeviceUsable(device: { status_id: string; warehouse_counts_available: boolean; reserved_for?: number | null }, forContractId?: number): RuleViolation[];
```

现有出库、借出、维修领用的设备校验在“`status_id = STOCK`”之外增加 `assertDeviceUsable`：所在仓库计入可用、未被其他合同预留。

### 到货验收

开关开启时，`POST /api/purchase-contracts/:id/inbound`：

- 目标仓库强制为待检区；合同明细 `delivered_quantity` 照常增加（入库数量含待检）；同时为每台 / 每批生成 `inspection_lines`。
- 验收 `POST /api/inspections/:arrivalDocId/results`：合格 → `INSPECT_PASS` 调整单移入目标仓库；不合格 → `INSPECT_FAIL` 移入不合格区。
- 不合格处理：`RETURN_SUPPLIER` 出库单（`delivered_quantity` 减少）；`CONCESSION` 走确认环节，同意后 `CONCESSION_IN` 移入目标仓库。
- S2 `INBOUND_ALL` 的判定改为：`delivered_quantity − 仍在待检区或不合格区的数量 ≥ 计划数量`（`backend/flow/facts.ts` 读取开关）。

### 预留

- `POST /api/sales-contracts/:id/reservations`：`{ line_id, serial_numbers? , quantity?, warehouse_id }`；不传序列号时按 `pickReservationSerials` 自动选。
- 销售出库：出库的设备若预留给本合同 → 预留 `CONSUMED`；若未预留 → 自动释放本合同该明细上等量的其他预留；若预留给其他合同 → 拒绝。
- S2 合同终止、作废、变更生效回调中调用 `releaseExcessReservations(contractId)`。
- S2 新增自动条件 `RESERVED_ALL`：所有非服务类明细 `已出库 + 有效预留 ≥ 数量`。

### 盘点差异算法（`shared/domain/stocktake.ts`）

```typescript
export function computeDiffs(input: {
  scope: Scope; snapshotAt: string;
  snapshot: SnapshotRow[];                          // 开始时账面
  scans: ScanRow[];                                 // 去重后的有效扫码
  movements: MovementRow[];                         // snapshotAt 之后、提交之前范围内的库存流水
  devicesNow: Map<string, DeviceBook>;              // 未在快照中的序列号的当前账面
}): DiffRow[];
```

**序列号物料**：

| 情况 | 判定 |
|---|---|
| 快照中有，被扫到，库位一致 | 无差异 |
| 快照中有，被扫到，库位不同 | `LOCATION` |
| 快照中有，没扫到，期间有流水移出范围 | 无差异（自动消除，记录单据号） |
| 快照中有，没扫到，期间无流水 | `LOSS` |
| 快照中没有，被扫到，期间有流水移入范围 | 无差异 |
| 快照中没有，被扫到，系统有此设备但在其他仓库 / 非在库 | `LOCATION` / `STATUS` |
| 快照中没有，被扫到，系统无此序列号 | `GAIN`（未知序列号） |

**数量物料**：每个“产品 + 仓库 + 库位”取最后一次有效录入；`账面 = 快照数量 + 快照后至录入时刻的净流水`；`差异 = 实盘 − 账面`，不为 0 即 `QTY`。提交前范围内每个有账面的“产品 + 库位”都必须录入（可录 0），否则列入“未盘清单”提示。

**“补录单据”自动消除**：差异处理方式为 `ADD_DOC` 时，盘点单进入确认环节前重新运行 `computeDiffs`（期间流水范围延长到当前时刻），补录了单据的差异自动标记 `auto_resolved`。

### 盘点状态与逆向

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> COUNTING: 开始（记快照）
    DRAFT --> VOID: 作废
    COUNTING --> REVIEWING: 全部盘点人提交
    COUNTING --> VOID: 作废（原因必填）
    REVIEWING --> COUNTING: 复核退回重盘（指定库位 / 物料）
    REVIEWING --> DONE: 无需调整的差异 / 无差异，复核确认
    REVIEWING --> CONFIRMING: 存在调整库存或报损
    CONFIRMING --> REVIEWING: 确认环节退回
    CONFIRMING --> DONE: 确认通过 → 生成调整单
    REVIEWING --> VOID: 作废
    CONFIRMING --> VOID: 不同意后作废
    DONE --> [*]
```

调整单生效后，如需撤回，对调整单执行 S3 冲红（`POST /api/stock-documents/:id/reverse`），盘点单状态不回退，报告中标注“调整已部分冲红”。

**不卡壳**：盘点人迟迟不提交 → 计划日后 1 个工作日提醒，库管负责人可代为提交（未盘清单作为差异处理）；复核人不在 → 转交或代理；确认环节同 S2 规则。

### 确认环节引擎（`backend/confirm/`）

```typescript
export function startConfirm(bizType: 'SCRAP' | 'CONCESSION' | 'STOCKTAKE', bizId: number, submitter: CurrentUser, ctx: { amount?: number; warehouse_id?: number }): void;
export function actConfirm(taskId: number, user: CurrentUser, action: 'APPROVE' | 'RETURN' | 'REJECT' | 'TRANSFER', input: { comment?: string; to_user_id?: number }): void;
```

- 环节结构为 S2 `FlowStepConfig` 的子集（只有审批类型），另加 `min_amount`：业务金额小于该值时环节自动跳过（用于“差异金额达到 X 才需要财务”）。
- 处理人类型增加 `WAREHOUSE_MANAGER`（单据所在仓库负责人）。
- 复用 S2：`resolveStepHandlers`、自动通过规则、`computeDue`、调度中的预警 / 超时 / 超时转交、管理员干预接口（`flow.intervene`）、`assertNotDeadlocked`。
- 默认配置：报废 = 运维负责人鉴定 → 部门负责人审批；让步接收 = 部门负责人；盘点差异 = 部门负责人 →（差异金额 ≥ 1 万元）财务。

### API 接口设计

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET / POST / PUT | `/api/warehouses`、`/api/warehouses/:id` | `stock.view` / `warehouse.manage` | 含负责人、库位 |
| POST | `/api/warehouses/:id/bins`、GET `/api/warehouses/:id/bin-labels` | `warehouse.manage` | 库位与库位码打印 |
| GET | `/api/stock/summary?product_id=&warehouse_id=` | `stock.view` | 需求 3.1 |
| GET | `/api/stock/serials?product_id=&warehouse_id=` | `stock.view` | 需求 3.2 |
| PUT | `/api/products/:id/stock-settings` | `product.edit` | 管理方式、单位、安全 / 最高库存 |
| GET / PUT | `/api/system-settings/arrival-inspection` | 登录 / `warehouse.manage` | |
| GET | `/api/inspections?status=PENDING` | `stock.inbound` | 待检清单 |
| POST | `/api/inspections/:arrivalDocId/results` | `stock.inbound` | 逐台 / 按数量给结论 |
| POST | `/api/inspections/:lineId/return-supplier`、`/concession` | `stock.inbound` | 不合格处理 |
| GET / POST | `/api/sales-contracts/:id/reservations` | 合同负责人 / `stock.outbound` | |
| POST | `/api/reservations/:id/release` | 同上 | `{ reason }` |
| POST | `/api/transfers`、`/api/transfers/:id/send`、`/cancel` | `stock.transfer` | |
| POST | `/api/transfers/:id/receive` | 目标仓库负责人 / 被转交人 / 库管负责人代签 | `{ lines: [{ id, received, rejected, reason }], proxy_reason? }` |
| POST | `/api/transfers/:id/reassign-receiver` | 目标仓库负责人 | 转交签收 |
| POST | `/api/material-issues` | `stock.issue` | 维修领用需 `repair_ticket_id` |
| POST | `/api/material-issues/:id/return` | 领用人 | 退料 |
| POST | `/api/material-issues/:id/old-parts` | 领用人 / 库管 | 旧件交回入维修区 |
| POST | `/api/scrap-orders`、`/:id/submit`、`/:id/withdraw`、`/:id/cancel`、`/:id/disposal` | `stock.scrap` | |
| GET / PUT | `/api/confirm-configs/:bizType` | `flow.config.manage` | |
| GET | `/api/confirm-tasks?box=pending\|done` | 登录 | 并入 S4 首页待办 |
| POST | `/api/confirm-tasks/:id/approve \| return \| reject \| transfer` | 处理人 | |
| GET / POST / PUT | `/api/stocktake-schedules` | `stock.stocktake.manage` | |
| POST | `/api/stocktakes`、`/:id/start`、`/:id/void` | `stock.stocktake.manage` | |
| POST | `/api/stocktakes/:id/scans` | 盘点人 | 批量：`[{ client_scan_id, scanned_at, warehouse_id, bin_id, raw_text, serial_number?, product_id?, quantity?, photo_attachment_id? }]`；按 `client_scan_id` 去重 |
| GET | `/api/stocktakes/:id/progress?user_id=` | 盘点人 / 复核人 | 已盘、未盘清单、当前差异 |
| POST | `/api/stocktakes/:id/submit` | 盘点人；库管负责人可代提交 | |
| GET | `/api/stocktakes/:id/diffs` | 复核人 / 确认人 | |
| PUT | `/api/stocktakes/:id/diffs/:diffId` | 复核人 | 原因、处理方式、备注 |
| POST | `/api/stocktakes/:id/recount` | 复核人 | `{ bin_ids?, product_ids? }` 退回重盘 |
| POST | `/api/stocktakes/:id/review-confirm` | 复核人 | 进入确认环节或直接完成 |
| GET | `/api/stocktakes/:id/report` | 相关人员 | 导出 Excel |
| GET | `/api/asset-checks?year=` | `device.view` | 年度核对清单 |
| POST | `/api/asset-checks/:id/result` | 处理人 | `{ status, note, location_id? }` |

新增权限点（追加到 S1）：`warehouse.manage`、`stock.transfer`、`stock.issue`、`stock.scrap`、`stock.stocktake.manage`。默认：库管全部；运维工程师 `stock.issue`；部门负责人全部。

### 手机端页面（追加到 S4 路由）

| 路由 | 页面 |
|---|---|
| `#/stocktake`、`#/stocktake/:id` | 我的盘点任务；扫码盘点（当前库位、已盘 / 未盘、差异提示、离线队列） |
| `#/transfer/receive/:id` | 调拨签收（扫码逐台确认、差异说明） |
| `#/issue/new?repair=` | 维修领用（默认现场备件仓）、旧件登记 |
| `#/inspection` | 到货验收（逐台开箱检查、拍照） |
| `#/confirm/:id` | 确认环节处理 |

离线扫码队列存 `localStorage`（键：用户 + 盘点单），每条带 `client_scan_id`（UUID）与 `scanned_at`，联网后每 20 条一批上传。

## 数据模型

```typescript
// types.ts 追加
export type WarehouseType = 'HQ' | 'SITE_SPARE' | 'INSPECTION' | 'NONCONFORMING' | 'REPAIR' | 'IN_TRANSIT';
export interface Warehouse { id: number; code: string; name: string; type: WarehouseType; counts_available: boolean; terminal_customer_id?: number | null; manager_ids: number[]; status: string; }
export interface StockSummaryRow {
  product_id: number; model_name: string; track_mode: 'SERIAL' | 'QUANTITY'; warehouse_id: number; warehouse_name: string;
  on_hand: number; reserved: number; available: number; inspecting: number; nonconforming: number; in_transit: number; purchase_on_way: number;
  safety_qty?: number | null; below_safety: boolean; amount?: number | null;
}
export type StocktakeDiffType = 'LOSS' | 'GAIN' | 'LOCATION' | 'STATUS' | 'QTY';
export interface StocktakeProgress { counted: number; uncounted: number; diffs: number; pending_upload?: number; uncounted_list: Array<{ product_name: string; serial_number?: string | null; bin_code?: string | null; book_quantity: number }>; }
```

## 正确性属性

### Property 1: 盘点期间业务不产生假差异
*对任意* 快照、盘点期间的出入库序列与“如实扫码”的扫码序列，`computeDiffs` 不产生任何差异。
**Validates: Requirements 9.3, 9.4**

### Property 2: 真实差异被识别
*对任意* 在上述序列上注入的丢失、多出、错位，`computeDiffs` 恰好识别出注入的每一条，类型正确。
**Validates: Requirements 10.3, 10.4, 11.1**

### Property 3: 扫码幂等
*对任意* 重复上传的扫码批次（相同 `client_scan_id`），计数结果与只上传一次相同。
**Validates: Requirements 10.2, 10.6, 10.7**

### Property 4: 可用与预留
*对任意* 库存与预留组合，可用 = 计入可用仓库的在库 − 有效预留 ≥ 0；单个序列号同时最多一条有效预留；预留数量不超过明细未出库数量。
**Validates: Requirements 3.1, 5.2, 5.3**

### Property 5: 调拨守恒
*对任意* 调拨的发出、部分签收、拒收序列，每行 `签收 + 拒收 ≤ 发出`；结束时源仓库 + 在途 + 目标仓库的合计等于发出前源仓库数量。
**Validates: Requirements 6.2, 6.3, 6.4**

### Property 6: 数量余额不为负、序列号唯一位置
*对任意* 单据序列，`postStockDocument` 之后所有 `stock_balances.quantity ≥ 0`，每个在库序列号恰好属于一个仓库。
**Validates: Requirements 2.3, 7.2, 12.1**

### Property 7: 调整可撤回
*对任意* 盘点调整单，冲红后受影响的设备位置、状态与数量余额恢复到调整前。
**Validates: Requirements 12.3**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 设备在待检 / 不合格 / 在途 / 维修区 | 409 | 设备在{仓库}，暂不可用 |
| 设备已被其他合同预留 | 409 | 设备已预留给合同 {编号} |
| 预留超出 | 400 | 最多还能预留 {n}（未出库 {a}，可用 {b}） |
| 数量物料库存不足 | 409 | {产品}在{仓库}只剩 {n} |
| 改有库存产品的管理方式 | 409 | 已有库存或单据，不能修改管理方式 |
| 签收超过发出 | 400 | 签收与拒收合计不能超过发出数量 |
| 拒收、代签、差异未填原因 | 400 | 请填写原因 |
| 盘点提交时有未盘 | 200 + 提示 | 还有 {n} 项未盘，确认提交将计为差异 |
| 复核人与盘点人相同 | 400 | 复核人不能是盘点人 |
| 盘点单非可作废状态 | 409 | 盘点已确认，请对调整单冲红 |

## 测试策略

- **属性测试**：Property 1～7 针对 `stocktake.ts`、`inventory.ts`、`ledger.ts`；生成器覆盖盘点期间出库、入库、调拨、领用交错，以及离线重复上传。
- **API 集成测试**（`tests/warehouse.api.test.ts`、`tests/stocktake.api.test.ts`）：初始化预置仓库；开关开启的到货验收、不合格退回、让步接收；预留与出库联动、合同终止释放；调拨发出、部分签收、拒收、代签；维修领用、退料、旧件；报废确认环节（退回、撤回、超时转交）；盘点全流程（多人扫码、离线补传、退回重盘、补录单据自动消除、确认生成调整单、调整单冲红）；年度资产核对生成。
- **回归**：现有入库、出库、借出、退货、维修测试在“到货需验收”关闭时全部通过；开启后再跑一遍入库相关用例。
