# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 常用命令

> 包管理器：pnpm（仓库是 pnpm workspace，但目前只有根包 `.`）。

```bash
# 安装依赖
pnpm install

# 开发（需要 2 个进程）
EMS_ADMIN_MOBILE=手机号 EMS_ADMIN_PASSWORD=初始密码 pnpm dev:backend   # 首次启动（空用户表）需要；之后直接 pnpm dev:backend
pnpm dev:backend      # Express API: http://localhost:3001
pnpm dev              # Vite 前端: http://localhost:3000

# 构建 / 预览
pnpm build
pnpm preview

# 测试（Vitest）
pnpm test             # 等价于：vitest --run
pnpm test:watch        # 等价于：vitest

# 跑单个测试文件 / 按用例名过滤
pnpm vitest --run "tests/contracts.api.test.ts"
pnpm vitest --run -t "sales flow" "tests/contracts.api.test.ts"

# TypeScript 类型检查（仓库未提供 lint 脚本）
pnpm tsc -p "tsconfig.json" --noEmit

# 生产环境一键发布（RackNerd: racknerd-107-175-76-239 -> https://hyems.synv.fun，详见 docs/deployment.md）
bash scripts/deploy-prod.sh
```

> 若开发机宿主机未安装 Node.js / pnpm，可用本机 Docker 容器 + 命名卷 `hyems_node_modules` 运行：`docker run --rm -w /app -v "$PWD":/app -v hyems_node_modules:/app/node_modules node:22-bookworm-slim sh -c './node_modules/.bin/vite build && ./node_modules/.bin/vitest run'`。

## 环境变量（本地开发常用）

前端（Vite）：
- `GEMINI_API_KEY`：在 `.env.local` 配置；Vite 会通过 `vite.config.ts` 把它注入到前端的 `process.env.API_KEY` / `process.env.GEMINI_API_KEY`。

后端（Express / SQLite）：
- `PORT`：后端监听端口（默认 `3001`）。
- `EMS_DB_PATH`：SQLite 文件路径；不设时默认使用 `backend/ems.db`。支持 `:memory:`。
- `EMS_NO_LISTEN=1`：禁止 `backend/server.ts` 启动时自动 `listen`（主要给测试用）。
- `EMS_SEED_DEMO_DATA=1`：对“新库”写入 demo 数据（按需开启）。
- `EMS_ADMIN_MOBILE` / `EMS_ADMIN_PASSWORD`：用户表为空时据此创建系统管理员（密码至少 8 位、含字母和数字）；登录模式下未设置会拒绝启动。
- `EMS_AUTH_MODE=off`：仅测试用，以内置用户 `Admin`（全部权限）放行全部请求；默认登录模式。`vite.config.ts` 的 `test.env` 已为测试设置为 `off`，需要登录的测试文件（如 `tests/auth.api.test.ts`）在导入后端前改为 `on`。
- `EMS_CORS_ORIGIN`：允许携带 Cookie 直连后端的前端来源（逗号分隔，默认 `http://localhost:3000`）；开发时前端经 Vite 代理同源访问 `/api`，一般不需要。
- `EMS_API_TARGET`（前端 `.env.local`）：Vite 代理 `/api` 的目标，默认 `http://localhost:3001`。
- `EMS_UPLOAD_DIR`：附件存放目录（默认 `backend/uploads`，已在 `.gitignore`）。
- 手机端与通知（S4）环境变量，未配置的渠道自动跳过、消息只进消息中心：
  - `EMS_PUBLIC_BASE_URL`：对外 HTTPS 地址（微信回调、推送跳转、设备二维码）。
  - `EMS_WX_APPID` / `EMS_WX_SECRET`：微信服务号；`EMS_WX_TEMPLATE_TODO` / `EMS_WX_TEMPLATE_DUE` / `EMS_WX_TEMPLATE_REPAIR`：待办、到期、报修三个模板；`EMS_WX_TEMPLATE_KEYS`：模板关键词（标题,内容,时间，默认 `thing1,thing2,time3`）。
  - `EMS_SMS_PROVIDER`（`aliyun` 或 `console`）、`EMS_SMS_KEY`、`EMS_SMS_SECRET`、`EMS_SMS_SIGN`、`EMS_SMS_TEMPLATE_TODO`、`EMS_SMS_TEMPLATE_RECEIPT`（模板变量 `content`）。
  - `EMS_SMTP_URL`、`EMS_SMTP_FROM`：周报邮件。
  - `EMS_QR_SECRET`：设备码签名密钥；不设置时首次启动生成并存在 `system_settings.qr_secret`（换密钥会使已贴标签失效）。
