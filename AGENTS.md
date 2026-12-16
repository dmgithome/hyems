# AGENTS.md

This file provides guidance to AI agents when working with this repository.

---

## 业务规则 / 数值关系 / 刷新机制统一原则

### 适用范围

本节适用于所有合同、库存、退货、出借、财务、统计、仪表盘相关功能。后续新增模块也应遵循同样原则。

### 核心原则

**1. 规则只定义一次，禁止前后端各写一套**
- 所有跨字段校验、数值关系、状态迁移规则，必须沉淀到 `shared/` 下的纯函数规则层。
- 前端表单校验、后端写接口校验、自动化测试，必须复用同一套规则函数或同一套 schema。
- 如果发现同一业务规则同时存在于组件、接口、SQL 三处，必须优先收口。

**2. 可录入字段与派生字段必须分离**
- 用户可编辑的字段，只能是原始输入值，例如：数量、单价、日期、备注。
- 派生字段必须由系统统一计算，例如：金额、小计、剩余数量、执行进度、财务进度、建议抵扣金额。
- 派生字段禁止手工写库，除非明确有经过确认的业务要求。
- 合同域金额口径固定为：`合同总额 = 明细货值合计 + 调整项`。调整项必须显式建模为税费、运保费、服务费、其他费用、折扣等字段或结构，禁止用隐含差额解释总额。
- `paid_amount`、`received_amount`、`invoiced_amount`、`pending_invoice_amount`、`payment_progress_id`、`receive_progress_id`、`invoice_progress_id` 等聚合值，必须由记录表累加或统一重算得到，禁止人工直接覆盖。

**3. 写入链路固定为：入参校验 → 领域规则校验 → 派生值计算 → 短事务写库**
- 入参校验负责类型、必填、最小值、基本格式。
- 领域规则校验负责日期先后、数量上下限、关联关系、状态合法性、跨记录约束。
- 派生值计算必须在写库前完成。
- 事务中只允许数据库操作，禁止网络调用、长耗时计算、异步等待。
- 任何会影响合同总额、明细合计、已付款、已收款、已开票、已到票、待开票、剩余可执行数量的写操作，都必须先重算聚合值，再校验整单不变量。

**4. 后端必须作为最终校验入口**
- 前端校验只负责提升交互体验。
- 所有 create / update / process / close / inbound / outbound / deposit / receipt / payment / invoice 接口，必须在后端再次校验。
- 没有后端兜底的规则，不算落地完成。

**5. 刷新机制必须按“变更影响哪些读模型”来设计**
- 每个写操作都必须显式声明会影响哪些读模型，例如：合同列表、合同详情、库存、单据、设备、统计。
- 成功写入后，必须触发对应读模型失效，再由页面重取。
- 禁止依赖“用户手动刷新页面”来获得正确结果。

**6. 详情页/弹窗只持有实体 ID，不持有列表快照**
- 列表项对象只用于展示，不作为详情页长期事实来源。
- 详情页、详情弹窗、二级面板应根据实体 ID 取最新数据，或者从最新列表状态派生。
- 任何“打开详情后，列表已变，详情仍是旧值”的实现都需要修正。

**7. 数据一致性优先于页面联动**
- 如果校验规则与页面交互冲突，优先保证写库正确。
- 如果刷新逻辑复杂，先保证写入正确和读模型一致，再优化局部交互体验。

**8. 测试必须围绕不变量编写**
- 关键规则必须有测试覆盖。
- 测试重点包括：
  - 数量、金额、日期的边界条件
  - 状态迁移合法性
  - 派生值计算一致性
  - 写操作完成后的读模型一致性
- 修复 bug 时，应补上能覆盖该 bug 的测试。

**9. 所有单据必须具备统一审核状态与冻结门禁**
- 适用于合同、合同明细、入库单、出库单、退货单、借出单、出借合同、维修工单、一次性采购、财务登记单等所有业务单据。
- 单据生命周期统一使用 `DRAFT`、`PENDING_APPROVAL`、`APPROVED`、`REJECTED`、`VOID`。
- 单据进入 `APPROVED` 后，原始主单与原始明细必须冻结，禁止直接修改、删除、覆盖原值。
- 财务记录和执行记录采用追加式登记；录错后的处理方式使用冲销、红冲、反向单据或修正单，禁止直接改写已确认记录。

