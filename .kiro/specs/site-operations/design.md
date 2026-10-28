# 设计文档

## 概述

现场运维围绕三条线展开，全部挂在 hyems 已有的“终端客户”和“设备（序列号）”上：

1. **装上去**：运维档案 → 安装位置 → 安装验收 → 设备转为在用（联动 S2 合同流程、S3 款项）。
2. **管起来**：计划规则自动生成巡查养护计划 → 手机扫码执行 → 院方确认 → 异常跟踪；维修工单按现场 / 返厂区分，带分级与时限。
3. **证明得了**：培训考核、SPD 核查记录 → 考核看板（29～38）→ 证据包；运维月报与台账自动出数。

医院方人员不建账号：现场手写签名，或通过一次性短信链接确认。所有记录追加式：已提交的记录不改，错了追加更正或作废重做。

代码组织：`backend/site/`（档案、位置、验收、计划、记录、确认、维修扩展、培训、核查、看板、月报、调度），纯函数放在 `shared/domain/siteOps.ts`、`shared/domain/repairSla.ts`、`shared/domain/assessment.ts`。

## 架构

```mermaid
graph TB
    subgraph Inputs["输入"]
        OUT["销售出库（hyems）"]
        REP["报修（S4 扫码 / 手机 / 电脑）"]
        SCAN["手机扫码执行"]
        HOSP["院方：手写签名 / 短信链接"]
        TRAIN["培训签到二维码"]
    end
    subgraph Site["backend/site"]
        PROF["档案与位置"]
        ACC["安装验收"]
        PLAN["计划生成"]
        REC["巡查养护记录"]
        CONF["院方确认"]
        ISS["异常跟踪"]
        RSLA["维修模式与时限"]
        TRN["培训考核"]
        SPD["SPD 核查"]
        BOARD["考核看板 / 证据包 / 月报"]
        SCH["调度"]
    end
    OUT --> ACC
    ACC -->|在用| PLAN --> REC
    SCAN --> REC
    REC --> CONF
    REP --> RSLA --> CONF
    HOSP --> CONF
    REC --> ISS
    TRAIN --> TRN
    PROF --> BOARD
    REC --> BOARD
    RSLA --> BOARD
    TRN --> BOARD
    SPD --> BOARD
    SCH --> PLAN
    SCH --> RSLA
    SCH --> CONF
    ACC -->|recheckAuto / 款项事件| S2S3["S2 / S3"]
    Site -->|domain_events| S4["S4 提醒"]
```

## 组件和接口

### 新增数据库表

