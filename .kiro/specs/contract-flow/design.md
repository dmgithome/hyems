# 设计文档

## 概述

合同流程是一个**顺序执行、配置极简**的流程引擎：每种合同一条环节清单，环节按顺序走，没有条件分支、没有并行、没有多模板匹配。复杂度全部放在“出了状况怎么办”上：每一种卡住的情形都有对应的自动处理或人工出口。

代码组织：

- `shared/domain/workCalendar.ts`：工作日历与时限计算（纯函数）。
- `shared/domain/contractFlow.ts`：配置校验、处理人解析、推进、自动通过、续审判断、自动条件求值、卡住判定、进度、门禁（纯函数，前后端与测试共用）。
- `backend/flow/`：`engine.ts`（状态变化与事务）、`facts.ts`（读合同执行事实）、`scheduler.ts`（定时）、`routes.ts`（接口），以 `registerFlowRoutes(app, db)` 挂到 `server.ts`，不再加长单文件。

## 架构

```mermaid
graph TB
    subgraph FE["前端"]
        Cfg["FlowConfigPage<br/>采购 / 销售两条流程"]
        Track["ContractTrackingPage<br/>跟踪列表 / 待我处理 / 卡点看板"]
        Axis["FlowAxis（合同详情“流程”页签）"]
        Act["FlowTaskPanel<br/>同意 / 退回 / 不同意 / 评论 / 完成 / 转交"]
    end
    subgraph BE["backend/flow"]
        R["routes.ts"]
        E["engine.ts"]
        F["facts.ts"]
        S["scheduler.ts"]
    end
    subgraph SH["shared/domain"]
        CF["contractFlow.ts"]
        WC["workCalendar.ts"]
        ORG["org.ts（S1：代理解析）"]
    end
    subgraph Writes["已有写接口"]
        W1["入库 / 出库 / 付款 / 收款 / 发票 / 退货"]
        W2["S3：附件 / 冲销 / 冲红 / 款项"]
    end
    Cfg --> R
    Track --> R
    Axis --> R
    Act --> R
    R --> E
    E --> CF
    E --> WC
    E --> ORG
    E --> F
    Writes -->|提交后同请求调用 recheckAuto| E
    S --> E
```

### 合同状态与流程状态

| 时刻 | 流程状态 | 合同 `audit_status` |
|---|---|---|
| 未提交 / 撤回 / 退回到发起人 | 无流程 / `WITHDRAWN` / `RETURNED` | `DRAFT` |
| 提交后，审批环节进行中 | `RUNNING`（阶段 `APPROVAL`） | `PENDING_APPROVAL` |
| 最后一个审批环节完成 | `RUNNING`（阶段 `EXECUTION`） | `APPROVED` |
| 全部环节完成 | `COMPLETED` | `APPROVED` |
| 不同意 | `REJECTED` | `REJECTED` |
| 撤销审核确认 | `REVOKED` | `DRAFT` |
| 终止变更生效 | `TERMINATED` | `APPROVED`（执行结束） |
| 作废 | `CANCELLED` | `VOID` |

以上转换均在 hyems 现有 `CONTRACT_AUDIT_TRANSITIONS` 范围内，唯一例外是“撤销审核”（`APPROVED → DRAFT`）。规则层为它新增一条受控转换 `revokeApproval`，只允许流程引擎在撤销审核申请确认后调用，并在 `validation-matrix.md` 第 0 节注明。

## 组件和接口

### 新增数据库表