**10. 审核通过后的原始数据只能通过变更单修订并留痕**
- 原始单据需要修改时，必须创建变更单 / 修订单 / 新版本草稿。
- 变更流程必须保留：变更前快照、变更后内容、字段 diff、变更原因、提交人、审核人、提交时间、审核时间。
- 新版本审核通过后才可生效；旧版本必须保留为只读历史版本。
- 如果当前表结构还没有调整项字段、审核字段、版本字段或变更单表，视为模型未补齐，相关业务规则不能标记为已完成。

### 当前仓库的执行要求

- 新增或修改业务规则时，优先放入 `shared/` 规则层，再接入前端与后端。
- 新增或修改写接口时，必须同步梳理受影响的刷新域。
- 合同、库存、退货、出借、财务、统计这几个域，禁止继续增加散落在组件内部的隐式业务规则。
- 发现页面通过本地临时计算覆盖后端事实数据时，必须标记并收口。
- 合同主单、合同明细、付款、收款、发票、入库、出库相关接口，必须围绕“合同总额、明细合计、累计财务金额、累计执行数量”这一组不变量成套校验，不能只补其中一条。
- 任何合同类写接口成功后，都必须返回最新聚合值，至少覆盖主单、明细、财务记录、执行进度、统计汇总这些刷新域。

### 校验清单的执行规则

- 当前项目“哪些场景必须校验、每条校验的逻辑、当前是否已落地”，以 `/Users/dm/code/hyems/docs/validation-matrix.md` 为明细事实源。
- 任何新增或修改写接口时，必须同时检查并更新该清单。
- 每个写接口至少要明确 6 类内容：
  1. 必填校验
  2. 类型 / 枚举校验
  3. 关联关系校验
  4. 数值上下限 / 日期先后 / 状态迁移校验
  5. 派生值计算
  6. 成功后影响哪些刷新域
- 当前优先级最高的校验域：
  - 合同与合同明细
  - 入库 / 出库
  - 付款 / 收款 / 发票
  - 退货处理
  - 出借合同 / 借出单 / 押金
  - 一次性采购
- 如果某个写接口没有进入 `docs/validation-matrix.md`，视为校验设计未完成。

---

## 用户、角色与业务分工极简正交原则（小规模扁平团队铁律）

本公司规模小、管理扁平，**严禁设计大企业式的复杂角色路由、多层部门审批树或三维权限矩阵**。后续任何模块开发与改动必须严格遵守以下五条铁律，避免返工：

1. **用户（User）= 具体自然人**
   - 系统内一切“谁审批、谁办理、谁负责、谁执行、谁操作”必须直接指向在职真实用户 ID（`user_id`），展示姓名由系统派生。
   - **禁止使用自由文本手输内部员工姓名**（如维修技术员等），禁止将角色名混作人名。
2. **角色（Role）= 纯粹的菜单与操作权限包**
   - 角色只用于打包功能权限点（`Permission`）与默认数据范围（`default_scope`），决定“能看什么菜单、能点什么按钮、能不能看金额”。
   - **角色绝不参与流程流转，也绝不限制业务选人**。
   - 前后端鉴权**一律只查权限点（`Permission`），严禁硬编码角色编码（`Role Code`）**（仅 `ADMIN` 恒拥有全部权限），确保自定义角色与内置角色完全等价；严禁创建“审批人”“印章管理员”这类充当流程节点的伪角色。
3. **审批流程与业务分工 = 直接指定到人**
   - 合同审批/办理流程、仓储确认环节、合同负责人、医院默认工程师与驻场人员、仓库负责人、盘点人/复核人、维修技术员、提醒规则额外接收人等，**一律直接指定到具体人员**（或直观的单据上下文如“合同负责人本人 / 发起人直属上级 / 仓库负责人”）。
   - **严禁引入“按角色动态寻人审批”**，也**严禁在系统设置/提醒页里暗藏单点超级用户（如旧版 `ops_lead_user_id`）绕过 RBAC**。
4. **指派即放行（禁止两头重复配置，杜绝待办点开报 403/404）**
   - 凡在合同流程、仓储确认、休假代理或合同负责人中被直接指定给某人，系统自动放行其对该单据的查看与待办处理权限（审批环节自动可看该合同金额）。
   - 凡在医院「运维档案（`site_profiles`）」中被指定为默认工程师、驻场人员或报修受理人，`RequestScope` 自动派生并放行该医院（终端客户）的数据可见范围，**无需再去「用户与部门」重复配置终端客户范围**。
   - 凡单据创建人、负责人、当前处理人为本人（`isMine`），始终可见。
