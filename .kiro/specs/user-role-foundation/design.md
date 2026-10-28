# 设计文档

## 概述

本设计为 hyems 增加用户体系。改动分四层：

1. **数据层**：新增部门、用户、角色、权限、数据范围、代理、会话 7 张表；给已有日志、财务、合同表补 `operator_id` 等列。
2. **规则层**：`shared/domain/permissions.ts`（权限点清单、内置角色、金额字段清单、判定函数），`shared/domain/org.ts`（上下级环检测、代理解析、数据范围组合）。
3. **接口层**：`backend/server.ts` 增加认证中间件 `authenticate`、权限中间件 `requirePermission`、数据范围过滤 `applyDataScope`、金额脱敏 `maskAmounts`；新增 `/api/auth/*`、`/api/users/*`、`/api/departments/*`、`/api/roles/*`、`/api/delegations/*`。
4. **前端**：登录页、`useStore` 增加 `currentUser`、按权限渲染菜单和按钮、用户与角色管理页。

不引入新的第三方依赖：密码哈希用 Node 内置 `crypto.scrypt`，会话令牌用 `crypto.randomBytes`。

## 架构

```mermaid
graph TB
    subgraph Frontend["前端"]
        Login["LoginPage.tsx"]
        Store["useStore.currentUser / permissions"]
        Guard["<Can perm=...> 组件"]
        UserAdmin["UserList / RoleList / DepartmentTree"]
    end
    subgraph Backend["后端 server.ts"]
        Auth["authenticate 中间件<br/>解析 Cookie → req.user"]
        Perm["requirePermission(code)"]
        Scope["applyDataScope(entity, sql)"]
        Mask["maskAmounts(entity, row)"]
        Routes["现有业务路由"]
    end
    subgraph Shared["shared/domain"]
        PermDef["permissions.ts"]
        Org["org.ts"]
    end
    Login --> Auth
    Store --> Guard
    Auth --> Perm --> Routes
    Routes --> Scope
    Routes --> Mask
    Perm --> PermDef
    Scope --> Org
    Guard --> PermDef
```

**请求处理顺序**：`cors(credentials)` → `express.json` → `authenticate`（白名单路径除外）→ 路由内 `requirePermission` → 入参校验 → 领域规则 → 派生计算 → 短事务写库 → `maskAmounts` → 响应。

## 组件和接口

### 新增数据库表

