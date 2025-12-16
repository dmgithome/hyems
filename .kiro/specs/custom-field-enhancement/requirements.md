# 需求文档

## 简介

本功能增强自定义字段系统，支持配置字段的展示位置（列表页、详情页各区块、表单）和取值方式（手动输入、条件判断、计算字段），使管理员能够灵活地扩展业务实体的属性并控制其在不同场景下的展示和行为。

## 术语表

- **Custom_Field_System（自定义字段系统）**：允许管理员为业务实体动态添加扩展属性的系统
- **Display_Location（展示位置）**：字段在界面上显示的位置，包括列表页、详情页各区块、表单等
- **Value_Source（取值方式）**：字段值的来源方式，包括手动输入、条件判断、计算公式等
- **Entity_Type（业务实体类型）**：系统中的核心业务对象，如采购合同、销售合同、设备、合作伙伴等
- **Detail_Section（详情区块）**：详情页中的逻辑分区，如基本信息、财务记录、扩展信息等
- **Condition_Rule（条件规则）**：定义字段值根据其他字段值自动判断的规则

## 需求

### 需求 1

**用户故事：** 作为系统管理员，我希望配置自定义字段的展示位置，以便字段能在正确的页面和区块中显示。

#### 验收标准

1. WHEN 管理员创建或编辑自定义字段 THEN Custom_Field_System SHALL 提供展示位置多选配置，包括：列表页、详情页-基本信息、详情页-财务记录、详情页-扩展信息、新建表单、编辑表单
2. WHEN 字段配置了"列表页"展示位置 THEN Custom_Field_System SHALL 在对应实体的列表页中显示该字段为动态列
3. WHEN 字段配置了"详情页-基本信息"展示位置 THEN Custom_Field_System SHALL 在详情页的基本信息区块中显示该字段
4. WHEN 字段配置了"详情页-扩展信息"展示位置 THEN Custom_Field_System SHALL 在详情页的扩展信息区块中显示该字段
5. WHEN 字段配置了"新建表单"或"编辑表单"展示位置 THEN Custom_Field_System SHALL 在对应表单中显示该字段的输入控件
6. WHEN 字段未配置任何展示位置 THEN Custom_Field_System SHALL 不在任何界面显示该字段

### 需求 2

**用户故事：** 作为系统管理员，我希望配置字段在列表页的显示属性，以便控制列的排序、筛选和宽度。

#### 验收标准

1. WHEN 字段配置了"列表页"展示位置 THEN Custom_Field_System SHALL 提供显示顺序配置，数字越小越靠前
2. WHEN 字段配置了"列表页"展示位置 THEN Custom_Field_System SHALL 提供列宽配置，支持指定像素值或使用默认宽度
3. WHEN 字段配置了"可排序"属性 THEN Custom_Field_System SHALL 允许用户点击列头进行排序
4. WHEN 字段配置了"可筛选"属性 THEN Custom_Field_System SHALL 在筛选面板中显示该字段的筛选控件

### 需求 3

**用户故事：** 作为系统管理员，我希望配置字段的取值方式，以便字段值可以手动输入或自动计算。

#### 验收标准

1. WHEN 管理员创建或编辑自定义字段 THEN Custom_Field_System SHALL 提供取值方式选择：手动输入、条件判断、计算字段
2. WHEN 字段取值方式为"手动输入" THEN Custom_Field_System SHALL 在表单中显示可编辑的输入控件
3. WHEN 字段取值方式为"条件判断" THEN Custom_Field_System SHALL 提供条件规则配置界面
4. WHEN 字段取值方式为"计算字段" THEN Custom_Field_System SHALL 提供公式配置界面，支持引用其他字段进行数学运算

### 需求 4

**用户故事：** 作为系统管理员，我希望配置条件判断规则，以便字段值能根据其他字段自动确定。

#### 验收标准

1. WHEN 字段取值方式为"条件判断" THEN Custom_Field_System SHALL 允许配置多条条件规则
2. WHEN 配置条件规则 THEN Custom_Field_System SHALL 支持选择条件字段、比较运算符（等于、不等于、大于、小于、包含）和条件值
3. WHEN 配置条件规则 THEN Custom_Field_System SHALL 支持配置满足条件时的结果值
4. WHEN 记录数据满足某条条件规则 THEN Custom_Field_System SHALL 自动将字段值设置为对应的结果值
5. WHEN 记录数据不满足任何条件规则 THEN Custom_Field_System SHALL 将字段值设置为默认值或空值

### 需求 5

**用户故事：** 作为系统管理员，我希望配置计算字段的公式，以便字段值能根据其他字段自动计算。

#### 验收标准

1. WHEN 字段取值方式为"计算字段" THEN Custom_Field_System SHALL 提供公式输入框
2. WHEN 配置公式 THEN Custom_Field_System SHALL 支持引用当前实体的基础字段和自定义字段
3. WHEN 配置公式 THEN Custom_Field_System SHALL 支持基本数学运算：加(+)、减(-)、乘(*)、除(/)
4. WHEN 公式中引用的字段值发生变化 THEN Custom_Field_System SHALL 自动重新计算字段值
5. WHEN 公式计算出错（如除以零） THEN Custom_Field_System SHALL 显示错误提示而非崩溃

### 需求 6

**用户故事：** 作为系统管理员，我希望配置字段的条件显示规则，以便字段仅在特定条件下显示。

#### 验收标准

1. WHEN 管理员配置条件显示 THEN Custom_Field_System SHALL 允许选择条件字段（基础字段或自定义字段）
2. WHEN 管理员配置条件显示 THEN Custom_Field_System SHALL 允许配置条件值
3. WHEN 记录的条件字段值等于配置的条件值 THEN Custom_Field_System SHALL 显示该字段
4. WHEN 记录的条件字段值不等于配置的条件值 THEN Custom_Field_System SHALL 隐藏该字段
5. WHEN 字段未配置条件显示规则 THEN Custom_Field_System SHALL 始终显示该字段

### 需求 7

**用户故事：** 作为系统管理员，我希望配置字段在表单中的属性，以便控制字段的录入行为。

#### 验收标准

1. WHEN 字段配置了表单展示位置 THEN Custom_Field_System SHALL 提供"是否必填"配置
2. WHEN 字段配置为必填且用户未填写 THEN Custom_Field_System SHALL 阻止表单提交并显示错误提示
3. WHEN 字段取值方式为"条件判断"或"计算字段" THEN Custom_Field_System SHALL 在表单中将该字段显示为只读
4. WHEN 字段取值方式为"手动输入" THEN Custom_Field_System SHALL 在表单中将该字段显示为可编辑

### 需求 8

**用户故事：** 作为业务用户，我希望在详情页看到自定义字段，以便查看完整的业务信息。

#### 验收标准

1. WHEN 用户打开实体详情页 THEN Custom_Field_System SHALL 在配置的区块位置显示自定义字段
2. WHEN 字段配置在"基本信息"区块 THEN Custom_Field_System SHALL 将字段显示在基本信息卡片中
3. WHEN 字段配置在"扩展信息"区块 THEN Custom_Field_System SHALL 将字段显示在独立的扩展信息卡片中
4. WHEN 字段值为空 THEN Custom_Field_System SHALL 显示占位符"-"
5. WHEN 字段类型为SELECT THEN Custom_Field_System SHALL 显示枚举项的标签而非ID值
