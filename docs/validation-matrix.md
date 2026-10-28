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
  - 仓库：`warehouse_id`（S5，须为启用的总仓或现场备件仓），可选 `bin_id`；兼容按名称传 `warehouse`，未传时默认总仓
  - 序列号物料：`serial_numbers` 必须为非空数组；数量物料（S5）：`quantity > 0`
- 关系：
  - 合同、合同明细、产品型号都必须存在
- 数值 / 执行关系：
  - SN 列表内部不能重复
  - SN 不得与已有设备重复
  - 本次入库数量不能超过明细剩余计划数量
- 状态关系：
  - 来源采购合同若为 `REJECTED / VOID`，禁止继续执行
- 派生：
  - 经库存账建立单据、单据行、SN 明细、库存设备（已冲红、已退供应商的档案沿用）或数量余额、库存流水
  - 到货需验收开启时（S5）进入待检区并生成待检记录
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
  - 序列号物料：`serial_numbers` 非空、内部不重复、都存在、都处于 `STOCK`、型号和合同明细一致；所在仓库计入可用、未预留给其他合同（S5）
  - 数量物料（S5）：`quantity > 0`、`warehouse_id`（默认总仓）计入可用，数量 ≤ 该仓库余额 − 其他合同的预留
  - 本次出库数量不能超过明细剩余计划数量
- 状态关系：
  - 来源销售合同若为 `REJECTED / VOID`，禁止继续执行
- 派生：
  - 经库存账建立出库单据、流水（跨仓库 / 库位分行）
  - `shipped_quantity += 本次出库数量`
  - 设备状态变更为 `SOLD`；本合同预留记为已出库，出了未预留的库存时释放等量预留（S5）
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
- 派生：报修时间 `reported_at`；维修方式 `repair_mode`（S6）：扫码、手机报修或设备在医院（待安装 / 试运行 / 在用 / 停用）→ 现场维修，不改设备库存状态、不记流水；设备在本公司库存或其余情况 → 返厂维修（设备状态 `REPAIR`、维修出库流水）；按类别与现象定级，一级推送必达；事件 `REPAIR_CREATED` 通知该医院默认工程师（S6 运维档案），没有则数据范围含该终端客户（或其客户）的运维工程师，再没有通知运维负责人
- 权限：`repair.edit`；操作人取自登录会话
- 当前状态：`已落地`

### `POST /api/repairs/:id/accept | progress | complete | reopen`（`PUT /api/repairs/:id/status`、`PUT /api/repairs/:id` 的状态变化走同一规则）
- 状态只在 `待处理 → 维修中 → 已完成`、`已完成 → 维修中`（重新打开）之间变化；不能退回待处理（409）
- 接单：仅 `PENDING`（否则 409）；处理人记为本人（`technician_id`），记录 `accepted_at`
- 记录：问题分类、故障原因、处理方案、更换配件、费用（不能为负）、结果说明；已完成的工单不能再改（409，先重新打开）
- 完成：仅 `PROCESSING`；问题分类与结果说明必填（400“请先选择问题分类”“请填写结果说明”，先校验后保存）；记录 `completed_at`、`closed_at`（直接完成记 `close_mode = DIRECT`）；返厂维修且设备在维修中时回库并生成维修归还流水，现场维修不改库存；现场改返厂后（设备已经库存账进维修区）须用 `depot-complete` 选去向（409）（S6 现场维修经院方确认关闭，见第 18 节）
- 重新打开：仅 `COMPLETED`；原因必填（400“请填写重新打开的原因”）；`reopen_count + 1`；清空关闭时间与方式；返厂维修且设备在库时回到维修状态并生成维修出库流水（现场维修不改）；设备时间线记“维修重新打开”；事件 `REPAIR_REOPENED`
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
  - 若提供换货设备，换货设备必须存在、处于 `STOCK`、且型号与原设备一致；所在仓库计入可用、未被合同预留（S5）
- 数值关系：
  - `actual_deduction` 不能为负
  - 若退款关联销售合同，`actual_deduction` 不能超过合同当前已收金额