```sql
-- 流程配置：每种合同一组环节
CREATE TABLE IF NOT EXISTS contract_flow_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_type TEXT NOT NULL,                -- PURCHASE / SALES
    seq INTEGER NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,                         -- APPROVE / HANDLE / AUTO
    handler_type TEXT NOT NULL,                 -- USERS / OWNER / SUBMITTER_MANAGER
    handler_user_ids TEXT NOT NULL DEFAULT '[]',
    pass_mode TEXT NOT NULL DEFAULT 'ANY',      -- ANY / ALL（仅审批、办理环节）
    time_limit REAL,                            -- 空 = 不计时
    time_unit TEXT,                             -- WORK_HOUR / WORK_DAY / NATURAL_DAY / CONTRACT_DATE
    due_date_field TEXT,                        -- time_unit = CONTRACT_DATE 时：delivery_deadline / term_plan_date / warranty_end_date
    overdue_action TEXT NOT NULL DEFAULT 'REMIND',   -- REMIND / FORWARD
    forward_to_type TEXT,                       -- HANDLER_MANAGER / USER
    forward_to_user_id INTEGER,
    forward_after_work_hours REAL,              -- 超时多久后转交
    required_attachment_kind TEXT,
    auto_condition TEXT,                        -- 见完成条件清单
    auto_condition_param TEXT,                  -- 比例 N、日期字段、款项名称
    hint TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER, updated_at TEXT,
    UNIQUE (contract_type, seq)
);

CREATE TABLE IF NOT EXISTS contract_flow_settings (
    contract_type TEXT PRIMARY KEY,             -- PURCHASE / SALES
    change_step_seqs TEXT NOT NULL DEFAULT '"ALL"',   -- 变更单经过的审批环节序号数组，或 "ALL"
    stuck_returned_work_hours REAL NOT NULL DEFAULT 15,
    updated_by INTEGER, updated_at TEXT
);

-- 流程实例：一份合同一条（含多轮）
CREATE TABLE IF NOT EXISTS contract_flows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
    round_no INTEGER NOT NULL DEFAULT 1,
    steps_snapshot_json TEXT NOT NULL,          -- 本轮使用的环节副本
    status TEXT NOT NULL,                       -- RUNNING / COMPLETED / RETURNED / WITHDRAWN / REJECTED / REVOKED / TERMINATED / CANCELLED
    phase TEXT NOT NULL,                        -- APPROVAL / EXECUTION / DONE
    current_seq INTEGER,
    resume_seq INTEGER,                         -- 退回 / 撤回时所在审批环节
    key_hash TEXT,                              -- 提交时关键内容摘要
    urgent INTEGER NOT NULL DEFAULT 0,
    submitter_id INTEGER NOT NULL,
    submitted_at TEXT NOT NULL,
    returned_at TEXT,                           -- 退回到发起人的时间（卡住判定）
    finished_at TEXT,
    UNIQUE (contract_type, contract_id)
);

-- 环节任务：一个环节给每位处理人一条
CREATE TABLE IF NOT EXISTS contract_flow_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_id INTEGER NOT NULL REFERENCES contract_flows(id),
    contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
    round_no INTEGER NOT NULL,
    step_seq INTEGER NOT NULL, step_name TEXT NOT NULL, step_kind TEXT NOT NULL,
    handler_id INTEGER NOT NULL,                -- 实际处理人
    principal_id INTEGER,                       -- 代理时的原处理人
    status TEXT NOT NULL,                       -- PENDING / DONE / RETURNED / REJECTED / TRANSFERRED / AUTO_PASSED / SKIPPED / OFFLINE / MANUAL_CONFIRMED / NOT_REQUIRED / CANCELLED
    arrived_at TEXT NOT NULL, warn_at TEXT, due_at TEXT,
    done_at TEXT, done_by INTEGER,
    comment TEXT,
    evidence_doc_no TEXT,                       -- 自动环节触发单据
    from_task_id INTEGER,                       -- 转交来源
    reopen_count INTEGER NOT NULL DEFAULT 0,
    warned_at TEXT, overdue_notified_at TEXT, forwarded_at TEXT,
    urge_count INTEGER NOT NULL DEFAULT 0, last_urged_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_flow_tasks_handler ON contract_flow_tasks(handler_id, status);
CREATE INDEX IF NOT EXISTS idx_flow_tasks_contract ON contract_flow_tasks(contract_type, contract_id, round_no, step_seq);
CREATE INDEX IF NOT EXISTS idx_flow_tasks_due ON contract_flow_tasks(status, due_at);

CREATE TABLE IF NOT EXISTS contract_flow_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flow_id INTEGER NOT NULL, task_id INTEGER,
    action TEXT NOT NULL,      -- SUBMIT / APPROVE / RETURN / REJECT / COMMENT / COMPLETE / AUTO_COMPLETE / REOPEN / MANUAL_CONFIRM / WITHDRAW / TRANSFER / FORWARD / AUTO_PASS / OFFLINE_RECORD / INTERVENE_REASSIGN / INTERVENE_SKIP / INTERVENE_RETURN / URGE / WARN / OVERDUE / NO_HANDLER / DELEGATE_OUT / REVOKE_REQUEST / REVOKE_CONFIRM / CHANGE_APPLIED / TERMINATE / CANCEL
    operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',  -- PC / MOBILE / SYSTEM
    comment TEXT, payload_json TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_logs ON contract_flow_logs(flow_id, id);

-- 变更单、撤销审核申请
CREATE TABLE IF NOT EXISTS contract_change_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    change_no TEXT NOT NULL UNIQUE,             -- BG-YYYY-NNNN
    kind TEXT NOT NULL,                         -- MODIFY / TERMINATE / REVOKE_APPROVAL
    contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
    base_version_no INTEGER NOT NULL,
    patch_json TEXT, lines_json TEXT, terms_json TEXT,   -- MODIFY 用
    diff_json TEXT,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,                       -- PENDING_APPROVAL / APPROVED / RETURNED / REJECTED / WITHDRAWN / APPLY_FAILED
    apply_error TEXT,
    steps_snapshot_json TEXT NOT NULL,          -- 本单审批环节副本
    current_seq INTEGER,
    applied_version_no INTEGER, applied_at TEXT,
    created_by_id INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_change_requests ON contract_change_requests(contract_type, contract_id, status);
-- 变更单的审批任务复用 contract_flow_tasks：flow_id 指向合同流程，新增列 change_request_id 区分
ALTER TABLE contract_flow_tasks ADD COLUMN change_request_id INTEGER;

CREATE TABLE IF NOT EXISTS contract_followups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
    content TEXT NOT NULL, next_action_at TEXT,
    owner_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN',        -- OPEN / DONE
    reminded_at TEXT, done_at TEXT,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);

-- 工作日历
CREATE TABLE IF NOT EXISTS work_calendar_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    segments_json TEXT NOT NULL DEFAULT '[["09:00","12:00"],["13:30","18:00"]]',
    default_workdays TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
    updated_by INTEGER, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS work_calendar_days (
    date TEXT PRIMARY KEY, is_workday INTEGER NOT NULL, remark TEXT
);

-- 事件 outbox（S4 消费）
CREATE TABLE IF NOT EXISTS domain_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    biz_type TEXT, biz_id INTEGER,
    receiver_ids TEXT NOT NULL,                 -- JSON 数组
    urgent INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL, processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_pending ON domain_events(processed_at, id);
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `purchase_contracts`、`sales_contracts` | `flow_id INTEGER`、`current_version_no INTEGER`、`last_changed_at TEXT` | 版本号与 `contract_versions` 对齐 |
| `purchase_contracts` | `delivery_deadline TEXT` | 采购交货期（销售已有），供“按合同日期”时限；纳入表单与版本快照 |
| `contract_versions` | `operator_id INTEGER`、`change_request_id INTEGER` | |

### 环节运行规则（`shared/domain/contractFlow.ts`）

**处理人解析** `resolveStepHandlers(step, ctx) → Array<{ handler_id; principal_id | null }>`：

1. 按 `handler_type` 取原始人员：`USERS` → 配置名单；`OWNER` → 合同负责人；`SUBMITTER_MANAGER` → 发起人 `manager_id`。
2. 去掉停用人员、去重。
3. 代理替换：`resolveActingHandler`（S1），保留 `principal_id`。
4. 结果为空 → `[{ handler_id: 系统管理员 }]`，并产生 `NO_HANDLER` 事件（需求 9.4）。

**环节到达** `arriveStep(flow, seq, now)`：

1. 解析处理人，生成任务；计算 `warn_at = arrived + 时限 × 80%`、`due_at`。
2. 审批环节自动通过：处理人集合 = {发起人}（需求 9.5），或与上一个审批环节实际同意人相同且为单人（需求 9.6）→ 任务置 `AUTO_PASSED`，记日志，继续到达下一环节。
3. 自动环节：立即求值完成条件，已满足则完成并继续。
4. 循环直到停在一个需要人处理或条件未满足的环节，或流程结束。

**环节完成判定** `isStepDone(step, tasks)`：审批 / 办理 `ANY` 任一 `DONE / OFFLINE`；`ALL` 全部；自动环节由条件决定；`SKIPPED / AUTO_PASSED / MANUAL_CONFIRMED / NOT_REQUIRED` 视为完成。

**续审判断** `decideResubmit(prevHash, nextHash, resumeSeq)`：关键内容 = 对方 ID、调整金额、合同总额、明细（产品、数量、单价，按产品与行号排序）、款项计划（名称、金额、触发事件、天数）；稳定序列化后取 sha256。相同 → 从 `resume_seq` 继续；不同 → `round_no + 1`，用当时最新流程配置重新取副本，从第一个环节开始。

**不卡壳性质**：对任何非终态流程，至少存在一个能操作的人——当前任务处理人在职；或发起人可撤回；或系统管理员可干预。`assertNotDeadlocked(flowState, users)` 在每次写入后做断言（测试与开发环境抛错，生产只记日志并通知管理员）。

### 自动环节完成条件（`backend/flow/facts.ts` + `contractFlow.ts`）

| 编码 | 名称 | 合同 | 参数 | 判定（读 hyems 已有数据） | 可用 |
|---|---|---|---|---|---|
| `INBOUND_ALL` | 全部入库 | 采购 | — | `getContractLineSummary('PURCHASE')` 已执行数量 ≥ 计划数量 | 是 |
| `OUTBOUND_ALL` | 全部出库 | 销售 | — | 同上（销售） | 是 |
| `INVOICE_ALL` | 已收票 / 已开票 ≥ 合同总额 | 两者 | — | 财务汇总 `invoiced_amount ≥ total_amount` | 是 |
| `PAID_RATIO` | 已付款达到 N% | 采购 | N（默认 100） | `paid_amount ≥ total × N%`（分位四舍五入） | 是 |
| `RECEIVED_RATIO` | 已收款达到 N% | 销售 | N（默认 100） | `received_amount ≥ total × N%` | 是 |
| `DATE_REACHED` | 合同日期已到 | 两者 | 日期字段 | 字段非空且 ≤ 今天 | 是 |
| `SIGNED_COPY` | 双方盖章版已上传 | 两者 | — | S3 附件 | S3 后 |
| `TERM_SETTLED` | 指定款项已结清 | 两者 | 款项名称 | S3 款项分摊 | S3 后 |
| `RESERVED_ALL` | 库存已全部预留 | 销售 | — | 非服务类明细 已出库 + 有效预留 ≥ 数量（S5） | S5 后 |
| `ACCEPTANCE_DONE` | 安装验收完成 | 销售 | — | 已出库设备全部验收通过或有条件通过（S6） | S6 后 |

S5 开启“到货需验收”后，`INBOUND_ALL` 只计算已验收合格的数量（仍在待检区、不合格区的不计）。

触发单据号 `evidence_doc_no` 取使条件首次满足的那张入库 / 出库单或财务记录编号。

**重新判断** `recheckAuto(type, id, ctx)`：在写接口的短事务提交后调用；事务外读取事实并计算，再用一个短事务写入变化：

1. 当前到达的自动环节条件满足 → 完成，继续推进。
2. 已完成（`DONE` 且由条件完成）的自动环节条件不再满足 → 重新打开：新建该环节任务（到达时间 = 现在，`reopen_count + 1`），产生 `REOPEN` 事件；已到达的后续环节不受影响，流程轴同时显示两处进行中。`MANUAL_CONFIRMED` 不回退。

### 逆向流程实现

| 操作 | 前置 | 引擎动作 |
|---|---|---|
| 撤回 | 阶段为 `APPROVAL`，发起人 | 待处理任务 `CANCELLED`；`status = WITHDRAWN`；`resume_seq = current_seq`；合同 `DRAFT` |
| 退回到发起人（审批环节） | 审批人 | 任务 `RETURNED`；同环节其他任务 `CANCELLED`；`status = RETURNED`，`returned_at`；合同 `DRAFT` |
| 退回到合同负责人（办理环节） | 办理人 | 任务 `RETURNED`；合同保持 `APPROVED`；生成合同负责人的“处理后重新提交本环节”任务，提交后该办理环节重新到达 |
| 退回到前面环节 | 审批人 | 同上，再对目标环节 `arriveStep`（只限已完成的审批环节） |
| 不同意 | 审批人 | `status = REJECTED`；合同 `REJECTED`；下次提交为新一轮 |
| 重新提交 | 发起人 | `decideResubmit` |
| 撤销审核 | 合同 `APPROVED`，无执行与财务记录 | 建 `REVOKE_APPROVAL` 申请，任务给最后一个审批环节的实际同意人（停用则按处理人规则解析）；确认后：进行中执行环节 `CANCELLED`，`status = REVOKED`，合同 `DRAFT`，记版本 `REVOKED` |
| 变更 | 合同 `APPROVED`，无未结束申请 | 建 `MODIFY` 申请，按 `change_step_seqs` 取审批环节副本审批；通过后：基准版本一致 → 事务外重放全部合同规则 → 短事务写主单、明细、款项，重算聚合，版本 `CHANGE_APPLIED`，`recheckAuto`；否则 `APPLY_FAILED` 退回发起人 |
| 终止 | 同变更 | `TERMINATE` 申请审批通过后：未完成执行环节 `NOT_REQUIRED`，`status = TERMINATED`，版本 `TERMINATED` |
| 作废 | 无执行与财务记录 | 走现有 `PUT /audit-status VOID` 校验；流程 `CANCELLED` |

### 不卡壳机制实现

| 情况 | 触发 | 处理 |
|---|---|---|
| 快到期 | 调度：`warn_at <= now` | `WARN` 事件给处理人 |
| 超时 | 调度：`due_at <= now` | `OVERDUE` 事件给处理人并抄送发起人；之后每工作日 9:00（加急每 2 工作小时）重复 |
| 超时自动转交 | 调度：超时工作时长 ≥ `forward_after_work_hours` | 原任务 `TRANSFERRED`；新任务给接手人（`HANDLER_MANAGER` 取原处理人上级，无上级则系统管理员）；`due_at` 按原时限重算；通知原处理人、接手人、发起人 |
| 主动转交 | 处理人 | 新任务 `arrived_at`、`due_at` 不变 |
| 请假代理 | 调度：代理开始 | 原处理人 `PENDING` 任务转代理人，`principal_id` 记原处理人 |
| 离职 | S1 停用交接 | 调用 `transferAllPending(userId, receiverId)` |
| 找不到人 | 解析为空 | 交系统管理员 + `NO_HANDLER` |
| 发起人即审批人 / 连续同一人 | 到达时 | `AUTO_PASSED` |
| 领导线下签字 | 发起人 / 管理员代录 | 任务 `OFFLINE`，必传签字页附件（S3 附件，S3 前存为日志附件路径），记录线下审批人与日期 |
| 先问清楚再批 | 审批人评论 | `COMMENT` 事件给发起人，计时不变 |
| 单据还没录但事已办完 | 自动环节负责人 | `MANUAL_CONFIRMED`，原因必填 |
| 流程配错 / 人员临时调整 | `flow.intervene` | 换人、跳过、退回到任一已完成环节，原因必填 |
| 被退回后没人管 | 调度：退回后 ≥ `stuck_returned_work_hours` | 判定卡住，每工作日提醒发起人，同时进入卡点看板 |

### 调度（`backend/flow/scheduler.ts`）

```typescript
export function runFlowSchedulerOnce(now: Date): { warned: number; overdue: number; forwarded: number; delegated: number; dateCompleted: number; followups: number };
export function startFlowScheduler(intervalMs = 5 * 60 * 1000): () => void;   // EMS_NO_LISTEN=1 时不自动启动
```

每 5 分钟一次，单个短事务批量写入：预警、超时、重复超时、超时转交、代理生效转移、退回滞留提醒、跟进到期；每天第一次运行时对全部到达中的 `DATE_REACHED` 环节求值。

### API 接口设计

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/contract-flows/config/:contractType` | 登录 | 环节清单 + 设置 |
| PUT | `/api/contract-flows/config/:contractType` | `flow.config.manage` | 整体保存环节与设置；`validateFlowConfig` |
| GET | `/api/contract-flows/conditions` | 登录 | 自动环节完成条件清单（含可用性） |
| GET / PUT | `/api/work-calendar`、POST `/api/work-calendar/import` | 登录 / `system.config.manage` | |
| POST | `/api/contracts/:type/:id/flow/preview` | 合同编辑 | 环节、处理人、时限 |
| POST | `/api/contracts/:type/:id/flow/submit` | `*.submit` | `{ urgent }` |
| POST | `/api/contracts/:type/:id/flow/withdraw` | 发起人 | |
| POST | `/api/contracts/:type/:id/flow/urge` | 发起人 / 负责人 / 其部门负责人 | |
| POST | `/api/contracts/:type/:id/flow/offline-approval` | 发起人 / 管理员 | `{ task_id, approver_name, approved_date, attachment_ids }` |
| POST | `/api/contracts/:type/:id/flow/intervene` | `flow.intervene` | `{ action: REASSIGN \| SKIP \| RETURN, task_id, to_user_id?, to_seq?, reason }` |
| GET | `/api/contracts/:type/:id/flow` | 合同可见 | 流程轴：各轮次、各环节、任务、日志、变更单、跟进 |
| POST | `/api/flow-tasks/:id/approve` | 处理人 | `{ comment }` |
| POST | `/api/flow-tasks/:id/return` | 处理人 | `{ comment, to: 'SUBMITTER' \| seq }` |
| POST | `/api/flow-tasks/:id/reject` | 处理人（审批） | `{ comment }` |
| POST | `/api/flow-tasks/:id/comment` | 处理人 | `{ comment }` |
| POST | `/api/flow-tasks/:id/complete` | 处理人（办理） | `{ comment }` |
| POST | `/api/flow-tasks/:id/manual-confirm` | 负责人（自动） | `{ reason }` |
| POST | `/api/flow-tasks/:id/transfer` | 处理人 | `{ to_user_id, reason }` |
| POST | `/api/flow-tasks/:id/resubmit-step` | 合同负责人（办理环节被退回后） | |
| GET | `/api/flow-tasks?box=pending\|done` | 登录 | 待我处理（超时 / 预警 / 正常分组）、我已处理 |
| GET | `/api/contract-tracking` | 登录 | `box=mine\|handling\|all`、`type`、`stuck=1`、`owner_id`、`partner_id`，按超时最久排序 |
| GET | `/api/contract-tracking/board` | 登录 | 卡点看板 |
| GET | `/api/contract-tracking/digest` | 本人 / 系统 | 日报数据（S4） |
| POST | `/api/{purchase\|sales}-contracts/:id/change` | `*.change` | 改为创建并提交 `MODIFY` / `TERMINATE` 申请（`kind` 入参），不再直接改合同 |
| POST | `/api/contracts/:type/:id/revoke-approval` | 发起人 | 创建撤销审核申请 |
| GET | `/api/contracts/:type/:id/change-requests` | 合同可见 | 含 diff |
| POST | `/api/contracts/:type/:id/followups`、`/api/followups/:id/done` | 合同可见 / 记录人 | |
| POST | `/api/contracts/owner-transfer` | `contract.owner.transfer` | `{ contract_refs? , from_user_id?, to_user_id, reason }` |

