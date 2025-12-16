# 实施计划

## 状态：✅ 全部完成

所有任务已完成实现，24 个测试文件共 175 个测试用例全部通过。

---

- [x] 1. 数据模型和类型定义扩展
  - [x] 1.1 扩展 CustomFieldDefinition 类型定义
    - 新增 DisplayLocation 类型
    - 新增 ValueSource 类型
    - 新增 CompareOperator 类型
    - 新增 ConditionRule 接口
    - 扩展 CustomFieldDefinition 接口
    - _Requirements: 1.1, 3.1_

  - [x] 1.2 数据库迁移
    - 在 backend/server.ts 的 initSchema 中添加 ALTER TABLE 语句
    - 新增 display_locations、value_source、condition_rules、formula、default_value 字段
    - _Requirements: 1.1, 3.1_

  - [x] 1.3 更新 API 接口
    - 更新 GET/POST/PUT /api/custom-fields 支持新字段（display_locations、value_source、condition_rules、formula、default_value）
    - 确保 JSON 字段正确序列化/反序列化
    - _Requirements: 1.1, 3.1_

- [x] 2. 核心工具函数实现
  - [x] 2.1 实现展示位置过滤函数
    - 在 types.ts 中实现 shouldDisplayAt 函数
    - 在 types.ts 中实现 filterFieldsByLocation 函数
    - _Requirements: 1.2, 1.3, 1.4, 1.5_

  - [x] 2.2 编写展示位置过滤属性测试
    - **Property 1: 展示位置过滤正确性**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5**

  - [x] 2.3 实现比较运算符函数
    - 在 types.ts 中实现 compareValues 函数
    - 支持 =、!=、>、<、>=、<=、contains 运算符
    - _Requirements: 4.2_

  - [x] 2.4 编写比较运算符属性测试
    - **Property 3: 比较运算符正确性**
    - **Validates: Requirements 4.2**

  - [x] 2.5 实现条件规则评估函数
    - 在 types.ts 中实现 evaluateConditionRules 函数
    - 支持多条规则顺序评估
    - 支持默认值返回
    - _Requirements: 4.4, 4.5_

  - [x] 2.6 编写条件规则评估属性测试
    - **Property 2: 条件规则评估正确性**
    - **Validates: Requirements 4.4**

  - [x] 2.7 实现公式解析函数
    - 在 types.ts 中实现 parseFormulaFields 函数
    - 提取公式中的字段引用
    - _Requirements: 5.2_

  - [x] 2.8 编写公式字段解析属性测试
    - **Property 5: 公式字段引用解析正确性**
    - **Validates: Requirements 5.2**

  - [x] 2.9 实现公式计算函数
    - 在 types.ts 中实现 evaluateFormula 函数
    - 支持加减乘除运算
    - 支持字段引用替换
    - 处理除零等错误情况
    - _Requirements: 5.3, 5.5_

  - [x] 2.10 编写公式计算属性测试
    - **Property 4: 公式计算正确性**
    - **Validates: Requirements 5.3**

- [x] 3. Checkpoint - 确保所有测试通过
  - 确保所有测试通过，如有问题请询问用户。

- [x] 4. 配置界面增强
  - [x] 4.1 添加展示位置多选配置
    - 在 CustomFieldManager 中添加展示位置复选框组
    - 支持多选：列表页、详情页-基本信息、详情页-扩展信息、新建表单、编辑表单
    - _Requirements: 1.1_

  - [x] 4.2 添加取值方式选择器
    - 添加取值方式单选：手动输入、条件判断、计算字段
    - 根据选择显示/隐藏对应配置区域
    - _Requirements: 3.1_

  - [x] 4.3 添加条件规则配置面板
    - 支持添加/删除多条规则
    - 每条规则包含：条件字段、运算符、条件值、结果值
    - _Requirements: 4.1, 4.2, 4.3_

  - [x] 4.4 添加公式配置输入框
    - 提供公式输入框
    - 显示可用字段列表供参考
    - _Requirements: 5.1_

- [x] 5. 表单组件增强
  - [x] 5.1 更新 DynamicFieldRenderer 组件
    - 根据 value_source 决定字段是否可编辑
    - INPUT 类型显示可编辑控件
    - CONDITION/FORMULA 类型显示只读控件
    - _Requirements: 3.2, 7.3, 7.4_

  - [x] 5.2 编写表单字段可编辑性属性测试
    - **Property 6: 表单字段可编辑性**
    - **Validates: Requirements 7.3, 7.4**

  - [x] 5.3 实现必填字段验证
    - 在表单提交时验证必填字段
    - 空值时显示错误提示
    - _Requirements: 7.1, 7.2_

  - [x] 5.4 编写必填字段验证属性测试
    - **Property 7: 必填字段验证**
    - **Validates: Requirements 7.2**

  - [x] 5.5 实现计算字段自动计算
    - 在表单中实时计算 FORMULA 类型字段值
    - 显示计算结果或错误信息
    - _Requirements: 5.4_

  - [x] 5.6 实现条件判断字段自动取值
    - 在表单中根据条件规则自动设置字段值
    - _Requirements: 4.4_

- [x] 6. 详情页组件增强
  - [x] 6.1 创建 DetailCustomFields 组件
    - 接收 entityType、record、location 参数
    - 根据 location 过滤并渲染字段
    - _Requirements: 8.1_

  - [x] 6.2 集成到 ContractDetailTabs 基本信息区块
    - 在 BasicInfoPanel 中添加 DetailCustomFields
    - 传入 location='DETAIL_BASIC'
    - _Requirements: 8.2_

  - [x] 6.3 添加扩展信息区块
    - 在详情页添加"扩展信息"卡片
    - 使用 DetailCustomFields 渲染 DETAIL_EXTENDED 位置的字段
    - _Requirements: 8.3_

  - [x] 6.4 处理字段值显示
    - 空值显示占位符"-"
    - SELECT 类型显示枚举标签
    - 计算字段显示计算结果
    - _Requirements: 8.4, 8.5_

- [x] 7. 列表页集成
  - [x] 7.1 更新 useDynamicColumns hook
    - 根据 display_locations 过滤列表列
    - 兼容现有 show_in_list 配置
    - _Requirements: 1.2, 2.1, 2.2_

- [x] 8. Checkpoint - 确保所有测试通过 ✅
  - 确保所有测试通过，如有问题请询问用户。
  - ✅ 已验证：24 个测试文件，175 个测试用例全部通过