- 派生：
  - 退款型：生成负数收款记录，并冲减 `received_amount`
  - 换货型：更新换货设备状态并生成换货出库流水
  - 检验合格（`OK`）：原设备回到原仓库（已停用则默认总仓）在库（S5）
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
  - 所有设备都必须处于 `STOCK`；所在仓库计入可用、未被合同预留（S5）
- 派生：
  - 借用方信息从出借合同继承
  - 生成 `start_date` / `due_date`
  - 经库存账生成借出出库单与流水，设备状态切换为 `LOAN`
- 权限：`loan.edit`（编辑借出单）
- 操作人：取自登录会话写 `operator` / `operator_id`，忽略请求体 `operator`
- 当前状态：`已落地`

### `PUT /api/loans/:id/close`
- 必须校验：
  - 借出单存在
  - 只有 `ACTIVE` 借出单允许归还
- 派生：
  - 借出单状态切换为 `RETURNED`
  - 经库存账生成归还入库单与流水：仍在借出中的设备回到借出前所在仓库（已停用则默认总仓），状态恢复为 `STOCK`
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
- S5 追加：入库冲红时设备有有效预留、让步接收确认中、或之后有验收以外的库存单据的视为有后续单据；待检记录同步作废。数量物料的入库 / 出库单，以及领用（`ISSUE_OUT`）、盘盈 / 盘亏（`STOCKTAKE_GAIN` / `STOCKTAKE_LOSS`）、位置调整（`LOCATION_ADJUST`）单走通用冲红：`quantities: { 单据行: 数量 }` 部分冲红，不超过未冲数量；序列号须仍是该单据最后改动的且状态位置未变、未预留；按原单据的变动记录把设备与数量恢复到原单据之前（原单据新建的档案置为已冲红）；采购 / 销售数量单据同时回退合同执行数量；领用冲红部分视为已退回（Property 7）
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
- 规则：携带 `X-Request-Id` 时，同一用户同一请求号只执行一次，重复提交返回首次结果（响应头 `X-Idempotent-Replay: 1`）；只记录成功（2xx）；校验失败（4xx）与 5xx 不记录，改正后用同一请求号可重新执行（S5 调整）；记录保留 24 小时
- 当前状态：`已落地`

---

## 17. 仓储作业（见 `.kiro/specs/warehouse-operations`，代码在 `backend/warehouse/`、`backend/stocktake/`、`backend/confirm/`，规则在 `shared/domain/{inventory,stocktake,confirmFlow}.ts`）

### 全部库存写入通用（`backend/warehouse/ledger.ts` 的 `postStockDocument`）
- 规则：采购入库、销售出库、借出与归还、到货验收、调拨、领用 / 退料 / 旧件、报废、盘点调整、通用冲红一律经库存账写入；数量余额不为负（表约束 + 写前检查，不足返回 409 “{产品}在{仓库}只剩 n”）；在库序列号只属于一个仓库；移出时设备须在库且在所述仓库；按序列号管理的必须给序列号，按数量管理的必须给数量
- 出库、借出、领用、调拨发出、报废、预留：设备须在库、所在仓库计入可用（待检、不合格、维修、在途不可用），且未预留给其他合同（409 “设备在{仓库}，暂不可用” / “设备已预留给合同 {编号}”）
- 派生：单据、单据行、序列号明细、库存流水（带 `warehouse_id`、`bin_id`；仓库之间移动标 `internal`，不计入月度出入库统计）、设备仓库 / 库位 / 位置文本 / 状态；设备与数量余额的每次变化由触发器写入 `stock_serial_moves` / `stock_qty_moves`（盘点据此还原任意时刻账面）
- 兼容：旧接口按名称传 `warehouse` 时匹配仓库名称或编码，对不上的归入默认总仓
- 属性测试：Property 6（余额不为负、序列号唯一位置、余额 = 变动之和）`tests/warehouse-ledger.property.test.ts`
- 当前状态：`已落地`