5. **离职停用一键全量交接**
   - 因为流程与分工全部直接指定到人，停用用户时必须全量扫描并一次性替换其在「在途待办、负责合同、直属下属、合同流程模板、仓储确认模板、医院运维档案、仓库负责人、周期盘点计划、提醒规则指定人员」中的全部引用，禁止留下指向已停用用户的死链。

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

---

## 生产部署与本地容器化验证规范

完整部署拓扑、目录说明与回滚步骤见 `docs/deployment.md`，一键上线脚本见 `scripts/deploy-prod.sh`。

### 1. 生产服务器关键信息（无敏感凭据）
- **线上域名**：`https://hyems.synv.fun`（PC 端 `/`、手机端 `/mobile` → `/mobile.html`、后端接口 `/api/`）
- **服务器 SSH 别名**：`racknerd-107-175-76-239`（RackNerd 服务器，登录用户 `bald`，具备免密 `sudo -n systemctl`）
- **远端目录与服务**：
  - 代码目录：`/opt/hyems/app`（前端构建产物 `/opt/hyems/app/dist` 由 Nginx `/etc/nginx/sites-available/hyems.synv.fun.conf` 托管）
  - 持久化数据：`/opt/hyems/data/ems.db`（WAL 模式）与 `/opt/hyems/data/uploads/`；在线备份目录 `/opt/hyems/backups/`
  - 环境密钥文件：`/opt/hyems/env`（权限 `0600`，**严禁读取打印、覆盖或提交到 Git**）
  - Systemd 服务：`hyems.service`（`tsx /opt/hyems/app/backend/server.ts`，监听 `127.0.0.1:18994`，健康检查 `/api/health`）

### 2. 本地验证与发布流程
- **本地验证**：若宿主机未全局安装 Node.js / pnpm，使用本机 Docker 容器与命名卷 `hyems_node_modules` 执行构建与测试：
  `docker run --rm -w /app -v "$PWD":/app -v hyems_node_modules:/app/node_modules node:22-bookworm-slim sh -c './node_modules/.bin/vite build && ./node_modules/.bin/vitest run'`
- **上线发布**（仅在用户明确要求上线/部署时执行）：
  1. 先完成测试与构建验证，提交并推送到 `origin/main`（`https://github.com/dmgithome/hyems.git`）；
  2. 执行 `bash scripts/deploy-prod.sh`（自动完成 SQLite `.backup` 热备 → `rsync` 同步代码 → 远端 `pnpm install --frozen-lockfile && pnpm build` → `sudo -n systemctl restart hyems.service` → 本机与公网 `/api/health` 核验）。

---

## Fail-Fast 与反过度防御

1. **异常立即报错**。必需数据缺失、配置缺失或无效、状态异常时，必须明确报错，禁止用 `[]`、`{}`、`null` 或默认假值静默掩盖错误。
2. **限制异常捕获范围**。禁止大范围 `try/catch`。仅在网络请求、磁盘 I/O、外部 API 调用、解析不可信数据等可能失败且能实际恢复或转换错误的边界捕获异常。捕获后必须处理、转换或重抛，禁止只记日志或吞错后继续执行。
3. **在入口校验一次**。对 Webhook、HTTP 请求等外部输入及环境变量，在各自入口用守卫子句（guard clause）一次完成校验，失败立即抛错。内部代码信任类型与调用契约，禁止冗余判空、层层使用 `?.` 或重复检查类型。
4. **按任务范围实现**。除非任务明确要求，禁止为兼容新旧字段添加双读回退、引入降级分支，或为一次性逻辑编写通用封装。

**前文示例与本节冲突时，以本节为准。**

- 测试结束后，逐项清理数据库文件及其 `-shm`、`-wal` 文件。仅在确认目标文件不存在（如 `ENOENT`）时可视为已清理，仍须继续清理其余文件。权限不足等其他删除错误必须保留，待逐项尝试完毕后显式上抛。
- 调试时读取 `db.inTransaction` 失败必须让错误向上传播，禁止照搬示例中只记日志、吞错继续的写法。
