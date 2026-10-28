# 设计文档

## 概述

手机端由三部分组成：

1. **通知中心**（`backend/notify/`）：消费 S2、S3 写入的 `domain_events`，加上每日扫描设备与售后数据产生的提醒，按提醒规则、个人设置、免打扰、合并规则生成消息，经渠道适配器（微信服务号、短信、邮件）送达，并记录送达结果。
2. **手机 H5**（`mobile/`）：与电脑端同一个 Vite 工程的第二个入口 `mobile.html`，React + hash 路由，复用 `shared/` 规则与 `services/api.ts`。
3. **手机与公开接口**（`backend/mobile/`）：微信绑定与 JS-SDK 签名、首页聚合、扫码解析、设备卡、维修快捷操作、医院人员免登录报修。

手机端不新增业务规则：审批、收款、出入库、借出、退货全部调用已有或 S2、S3 定义的接口，保证电脑端与手机端规则一致。

## 部署前提（上线前必须具备）

| 项 | 要求 | 原因 |
|---|---|---|
| 服务器与域名 | 公网可访问、HTTPS、已 ICP 备案的域名 | 微信网页授权、JS-SDK、模板消息都要求备案域名 |
| 微信服务号 | 天津华燕康源科技有限公司主体、已认证 | 网页授权获取 openid、模板消息需认证服务号 |
| 服务号配置 | 网页授权域名、JS 接口安全域名、服务器 IP 白名单；申请 3 个模板消息（待办提醒、到期提醒、报修通知） | |
| 短信 | 短信签名与模板（待办必达、报修回执） | 必达消息兜底 |
| 邮件 | SMTP 账号 | 周报 |
| 前端 API 地址 | `services/api.ts` 的 base URL 改为相对路径 `/api`，由反向代理转发 | 现为常量 `http://localhost:3001/api` |

环境变量：`EMS_PUBLIC_BASE_URL`、`EMS_WX_APPID`、`EMS_WX_SECRET`、`EMS_WX_TEMPLATE_TODO`、`EMS_WX_TEMPLATE_DUE`、`EMS_WX_TEMPLATE_REPAIR`、`EMS_SMS_PROVIDER`、`EMS_SMS_KEY`、`EMS_SMS_SECRET`、`EMS_SMS_SIGN`、`EMS_SMTP_URL`、`EMS_QR_SECRET`。未配置的渠道自动跳过，消息只进消息中心。

## 架构

```mermaid
graph TB
    subgraph Sources["事件来源"]
        FLOW["S2 合同流程<br/>domain_events"]
        FIN["S3 款项 / 冲销 / 冲红<br/>domain_events"]
        SCAN["每日扫描<br/>维保 / 借出 / 押金 / 维修 / 退货"]
        REPAIR["扫码报修、维修工单变更"]
    end
    subgraph Notify["backend/notify"]
        DISP["dispatcher.ts<br/>每分钟"]
        RULES["rules.ts<br/>规则 + 接收人"]
        PREF["偏好 / 免打扰 / 合并 / 必达"]
        CH["channels/<br/>wechatMp / sms / email"]
        DIG["digest.ts<br/>早报 / 周报"]
    end
    subgraph Store["SQLite"]
        N["notifications"]
        D["notification_deliveries"]
    end
    subgraph Mobile["手机端"]
        H5["mobile.html<br/>首页 / 消息 / 扫一扫 / 合同 / 我的"]
        PUB["公开页：设备简卡 / 报修"]
    end
    Sources --> DISP
    DISP --> RULES --> PREF --> N
    PREF --> D --> CH
    DIG --> N
    H5 -->|/api/mobile, /api/notifications| Store
    PUB -->|/api/public| REPAIR
```

## 组件和接口

### 新增数据库表