### `GET/POST/PUT /api/warehouses`、`POST/PUT /api/warehouses/:id/bins`、`GET /bin-labels`、`GET /api/bin-code/resolve`
- 规则：编码唯一；只能新建总仓、现场备件仓（现场备件仓须关联终端客户）；在途、待检、不合格、维修为系统仓库，不可新建、停用；有库存或未完成调拨 / 盘点时不可停用；负责人须为在职用户；库位编码在仓库内唯一，有库存的库位不可停用；改名同步在库设备的位置文本
- 初始化：首次启动幂等预置主仓 `WH-001`、在途、待检区、不合格区、维修区与确认环节默认配置
- 权限：查看登录即可；维护 `warehouse.manage`
- 当前状态：`已落地`

### `PUT /api/products/:id/stock-settings`（`POST/PUT /api/products` 同规则）
- 规则：成品只能按序列号管理；已有库存、余额或单据后不可改管理方式（409）；按数量管理的物料不能改为成品；安全库存、最高库存不为负且安全 ≤ 最高；有余额的物料不可删除
- 当前状态：`已落地`

### `GET /api/stock/summary`、`GET /api/stock/serials`、`GET /api/inventory`
- 派生：按产品、仓库：在库、其中已预留、可用、待检、不合格、维修区、调拨在途、采购在途（已审核且未终止 / 作废的采购合同未入库数量）、低于安全库存、高于最高库存；序列号明细含库位、入库日期、库龄、预留合同
- 金额：只对有 `contract.amount.view` 的人返回
- 当前状态：`已落地`

### 到货验收 `GET/PUT /api/system-settings/arrival-inspection`、`GET /api/inspections`、`POST /api/inspections/:arrivalDocId/results`、`/:lineId/return-supplier`、`/:lineId/concession`
- 规则：开关默认关闭；开启后采购入库进待检区并逐台 / 按批生成待检记录（目标仓库须为总仓或现场备件仓）；整机合格须完成四项开箱检查；不合格原因必填；数量物料可拆分验收；已验收的不能重复验收；退回供应商、让步接收仅限不合格未处置的；让步接收经确认环节
- 派生：合格 `INSPECT_PASS`、不合格 `INSPECT_FAIL` 移库；退回供应商出库、合同 `delivered_quantity` 减少、设备 `RETURNED`（之后同序列号可重新到货）；让步接收同意后 `CONCESSION_IN` 移入目标仓库；S2 `INBOUND_ALL` 按“已入库 − 待检 − 不合格未处置”判断
- 当前状态：`已落地`

### 预留 `GET/POST /api/sales-contracts/:id/reservations`、`POST /api/reservations/:id/release`
- 规则：合同负责人或 `stock.outbound`；合同已审核且未终止 / 作废；预留 ≤ 明细“数量 − 已出库 − 已有预留”且 ≤ 可用（400 给出最多还能预留多少）；序列号同时只能一条有效预留（唯一索引）；不传序列号按入库先后自动选；释放原因必填
- 派生：出库预留给本合同的设备记为已出库；出了未预留的库存时释放等量预留；合同作废、终止、撤销审核释放全部，变更减少数量释放多余；S2 `RESERVED_ALL`（已出库 + 有效预留 ≥ 计划数量）重新判断
- 当前状态：`已落地`

### 调拨 `POST /api/transfers`、`/:id/send`、`/:id/cancel`、`/:id/receive`、`/:id/reassign-receiver`、`/:id/reverse`
- 规则：源、目标仓库不同，目标启用，均不能是在途仓；调拨原因必填；发出时序列号须在源仓库、未预留，数量不超过源仓库可用；撤销仅限草稿且原因必填；签收人为转交后的签收人，否则目标仓库负责人（没有负责人时为有调拨权限的人）；每行签收 + 拒收 ≤ 发出；拒收原因必填；超过 7 天未签收时库管负责人（`warehouse.manage`）可代签，原因必填；反向调拨仅限已签收
- 派生：发出 `TRANSFER_OUT` 源 → 在途；签收 `TRANSFER_IN` 在途 → 目标；拒收 `TRANSFER_REJECT` 在途 → 源；状态 在途 / 部分签收 / 已签收 / 已拒收；事件：待签收、拒收或代签结果
- 属性测试：Property 5（调拨守恒）
- 当前状态：`已落地`

