# hyems 写入校验矩阵

> 目的：明确当前项目每个主要写入场景“必须校验什么、校验逻辑是什么、当前代码是否已落地”。
>
> 使用规则：
> - 本文件同时记录“当前代码已实现的规则”和“已确认必须落地、但当前仍待补齐的硬约束”。
> - 每次新增 / 修改写接口时，必须同步更新本文件与 `/Users/dm/code/hyems/AGENTS.md`。
> - 状态说明：
>   - `已落地`：后端已经做了兜底校验
>   - `部分落地`：只做了部分关键校验
>   - `待补齐`：当前后端未覆盖，后续必须补

---

## 0. 全部单据通用：审核、冻结、变更留痕

### 适用对象
- 合同、合同明细、入库单、出库单、退货单、借出单、出借合同、维修工单、一次性采购、财务登记单等所有业务单据

### 必须校验 / 必备机制
- 单据生命周期统一为 `DRAFT / PENDING_APPROVAL / APPROVED / REJECTED / VOID`
- `APPROVED` 后原始主单、原始明细禁止直接 `PUT / DELETE`
- 原始数据需要变更时，必须通过变更单 / 修订单 / 新版本草稿处理，并保留：
  - 变更前快照
  - 变更后内容
  - 字段 diff
  - 变更原因
  - 提交人 / 审核人
  - 提交时间 / 审核时间
- 已确认的财务记录、执行记录采用追加式登记；录错后通过冲销 / 红冲 / 反向单据修正
- 任一写接口成功后，应返回最新聚合值，并触发受影响读模型刷新

### 当前状态
- `已落地`（S2 合同流程）：合同审核状态只经由合同流程变化；审批中与已审核冻结；已审核合同的修改走变更单（快照、diff、原因、审批、版本）
  - 唯一的常规转换表外的转换是“撤销审核”（`APPROVED → DRAFT`，`validateContractRevokeApproval`），只供流程引擎在撤销审核申请被确认后调用

---

## 1. 合作伙伴 / 终端客户

### `POST /api/companies`
- 必填：
  - `name` 必填
- 关系：
  - 当 `type_code='TERMINAL_CUSTOMER'` 时，`linked_customer_ids` 必须至少有一个
  - `linked_customer_ids` 内所有 ID 必须存在，且 `type_code='CUSTOMER'`
  - `primary_customer_id` 必须属于 `linked_customer_ids`
- 派生：
  - `company_type_name` 由字典回填
  - 终端客户类型会同步写入 `terminal_customer_links`
- 权限：`partner.edit`（编辑合作伙伴）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/companies/:id`
- 必填：
  - `name` 必填
- 关系：
  - 原记录或目标类型为 `TERMINAL_CUSTOMER` 时，必须保留至少一个关联客户
  - 所有关联客户必须存在且为 `CUSTOMER`
  - 主关联客户必须在关联列表内
- 权限：`partner.edit`（编辑合作伙伴）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `DELETE /api/companies/:id`
- 必须校验：
  - 若已被采购合同 / 销售合同引用，禁止删除
  - 若后续仍会被维修 / 退货 / 借出 / 优化建议等业务引用，也应禁止删除
- 权限：`partner.edit`（编辑合作伙伴）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`
  - 当前已拦截采购合同、销售合同、维修工单、退货单、借出单、优化建议、出借合同等引用

### `POST/PUT/DELETE /api/companies/:id/terminal-customers...`
- 必填：
  - `name` 必填
- 关系：
  - 上级公司必须存在且类型为 `CUSTOMER`
  - 删除前必须检查是否已被销售合同 / 维修 / 退货 / 借出 / 优化建议引用
- 权限：
  - POST `/api/companies/:id/terminal-customers`：`partner.edit`（编辑合作伙伴）
  - PUT `/api/companies/:id/terminal-customers/:terminalId`：`partner.edit`（编辑合作伙伴）
  - DELETE `/api/companies/:id/terminal-customers/:terminalId`：`partner.edit`（编辑合作伙伴）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `POST/DELETE /api/customers/:id/link-terminal-customer...`
- 必须校验：
  - 客户必须存在且类型为 `CUSTOMER`
  - 终端客户必须存在且类型为 `TERMINAL_CUSTOMER`
  - 禁止重复关联
  - 解除关联时不能删掉最后一个关联客户
  - 若删掉的是主关联，需要补选新的主关联
- 权限：
  - POST `/api/customers/:id/link-terminal-customer`：`partner.edit`（编辑合作伙伴）
  - DELETE `/api/customers/:id/unlink-terminal-customer/:terminalId`：`partner.edit`（编辑合作伙伴）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 2. 产品型号

### `POST /api/products`
- 必须校验：
  - `model_name` 必填
  - `model_code` 必填且应唯一
  - `material_attribute` 必须在允许枚举内
  - `standard_price` 必须为有效数字，且不能为负
  - `bom` 若存在，应校验结构、去重、数量大于 0、物料存在，且物料属性必须为 `PART`
  - 非 `FINISHED` 产品禁止维护 BOM
