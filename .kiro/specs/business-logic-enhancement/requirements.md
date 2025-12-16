# Requirements Document

## Introduction

本需求文档描述 EquipFlow 设备管理系统的业务逻辑补全计划。系统已具备基础的 CRUD 功能，现需完善合同执行跟踪、财务收付款管理、维修问题分析等核心业务逻辑，确保数据关联性、操作留痕和用户体验。

## Glossary

- **EquipFlow**: 设备资产管理系统名称
- **采购合同**: 与供应商签订的设备采购协议
- **销售合同**: 与客户签订的设备销售协议
- **合同明细行**: 合同中包含的具体产品、数量、单价信息
- **入库执行**: 采购合同对应的设备实际入库情况
- **发货执行**: 销售合同对应的设备实际出库情况
- **到票**: 收到供应商开具的发票
- **开票**: 向客户开具销售发票
- **付款记录**: 向供应商支付货款的历史记录
- **收款记录**: 从客户收取货款的历史记录
- **维保期**: 设备质保服务的有效期间
- **操作留痕**: 系统自动记录用户的关键业务操作

## Requirements

### Requirement 1: 采购合同明细与执行跟踪

**User Story:** As a 采购管理员, I want to 管理采购合同的产品明细并跟踪入库执行情况, so that I can 清晰了解每个合同的履约进度。

#### Acceptance Criteria

1. WHEN 用户创建或编辑采购合同 THEN EquipFlow SHALL 支持添加多个合同明细行，每行包含产品型号、计划数量、单价字段
2. WHEN 用户查看采购合同详情 THEN EquipFlow SHALL 显示每个明细行的计划数量与已入库数量对比
3. WHEN 设备入库关联到采购合同 THEN EquipFlow SHALL 自动更新对应明细行的已入库数量
4. WHEN 合同所有明细行的已入库数量等于计划数量 THEN EquipFlow SHALL 自动将入库状态标记为"已完成"
5. WHEN 合同存在部分入库 THEN EquipFlow SHALL 将入库状态标记为"部分入库"并显示完成百分比

### Requirement 2: 采购合同到票与付款管理

**User Story:** As a 财务人员, I want to 登记采购合同的到票和付款记录, so that I can 跟踪每个合同的财务执行情况。

#### Acceptance Criteria

1. WHEN 用户在采购合同中登记到票 THEN EquipFlow SHALL 记录发票号、发票金额、发票日期，并累加到合同已到票金额
2. WHEN 用户在采购合同中登记付款 THEN EquipFlow SHALL 记录付款金额、付款日期、付款方式、备注，并累加到合同已付款金额
3. WHEN 用户查看采购合同 THEN EquipFlow SHALL 显示到票进度（已到票/合同总额）和付款进度（已付款/合同总额）
4. WHEN 已付款金额等于合同总额 THEN EquipFlow SHALL 自动将付款状态标记为"已结清"
5. WHEN 用户查看到票或付款记录 THEN EquipFlow SHALL 按时间倒序显示完整的操作历史列表

### Requirement 3: 销售合同明细与发货跟踪

**User Story:** As a 销售管理员, I want to 管理销售合同的产品明细并跟踪发货执行情况, so that I can 确保按时完成客户订单交付。

#### Acceptance Criteria

1. WHEN 用户创建或编辑销售合同 THEN EquipFlow SHALL 支持添加多个合同明细行，每行包含产品型号、计划数量、单价字段
2. WHEN 用户查看销售合同详情 THEN EquipFlow SHALL 显示每个明细行的计划数量与已发货数量对比
3. WHEN 设备出库关联到销售合同 THEN EquipFlow SHALL 自动更新对应明细行的已发货数量
4. WHEN 合同所有明细行的已发货数量等于计划数量 THEN EquipFlow SHALL 自动将发货状态标记为"已完成"
5. WHEN 销售合同创建时 THEN EquipFlow SHALL 要求填写维保开始日期和维保结束日期

### Requirement 4: 销售合同开票与收款管理

**User Story:** As a 财务人员, I want to 登记销售合同的开票和收款记录, so that I can 跟踪应收账款和开票情况。

#### Acceptance Criteria