```sql
CREATE TABLE IF NOT EXISTS site_profiles (                  -- 运维档案，一个终端客户一条
    terminal_customer_id INTEGER PRIMARY KEY,
    hospital_owner_name TEXT, hospital_owner_phone TEXT,
    site_staff_ids TEXT NOT NULL DEFAULT '[]',
    engineer_id INTEGER, dispatcher_id INTEGER,
    service_phone TEXT,
    sales_scale TEXT,                                       -- <3000万 / 3000万～1亿 / >1亿（第 30 项）
    managed_scopes TEXT NOT NULL DEFAULT '[]',              -- HIGH / LOW / REAGENT / GENERAL（第 29 项）
    responsibility_attachment_id INTEGER,                   -- HW-BD-13 签字确认书
    updated_by INTEGER, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS site_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    terminal_customer_id INTEGER NOT NULL,
    campus TEXT, building_floor TEXT,
    dept_name TEXT NOT NULL,
    dept_type TEXT NOT NULL,                                -- OR 手术室 / INTERVENTION 介入 / LAB 检验 / WARD 普通病区 / CENTRAL 中心库 / OTHER
    spot TEXT, contact_name TEXT, contact_phone TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
);

CREATE TABLE IF NOT EXISTS acceptances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    acceptance_no TEXT NOT NULL UNIQUE,                     -- YS-YYYYMMDD-NN
    sales_contract_id INTEGER NOT NULL, terminal_customer_id INTEGER NOT NULL,
    lead_engineer_id INTEGER NOT NULL,
    round_no INTEGER NOT NULL DEFAULT 1,
    tests_json TEXT NOT NULL,                               -- [{ code, name, result, note }]
    open_items_json TEXT NOT NULL DEFAULT '[]',
    training_id INTEGER,
    status TEXT NOT NULL,                                   -- INSTALLING / TRIAL / PENDING_CONFIRM / ACCEPTED / CONDITIONAL / FAILED / REVOKED
    trial_at TEXT, accepted_at TEXT, revoked_at TEXT, revoke_reason TEXT,
    pdf_attachment_id INTEGER,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS acceptance_devices (
    acceptance_id INTEGER NOT NULL, device_id INTEGER NOT NULL,
    site_location_id INTEGER NOT NULL,
    result TEXT NOT NULL DEFAULT 'PASS',                    -- PASS / FAIL
    PRIMARY KEY (acceptance_id, device_id)
);

CREATE TABLE IF NOT EXISTS check_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_category TEXT NOT NULL,
    kind TEXT NOT NULL,                                     -- MONTHLY / QUARTERLY / ANNUAL / SENSOR / SPECIAL
    seq INTEGER NOT NULL, name TEXT NOT NULL, standard TEXT,
    is_key INTEGER NOT NULL DEFAULT 0,
    result_type TEXT NOT NULL DEFAULT 'OK_NG',              -- OK_NG / NUMBER / TEXT
    unit TEXT, range_min REAL, range_max REAL, basis TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS plan_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_category TEXT NOT NULL,                          -- 或 ALL
    kind TEXT NOT NULL,
    frequency TEXT NOT NULL,                                -- MONTHLY / QUARTERLY / YEARLY
    generate_rule TEXT NOT NULL,                            -- 如 'M1'（每月 1 日）、'QEND_M1'（季末月 1 日）、'10-01'
    due_rule TEXT NOT NULL,                                 -- 如 'M25'、'QEND_LAST_WORKDAY'、'12-15'
    enabled INTEGER NOT NULL DEFAULT 1,
    UNIQUE (device_category, kind)
);

CREATE TABLE IF NOT EXISTS maintenance_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_no TEXT NOT NULL UNIQUE,                           -- JH-YYYYMM-NNNN
    device_id INTEGER NOT NULL, terminal_customer_id INTEGER NOT NULL,
    kind TEXT NOT NULL, period TEXT NOT NULL,               -- 2026-10 / 2026Q4 / 2026
    plan_date TEXT NOT NULL, due_date TEXT NOT NULL,
    engineer_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',                 -- PENDING / DONE / OVERDUE / CANCELLED
    record_id INTEGER, cancel_reason TEXT, adjust_reason TEXT,
    UNIQUE (device_id, kind, period)
);
CREATE INDEX IF NOT EXISTS idx_plans_engineer ON maintenance_plans(engineer_id, status, due_date);

CREATE TABLE IF NOT EXISTS inspection_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_no TEXT NOT NULL UNIQUE,                         -- XC / WH / NJ / BD / ZX + YYYYMMDD-NNN
    kind TEXT NOT NULL, plan_id INTEGER, device_id INTEGER NOT NULL,
    terminal_customer_id INTEGER NOT NULL,
    engineer_id INTEGER NOT NULL,
    started_at TEXT NOT NULL, geo TEXT, submitted_at TEXT,
    outcome TEXT,                                           -- ALL_OK / HAS_ISSUE / DEVICE_NOT_FOUND
    items_snapshot_json TEXT NOT NULL,                      -- 开始时的检查项副本
    ref_tool_device_id INTEGER, ref_tool_cert_expire TEXT,  -- 传感器比对
    status TEXT NOT NULL,                                   -- DRAFT / PENDING_CONFIRM / CONFIRMED / UNCONFIRMED_CLOSED / VOID
    corrects_record_id INTEGER, void_reason TEXT,
    pdf_attachment_id INTEGER
);
CREATE TABLE IF NOT EXISTS inspection_results (
    record_id INTEGER NOT NULL, check_item_id INTEGER NOT NULL,
    result TEXT NOT NULL DEFAULT 'OK',                      -- OK / NG / NA
    value REAL, text_value TEXT,
    description TEXT, action TEXT, photo_ids TEXT,
    transfer_to TEXT,                                       -- NONE / ISSUE / REPAIR
    transfer_ref_id INTEGER,
    PRIMARY KEY (record_id, check_item_id)
);

CREATE TABLE IF NOT EXISTS site_confirmations (              -- 院方确认（巡查记录、维修关闭、验收共用）
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    biz_type TEXT NOT NULL, biz_id INTEGER NOT NULL,        -- INSPECTION / REPAIR / ACCEPTANCE
    mode TEXT NOT NULL,                                     -- SIGNATURE / SMS
    phone TEXT, token_hash TEXT UNIQUE, expires_at TEXT,
    status TEXT NOT NULL,                                   -- SENT / CONFIRMED / OBJECTED / EXPIRED / UNCONFIRMED_CLOSED
    signer_name TEXT, signature_attachment_id INTEGER,
    objection TEXT, sent_at TEXT, resent_at TEXT, confirmed_at TEXT,
    closed_note TEXT, created_by INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_confirm_biz ON site_confirmations(biz_type, biz_id);

CREATE TABLE IF NOT EXISTS site_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_no TEXT NOT NULL UNIQUE,                          -- YC-YYYYMMDD-NN
    source TEXT NOT NULL, source_ref TEXT,                  -- INSPECTION / ACCEPTANCE / SPD_CHECK / MANUAL
    device_id INTEGER, terminal_customer_id INTEGER NOT NULL,
    severity TEXT NOT NULL, description TEXT NOT NULL, workaround TEXT,
    owner_id INTEGER NOT NULL, due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN',                    -- OPEN / DONE / TO_REPAIR / CANCELLED
    verify_result TEXT, verify_photo_ids TEXT, closed_at TEXT,
    repair_ticket_id INTEGER, created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repair_level_rules (
    device_category TEXT NOT NULL, symptom TEXT NOT NULL, level INTEGER NOT NULL,
    PRIMARY KEY (device_category, symptom)
);
CREATE TABLE IF NOT EXISTS repair_logs (                    -- 维修工单只追加日志
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL, action TEXT NOT NULL,
    operator_id INTEGER, operator TEXT, source TEXT NOT NULL DEFAULT 'PC',
    comment TEXT, payload_json TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repair_outs (                    -- 送修单（给供应商）
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    out_no TEXT NOT NULL UNIQUE,                            -- FX-YYYYMMDD-NN
    ticket_id INTEGER, device_id INTEGER, part_product_id INTEGER, part_sn TEXT,
    supplier_id INTEGER NOT NULL, in_supplier_warranty INTEGER NOT NULL,
    sent_at TEXT, waybill TEXT, eta TEXT, returned_at TEXT,
    result TEXT, fee REAL, status TEXT NOT NULL             -- PENDING / SENT / RETURNED / CLOSED
);

CREATE TABLE IF NOT EXISTS trainings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    training_no TEXT NOT NULL UNIQUE,                       -- PX-YYYYMMDD-NN
    terminal_customer_id INTEGER NOT NULL, dept_name TEXT,
    device_categories TEXT NOT NULL, topic TEXT NOT NULL,
    trainer_id INTEGER NOT NULL, start_at TEXT NOT NULL, minutes INTEGER NOT NULL,
    place TEXT, material_version TEXT,
    signin_token TEXT NOT NULL UNIQUE, photo_ids TEXT,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS training_attendees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    training_id INTEGER NOT NULL,
    name TEXT NOT NULL, dept_name TEXT NOT NULL, post TEXT, phone TEXT NOT NULL,
    is_new INTEGER NOT NULL DEFAULT 0,
    signed_at TEXT NOT NULL, source TEXT NOT NULL,          -- SCAN / TRAINER_ADDED
    void_reason TEXT,
    exam_total REAL, exam_passed INTEGER, exam_at TEXT, examiner_id INTEGER,
    retest_due TEXT, retest_of_id INTEGER
);
CREATE TABLE IF NOT EXISTS exam_scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attendee_id INTEGER NOT NULL, item_code TEXT NOT NULL,
    score REAL NOT NULL, corrects_score_id INTEGER, correct_reason TEXT,
    created_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS new_staff (                      -- 驻场登记的新进人员
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    terminal_customer_id INTEGER NOT NULL, name TEXT NOT NULL, dept_name TEXT, phone TEXT,
    registered_at TEXT NOT NULL, passed_attendee_id INTEGER
);

CREATE TABLE IF NOT EXISTS spd_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    terminal_customer_id INTEGER NOT NULL, month TEXT NOT NULL,
    daily_diff_total INTEGER, daily_diff_same_day INTEGER,
    monthly_reconciled INTEGER, monthly_attachment_id INTEGER,
    push_expiry INTEGER, push_expiry_attachment_id INTEGER,
    push_low_stock INTEGER, push_low_stock_attachment_id INTEGER,
    push_offline INTEGER, push_offline_attachment_id INTEGER,
    status TEXT NOT NULL DEFAULT 'PENDING',                 -- PENDING / SUBMITTED
    checker_id INTEGER, submitted_at TEXT,
    UNIQUE (terminal_customer_id, month)
);

CREATE TABLE IF NOT EXISTS monthly_reports (
    month TEXT PRIMARY KEY,
    metrics_json TEXT NOT NULL, works_json TEXT NOT NULL, plan_json TEXT,
    status TEXT NOT NULL DEFAULT 'DRAFT',                   -- DRAFT / FINAL
    generated_at TEXT NOT NULL, finalized_by INTEGER, finalized_at TEXT
);
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `products` | `device_category TEXT` | 枚举 `DEVICE_CATEGORY`：GZ 高值智能柜、GW 高值耗材智能屋、DW 低值耗材智能屋、HJ 普通耗材智能货架、SJ 诊断试剂智能柜、JQ 耗材转运机器人、OTHER 其他 |
| `devices` | `site_location_id INTEGER`、`operation_status TEXT`、`commissioned_at TEXT`（投用日期）、`suspended_at TEXT`、`expected_resume_at TEXT` | `operation_status`：PENDING_INSTALL / TRIAL / IN_USE / SUSPENDED / WITHDRAWN；`last_seen_at` 由 S5 定义 |
| `repair_tickets` | `repair_mode TEXT DEFAULT 'DEPOT'`、`level INTEGER`、`level_reason TEXT`、`responded_at TEXT`、`judgement TEXT`、`workaround TEXT`、`need_onsite INTEGER`、`onsite_at TEXT`、`hold_reason TEXT`、`hold_started_at TEXT`、`hold_minutes INTEGER DEFAULT 0`、`recovered_at TEXT`、`cause_code TEXT`、`measure TEXT`、`closed_at TEXT`、`close_mode TEXT`、`escalation_level INTEGER DEFAULT 0`、`cancel_reason TEXT`、`depot_pickup_at TEXT`、`depot_destination TEXT` | `repair_mode` 默认值见下节；S4 的“接单”即本规格的“记录有效响应” |

### 维修模式修正（hyems 现有逻辑调整）

| 位置 | 现状 | 调整 |
|---|---|---|
| `POST /api/repairs` | 一律把设备改为 `REPAIR` | `repair_mode = ONSITE` 时不改库存状态；`DEPOT` 时保持现行为（并移入 S5 维修区） |
| `PUT /api/repairs/:id/status`、`PUT /api/repairs/:id` 完成分支 | 一律改为 `STOCK` 并记 `REPAIR_IN` 流水 | `ONSITE`：不改库存状态，不记流水；`DEPOT`：按 `depot_destination`——`BACK_TO_SITE` 恢复报修前库存状态与位置、`TO_STOCK` 维持现行为、`SCRAP` 生成 S5 报废单 |
| 默认值 | — | 扫码报修、手机报修、设备运行状态为试运行 / 在用时默认 `ONSITE`；电脑端新建可选 |

`tests/repair-category.property.test.ts` 与相关 API 测试按新规则补充“现场维修完成不回库”的断言。

### 时限计算（`shared/domain/repairSla.ts`）

```typescript
export interface SlaConfig { response_hours: number; onsite_hours: number; close_workdays: number; }   // 默认 2 / 48 / 3
export function predictLevel(category: string, symptom: string, rules: Array<{ device_category: string; symptom: string; level: number }>): 1 | 2 | 3;  // 未命中为 2；“冒烟、异味、进水”恒为 1
export function slaState(t: TicketTimes, cfg: SlaConfig, now: Date, cal: CalendarConfig): {
  response: { due: string; met: boolean | null; overdue_minutes: number };
  onsite: { due: string | null; met: boolean | null; overdue_minutes: number };
  recovery_minutes: number;                 // 报修到恢复，扣除挂起时长
  close_due: string | null;                 // 恢复后 close_workdays 个工作日
};
export function escalationTargets(level: number, overdueStage: 0 | 1 | 2, ctx: { engineer_id: number; ops_lead_id: number; dept_head_id: number }): number[];
```

- 响应与到场按自然时间；关闭期限按工作日历（S2）。
- 挂起只影响 `recovery_minutes`。
- 升级：响应超时 → 运维负责人；超时再 2 小时 → 部门负责人（需求 12.3）。

### 计划生成（`backend/site/planner.ts`）

```typescript
export function generatePlans(now: Date): { created: number; cancelled: number };   // 调度每天 0:30 调用
```

1. 取今天命中 `generate_rule` 的规则。
2. 对每条规则，查运行状态为试运行 / 在用、类别匹配的设备；按 `(device_id, kind, period)` 唯一键插入（重复执行不重复生成）。
3. 执行人取 `site_profiles.engineer_id`；为空则取运维负责人并产生“运维档案不完整”事件。
4. 设备停用 / 撤出时取消其未完成计划（`cancel_reason` 记原因）。
5. 截止日规则解析：`M25` = 当月 25 日（遇非工作日提前到前一个工作日）；`QEND_LAST_WORKDAY` = 季末月最后一个工作日；`12-15` = 当年 12 月 15 日。

### 院方确认（`backend/site/confirm.ts`）

- 现场签名：手机端 canvas 签名转 PNG，存为 S3 附件（`kind = SITE_SIGNATURE`），`mode = SIGNATURE`，立即 `CONFIRMED`。
- 短信：生成 32 字节随机 token，库内只存哈希；链接 `EMS_PUBLIC_BASE_URL/mobile.html#/c/<token>`；公开接口 `GET /api/public/confirm/:token`（摘要）、`POST /api/public/confirm/:token`（`{ action: CONFIRM | OBJECT, objection? }`）；使用后作废，7 天过期。
- 调度：1 个工作日未确认重发一次；3 个工作日提醒工程师与驻场；5 个工作日后允许工程师“未确认关闭”。
- 业务回调：`INSPECTION` → 记录 `CONFIRMED` / `UNCONFIRMED_CLOSED`；`REPAIR` → 工单关闭（`closed_at`、`close_mode`）；`ACCEPTANCE` → 验收结论生效。