```sql
CREATE TABLE IF NOT EXISTS reminder_rules (
    code TEXT PRIMARY KEY,                     -- 如 FLOW_TASK_OVERDUE、TERM_DUE_SOON、WARRANTY_DUE_30
    category TEXT NOT NULL,                    -- FLOW / MONEY / DEVICE / SYSTEM
    name TEXT NOT NULL,
    source TEXT NOT NULL,                      -- EVENT（由 domain_events 触发）/ SCAN（每日扫描）
    event_type TEXT,                           -- source = EVENT 时对应的事件类型
    enabled INTEGER NOT NULL DEFAULT 1,
    params_json TEXT NOT NULL DEFAULT '{}',    -- 提前天数、时长阈值等
    receivers_json TEXT NOT NULL,              -- ["EVENT_RECEIVERS","OWNER","SUBMITTER",{"role":"FINANCE"},{"user":12}]
    must_reach INTEGER NOT NULL DEFAULT 0,
    sms_receipt INTEGER NOT NULL DEFAULT 0,    -- 仅报修回执类使用
    updated_by INTEGER, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    rule_code TEXT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    biz_type TEXT, biz_id INTEGER, biz_no TEXT,
    link_path TEXT NOT NULL,                   -- 手机端路由，如 #/contract/SALES/12
    urgent INTEGER NOT NULL DEFAULT 0,
    dedupe_key TEXT,                           -- 规则 + 对象 + 日期，防重复
    event_id INTEGER,
    created_at TEXT NOT NULL,
    read_at TEXT,
    UNIQUE (user_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id DESC);

CREATE TABLE IF NOT EXISTS notification_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    channel TEXT NOT NULL,                     -- WECHAT / SMS / EMAIL
    merge_key TEXT,                            -- 用户 + 类别；普通消息合并用
    notification_ids TEXT NOT NULL,            -- JSON 数组（合并后可多条）
    status TEXT NOT NULL,                      -- WAITING / SENT / FAILED / SKIPPED
    send_after TEXT NOT NULL,                  -- 合并窗口或免打扰结束时间
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, provider_msg_id TEXT,
    sent_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_due ON notification_deliveries(status, send_after);

CREATE TABLE IF NOT EXISTS user_notify_prefs (
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    wechat INTEGER NOT NULL DEFAULT 1,
    sms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, category)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    request_id TEXT PRIMARY KEY,
    user_id INTEGER, route TEXT NOT NULL,
    status_code INTEGER NOT NULL, response_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public_report_limits (
    phone TEXT NOT NULL, window_start TEXT NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (phone, window_start)
);
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `users`（S1） | `quiet_start TEXT DEFAULT '20:00'`、`quiet_end TEXT DEFAULT '08:00'` | 免打扰时段；`wx_openid` 已在 S1 定义 |
| `repair_tickets` | `source TEXT DEFAULT 'PC'`（`PC` / `MOBILE` / `PUBLIC_SCAN` / `PROXY`）、`reporter_name TEXT`、`reporter_phone TEXT`、`accepted_at TEXT`、`completed_at TEXT`、`reopen_count INTEGER DEFAULT 0`、`created_by_id INTEGER` | 报修来源与时间点；问题分类在 `PUBLIC_SCAN`、`MOBILE` 来源时允许创建时为空，完成前必填 |
| `devices` | `qr_printed_at TEXT` | 标签打印记录 |

### hyems 现有接口的调整

| 接口 | 调整 | 影响的现有规则 |
|---|---|---|
| `POST /api/repairs` | `ticket_no` 缺省时由服务端生成 `BX-YYYYMMDD-NNN`；`customerId`、`terminalCustomerId` 缺省时取设备销售合同的客户与终端客户；来源为手机或扫码时 `problem_category` 可空 | 现有“创建时问题分类必填”（Property 8）改为“完成前必填”，同步修改测试与 `validation-matrix.md` 第 5 节 |
| `PUT /api/repairs/:id/status` | 改为完成时校验 `problem_category`、`result_notes` 必填；新增“已完成 → 维修中”重新打开（原因必填） | 状态流转新增一条逆向；S6 上线后“接单”即“记录有效响应”，现场维修的“完成”改为“已恢复 + 院方确认关闭”，且不再把设备改回在库（S6 需求 10） |
| `PUT /api/devices/:id` | 允许更新 `location`，写设备时间线（`operation_logs` `entity_type = DEVICE`） | 不变 |
| `GET /api/device-history/:sn` | 补充出库、冲红、位置变更、借出归还事件 | 只读 |

### 通知分发（`backend/notify/dispatcher.ts`）

每分钟运行一次（`EMS_NO_LISTEN=1` 时不自动启动，测试调用 `runDispatcherOnce(now)`）：

1. **取事件**：读取 `domain_events.processed_at IS NULL`，按 `event_type` 找到启用的规则。
2. **定接收人**：规则 `receivers_json` 展开（`EVENT_RECEIVERS` 为事件自带接收人；`OWNER`、`SUBMITTER` 从合同取；角色、人员直接展开），去掉停用用户，去重。
3. **写消息**：每个接收人一条 `notifications`（`dedupe_key` 冲突即跳过）。
4. **建投递**：
   - 必达：微信投递 `send_after = now`；用户未绑定微信时直接建短信投递。
   - 普通：读个人偏好；免打扰时段内不建投递（由早报汇总）；否则建微信投递，`merge_key = user:category`，`send_after = now + 10 分钟`；同一 `merge_key` 已有 `WAITING` 投递时把消息 ID 追加进去，不新建。
5. **标记事件已处理**。以上 3～5 在一个短事务内完成。
6. **发送**：取 `WAITING` 且 `send_after <= now` 的投递，事务外调用渠道适配器；多条合并的生成汇总文案（“你有 3 份合同待审批，最早一份已超时 2 小时”）；成功写 `SENT`，失败按 1、5、30 分钟重试，第 3 次失败写 `FAILED`；必达消息微信最终失败时补建短信投递。

### 每日扫描（`backend/notify/scanRules.ts`）

每天 8:00 运行，按规则参数查询并写入 `domain_events`（`dedupe_key` 保证同一对象同一规则一天一次）：

| 规则 | 查询 |
|---|---|
| 维保 30 / 7 天内到期 | `devices.warranty_end_date` 或 `sales_contracts.warranty_end_date` 落在窗口内；接收人：合同负责人、运维负责人 |
| 借出 3 天内到期 / 逾期 | `loan_orders.status = 'ACTIVE'` 且 `due_date` 在窗口内或已过；接收人：出借合同负责人、库管 |
| 出借合同 7 天内到期 | `loan_contracts.status = 'ACTIVE'` 且 `end_date` 在窗口内 |
| 押金待退还 | `loan_contracts.status = 'COMPLETED'` 且 `deposit_status = 'RECEIVED'` |
| 维修工单未接单 | `repair_tickets.status_id = 'PENDING'` 且创建超过 N 小时（默认 4）；接收人：运维负责人。S6 上线后由维修时限事件（2 小时响应、升级）替代，本规则自动停用 |
| 维修中过久 | `status_id = 'PROCESSING'` 且接单超过 N 天（默认 3）；接收人：处理人、运维负责人 |
| 退货未处理 | `return_orders.status = 'PENDING'` 超过 N 天（默认 3）；接收人：库管 |

款项到期类由 S3 调度产生，流程类由 S2 调度产生，此处不重复。

### 早报与周报（`backend/notify/digest.ts`）

- 早报：每个工作日 8:30（S2 工作日历），对每位用户组装：S2 `GET /api/contract-tracking/digest` 的待办与卡住合同、S3 当日到期款项、昨晚免打扰期间未推送的消息条数与前 3 条标题；内容为空则不发。按普通消息投递，但不受免打扰与合并限制。
- 周报：每周一 9:00，对具有 `DEPT_HEAD` 角色的用户，取 S2 卡点看板摘要；微信 + 邮件。

### 渠道适配器（`backend/notify/channels/`）

```typescript
export interface ChannelAdapter {
  channel: 'WECHAT' | 'SMS' | 'EMAIL';
  available(): boolean;                                     // 环境变量是否配置
  canDeliver(user: UserContact): boolean;                   // 微信需 openid，短信需手机号，邮件需邮箱
  send(user: UserContact, msg: RenderedMessage): Promise<{ ok: boolean; provider_msg_id?: string; error?: string }>;
}
```

- `wechatMp.ts`：access_token 缓存（提前 5 分钟刷新，存内存与 `system_settings`）；按类别选模板（待办 / 到期 / 报修）；跳转链接 `EMS_PUBLIC_BASE_URL/mobile.html#<link_path>`。
- `sms.ts`：短信内容只含事项摘要与短链，不含金额。
- `email.ts`：周报 HTML。