- 权限：`product.edit`（编辑产品）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/products/:id`
- 必须校验：
  - 产品本身必须存在
  - 更新字段仍需满足创建时的结构校验
  - 若允许改 `model_code`，必须同步校验唯一性
  - 产品主数据更新后，应同步刷新设备档案中的 `model_name` / `model_code`
- 权限：`product.edit`（编辑产品）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `DELETE /api/products/:id`
- 必须校验：
  - 若仍有设备库存、采购明细、销售明细引用，禁止删除
- 权限：`product.edit`（编辑产品）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 3. 采购合同

### `POST /api/purchase-contracts`
- 必填 / 类型：
  - `contract_no` 必填
  - `supplier_id` 必须为正整数
  - `total_amount` 必须大于 0
  - `created_at` 必填
  - 前端创建弹窗当前要求同时提交至少一条 `lines`
- 关系：
  - `supplier_id` 必须存在，且对应公司类型必须为 `SUPPLIER`
- 数值 / 日期：
  - `warranty_end_date >= warranty_start_date`
- 金额联动：
  - 合同金额口径应统一为 `合同总额 = 明细货值合计 + 调整项`
  - 若创建请求携带 `lines`，后端按 `明细货值合计 + adjustment_amount` 自动回填 `total_amount`
  - 当前仍兼容旧接口仅建主单的调用，兼容场景下继续要求 `total_amount > 0`
  - `adjustment_amount` 已建模时必须为有效数字
  - 审核通过前必须满足 `合同总额 = 明细货值合计 + 调整项`
- 派生：
  - `supplier_name` 可由公司档案回填
  - `goods_amount` 初始化为 0
  - `audit_status` 初始化为 `DRAFT`
- 合同负责人：`owner_id` 选填，默认发起人；指定时需在职且具有合同发起人或部门负责人角色
- 权限：`purchase_contract.create`（新建采购合同）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖供应商关系、日期顺序、基础必填、调整金额入参、初始审核状态
  - 当前已支持创建时一并提交明细，并由后端自动汇总总金额
  - 当前精确金额关系在审核通过前兜底，兼容旧调用时仍允许先录主单后补明细

### `PUT /api/purchase-contracts/:id`
- 必须校验：
  - 合同必须存在
  - 更新后的 `supplier_id` 仍需指向 `SUPPLIER`
  - 更新后的维保日期顺序仍合法
  - 若更新 `total_amount`，必须满足：
    - `total_amount >= 当前明细货值合计`
    - 编辑阶段必须满足 `明细货值合计 + 调整项 <= total_amount`
    - `total_amount >= paid_amount`
    - `total_amount >= invoiced_amount`
  - 若合同已 `APPROVED`，禁止直接修改原始主单
- 权限：`purchase_contract.edit`（编辑采购合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `POST /api/purchase-contracts/:id/lines`
- 必填 / 类型：
  - `product_model_id` 必填
  - `quantity > 0`
  - `unit_price >= 0`
- 关系：
  - 合同必须存在
  - 产品型号必须存在
- 派生：
  - `amount = quantity × unit_price`
  - `product_name` 可由产品字典回填
- 整单联动：
  - 合同必须处于可编辑状态
  - 写入后必须重算明细货值合计
  - 在当前表结构下，至少要保证 `明细货值合计 <= total_amount`
  - 引入调整项后，应进一步保证 `total_amount = 明细货值合计 + 调整项`
- 权限：`purchase_contract.edit`（编辑采购合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖合同存在、产品存在、行级数量与单价约束、`amount` 重算、整单金额上限、审核冻结
  - 精确等式在审核通过接口兜底，不在草稿编辑阶段强制

### `PUT /api/purchase-contracts/:id/lines/:lineId`
- 必须校验：
  - 明细行必须存在
  - 若 `delivered_quantity > 0`，禁止修改
  - 更新后的产品型号必须存在
  - 更新后的数量 / 单价仍满足基本约束
- 派生：
  - `amount` 重新计算
- 整单联动：
  - 合同必须处于可编辑状态
  - 更新后必须重算明细货值合计
  - 更新后必须保证 `明细货值合计 <= total_amount`
  - 若合同已存在累计付款 / 到票，还必须保证 `total_amount >= paid_amount` 且 `total_amount >= invoiced_amount`
- 权限：`purchase_contract.edit`（编辑采购合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖明细存在、已入库禁止改、产品存在、行级约束、金额重算、整单金额上限、审核冻结
  - `total_amount >= 已付款/已到票` 由主单更新与审核通过共同兜底

### `DELETE /api/purchase-contracts/:id/lines/:lineId`
- 必须校验：
  - 明细行必须存在
  - 若已发生入库，禁止删除
  - 合同必须处于可编辑状态
  - 删除后必须重算明细货值合计
  - 删除后仍要满足：
    - `明细货值合计 <= total_amount`
    - `total_amount >= paid_amount`
    - `total_amount >= invoiced_amount`
- 权限：`purchase_contract.edit`（编辑采购合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖明细存在、已入库禁止删除、整单金额上限、审核冻结
  - `total_amount >= 已付款/已到票` 由主单更新与审核通过共同兜底

### `POST /api/purchase-contracts/:id/inbound`
- 必填 / 类型：
  - `contract_line_id` 必填
  - `warehouse` 必填
  - `serial_numbers` 必须为非空数组
- 关系：
  - 合同、合同明细、产品型号都必须存在
- 数值 / 执行关系：
  - SN 列表内部不能重复
  - SN 不得与已有设备重复
  - 本次入库数量不能超过明细剩余计划数量
- 状态关系：
  - 来源采购合同若为 `REJECTED / VOID`，禁止继续执行
- 派生：
  - 建立单据、单据行、SN 明细、库存设备、库存流水
  - `delivered_quantity += 本次入库数量`
- 权限：`stock.inbound`（入库）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖合同、明细、SN、数量约束
  - 当前已覆盖 `REJECTED / VOID` 门禁
  - 当前未强制“仅审核通过合同才能执行”

### `POST /api/purchase-contracts/:id/payments`
- 必填 / 类型：
  - `amount > 0`
  - `payment_date` 必填
- 数值关系：
  - `amount` 不能超过合同剩余未付金额
- 状态关系：
  - 来源采购合同若为 `REJECTED / VOID`，禁止继续登记
- 记录约束：
  - 付款记录确认后禁止直接修改原记录
  - 录错后应通过冲销记录 + 正确重登处理
- 派生：
  - `paid_amount += amount`
  - `payment_progress_id` 由累计付款金额统一计算
- 权限：`finance.payment.register`（登记付款）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖金额上限、按记录重算聚合值、`REJECTED / VOID` 门禁
  - 当前未覆盖冲销修正规则

### `PUT /api/purchase-contracts/:id/audit-status`
- 必须校验：
  - 合同必须存在
  - 审核状态只能在 `DRAFT / PENDING_APPROVAL / APPROVED / REJECTED / VOID` 中流转
  - 审核通过前必须至少有一条明细
  - 审核通过前必须满足 `合同总额 = 明细货值合计 + 调整项`
  - 审核通过前必须满足 `total_amount >= paid_amount` 且 `total_amount >= invoiced_amount`
  - 作废前不能已有入库记录、付款记录、到票记录
- 派生：
  - `approved_at`、`approved_by` 在审核通过时写入
  - 状态变更写入操作日志
- 权限：只能作废（`purchase_contract.void`）；提交、审批、退回、撤回一律经合同流程（第 14 节），其余目标状态返回 409
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 4. 销售合同

### `POST /api/sales-contracts`
- 必填 / 类型：
  - `contract_no`、`customer_id`、`terminal_customer_id`、`project_name`、`signed_date` 必填
  - `total_amount > 0`
  - `warranty_start_date`、`warranty_end_date` 必填
  - 前端创建弹窗当前要求同时提交至少一条 `lines`
- 关系：
  - 客户必须存在且为 `CUSTOMER`
  - 终端客户必须属于该客户
- 数值 / 日期：
  - `warranty_end_date >= warranty_start_date`
- 金额联动：
  - 合同金额口径应统一为 `合同总额 = 明细货值合计 + 调整项`
  - 若创建请求携带 `lines`，后端按 `明细货值合计 + adjustment_amount` 自动回填 `total_amount`
  - 当前仍兼容旧接口仅建主单的调用，兼容场景下继续要求 `total_amount > 0`
  - `adjustment_amount` 已建模时必须为有效数字
  - 审核通过前必须满足 `合同总额 = 明细货值合计 + 调整项`
- 派生：
  - `sign_company_name`、`terminal_customer_name` 回填
  - `goods_amount` 初始化为 0
  - `audit_status` 初始化为 `DRAFT`
- 合同负责人：`owner_id` 选填，默认发起人；指定时需在职且具有合同发起人或部门负责人角色
- 权限：`sales_contract.create`（新建销售合同）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖客户关系、日期顺序、基础必填、调整金额入参、初始审核状态
  - 当前已支持创建时一并提交明细，并由后端自动汇总总金额
  - 当前精确金额关系在审核通过前兜底，兼容旧调用时仍允许先录主单后补明细

### `PUT /api/sales-contracts/:id`
- 必须校验：
  - 合同必须存在
  - 更新后的客户 / 终端客户关系仍合法
  - 更新后的维保日期顺序仍合法
  - 若更新 `total_amount`，必须满足：
    - `total_amount >= 当前明细货值合计`
    - 编辑阶段必须满足 `明细货值合计 + 调整项 <= total_amount`
    - `total_amount >= received_amount`
    - `total_amount >= invoiced_amount`
  - 若合同已 `APPROVED`，禁止直接修改原始主单
- 权限：`sales_contract.edit`（编辑销售合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `POST /api/sales-contracts/:id/lines`
- 必须校验：
  - 合同存在
  - 产品型号存在
  - `quantity > 0`
  - `unit_price >= 0`
- 派生：
  - `amount = quantity × unit_price`
- 整单联动：
  - 合同必须处于可编辑状态
  - 写入后必须重算明细货值合计
  - 在当前表结构下，至少要保证 `明细货值合计 <= total_amount`
  - 引入调整项后，应进一步保证 `total_amount = 明细货值合计 + 调整项`
- 权限：`sales_contract.edit`（编辑销售合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖合同存在、产品存在、行级数量与单价约束、`amount` 重算、整单金额上限、审核冻结
  - 精确等式在审核通过接口兜底，不在草稿编辑阶段强制

### `PUT /api/sales-contracts/:id/lines/:lineId`
- 必须校验：
  - 明细行存在
  - 若 `shipped_quantity > 0`，禁止修改
  - 更新后的产品型号存在
- 派生：
  - `amount` 重新计算
- 整单联动：
  - 合同必须处于可编辑状态
  - 更新后必须重算明细货值合计
  - 更新后必须保证 `明细货值合计 <= total_amount`
  - 若合同已存在累计收款 / 开票，还必须保证 `total_amount >= received_amount` 且 `total_amount >= invoiced_amount`
- 权限：`sales_contract.edit`（编辑销售合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖明细存在、已发货禁止改、产品存在、金额重算、整单金额上限、审核冻结
  - `total_amount >= 已收款/已开票` 由主单更新与审核通过共同兜底

### `DELETE /api/sales-contracts/:id/lines/:lineId`
- 必须校验：
  - 若已发生发货，禁止删除
  - 合同必须处于可编辑状态
  - 删除后必须重算明细货值合计
  - 删除后仍要满足：
    - `明细货值合计 <= total_amount`
    - `total_amount >= received_amount`
    - `total_amount >= invoiced_amount`
- 权限：`sales_contract.edit`（编辑销售合同（草稿））
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖已发货禁止删除、整单金额上限、审核冻结
  - `total_amount >= 已收款/已开票` 由主单更新与审核通过共同兜底

### `POST /api/sales-contracts/:id/outbound`
- 必须校验：
  - 合同、明细存在
  - `serial_numbers` 非空
  - SN 列表内部不重复
  - 所有 SN 都必须存在
  - 所有设备都必须处于 `STOCK`
  - 所有设备型号必须和合同明细一致
  - 本次出库数量不能超过明细剩余计划数量
- 状态关系：
  - 来源销售合同若为 `REJECTED / VOID`，禁止继续执行
- 派生：
  - 建立出库单据、流水
  - `shipped_quantity += 本次出库数量`
  - 设备状态变更为 `SOLD`
- 权限：`stock.outbound`（出库）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖合同、明细、SN、库存状态、数量约束
  - 当前已覆盖 `REJECTED / VOID` 门禁
  - 当前未强制“仅审核通过合同才能执行”

### `POST /api/sales-contracts/:id/receipts`
- 必填 / 类型：
  - `amount > 0`
  - `receipt_date` 必填
- 数值关系：
  - `amount` 不能超过合同剩余未收金额
- 状态关系：
  - 来源销售合同若为 `REJECTED / VOID`，禁止继续登记
- 记录约束：
  - 收款记录确认后禁止直接修改原记录
  - 录错后应通过冲销记录 + 正确重登处理
- 派生：
  - `received_amount += amount`
  - `receive_progress_id` 统一计算
- 权限：`finance.receipt.register`（登记收款）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖金额上限、按记录重算聚合值、`REJECTED / VOID` 门禁
  - 当前未覆盖冲销修正规则

### `POST /api/contracts/:id/invoices`
- 必填 / 类型：
  - `contract_type` 必须为 `PURCHASE | SALES`
  - `invoice_no` 必填且唯一
  - `amount > 0`
  - `invoice_date` 必填
- 数值关系：
  - `amount` 不能超过合同剩余未到票 / 未开票金额
- 状态关系：
  - 来源合同若为 `REJECTED / VOID`，禁止继续登记
- 记录约束：
  - 发票记录确认后禁止直接修改原记录
  - 录错后应通过冲销记录 + 正确重登处理
- 派生：
  - `invoiced_amount += amount`
  - 销售合同还要更新 `invoice_progress_id`、`pending_invoice_amount`
- 权限：`finance.invoice.register`（登记发票）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`部分落地`
  - 当前已覆盖金额上限、发票号唯一、按记录重算聚合值、`REJECTED / VOID` 门禁、销售侧进度与待开票金额联动
  - 当前未覆盖冲销修正规则，采购侧发票进度字段也还未补齐

### `PUT /api/sales-contracts/:id/audit-status`
- 必须校验：
  - 合同必须存在
  - 审核状态只能在 `DRAFT / PENDING_APPROVAL / APPROVED / REJECTED / VOID` 中流转
  - 审核通过前必须至少有一条明细
  - 审核通过前必须满足 `合同总额 = 明细货值合计 + 调整项`
  - 审核通过前必须满足 `total_amount >= received_amount` 且 `total_amount >= invoiced_amount`
  - 作废前不能已有出库记录、收款记录、开票记录
- 派生：
  - `approved_at`、`approved_by` 在审核通过时写入
  - 状态变更写入操作日志
- 权限：只能作废（`sales_contract.void`）；提交、审批、退回、撤回一律经合同流程（第 14 节），其余目标状态返回 409
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 5. 维修工单（S4 调整：编号生成、来源、完成前必填、重新打开；代码在 `backend/mobile/repairs.ts`）

### `POST /api/repairs`
- 必填：`deviceSn`、`issue`
- 缺省：`ticket_no` 不填时生成 `BX-YYYYMMDD-NNN`（当天顺序号）；`customerId`、`terminalCustomerId` 不填时取设备销售合同的客户与终端客户
- 来源：`source` 为 `PC`（默认，手机会话默认 `MOBILE`）/ `MOBILE` / `PUBLIC_SCAN` / `PROXY`（代录，可填报修人与手机号）
- 问题分类：电脑端创建时必填；手机、扫码、代录可暂不填，完成前必填；填写时必须在允许枚举内
- 关系：设备 SN 必须存在；客户必须存在；终端客户必须属于该客户（扫码报修设备未售出时允许为空）
- 派生：报修时间 `reported_at`；创建设备维修流水；设备状态切换到 `REPAIR`；事件 `REPAIR_CREATED` 通知数据范围含该终端客户（或其客户）的运维工程师，没有则通知运维负责人
- 权限：`repair.edit`；操作人取自登录会话
- 当前状态：`已落地`

### `POST /api/repairs/:id/accept | progress | complete | reopen`（`PUT /api/repairs/:id/status`、`PUT /api/repairs/:id` 的状态变化走同一规则）
- 状态只在 `待处理 → 维修中 → 已完成`、`已完成 → 维修中`（重新打开）之间变化；不能退回待处理（409）
- 接单：仅 `PENDING`（否则 409）；处理人记为本人（`technician_id`），记录 `accepted_at`
- 记录：问题分类、故障原因、处理方案、更换配件、费用（不能为负）、结果说明；已完成的工单不能再改（409，先重新打开）
- 完成：仅 `PROCESSING`；问题分类与结果说明必填（400“请先选择问题分类”“请填写结果说明”，先校验后保存）；记录 `completed_at`；设备回库并生成维修归还流水
- 重新打开：仅 `COMPLETED`；原因必填（400“请填写重新打开的原因”）；`reopen_count + 1`；设备回到维修状态并生成维修出库流水；设备时间线记“维修重新打开”；事件 `REPAIR_REOPENED`
- 每一步写操作日志，手机端操作注明“（手机）”
- 权限：`repair.edit`
- 当前状态：`已落地`

### `PUT /api/repairs/:id`
- 必须校验：工单存在；`problem_category`、`status_name` 值有效；`repair_cost` 不能为负；已完成工单只改字段时 409
- 权限：`repair.edit`；操作人取自登录会话
- 当前状态：`已落地`

---

## 6. 退货单

### `POST /api/returns`
- 必填：
  - `rma_no`、`customerId`、`terminalCustomerId`、`deviceSn`、`reason`、`type`
- 类型 / 枚举：
  - `type` 必须为 `REFUND | REPLACEMENT`
- 关系：
  - 客户存在
  - 终端客户属于该客户
  - 设备 SN 存在
  - 若关联销售合同，合同必须属于该客户
  - 若关联合同明细，明细必须属于该合同
- 数值关系：
  - 若带 `contract_line_id`，`return_quantity > 0`
  - `return_quantity <= shipped_quantity`
- 派生：
  - `suggested_deduction = unit_price × return_quantity`
  - 设备状态切换为 `RMA`
  - 建立退货入库流水
- 权限：`return.edit`（编辑退货）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/returns/:id/process`
- 必填：
  - `result` 必填