### 安装验收联动

验收通过（或有条件通过）时，在一个短事务内：设备 `operation_status = IN_USE`、`commissioned_at`、`site_location_id`；设备 `warranty_end_date` = 投用日 + 销售合同维保月数（合同未设时取合同 `warranty_end_date`）；遗留项生成 `site_issues`；事务后调用 S2 `recheckAuto('SALES', contractId)`。S2 新增自动条件 `ACCEPTANCE_DONE`：合同已出库设备全部有 `ACCEPTED / CONDITIONAL` 验收；S3 触发事件 `ACCEPTANCE` 取最后一台设备验收日期。

撤销验收：仅限运维负责人；该批设备没有任何巡查记录与维修工单；设备回到 `TRIAL`，未完成计划取消，S2 环节按 `recheckAuto` 重开。

### 考核看板判定（`shared/domain/assessment.ts`）

默认期间为最近 12 个月，可选。每格给出状态与“缺什么”：

| 项 | 齐全 | 有缺口 | 不达标 | 未开展 |
|---|---|---|---|---|
| 29 管理范围覆盖 | 档案 `managed_scopes` 每项都有对应类别的在用设备（高值：GZ/GW；低值：DW/HJ；试剂：SJ；通用：JQ） | 缺 1～2 类 | 缺 3 类及以上 | 档案未填管理范围 |
| 30 规模适配 | 已上传本年度配置适配性自查表（HW-BD-15） | — | — | 未上传 |
| 31 选型合理性 | 每台在用设备的类别与科室类型匹配（手术室 / 介入：GZ、GW；检验：SJ；普通病区：DW、HJ；中心库：JQ、任意） | 1 处不匹配 | 2 处及以上 | 设备未登记安装位置 |
| 32 责任人明确 | 院内责任人、默认工程师、责任确认书齐全 | 缺确认书 | 缺责任人 | 档案为空 |
| 33 SOP 与操作卡 | 最近一次月度巡查中全部在用设备“标识完整（含操作卡）”为正常 | 有设备异常或未巡查 | — | 无巡查记录 |
| 34 日清月结 | 期间内每月核查记录日清与月结均完成 | 仅月结完成 | — | 无核查记录 |
| 35 预警推送 | 三类预警均已推送且有截图 | 部分推送 | 均未推送 | 无核查记录 |
| 36 设备巡查 | 期间内每月覆盖率 100% 且记录已确认 | 有月份覆盖不足 | — | 无巡查记录 |
| 37 应急与报修 | 已上传应急制度（系统设置中的 HW-INC-01 文件）且期间内维修工单全部闭环（无工单亦可） | 有超期未关闭工单 | 无应急制度 | — |
| 38 操作掌握 | 在用设备所在科室均有培训且考核合格；新进人员全部考核合格 | 有科室未覆盖或新进人员未考核 | — | 无培训记录 |