### 领用 `POST /api/material-issues`、`/:id/return`、`/:id/old-parts`
- 规则：维修领用须关联未完成的维修工单，其他领用用途必填；默认仓库为工单终端客户的现场备件仓，没有则总仓；仓库须计入可用；序列号须在该仓库、可用；数量不超过可用；只有维修领用可登记旧件，去向在枚举内；退料仅领用人或库管，≤ 领用 − 已退，序列号须仍为“已领用”；旧件交回须登记过旧件、不重复交回，序列号旧件不能是在库设备
- 派生：`ISSUE_OUT`（序列号状态“已领用”）；退料 `ISSUE_RETURN` 回原仓库原库位；旧件 `OLD_PART_IN` 入维修区（无档案时新建，来源“旧件”）；领用单状态；领用单可按 S3 冲红（冲红部分视为已退回）
- 当前状态：`已落地`

### 报废 `POST /api/scrap-orders`、`PUT /:id`、`/:id/submit | withdraw | cancel | execute | disposal`、`GET /:id/export`
- 规则：原因在枚举内、鉴定意见必填；序列号须在库、未预留；数量不超过所在仓库库位余额；仅草稿 / 被退回 / 已撤回可修改与提交（提交时重新校验物料仍在库）；撤回仅确认中；撤销仅限审批通过未出库或未提交，原因必填；报废出库仅限审批通过；处置登记仅限已出库
- 派生：确认环节；出库 `SCRAP_OUT`（设备“已报废”）；《报废情况说明》附表 CSV
- 当前状态：`已落地`

### 确认环节 `GET/PUT /api/confirm-configs/:bizType`、`GET /api/confirm-tasks`、`POST /api/confirm-tasks/:id/approve | return | reject | transfer | intervene`
- 配置：报废、让步接收、盘点差异各一条环节清单；每环节只配名称、处理人（指定人员 / 发起人上级 / 仓库负责人 / 运维负责人）、时限、超时（提醒 / 转交）、金额门槛；指定人员须在职；至少一个启用环节
- 规则：只有当前处理人能处理；退回、不同意、转交原因必填；处理人仅为发起人、或与上一环节同一人时自动通过；找不到处理人交系统管理员并提醒；代理期内转给代理人；超时提醒、超时转交（截止时间从转交时刻重算）；管理员（`flow.intervene`）可换人、跳过；发起人可撤回；业务金额低于门槛的环节跳过；停用交接时待办一并转给接手人
- 派生：日志 `confirm_logs`；事件 到达 / 快到期 / 超时 / 转交 / 结果 / 找不到处理人
- 当前状态：`已落地`

### 盘点 `POST /api/stocktakes`、`/:id/start | void | scans | submit | recount | review-confirm | withdraw-confirm`、`PUT /:id/diffs/:diffId`、`PUT /:id/scans/:scanId`、`GET /:id/progress | diffs | report`、`/api/stocktake-schedules`
- 规则：类型、仓库、计划日期、复核人、至少一名盘点人必填，复核人不能是盘点人；开始仅盘点人或盘点管理员；扫码仅盘点中、仅盘点人，位置须在范围内，按 `client_scan_id` 去重（离线重传不重复计数），同一序列号再扫记“已盘过”不计数；数量物料重录覆盖上一条；提交时有未盘项须确认，库管负责人可代提交；差异处理仅复核人、仅待复核；处理方式按差异类型限定，账面已售出 / 借出的“状态不符”须补录单据；复核确认前每条差异须有原因与处理方式，“补录单据”须已自动消除，未知序列号须选型号；作废仅限确认前，原因必填
- 派生：开始时账存快照（不冻结业务）；差异按“扫码 / 录入时刻账面”计算，盘点期间业务移出范围的不算差异，扫码后补录单据使账实一致的自动消除；退回重盘作废指定库位 / 物料的扫码并让相关盘点人重新提交；有调整库存或报损时经确认环节，否则复核确认即完成；确认后生成盘盈（建设备档案，来源“盘盈”）、盘亏（设备“盘亏”）、位置 / 状态调整单、报废单；调整单可冲红，盘点单不回退、报告标注“调整已部分冲红”；报告 CSV（金额按权限）；周期规则每月 / 每季 / 每年指定日生成，同一周期只生成一次
- 属性测试：Property 1～3（无假差异、真实差异被识别、扫码幂等）`tests/warehouse.property.test.ts`；Property 7（调整可撤回）`tests/warehouse-ledger.property.test.ts`
- 当前状态：`已落地`