- 类型 / 枚举：
  - `result` 只能为 `OK | DAMAGED`
- 状态迁移：
  - 只允许处理 `PENDING` 状态的退货单
  - 已完成退货单禁止重复处理
- 关系：
  - 原设备必须存在
  - 若退货类型为 `REPLACEMENT`，必须提供 `replacementDeviceSn`
  - 若提供换货设备，换货设备必须存在、处于 `STOCK`、且型号与原设备一致
- 数值关系：
  - `actual_deduction` 不能为负
  - 若退款关联销售合同，`actual_deduction` 不能超过合同当前已收金额
- 派生：
  - 退款型：生成负数收款记录，并冲减 `received_amount`
  - 换货型：更新换货设备状态并生成换货出库流水
- 权限：`return.process`（处理退货）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 7. 借出单

### `POST /api/loans`
- 必填 / 类型：
  - `loan_contract_id` 必填且必须为正整数
  - `deviceIds` 必须是非空正整数数组
  - `durationDays > 0`
- 关系：
  - 出借合同必须存在，且状态为 `ACTIVE`
  - 所有设备都必须存在
  - 所有设备都必须处于 `STOCK`
- 派生：
  - 借用方信息从出借合同继承
  - 生成 `start_date` / `due_date`
  - 设备状态切换为 `LOAN`
  - 生成借出流水