```sql
CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES departments(id),
    sort_order INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ACTIVE',          -- ACTIVE / DISABLED
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mobile TEXT NOT NULL UNIQUE,                    -- 登录名
    display_name TEXT NOT NULL,
    email TEXT,
    department_id INTEGER NOT NULL REFERENCES departments(id),
    title TEXT,                                     -- 岗位
    manager_id INTEGER REFERENCES users(id),        -- 直属上级
    status TEXT NOT NULL DEFAULT 'ACTIVE',          -- ACTIVE / DISABLED
    password_hash TEXT NOT NULL,                    -- scrypt 输出 hex
    password_salt TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 1,
    failed_login_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    last_login_at TEXT,
    wx_openid TEXT UNIQUE,                          -- S5 绑定微信时写入
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_department ON users(department_id);
CREATE INDEX IF NOT EXISTS idx_users_manager ON users(manager_id);

CREATE TABLE IF NOT EXISTS roles (
    code TEXT PRIMARY KEY,                          -- 大写下划线，如 FINANCE
    name TEXT NOT NULL,
    description TEXT,
    builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS role_permissions (
    role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
    permission_code TEXT NOT NULL,
    PRIMARY KEY (role_code, permission_code)
);

CREATE TABLE IF NOT EXISTS user_roles (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_code TEXT NOT NULL REFERENCES roles(code),
    PRIMARY KEY (user_id, role_code)
);

CREATE TABLE IF NOT EXISTS user_data_scopes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL,                       -- ALL / DEPT / DEPT_TREE / SELF / CUSTOMER / TERMINAL_CUSTOMER
    ref_id INTEGER,                                 -- CUSTOMER、TERMINAL_CUSTOMER 时为 companies.id
    UNIQUE (user_id, scope_type, ref_id)
);

CREATE TABLE IF NOT EXISTS user_delegations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    delegate_user_id INTEGER NOT NULL REFERENCES users(id),
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',          -- ACTIVE / CANCELLED
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_delegations_user ON user_delegations(user_id, status);

CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,                    -- sha256(token)
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client TEXT NOT NULL,                           -- PC / MOBILE
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    ip TEXT,
    user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON auth_sessions(user_id);
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `operation_logs`、`contract_logs`、`contract_versions` | `operator_id INTEGER` | 历史行为空 |
| `payment_records`、`receipt_records`、`invoice_records`、`deposit_records` | `operator_id INTEGER` | 同上 |
| `stock_movements` | `operator_id INTEGER` | 同上 |
| `purchase_contracts`、`sales_contracts` | `created_by_id INTEGER`、`owner_id INTEGER`、`approved_by_id INTEGER` | `owner_id` 即合同负责人，默认等于发起人；S2 合同跟踪与“合同负责人”处理人规则按它找人 |
| `loan_contracts`、`return_orders`、`loan_orders`、`one_time_purchases`、`repair_tickets` | `created_by_id INTEGER`、`owner_id INTEGER` | 供“仅本人”数据范围使用 |

表结构变更沿用 `initSchema` 现有写法：`CREATE TABLE IF NOT EXISTS` 与 `try { ALTER TABLE ... ADD COLUMN ... } catch {}`。

### 权限点清单（`shared/domain/permissions.ts`）

| 分组 | 权限点 | 说明 |
|---|---|---|
| 系统 | `system.user.manage` | 用户、部门、代理（他人） |
|  | `system.role.manage` | 角色与权限分配 |
|  | `system.config.manage` | 枚举字典、自定义字段、工作日历 |
|  | `system.log.view` | 操作日志 |
| 合同流程（S2） | `flow.config.manage` | 配置合同流程、工作日历 |
|  | `flow.intervene` | 干预在途合同：换处理人、跳过、退回 |
|  | `contract.owner.transfer` | 移交合同负责人 |
| 合作伙伴 | `partner.view` / `partner.edit` | |
| 产品 | `product.view` / `product.edit` | |
| 采购合同 | `purchase_contract.view` / `.create` / `.edit` / `.submit` / `.void` / `.change` | `.edit` 仅限草稿 |
| 销售合同 | `sales_contract.view` / `.create` / `.edit` / `.submit` / `.void` / `.change` | |
| 金额 | `contract.amount.view` | 见需求 8 |
| 财务 | `finance.payment.register`、`finance.receipt.register`、`finance.invoice.register`、`finance.confirm`、`finance.reverse` | `finance.confirm` 用于确认收款到账（S3） |
| 库存 | `stock.view`、`stock.inbound`、`stock.outbound`、`stock.reverse`、`device.view`、`device.edit` | `stock.reverse` 入库 / 出库冲红（S3） |
| 售后 | `repair.view` / `.edit`、`return.view` / `.edit` / `.process`、`loan.view` / `.edit`、`loan_contract.view` / `.edit`、`deposit.register` | |
| 仓储（S5） | `warehouse.manage`、`stock.transfer`、`stock.issue`、`stock.scrap`、`stock.stocktake.manage` | |
| 现场运维（S6） | `site.view`、`site.manage`、`site.acceptance`、`site.inspect`、`site.training` | |
| 其他 | `onetime.view` / `.edit`、`improvement.view` / `.edit`、`report.view` | |

> 后续规格（S2～S6）新增权限点时，在本文件追加，并同步给内置角色分配默认值。

### 内置角色默认权限

| 角色编码 | 名称 | 默认权限 | 默认数据范围 |
|---|---|---|---|
| `ADMIN` | 系统管理员 | 全部（不可修改） | 全部 |
| `DEPT_HEAD` | 部门负责人 | 全部业务查看与编辑、`flow.intervene`、`contract.owner.transfer`、`stock.reverse`、`report.view`、`contract.amount.view` | 本部门及下级 |
| `CONTRACT_OWNER` | 合同发起人 | 采购 / 销售合同全部、`contract.amount.view`、`finance.receipt.register`、`partner.*`、`product.view`、`stock.view`、`device.view` | 仅本人 |
| `FINANCE` | 财务 | 合同查看、`contract.amount.view`、`finance.*` | 全部 |
| `CASHIER` | 出纳 | 合同查看、`contract.amount.view`、`finance.payment.register` | 全部 |
| `APPROVER` | 审批人 | 合同查看（不含编辑） | 仅本人（经办可见） |
| `SEAL_KEEPER` | 印章管理员 | 合同查看 | 仅本人（经办可见） |
| `WAREHOUSE` | 库管 | `stock.*`（含 `stock.reverse`）、`device.*`、合同查看（无金额）、`return.process`、`loan.edit` | 全部 |
| `ENGINEER` | 运维工程师 | `device.*`、`repair.*`、`stock.view`、`loan.view` | 本部门 |
| `SITE_STAFF` | 项目驻场 | `device.view`、`repair.view`、`repair.edit`、销售合同查看（无金额） | 指定终端客户 |
| `READONLY` | 只读 | 全部 `.view`（不含金额） | 全部 |

### 数据范围判定

判定规则为纯函数 `shared/domain/org.ts` 的 `isRowInScope(entity, row, ctx)`；后端 `backend/auth/service.ts` 的 `RequestScope` 按请求缓存可见合同集合，提供列表过滤（`scopeFilter`）、设备分页 SQL 条件（`deviceScopeSql`），详情与子资源由 `backend/auth/middleware.ts` 的 `SCOPE_GUARDS` 统一返回 404。

| 实体 | 全部 | 本部门 / 本部门及下级 | 仅本人 | 指定客户 | 指定终端客户 |
|---|---|---|---|---|---|
| 采购合同 | 全部 | `created_by_id` 或 `owner_id` 属于部门内用户 | `created_by_id = me OR owner_id = me` | 不适用（恒假） | 不适用（恒假） |
| 销售合同 | 全部 | 同上 | 同上 | `customer_id = ref` | `terminal_customer_id = ref` |
| 设备 | 全部 | 关联合同在范围内 | 关联合同在范围内 | 关联销售合同 `customer_id = ref` | 关联销售合同或最近出库单的终端客户 = ref |
| 维修 / 退货 / 借出 / 出借合同 | 全部 | `created_by_id` 属于部门内用户 | `created_by_id = me OR owner_id = me` | `customer_id = ref` | `terminal_customer_id = ref` |

最终条件 = 各条范围条件 OR 起来，再 OR “我经办过的合同”（S2 的 `contract_flow_tasks.handler_id = me`）。

### 代理解析

```typescript
// shared/domain/org.ts
export function resolveActingHandler(
  userId: number,
  at: string,
  delegations: Array<{ user_id: number; delegate_user_id: number; start_at: string; end_at: string; status: string }>
): number {
  const active = delegations.find(
    (d) => d.user_id === userId && d.status === 'ACTIVE' && d.start_at <= at && at < d.end_at
  );
  return active ? active.delegate_user_id : userId;
}
```

不允许代理链（需求 6.2），所以只解析一层。

### 认证

- **密码**：`scrypt(password, salt, 64)`，salt 为 16 字节随机数；比较用 `timingSafeEqual`。
- **令牌**：`randomBytes(32).toString('base64url')`，库里只存 `sha256(token)`。
- **Cookie**：`ems_session=<token>; HttpOnly; SameSite=Lax; Path=/`；生产环境加 `Secure`。
- **CORS**：前端开发服务器 3000 访问 3001，`cors({ origin: 'http://localhost:3000', credentials: true })`；`services/api.ts` 的 `fetch` 加 `credentials: 'include'`。
- **续期**：每次请求更新 `last_seen_at`，`expires_at = last_seen_at + 8h（PC）/ 30d（MOBILE）`；为减少写库，与上次更新相差不足 5 分钟时不写。
- **白名单路径**：`POST /api/auth/login`、`GET /api/health`、`/api/public/*`（S6 扫码报修使用）。

### API 接口设计

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/auth/login` | 免登录 | `{ mobile, password, client }` → 设置 Cookie，返回 `currentUser` |
| POST | `/api/auth/logout` | 登录 | 撤销当前会话 |
| GET | `/api/auth/me` | 登录 | 当前用户、角色、权限点数组、数据范围、是否需改密 |
| POST | `/api/auth/change-password` | 登录 | `{ old_password, new_password }`；成功后撤销该用户其他会话 |
| GET | `/api/departments` | `system.user.manage` 或任意登录（只读树） | 部门树 |
| POST / PUT / DELETE | `/api/departments/:id` | `system.user.manage` | 需求 1.4、1.5 |
| GET | `/api/users` | 登录 | 筛选；非管理员只返回 `id / display_name / department / title / status`，供选人 |
| POST | `/api/users` | `system.user.manage` | 返回一次性初始密码 |
| PUT | `/api/users/:id` | `system.user.manage` | 不含密码、状态 |
| POST | `/api/users/:id/reset-password` | `system.user.manage` | 撤销其全部会话 |
| GET | `/api/users/:id/handover-preview` | `system.user.manage` | 需求 7.1：列出待办、负责合同、下属、代理 |
| POST | `/api/users/:id/disable` | `system.user.manage` | `{ task_receiver_id, contract_receiver_id, new_manager_id }`，事务内交接后停用 |
| POST | `/api/users/:id/enable` | `system.user.manage` | |
| GET / POST / PUT | `/api/roles`、`/api/roles/:code` | `system.role.manage` | 需求 2.2、2.3 |
| GET | `/api/permissions` | `system.role.manage` | 权限点清单（来自代码） |
| GET / POST | `/api/delegations` | 登录（本人）/ `system.user.manage`（他人） | 需求 6 |
| POST | `/api/delegations/:id/cancel` | 本人或管理员 | |

### 现有写接口的改造

1. 删除所有 `operator || 'Admin'` 写法，改为 `req.user.display_name`，并写 `operator_id = req.user.id`。
2. 共享 schema 中的 `operator` 字段保留为 `optional` 以兼容旧前端，但后端不再读取。
3. 合同创建接口写 `created_by_id = owner_id = req.user.id`；合同新增“合同负责人”字段，允许改为其他具有 `CONTRACT_OWNER` 或 `DEPT_HEAD` 角色的在职用户。
4. 路由权限集中登记在 `backend/auth/routePermissions.ts`，由认证中间件统一拦截（未登记的写接口仅系统管理员可用，测试检查全部接口均已登记）。下表为主要规则：

| 路由前缀 | GET | POST / PUT（创建、编辑） | 状态、执行类 |
|---|---|---|---|
| `/api/purchase-contracts` | `.view` | `.create` / `.edit` | `/audit-status`→`.submit` 或 `.void`；`/change`→`.change`；`/inbound`→`stock.inbound`；`/payments`→`finance.payment.register` |
| `/api/sales-contracts` | `.view` | `.create` / `.edit` | `/outbound`→`stock.outbound`；`/receipts`→`finance.receipt.register` |
| `/api/contracts/:id/invoices` | — | `finance.invoice.register` | |
| `/api/repairs`、`/api/returns`、`/api/loans`、`/api/loan-contracts`、`/api/onetime`、`/api/improvements` | `.view` | `.edit` | `/returns/:id/process`→`return.process`；`/deposit`→`deposit.register` |
| `/api/enums`、`/api/custom-fields` | 登录 | `system.config.manage` | |
| `/api/products`、`/api/companies` | `.view` | `.edit` | |

### 金额脱敏

`shared/domain/permissions.ts`：

```typescript
export const AMOUNT_FIELDS: Record<string, string[]> = {
  PURCHASE_CONTRACT: ['total_amount', 'goods_amount', 'adjustment_amount', 'paid_amount', 'invoiced_amount'],
  SALES_CONTRACT: ['total_amount', 'goods_amount', 'adjustment_amount', 'received_amount', 'receivable_amount', 'invoiced_amount', 'pending_invoice_amount'],
  CONTRACT_LINE: ['unit_price', 'amount'],
  PAYMENT_RECORD: ['amount'], RECEIPT_RECORD: ['amount'], INVOICE_RECORD: ['amount'],
  RETURN_ORDER: ['unit_price', 'suggested_deduction', 'actual_deduction', 'contract_deduction'],
  LOAN_CONTRACT: ['deposit_amount'], DEPOSIT_RECORD: ['amount'],
  ONE_TIME_PURCHASE: ['unit_price', 'amount'],
};
export function maskAmounts<T extends Record<string, unknown>>(entity: string, row: T, canView: boolean): T;
export function containsAmountField(entity: string, payload: Record<string, unknown>): boolean;
```

自定义字段中 `field_type = NUMBER` 且定义上标记 `is_amount = 1` 的也纳入脱敏（`custom_field_definitions` 新增 `is_amount INTEGER DEFAULT 0`）。

### 前端组件设计

| 组件 | 说明 |
|---|---|
| `LoginPage.tsx` | 手机号、密码；首次登录强制改密 |
| `store/useStore.ts` | 新增 `currentUser`、`permissions: Set<string>`、`hasPermission(code)`；应用启动调 `/api/auth/me`，401 时显示登录页 |
| `components/Can.tsx` | `<Can perm="purchase_contract.create">...</Can>`，无权限时不渲染 |
| `Layout.tsx` | 菜单项增加 `perm` 属性过滤；顶部显示当前用户、代理状态、退出 |
| `UserList.tsx` / `DepartmentTree.tsx` / `RoleList.tsx` | 管理页，放在“系统设置”分组 |
| `UserPicker.tsx` | 选人组件（按部门、姓名搜索，只列在职用户），S2 流程配置与转交复用 |
| `DelegationPanel.tsx` | 个人中心：设置、取消代理 |

`services/api.ts` 的本地降级（localStorage mock）在登录启用后只在 `EMS_AUTH_MODE=off` 构建中保留，避免绕过权限。

## 数据模型

```typescript
// types.ts 追加
export interface CurrentUser {
  id: number;
  display_name: string;
  mobile: string;
  department_id: number;
  department_name: string;
  title?: string;
  manager_id?: number | null;
  roles: string[];
  permissions: string[];
  data_scopes: Array<{ scope_type: DataScopeType; ref_id?: number | null; ref_name?: string }>;
  must_change_password: boolean;
  acting_delegation?: { delegate_user_id: number; delegate_name: string; end_at: string } | null;
}
export type DataScopeType = 'ALL' | 'DEPT' | 'DEPT_TREE' | 'SELF' | 'CUSTOMER' | 'TERMINAL_CUSTOMER';
export interface UserSummary { id: number; display_name: string; department_name: string; title?: string; status: 'ACTIVE' | 'DISABLED'; }
```

## 正确性属性

### Property 1: 权限判定为角色并集
*对任意* 用户及其角色集合，`hasPermission(user, p)` 为真当且仅当存在某角色包含 `p`（`ADMIN` 恒为真）。
**Validates: Requirements 2.4**

### Property 2: 上下级无环
*对任意* 部门树或上下级关系序列，经 `validateManagerAssignment` 接受的每一次设置之后，从任一用户沿 `manager_id` 上溯都能在有限步内终止。
**Validates: Requirements 1.3, 1.4**

### Property 3: 数据范围为并集且经办可见
*对任意* 数据范围组合与单据集合，`buildScopeFilter` 过滤结果 = 各范围单独过滤结果的并集 ∪ 用户经办的单据。
**Validates: Requirements 3.2, 3.4**

### Property 4: 代理解析
*对任意* 代理记录与时间点，`resolveActingHandler` 返回值为：存在有效代理（`ACTIVE` 且 `start_at <= t < end_at`）时为代理人，否则为本人；且结果永远不是另一位代理人的被代理人（无代理链）。
**Validates: Requirements 6.2, 6.3**

### Property 5: 操作人不可伪造
*对任意* 写请求体中的 `operator` 值，写入记录的 `operator_id` 恒等于会话用户 ID。
**Validates: Requirements 5.1, 5.2**

### Property 6: 金额脱敏完整
*对任意* 实体行，`maskAmounts(entity, row, false)` 的结果中 `AMOUNT_FIELDS[entity]` 所列字段全部为 `null`，其余字段与原行相等。
**Validates: Requirements 8.1**

### Property 7: 停用即失效
*对任意* 用户，停用或改密后，其全部会话的 `authenticate` 结果为 401。
**Validates: Requirements 4.4, 7.4**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 未登录 | 401 | 请先登录 |
| 会话过期 | 401 | 登录已过期，请重新登录 |
| 账号锁定 | 423 | 密码错误次数过多，请 X 分钟后再试 |
| 无权限 | 403 | 缺少权限：{权限名称} |
| 数据范围外 | 404 | 记录不存在 |
| 上级成环 | 400 | 不能把下级设为上级 |
| 停用前未交接 | 409 | 该用户还有 N 条待办、M 份负责中的合同，请先指定接手人 |
| 代理链 | 400 | 代理人在该时段已设置了自己的代理 |

## 测试策略

- **属性测试**（fast-check）：Property 1～6，放在 `tests/permission-*.property.test.ts`、`tests/org-*.property.test.ts`。
- **API 集成测试**：`tests/auth.api.test.ts` 覆盖登录、锁定、过期、改密撤销会话、403、404 数据范围、操作人写入、金额脱敏、停用交接。
- **现有测试兼容**：在测试公共初始化中设置 `EMS_AUTH_MODE=off`；新增一组测试在 `on` 模式下跑核心合同流程（创建、审核、入库、付款），确认权限接入后不回归。