### 年度核对 `GET /api/asset-checks`、`POST /api/asset-checks/:id/result`
- 规则：每年 12 月 1 日列出全年未扫到的在用设备（按终端客户对应的运维工程师，没有则运维负责人）；结果在枚举内；位置更正须给出新位置；确认丢失、已撤回须填写说明
- 派生：找到 / 位置更正更新最近看见时间；确认丢失设备状态“盘亏”；扫码查看设备、维修建单与完成、盘点扫到时更新最近看见时间（S6 巡查上线后同样更新）
- 当前状态：`已落地`（“位置不符”待 S6 巡查数据）

### 仓储提醒（`backend/warehouse/jobs.ts`，每 5 分钟确认环节调度；每天 8:00 起每日扫描；测试用 `runWarehouseJobsAt(now)`）
- 低于安全库存（同一产品一天一次）、待检超过 2 个工作日、预留超过 30 天（每周一次）、调拨超过预计到达日 + 2 天（每天，满 7 天同时提醒库管负责人可代签）、旧件 5 个工作日未交回、盘点计划日前 1 天、计划日后 1 个工作日未开始、盘点未提交、盘点待复核 / 退回重盘、每月 1 日呆滞库存（库龄 > 180 天）、12 月 1 日资产核对任务；事件经 S4 提醒规则投递
- 当前状态：`已落地`

---

## 18. 现场运维（见 `.kiro/specs/site-operations`，代码在 `backend/site/`，规则在 `shared/domain/{siteOps,repairSla,assessment,siteSeeds}.ts`）

### 通用
- 记录级权限在服务内判断：执行人 / 实施负责人 / 讲师 / 异常责任人 / 驻场人员 / 运维负责人（S4 通知设置指定，或有 `site.manage`）/ 部门负责人（月报定稿）；路由级权限见 `routePermissions.ts`“现场运维（S6）”
- 已提交的记录只追加不修改：巡查养护记录更正生成 `{原编号}-G{n}`、成绩更正追加一行、签到作废留原因（Property 8）
- 事件写入 `domain_events`，由 S4 提醒规则投递；一级故障规则必达
- 调度：`backend/site/scheduler.ts`；`EMS_NO_LISTEN=1` 时不启动，测试用 `runSiteJobs(now)`
- 当前状态：`已落地`

### 运维档案 `GET/PUT /api/site-profiles/:terminalCustomerId`、`GET /:tid/open-work`；位置 `GET/POST/PUT /api/site-locations`
- 规则：终端客户须存在；默认工程师、调度、驻场人员须为在职用户；院内责任人手机 11 位；年销售额档次、管理范围在枚举内；科室名称、科室类型必填；还有设备的位置不能停用（409）
- 派生：每个字段变更写操作日志；改默认工程师可选 `transfer_open_work` 把未完成计划、工单（负责人一并改）、异常转给新工程师；更换自查表附件时记录年度
- 权限：查看 `site.view`；维护 `site.manage`
- 当前状态：`已落地`

### `PUT /api/products/:id/device-category`
- 规则：类别在 `DEVICE_CATEGORY` 枚举内（可清空）；决定检查项、计划规则、分级规则的适用
- 权限：`product.edit`
- 当前状态：`已落地`

