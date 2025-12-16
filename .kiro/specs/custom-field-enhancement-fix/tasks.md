# 实施计划

- [x] 1. 合同表单修复：传入 record 参数
  - [x] 1.1 修改 ContractList.tsx 中的 DynamicFieldRenderer 调用
    - 使用 react-hook-form 的 watch() 获取表单当前值
    - 将 watchedValues 作为 record 参数传入 DynamicFieldRenderer
    - 确保基础字段变化时能触发条件/公式重新计算
    - _Requirements: 2.4, 3.3, 3.4, 4.3_

  - [x] 1.2 编写基础字段条件规则属性测试
    - **Property 1: 基础字段条件规则评估正确性**
    - **Validates: Requirements 3.1**

  - [x] 1.3 编写基础字段公式计算属性测试
    - **Property 2: 基础字段公式计算正确性**
    - **Validates: Requirements 4.1**

  - [x] 1.4 编写基础字段条件显示属性测试
    - **Property 3: 基础字段条件显示正确性**
    - **Validates: Requirements 5.1, 5.4**

- [x] 2. Checkpoint - 确保所有测试通过
  - 确保所有测试通过，如有问题请询问用户。

- [x] 3. 财务记录区块集成 DetailCustomFields
  - [x] 3.1 修改 FinancialRecordsPanel.tsx
    - 导入 DetailCustomFields 组件
    - 在财务记录区块末尾添加 DetailCustomFields，location="DETAIL_FINANCIAL"
    - 传入正确的 entityType 和 record 参数
    - _Requirements: 1.2_

- [x] 4. 设备详情弹窗改造
  - [x] 4.1 修改 DeviceList.tsx 详情弹窗
    - 将只读模式的 DynamicFieldRenderer 替换为 DetailCustomFields
    - 添加基本信息区块（DETAIL_BASIC）
    - 添加扩展信息区块（DETAIL_EXTENDED），仅在有内容时显示
    - _Requirements: 6.1, 6.6, 6.7, 6.8_

- [x] 5. 合作伙伴详情弹窗改造
  - [x] 5.1 修改 CompanyList.tsx 添加详情弹窗
    - 创建详情查看弹窗（如果不存在）
    - 使用 DetailCustomFields 按区块显示自定义字段
    - 添加基本信息区块和扩展信息区块
    - _Requirements: 6.2, 6.6, 6.7, 6.8_

- [x] 6. 维修工单详情弹窗改造
  - [x] 6.1 修改 RepairList.tsx 详情弹窗
    - 将只读模式的 DynamicFieldRenderer 替换为 DetailCustomFields
    - 添加基本信息区块和扩展信息区块
    - _Requirements: 6.3, 6.6, 6.7, 6.8_

- [x] 7. 退货单详情弹窗改造
  - [x] 7.1 修改 ReturnList.tsx 详情弹窗
    - 将只读模式的 DynamicFieldRenderer 替换为 DetailCustomFields
    - 添加基本信息区块和扩展信息区块
    - _Requirements: 6.4, 6.6, 6.7, 6.8_

- [x] 8. 借出单详情弹窗改造
  - [x] 8.1 修改 LoanList.tsx 详情弹窗
    - 将只读模式的 DynamicFieldRenderer 替换为 DetailCustomFields
    - 添加基本信息区块和扩展信息区块
    - _Requirements: 6.5, 6.6, 6.7, 6.8_

- [x] 9. Final Checkpoint - 确保所有测试通过
  - 确保所有测试通过，如有问题请询问用户。