- 合同流程（S2）代码在 `backend/flow/`：引擎 `engine.ts`（审批、办理、自动环节、逆向流程、不卡壳）、视图 `views.ts`（当前环节、流程轴、跟踪、看板）、调度 `scheduler.ts`（预警、超时、转交、代理、跟进，每 5 分钟）、接口 `routes.ts`；规则在 `shared/domain/contractFlow.ts`、`shared/domain/workCalendar.ts`。合同审核状态只能经由流程变化（`PUT .../audit-status` 只保留作废）；入库、出库、收付款、发票要求合同已审核；执行类写接口成功后调用 `flowEngine.recheckAuto`。测试里用 `tests/helpers/flow.ts` 的 `approveContractViaFlow` 让合同审核通过。
- 款项、附件与更正（S3）：款项读写与分摊视图 `backend/finance/service.ts`（分摊在读取时计算，不改写记录）、冲销 / 红冲 / 收款确认 / 系统设置 / 到期提醒 `backend/finance/routes.ts`、出入库冲红 `backend/stock/reversal.ts`、附件 `backend/flow/attachments.ts`（multer，`file` 字段）；规则在 `shared/domain/paymentTerms.ts`、`shared/domain/reversal.ts`。已确认的财务与执行记录只追加：错了用负数记录（`record_kind = 'REVERSAL'`）或反向单据更正，不改不删原记录；收款合计只计 `confirm_status = 'CONFIRMED'`。
- 手机端与通知（S4）：通知中心 `backend/notify/`（`dispatcher.ts` 事件 → 规则 → 消息 → 投递，`scanRules.ts` 每日扫描，`digest.ts` 早报 / 周报，`channels.ts` 微信 / 短信 / 邮件适配器，测试用 `setChannelAdapters` 换成替身）；手机与公开接口 `backend/mobile/`（`repairs.ts` 维修工单创建与状态流转，电脑端接口也走这里；`wechat.ts` 授权与绑定；`idempotency.ts` 按 `X-Request-Id` 去重）；手机 H5 是第二个入口 `mobile.html` + `mobile/`（hash 路由，不依赖电脑端 store）。规则在 `shared/domain/notify.ts`、`deviceCode.ts`、`repairFlow.ts`。新业务事件用 `emitEvent` 写 `domain_events`，再在 `REMINDER_RULE_SEEDS` 加规则和 `renderNotification` 文案；`EMS_NO_LISTEN=1` 时不启动通知调度，测试用 `runDispatcherOnce(now)` / `runNotifyScan` / `runDigest` 指定时间驱动。
- 仓储作业（S5）：写库存只经 `backend/warehouse/ledger.ts` 的 `postStockDocument`（入库、出库、借出 / 归还、验收、调拨、领用、报废、盘点调整都走这里；通用冲红 `reverseDocument`）；设备与数量余额的每次变化由触发器写 `stock_serial_moves` / `stock_qty_moves`，盘点按这些记录还原“扫码时刻的账面”。仓库是主数据（`warehouses`，预置主仓 `WH-001`、在途、待检区、不合格区、维修区；后四个不计入可用）；数量物料余额在 `stock_balances`。服务：`backend/warehouse/service.ts`（仓库、库存查看、验收、预留、调拨、领用、报废）、`backend/stocktake/service.ts`（盘点、周期、年度资产核对）、`backend/confirm/engine.ts`（报废 / 让步接收 / 盘点差异的确认环节，复用 S2 处理人与时限规则）、`backend/warehouse/jobs.ts`（定时提醒；`EMS_NO_LISTEN=1` 时不启动，测试用 `runWarehouseJobsAt(now)`）。规则在 `shared/domain/inventory.ts`、`stocktake.ts`、`confirmFlow.ts`。旧接口按名称传 `warehouse` 时对不上的仓库归入默认总仓；测试里按名称入库前先 `POST /api/warehouses` 建仓。库位管理有开关 `system_settings.bin_management`（`'1'` 启用，默认不启用：库存只分仓库，`GET/PUT /api/system-settings/bin-management`）：不启用时库存账把库位一律记 0、数量按仓库合计扣减、移库 409、盘点只比仓库、接口不返回库位编码；前端用 `hooks/useBinManagement.ts`（手机端 `mobile/lib.ts` 的 `useBinManagement`）隐藏库位。要测库位的测试先 `PUT /api/system-settings/bin-management { enabled: true }`。
- 序列号录入与整单出入库（WP4）：规则在 `shared/domain/serialEntry.ts`（拆分粘贴 / 扫码内容、设备二维码网址取 SN、按场景 `in / out / stock / returned / any` 判断 `serialVerdict`）；查询接口 `POST /api/devices/lookup`（`backend/warehouse/lookup.ts`）；采购入库 / 销售出库的逐行校验与写库存在 `backend/stock/contractExec.ts`（单行 `/inbound`、`/outbound` 与整单 `/inbound-batch`、`/outbound-batch` 共用，整单一张多行单据、任一行不通过整单不写）。电脑端录 SN 用 `components/SerialInput.tsx`（value 只含可用的 SN，`onValidityChange` + `serialEntryBlockMessage` 拦住提交；`single` 模式 + `onResolved` 带出设备信息），从库存选设备用 `components/DevicePickerDialog.tsx`（`GET /api/devices` 的 `available` / `unreserved` / `order=fifo` 等筛选）；整单弹窗 `components/warehouse/ContractExecModal.tsx`。
- 现场运维（S6）：服务在 `backend/site/`（`setupSite` 由 server.ts 调用）：运维档案与运行状态 `profiles.ts`、院方确认 `confirm.ts`（巡查、维修、验收共用；短信 token 只存哈希）、检查项 / 计划 / 巡查养护记录 / 异常 `maintenance.ts`、安装验收 `acceptance.ts`、维修时限与现场 / 返厂 `repairOps.ts`、培训考核与 SPD 核查 `training.ts`、看板 / 证据包 / 月报 / 台账 `reports.ts`（ZIP 用 `zip.ts`，无新依赖）、调度 `scheduler.ts`（`EMS_NO_LISTEN=1` 时不启动，测试用 `runSiteJobs(now)`；服务实例 `siteServices` 供测试直接驱动调度）。设备有两套状态：库存状态 `status_id`（S5 库存账）与运行状态 `operation_status`（待安装 / 试运行 / 在用 / 停用 / 已撤出）；维修工单 `repair_mode`：现场维修不改库存，返厂维修经库存账进维修区、按去向完成。医院（终端客户）只有一个来源：`companies` 中 `type_code='TERMINAL_CUSTOMER'` 的记录，经 `terminal_customer_links` 关联客户（现场运维、合同、借出、出借合同、现场备件仓、数据范围都用这个 id；引用统计在 `backend/terminalCustomers.ts`）；旧表 `terminal_customers` 保留不删，只有启动迁移 `backend/migrate-terminal-customers.ts`（`unifyTerminalCustomers`：迁移未迁移的旧行并改写各表引用、出借合同外键改指 `companies`）读取。规则在 `shared/domain/siteOps.ts`、`repairSla.ts`、`assessment.ts`，示例配置 `siteSeeds.ts`。
- 期初数据导入（WP3）：`backend/import/`（`setupImport` 由 server.ts 调用）：模板与读取上传文件（exceljs，仅后端；电脑端粘贴按 TSV 在浏览器解析）`service.ts`、接口 `routes.ts`（权限 `system.data.import`）、导入批次表 `schema.ts`；规则（列定义、表头对列、格式校验、合同分组）在 `shared/domain/openingImport.ts`。类别按顺序：物料 → 合作伙伴与医院 → 在库设备 → 数量库存 → 未执行完的合同 → 医院在用设备；预览逐行标错，导入时在一个事务内重新预览、有错整批不写。库存只经 `postStockDocument`（`OPENING` 期初入库、`OPENING_OUT` 期初在用）；合同经 `createPurchaseContract` / `createSalesContract` 建草稿，再由 `flowEngine.importApproved` 变为已审核，已执行数量另记 `opening_*`（冲红不低于期初），已收付款、发票写 `record_kind = 'OPENING'` 记录后重算聚合；在用设备经 `ProfileService.applyOperation` 走到在用并 `generatePlans`。新增类别：在 `OPENING_IMPORT_KINDS` 加列定义，在 `ImportService` 加 analyze / write。
- 用户体系代码在 `backend/auth/`：路由权限表 `routePermissions.ts`、认证 / 权限 / 数据范围 / 金额脱敏中间件 `middleware.ts`、组织接口 `routes.ts`。新增接口必须在路由权限表登记（`tests/auth.api.test.ts` 会检查）；写库时操作人用 `actorName()` / `actorId()`，不要读请求体 `operator`。
  - **用户与角色极简正交铁律（小规模团队，严禁过度设计）**：
    1. **用户（User）= 具体自然人**，所有业务人员字段（含维修技术员等）必须绑定 `user_id`，禁止自由文本手输内部员工姓名；
    2. **角色（Role）= 纯菜单与操作权限包**（含 `default_scope`），**绝不参与审批流转、绝不卡业务选人**；前后端鉴权**只查权限点（`Permission`），严禁硬编码 `role_code`**（仅 `ADMIN` 特例拥有全部权限），不设“审批人/印章管理员”等伪角色，不设 `ops_lead_user_id` 等隐藏单点超级用户；
    3. **审批流程与业务分工一律直接指定到人**（或单据负责人/直属上级/仓库负责人）；
    4. **指派即放行**：被流程/确认/代理/负责人指派的单据自动对处理人放行查看（不报 403/404），在 `site_profiles` 被指派为医院默认工程师/驻场/受理人自动派生该医院数据范围（无需在用户管理重复配置）；
    5. **停用用户全量交接**：一次性扫描并替换在途待办、负责合同、下属、流程/确认配置、医院档案、仓库负责人、盘点计划与提醒规则中的全部人员引用。

