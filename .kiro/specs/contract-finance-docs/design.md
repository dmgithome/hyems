# 设计文档

## 概述

四块能力都遵守 AGENTS.md 的“已确认记录只追加、错了用反向记录更正”原则：

- **附件**：一张通用表 + 文件按 sha256 存储；不改历史文件。
- **款项**：主数据随合同冻结；计划日期、状态、已结金额全部是读时派生。
- **冲销 / 红冲**：在三张财务表上追加负数记录，原记录只增加“已被冲销”指针。
- **冲红**：沿用 hyems 的库存单据三层结构（单据 → 单据行 → 序列号明细），生成方向相反的单据，回退合同执行数量与设备状态。

所有写接口成功后调用 S2 的 `recheckAuto`，并返回合同最新聚合值、款项状态与当前环节。代码放在 `backend/finance/`、`backend/stock/`，纯函数放在 `shared/domain/paymentTerms.ts`、`shared/domain/reversal.ts`。

## 组件和接口

### 新增数据库表

```sql
CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,          -- PURCHASE_CONTRACT / SALES_CONTRACT / CHANGE_REQUEST / FLOW_TASK / PAYMENT_RECORD / RECEIPT_RECORD / INVOICE_RECORD / STOCK_DOCUMENT / REPAIR / DEVICE
    entity_id INTEGER NOT NULL,
    kind TEXT NOT NULL,                 -- 枚举 ATTACHMENT_KIND
    file_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    sha256 TEXT NOT NULL, storage_path TEXT NOT NULL,
    remark TEXT,
    uploaded_by INTEGER NOT NULL, uploaded_at TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'PC',  -- PC / MOBILE / PUBLIC
    deleted_at TEXT, deleted_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id, kind);

CREATE TABLE IF NOT EXISTS contract_payment_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_type TEXT NOT NULL, contract_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    name_code TEXT NOT NULL,            -- 枚举 PAYMENT_TERM_NAME
    name TEXT NOT NULL,
    ratio REAL, amount REAL NOT NULL,
    trigger_event TEXT NOT NULL,        -- SIGNED / SIGNED_COPY / FIRST_EXECUTION / FULL_EXECUTION / ACCEPTANCE / WARRANTY_END / FIXED_DATE
    offset_days INTEGER NOT NULL DEFAULT 0,
    fixed_date TEXT,
    invoice_rule TEXT NOT NULL DEFAULT 'INVOICE_FIRST',   -- INVOICE_FIRST / PAYMENT_FIRST / NO_INVOICE
    remarks TEXT,
    UNIQUE (contract_type, contract_id, seq)
);

CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by INTEGER, updated_at TEXT
);
-- 初始：receipt_requires_confirm = '0'
```

### 扩展现有表

| 表 | 新增列 | 说明 |
|---|---|---|
| `payment_records`、`receipt_records`、`invoice_records` | `term_id INTEGER`、`record_kind TEXT DEFAULT 'NORMAL'`、`reversal_of_id INTEGER`、`reversed_by_id INTEGER`、`reversal_reason TEXT` | `record_kind`：`NORMAL` / `REVERSAL` / `RETURN_DEDUCTION`；退货处理生成负数收款时写 `RETURN_DEDUCTION` |
| `invoice_records` | `red_invoice_no TEXT` | 红冲时必填 |
| `receipt_records` | `confirm_status TEXT DEFAULT 'CONFIRMED'`、`confirmed_by INTEGER`、`confirmed_at TEXT` | `PENDING` / `CONFIRMED` / `RETURNED` |
| `stock_documents` | `reversal_of_doc_id INTEGER`、`reversed INTEGER DEFAULT 0`、`reversal_reason TEXT`、`operator_id INTEGER` | 冲红单指向原单；原单部分或全部被冲时 `reversed = 1` |
| `stock_document_line_items` | `reversed_at TEXT` | 序列号级冲红标记，防止重复冲 |
| `devices` | 新状态 `REVERSED`（写入 `DEVICE_STATUS` 枚举：“已冲红”） | |