### 微信绑定与 JS-SDK（`backend/mobile/wechat.ts`）

1. 手机端检测在微信内且未登录 → 跳转微信网页授权（`snsapi_base`）→ 回调 `GET /api/wechat/oauth/callback?code=` 换取 openid。
2. openid 已绑定用户 → 直接创建 `MOBILE` 会话（S1）。
3. 未绑定 → 跳转登录页，登录成功后 `POST /api/wechat/bind` 写 `users.wx_openid`（唯一）。
4. `GET /api/wechat/jssdk-config?url=` 返回 `wx.config` 签名，供 `scanQRCode`（`scanType: ['qrCode','barCode']`）与 `chooseImage` 使用；不在微信内时使用浏览器相机（`<input capture>`）与手动输入。

### 设备码（`shared/domain/deviceCode.ts`）

```typescript
// 内容：{EMS_PUBLIC_BASE_URL}/mobile.html#/d/{encodeURIComponent(sn)}?k={sig}
export function signDeviceCode(sn: string, secret: string): string;      // HMAC-SHA256 前 8 位 base32
export function parseScanText(text: string): { kind: 'DEVICE_CODE'; sn: string; sig: string } | { kind: 'RAW'; value: string };
export function verifyDeviceCode(sn: string, sig: string, secret: string): boolean;
```