证据包按项收集对应记录 PDF、照片、签字页、附件与台账导出，打包 ZIP 返回下载。

### 运维月报（`backend/site/monthlyReport.ts`）

| 序号 | 指标 | 计算 |
|---|---|---|
| 1 | 月度巡查覆盖率 | 当月有月度巡查记录（非作废）的在用设备 ÷ 当月在用设备 |
| 2 | 季度维护完成率（季末月） | 当季有季度养护记录的在用设备 ÷ 在用设备 |
| 3 | 巡查维护记录完整率 | 院方已确认且异常项说明、照片齐全的记录 ÷ 记录总数 |
| 4 | 异常关闭率 | 当月应关闭且已关闭的异常 ÷ 当月应关闭的异常 |
| 5 | 2 小时有效响应达成率 | 响应达标工单 ÷ 已有响应时间的工单 |
| 6 | 48 小时到场达成率 | 到场达标工单 ÷ 需要到场的工单 |
| 7 | 重复故障数 | 30 天内同一设备同一原因分类 ≥ 2 次的设备数 |
| 8 | 传感器比对完成率（季末月） | 完成比对的在用试剂柜 ÷ 在用试剂柜 |
| 9 | 培训考核合格率 | 合格人数 ÷ 参加考核人数 |
| 10 | 新进人员培训覆盖率 | 已考核合格新进人员 ÷ 当月登记新进人员 |
| 11 | 日清差异当日处理率 | Σ 当日处理数 ÷ Σ 差异总数（SPD 核查） |
| 12 | 月结对账完成率 | 月结完成的终端客户 ÷ 应核查终端客户 |
| 13 | 预警推送核查结果 | 三类均推送的终端客户数 / 应核查数 |