- 权限：`loan.edit`（编辑借出单）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/loans/:id/close`
- 必须校验：
  - 借出单存在
  - 只有 `ACTIVE` 借出单允许归还
- 派生：
  - 借出单状态切换为 `RETURNED`
  - 设备状态恢复为 `STOCK`
  - 生成归还入库流水
- 权限：`loan.edit`（编辑借出单）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 8. 出借合同 / 押金

### `POST /api/loan-contracts`
- 必填 / 类型：
  - `customer_id`、`terminal_customer_id`、`start_date`、`end_date`
- 关系：
  - 客户存在
  - 终端客户属于该客户
- 数值 / 日期：
  - `end_date >= start_date`
  - `deposit_amount >= 0`
- 派生：
  - 自动生成合同编号
  - `deposit_status` 由押金金额推导为 `NONE | PENDING`
- 权限：`loan_contract.edit`（编辑出借合同）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/loan-contracts/:id/status`
- 必须校验：
  - 状态值只能为 `DRAFT | ACTIVE | COMPLETED | CANCELLED`
  - 已结束 / 已取消合同禁止再次变更
  - `COMPLETED` 前必须没有未归还借出单
  - `CANCELLED` 前必须没有借出中的设备
- 权限：`loan_contract.edit`（编辑出借合同）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `POST /api/loan-contracts/:id/deposit`
- 必填：
  - `type`、`amount`、`payment_method`
- 类型 / 枚举：
  - `type` 只能为 `RECEIVE | RETURN`
- 数值关系：
  - `amount > 0`
  - `amount` 必须等于合同约定押金金额
- 状态关系：
  - `RECEIVE` 前不能已有收取记录
  - 免押金合同不能收取押金
  - `RETURN` 前必须先有收取记录
  - `RETURN` 不能重复退还
- 派生：
  - 写入押金记录
  - 根据记录重新计算 `deposit_status`
- 权限：`deposit.register`（登记押金）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 9. 一次性采购

### `POST /api/onetime`
- 必填：
  - `record_no`、`project_name`、`item_name`、`consignee`、`address`、`expected_date`
- 数值关系：
  - `quantity > 0`
  - `unit_price >= 0`
- 派生：
  - `amount = quantity × unit_price`
- 权限：`onetime.edit`（编辑一次性采购）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 10. 产品优化建议

### `POST /api/improvements`
- 必填：
  - `product_model_id`、`customer_id`、`terminal_customer_id`、`reporter`、`defect_desc`、`suggestion`
- 关系：
  - 客户存在
  - 终端客户属于该客户
  - 产品型号存在
- 派生：
  - `product_model_name`、`customer_name`、`terminal_customer_name` 回填
  - 初始状态固定为 `PENDING`
- 权限：`improvement.edit`（编辑产品优化建议）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 11. 字典 / 自定义字段

### `POST/PUT /api/enums...`
- 必须校验：
  - 类型编码、名称必填
  - 类型编码唯一
  - 枚举项 `id`、`label` 必填
  - 同一字典下 `id` 唯一
- 权限：
  - POST `/api/enums`：`system.config.manage`（管理枚举、自定义字段、系统设置）
  - POST `/api/enums/:code/items`：`system.config.manage`（管理枚举、自定义字段、系统设置）
  - PUT `/api/enums/:code`：`system.config.manage`（管理枚举、自定义字段、系统设置）
  - PUT `/api/enums/:code/items/:id`：`system.config.manage`（管理枚举、自定义字段、系统设置）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `POST/PUT /api/custom-fields...`
- 必须校验：
  - `entity_type`、`key`、`label`、`field_type` 必填
  - `key` 在同一实体内唯一
  - `display_locations`、`value_source`、`condition_rules`、`formula` 结构合法
  - `SELECT` 类型必须有合法 `options_code`
  - `FORMULA` 类型必须校验公式依赖字段存在
