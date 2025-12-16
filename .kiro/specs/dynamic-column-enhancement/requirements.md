# Requirements Document

## Introduction

本需求文档描述 EquipFlow 设备管理系统的动态列表字段增强功能。系统已具备自定义字段定义和表单渲染能力，现需扩展支持在列表页动态显示自定义字段列，并支持按自定义字段排序和筛选，提升数据展示的灵活性和用户体验。

## Glossary

- **EquipFlow**: 设备资产管理系统名称
- **自定义字段**: 用户通过配置界面定义的扩展属性字段
- **动态列**: 根据自定义字段定义自动生成的表格列
- **字段定义**: custom_field_definitions 表中存储的字段元数据
- **列表页**: 展示业务数据的表格视图页面
- **列可见性**: 控制某列是否在列表中显示的配置
- **条件显示**: 根据特定条件决定字段是否显示

## Requirements

### Requirement 1: 自定义字段列表显示配置

**User Story:** As a 系统管理员, I want to 配置自定义字段是否在列表页显示, so that I can 控制列表页展示哪些扩展信息。

#### Acceptance Criteria

1. WHEN 管理员编辑自定义字段定义 THEN EquipFlow SHALL 提供"在列表中显示"开关选项
2. WHEN 自定义字段的"在列表中显示"选项启用 THEN EquipFlow SHALL 在对应实体的列表页表格中添加该字段列
3. WHEN 管理员配置字段显示顺序 THEN EquipFlow SHALL 按配置的顺序在列表页渲染自定义字段列
4. WHEN 自定义字段列显示在列表页 THEN EquipFlow SHALL 将其放置在固定列之后、操作列之前

### Requirement 2: 动态列数据渲染

**User Story:** As a 业务用户, I want to 在列表页查看自定义字段的值, so that I can 快速浏览关键扩展信息而无需打开详情。

#### Acceptance Criteria

1. WHEN 列表页渲染动态列 THEN EquipFlow SHALL 根据字段类型正确格式化显示值（文本直接显示、数字格式化、日期格式化、布尔显示是/否、SELECT显示枚举标签）
2. WHEN 自定义字段值为空 THEN EquipFlow SHALL 显示占位符"-"
3. WHEN SELECT类型字段显示 THEN EquipFlow SHALL 显示枚举项的label而非code
4. WHEN 日期类型字段显示 THEN EquipFlow SHALL 使用统一的日期格式（YYYY-MM-DD）

### Requirement 3: 动态列排序功能

**User Story:** As a 业务用户, I want to 按自定义字段排序列表数据, so that I can 快速找到特定条件的记录。

#### Acceptance Criteria

1. WHEN 自定义字段列启用排序 THEN EquipFlow SHALL 在列头显示排序图标
2. WHEN 用户点击动态列列头 THEN EquipFlow SHALL 按该字段值升序或降序排列数据
3. WHEN 对TEXT类型字段排序 THEN EquipFlow SHALL 按字符串字典序排序
4. WHEN 对NUMBER类型字段排序 THEN EquipFlow SHALL 按数值大小排序
5. WHEN 对DATE类型字段排序 THEN EquipFlow SHALL 按日期先后排序

### Requirement 4: 动态列筛选功能

**User Story:** As a 业务用户, I want to 按自定义字段筛选列表数据, so that I can 快速定位符合条件的记录。

#### Acceptance Criteria

1. WHEN 管理员配置字段为可筛选 THEN EquipFlow SHALL 在列表页筛选区域显示该字段的筛选控件
2. WHEN SELECT类型字段启用筛选 THEN EquipFlow SHALL 显示下拉选择器，选项来自关联的枚举
3. WHEN TEXT类型字段启用筛选 THEN EquipFlow SHALL 显示文本输入框，支持模糊匹配
4. WHEN DATE类型字段启用筛选 THEN EquipFlow SHALL 显示日期范围选择器
5. WHEN 用户设置筛选条件 THEN EquipFlow SHALL 实时过滤列表数据

### Requirement 5: 字段条件显示

**User Story:** As a 系统管理员, I want to 配置字段的条件显示规则, so that I can 根据业务场景动态控制字段可见性。

#### Acceptance Criteria

1. WHEN 管理员编辑字段定义 THEN EquipFlow SHALL 支持配置条件显示规则（基于其他字段值）
2. WHEN 条件显示规则配置为"当字段A等于某值时显示" THEN EquipFlow SHALL 仅在条件满足时渲染该字段
3. WHEN 条件字段值变化 THEN EquipFlow SHALL 动态更新依赖字段的显示状态
4. WHEN 条件显示规则为空 THEN EquipFlow SHALL 始终显示该字段

### Requirement 6: 列宽与显示优化

**User Story:** As a 业务用户, I want to 列表页动态列有合理的显示宽度, so that I can 舒适地浏览数据。

#### Acceptance Criteria

1. WHEN 动态列渲染 THEN EquipFlow SHALL 根据字段类型设置合理的默认列宽（TEXT较宽、NUMBER/DATE较窄）
2. WHEN 动态列数量超过3个 THEN EquipFlow SHALL 支持水平滚动而非压缩列宽
3. WHEN 列内容超出宽度 THEN EquipFlow SHALL 截断显示并提供tooltip查看完整内容