分母为 0 时显示“—”，不显示 0% 或 100%。

### 调度（`backend/site/scheduler.ts`）

| 频率 | 任务 |
|---|---|
| 每 5 分钟 | 维修响应 / 到场预警、超时、升级；挂起过久；院方确认重发与提醒 |
| 每天 0:30 | 生成计划；取消停用 / 撤出设备的计划；计划即将到期 / 逾期；异常到期 / 逾期；送修超期；补考提醒；停用满 30 天 |
| 每月 1 日 2:00 | 运维月报草稿 |
| 每月 5 日 9:00 | SPD 核查待办 |
| 每年 12 月 1 日 | 交由 S5 生成在用设备核对任务（读取 `last_seen_at`） |

### API 接口设计

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET / PUT | `/api/site-profiles/:terminalCustomerId` | `site.view` / `site.manage` | 运维档案；改工程师时可选转交 |
| GET / POST / PUT | `/api/site-locations` | `site.view` / `site.manage` | |
| PUT | `/api/products/:id/device-category` | `product.edit` | |
| POST | `/api/acceptances`、PUT `/:id`、POST `/:id/trial`、`/:id/request-confirm`、`/:id/revoke` | `site.acceptance` | 撤销需运维负责人 |
| GET / PUT | `/api/check-items` | `site.view` / `site.manage` | |
| GET / PUT | `/api/plan-rules` | `site.manage` | |
| GET | `/api/maintenance-plans?engineer_id=&status=&terminal_customer_id=` | `site.view` | 手机端“我的计划”按医院分组 |
| POST | `/api/maintenance-plans/:id/reassign`、`/adjust` | `site.manage` 或本人 | 原因必填 |
| POST | `/api/inspection-records/start` | `site.inspect` | `{ device_code_or_sn, kind, plan_id? }` → 草稿 + 检查项副本 |
| PUT | `/api/inspection-records/:id` | 执行人（草稿） | 逐项保存 |
| POST | `/api/inspection-records/:id/submit` | 执行人 | 关键项去向校验；比对证书校验；生成 PDF；发起确认 |
| POST | `/api/inspection-records/not-found` | `site.inspect` | |
| POST | `/api/inspection-records/:id/correct`、`/void` | 执行人 / 运维负责人 | |
| POST | `/api/site-confirmations` | 业务处理人 | `{ biz_type, biz_id, mode, signer_name?, signature_attachment_id? }` |
| POST | `/api/site-confirmations/:id/resend`、`/close-unconfirmed` | 业务处理人 | 未确认关闭需满 5 个工作日并填写说明 |
| GET / POST | `/api/public/confirm/:token` | 免登录 | |
| GET / POST / PUT | `/api/site-issues`、POST `/:id/close`、`/to-repair` | `site.view` / 责任人 | |
| POST | `/api/repairs/:id/respond \| onsite \| hold \| resume \| recover \| set-level \| set-mode \| reassign \| cancel` | 工程师 / 运维负责人 | 见需求 10～12 |
| POST | `/api/repairs/:id/depot-complete` | 工程师 | `{ destination: BACK_TO_SITE \| TO_STOCK \| SCRAP }` |
| POST / PUT | `/api/repair-outs`、`/:id/send`、`/:id/return` | 工程师 | 送修单 |
| GET / PUT | `/api/system-settings/repair-sla`、`/api/repair-level-rules` | 登录 / `site.manage` | |
| POST | `/api/trainings`、`/:id/photos`、`/:id/attendees`（讲师补录）、`/attendees/:id/void` | `site.training` | |
| GET / POST | `/api/public/trainings/:token/signin` | 免登录 | 签到 |
| POST | `/api/training-attendees/:id/scores`、`/scores/:id/correct` | 讲师 | |
| GET / PUT | `/api/exam-items` | `site.manage` | |
| POST | `/api/new-staff` | 驻场 | |
| GET / PUT | `/api/spd-checks?month=`、`/api/spd-checks/:id` | 驻场 / `site.view` | |
| GET | `/api/assessment/board?period=` | `report.view` | |
| GET | `/api/assessment/evidence?terminal_customer_id=&period=` | `report.view` | ZIP |
| GET / PUT | `/api/monthly-reports/:month`、POST `/:month/finalize` | `report.view` / 部门负责人 | |
| GET | `/api/ledgers/hw-tz-01 \| hw-tz-02 \| hw-tz-03?period=` | `report.view` | Excel |