- 权限：
  - POST `/api/custom-fields`：`system.config.manage`（管理枚举、自定义字段、系统设置）
  - PUT `/api/custom-fields/:id`：`system.config.manage`（管理枚举、自定义字段、系统设置）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/devices/:id`
- 必须校验：
  - 设备必须存在
  - 仅允许更新 `location`、`custom_fields`
  - `location` 若传入，必须为字符串
  - `custom_fields` 若传入，必须为对象
- 权限：`device.edit`（编辑设备）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

---

## 12. 仍需继续收口的重点

以下属于当前项目里已经识别出来、但还未完全收口到统一规则层的部分：

1. **页面层重复校验仍需继续收口**
   - 当前很多表单已经有前端校验
   - 后端也在逐步补齐
   - 下一步应继续把规则统一迁到 `shared/`
2. **合同金额模型仍需继续补齐**
   - 采购、销售合同当前还缺“合同总额 = 明细合计 + 调整项”的统一后端门禁
   - 当前表结构还缺显式调整项建模，未补齐前只能做到“明细合计不得突破合同总额”
3. **审核冻结与变更留痕仍需补齐**
   - 当前仓库还没有统一审核状态字段、冻结门禁、变更单模型
   - 合同、明细、执行记录、财务记录都需要接入统一的只读与留痕机制

---

## 13. 组织与认证（见 `.kiro/specs/user-role-foundation`，代码在 `backend/auth/`）

> 第 14～18 节为后续扩展规格的写接口清单，实现时逐条把“当前状态”从 `待补齐` 改为实际状态。

### 全部现有接口的通用补充
- 认证：除 `POST /api/auth/login`、`GET /api/health`、`/api/public/*` 外，未登录返回 401；首次登录未改密只放行 `/api/auth/me|change-password|logout`，其余返回 403 `PASSWORD_CHANGE_REQUIRED`
- 权限：统一由 `backend/auth/routePermissions.ts` 路由权限表拦截，无权限返回 403 并提示缺少的权限名称；未登记的写接口仅系统管理员可用；`tests/auth.api.test.ts` 校验路由表覆盖全部接口
- 读接口补充：合作伙伴、产品、枚举、自定义字段的列表供各业务下拉选择，登录即可读（金额按下条脱敏）；`/api/stats*` 需 `report.view`；`/api/operation-logs` 需 `system.log.view`，按实体查询时需该实体的查看权限
- 操作人：一律取会话用户写 `operator` / `operator_id`（`operation_logs`、`contract_logs`、`contract_versions`、收付款与发票、押金、库存流水），忽略请求体 `operator`；合同写 `created_by_id`、`owner_id`、审核通过写 `approved_by` / `approved_by_id`；售后与其他单据写 `created_by_id`、`owner_id`；出入库单写 `created_by_id`、`operator`
- 数据范围：合同、设备、出入库单、维修、退货、借出、出借合同、一次性采购、优化建议的列表按数据范围过滤；详情与子资源范围外返回 404（`backend/auth/middleware.ts` 的 `SCOPE_GUARDS`）；设备、出入库单按关联合同是否可见判定
- 金额：无 `contract.amount.view` 时整份响应中的金额字段置空（含版本快照、字段变更记录、描述中的“¥金额”、标记为金额的自定义字段）；写请求含非空金额字段返回 403
- 当前状态：`已落地`（S2 上线后补“流程审批人可见金额”和“经办可见”的数据来源）

### `POST /api/auth/login`
- 必填：`mobile`、`password`、`client ∈ PC | MOBILE`
- 规则：15 分钟内连续 5 次失败锁定 15 分钟（返回 423，写 `LOGIN_LOCKED` 日志）；停用用户拒绝（403）
- 派生：会话令牌（库内只存 SHA-256 哈希）、HttpOnly Cookie `ems_session`、`expires_at`（电脑 8 小时、手机 30 天，访问时顺延，5 分钟内不重复写库）、`last_login_at`
- 刷新域：当前用户
- 当前状态：`已落地`

### `POST /api/auth/logout`
- 派生：撤销当前会话、清除 Cookie
- 当前状态：`已落地`

### `POST /api/auth/change-password`
- 必填：`old_password`、`new_password`（≥8 位，含字母与数字）
- 规则：旧密码正确；新旧不同
- 派生：撤销该用户其他全部会话；`must_change_password = 0`
- 当前状态：`已落地`

### `POST/PUT /api/users`
- 权限：`system.user.manage`
- 必填：`display_name`、`mobile`（11 位、唯一）、`department_id`、`roles`（≥1）
- 关系：部门存在且启用；角色存在；`manager_id` 在职且不形成环；指定客户 / 终端客户范围的 `ref_id` 必须是对应类型的公司；不能移除最后一位系统管理员的管理员角色
- 派生：初始密码（仅返回一次）、`must_change_password = 1`；未填数据范围时按角色默认范围生成
- 当前状态：`已落地`

### `POST /api/users/:id/reset-password`
- 权限：`system.user.manage`
- 派生：新初始密码（仅返回一次）、`must_change_password = 1`、解除锁定、撤销全部会话
- 当前状态：`已落地`

### `POST /api/users/:id/disable`
- 权限：`system.user.manage`
- 规则：不能停用自己；不能停用最后一位系统管理员；有未完成待办或负责中合同时必须指定接手人（合同接手人需具有合同发起人或部门负责人角色），有下属时必须指定新上级（不成环），否则返回 409 并附交接清单
- 派生：同一事务内转交待办（S2 表存在时）、移交合同负责人（逐份写日志）、更换下属上级、取消相关代理、停用、撤销全部会话
- 刷新域：审批待办、合同跟踪、用户列表
- 当前状态：`已落地`

### `POST /api/users/:id/enable`
- 权限：`system.user.manage`
- 派生：恢复在职、解除锁定
- 当前状态：`已落地`

### `POST/PUT/DELETE /api/departments/:id`
- 权限：`system.user.manage`
- 规则：上级存在且不成环；根部门不能删除、不能设上级；有在职用户或子部门时禁止删除（409）
- 派生：仍被停用用户引用的部门删除时改为停用，保留历史显示
- 当前状态：`已落地`

### `POST/PUT/DELETE /api/roles/:code`
- 权限：`system.role.manage`
- 规则：编码为大写字母、数字、下划线且唯一；至少一个权限点；权限点必须在代码清单内；`ADMIN` 不可修改；内置角色不可删除；有用户使用时不可删除
- 派生：内置角色启动时只补新版本新增的默认权限（`role_permission_seeds`），不覆盖管理员的调整
- 当前状态：`已落地`

### `POST /api/delegations`、`POST /api/delegations/:id/cancel`
- 权限：登录即可设置 / 取消自己的代理；为他人设置或取消需 `system.user.manage`
- 必填：`delegate_user_id`、`start_at`、`end_at`（晚于开始）
- 规则：被代理人、代理人在职；不能代理给自己；代理人同时段无自己的代理（禁止代理链）；本人同时段无其他代理；正在代理他人时不能再设代理
- 派生：到开始时间写一次代理生效日志（每分钟检查）；待办转移由 S2 处理
- 当前状态：`已落地`

### `PUT /api/{purchase|sales}-contracts/:id/owner`
- 权限：`contract.owner.transfer`
- 规则：新负责人在职，且具有合同发起人或部门负责人角色
- 派生：`owner_id`、变更日志（原负责人 → 新负责人、原因）
- 当前状态：`已落地`

---

## 14. 合同流程（见 `.kiro/specs/contract-flow`，代码在 `backend/flow/`）

### `PUT /api/contract-flows/config/:contractType`
- 必填：每个环节 `seq`、`name`、`kind`、`handler_type`
- 权限：`flow.config.manage`
- 规则：至少一个审批环节；审批环节全部排在办理、自动环节之前；`USERS` 名单中的人员全部在职（名单为空可保存，但提交合同时拒绝）；时限 > 0；`CONTRACT_DATE` 仅自动环节可用且日期字段存在；`FORWARD` 时转交对象有效、时长 > 0；自动条件适用于该合同类型且已可用
- 派生：仅影响之后提交的合同
- 当前状态：`已落地`

### `POST /api/contracts/:type/:id/flow/submit`
- 权限：`{purchase|sales}_contract.submit`；操作人即发起人
- 关系：流程各环节处理人已配置（否则 409 并通知系统管理员）；合同为 `DRAFT` 或 `REJECTED`；无运行中流程
- 规则：≥1 明细；`总额 = 明细合计 + 调整项`；总额 ≥ 已付 / 已收与已开票；款项合计 = 总额（S3 上线后）
- 续审：退回 / 撤回后关键内容（对方、调整金额、总额、明细产品数量单价）未变从原环节继续，变了或不同意后新一轮
- 派生：流程副本、首个环节任务（含自动通过与自动环节即时判断）、`audit_status = PENDING_APPROVAL`、事件
- 当前状态：`已落地`

### `POST /api/flow-tasks/:id/approve | return | reject | comment | complete | manual-confirm | transfer | resubmit-step`
- 权限：登录即可；只有任务处理人能操作（403“这一步不在你名下”）
- 规则：同意 / 完成时必传附件已上传；退回目标为发起人或已完成审批环节（办理环节为上一环节或合同负责人）；退回、不同意、转交、手工确认原因必填；不同意仅限审批环节；手工确认仅限自动环节
- 派生：条件更新防并发；环节完成判定；下一环节到达；合同审核状态；`approved_at / approved_by`；版本快照；事件
- 刷新域：合同列表与详情、合同跟踪、待我处理
- 当前状态：`已落地`

### `POST /api/contracts/:type/:id/flow/withdraw | urge | offline-approval | intervene`
- 权限：撤回、催办限发起人、合同负责人或有 `flow.intervene` 者；代录限发起人或系统管理员；干预需 `flow.intervene`
- 规则：撤回须处于审批阶段；催办同一环节 2 个工作小时一次；代录须上传签字页并填写线下审批人与日期、只能记“同意”；干预需 `flow.intervene` 且原因必填
- 当前状态：`已落地`

### `POST /api/contracts/:type/:id/revoke-approval`
- 权限：发起人或合同负责人；由最后审批环节的实际同意人确认
- 规则：合同 `APPROVED`；无入库、出库、收付款、发票记录（确认时再查一次）；无未结束申请
- 派生：撤销申请；确认后执行环节取消、合同 `DRAFT`（受控转换 `revokeApproval`）、版本 `REVOKED`
- 当前状态：`已落地`

### `POST /api/{purchase|sales}-contracts/:id/change`（改为创建变更 / 终止申请）
- 权限：`{purchase|sales}_contract.change`；`kind = TERMINATE` 为终止申请
- 关系：合同 `APPROVED`、流程未终止；无未结束申请（409）
- 规则：原因必填；发起时在回滚事务里预演写入，校验失败直接 400 并给出差异；变更内容重放全部合同规则（对方类型、日期先后、明细数量 ≥ 已执行、总额 ≥ 已付 / 已收与已开票、`总额 = 明细合计 + 调整项`、款项合计 = 总额）
- 生效：基准版本一致；短事务写入、重算聚合、版本 `CHANGE_APPLIED` / `TERMINATED`、自动环节重新判断；失败 `APPLY_FAILED` 退回
- 当前状态：`已落地`

### 冻结与执行门禁（第 3、4 节追加）
- 主单、明细、款项写接口：`PENDING_APPROVAL`、`APPROVED` 均拒绝
- 入库、出库、付款、收款、发票：合同须 `APPROVED`
- `PUT .../audit-status`：仅允许 `VOID`
- 每个执行类写接口成功后调用 `recheckAuto`
- 当前状态：`已落地`

### `POST /api/attachments`（S3 通用附件表先行）
- 规则：所属对象（合同、流程任务、变更单）对当前用户可见；种类在 `ATTACHMENT_KIND` 内；≤20MB；按文件头识别 JPG / PNG / WEBP / PDF
- 派生：按 sha256 存盘（`EMS_UPLOAD_DIR`，默认 `backend/uploads`），同内容只存一份；下载经鉴权
- 当前状态：`已落地`

### `PUT /api/work-calendar`、`POST /api/work-calendar/import`
- 权限：`system.config.manage` 或 `flow.config.manage`
- 规则：时段格式 HH:MM 且开始早于结束；工作日为 1～7；日期 YYYY-MM-DD
- 派生：之后到达的环节按新日历计算截止时间
- 当前状态：`已落地`

### `POST /api/contracts/:type/:id/followups`、`/api/followups/:id/done`、`POST /api/contracts/owner-transfer`
- 规则：跟进内容必填、只增不改；移交需 `contract.owner.transfer`，新负责人在职且具备合同发起人或部门负责人角色
- 派生：移交时“合同负责人”环节同步转交，到达时间不变
- 当前状态：`已落地`

---

## 15. 款项、附件与更正（见 `.kiro/specs/contract-finance-docs`，代码在 `backend/finance/`、`backend/stock/reversal.ts`、`backend/flow/attachments.ts`）

### `GET /api/payment-term-presets/:type`、`GET /api/contracts/:type/:id/payment-terms`
- 权限：登录；合同详情需 `{purchase|sales}_contract.view` 且在数据范围内（范围外 404）
- 派生：计划日期 = 触发日期 + 天数（签订、双方盖章版上传、首次 / 全部入库或出库、验收单上传、质保期满、固定日期）；状态（待触发 / 未到期 / 7 天内到期 / 已逾期 / 部分结清 / 已结清）；已结、已开票按记录读取时分摊（指定款项优先，其余按日期填入序号最小的未满款项，冲销从原款项扣减）
- 当前状态：`已落地`

### `PUT /api/contracts/:type/:id/payment-terms`
- 权限：`{purchase|sales}_contract.edit`
- 规则：合同为草稿或被退回（否则 409“合同已冻结，请通过变更单修改款项”）；款项名称、触发事件、票款顺序在清单内；金额 > 0；比例 0～100；固定日期触发时日期必填；已有收付款或发票分摊到的款项不能删除（409）
- 合计 ≠ 合同总额时允许保存并返回 `warnings`；提交审批时强制（400“款项合计 ¥X 与合同总额 ¥Y 不一致”）
- 已审核合同：变更单请求体带 `terms`，在变更事务内保存；有款项时合计必须等于变更后的总额（预校验即拒绝）；版本差异含 `term_changes`；款项进入 S2 关键内容摘要
- 当前状态：`已落地`

### 付款、收款、发票登记（第 3、4 节追加）
- 规则：可选 `term_id` 属于本合同；本次金额 ≤ 款项未结（未开票）金额（400“超出“X”未结金额 ¥…”）
- 收款：“收款需财务确认”开关开启且登记人没有 `finance.confirm` 时为 `PENDING`，不计入已收与款项结清、通知有确认权限的人；待确认金额占用合同剩余可收额度
- 派生：返回 `terms` 与 `current_steps`；自动环节重新判断（含 `TERM_SETTLED`）
- 退货处理生成的负数收款标记为 `RETURN_DEDUCTION`，不能冲销
- 当前状态：`已落地`

### `POST /api/finance/{payments|receipts|invoices}/:id/reverse`
- 权限：`finance.reverse`
- 规则：原因必填；原记录为 `NORMAL`、金额为正、未被冲销（已冲销 409）、收款已确认（待确认 409）；冲销记录不能再冲（400）；发票须填红字发票号
- 派生：追加等额负数记录（`REVERSAL`，`reversal_of_id` 指向原记录），原记录写 `reversed_by_id`，原记录不改金额不删除；聚合值按全部记录重算；已完成的付款 / 收款 / 收票环节条件不再满足时重开；事件 `FINANCE_REVERSED` / `INVOICE_RED`
- 当前状态：`已落地`

### `POST /api/finance/receipts/:id/confirm`、`GET|PUT /api/system-settings/receipt-requires-confirm`
- 权限：确认 `finance.confirm`；开关 `system.config.manage`
- 规则：记录为 `PENDING`（否则 409）；退回须填原因；退回通知登记人（`RECEIPT_RETURNED`）
- 派生：确认后计入已收并重新判断自动环节
- 当前状态：`已落地`

### `POST /api/attachments`、`GET /api/attachments`、`DELETE /api/attachments/:id`
- 规则：multipart（字段 `file`，兼容 JSON `data_base64`）；≤ 20MB（413）；类型按文件头识别 PDF、JPG、PNG、WebP、HEIC、DOCX、XLSX（415）；`kind` 在枚举内；所属对象（合同、变更单、流程任务、收付款、发票、库存单据、维修单、设备）对当前用户可见，否则 404
- 删除：软删除；限上传人或系统管理员（403）；所属合同不是草稿时 409“合同已提交审批，附件只能新增”
- 派生：双方盖章版、验收单的最早上传日期作为款项触发日期与自动条件 `SIGNED_COPY` 的依据
- 当前状态：`已落地`

### `GET /api/stock-documents/:id/reverse-check`、`POST /api/stock-documents/:id/reverse`
- 权限：检查 `stock.view`；冲红 `stock.reverse`
- 规则：只冲采购入库单、销售出库单；原因必填；序列号属于原单且未被冲过（409）；入库冲红时设备须在库且无后续出库、维修、退货、借出；出库冲红时设备为已售且属原合同、出库后无维修 / 退货 / 借出、未签收，否则 409 并提示走退货流程
- 派生：反向单据（`PIR-` / `SOR-`，`reversal_of_doc_id`）与库存流水（入库冲红负数、出库冲红正数）；合同明细已入库 / 已出库数量回退；设备：入库冲红为 `REVERSED`（已冲红）并解除采购合同，出库冲红回 `STOCK` 并解除销售合同；原单标记已冲红；设备时间线显示冲红；自动环节重开；事件 `STOCK_IN_REVERSED` / `STOCK_OUT_REVERSED`
- 当前状态：`已落地`

### 采购入库（第 3 节追加）
- 规则：序列号已存在且设备为 `REVERSED` 时复用原档案（同一设备 id）并恢复 `STOCK`，其他状态仍拒绝
- 当前状态：`已落地`

### 款项到期提醒（调度，每小时）
- 规则：合同已审核且流程未终止 / 取消；未结清款项计划日期在 7 天内（`TERM_DUE_SOON`）、当日（`TERM_DUE_TODAY`）、已逾期且当天为周一（`TERM_OVERDUE`）；同一款项同一类提醒一天最多一次
- 当前状态：`已落地`

---

## 16. 手机端与通知（见 `.kiro/specs/mobile-notify`，代码在 `backend/notify/`、`backend/mobile/`、`mobile/`）

### 通知分发（`backend/notify/dispatcher.ts`，每分钟；测试用 `runDispatcherOnce(now)`）
- 规则：`domain_events` 按事件类型找启用的提醒规则；接收人按规则展开（事件接收人 / 负责人 / 发起人 / 维修处理人 / 运维负责人 / 指定角色 / 指定人员），去掉停用用户、去重
- 消息：每人一条，`(user_id, dedupe_key)` 唯一（事件为 `EV:{事件 ID}`，每日扫描为“规则 + 对象 + 日期”）；保留 180 天
- 必达：规则设为必达；加急合同的环节到达 / 超时；第 3 次起的催办；超时转交、找不到处理人。必达立即推送、不合并、不受免打扰与个人关闭影响；未绑定微信直接发短信；微信最终失败补发短信
- 普通：免打扰时段（默认 20:00～08:00）不推送，标记 `held_by_quiet`，并入次日早报；否则按个人类别开关进入 10 分钟合并窗口（同一用户、渠道、类别合并为一条“你有 N 条…提醒”）；短信只在个人开启该类别短信时发送
- 发送：失败在 1、5、30 分钟后重试，第 4 次失败为 `FAILED`；渠道未配置、用户未绑定时为 `SKIPPED`（消息仍在消息中心）
- 当前状态：`已落地`

### 每日扫描（`backend/notify/scanRules.ts`，每天 8:00；维修类每小时）
- 维保：销售合同（已审核、有设备）维保截止在 30 天内、7 天内各提醒一次；无销售合同的设备按设备
- 借出 3 天内到期（每单一次）、逾期（逾期首日与每周一）；出借合同 7 天内到期；押金已收未退（每周一）
- 维修工单待接单超过 N 小时（默认 4）、维修中超过 N 天（默认 3，每次接单各一次）；退货单待处理超过 N 天（默认 3）
- 款项到期由 S3、流程类由 S2 产生，不重复
- 当前状态：`已落地`

### 早报与周报（`backend/notify/digest.ts`）
- 早报：工作日 8:30；待我处理数（含超时）、卡住的合同前 3、今天到期的款项、我处理中的维修单、昨晚免打扰期间的消息；没有内容不发；不受免打扰与合并限制
- 周报：每周一 9:00，部门负责人；卡点看板摘要（超时待办最多的处理人、近 30 天最慢的环节）；微信 + 邮件
- 当前状态：`已落地`

### `GET /api/notifications`、`POST /api/notifications/read`
- 规则：只看自己的消息；按类别（审批与流程、款项、设备与售后、系统）、未读筛选；`{ ids }` 或 `{ all, category? }` 标为已读
- 当前状态：`已落地`

### `GET|PUT /api/me/notify-prefs`、`GET /api/reminder-rules`、`PUT /api/reminder-rules/:code`、`PUT /api/notify-settings`
- 个人：类别微信 / 短信开关；免打扰时间格式 `HH:MM`（400）
- 规则：`system.config.manage`；参数为不小于 0 的数字（400）；接收人格式合法且不为空；规则只控制提醒，不改变业务
- 设置：售后电话、运维负责人（须为在职用户）
- 当前状态：`已落地`

### 微信：`GET /api/wechat/oauth/start | callback`（免登录）、`POST /api/wechat/bind | unbind`、`GET /api/wechat/jssdk-config`
- 授权：`snsapi_base` 取 openid；已绑定直接建 30 天手机端会话；未绑定的 openid 暂存在 10 分钟有效的签名 Cookie，登录后 `bind`
- 绑定：须在微信内打开（400）；openid 已绑定他人 409“该微信已绑定 {姓名}，请先在电脑端解绑”；账号已绑定其他微信 409
- 解绑：本人或 `system.user.manage`（403）；解绑后该用户手机端会话立即失效
- 未配置服务号时 `status.enabled = false`，手机端用手机号密码登录
- 当前状态：`已落地`

### 扫码与设备卡：`GET /api/scan/resolve`、`GET /api/devices/by-sn/:sn/card`、`POST /api/devices/:id/location`
- 设备码：`{EMS_PUBLIC_BASE_URL}/mobile.html#/d/{序列号}?k={校验码}`，校验码为 HMAC-SHA256 前 8 位 base32（密钥 `EMS_QR_SECRET`，未设置时生成并保存在系统设置）；不含账号、密码、网络地址
- 解析：设备码校验失败 404“二维码无效，请联系售后”；原始文本按序列号精确匹配（不区分大小写）；不存在或不在数据范围内返回 `found: false`，有入库权限时可去入库
- 设备卡：`device.view` 且在数据范围内（客户 / 终端客户授权按设备的销售合同判定）；合同编号按合同查看权限显示；操作按权限与设备状态给出（报修、处理维修、更新位置、借出、归还、退货收货）
- 位置：`device.edit`；非空、≤ 100 字；写操作日志（字段 `location`）与设备时间线
- 当前状态：`已落地`

### 免登录报修：`GET /api/public/devices/:sn?k=`、`POST /api/public/attachments`、`POST /api/public/repairs`
- 简卡只返回白名单字段：序列号、型号名称、型号编码、所在单位、售后电话、进行中的报修单号
- 照片：同一设备码签名；仅照片、≤ 5MB；每台设备 1 小时最多 10 张未关联的照片；24 小时未关联工单的自动清理
- 报修：故障现象、称呼、11 位手机号必填；照片 ≤ 3；同一设备 10 分钟内已有扫码报修待处理则返回原单号；同一手机号 1 小时最多 5 次（429）
- 派生：工单（`source = PUBLIC_SCAN`，客户与终端客户取自设备销售合同）、照片关联到工单、通知负责工程师、按规则给报修人发短信回执
- 当前状态：`已落地`

### 手机出入库：`GET /api/mobile/stock-tasks`、`GET /api/mobile/stock-check`
- 权限：入库 `stock.inbound`，出库 `stock.outbound`
- 待办：已审核、流程未终止 / 取消、明细未完成的合同与剩余数量
- 扫码校验：入库时序列号不得已存在（已冲红的可复用）；出库时设备须在库且型号与明细一致；确认时调用现有入库 / 出库接口并触发 S2 自动环节
- 当前状态：`已落地`

### `GET /api/mobile/home`、`GET /api/mobile/task-ref/:id`、`GET /api/mobile/contracts/:type/:id/summary`
- 首页：待办（S2 环节、维修工单、待确认收款、跟进到期）按已超时 / 今天 / 其他分组；卡住的合同数；7 天内到期款项；维保与借出到期；未读数；快捷入口按权限
- 合同摘要：经办过该合同的人或数据范围内可见；审批人按 S1 规则可见金额
- 当前状态：`已落地`

### `POST /api/device-labels`
- 权限：`device.edit` 或 `stock.inbound`；一次 ≤ 500 张；50×30mm 不干胶或 A4 排版；含二维码、序列号、型号、售后电话；记录 `qr_printed_at`
- 当前状态：`已落地`

### 手机端写请求通用
- 规则：携带 `X-Request-Id` 时，同一用户同一请求号只执行一次，重复提交返回首次结果（响应头 `X-Idempotent-Replay: 1`）；5xx、401、403、429 不记录（可重试）；记录保留 24 小时
- 当前状态：`已落地`

---

## 17. 仓储作业（规划中，见 `.kiro/specs/warehouse-operations`）

### 全部库存写入通用
- 统一经 `postStockDocument`：数量余额不为负；在库序列号只属于一个仓库；单据、流水、设备位置同事务写入
- 出库、借出、领用、调拨发出：设备须在库、所在仓库计入可用、未被其他合同预留
- 当前状态：`待补齐`

### `POST/PUT /api/warehouses`、`/bins`
- 规则：编码唯一；现场备件仓须关联终端客户；有库存或未完成单据不可停用；在途仓不可删除
- 当前状态：`待补齐`

### `PUT /api/products/:id/stock-settings`
- 规则：成品只能序列号管理；已有库存或单据不可改管理方式；安全库存 ≤ 最高库存
- 当前状态：`待补齐`

### 到货验收 `POST /api/inspections/:arrivalDocId/results`、`/return-supplier`、`/concession`
- 规则：开关开启；整机开箱检查项齐全；不合格原因必填；退回供应商减少合同已入库数量；让步接收须确认环节通过
- 当前状态：`待补齐`

### 预留 `POST /api/sales-contracts/:id/reservations`、`/api/reservations/:id/release`
- 规则：合同已审核；预留 ≤ 明细未出库数量且 ≤ 可用；序列号同时只能一条有效预留；释放原因必填
- 派生：出库消耗预留；合同终止、作废、减量自动释放；S2 `RESERVED_ALL` 重新判断
- 当前状态：`待补齐`

### 调拨 `POST /api/transfers`、`/send`、`/receive`、`/cancel`、`/reassign-receiver`
- 规则：源、目标仓库不同且启用；签收 + 拒收 ≤ 发出；拒收、差异、代签原因必填；撤销仅限未发出；代签仅库管负责人且在途满 7 天
- 当前状态：`待补齐`

### 领用 `POST /api/material-issues`、`/return`、`/old-parts`
- 规则：维修领用须关联工单；退料 ≤ 领用 − 已退；旧件去向在枚举内
- 当前状态：`待补齐`

### 报废 `POST /api/scrap-orders` 及提交、撤回、撤销、处置
- 规则：原因、鉴定意见必填；含数据部件须确认已清除；物料须在所述仓库；撤销仅限未出库
- 当前状态：`待补齐`

### 确认环节 `POST /api/confirm-tasks/:id/approve | return | reject | transfer`
- 规则：同 S2 任务处理规则；`min_amount` 未达到的环节自动跳过
- 当前状态：`待补齐`

### 盘点 `POST /api/stocktakes`、`/start`、`/scans`、`/submit`、`/diffs/:id`、`/recount`、`/review-confirm`、`/void`
- 规则：复核人不能是盘点人；扫码按 `client_scan_id` 去重；数量物料范围内每项须录入（可为 0）才算盘清；差异原因与处理方式必填；作废仅限确认前且原因必填
- 派生：开始时账存快照；差异按“扫码 / 录入时刻账面”计算；确认后生成盘盈、盘亏、位置 / 状态调整单与报废单
- 当前状态：`待补齐`

### 年度核对 `POST /api/asset-checks/:id/result`
- 规则：结果在枚举内；位置更正须给出新位置；确认丢失须转报废或填写追责说明
- 当前状态：`待补齐`

---

## 18. 现场运维（规划中，见 `.kiro/specs/site-operations`）

### `PUT /api/site-profiles/:terminalCustomerId`、`/api/site-locations`
- 规则：院内责任人手机号 11 位；默认工程师在职且具备 `site.inspect`；科室类型在枚举内
- 派生：改工程师时可选转交未完成计划与工单
- 当前状态：`待补齐`

### 安装验收 `POST /api/acceptances` 及试运行、请求确认、撤销
- 规则：设备属于该销售合同且已出库；运维档案已有责任人与工程师；进入试运行须测试项全部通过或不适用；有条件通过须遗留项完整；撤销仅运维负责人且设备无巡查、维修记录
- 派生：设备运行状态、投用日期、维保截止、计划、遗留项；S2 `ACCEPTANCE_DONE` 重新判断；S3 `ACCEPTANCE` 事件
- 当前状态：`待补齐`

### 巡查记录 `POST /api/inspection-records/start | submit | not-found | correct | void`
- 规则：扫到的设备与计划一致；关键项异常须选去向；数值超范围判异常；比对时参考仪器证书有效；已提交不可修改
- 派生：更新 `last_seen_at`；计划完成；异常 / 工单生成；PDF；发起院方确认
- 当前状态：`待补齐`

### 院方确认 `POST /api/site-confirmations`、`/resend`、`/close-unconfirmed`、`/api/public/confirm/:token`
- 规则：签名须有附件；短信 token 一次性、7 天有效；未确认关闭须满 5 个工作日且说明必填
- 当前状态：`待补齐`

### 异常跟踪 `POST /api/site-issues`、`/close`、`/to-repair`
- 规则：严重程度、责任人、期限必填；关闭须有验证结果；调整期限原因必填
- 当前状态：`待补齐`

### 维修（第 5 节调整）
- `POST /api/repairs`：`repair_mode` 决定是否改设备库存状态（现场维修不改）
- 完成：现场维修经院方确认关闭，不改库存状态；返厂维修须选去向（回原医院 / 入库 / 报废）
- `POST /api/repairs/:id/respond | onsite | hold | resume | recover | set-level | set-mode | reassign | cancel`：响应须有初步判断；到场须扫到工单设备；挂起原因在枚举内；已恢复须有原因分类、措施、复测照片；调级、改派、取消原因必填
- 派生：时限状态、升级、日志
- 当前状态：`待补齐`

### 培训与考核 `POST /api/trainings`、`/api/public/trainings/:token/signin`、`/scores`、`/scores/:id/correct`
- 规则：签到在有效时间内、手机号 11 位、同一培训同一手机号只签一次；成绩不超过该项满分；已录成绩只能更正
- 派生：合格判定、补考日期、新进人员覆盖
- 当前状态：`待补齐`

### SPD 核查 `PUT /api/spd-checks/:id`
- 规则：日清当日处理数 ≤ 差异总数；标记已完成 / 已推送的须附对应附件
- 当前状态：`待补齐`

### 月报 `POST /api/monthly-reports/:month/finalize`
- 规则：仅部门负责人；定稿后只读
- 当前状态：`待补齐`