### 设备运行状态 `GET /api/devices/:id/site`、`POST /api/devices/:id/suspend | resume | withdraw | site-move`
- 规则：状态转移按 `nextOperationStatus`（待安装 → 试运行 → 在用 ⇄ 停用，→ 已撤出）；停用、撤出、搬迁原因 / 新位置必填；停用满 30 天恢复前须有停用后提交的专项检查记录（409）
- 派生：有终端客户的销售出库 → 待安装；出库冲红 → 清空待安装（已进入验收的设备不能冲红出库，须先撤销验收）；退货处理、借出归还、返厂入库 / 报废 → 已撤出；停用 / 撤出取消未完成计划（专项除外）；停用满 30 天生成专项检查计划并提醒；一、二级未关闭工单显示“维修中”标记，不改运行状态
- 当前状态：`已落地`

### 安装验收 `GET /api/acceptances`、`/contracts`、`/candidates`、`/:id`；`GET/PUT /api/acceptance-tests`（测试项模板，`site.manage`，编码唯一、至少一项）；`POST /api/acceptances`、`PUT /:id`、`POST /:id/trial | request-confirm | revoke`
- 规则：销售合同已审核且有终端客户；运维档案有院内责任人、手机与默认工程师（409“请先在运维档案中填写院内责任人和默认工程师”）；设备属于该合同、已出库、待安装或试运行、不在其他进行中的验收单；每台须选本医院启用的安装位置；仅实施负责人或运维负责人可操作；进入试运行须测试项全部通过或不适用；有条件通过须有遗留项（内容、责任人、期限）；撤销仅运维负责人、原因必填、该批设备验收后没有巡查与维修记录
- 派生：试运行写安装位置、`trial_started_at`；不通过 → 整改后再次试运行为新一轮；通过 / 有条件通过经院方确认后：设备在用、投用日期、维保截止（投用日 + 合同维保月数）、遗留项生成异常跟踪、事件 `ACCEPTANCE_DONE`、S2 `ACCEPTANCE_DONE` 重新判断、S3 触发事件 `ACCEPTANCE` 取最后一台设备验收日期（无安装验收的合同仍取验收单附件日期）；撤销：设备回试运行、取消计划与遗留项、S2 环节重开
- 当前状态：`已落地`

### 检查项 `GET/POST/PUT /api/check-items`；计划规则 `GET/PUT /api/plan-rules`；年度计划 `GET /api/annual-plan`、`/export`
- 规则：检查项类别、检查类别、名称必填；数值项须有范围；计划规则生成 / 截止规则须能解析（`M1`、`QEND_M1`、`MM-DD`；`M25`、`MEND`、`QEND_LAST_WORKDAY`、`MM-DD`）
- 派生：首次启动写入示例检查项（HW-BD-01～05、08、HW-TZ-01）、计划规则、分级规则、验收测试项、考核评分项（均可改）；年度计划按规则逐月排出（HW-TZ-04 年度计划 CSV）
- 当前状态：`已落地`

### 计划 `GET /api/maintenance-plans`、`POST /generate | special`、`POST /:id/reassign | adjust`
- 规则：每天 0:30 生成；只为生成日前已试运行 / 在用的设备生成；同一设备、检查类别、周期唯一（Property 1）；停机后在截止前补生成；改派、调整须原因，仅本人或运维负责人；专项检查原因必填
- 派生：编号 `JH-YYYYMM-NNNN`；工程师取运维档案默认工程师，缺失时运维负责人并提醒档案不完整；到期前 5 天、逾期提醒
- 当前状态：`已落地`