处理类接口统一返回：任务与流程最新状态、合同最新 `audit_status` 与聚合值、当前环节（跟踪视图同结构）、受影响刷新域。任务处理用 `UPDATE ... WHERE id=? AND status='PENDING'` 防并发，影响 0 行返回 409。

### 执行门禁与冻结

- `isContractFrozen` 扩展为 `PENDING_APPROVAL` 或 `APPROVED`，审批中提示“正在审批中，请先撤回”。
- 入库、出库、付款、收款、发票五个接口要求合同为 `APPROVED`（`assertExecutable`）。
- 每个写接口成功后调用 `recheckAuto`；接入点清单见任务 6.3。

### 权限点（追加到 S1）

| 权限点 | 说明 | 默认角色 |
|---|---|---|
| `flow.config.manage` | 配置合同流程、工作日历 | 系统管理员 |
| `flow.intervene` | 管理员干预在途合同 | 系统管理员、部门负责人 |
| `contract.owner.transfer` | 移交合同负责人 | 系统管理员、部门负责人 |

### 前端组件设计

| 组件 | 说明 |
|---|---|
| `FlowConfigPage.tsx` | 系统设置 → 合同流程：采购 / 销售两个页签；环节以卡片列表显示（拖动排序），每张卡片四栏：名称、谁处理、时限、超时怎么办；底部“变更单经过的审批环节”多选 |
| `ContractTrackingPage.tsx` | 新菜单“合同跟踪”：我负责的 / 待我处理 / 卡点看板；行内显示当前环节、处理人、停留、超时、进度、下一笔款项，行内催办 |
| `FlowAxis.tsx` | 合同详情“流程”页签：竖向时间轴，按轮次分组；逆向操作（退回、撤回、撤销审核、变更、冲销引起的重开）用不同颜色标识 |
| `FlowTaskPanel.tsx` | 按环节类型显示按钮：审批（同意 / 退回 / 不同意 / 评论 / 转交）、办理（完成 / 退回 / 转交）、自动（手工确认完成 / 转交） |
| `SubmitFlowDialog.tsx` | 流程预览 + 加急勾选 |
| `OfflineApprovalDialog.tsx`、`InterveneDialog.tsx` | 代录线下审批、管理员干预 |
| `ContractList.tsx` 改造 | 审核状态列旁显示当前环节与处理人；变更模式改为“发起变更单”；新增“撤销审核”“终止”入口 |
| `WorkCalendarPage.tsx` | 年历视图点选节假日、调休 |