1. WHEN 用户在销售合同中登记开票 THEN EquipFlow SHALL 记录发票号、发票金额、发票日期、发票类型，并累加到合同已开票金额
2. WHEN 用户在销售合同中登记收款 THEN EquipFlow SHALL 记录收款金额、收款日期、收款方式、备注，并累加到合同已收款金额
3. WHEN 用户查看销售合同 THEN EquipFlow SHALL 显示开票进度（已开票/合同总额）和收款进度（已收款/合同总额）
4. WHEN 已收款金额等于合同总额 THEN EquipFlow SHALL 自动将收款状态标记为"已收齐"
5. WHEN 用户查看开票或收款记录 THEN EquipFlow SHALL 按时间倒序显示完整的操作历史列表

### Requirement 5: 维修工单问题分类与记录

**User Story:** As a 售后服务人员, I want to 详细记录维修工单的问题分类和处理过程, so that I can 便于后续问题分析和质量改进。

#### Acceptance Criteria

1. WHEN 用户创建维修工单 THEN EquipFlow SHALL 要求选择问题分类（硬件故障、软件问题、人为损坏、其他）
2. WHEN 用户处理维修工单 THEN EquipFlow SHALL 支持记录故障原因、处理方案、是否更换配件、维修费用
3. WHEN 维修工单状态变更 THEN EquipFlow SHALL 自动记录状态变更时间和操作人
4. WHEN 用户完成维修工单 THEN EquipFlow SHALL 要求填写维修结果说明
5. WHEN 用户查看设备详情 THEN EquipFlow SHALL 显示该设备的完整维修历史记录

### Requirement 6: 操作留痕与审计日志

**User Story:** As a 系统管理员, I want to 查看关键业务操作的历史记录, so that I can 追溯数据变更和责任归属。

#### Acceptance Criteria

1. WHEN 用户执行付款、收款、到票、开票操作 THEN EquipFlow SHALL 自动记录操作时间、操作人、操作类型、金额
2. WHEN 用户变更合同关键字段（金额、日期、状态） THEN EquipFlow SHALL 自动记录变更前后的值
3. WHEN 用户查看合同详情 THEN EquipFlow SHALL 提供"操作记录"标签页显示该合同的所有操作历史
4. WHEN 设备状态发生变更 THEN EquipFlow SHALL 记录变更原因和关联单据号

### Requirement 7: Dashboard 业务数据展示

**User Story:** As a 管理人员, I want to 在仪表盘查看关键业务指标和预警信息, so that I can 快速掌握业务运营状态。

#### Acceptance Criteria

1. WHEN 用户访问仪表盘 THEN EquipFlow SHALL 显示采购合同执行概览（待入库合同数、待付款金额、待到票金额）
2. WHEN 用户访问仪表盘 THEN EquipFlow SHALL 显示销售合同执行概览（待发货合同数、待收款金额、待开票金额）
3. WHEN 存在30天内维保到期的销售合同 THEN EquipFlow SHALL 在仪表盘显示维保到期预警列表
4. WHEN 用户访问仪表盘 THEN EquipFlow SHALL 显示维修问题统计（按问题分类的数量分布、高频故障产品型号 Top5）
5. WHEN 用户点击仪表盘的统计卡片 THEN EquipFlow SHALL 跳转到对应的详情列表页面

### Requirement 8: UI/UX 交互优化

**User Story:** As a 系统用户, I want to 便捷地完成日常操作, so that I can 提高工作效率。

#### Acceptance Criteria

1. WHEN 用户在合同详情页 THEN EquipFlow SHALL 使用标签页组织基本信息、明细行、财务记录、操作日志
2. WHEN 用户登记付款或收款 THEN EquipFlow SHALL 使用弹窗表单而非跳转页面
3. WHEN 用户完成付款或收款登记 THEN EquipFlow SHALL 立即刷新合同的财务进度显示
4. WHEN 财务进度达到100% THEN EquipFlow SHALL 使用绿色标识，部分完成使用黄色标识，未开始使用灰色标识
5. WHEN 用户在列表页 THEN EquipFlow SHALL 支持按执行状态、财务状态快速筛选