### 巡查养护记录 `POST /api/inspection-records/start | not-found`、`PUT /:id`、`POST /:id/submit | correct | void`、`GET /:id/print`
- 规则：扫到的设备须为计划设备（400“扫到的是 {SN}，不是本计划设备”）；设备须试运行 / 在用（专项检查允许停用）；只有执行人能填写、提交；已提交不可修改（409）；异常项须说明、照片、现场处置；关键项异常须选转异常跟踪或维修工单；数值超范围判异常；传感器比对须填参考仪器且证书在有效期内（409）；转维修须设备有销售合同；更正须原因；作废仅运维负责人、原因必填
- 派生：开始与提交更新 `last_seen_at`；检查项按开始时快照；提交生成异常跟踪（关键项严重程度“高”）/ 现场维修工单，计划完成，状态待院方确认；找不到设备：记录关闭、计划完成、生成在用设备核对任务（S5）、事件；作废：计划回到待执行、未用的短信链接失效；打印版按 HW-BD 表单
- 当前状态：`已落地`

### 院方确认 `GET/POST /api/site-confirmations`、`POST /:id/resend | close-unconfirmed`；`GET/POST /api/public/confirm/:token`（免登录）
- 规则：巡查养护记录、维修工单、安装验收共用；只有业务处理人可发起 / 重发 / 关闭；同一业务同时只有一条进行中的短信确认（409；可重发，或院方到场时改为现场签名，未用的短信链接作废）；现场签名须有签字人与签名附件；短信发到运维档案院内责任人（可指定 11 位手机号）；链接 32 字节随机、库内只存哈希、7 天有效、只能使用一次（410“链接已失效，请联系工程师”，Property 4）；只显示设备、日期、结果摘要；有异议须填写意见；未确认关闭须发起满 5 个工作日且说明联系情况
- 派生：确认 → 业务回调（记录“院方已确认 / 院方未确认关闭”；工单关闭 `close_mode`；验收结论生效）；有异议 → 记录保持待确认，通知工程师与运维负责人，可重新发起；1 个工作日未确认自动重发（旧链接失效），3 个工作日提醒工程师与驻场
- 当前状态：`已落地`

### 异常跟踪 `GET /api/site-issues`、`POST /api/site-issues`、`/:id/close | to-repair | transfer | adjust-due`
- 规则：说明必填；严重程度高 / 中 / 低，期限缺省 3 / 7 / 30 天；只有责任人或运维负责人可处理；关闭须验证结果；转维修须设备有销售合同；转交、调整期限原因必填
- 派生：编号 `YC-`；到期前 1 天、逾期每个工作日提醒，逾期 3 天起同时提醒运维负责人；转维修生成现场维修工单并互相关联
- 当前状态：`已落地`

### 维修时限与现场 / 返厂（第 5 节扩展）`GET /api/repairs/:id/site`、`POST /api/repairs/:id/respond | onsite | hold | resume | recover | set-level | set-mode | reassign | cancel | depot-complete`；`GET/PUT /api/system-settings/repair-sla`、`/api/repair-level-rules`
- 规则：仅处理工程师、运维负责人、调度（未指派时有 `repair.edit` 的人）可操作；有效响应须初步判断、临时措施、是否到场；到场须扫到工单设备（400“请扫描故障设备的二维码”）；挂起原因在枚举内，已恢复不能挂起；已恢复须原因分类、措施、复测照片，返厂维修不走“已恢复”；调级、改模式、改派、取消原因必填；返厂完成须选去向与维修结果；时限设置为正数
- 派生：报修时按类别 + 现象定级（冒烟、异味、进水恒为一级；未命中为二级，Property 3）；一级立即推送工程师、运维负责人、驻场（必达）；免登录扫码报修的负责人为该医院默认工程师；数据范围上处理工程师（`technician_id`）与负责人同样可见，改派时负责人随之变更；时限按自然时长：响应 2 小时、到场 48 小时（报修起算），恢复用时扣除挂起（Property 2）；到期前 30 分钟 / 12 小时提醒；响应超时升级运维负责人，再过 2 小时升级部门负责人；挂起超过 3 个工作日提醒；已恢复后发起院方确认，确认后工单关闭；改返厂：设备经库存账移到维修区（状态维修中），改回现场恢复原状态；返厂去向：送回原医院（恢复原状态与位置）、入库（`REPAIR_STOCK_IN` 进总仓，解除销售合同，设备撤出运维）、报废（进维修区并生成报废单，走报废确认）；取消：返厂中的设备恢复原状态，短信通知报修人；全部写 `repair_logs`
- 属性测试：Property 5（现场维修不改库存状态、仓库，不产生库存流水）
- 当前状态：`已落地`

