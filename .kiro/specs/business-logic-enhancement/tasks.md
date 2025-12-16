# Implementation Plan

- [x] 1. 数据库 Schema 扩展与类型定义
  - [x] 1.1 在 backend/server.ts 中添加新数据表的 Schema 定义
    - 添加 purchase_contract_lines 表
    - 添加 sales_contract_lines 表
    - 添加 payment_records 表
    - 添加 receipt_records 表
    - 添加 invoice_records 表
    - 添加 operation_logs 表
    - 扩展 repair_tickets 表字段
    - _Requirements: 1.1, 2.1, 2.2, 3.1, 4.1, 4.2, 5.1, 5.2, 6.1_

  - [x] 1.2 在 types.ts 中添加新的 TypeScript 类型定义
    - ContractLine 接口
    - PaymentRecord 接口
    - ReceiptRecord 接口
    - InvoiceRecord 接口
    - OperationLog 接口
    - RepairTicketExtended 接口
    - DashboardEnhancedStats 接口
    - _Requirements: 1.1, 2.1, 3.1, 4.1, 5.1, 6.1, 7.1_

  - [x] 1.3 编写属性测试：合同明细行金额计算
    - **Property 1: 合同明细行金额计算一致性**
    - **Validates: Requirements 1.1, 3.1**

- [x] 2. 合同明细行 API 实现
  - [x] 2.1 实现采购合同明细行 CRUD API
    - GET /api/purchase-contracts/:id/lines
    - POST /api/purchase-contracts/:id/lines
    - PUT /api/purchase-contracts/:id/lines/:lineId
    - DELETE /api/purchase-contracts/:id/lines/:lineId
    - _Requirements: 1.1, 1.2_

  - [x] 2.2 实现销售合同明细行 CRUD API
    - GET /api/sales-contracts/:id/lines
    - POST /api/sales-contracts/:id/lines
    - PUT /api/sales-contracts/:id/lines/:lineId
    - DELETE /api/sales-contracts/:id/lines/:lineId
    - _Requirements: 3.1, 3.2_

  - [x] 2.3 修改入库 API 以更新明细行已入库数量
    - 修改 /api/purchase-contracts/:id/inbound
    - 自动更新 delivered_quantity
    - _Requirements: 1.3, 1.4_

  - [x] 2.4 修改出库 API 以更新明细行已发货数量
    - 修改 /api/sales-contracts/:id/outbound
    - 自动更新 shipped_quantity
    - _Requirements: 3.3, 3.4_

  - [x] 2.5 编写属性测试：入库/出库数量更新
    - **Property 2: 入库/出库数量更新正确性**
    - **Validates: Requirements 1.3, 3.3**

  - [x] 2.6 编写属性测试：合同执行状态自动计算
    - **Property 3: 合同执行状态自动计算**
    - **Validates: Requirements 1.4, 1.5, 3.4**

- [x] 3. 财务记录 API 实现
  - [x] 3.1 实现付款记录 API
    - GET /api/purchase-contracts/:id/payments
    - POST /api/purchase-contracts/:id/payments
    - 自动累加合同 paid_amount
    - _Requirements: 2.2, 2.3, 2.4_

  - [x] 3.2 实现收款记录 API
    - GET /api/sales-contracts/:id/receipts
    - POST /api/sales-contracts/:id/receipts
    - 自动累加合同 received_amount
    - _Requirements: 4.2, 4.3, 4.4_

  - [x] 3.3 实现发票记录 API
    - GET /api/contracts/:id/invoices
    - POST /api/contracts/:id/invoices
    - 支持 PURCHASE/SALES 类型
    - 自动累加合同 invoiced_amount
    - _Requirements: 2.1, 4.1_

  - [x] 3.4 编写属性测试：财务记录累加一致性
    - **Property 4: 财务记录累加一致性**
    - **Validates: Requirements 2.1, 2.2, 4.1, 4.2**

  - [x] 3.5 编写属性测试：财务状态自动计算
    - **Property 5: 财务状态自动计算**
    - **Validates: Requirements 2.4, 4.4**

  - [x] 3.6 编写属性测试：财务记录时间排序
    - **Property 6: 财务记录时间排序**
    - **Validates: Requirements 2.5, 4.5**

- [x] 4. 操作日志 API 实现
  - [x] 4.1 实现操作日志记录工具函数
    - createOperationLog 函数
    - 支持多种操作类型
    - _Requirements: 6.1, 6.2_

  - [x] 4.2 在财务操作中集成日志记录
    - 付款、收款、到票、开票操作自动记录
    - _Requirements: 6.1_

  - [x] 4.3 在合同更新中集成变更日志
    - 关键字段变更记录新旧值
    - _Requirements: 6.2_

  - [x] 4.4 实现操作日志查询 API
    - GET /api/operation-logs
    - 支持按实体类型和ID筛选
    - _Requirements: 6.3_

  - [x] 4.5 编写属性测试：操作自动留痕
    - **Property 7: 操作自动留痕**
    - **Validates: Requirements 5.3, 6.1, 6.2, 6.4**