新增权限点（追加到 S1）：`site.view`、`site.manage`、`site.acceptance`、`site.inspect`、`site.training`。默认：运维工程师 `site.view / site.inspect / site.acceptance / site.training`；项目驻场 `site.view` 与本院 SPD 核查、新进人员登记；部门负责人全部。“运维负责人”沿用 S4 系统设置指定的人员。

### 手机端页面（追加到 S4 路由）

| 路由 | 页面 |
|---|---|
| `#/plans` | 我的巡查养护计划（按医院分组、按截止日排序） |
| `#/inspect/:recordId` | 执行：检查项（默认正常）、异常拍照、数值录入、关键项去向 |
| `#/confirm-sign/:bizType/:bizId` | 院方现场签名 |
| `#/c/:token` | 院方短信确认（免登录） |
| `#/repair/:id` | 维修处理：响应、到场扫码、挂起 / 恢复、已恢复、发起确认、转返厂 |
| `#/acceptance/:id` | 验收：逐台位置、测试项、遗留项、院方签名 |
| `#/training/:id`、`#/t/:token` | 讲师端（签到情况、打分）；参训人签到（免登录） |
| `#/issues` | 我的异常跟踪 |
| `#/spd-check` | 驻场月度核查 |

## 数据模型

```typescript
// types.ts 追加
export type OperationStatus = 'PENDING_INSTALL' | 'TRIAL' | 'IN_USE' | 'SUSPENDED' | 'WITHDRAWN';
export type RepairMode = 'ONSITE' | 'DEPOT';
export interface RepairSlaView {
  level: 1 | 2 | 3; mode: RepairMode;
  response: { due: string; met: boolean | null; overdue_minutes: number };
  onsite: { due: string | null; met: boolean | null; overdue_minutes: number };
  recovery_minutes: number; close_due: string | null; escalation_level: number; on_hold: boolean;
}
export type AssessmentCell = { item: number; status: 'OK' | 'GAP' | 'FAIL' | 'NOT_STARTED'; missing: string[] };
export interface PlanView { id: number; plan_no: string; device_sn: string; model_name: string; terminal_customer_name: string; location?: string | null; kind: string; plan_date: string; due_date: string; status: string; }
```