## 数据模型

```typescript
// types.ts 追加
export type FlowStepKind = 'APPROVE' | 'HANDLE' | 'AUTO';
export interface FlowStepConfig {
  id?: number; seq: number; name: string; kind: FlowStepKind;
  handler_type: 'USERS' | 'OWNER' | 'SUBMITTER_MANAGER'; handler_user_ids: number[]; pass_mode: 'ANY' | 'ALL';
  time_limit?: number | null; time_unit?: 'WORK_HOUR' | 'WORK_DAY' | 'NATURAL_DAY' | 'CONTRACT_DATE' | null; due_date_field?: string | null;
  overdue_action: 'REMIND' | 'FORWARD'; forward_to_type?: 'HANDLER_MANAGER' | 'USER' | null; forward_to_user_id?: number | null;
  forward_after_work_hours?: number | null; required_attachment_kind?: string | null;
  auto_condition?: string | null; auto_condition_param?: string | null; hint?: string | null; enabled: boolean;
}
export interface CurrentStepView {
  source: 'DRAFT' | 'RETURNED' | 'FLOW' | 'CHANGE';
  step_name: string; step_kind?: FlowStepKind;
  handlers: Array<{ id: number; name: string; on_behalf_of?: string | null }>;
  arrived_at: string; due_at?: string | null; stay_work_hours: number;
  sla: 'OK' | 'WARN' | 'OVERDUE'; overdue_work_hours: number; urgent: boolean;
}
export interface ContractTrackingRow {
  contract_type: 'PURCHASE' | 'SALES'; contract_id: number; contract_no: string; partner_name: string;
  terminal_customer_name?: string | null; total_amount: number | null; audit_status: string;
  owner_name: string; current_steps: CurrentStepView[]; progress: { done: number; total: number };
  next_term?: { name: string; amount: number | null; plan_date: string | null; status: string } | null;   // S3
  stuck: boolean; stuck_reasons: string[];
}
```

