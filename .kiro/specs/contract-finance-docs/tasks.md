# 实现计划

- [x] 1. 规则层
  - [x] 1.1 `shared/domain/paymentTerms.ts`：`splitByRatio`、`validateTermsTotal`、`resolveTriggerDate`、`computePlanDate`、`allocateRecords`、`termStatus`、`TERM_PRESETS`
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.7, 2.8, 3.3, 3.4_
  - [x] 1.2 属性测试：Property 1 款项合计、Property 2 分摊守恒、Property 3 计划日期
    - **Validates: Requirements 2.4, 2.5, 2.7, 3.3, 3.4**
  - [x] 1.3 `shared/domain/reversal.ts`：`validateFinanceReversal`、`validateStockReversal`
    - _Requirements: 4.2, 4.3, 4.4, 5.2, 6.2_
  - [x] 1.4 属性测试：Property 4 冲销、Property 6 冲红前置
    - **Validates: Requirements 4.2, 4.4, 4.5, 5.2, 6.2**

- [x] 2. 数据库
  - [x] 2.1 新建 `attachments`、`contract_payment_terms`、`system_settings`
    - _Requirements: 1.1, 2.1, 7.1_
  - [x] 2.2 扩展现有表：财务三表加分摊与冲销列、发票加红字号、收款加确认列；库存单据与序列号明细加冲红列；退货处理生成的负数收款写 `RETURN_DEDUCTION`
    - _Requirements: 4.1, 5.3, 6.3, 7.2_
  - [x] 2.3 枚举：`PAYMENT_TERM_NAME`、`ATTACHMENT_KIND`、设备状态 `REVERSED`、流水类型两项冲红；S1 权限清单追加 `stock.reverse`
    - _Requirements: 1.1, 2.1, 5.3_
  - [x] 2.4 `getContractSnapshot` 与差异纳入款项；S2 关键内容摘要纳入款项
    - _Requirements: 2.6_

- [x] 3. 附件
  - [x] 3.1 引入 `multer`；上传（魔数校验、sha256 去重、事务外写盘）、列表、下载、删除
    - _Requirements: 1.1–1.4_
  - [x] 3.2 接入 S2 环节必传附件校验；启用 S2 自动条件 `SIGNED_COPY`
    - _Requirements: 1.5_

- [x] 4. 款项与财务
  - [x] 4.1 款项读写、常用组合；冻结时拒绝
    - _Requirements: 2.1–2.9_
  - [x] 4.2 财务登记接受 `term_id`、校验余额；返回 `terms` 与当前环节；启用 S2 自动条件 `TERM_SETTLED`
    - _Requirements: 3.1, 3.2_
  - [x] 4.3 冲销与红冲接口；聚合值按全部记录重算；`recheckAuto`
    - _Requirements: 4.1–4.6_
  - [x] 4.4 收款确认开关与确认 / 退回
    - _Requirements: 7.1, 7.2, 7.3_

- [x] 5. 冲红
  - [x] 5.1 入库冲红：校验、反向单据、流水、执行数量、设备 `REVERSED`、时间线、`recheckAuto`；入库接口复用 `REVERSED` 设备档案
    - _Requirements: 5.1–5.5_
  - [x] 5.2 出库冲红：校验、反向单据、流水、执行数量、设备回库、时间线、`recheckAuto`
    - _Requirements: 6.1–6.4_
  - [x] 5.3 属性测试：Property 5 冲红守恒
    - **Validates: Requirements 5.3, 6.3**

- [x] 6. 事件
  - [x] 6.1 款项到期调度（7 天内、当日、逾期每周一）；冲销、红冲、冲红、待确认事件
    - _Requirements: 8.1, 8.2_

- [x] 7. Checkpoint：API 集成测试 `tests/contract-finance-docs.api.test.ts` 与全部回归测试通过；更新 `validation-matrix.md` 第 15 节

- [x] 8. 前端
  - [x] 8.1 通用附件面板
    - _Requirements: 1.1_
  - [x] 8.2 款项编辑器与款项面板；收付款登记选款项
    - _Requirements: 2.1, 2.3, 3.1_
  - [x] 8.3 财务记录面板：类型、冲销、红冲、确认
    - _Requirements: 4.1, 4.2, 4.3, 7.3_
  - [x] 8.4 入库单、出库单详情冲红；设备列表与时间线显示冲红
    - _Requirements: 5.1, 6.1_