- 登录用户扫码：`GET /api/scan/resolve?text=` → 设备码校验通过或原始文本按序列号精确匹配 → 返回设备 ID 与可执行操作。
- 未登录扫码：只有校验通过的设备码可以打开公开简卡，原始序列号不能。

### 公开接口（免登录，`/api/public/*`，S1 白名单）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/public/devices/:sn?k=` | 校验签名；返回白名单字段：型号名称、型号编码、序列号、所在单位（终端客户名称）、售后电话（系统设置），以及是否有进行中的报修 |
| POST | `/api/public/repairs` | `{ sn, k, symptom, description, reporter_name, reporter_phone, photos[] }`；限流：同手机号 1 小时 5 次；同设备 10 分钟内已有 `PUBLIC_SCAN` 待处理工单则返回该工单号；创建工单（`source = PUBLIC_SCAN`）、附件（`source = PUBLIC`）、事件；按规则发短信回执 |
| POST | `/api/public/attachments` | 公开报修照片上传，需携带同一 `sn` 与 `k`，单张 ≤ 5MB，24 小时内未关联工单的自动清理 |

报修推送接收人：数据范围包含该终端客户的运维工程师（S1 `user_data_scopes`），没有则为具有 `ENGINEER` 角色且为运维负责人的用户（系统设置“运维负责人”）。

### 手机业务接口（`backend/mobile/routes.ts`，需登录）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/mobile/home` | 首页聚合：待办分组（S2 任务、维修工单、待确认收款、跟进到期）、卡住合同数、7 天内款项、维保与借出到期 |
| GET | `/api/notifications?category=&unread=` | 消息中心分页 |
| POST | `/api/notifications/read` | `{ ids?: number[], all?: true }` |
| GET / PUT | `/api/me/notify-prefs` | 个人类别开关、免打扰时段 |
| GET / PUT | `/api/reminder-rules`、`/api/reminder-rules/:code` | `system.config.manage` |
| GET | `/api/wechat/oauth/callback`、POST `/api/wechat/bind`、`/api/wechat/unbind`、GET `/api/wechat/jssdk-config` | |
| GET | `/api/scan/resolve?text=` | 扫码解析 |
| GET | `/api/devices/by-sn/:sn/card` | 设备卡（按权限与金额权限裁剪） |
| POST | `/api/devices/:id/location` | `{ location, attachment_ids }` |
| POST | `/api/repairs/:id/accept` | 接单：`PENDING → PROCESSING`，`technician = 我`，`accepted_at` |
| POST | `/api/repairs/:id/progress` | 记录分类、原因、方案、配件、费用、照片 |
| POST | `/api/repairs/:id/complete` | 校验分类与结果说明，`completed_at` |
| POST | `/api/repairs/:id/reopen` | `{ reason }`；`COMPLETED → PROCESSING`，`reopen_count + 1` |
| GET | `/api/mobile/stock-tasks?direction=IN\|OUT` | 已审核且执行未完成的合同与明细剩余数量 |
| POST | `/api/device-labels` | 电脑端：`{ device_ids }` → 返回打印用 HTML（二维码 SVG 内联） |