- [x] 5. Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. 维修工单扩展
  - [x] 6.1 扩展维修工单 API
    - 添加问题分类、故障原因、处理方案等字段
    - 更新 GET/POST/PUT 端点
    - _Requirements: 5.1, 5.2, 5.4_

  - [x] 6.2 实现设备维修历史查询
    - GET /api/devices/:sn/repairs
    - 返回设备关联的所有维修记录
    - _Requirements: 5.5_

  - [x] 6.3 添加问题分类枚举
    - REPAIR_CATEGORY: 硬件故障/软件问题/人为损坏/其他
    - _Requirements: 5.1_

  - [x] 6.4 编写属性测试：维修工单问题分类必填
    - **Property 8: 维修工单问题分类必填**
    - **Validates: Requirements 5.1**

- [x] 7. Dashboard 增强 API
  - [x] 7.1 实现增强统计 API
    - GET /api/stats/dashboard-enhanced
    - 采购执行概览统计
    - 销售执行概览统计
    - _Requirements: 7.1, 7.2_

  - [x] 7.2 实现维保预警查询
    - 查询30天内到期的销售合同
    - _Requirements: 7.3_

  - [x] 7.3 实现维修问题统计
    - 按问题分类统计数量
    - 高频故障产品 Top5
    - _Requirements: 7.4_

  - [x] 7.4 编写属性测试：维保预警筛选正确性
    - **Property 9: 维保预警筛选正确性**
    - **Validates: Requirements 7.3**

  - [x] 7.5 编写属性测试：Dashboard 统计数据一致性
    - **Property 10: Dashboard 统计数据一致性**
    - **Validates: Requirements 7.1, 7.2**

- [x] 8. 前端 API 服务层更新
  - [x] 8.1 在 services/api.ts 中添加新 API 方法
    - 合同明细行 API
    - 付款/收款记录 API
    - 发票记录 API
    - 操作日志 API
    - 增强统计 API
    - _Requirements: 1.1, 2.1, 3.1, 4.1, 6.3, 7.1_

- [x] 9. 合同详情页重构
  - [x] 9.1 创建 ContractDetailTabs 组件
    - 标签页结构：基本信息、合同明细、财务记录、操作日志
    - _Requirements: 8.1_

  - [x] 9.2 创建 ContractLinesTable 组件
    - 显示明细行列表
    - 支持添加/编辑/删除明细行
    - 显示执行进度
    - _Requirements: 1.2, 3.2_

  - [x] 9.3 创建 FinancialRecordsPanel 组件
    - 付款/收款记录列表
    - 发票记录列表
    - 进度条显示
    - _Requirements: 2.3, 2.5, 4.3, 4.5_

  - [x] 9.4 创建 OperationLogsPanel 组件
    - 操作历史时间线
    - _Requirements: 6.3_

- [x] 10. 财务操作弹窗组件
  - [x] 10.1 创建 PaymentModal 组件
    - 付款登记表单
    - 金额、日期、方式、备注字段
    - _Requirements: 2.2, 8.2_

  - [x] 10.2 创建 ReceiptModal 组件
    - 收款登记表单
    - _Requirements: 4.2, 8.2_

  - [x] 10.3 创建 InvoiceModal 组件
    - 发票登记表单
    - 支持采购到票和销售开票
    - _Requirements: 2.1, 4.1, 8.2_

- [x] 11. 进度显示组件
  - [x] 11.1 创建 ProgressBar 组件
    - 进度条 UI
    - 颜色状态映射（绿/黄/灰）
    - _Requirements: 8.4_

  - [x] 11.2 创建 StatusBadge 组件
    - 执行状态标签
    - 财务状态标签
    - _Requirements: 1.4, 2.4, 3.4, 4.4_

  - [x] 11.3 编写属性测试：进度状态颜色映射
    - **Property 11: 进度状态颜色映射**
    - **Validates: Requirements 8.4**

- [x] 12. 维修工单详情增强
  - [x] 12.1 更新 RepairList 组件
    - 添加问题分类筛选
    - 显示问题分类列
    - _Requirements: 5.1, 8.5_

  - [x] 12.2 创建 RepairDetailModal 组件
    - 完整维修信息表单
    - 故障原因、处理方案、配件、费用字段
    - _Requirements: 5.2, 5.4_

- [x] 13. Dashboard 增强
  - [x] 13.1 更新 Dashboard 组件
    - 采购执行概览卡片
    - 销售执行概览卡片
    - _Requirements: 7.1, 7.2_

  - [x] 13.2 添加维保预警列表
    - 30天内到期合同列表
    - 点击跳转到合同详情
    - _Requirements: 7.3, 7.5_

  - [x] 13.3 添加维修问题统计图表
    - 问题分类饼图
    - 高频故障产品柱状图
    - _Requirements: 7.4_

- [x] 14. 合同列表筛选增强
  - [x] 14.1 更新 ContractList 组件
    - 添加执行状态筛选
    - 添加财务状态筛选
    - _Requirements: 8.5_

- [x] 15. Final Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.
