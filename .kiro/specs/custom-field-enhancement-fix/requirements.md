# 需求文档

## 简介

本功能是对自定义字段增强功能的补差修复，解决评审中发现的以下核心问题：
1. 展示位置配置缺少"详情页-财务记录"选项
2. 表单未按展示位置过滤字段（所有实体）
3. 条件判断和公式计算无法引用基础字段（所有实体）
4. 条件显示规则无法基于基础字段生效（所有实体）
5. 非合同实体的详情页未按展示位置区分基本/扩展区块

## 术语表

- **Custom_Field_System（自定义字段系统）**：允许管理员为业务实体动态添加扩展属性的系统
- **Display_Location（展示位置）**：字段在界面上显示的位置，包括列表页、详情页各区块、表单等
- **Base_Field（基础字段）**：实体的原生字段，如合同的 total_amount、paid_amount，设备的 serial_number 等
- **Custom_Field（自定义字段）**：管理员动态添加的扩展字段
- **Full_Record（完整记录）**：包含基础字段和自定义字段的完整数据对象
- **DynamicFieldRenderer（动态字段渲染器）**：负责在表单中渲染自定义字段的组件
- **DetailCustomFields（详情自定义字段组件）**：负责在详情页按区块渲染自定义字段的组件
- **Entity_Type（业务实体类型）**：系统中的核心业务对象，包括采购合同、销售合同、设备、合作伙伴、维修工单、退货单、借出单

## 需求

### 需求 1

**用户故事：** 作为系统管理员，我希望展示位置配置包含"详情页-财务记录"选项，以便字段能在财务区块中显示。

#### 验收标准

1. WHEN 管理员创建或编辑自定义字段 THEN Custom_Field_System SHALL 在展示位置选项中包含"详情页-财务记录（DETAIL_FINANCIAL）"
2. WHEN 字段配置了"详情页-财务记录"展示位置 THEN Custom_Field_System SHALL 在合同详情页的财务记录区块中显示该字段

### 需求 2

**用户故事：** 作为系统管理员，我希望所有实体的表单按展示位置配置过滤字段，以便新建和编辑表单只显示配置了对应位置的字段。

#### 验收标准

1. WHEN 用户打开任意实体的新建表单 THEN Custom_Field_System SHALL 仅显示配置了"新建表单（FORM_CREATE）"展示位置的字段
2. WHEN 用户打开任意实体的编辑表单 THEN Custom_Field_System SHALL 仅显示配置了"编辑表单（FORM_EDIT）"展示位置的字段
3. WHEN 字段未配置任何表单展示位置 THEN Custom_Field_System SHALL 不在任何表单中显示该字段
4. WHEN 合同表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数
5. WHEN 设备表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数
6. WHEN 合作伙伴表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数
7. WHEN 维修工单表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数
8. WHEN 退货单表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数
9. WHEN 借出单表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入正确的 location 参数

### 需求 3

**用户故事：** 作为系统管理员，我希望条件判断规则能引用基础字段，以便根据合同金额等基础数据自动设置字段值。

#### 验收标准

1. WHEN 条件规则的条件字段为基础字段 THEN Custom_Field_System SHALL 从记录的基础字段中获取值进行比较
2. WHEN 条件规则的条件字段为自定义字段 THEN Custom_Field_System SHALL 从记录的 custom_fields 中获取值进行比较
3. WHEN 表单中基础字段值变化 THEN Custom_Field_System SHALL 重新评估依赖该字段的条件规则
4. WHEN 所有实体表单调用 DynamicFieldRenderer THEN Custom_Field_System SHALL 传入包含基础字段的完整 record 对象

### 需求 4

**用户故事：** 作为系统管理员，我希望计算公式能引用基础字段，以便根据合同金额等基础数据自动计算字段值。

#### 验收标准

1. WHEN 公式引用基础字段 THEN Custom_Field_System SHALL 从记录的基础字段中获取值参与计算
2. WHEN 公式引用自定义字段 THEN Custom_Field_System SHALL 从记录的 custom_fields 中获取值参与计算
3. WHEN 表单中基础字段值变化 THEN Custom_Field_System SHALL 重新计算依赖该字段的公式字段

### 需求 5

**用户故事：** 作为系统管理员，我希望条件显示规则能基于基础字段生效，以便根据合同状态等基础数据控制字段显示。

#### 验收标准

1. WHEN 条件显示的条件字段为基础字段 THEN Custom_Field_System SHALL 从记录的基础字段中获取值进行判断
2. WHEN 条件显示的条件字段为自定义字段 THEN Custom_Field_System SHALL 从记录的 custom_fields 中获取值进行判断
3. WHEN 表单中基础字段值变化 THEN Custom_Field_System SHALL 重新评估字段的显示条件
4. WHEN shouldShowField 函数评估条件 THEN Custom_Field_System SHALL 同时检查 record 的基础字段和 custom_fields

### 需求 6

**用户故事：** 作为业务用户，我希望所有实体的详情页都按展示位置配置显示自定义字段，以便在正确的区块看到字段。

#### 验收标准

1. WHEN 用户打开设备详情弹窗 THEN Custom_Field_System SHALL 使用 DetailCustomFields 组件按区块显示自定义字段
2. WHEN 用户打开合作伙伴详情弹窗 THEN Custom_Field_System SHALL 使用 DetailCustomFields 组件按区块显示自定义字段
3. WHEN 用户打开维修工单详情弹窗 THEN Custom_Field_System SHALL 使用 DetailCustomFields 组件按区块显示自定义字段
4. WHEN 用户打开退货单详情弹窗 THEN Custom_Field_System SHALL 使用 DetailCustomFields 组件按区块显示自定义字段
5. WHEN 用户打开借出单详情弹窗 THEN Custom_Field_System SHALL 使用 DetailCustomFields 组件按区块显示自定义字段
6. WHEN 字段配置在"基本信息"区块 THEN Custom_Field_System SHALL 将字段显示在详情弹窗的基本信息区域
7. WHEN 字段配置在"扩展信息"区块 THEN Custom_Field_System SHALL 将字段显示在详情弹窗的扩展信息卡片中
8. WHEN 字段未配置详情页展示位置 THEN Custom_Field_System SHALL 不在详情弹窗中显示该字段

