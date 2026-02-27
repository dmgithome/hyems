# 需求文档

## 简介

设备全生命周期管理功能，以序列号（SN）为核心追踪设备从生产、入库、销售、运行到报废的完整生命周期。支持 BOM 级别的质量追踪、故障原因多维度分析（硬件/软件/环境/人为），以及设备参数监控面板，为年度工作汇报和产品改进方案提供数据支撑。

## 术语表

- **Device**: 以序列号唯一标识的设备实例
- **BOM_Component**: 设备的物料清单组件，包含子件信息
- **Fault_Record**: 故障记录，包含故障原因、分类、解决方案等
- **Lifecycle_Event**: 设备生命周期事件，如生产、入库、出库、维修等
- **Quality_Metric**: 质量指标，用于统计分析
- **Parameter_Monitor**: 设备参数监控数据
- **Fault_Category**: 故障分类（硬件故障、软件问题、运行环境、人为操作）
- **Software_Version**: 设备软件/固件版本信息

## 需求

### 需求 1：设备基础信息扩展

**用户故事：** 作为设备管理员，我希望记录设备的完整生产信息，以便追踪设备的来源和基础属性。

#### 验收标准

1. THE Device SHALL 包含生产日期（production_date）字段
2. THE Device SHALL 包含入库日期（inbound_date）字段
3. THE Device SHALL 包含销售出库日期（outbound_date）字段
4. THE Device SHALL 包含当前软件版本（software_version）字段
5. THE Device SHALL 包含当前固件版本（firmware_version）字段
6. THE Device SHALL 包含运行环境描述（operating_environment）字段
7. WHEN 设备入库时，THE System SHALL 自动记录入库日期
8. WHEN 设备出库时，THE System SHALL 自动记录出库日期

### 需求 2：BOM 级别追踪

**用户故事：** 作为质量工程师，我希望追踪设备的 BOM 组件信息，以便进行组件级别的质量分析。

#### 验收标准

1. THE Device SHALL 关联其产品型号的 BOM 清单
2. THE Device_BOM_Instance SHALL 记录每个 BOM 组件的实际批次号（batch_no）
3. THE Device_BOM_Instance SHALL 记录每个 BOM 组件的供应商信息
4. WHEN 查看设备详情时，THE System SHALL 显示该设备的 BOM 组件列表
5. WHEN 记录故障时，THE System SHALL 支持关联到具体的 BOM 组件

### 需求 3：故障记录多维度分类

**用户故事：** 作为售后工程师，我希望以多维度记录故障原因，以便进行精准的故障分析。

#### 验收标准

1. THE Fault_Record SHALL 支持以下故障分类维度：
   - 硬件故障（HARDWARE）：关联到具体 BOM 组件
   - 软件问题（SOFTWARE）：关联到软件版本号
   - 运行环境（ENVIRONMENT）：记录环境因素
   - 人为操作（HUMAN_ERROR）：记录操作失误
   - 硬件驱动（DRIVER）：记录驱动相关问题
2. WHEN 故障分类为 HARDWARE 时，THE System SHALL 要求选择关联的 BOM 组件
3. WHEN 故障分类为 SOFTWARE 时，THE System SHALL 要求填写相关软件版本号
4. WHEN 故障分类为 DRIVER 时，THE System SHALL 要求填写驱动名称和版本
5. THE Fault_Record SHALL 包含故障现象描述（symptom）
6. THE Fault_Record SHALL 包含根因分析（root_cause）
7. THE Fault_Record SHALL 包含解决方案（solution）
8. THE Fault_Record SHALL 包含处理结果（result）

### 需求 4：设备生命周期事件追踪

**用户故事：** 作为设备管理员，我希望查看设备的完整生命周期事件，以便了解设备的历史状态变化。

#### 验收标准

1. THE Lifecycle_Event SHALL 记录以下事件类型：
   - PRODUCTION：生产
   - INBOUND：入库
   - OUTBOUND：出库（销售）
   - REPAIR_IN：送修
   - REPAIR_OUT：修复出库
   - LOAN_OUT：借出
   - LOAN_RETURN：借出归还
   - RMA_IN：退货入库
   - RMA_OUT：换货出库
   - SCRAP：报废