## 正确性属性

### Property 1: 计划生成幂等且只覆盖有效设备
*对任意* 设备集合、运行状态与重复执行次数，同一设备同一检查类别同一周期最多一条计划；停用、撤出、待安装设备不生成计划。
**Validates: Requirements 6.2, 6.3, 6.4**

### Property 2: 时限计算
*对任意* 工单时间点与挂起区间，响应、到场是否达标只取决于报修到响应 / 到场的自然时长；恢复用时 = 报修到恢复 − 挂起总时长 ≥ 0。
**Validates: Requirements 11.2, 11.5**

### Property 3: 分级确定
*对任意* 类别与现象，`predictLevel` 结果确定；“冒烟、异味、进水”恒为一级；未命中规则为二级。
**Validates: Requirements 11.1**

### Property 4: 确认链接
*对任意* token，只能成功使用一次；过期后不可使用；库内不保存明文 token。
**Validates: Requirements 8.1, 8.2**

### Property 5: 现场维修不改库存
*对任意* `ONSITE` 工单的操作序列，设备库存状态与仓库在工单前后保持不变，不产生库存流水。
**Validates: Requirements 10.2, 10.6**

### Property 6: 看板单调
*对任意* 终端客户数据，补充任一缺失证据后，该项状态不会变差（未开展 → 缺口 → 齐全的顺序上不倒退）。
**Validates: Requirements 17.1, 17.3**