## 架构总览（先看这一段就能开工）

本仓库是一个“前端 Vite + 后端 Express + SQLite”的一体化项目：
- 前端：React 单页应用（不使用 React Router，而是用 `activeTab` 做模块切换）。
- 后端：单文件 `backend/server.ts` 承载 API + 数据库 schema 初始化/迁移。
- 共享层：`shared/` 下的 Zod schema 既给前端表单/类型推导用，也给后端入参校验用。

### 前端入口与页面切换
- 入口链路：`index.html` → `index.tsx` → `App.tsx`。
- `App.tsx` 维护 `activeTab`，渲染对应业务模块组件；`components/Layout.tsx` 提供侧边栏并触发 `onTabChange`。

### 前端数据访问：`services/api.ts`
- 统一封装 `fetch`，并导出 `api.*` 方法供各组件调用。
- API base URL 目前是常量：`http://localhost:3001/api`。
- “后端不可达”降级：当 `fetch` 彻底失败（例如连接被拒）时，自动切换到 localStorage 的 mock 数据（便于纯前端演示/开发）。注意：如果后端返回了 4xx/5xx，会直接抛错，不会走 mock。

### 后端：Express + SQLite（`backend/server.ts`）
- DB：`better-sqlite3` 直连 SQLite；启动时会设置 WAL、foreign_keys。
- Schema / Migration：主要通过 `initSchema()` 在代码里 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE` 完成（而不是依赖独立 migration 工具）。
- 路由：大量 `app.get('/api/...')` / `app.post('/api/...')` 直接定义在同一个文件里（没有拆分 router）。
- 测试/复用：文件末尾导出 `startServer/stopServer/closeDb`，并用 `EMS_NO_LISTEN` 控制是否自动启动监听。

### 共享 schema：`shared/schemas/**`
- 目前合同/出入库/财务相关入参以 `shared/schemas/contract/index.ts` 为“唯一事实来源”，后端与前端复用它来减少字段漂移。

### 测试（`tests/`）
- 使用 Vitest。
- 多数是"API 集成测试"风格：测试会设置 `EMS_DB_PATH` 指向临时 sqlite 文件，并设置 `EMS_NO_LISTEN=1`，再通过 `startServer(0)` 启动随机端口进行请求验证。

---

## SQLite 编码规范（防止数据库锁死）

### 核心原则

**1. 连接管理三大铁律**
- ✅ 使用单一连接实例（better-sqlite3 是同步的，支持多线程但需正确管理）
- ✅ 连接初始化时立即设置 WAL 模式和超时
- ✅ 避免在事务中执行耗时操作

**2. 事务处理黄金法则**
```typescript
import Database from "better-sqlite3";

// ❌ 错误示范：事务中执行耗时操作
function badTransaction(db: Database.Database) {
    const insert = db.prepare("INSERT INTO users (name) VALUES (?)");
    const update = db.prepare("UPDATE stats SET count = count + 1");

    const trx = db.transaction(() => {
        insert.run("Harry");
        // 危险！耗时操作在事务中
        heavyComputation();  // 阻塞其他写操作
        callExternalAPI();   // 可能超时
        update.run();
    });

    trx();
}

// ✅ 正确示范：事务外处理耗时操作
function goodTransaction(db: Database.Database) {
    // 1. 先完成耗时操作
    const result = heavyComputation();
    const apiData = callExternalAPI();

    // 2. 快速执行事务
    const insert = db.prepare("INSERT INTO users (name, data) VALUES (?, ?)");
    const update = db.prepare("UPDATE stats SET count = count + 1");

    const trx = db.transaction((name: string, data: any) => {
        insert.run(name, JSON.stringify(data));
        update.run();
    });

    trx("Harry", { result, apiData });
}
```

### better-sqlite3 最佳实践

**规范 1：连接初始化（启用 WAL 模式）**

在 `backend/server.ts` 中：
```typescript
import Database from "better-sqlite3";
import path from "path";

// 初始化数据库连接
const dbPath = process.env.EMS_DB_PATH || path.join(__dirname, "ems.db");
const db = new Database(dbPath);

// ✅ 立即设置 WAL 模式和优化参数
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("busy_timeout = 30000");  // 30秒超时
db.pragma("foreign_keys = ON");
db.pragma("cache_size = -64000");    // 64MB 缓存

console.log("SQLite WAL mode enabled:", db.pragma("journal_mode", { simple: true }));

// Schema 初始化
function initSchema(db: Database.Database) {
    // 使用事务批量创建表
    const createTables = db.transaction(() => {
        db.exec(`
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                created_at INTEGER DEFAULT (unixepoch())
            );

            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                status TEXT DEFAULT 'pending',
                created_at INTEGER DEFAULT (unixepoch()),
                FOREIGN KEY (user_id) REFERENCES users(id)
            );

            CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
            CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
        `);
    });

    createTables();
}

initSchema(db);
```

**规范 2：使用事务处理批量操作**
```typescript
// ✅ 正确：批量插入使用事务
app.post("/api/users/batch", (req, res) => {
    const users = req.body.users as Array<{ name: string; email: string }>;

    try {
        const insert = db.prepare("INSERT INTO users (name, email) VALUES (?, ?)");

        // 使用事务包装批量操作
        const insertMany = db.transaction((users) => {
            for (const user of users) {
                insert.run(user.name, user.email);
            }
        });

        insertMany(users);
        res.json({ success: true, count: users.length });
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

// ❌ 错误：不使用事务的批量操作（非常慢且可能锁冲突）
app.post("/api/users/batch-bad", (req, res) => {
    const users = req.body.users;
    const insert = db.prepare("INSERT INTO users (name, email) VALUES (?, ?)");

    // 每次 run() 都是独立事务！性能极差
    for (const user of users) {
        insert.run(user.name, user.email);
    }

    res.json({ success: true });
});
```

**规范 3：API Handler 中的正确模式**
```typescript
// ✅ 正确：先处理业务逻辑，再快速写库
app.post("/api/orders/:id/complete", async (req, res) => {
    const orderId = parseInt(req.params.id);

    try {
        // 1. 先调用外部服务（事务外）
        const externalResult = await callPaymentGateway(orderId);

        // 2. 验证结果
        if (!externalResult.success) {
            return res.status(400).json({ error: "Payment failed" });
        }

        // 3. 快速执行数据库事务
        const updateOrder = db.prepare(`
            UPDATE orders
            SET status = ?, payment_ref = ?, completed_at = unixepoch()
            WHERE id = ?
        `);

        const updateInventory = db.prepare(`
            UPDATE products
            SET stock = stock - (SELECT quantity FROM order_items WHERE order_id = ?)
            WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ?)
        `);

        const trx = db.transaction((orderId: number, paymentRef: string) => {
            updateOrder.run("completed", paymentRef, orderId);
            updateInventory.run(orderId, orderId);
        });

        trx(orderId, externalResult.ref);
        res.json({ success: true });
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

// ❌ 错误：事务中调用外部 API
app.post("/api/orders/:id/complete-bad", async (req, res) => {
    const orderId = parseInt(req.params.id);

    const trx = db.transaction(async (orderId: number) => {
        // 危险！事务中有异步操作和外部调用
        const result = await callPaymentGateway(orderId);  // 可能超时
        db.prepare("UPDATE orders SET status = ? WHERE id = ?")
          .run("completed", orderId);
    });

    trx(orderId);
    res.json({ success: true });
});
```

**规范 4：准备语句复用**
```typescript
// ✅ 正确：复用 prepared statements
class UserService {
    private db: Database.Database;
    private insertStmt: Database.Statement;
    private findByEmailStmt: Database.Statement;

    constructor(db: Database.Database) {
        this.db = db;
        // 准备语句可以被多次复用
        this.insertStmt = db.prepare("INSERT INTO users (name, email) VALUES (?, ?)");
        this.findByEmailStmt = db.prepare("SELECT * FROM users WHERE email = ?");
    }

    createUser(name: string, email: string) {
        try {
            const info = this.insertStmt.run(name, email);
            return { id: info.lastInsertRowid };
        } catch (error: any) {
            if (error.code === "SQLITE_CONSTRAINT") {
                throw new Error("Email already exists");
            }
            throw error;
        }
    }

    findByEmail(email: string) {
        return this.findByEmailStmt.get(email);
    }
}

// 创建服务实例
const userService = new UserService(db);

// API 路由中使用
app.post("/api/users", (req, res) => {
    try {
        const result = userService.createUser(req.body.name, req.body.email);
        res.json(result);
    } catch (error: any) {
        res.status(400).json({ error: error.message });
    }
});
```

**规范 5：测试中的数据库管理**
```typescript
// tests/api.test.ts
import { describe, it, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

describe("API Tests", () => {
    let db: Database.Database;
    let testDbPath: string;

    beforeEach(() => {
        // 每个测试使用独立的临时数据库
        testDbPath = path.join(__dirname, `test-${Date.now()}.db`);
        db = new Database(testDbPath);

        // 设置 WAL 模式
        db.pragma("journal_mode = WAL");
        db.pragma("busy_timeout = 30000");

        // 初始化 schema
        initSchema(db);
    });

    afterEach(() => {
        // 清理：关闭连接并删除文件
        db.close();
        try {
            fs.unlinkSync(testDbPath);
            fs.unlinkSync(`${testDbPath}-shm`);
            fs.unlinkSync(`${testDbPath}-wal`);
        } catch (e) {
            // 文件可能不存在
        }
    });

    it("should create user", () => {
        const insert = db.prepare("INSERT INTO users (name, email) VALUES (?, ?)");
        const result = insert.run("Test User", "test@example.com");
        expect(result.lastInsertRowid).toBe(1);
    });
});
```

### 完整检查清单

```
✅ 连接初始化时设置 PRAGMA journal_mode=WAL
✅ 设置 PRAGMA busy_timeout=30000（30秒）
✅ 批量操作使用 db.transaction() 包装
✅ 事务中只做数据库操作，不做耗时计算
✅ API Handler 先完成外部调用，再执行数据库事务
✅ 复用 prepared statements 提高性能
✅ 捕获 SQLITE_CONSTRAINT 等特定错误
✅ 测试中每个用例使用独立数据库
✅ 避免在事务中使用 async/await（better-sqlite3 是同步的）
✅ 程序退出前调用 db.close()
```

### 调试锁问题

```typescript
// 检查数据库状态
function checkDbStatus(db: Database.Database) {
    console.log("Journal mode:", db.pragma("journal_mode", { simple: true }));
    console.log("Busy timeout:", db.pragma("busy_timeout", { simple: true }));
    console.log("Foreign keys:", db.pragma("foreign_keys", { simple: true }));

    // 检查当前事务状态（experimental）
    try {
        console.log("In transaction:", db.inTransaction);
    } catch (e) {
        console.log("Transaction status unavailable");
    }

    // 获取表列表
    const tables = db.prepare(`
        SELECT name FROM sqlite_master WHERE type='table'
    `).all();
    console.log("Tables:", tables);
}

// 启用详细日志（开发环境）
if (process.env.NODE_ENV === "development") {
    db.function("log", (msg: string) => {
        console.log("[SQLite]", msg);
    });
}
```

### 常见错误与解决方案

**错误 1: "database is locked"**
```typescript
// 原因：超时时间太短或事务中有阻塞操作
// 解决：增加 busy_timeout 并检查事务内容
db.pragma("busy_timeout = 30000");  // 30秒
```

**错误 2: "SQLITE_CONSTRAINT: UNIQUE constraint failed"**
```typescript
// 解决：捕获并友好提示
try {
    insert.run(name, email);
} catch (error: any) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        throw new Error("该邮箱已被注册");
    }
    throw error;
}
```

**错误 3: WAL 文件过大**
```typescript
// 定期 checkpoint
setInterval(() => {
    db.pragma("wal_checkpoint(TRUNCATE)");
    console.log("WAL checkpoint completed");
}, 3600000);  // 每小时
```

### 导致锁死的三大常见错误

1. **忘记设置 WAL 模式和 busy_timeout**（默认值太保守）
2. **事务中执行 async 操作或外部 API 调用**（better-sqlite3 是同步的，不支持事务中的异步）
3. **测试中不清理数据库文件**（WAL/SHM 文件残留导致锁）

遵循以上规范，hyems 项目的 SQLite 锁死问题将不会出现！

### SQLite 常见问题速查
1. **缺失索引**：没有为常用字段（如 `user_id`、`order_id`、`product_id`）建索引会让 `better-sqlite3` 查询变得非常慢。批量查询时考虑覆盖索引 `CREATE INDEX ... ON orders(user_id, status)`。
2. **SELECT * 与 N+1 查询**：在 API 中返回全部字段会增加 IO；如果在循环里按 `user_id` 逐个查询会触发 N+1，优先使用 JOIN/IN 查询一次解决多个关联。
3. **数据类型混用**：keep 日期统一为 Unix 时间戳（INTEGER），布尔用 0/1 并配 `CHECK`，不要同时写入字符串和数字，否则排序和比较会出错。
4. **写入并发限制**：better-sqlite3 本身是同步的，即使 WAL 模式也只能串行写操作。多个后台任务要通过调度串行化或建立写队列，避免同时触发事务。
5. **外键与 ALTER TABLE 限制**：`db.pragma("foreign_keys = ON")` 必须在每次打开连接时调用；SQLite 不支持 DROP COLUMN/ADD CONSTRAINT，复杂变更需新表+导入。
6. **维护与备份**：启用 WAL 后会生成 `db-wal`/`db-shm`，备份时一定要 checkpoint 再复制这些文件，未 checkpoint 的 WAL 会阻止复制；删除大量数据后用 `VACUUM` 回收空间。

掌握这些问题，才能在开发或调试时更快发现瓶颈。