所有手机端写请求带 `X-Request-Id`（客户端 UUID）；服务端在 `idempotency_keys` 命中时直接返回首次结果，记录保留 24 小时。

### 手机前端（`mobile/`）

| 路由 | 页面 | 说明 |
|---|---|---|
| `#/` | 首页 | 待办分组、卡住合同、到期提醒、快捷入口 |
| `#/messages` | 消息中心 | 类别筛选、全部已读 |
| `#/scan` | 扫一扫 | 微信扫码 / 相机 / 手动输入 → 设备卡或入库 |
| `#/task/:id` | 环节处理 | S2 任务；附件预览；拍照上传 |
| `#/contracts`、`#/contract/:type/:id` | 我的合同、合同详情 | 流程轴、款项、附件、催办、跟进、登记收款 |
| `#/d/:sn` | 设备卡 / 公开简卡 | 已登录显示完整卡；未登录显示简卡与报修 |
| `#/repair/new?sn=`、`#/repair/:id` | 报修、维修处理 | 草稿自动保存 |
| `#/stock/:direction`、`#/stock/:direction/:contractType/:id` | 出入库扫码 | 连续扫码、实时校验、本机暂存 |
| `#/loan`、`#/return-receive` | 借出、退货收货 | |
| `#/me` | 我的 | 代理设置、提醒设置、解绑微信、退出 |

底部导航：首页 ｜ 消息 ｜ 扫一扫（居中）｜ 合同 ｜ 我的。视觉沿用电脑端的颜色与字体变量，按钮高度 ≥ 44px。草稿与扫码暂存用 `localStorage`，键名带用户 ID。

### 权限

手机端不新增业务权限点，全部沿用 S1、S2、S3。新增：`notify.rules.manage` 并入 `system.config.manage`；“运维负责人”作为系统设置项指定人员。

## 数据模型

```typescript
// types.ts 追加
export type NotifyCategory = 'FLOW' | 'MONEY' | 'DEVICE' | 'SYSTEM';
export interface NotificationView {
  id: number; category: NotifyCategory; title: string; content: string;
  biz_type?: string | null; biz_no?: string | null; link_path: string; urgent: boolean;
  created_at: string; read_at?: string | null;
}
export interface MobileHome {
  todos: { overdue: TodoItem[]; today: TodoItem[]; other: TodoItem[] };
  stuck_contracts: number;
  money_due: Array<{ contract_no: string; partner_name: string; term_name: string; amount: number | null; plan_date: string; direction: 'IN' | 'OUT' }>;
  device_due: Array<{ sn: string; model_name: string; terminal_customer_name?: string | null; kind: 'WARRANTY' | 'LOAN'; due_date: string }>;
  unread: number;
}
export interface TodoItem { kind: 'FLOW_TASK' | 'REPAIR' | 'RECEIPT_CONFIRM' | 'FOLLOWUP'; id: number; title: string; sub: string; due_at?: string | null; sla: 'OK' | 'WARN' | 'OVERDUE'; link_path: string; urgent: boolean; }
export interface DeviceCard {
  id: number; serial_number: string; model_name: string; model_code?: string; status_id: string; status_name: string;
  customer_name?: string | null; terminal_customer_name?: string | null; location?: string | null;
  purchase_contract_no?: string | null; sales_contract_no?: string | null;
  warranty_end_date?: string | null; warranty_days_left?: number | null;
  open_repairs: Array<{ id: number; ticket_no: string; status_name: string; created_at: string }>;
  recent_repairs: Array<{ ticket_no: string; issue: string; result?: string | null; completed_at?: string | null }>;
  timeline: DeviceTimelineEvent[];
  actions: Array<'REPAIR' | 'PROCESS_REPAIR' | 'LOCATION' | 'LOAN' | 'LOAN_RETURN' | 'RETURN_RECEIVE' | 'INBOUND'>;
}
```