### 示例配置（种子数据，管理员可改）

**采购合同**

| 序号 | 环节 | 类型 | 谁处理 | 时限 | 超时怎么办 |
|---|---|---|---|---|---|
| 1 | 部门负责人审批 | 审批 | 发起人上级 | 1 工作日 | 超时 1 工作日转给其上级 |
| 2 | 财务审核 | 审批 | 指定：财务（任一人） | 1 工作日 | 只提醒 |
| 3 | 总经理审批 | 审批 | 指定：总经理 | 1 工作日 | 只提醒 |
| 4 | 用印 | 办理 | 指定：印章管理员 | 4 工作小时 | 只提醒；必传“我方盖章版”（S3 后） |
| 5 | 寄出并跟进供应商签回 | 办理（S3 后改自动：双方盖章版已上传） | 合同负责人 | 5 工作日 | 只提醒 |
| 6 | 全部入库 | 自动：全部入库 | 指定：库管 | 按合同日期：交货期 | 只提醒 |
| 7 | 收票 | 自动：已收票 ≥ 合同总额 | 指定：财务 | 10 工作日 | 只提醒 |
| 8 | 付款（质保金除外） | 自动：已付款达到 95% | 合同负责人 | 按合同日期：款项计划日期（S3 后） | 只提醒 |
| 9 | 质保期 | 自动：维保结束日期已到 | 合同负责人 | 不计时 | — |
| 10 | 质保金支付 | 自动：已付款达到 100% | 指定：财务 | 30 自然日 | 只提醒 |
| 11 | 归档 | 办理 | 合同负责人 | 5 工作日 | 只提醒 |