### 送修单 `GET/POST /api/repair-outs`、`POST /:id/send | return`
- 规则：须选供应商与设备或部件；发出须有预计返回日期；只有已发出的能登记返回，维修结果必填，费用不为负
- 派生：按设备采购合同质保判断是否在供应商质保内；超过预计返回日期每天提醒一次
- 当前状态：`已落地`

### 培训 `GET/POST /api/trainings`、`GET /:id/print`、`POST /:id/photos | attendees`、`POST /api/training-attendees/:id/void`；签到 `GET /api/public/trainings/:token`、`POST /:token/signin`（免登录）
- 规则：医院、主题、开始时间、时长必填；签到在开始前 30 分钟至结束后 2 小时内（410“签到已结束，请联系讲师补录”）；姓名、科室、11 位手机号必填；同一培训同一手机号只签一次（作废的除外）；补录、作废、照片仅讲师或运维负责人，作废原因必填
- 派生：讲师补录标注来源；HW-BD-09 / 10 打印版
- 当前状态：`已落地`

### 考核 `POST /api/training-attendees/:id/scores`、`POST /api/exam-scores/:id/correct`、`GET/PUT /api/exam-items`；新进人员 `GET/POST /api/new-staff`
- 规则：评分项满分合计 100、编码唯一；每项得分 0～满分；成绩录入后不能再录（409“成绩不可修改，请使用“更正””）；补考仅限不合格的；更正仅最近一轮、原因必填；新进人员仅该医院驻场或运维负责人登记
- 派生：总分 ≥ 80 且关键项均 ≥ 60% 为合格；不合格补考截止 = 10 个工作日，截止前 2 天提醒讲师与驻场；同一医院同一手机号考核合格即覆盖新进人员；登记 7 天未合格提醒驻场与讲师
- 当前状态：`已落地`

### SPD 核查 `GET /api/spd-checks`、`GET/PUT /:id`、`POST /:id/submit | to-issue`
- 规则：仅该医院驻场或运维负责人；当日处理数 ≤ 差异总数且不为负；提交须填日清两项；月结已完成、各类预警已推送须附对应附件；已提交不可修改
- 派生：每月 5 日为有在用设备的终端客户生成上月核查待办（同一医院同月唯一），通知驻场；转异常给默认工程师
- 当前状态：`已落地`

### 考核看板 `GET /api/assessment/board`、证据包 `GET /api/assessment/evidence`
- 规则：期间缺省为截至上月的 12 个月，最长 36 个月；只取系统中真实记录
- 派生：第 29～38 项按设计文档判定“齐全 / 有缺口 / 不达标 / 未开展”与缺什么（补充证据不倒退，Property 6）；证据包 ZIP 按评分项分文件夹：看板结果、记录打印版、签名与照片、附件、HW-TZ 台账 CSV、缺口说明
- 权限：`report.view`
- 当前状态：`已落地`

### 运维月报 `GET /api/monthly-reports`、`GET/PUT /:month`、`POST /:month/regenerate | finalize | reopen`、`GET /:month/print`；台账 `GET /api/ledgers/hw-tz-01 | hw-tz-02 | hw-tz-03`
- 规则：编辑仅运维负责人或部门负责人；定稿仅部门负责人，未达标指标须填原因；定稿后只读（409），撤回定稿须原因并留痕；人工补充条目须有内容
- 派生：每月 1 日生成上月草稿；13 项指标按 HW-TZ-04 口径计算，分母为 0 显示“—”（Property 7）；本月完成工作取工单、验收、培训、巡查养护，下月计划取未完成计划、年度计划、补考；重新计算保留人工条目与原因；台账按 HW-TZ-01～03 列导出（CSV 打包 ZIP，手机号脱敏）
- 权限：`report.view`
- 当前状态：`已落地`