## 正确性属性

### Property 1: 合并不丢不并必达
*对任意* 同一用户的消息序列，合并后各投递包含的消息 ID 并集等于需要推送的普通消息集合，且任何必达消息都单独成一条投递。
**Validates: Requirements 7.2, 7.3**

### Property 2: 免打扰
*对任意* 时间点与用户免打扰设置，普通消息在免打扰时段内不产生投递，必达消息总是产生投递。
**Validates: Requirements 6.3, 7.1, 7.3**

### Property 3: 短信兜底只用于必达
*对任意* 消息与用户绑定状态，短信投递只在“必达且（未绑定微信或微信最终失败）”或用户主动开启该类别短信时产生。
**Validates: Requirements 4.2, 6.1, 6.2**

### Property 4: 每日提醒不重复
*对任意* 扫描执行次数，同一规则、同一对象、同一日期对同一用户最多产生一条消息。
**Validates: Requirements 5.1, 5.2**

### Property 5: 设备码防篡改
*对任意* 序列号与签名，`verifyDeviceCode` 仅在签名由同一密钥对该序列号生成时为真；改动序列号任一字符即失败。
**Validates: Requirements 12.2, 13.1**

### Property 6: 公开简卡字段白名单
*对任意* 设备数据，公开接口响应只包含白名单字段，不含合同、金额、客户联系人、内部备注。
**Validates: Requirements 13.1**

### Property 7: 幂等
*对任意* 相同 `X-Request-Id` 的重复提交，只产生一条业务记录，后续请求返回首次结果。
**Validates: Requirements 18.3**

### Property 8: 维修状态流转
*对任意* 操作序列，维修工单状态只在 `待处理 → 维修中 → 已完成` 与 `已完成 → 维修中`（重新打开）之间变化；完成时问题分类与结果说明非空。
**Validates: Requirements 14.2, 14.3, 14.4**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 微信已绑定其他账号 | 409 | 该微信已绑定 {姓名}，请先在电脑端解绑 |
| 设备码校验失败 | 404 | 二维码无效，请联系售后 |
| 公开报修过于频繁 | 429 | 提交太频繁，请稍后再试或致电售后 |
| 同设备已有报修 | 200 | 已有报修 {工单号} 正在处理（返回该工单） |
| 未填问题分类即完成 | 400 | 请先选择问题分类 |
| 重新打开未填原因 | 400 | 请填写重新打开的原因 |
| 扫码超出剩余数量 / 型号不符 / 设备不在库 | 400 | 透传 hyems 入库、出库校验提示 |
| 渠道未配置 | — | 不报错，消息只进消息中心，管理员页面显示渠道未配置 |

## 测试策略

- **属性测试**：Property 1～8（合并、免打扰、兜底、去重为纯函数；设备码签名；公开字段白名单；幂等中间件；维修状态机）。
- **API 集成测试**（`tests/mobile-notify.api.test.ts`）：S2 事件 → 消息与投递（渠道用测试替身记录调用）；合并窗口；免打扰并入早报；必达短信兜底；每日扫描生成维保、借出、维修提醒；公开报修（签名、限流、重复、短信回执）；维修接单 / 完成 / 重新打开；手机出入库调用现有接口并触发 S2；幂等。
- **手机端 E2E**：在 375×812 视口用浏览器自动化跑：扫码（手动输入）→ 设备卡 → 报修 → 接单 → 完成；首页待办 → 审批同意；连续扫码入库。
- **回归**：修改维修工单创建规则后，更新 `tests/repair-category.property.test.ts` 对应断言并保持其余测试通过。