新增枚举：`PAYMENT_TERM_NAME`（PREPAY 预付款、ARRIVAL 到货款、ACCEPTANCE 验收款、PROGRESS 进度款、RETENTION 质保金、SERVICE_FEE 服务费、OTHER 其他）；`ATTACHMENT_KIND`（CONTRACT_DRAFT 合同草稿、OUR_SEALED 我方盖章版、SIGNED_COPY 双方盖章版、SUPPLEMENT 补充协议、QUOTATION 报价单、DELIVERY_NOTE 送货单、SIGNOFF 签收单、ACCEPTANCE 验收单、INVOICE 发票、PAYMENT_VOUCHER 收付款回单、OFFLINE_APPROVAL 线下签字页、SITE_PHOTO 现场照片、SITE_SIGNATURE 院方签名、OTHER 其他）；`STOCK_MOVEMENT_TYPE` 追加 `PURCHASE_IN_REVERSAL` 入库冲红、`SALES_OUT_REVERSAL` 出库冲红。

`getContractSnapshot` 纳入 `terms`；`computeContractSnapshotDiff` 增加 `term_changes`；S2 关键内容摘要纳入款项。

### 附件存储

- 目录：`EMS_UPLOAD_DIR`（默认 `backend/uploads`），路径 `YYYY/MM/<sha256>.<ext>`；同内容只存一份。
- 上传用 `multer`（内存存储，20MB 上限），写盘在事务外完成，成功后短事务写 `attachments`。
- 图片压缩在前端完成（手机端 canvas 压缩），后端只校验大小与类型（按文件头魔数，不信任扩展名）。
- 下载经后端鉴权后流式返回，不暴露静态目录。

### 款项计算（`shared/domain/paymentTerms.ts`）

```typescript
export function splitByRatio(total: number, ratios: number[]): number[];
export function validateTermsTotal(terms: Array<{ amount: number }>, total: number): RuleViolation[];
export function resolveTriggerDate(event: TriggerEvent, f: TriggerFacts, fixedDate?: string | null): string | null;
export function computePlanDate(triggerDate: string | null, offsetDays: number): string | null;
export function allocateRecords(terms, records): Map<number, { settled: number; record_ids: number[] }>;
export function termStatus(term, settled, today): TermStatus;
export const TERM_PRESETS: Record<'PURCHASE' | 'SALES', Array<{ label: string; terms: TermDraft[] }>>;
```

`TriggerFacts` 来自 S2 `facts.ts`：签订日期（采购取 `created_at`，销售取 `signed_date`）、首个 `SIGNED_COPY` 附件上传日期、首次 / 全部入库或出库的单据日期（按 `stock_documents` 日期累加数量求得，冲红单据参与抵扣）、首个 `ACCEPTANCE` 附件日期（S6 后取安装验收日期）、维保结束日期。

**分摊**：带 `term_id` 的记录先计入对应款项；其余正数记录按日期升序填入序号最小的未满款项；负数记录从其原记录所在款项扣减，原记录无款项时从最后一个有余额的款项扣减；超出部分记“未分摊”并在合同详情提示。

### 冲销规则（`shared/domain/reversal.ts`）

```typescript
export function validateFinanceReversal(record: { record_kind: string; reversed_by_id?: number | null; amount: number }, input: { reason?: string; red_invoice_no?: string; isInvoice: boolean }): RuleViolation[];
export function validateStockReversal(doc: StockDocLike, items: Array<{ serial_number: string; reversed_at?: string | null }>,
  devices: Array<{ serial_number: string; status_id: string; has_downstream_docs: boolean; signed_off?: boolean }>,
  direction: 'IN' | 'OUT', reason?: string): RuleViolation[];
```

**入库冲红**（`POST /api/stock-documents/:id/reverse`，原单 `business_type = PURCHASE_IN`）：