2. THE Lifecycle_Event SHALL 包含事件时间（event_time）
3. THE Lifecycle_Event SHALL 包含操作人（operator）
4. THE Lifecycle_Event SHALL 包含关联单据号（document_no）
5. THE Lifecycle_Event SHALL 包含事件备注（remarks）
6. WHEN 查看设备详情时，THE System SHALL 按时间倒序显示生命周期事件列表

### 需求 5：设备参数监控面板

**用户故事：** 作为设备管理员，我希望在一个面板中查看设备的关键参数和状态，以便快速了解设备健康状况。

#### 验收标准

1. THE Parameter_Monitor_Panel SHALL 显示设备基本信息（SN、型号、状态）
2. THE Parameter_Monitor_Panel SHALL 显示设备生命周期时间线
3. THE Parameter_Monitor_Panel SHALL 显示设备维修历史统计
4. THE Parameter_Monitor_Panel SHALL 显示设备当前软件/固件版本
5. THE Parameter_Monitor_Panel SHALL 显示设备 BOM 组件状态
6. WHEN 设备有未解决的故障时，THE Panel SHALL 显示告警标识

### 需求 6：质量分析统计

**用户故事：** 作为质量工程师，我希望查看故障统计分析，以便识别质量问题并制定改进方案。

#### 验收标准

1. THE Quality_Analysis SHALL 提供按故障分类的统计（硬件/软件/环境/人为/驱动）
2. THE Quality_Analysis SHALL 提供按 BOM 组件的故障统计
3. THE Quality_Analysis SHALL 提供按产品型号的故障率统计
4. THE Quality_Analysis SHALL 提供按时间段的故障趋势图
5. THE Quality_Analysis SHALL 提供按软件版本的故障统计
6. WHEN 导出分析报告时，THE System SHALL 生成包含统计图表的报告数据

### 需求 7：年度汇报数据支持

**用户故事：** 作为管理者，我希望获取年度设备质量汇报数据，以便进行年度总结和规划。

#### 验收标准

1. THE Annual_Report SHALL 包含年度设备总量统计
2. THE Annual_Report SHALL 包含年度故障总量及分类占比
3. THE Annual_Report SHALL 包含年度维修成本统计
4. THE Annual_Report SHALL 包含故障率最高的 Top 10 产品型号
5. THE Annual_Report SHALL 包含故障率最高的 Top 10 BOM 组件
6. THE Annual_Report SHALL 包含年度改进建议汇总
7. WHEN 选择年份时，THE System SHALL 生成该年度的完整汇报数据

### 需求 8：故障记录与维修工单关联

**用户故事：** 作为售后工程师，我希望故障记录与维修工单关联，以便追踪故障处理流程。

#### 验收标准

1. THE Fault_Record SHALL 关联到维修工单（repair_ticket_id）
2. WHEN 创建维修工单时，THE System SHALL 支持创建关联的故障记录
3. WHEN 查看维修工单详情时，THE System SHALL 显示关联的故障记录
4. THE Fault_Record SHALL 支持独立创建（不关联维修工单）
5. WHEN 设备有多次故障时，THE System SHALL 显示该设备的故障历史列表

### 需求 9：数据持久化与查询

**用户故事：** 作为系统用户，我希望所有数据能够正确保存和查询，以便随时获取所需信息。

#### 验收标准

1. WHEN 保存故障记录时，THE System SHALL 将数据持久化到数据库
2. WHEN 查询设备故障历史时，THE System SHALL 返回该设备的所有故障记录
3. WHEN 按条件筛选故障记录时，THE System SHALL 支持按故障分类、时间范围、产品型号筛选
4. FOR ALL 故障记录，序列化后再反序列化 SHALL 产生等价的对象（round-trip property）
5. THE System SHALL 支持按 BOM 组件查询关联的故障记录
