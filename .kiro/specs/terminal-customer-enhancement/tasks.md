# 实现计划

- [x] 1. 数据库和类型定义
  - [x] 1.1 新增 TERMINAL_CUSTOMER 枚举项
    - 在后端 server.ts 的枚举初始化中添加 TERMINAL_CUSTOMER 类型
    - _Requirements: 1.1_
  - [x] 1.2 创建 terminal_customer_links 关联表
    - 创建表结构，包含 terminal_customer_id, customer_id, is_primary 字段
    - 添加外键约束和索引
    - _Requirements: 2.3_
  - [x] 1.3 更新 TypeScript 类型定义
    - 在 Company 接口中添加 linked_customers 和 primary_customer_name 字段
    - _Requirements: 1.2, 2.3_
  - [x] 1.4 编写属性测试：主关联客户唯一性
    - **Property 3: 主关联客户唯一性**
    - **Validates: Requirements 2.3, 2.4**

- [x] 2. 后端 API 改造
  - [x] 2.1 改造创建合作伙伴 API
    - 当 type_code='TERMINAL_CUSTOMER' 时，验证 linked_customer_ids 非空
    - 创建合作伙伴后，插入关联表记录
    - _Requirements: 2.1, 2.2_
  - [x] 2.2 编写属性测试：终端客户必须至少关联一个客户
    - **Property 1: 终端客户必须至少关联一个客户**
    - **Validates: Requirements 2.1, 2.2, 2.5**
  - [x] 2.3 改造更新合作伙伴 API
    - 终端客户更新时，同步更新关联表
    - 验证不能删除最后一个关联客户
    - _Requirements: 1.5, 2.5_
  - [x] 2.4 改造获取合作伙伴列表 API
    - 终端客户类型返回时，附带 linked_customers 信息
    - _Requirements: 1.2_
  - [x] 2.5 改造客户关联终端客户查询 API
    - 从关联表查询客户关联的终端客户
    - 保持 /api/customers/:id/terminal-customers 接口兼容
    - _Requirements: 3.1, 5.1_
  - [x] 2.6 编写属性测试：关联客户查询完整性
    - **Property 2: 关联客户查询完整性**
    - **Validates: Requirements 3.1, 3.4, 4.1, 4.2, 4.3, 4.4, 5.1**

- [x] 3. Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. 前端组件改造
  - [x] 4.1 创建 CustomerLinkSelector 组件
    - 多选客户功能
    - 设置主关联功能
    - 至少选择一个的校验
    - _Requirements: 2.1, 2.4_
  - [x] 4.2 改造 CompanyList 表单
    - 当 type_code='TERMINAL_CUSTOMER' 时显示关联客户选择器
    - 表单提交时包含关联客户数据
    - _Requirements: 1.4, 2.1_
  - [x] 4.3 改造 CompanyList 列表显示
    - 终端客户类型显示关联客户信息
    - _Requirements: 1.2_
  - [x] 4.4 更新 api.ts 服务
    - 创建/更新合作伙伴时传递关联客户数据
    - _Requirements: 2.1, 2.3_

- [x] 5. 业务模块适配
  - [x] 5.1 更新销售合同终端客户选择
    - 使用新的关联查询 API
    - _Requirements: 3.1, 3.2_
  - [x] 5.2 更新维修工单终端客户选择
    - 使用新的关联查询 API
    - _Requirements: 4.1_
  - [x] 5.3 更新退货单终端客户选择
    - 使用新的关联查询 API
    - _Requirements: 4.2_
  - [x] 5.4 更新借出单终端客户选择
    - 使用新的关联查询 API
    - _Requirements: 4.3_
  - [x] 5.5 更新改进建议终端客户选择
    - 使用新的关联查询 API
    - _Requirements: 4.4_

- [x] 6. 数据迁移
  - [x] 6.1 编写数据迁移脚本
    - 将现有 terminal_customers 表数据迁移到 companies 表
    - 创建对应的关联表记录
    - 更新业务表中的 terminal_customer_id 引用
    - _Requirements: 6.1, 6.2, 6.3_
  - [x] 6.2 编写属性测试：数据迁移完整性
    - **Property 5: 数据迁移完整性**
    - **Validates: Requirements 6.1, 6.2**

- [x] 7. 客户详情集成
  - [x] 7.1 更新客户详情中的终端客户展示
    - 显示关联的终端客户列表
    - 支持关联/解除关联操作
    - _Requirements: 5.1, 5.3, 5.4_

- [x] 8. Final Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

