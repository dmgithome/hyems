# Implementation Plan

- [x] 1. 数据库 Schema 扩展与类型定义
  - [x] 1.1 扩展 custom_field_definitions 表
    - 在 backend/server.ts 中添加 ALTER TABLE 语句
    - 添加 show_in_list, display_order, sortable, filterable 字段
    - 添加 condition_field, condition_value, column_width 字段
    - _Requirements: 1.1, 1.3, 3.1, 4.1, 5.1, 6.1_

  - [x] 1.2 扩展 TypeScript 类型定义
    - 在 types.ts 中扩展 CustomFieldDefinition 接口
    - 添加 DynamicColumn, DynamicFilter, SortState 接口
    - 添加字段值格式化工具函数类型
    - _Requirements: 1.1, 2.1, 3.2, 4.5_

- [x] 2. 核心工具函数实现
  - [x] 2.1 实现字段值格式化函数
    - 创建 formatFieldValue 函数
    - 支持 TEXT/NUMBER/DATE/BOOLEAN/SELECT 类型
    - 处理空值显示为 "-"
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x] 2.2 编写属性测试：字段值格式化正确性
    - **Property 3: 字段值格式化正确性**
    - **Validates: Requirements 2.1, 2.2, 2.4**

  - [x] 2.3 编写属性测试：SELECT字段枚举标签显示
    - **Property 4: SELECT字段枚举标签显示**
    - **Validates: Requirements 2.3**

  - [x] 2.4 实现动态列排序函数
    - 创建 sortByDynamicField 函数
    - 支持按字段类型正确排序
    - _Requirements: 3.2, 3.3, 3.4, 3.5_

  - [x] 2.5 编写属性测试：动态列排序正确性
    - **Property 5: 动态列排序正确性**
    - **Validates: Requirements 3.2, 3.3, 3.4, 3.5**

  - [x] 2.6 实现动态列筛选函数
    - 创建 filterByDynamicFields 函数
    - 支持文本模糊匹配、SELECT精确匹配、日期范围
    - _Requirements: 4.3, 4.5_

  - [x] 2.7 编写属性测试：文本筛选模糊匹配
    - **Property 6: 文本筛选模糊匹配**
    - **Validates: Requirements 4.3**

  - [x] 2.8 编写属性测试：筛选结果完整性
    - **Property 7: 筛选结果完整性**
    - **Validates: Requirements 4.5**

  - [x] 2.9 实现条件显示判断函数
    - 创建 shouldShowField 函数
    - 根据条件字段值判断是否显示
    - _Requirements: 5.2, 5.4_

  - [x] 2.10 编写属性测试：条件显示规则正确性
    - **Property 8: 条件显示规则正确性**
    - **Validates: Requirements 5.2**

  - [x] 2.11 实现默认列宽获取函数
    - 创建 getDefaultColumnWidth 函数
    - 根据字段类型返回默认宽度
    - _Requirements: 6.1_

  - [x] 2.12 编写属性测试：默认列宽类型映射
    - **Property 9: 默认列宽类型映射**
    - **Validates: Requirements 6.1**

- [x] 3. Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. 后端 API 扩展
  - [x] 4.1 更新自定义字段 CRUD API
    - 修改 POST /api/custom-fields 支持新字段
    - 修改 PUT /api/custom-fields/:id 支持新字段
    - 修改 GET /api/custom-fields 返回新字段
    - _Requirements: 1.1, 1.3, 3.1, 4.1, 5.1_

  - [x] 4.2 实现列表显示字段查询 API
    - 添加 GET /api/custom-fields/list-columns?type=xxx
    - 返回 show_in_list=true 的字段，按 display_order 排序
    - _Requirements: 1.2, 1.3_

  - [x] 4.3 编写属性测试：列表显示字段过滤
    - **Property 1: 列表显示字段过滤**
    - **Validates: Requirements 1.2**

  - [x] 4.4 编写属性测试：字段显示顺序一致性
    - **Property 2: 字段显示顺序一致性**
    - **Validates: Requirements 1.3**

- [x] 5. 前端 Hook 与组件实现
  - [x] 5.1 创建 useDynamicColumns Hook
    - 获取并缓存动态列配置
    - 提供格式化、排序、筛选工具函数
    - 处理条件显示逻辑
    - _Requirements: 1.2, 2.1, 3.2, 4.5, 5.2_

  - [x] 5.2 创建 DynamicColumnRenderer 组件
    - 根据字段类型渲染单元格内容
    - 处理超长文本截断和 tooltip
    - _Requirements: 2.1, 6.3_

  - [x] 5.3 创建 DynamicFilterPanel 组件
    - 渲染动态筛选控件
    - 支持文本输入、下拉选择、日期范围
    - _Requirements: 4.2, 4.3, 4.4_

- [x] 6. 字段配置界面增强
  - [x] 6.1 更新 CustomFieldManager 组件
    - 添加"在列表中显示"开关
    - 添加"可排序"开关
    - 添加"可筛选"开关
    - 添加显示顺序输入
    - 添加列宽配置
    - _Requirements: 1.1, 3.1, 4.1, 6.1_

  - [x] 6.2 添加条件显示配置
    - 添加条件字段选择器
    - 添加条件值输入
    - _Requirements: 5.1_

- [x] 7. 列表组件集成
  - [x] 7.1 更新 DeviceList 组件
    - 集成 useDynamicColumns Hook
    - 在表格中渲染动态列
    - 添加动态列排序功能
    - 添加动态筛选面板
    - _Requirements: 1.2, 1.4, 2.1, 3.2, 4.5_

  - [x] 7.2 更新 CompanyList 组件
    - 集成动态列功能
    - _Requirements: 1.2, 2.1, 3.2, 4.5_

  - [x] 7.3 更新 ContractList 组件
    - 集成动态列功能（采购/销售合同）
    - _Requirements: 1.2, 2.1, 3.2, 4.5_

  - [x] 7.4 更新 RepairList 组件
    - 集成动态列功能
    - _Requirements: 1.2, 2.1, 3.2, 4.5_

- [x] 8. API 服务层更新
  - [x] 8.1 更新 services/api.ts
    - 添加 getListColumns API 方法
    - 更新 createCustomField/updateCustomField 支持新字段
    - _Requirements: 1.1, 1.2_

- [x] 9. Final Checkpoint - 确保所有测试通过
  - Ensure all tests pass, ask the user if questions arise.