1. 校验：每个序列号设备 `status_id = STOCK`，且无出库、借出、维修、退货、报废记录；未被冲过。
2. 事务外准备：按单据行分组的冲红数量。
3. 短事务：新建冲红单（`doc_no = PIR-…`，`direction = OUT`，`business_type = PURCHASE_IN_REVERSAL`，`reversal_of_doc_id`），复制被冲行与序列号；写库存流水 `PURCHASE_IN_REVERSAL`；合同明细 `delivered_quantity -= n`；设备 `status_id = REVERSED`，清除 `purchase_contract_id`；原序列号明细 `reversed_at`；原单 `reversed = 1`；设备时间线事件；操作日志；`domain_events`。
4. 事务后：`recheckAuto('PURCHASE', contractId)`。
5. 再次入库同一序列号：入库接口发现设备存在且 `status_id = REVERSED` 时复用该行，恢复 `STOCK` 并写新的 `purchase_contract_id`；其他状态仍按“SN 已存在”拒绝。

**出库冲红**（原单 `business_type = SALES_OUT`）：

1. 校验：设备 `status_id = SOLD` 且 `sales_contract_id` = 原单合同；无维修、退货、借出等后续单据；S5 上线后未签收。
2. 短事务：冲红单 `SOR-…`（`direction = IN`）；流水 `SALES_OUT_REVERSAL`；`shipped_quantity -= n`；设备恢复 `STOCK`，清除 `sales_contract_id`、`current_company_name`、安装信息；时间线；日志；事件。
3. 事务后：`recheckAuto('SALES', contractId)`。

冲红与退货的区别在界面上明确提示：**货没发出、扫错、录错 → 冲红；客户收到后退回 → 退货**。

