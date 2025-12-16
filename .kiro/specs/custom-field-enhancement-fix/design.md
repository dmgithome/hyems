# 设计文档

## 概述

本设计是对自定义字段增强功能的补差修复，主要解决以下问题：
1. 合同表单未传入 `record` 参数，导致基础字段无法参与条件/公式计算
2. 财务记录区块未集成 DetailCustomFields 组件
3. 非合同实体的详情弹窗未使用 DetailCustomFields 按区块显示字段

## 架构

### 问题分析

```mermaid
graph TB
    subgraph 当前问题
        P1[合同表单缺少 record 参数]
        P2[财务区块未集成 DetailCustomFields]
        P3[非合同实体详情未按区块显示]
    end
    
    subgraph 影响范围
        E1[条件规则无法引用基础字段]
        E2[公式无法引用基础字段]
        E3[条件显示无法基于基础字段]
        E4[DETAIL_FINANCIAL 位置配置无效]
        E5[设备/维修/退货/借出详情不区分区块]
    end
    
    P1 --> E1
    P1 --> E2
    P1 --> E3
    P2 --> E4
    P3 --> E5
```

### 修复方案

```mermaid
graph TB
    subgraph 修复点
        F1[ContractList: 传入 record 参数]
        F2[FinancialRecordsPanel: 集成 DetailCustomFields]
        F3[各实体详情: 使用 DetailCustomFields]
    end
    
    subgraph 组件
        DFR[DynamicFieldRenderer]
        DCF[DetailCustomFields]
        FRP[FinancialRecordsPanel]
    end
    
    F1 --> DFR
    F2 --> FRP
    F2 --> DCF
    F3 --> DCF
```

## 组件和接口

### 1. ContractList 修复

合同表单的 DynamicFieldRenderer 需要传入完整的 record 对象，以支持基础字段参与条件/公式计算。

```typescript
// 修复前
<DynamicFieldRenderer 
    entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'} 
    values={customFields} 
    onChange={(k, v) => setCustomFields(p => ({...p, [k]: v}))}
    location={isEditMode ? 'FORM_EDIT' : 'FORM_CREATE'}
/>

// 修复后
<DynamicFieldRenderer 
    entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'} 
    values={customFields} 
    onChange={(k, v) => setCustomFields(p => ({...p, [k]: v}))}
    location={isEditMode ? 'FORM_EDIT' : 'FORM_CREATE'}
    record={watchedValues}  // 传入表单当前值作为 record
/>
```

需要使用 react-hook-form 的 `watch()` 获取表单当前值，确保基础字段变化时能触发重新计算。

### 2. FinancialRecordsPanel 集成

在财务记录面板中集成 DetailCustomFields 组件，显示配置了 DETAIL_FINANCIAL 位置的字段。

```typescript
// 在 FinancialRecordsPanel 中添加
import { DetailCustomFields } from './DetailCustomFields';

// 在财务记录区块末尾添加
<DetailCustomFields
    entityType={entityType}
    record={contract}
    location="DETAIL_FINANCIAL"
    className="mt-4 pt-4 border-t border-slate-200"
/>
```

### 3. 非合同实体详情弹窗改造

将设备、维修、退货、借出的详情弹窗从简单的 DynamicFieldRenderer 只读模式改为使用 DetailCustomFields 按区块显示。

#### 改造模式

```typescript
// 修复前：简单只读展示
<DynamicFieldRenderer 
    entityType="DEVICE"
    values={selectedDevice.custom_fields || {}}
    onChange={() => {}}
    readOnly
    record={selectedDevice}
    location="DETAIL_BASIC"
/>

// 修复后：按区块展示
<>
    {/* 基本信息区块 */}
    <DetailCustomFields
        entityType="DEVICE"
        record={selectedDevice}
        location="DETAIL_BASIC"
    />
    
    {/* 扩展信息区块 - 仅在有内容时显示 */}
    <ExtendedInfoSection entityType="DEVICE" record={selectedDevice} />
</>
```

### 4. ExtendedInfoSection 组件复用

