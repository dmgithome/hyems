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
- `待补齐`
  - 当前仓库未检出统一的 `audit_status`、`approved_at`、`approved_by`、`is_locked`、`current_version` 等字段，也未检出统一审核 / 变更单接口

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
- 当前状态：`已落地`

### `PUT /api/companies/:id`
- 必填：
  - `name` 必填
- 关系：
  - 原记录或目标类型为 `TERMINAL_CUSTOMER` 时，必须保留至少一个关联客户
  - 所有关联客户必须存在且为 `CUSTOMER`
  - 主关联客户必须在关联列表内
- 当前状态：`已落地`

### `DELETE /api/companies/:id`
- 必须校验：
  - 若已被采购合同 / 销售合同引用，禁止删除
  - 若后续仍会被维修 / 退货 / 借出 / 优化建议等业务引用，也应禁止删除
- 当前状态：`已落地`
  - 当前已拦截采购合同、销售合同、维修工单、退货单、借出单、优化建议、出借合同等引用

### `POST/PUT/DELETE /api/companies/:id/terminal-customers...`
- 必填：
  - `name` 必填
- 关系：
  - 上级公司必须存在且类型为 `CUSTOMER`
  - 删除前必须检查是否已被销售合同 / 维修 / 退货 / 借出 / 优化建议引用
- 当前状态：`已落地`

### `POST/DELETE /api/customers/:id/link-terminal-customer...`
- 必须校验：
  - 客户必须存在且类型为 `CUSTOMER`
  - 终端客户必须存在且类型为 `TERMINAL_CUSTOMER`
  - 禁止重复关联
  - 解除关联时不能删掉最后一个关联客户
  - 若删掉的是主关联，需要补选新的主关联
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
- 当前状态：`已落地`

### `PUT /api/products/:id`
- 必须校验：
  - 产品本身必须存在
  - 更新字段仍需满足创建时的结构校验
  - 若允许改 `model_code`，必须同步校验唯一性
  - 产品主数据更新后，应同步刷新设备档案中的 `model_name` / `model_code`
- 当前状态：`已落地`

### `DELETE /api/products/:id`
- 必须校验：
  - 若仍有设备库存、采购明细、销售明细引用，禁止删除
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
- 当前状态：`已落地`

---

## 5. 维修工单

### `POST /api/repairs`
- 必填：
  - `ticket_no`、`deviceSn`、`customerId`、`terminalCustomerId`、`issue`、`problem_category`
- 类型 / 枚举：
  - `problem_category` 必须在允许枚举内
- 关系：
  - 设备 SN 必须存在
  - 客户必须存在
  - 终端客户必须属于该客户
- 派生：
  - 创建设备维修流水
  - 设备状态切换到 `REPAIR`
- 当前状态：`已落地`

### `PUT /api/repairs/:id/status`
- 必须校验：
  - 工单存在
  - 状态只能在 `待处理 / 维修中 / 已完成` 中取值
- 派生：
  - 状态日志留痕
  - 完成时设备状态恢复并生成维修归还流水
- 当前状态：`已落地`

### `PUT /api/repairs/:id`
- 必须校验：
  - 工单存在
  - 若更新 `problem_category`，值必须有效
  - 若更新 `status_name`，值必须有效
  - 若更新 `repair_cost`，金额不能为负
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
- 当前状态：`已落地`

### `PUT /api/loans/:id/close`
- 必须校验：
  - 借出单存在
  - 只有 `ACTIVE` 借出单允许归还
- 派生：
  - 借出单状态切换为 `RETURNED`
  - 设备状态恢复为 `STOCK`
  - 生成归还入库流水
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
- 当前状态：`已落地`

### `PUT /api/loan-contracts/:id/status`
- 必须校验：
  - 状态值只能为 `DRAFT | ACTIVE | COMPLETED | CANCELLED`
  - 已结束 / 已取消合同禁止再次变更
  - `COMPLETED` 前必须没有未归还借出单
  - `CANCELLED` 前必须没有借出中的设备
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
- 当前状态：`已落地`

---

## 11. 字典 / 自定义字段

### `POST/PUT /api/enums...`
- 必须校验：
  - 类型编码、名称必填
  - 类型编码唯一
  - 枚举项 `id`、`label` 必填
  - 同一字典下 `id` 唯一
- 当前状态：`已落地`

### `POST/PUT /api/custom-fields...`
- 必须校验：
  - `entity_type`、`key`、`label`、`field_type` 必填
  - `key` 在同一实体内唯一
  - `display_locations`、`value_source`、`condition_rules`、`formula` 结构合法
  - `SELECT` 类型必须有合法 `options_code`
  - `FORMULA` 类型必须校验公式依赖字段存在
- 当前状态：`已落地`

### `PUT /api/devices/:id`
- 必须校验：
  - 设备必须存在
  - 仅允许更新 `location`、`custom_fields`
  - `location` 若传入，必须为字符串
  - `custom_fields` 若传入，必须为对象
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