### API 接口设计

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/attachments` | 所属对象可编辑，或为其当前流程处理人 | multipart：`entity_type`、`entity_id`、`kind`、`remark`、`file` |
| GET | `/api/attachments?entity_type=&entity_id=` | 所属对象可见 | |
| GET | `/api/attachments/:id/download` | 同上 | |
| DELETE | `/api/attachments/:id` | 上传人，所属合同为草稿 | 软删除 |
| GET | `/api/contracts/:type/:id/payment-terms` | 合同可见 | 款项 + 计划日期、状态、已结、已开票、分摊明细、未分摊金额 |
| PUT | `/api/contracts/:type/:id/payment-terms` | 合同编辑（草稿） | 整体保存 |
| GET | `/api/payment-term-presets/:type` | 登录 | 常用组合 |
| POST | `/api/{purchase-contracts/:id/payments \| sales-contracts/:id/receipts \| contracts/:id/invoices}` | 现有 | 新增可选 `term_id`；收款按开关决定确认状态；返回 `terms`、`current_steps` |
| POST | `/api/finance/payments/:id/reverse` | `finance.reverse` | `{ reason, date }` |
| POST | `/api/finance/receipts/:id/reverse` | `finance.reverse` | 同上 |
| POST | `/api/finance/invoices/:id/reverse` | `finance.reverse` | `{ reason, date, red_invoice_no }` |
| POST | `/api/finance/receipts/:id/confirm` | `finance.confirm` | `{ action: CONFIRM \| RETURN, comment }` |
| GET / PUT | `/api/system-settings/receipt-requires-confirm` | 登录 / `system.config.manage` | |
| POST | `/api/stock-documents/:id/reverse` | `stock.reverse` | `{ serial_numbers?: string[], reason }`；不传序列号即整单 |

新增权限点（追加到 S1）：`stock.reverse`（默认：系统管理员、库管、部门负责人）。

### 前端组件设计

| 组件 | 说明 |
|---|---|
| `AttachmentPanel.tsx` | 通用附件区：按类型分组、上传、预览图片与 PDF、下载；合同详情、流程任务、维修工单复用 |
| `PaymentTermsEditor.tsx` | 合同工作台“款项”区：常用组合、比例 / 金额联动、合计校验 |
| `PaymentTermsPanel.tsx` | 合同详情：款项状态、分摊明细；登记收付款时下拉选款项 |
| `FinancialRecordsPanel.tsx` 改造 | 显示记录类型（正常 / 冲销 / 退货抵扣），冲销关系连线；“冲销”“红冲”“确认到账”按钮 |
| `PurchaseInboundList.tsx`、`SalesOutboundList.tsx` 改造 | 单据详情增加“冲红”：勾选序列号、填原因；不可冲的设备显示原因；冲红单与原单互相跳转 |
| `DeviceList.tsx` 改造 | 状态筛选增加“已冲红”；时间线显示冲红 |

## 数据模型

```typescript
// types.ts 追加
export type FinancialRecordKind = 'NORMAL' | 'REVERSAL' | 'RETURN_DEDUCTION';
export type TermStatus = 'PENDING_TRIGGER' | 'NOT_DUE' | 'DUE_SOON' | 'OVERDUE' | 'PARTIAL' | 'SETTLED';
export interface PaymentTermView {
  id: number; seq: number; name_code: string; name: string; ratio?: number | null; amount: number | null;
  trigger_event: string; offset_days: number; fixed_date?: string | null; invoice_rule: string;
  plan_date: string | null; status: TermStatus; settled_amount: number | null; invoiced_amount: number | null;
}
export interface AttachmentView {
  id: number; entity_type: string; entity_id: number; kind: string; kind_label: string;
  file_name: string; mime: string; size: number; uploaded_by_name: string; uploaded_at: string; source: string;
}
```

## 正确性属性

### Property 1: 款项合计
*对任意* 总额与比例序列，`splitByRatio` 之和等于总额，每项与理论值相差不超过 1 分。
**Validates: Requirements 2.4, 2.5**

### Property 2: 分摊守恒
*对任意* 款项与记录集合（含负数），各款项已结金额之和 + 未分摊 = 记录金额之和；每个款项已结不超过其金额。
**Validates: Requirements 3.3, 3.4**

### Property 3: 计划日期派生
*对任意* 触发事实与天数，事件未发生时计划日期为空，发生时等于事件日期 + 天数。
**Validates: Requirements 2.7**

### Property 4: 冲销净额为零且仅一次
*对任意* 正常记录，冲销后两条之和为 0；第二次冲销、对冲销记录冲销均被拒绝；合同聚合值等于全部记录之和。
**Validates: Requirements 4.2, 4.4, 4.5**

### Property 5: 冲红守恒
*对任意* 入库 / 出库单与冲红序列号子集，冲红后：合同明细执行数量 = 原值 − 冲红数量；库存流水按产品与仓库汇总等于冲红前减去（入库冲红）或加上（出库冲红）冲红数量；同一序列号不能被冲两次。
**Validates: Requirements 5.3, 6.3**

### Property 6: 冲红前置
*对任意* 设备状态与后续单据组合，`validateStockReversal` 拒绝当且仅当存在不在原状态或有后续单据的设备。
**Validates: Requirements 5.2, 6.2**

## 错误处理

| 场景 | HTTP | 提示 |
|---|---|---|
| 款项合计不等于合同总额 | 400 | 款项合计 ¥X 与合同总额 ¥Y 不一致 |
| 冻结时改款项 | 409 | 合同已冻结，请通过变更单修改款项 |
| 超过款项未结金额 | 400 | 超出“{款项}”未结金额 ¥X |
| 重复冲销 / 冲销冲销记录 | 409 / 400 | 该记录已于 {日期} 冲销 / 冲销记录不能再冲销 |
| 红冲缺红字发票号 | 400 | 请填写红字发票号 |
| 冲红设备已不在原状态 | 409 | 以下设备已{出库 / 借出 / 维修…}，不能冲红：… |
| 出库冲红但客户已收货 | 409 | 设备已签收，请走退货流程 |
| 文件过大 / 类型不支持 | 413 / 415 | 文件不能超过 20MB / 不支持的文件类型 |
| 审批后删除附件 | 409 | 合同已提交审批，附件只能新增 |

## 测试策略

- **属性测试**：Property 1～6。
- **API 集成测试**（`tests/contract-finance-docs.api.test.ts`）：附件上传权限与删除限制；款项生成、冻结、变更；收付款分摊与超额拒绝；冲销后聚合值与 S2 付款环节重开；发票红冲；收款确认开关；入库冲红（成功、设备已出库被拒、同序列号重新入库复用档案）；出库冲红（成功、已有维修单被拒）。
- **回归**：现有财务、退货、入库、出库测试在新增列默认值下保持通过。