### Property 7: 月报口径
*对任意* 合成数据，月报 13 项指标等于按定义逐条计算的结果；分母为 0 时为空值。
**Validates: Requirements 18.1**

### Property 8: 追加更正
*对任意* 已提交的巡查记录、成绩、签到，更正或作废后原记录内容不变，且能从原记录追溯到更正记录。
**Validates: Requirements 7.7, 14.3, 15.4**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 运维档案缺责任人时验收 | 409 | 请先在运维档案中填写院内责任人和默认工程师 |
| 扫到的设备不属于该计划 / 该医院 | 400 | 扫到的是 {SN}，不是本计划设备 |
| 关键项异常未选去向 | 400 | 关键项“{项目}”异常，请选择转异常跟踪或维修工单 |
| 参考仪器证书过期 | 409 | 参考仪器证书已于 {日期} 过期，请先送检 |
| 未满 5 个工作日即未确认关闭 | 409 | 院方确认发起未满 5 个工作日 |
| 确认链接已使用 / 过期 | 410 | 链接已失效，请联系工程师 |
| 到场扫码与工单设备不符 | 400 | 请扫描故障设备的二维码 |
| 撤销验收但已有巡查或维修 | 409 | 设备已有巡查 / 维修记录，不能撤销验收 |
| 签到二维码过期 | 410 | 签到已结束，请联系讲师补录 |
| 成绩已录入再改 | 409 | 成绩不可修改，请使用“更正” |

## 测试策略

- **属性测试**：Property 1～8（`planner`、`repairSla`、`assessment`、确认 token、维修模式状态机、月报计算、追加更正）。
- **API 集成测试**（`tests/site-operations.api.test.ts`）：
  1. 销售出库 → 安装验收（试运行 → 院方签名通过）→ 设备在用、维保截止、S2 环节完成、S3 款项触发；有条件通过生成遗留项；撤销验收；
  2. 计划生成（重复执行不重复、停用取消）→ 手机执行（异常、关键项转维修、找不到设备）→ 短信确认（重发、异议、未确认关闭）；
  3. 扫码报修一级故障 → 必达推送 → 响应、到场扫码、挂起 / 恢复、已恢复、院方确认关闭；超时升级两级；
  4. 返厂维修三种去向；送修单超期；
  5. 培训签到（扫码、补录、作废）、考核、补考提醒、新进人员覆盖；
  6. SPD 核查生成与提交；
  7. 看板判定与证据包内容；月报指标。
- **回归**：维修相关现有测试按维修模式调整；其余测试不受影响。