**销售合同**：部门负责人审批 → 财务审核 → 总经理审批 → 用印 → 寄出并跟进客户签回 → 全部出库（自动）→ 客户签收（办理，必传签收单）→ 安装验收（办理，必传验收单；S6 后改自动：安装验收完成）→ 开票（自动）→ 回款（自动：已收款达到 95%）→ 质保期（自动）→ 质保金收回（自动：100%）→ 归档。

## 正确性属性

### Property 1: 配置合法
*对任意* 环节清单，`validateFlowConfig` 接受当且仅当：至少一个审批环节、所有审批环节序号小于任一办理 / 自动环节、指定人员在职、时限为正、自动条件适用于该合同类型。
**Validates: Requirements 1.7**

### Property 2: 处理人永不为空、永不为停用人员
*对任意* 人员状态、代理、上下级组合，`resolveStepHandlers` 返回非空，且每个 `handler_id` 都是在职用户。
**Validates: Requirements 9.2, 9.3, 9.4**

### Property 3: 自动通过
*对任意* 流程，审批环节处理人仅为发起人，或与上一审批环节实际同意人为同一单人时，该环节为 `AUTO_PASSED`；其他情况不会自动通过。
**Validates: Requirements 9.5, 9.6**

### Property 4: 状态一致
*对任意* 操作序列（提交、同意、退回、不同意、撤回、撤销审核、作废），每一步后合同 `audit_status` 与“合同状态与流程状态”表一致。
**Validates: Requirements 3.3, 4.3, 4.5, 12.1, 12.3, 12.4, 12.7**