将 ContractDetailTabs 中的 ExtendedInfoSection 组件提取为可复用组件，供所有实体详情使用。

```typescript
interface ExtendedInfoSectionProps {
    entityType: EntityType;
    record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
    const [hasContent, setHasContent] = useState<boolean | null>(null);
    const containerRef = React.useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (containerRef.current) {
            const hasChildren = containerRef.current.querySelector('.grid')?.children.length > 0;
            setHasContent(hasChildren ?? false);
        }
    });

    if (hasContent === false) return null;

    return (
        <div 
            ref={containerRef}
            className={`bg-slate-50 rounded-lg p-4 ${hasContent === null ? 'opacity-0' : ''}`}
        >
            <h4 className="text-sm font-bold text-slate-800 mb-3">扩展信息</h4>
            <DetailCustomFields
                entityType={entityType}
                record={record}
                location="DETAIL_EXTENDED"
            />
        </div>
    );
};
```

## 数据模型

无需修改数据模型，本次修复仅涉及组件层面的参数传递和集成。

## 正确性属性

*属性是系统在所有有效执行中应保持为真的特征或行为——本质上是关于系统应该做什么的形式化陈述。属性作为人类可读规范和机器可验证正确性保证之间的桥梁。*

### Property 1: 基础字段条件规则评估正确性
*For any* 条件规则和包含基础字段的数据记录，当条件字段为基础字段时，evaluateConditionRules 应从 record 的基础字段获取值进行比较
**Validates: Requirements 3.1**

### Property 2: 基础字段公式计算正确性
*For any* 引用基础字段的公式和数据记录，evaluateFormula 应从 record 的基础字段获取值参与计算
**Validates: Requirements 4.1**

### Property 3: 基础字段条件显示正确性
*For any* 配置了基础字段作为条件字段的字段定义和数据记录，shouldShowField 应从 record 的基础字段获取值进行判断
**Validates: Requirements 5.1, 5.4**

## 错误处理

### record 参数缺失

当 DynamicFieldRenderer 未传入 record 参数时：
- 条件规则和公式计算仅能引用 custom_fields 中的字段
- 基础字段引用将返回 undefined，可能导致计算结果不正确
- 应在开发阶段通过代码审查确保所有调用都传入 record

### 字段不存在

当条件规则或公式引用的字段在 record 中不存在时：
- evaluateConditionRules: 跳过该规则，继续评估下一条
- evaluateFormula: 返回 `{ value: null, error: '字段 xxx 不存在' }`
- shouldShowField: 视为条件不满足，隐藏字段

## 测试策略

### 单元测试

- 验证 evaluateConditionRules 能正确从 record 基础字段获取值
- 验证 evaluateFormula 能正确从 record 基础字段获取值
- 验证 shouldShowField 能正确从 record 基础字段获取值

### 属性测试

使用 Vitest + fast-check 进行属性测试：

1. **基础字段条件规则测试**：生成包含基础字段的 record 和条件规则，验证评估结果正确
2. **基础字段公式计算测试**：生成包含基础字段的 record 和公式，验证计算结果正确
3. **基础字段条件显示测试**：生成包含基础字段的 record 和条件显示配置，验证显示判断正确

### 测试标注格式

每个属性测试必须使用以下格式标注：
```typescript
/**
 * **Feature: custom-field-enhancement-fix, Property 1: 基础字段条件规则评估正确性**
 */
```

## 修改文件清单

| 文件 | 修改内容 |
|------|----------|
| components/ContractList.tsx | 为 DynamicFieldRenderer 添加 record 参数 |
| components/FinancialRecordsPanel.tsx | 集成 DetailCustomFields 组件 |
| components/DeviceList.tsx | 详情弹窗改用 DetailCustomFields |
| components/RepairList.tsx | 详情弹窗改用 DetailCustomFields |
| components/ReturnList.tsx | 详情弹窗改用 DetailCustomFields |
| components/LoanList.tsx | 详情弹窗改用 DetailCustomFields |
| components/CompanyList.tsx | 详情弹窗改用 DetailCustomFields |