### Property 5: 续审
*对任意* 退回或撤回后的重新提交，关键内容摘要相同时，`resume_seq` 之前已完成的环节不生成新任务；不同时新一轮从第一个环节开始。
**Validates: Requirements 12.2**

### Property 6: 工作时长可逆
*对任意* 起点 `t` 与 `h ≥ 0`，`workHoursBetween(t, addWorkHours(t, h)) = h`（误差 < 1 分钟）。
**Validates: Requirements 8.1, 8.2**

### Property 7: 转交计时
*对任意* 主动转交链，最终任务的 `arrived_at`、`due_at` 与链首相同；超时自动转交时 `due_at` = 转交时刻 + 原时限。
**Validates: Requirements 8.5, 9.1**

### Property 8: 自动环节与数据一致
*对任意* 单据序列（入库、付款、冲销、冲红逐条施加），每步 `recheckAuto` 后：由条件完成的自动环节“已完成 ⇔ 条件满足”；`MANUAL_CONFIRMED` 不回退。
**Validates: Requirements 6.2, 6.3, 6.4, 6.5**

### Property 9: 冻结与门禁
*对任意* `PENDING_APPROVAL` 或 `APPROVED` 合同，主单、明细、款项写接口返回 4xx 且数据不变；非 `APPROVED` 合同的五个执行接口返回 4xx 且无记录产生。
**Validates: Requirements 7.1, 7.2, 7.3**

### Property 10: 变更单生效
*对任意* 通过校验的 `MODIFY` 申请，生效后合同快照 = 基准快照 + 变更内容，版本号 + 1；基准版本不一致时合同不变且申请为 `APPLY_FAILED`。
**Validates: Requirements 12.5**

### Property 11: 不卡壳
*对任意* 可达的非终态流程状态，存在至少一个在职用户（当前处理人、发起人或系统管理员）拥有可执行的操作，使流程状态发生变化。
**Validates: Requirements 9.1–9.6, 10.1, 11.1, 12.1**

### Property 12: 卡住与进度
*对任意* 当前环节集合与退回时间，`stuck` 当且仅当存在预警 / 超时环节或退回滞留超过阈值；`progress.done ≤ progress.total`，流程完成时相等。
**Validates: Requirements 13.3, 13.6**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 流程有环节未配置处理人 | 409 | 合同流程尚未配置完整，请联系系统管理员 |
| 提交前校验失败 | 400 | 透传规则违规首条 |
| 非当前处理人 | 403 | 这一步不在你名下 |
| 任务已被处理（并发） | 409 | 已被处理，请刷新 |
| 审批中修改合同 | 409 | 正在审批中，请先撤回 |
| 合同未审核即执行 | 409 | 合同未审核通过，不能{入库 / 出库 / 登记付款…} |
| 撤销审核时已有执行或财务记录 | 409 | 已有入库 / 出库 / 收付款 / 发票记录，请改用变更或终止 |
| 已有未结束的变更单 | 409 | 已有进行中的申请 {编号} |
| 变更基准版本过期 | 409 | 合同已更新到 V{n}，请重新发起 |
| 催办过于频繁 | 429 | 请在 {时间} 后再催办 |
| 干预、手工确认、退回、不同意未填原因 | 400 | 请填写原因 |
| 代录未上传签字页 | 400 | 请上传线下签字页 |

## 测试策略

- **属性测试**：Property 1～8、11、12 针对纯函数；生成器覆盖停用人员、无上级、代理链、发起人在审批名单内、跨周末与节假日。
- **API 集成测试**（`tests/contract-flow.api.test.ts`）：
  1. 采购合同全流程：提交 → 三级审批 → 用印 → 签回 → 两次入库后“全部入库”自动完成 → 收票、付款 95% → 质保到期 → 质保金 → 归档；
  2. 退回发起人后未改内容续审 / 改单价重来；撤回后续审；
  3. 不同意 → 修改 → 新一轮；
  4. 超时预警、超时、超时自动转给上级（`runFlowSchedulerOnce`）；
  5. 代理、停用交接、找不到人交管理员；
  6. 代录线下审批、评论、管理员换人 / 跳过 / 退回；
  7. 付款冲销（S3）使付款环节重开；手工确认后补录不回退；
  8. 撤销审核（无记录成功、有记录被拒）、变更生效、基准冲突、终止；
  9. 冻结与门禁；
  10. 初始化：示例流程与工作日历种子；处理人为空时拒绝提交。
- **回归**：现有测试中直接调用 `PUT .../audit-status` 把合同改为已审核的用例，改用测试辅助函数 `approveContractViaFlow`（按流程快速走完审批环节）；其余现有测试保持通过。
