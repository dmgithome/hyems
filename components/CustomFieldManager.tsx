
import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { CustomFieldDefinition, EntityType, EnumType, DisplayLocation, ValueSource, ConditionRule, CompareOperator } from '../types';
import { Settings, Plus, Trash2, Sliders, Type, Calendar, Hash, CheckSquare, List, AlertCircle, ExternalLink, ChevronDown, Edit, Eye, FileText, Calculator, GitBranch } from 'lucide-react';
import { Modal } from './Modal';
import { ConfirmDialog } from './ConfirmDialog';
import { toast } from 'sonner';

const ENTITY_TYPES: { code: EntityType, label: string }[] = [
    { code: 'SALES_CONTRACT', label: '销售合同 (Sales Contract)' },
    { code: 'PURCHASE_CONTRACT', label: '采购合同 (Purchase Contract)' },
    { code: 'DEVICE', label: '设备档案 (Device Asset)' },
    { code: 'COMPANY', label: '合作伙伴 (Partner)' },
    { code: 'REPAIR', label: '维修工单 (Repair Ticket)' },
    { code: 'RETURN', label: '退货单 (RMA)' },
    { code: 'LOAN', label: '借出单 (Loan)' }
];

const FIELD_TYPES = [
    { code: 'TEXT', label: '文本 (Text)', icon: Type },
    { code: 'NUMBER', label: '数字 (Number)', icon: Hash },
    { code: 'DATE', label: '日期 (Date)', icon: Calendar },
    { code: 'BOOLEAN', label: '是/否 (Boolean)', icon: CheckSquare },
    { code: 'SELECT', label: '字典选择 (Select)', icon: List }
];

// 展示位置选项 - Requirements: 1.1
const DISPLAY_LOCATIONS: { code: DisplayLocation; label: string; description: string }[] = [
    { code: 'LIST', label: '列表页', description: '在列表页显示为动态列' },
    { code: 'DETAIL_BASIC', label: '详情页-基本信息', description: '在详情页基本信息区块显示' },
    { code: 'DETAIL_FINANCIAL', label: '详情页-财务记录', description: '在详情页财务记录区块显示' },
    { code: 'DETAIL_EXTENDED', label: '详情页-扩展信息', description: '在详情页扩展信息区块显示' },
    { code: 'FORM_CREATE', label: '新建表单', description: '在新建表单中显示' },
    { code: 'FORM_EDIT', label: '编辑表单', description: '在编辑表单中显示' }
];

// 取值方式选项 - Requirements: 3.1
const VALUE_SOURCES: { code: ValueSource; label: string; description: string; icon: any }[] = [
    { code: 'INPUT', label: '手动输入', description: '用户在表单中手动填写', icon: FileText },
    { code: 'CONDITION', label: '条件判断', description: '根据其他字段值自动判断', icon: GitBranch },
    { code: 'FORMULA', label: '计算字段', description: '根据公式自动计算', icon: Calculator }
];

// 比较运算符选项 - Requirements: 4.2
const COMPARE_OPERATORS: { code: CompareOperator; label: string }[] = [
    { code: '=', label: '等于' },
    { code: '!=', label: '不等于' },
    { code: '>', label: '大于' },
    { code: '<', label: '小于' },
    { code: '>=', label: '大于等于' },
    { code: '<=', label: '小于等于' },
    { code: 'contains', label: '包含' }
];

// 各业务实体的基础字段定义（用于条件显示配置）
const ENTITY_BASE_FIELDS: Record<EntityType, Array<{ key: string; label: string; field_type: string; options_code?: string }>> = {
    SALES_CONTRACT: [
        // 基本信息
        { key: 'contract_no', label: '合同编号', field_type: 'TEXT' },
        { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
        { key: 'sign_company_name', label: '签约公司', field_type: 'TEXT' },
        { key: 'end_customer_name', label: '最终客户', field_type: 'TEXT' },
        { key: 'project_name', label: '项目名称', field_type: 'TEXT' },
        { key: 'manager_name', label: '负责人', field_type: 'TEXT' },
        { key: 'status_name', label: '合同状态', field_type: 'TEXT' },
        // 金额
        { key: 'total_amount', label: '合同总额', field_type: 'NUMBER' },
        { key: 'received_amount', label: '已收款', field_type: 'NUMBER' },
        { key: 'invoiced_amount', label: '已开票', field_type: 'NUMBER' },
        { key: 'tax_rate', label: '税率', field_type: 'NUMBER' },
        // 进度状态
        { key: 'shipment_status_id', label: '发货状态', field_type: 'SELECT', options_code: 'SHIPMENT_STATUS' },
        { key: 'invoice_progress_id', label: '开票进度', field_type: 'SELECT', options_code: 'INVOICE_PROGRESS' },
        { key: 'receive_progress_id', label: '收款进度', field_type: 'SELECT', options_code: 'RECEIVE_PROGRESS' },
        // 日期
        { key: 'signed_date', label: '签订日期', field_type: 'DATE' },
        { key: 'delivery_deadline', label: '交付期限', field_type: 'DATE' },
        { key: 'warranty_start_date', label: '维保开始', field_type: 'DATE' },
        { key: 'warranty_end_date', label: '维保结束', field_type: 'DATE' },
        { key: 'operation_start_date', label: '运维开始', field_type: 'DATE' },
        { key: 'operation_end_date', label: '运维结束', field_type: 'DATE' },
        // 其他
        { key: 'currency', label: '币种', field_type: 'TEXT' },
    ],
    PURCHASE_CONTRACT: [
        // 基本信息
        { key: 'contract_no', label: '合同编号', field_type: 'TEXT' },
        { key: 'supplier_name', label: '供应商', field_type: 'TEXT' },
        { key: 'contract_type_name', label: '合同类型', field_type: 'TEXT' },
        // 金额
        { key: 'total_amount', label: '合同总额', field_type: 'NUMBER' },
        { key: 'paid_amount', label: '已付款', field_type: 'NUMBER' },
        { key: 'invoiced_amount', label: '已到票', field_type: 'NUMBER' },
        // 进度状态
        { key: 'payment_progress_id', label: '付款进度', field_type: 'SELECT', options_code: 'PAYMENT_PROGRESS' },
        { key: 'inbound_status', label: '入库状态', field_type: 'TEXT' },
        // 日期
        { key: 'created_at', label: '签订日期', field_type: 'DATE' },
        { key: 'warranty_start_date', label: '维保开始', field_type: 'DATE' },
        { key: 'warranty_end_date', label: '维保结束', field_type: 'DATE' },
    ],
    DEVICE: [
        // 基本信息
        { key: 'serial_number', label: '序列号', field_type: 'TEXT' },
        { key: 'model_name', label: '产品名称', field_type: 'TEXT' },
        { key: 'model_code', label: '产品型号', field_type: 'TEXT' },
        { key: 'current_company_name', label: '当前持有方', field_type: 'TEXT' },
        { key: 'location', label: '存放位置', field_type: 'TEXT' },
        // 状态
        { key: 'status_id', label: '设备状态', field_type: 'SELECT', options_code: 'DEVICE_STATUS' },
        // 日期
        { key: 'install_date', label: '安装日期', field_type: 'DATE' },
        { key: 'warranty_end_date', label: '保修到期', field_type: 'DATE' },
    ],
    COMPANY: [
        // 基本信息
        { key: 'name', label: '企业名称', field_type: 'TEXT' },
        { key: 'unified_social_credit_code', label: '统一社会信用代码', field_type: 'TEXT' },
        { key: 'contact_name', label: '联系人', field_type: 'TEXT' },
        { key: 'contact_phone', label: '联系电话', field_type: 'TEXT' },
        // 类型
        { key: 'type_code', label: '企业类型', field_type: 'SELECT', options_code: 'COMPANY_TYPE' },
    ],
    REPAIR: [
        // 基本信息
        { key: 'ticket_no', label: '工单编号', field_type: 'TEXT' },
        { key: 'device_sn', label: '设备序列号', field_type: 'TEXT' },
        { key: 'product_name', label: '产品名称', field_type: 'TEXT' },
        { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
        { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
        { key: 'technician', label: '维修技师', field_type: 'TEXT' },
        { key: 'issue_description', label: '问题描述', field_type: 'TEXT' },
        // 状态
        { key: 'status_id', label: '维修状态', field_type: 'SELECT', options_code: 'REPAIR_STATUS' },
        // 日期
        { key: 'created_at', label: '创建日期', field_type: 'DATE' },
    ],
    RETURN: [
        // 基本信息
        { key: 'rma_no', label: 'RMA编号', field_type: 'TEXT' },
        { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
        { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
        { key: 'device_sn', label: '设备序列号', field_type: 'TEXT' },
        { key: 'product_model_name', label: '产品型号', field_type: 'TEXT' },
        { key: 'reason', label: '退货原因', field_type: 'TEXT' },
        { key: 'inspection_result', label: '检验结果', field_type: 'TEXT' },
        { key: 'replacement_sn', label: '换货序列号', field_type: 'TEXT' },
        // 金额
        { key: 'contract_deduction', label: '合同抵扣金额', field_type: 'NUMBER' },
        // 状态
        { key: 'status', label: '退货状态', field_type: 'SELECT', options_code: 'RETURN_STATUS' },
        { key: 'type', label: '退货类型', field_type: 'SELECT', options_code: 'RETURN_TYPE' },
        // 日期
        { key: 'created_at', label: '创建日期', field_type: 'DATE' },
        { key: 'inbound_date', label: '入库日期', field_type: 'DATE' },
    ],
    LOAN: [
        // 基本信息
        { key: 'loan_no', label: '借出单号', field_type: 'TEXT' },
        { key: 'borrower_name', label: '借用方', field_type: 'TEXT' },
        { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
        { key: 'device_model_names', label: '设备型号', field_type: 'TEXT' },
        { key: 'purpose', label: '借出用途', field_type: 'TEXT' },
        // 状态
        { key: 'status', label: '借出状态', field_type: 'SELECT', options_code: 'LOAN_STATUS' },
        // 日期
        { key: 'start_date', label: '借出日期', field_type: 'DATE' },
        { key: 'due_date', label: '预计归还', field_type: 'DATE' },
        { key: 'return_date', label: '实际归还', field_type: 'DATE' },
    ],
    IMPROVEMENT: [
        { key: 'product_model_name', label: '产品型号', field_type: 'TEXT' },
        { key: 'customer_name', label: '客户名称', field_type: 'TEXT' },
        { key: 'terminal_customer_name', label: '终端客户', field_type: 'TEXT' },
        { key: 'reporter', label: '反馈人', field_type: 'TEXT' },
        { key: 'status_id', label: '状态', field_type: 'SELECT', options_code: 'IMPROVEMENT_STATUS' },
        { key: 'created_at', label: '创建日期', field_type: 'DATE' },
    ],
};

export const CustomFieldManager: React.FC = () => {
    const [activeEntity, setActiveEntity] = useState<EntityType>('SALES_CONTRACT');
    const [fields, setFields] = useState<CustomFieldDefinition[]>([]);
    const [enumTypes, setEnumTypes] = useState<EnumType[]>([]); // Store available dictionaries
    const [isLoading, setIsLoading] = useState(true);
    
    const [isModalOpen, setIsModalOpen] = useState(false);
    
    // State for Editing
    const [editingFieldId, setEditingFieldId] = useState<number | null>(null);
    const [confirmDeleteFieldId, setConfirmDeleteFieldId] = useState<number | null>(null);
    
    const [newField, setNewField] = useState<Partial<CustomFieldDefinition>>({
        entity_type: 'SALES_CONTRACT',
        key: '',
        label: '',
        field_type: 'TEXT',
        required: false,
        options_code: '',
        // 展示位置配置 - Requirements: 1.1
        display_locations: [],
        // 动态列增强字段 - Requirements: 1.1, 3.1, 4.1, 6.1
        show_in_list: false,
        display_order: 0,
        sortable: false,
        filterable: false,
        column_width: undefined,
        // 取值方式配置 - Requirements: 3.1
        value_source: 'INPUT',
        condition_rules: [],
        formula: '',
        default_value: ''
    });

    useEffect(() => {
        loadFields();
        // Pre-load enums so they are ready when opening the modal
        api.getEnums().then(setEnumTypes);
    }, [activeEntity]);

    const loadFields = async () => {
        setIsLoading(true);
        const data = await api.getCustomFields(activeEntity);
        setFields(data);
        setIsLoading(false);
    };

    const handleOpenCreate = () => {
        setEditingFieldId(null);
        setNewField({
            entity_type: activeEntity,
            key: '',
            label: '',
            field_type: 'TEXT',
            required: false,
            options_code: '',
            // 展示位置配置 - Requirements: 1.1
            display_locations: [],
            // 动态列增强字段
            show_in_list: false,
            display_order: 0,
            sortable: false,
            filterable: false,
            column_width: undefined,
            // 条件显示字段 - Requirements: 5.1
            condition_field: undefined,
            condition_value: undefined,
            // 取值方式配置 - Requirements: 3.1
            value_source: 'INPUT',
            condition_rules: [],
            formula: '',
            default_value: ''
        });
        setIsModalOpen(true);
    };

    const handleOpenEdit = (field: CustomFieldDefinition) => {
        setEditingFieldId(field.id);
        setNewField({
            entity_type: field.entity_type,
            key: field.key,
            label: field.label,
            field_type: field.field_type,
            required: field.required,
            options_code: field.options_code || '',
            // 展示位置配置 - Requirements: 1.1
            display_locations: field.display_locations || [],
            // 动态列增强字段
            show_in_list: field.show_in_list ?? false,
            display_order: field.display_order ?? 0,
            sortable: field.sortable ?? false,
            filterable: field.filterable ?? false,
            column_width: field.column_width,
            // 条件显示字段 - Requirements: 5.1
            condition_field: field.condition_field,
            condition_value: field.condition_value,
            // 取值方式配置 - Requirements: 3.1
            value_source: field.value_source || 'INPUT',
            condition_rules: field.condition_rules || [],
            formula: field.formula || '',
            default_value: field.default_value || ''
        });
        setIsModalOpen(true);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        
        // Validation
        if (newField.field_type === 'SELECT' && !newField.options_code) {
            toast.error('请选择关联的数据字典类型');
            return;
        }

        // 同步 display_locations 和 show_in_list
        const displayLocations = newField.display_locations || [];
        const showInList = displayLocations.includes('LIST');

        try {
            if (editingFieldId) {
                // UPDATE MODE
                await api.updateCustomField(editingFieldId, {
                    label: newField.label,
                    required: newField.required,
                    options_code: newField.options_code,
                    // 展示位置配置 - Requirements: 1.1
                    display_locations: displayLocations,
                    // 动态列增强字段 - Requirements: 1.1, 3.1, 4.1, 6.1
                    show_in_list: showInList,
                    display_order: newField.display_order,
                    sortable: newField.sortable,
                    filterable: newField.filterable,
                    column_width: newField.column_width,
                    // 条件显示字段 - Requirements: 5.1
                    condition_field: newField.condition_field,
                    condition_value: newField.condition_value,
                    // 取值方式配置 - Requirements: 3.1
                    value_source: newField.value_source,
                    condition_rules: newField.condition_rules,
                    formula: newField.formula,
                    default_value: newField.default_value
                });
            } else {
                // CREATE MODE
                await api.createCustomField({
                    entity_type: newField.entity_type || activeEntity,
                    // Ensure key is safe format
                    key: newField.key?.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || '',
                    label: newField.label,
                    field_type: newField.field_type,
                    required: newField.required,
                    options_code: newField.options_code,
                    // 展示位置配置 - Requirements: 1.1
                    display_locations: displayLocations,
                    // 动态列增强字段 - Requirements: 1.1, 3.1, 4.1, 6.1
                    show_in_list: showInList,
                    display_order: newField.display_order,
                    sortable: newField.sortable,
                    filterable: newField.filterable,
                    column_width: newField.column_width,
                    // 条件显示字段 - Requirements: 5.1
                    condition_field: newField.condition_field,
                    condition_value: newField.condition_value,
                    // 取值方式配置 - Requirements: 3.1
                    value_source: newField.value_source,
                    condition_rules: newField.condition_rules,
                    formula: newField.formula,
                    default_value: newField.default_value
                } as any);
            }
            
            // If user added to a different entity in modal, switch view or just reload
            if (newField.entity_type && newField.entity_type !== activeEntity) {
                setActiveEntity(newField.entity_type); // Switch view
            } else {
                setIsModalOpen(false);
                loadFields();
            }
            setIsModalOpen(false);
        } catch (err) {
            toast.error('操作失败，请重试');
        }
    };

    const handleDelete = async (id: number) => {
        setConfirmDeleteFieldId(id);
    };

    const confirmDeleteField = async () => {
        if (confirmDeleteFieldId === null) return;
        await api.deleteCustomField(confirmDeleteFieldId);
        loadFields();
    };

    return (
        <div className="h-full flex flex-col ew-card overflow-hidden">
            {/* Header / Toolbar */}
            <div className="p-6 border-b" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <div className="ew-kicker">field configuration</div>
                        <h2 className="ew-page-title flex items-center gap-2">
                            <Sliders size={24} style={{ color: 'var(--ew-secondary)' }}/>
                            业务字段配置
                        </h2>
                        <p className="ew-page-subtitle mt-1">选择业务单据对象，为其扩展自定义属性。</p>
                    </div>

                    <div className="flex items-center gap-4 rounded-[1rem] border p-1.5" style={{ background: 'var(--ew-surface)', borderColor: 'var(--ew-outline-soft)' }}>
                        <span className="text-sm font-medium pl-3" style={{ color: 'var(--ew-text-muted)' }}>配置对象:</span>
                        <div className="relative">
                            <select
                                className="ew-input min-w-[200px] appearance-none pr-10 font-semibold"
                                value={activeEntity}
                                onChange={(e) => setActiveEntity(e.target.value as EntityType)}
                            >
                                {ENTITY_TYPES.map(type => (
                                    <option key={type.code} value={type.code}>{type.label}</option>
                                ))}
                            </select>
                            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ew-text-muted)' }} size={16} />
                        </div>
                    </div>

                    <button
                        onClick={handleOpenCreate}
                        className="ew-btn-primary"
                    >
                        <Plus size={18} />
                        添加字段
                    </button>
                </div>
            </div>

            {/* Field List Table */}
            <div className="flex-1 overflow-auto">
                <table className="ew-table w-full text-sm text-left">
                    <thead>
                        <tr>
                            <th className="px-6 py-4">字段名称 (Label)</th>
                            <th className="px-6 py-4">数据库标识 (Key)</th>
                            <th className="px-6 py-4">录入类型</th>
                            <th className="px-6 py-4">关联配置/字典</th>
                            <th className="px-6 py-4 text-center">是否必填</th>
                            <th className="px-6 py-4 text-center">列表显示</th>
                            <th className="px-6 py-4 text-center">排序/筛选</th>
                            <th className="px-6 py-4 text-right">操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        {isLoading ? (
                            <tr><td colSpan={8} className="text-center py-12 text-[var(--ew-text-muted)]">加载配置中...</td></tr>
                        ) : fields.length === 0 ? (
                            <tr><td colSpan={8} className="text-center py-12 text-[var(--ew-text-muted)]">暂无自定义字段，请点击右上角添加。</td></tr>
                        ) : (
                            fields.map(field => {
                                const linkedEnum = enumTypes.find(e => e.code === field.options_code);
                                return (
                                    <tr key={field.id}>
                                        <td className="px-6 py-4 font-medium text-[var(--ew-text-primary)]">{field.label}</td>
                                        <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{field.key}</td>
                                        <td className="px-6 py-4">
                                                <span className="ew-pill ew-pill-neutral">
                                                {(() => {
                                                    const TypeIcon = FIELD_TYPES.find(t => t.code === field.field_type)?.icon || Type;
                                                    return <TypeIcon size={12} />;
                                                })()}
                                                {FIELD_TYPES.find(t => t.code === field.field_type)?.label || field.field_type}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 text-[var(--ew-text-muted)] font-mono text-xs">
                                            {field.field_type === 'SELECT' ? (
                                                linkedEnum ? (
                                                    <span className="ew-pill ew-pill-info flex items-center gap-1 w-fit">
                                                        <List size={10} /> {linkedEnum.name}
                                                    </span>
                                                ) : <span style={{ color: 'var(--ew-error)' }} className="flex items-center gap-1"><AlertCircle size={10}/> 无效引用 ({field.options_code})</span>
                                            ) : '-'}
                                        </td>
                                        <td className="px-6 py-4 text-center">
                                            {field.required ? <span className="ew-pill ew-pill-danger">必填</span> : <span style={{ color: 'var(--ew-text-muted)' }}>-</span>}
                                        </td>
                                        <td className="px-6 py-4 text-center">
                                            {field.show_in_list ? (
                                                <span className="ew-pill ew-pill-success">
                                                    显示 {field.display_order !== undefined && field.display_order > 0 ? `(#${field.display_order})` : ''}
                                                </span>
                                            ) : <span style={{ color: 'var(--ew-text-muted)' }}>-</span>}
                                        </td>
                                        <td className="px-6 py-4 text-center">
                                            <div className="flex items-center justify-center gap-1">
                                                {field.sortable && (
                                                    <span className="text-[var(--ew-secondary)] bg-[var(--ew-secondary-tint)] px-1.5 py-0.5 rounded text-xs border border-[var(--ew-outline-soft)]" title="可排序">排序</span>
                                                )}
                                                {field.filterable && (
                                                    <span className="text-[var(--ew-tertiary)] bg-[var(--ew-tertiary-tint)] px-1.5 py-0.5 rounded text-xs border border-[var(--ew-outline-soft)]" title="可筛选">筛选</span>
                                                )}
                                                {!field.sortable && !field.filterable && <span className="text-[var(--ew-text-muted)]">-</span>}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-right">
                                            <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                                <button 
                                                    onClick={() => handleOpenEdit(field)}
                                                    className="p-1.5 text-[var(--ew-text-muted)] hover:text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] rounded transition-colors"
                                                    title="编辑属性"
                                                >
                                                    <Edit size={16} />
                                                </button>
                                                <button 
                                                    onClick={() => handleDelete(field.id)}
                                                    className="p-1.5 text-[var(--ew-text-muted)] hover:text-[var(--ew-error)] hover:bg-[var(--ew-error-tint)] rounded transition-colors"
                                                    title="删除字段"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {/* Create/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingFieldId ? "编辑字段属性" : "添加扩展字段"}>
                <form id="fieldForm" onSubmit={handleSubmit} className="space-y-5">
                    
                    {/* Entity Type - Locked if editing */}
                    <div>
                        <label className="ew-label">所属业务对象</label>
                        <select 
                            className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface-low)] disabled:text-[var(--ew-text-muted)]"
                            value={newField.entity_type}
                            onChange={(e) => setNewField({...newField, entity_type: e.target.value as EntityType})}
                            disabled={!!editingFieldId}
                        >
                            {ENTITY_TYPES.map(type => (
                                <option key={type.code} value={type.code}>{type.label}</option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="ew-label">字段名称 (显示名)</label>
                        <input 
                            required
                            type="text" 
                            className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)]"
                            placeholder="例如：验收风险等级"
                            value={newField.label}
                            onChange={e => setNewField({...newField, label: e.target.value})}
                        />
                    </div>
                    
                    {/* Key - Locked if editing to prevent data loss */}
                    <div>
                        <label className="ew-label">字段标识 (Key)</label>
                        <input 
                            required
                            type="text" 
                            className={`w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none font-mono focus:ring-2 focus:ring-[var(--ew-secondary)] ${editingFieldId ? 'bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed' : 'bg-[var(--ew-surface)] text-[var(--ew-text-primary)]'}`}
                            placeholder="例如：risk_level"
                            value={newField.key}
                            onChange={e => setNewField({...newField, key: e.target.value})}
                            disabled={!!editingFieldId}
                        />
                        {editingFieldId ? (
                            <p className="text-xs text-[var(--ew-text-muted)] mt-1 flex items-center gap-1">
                                <AlertCircle size={12}/> 为了保证历史数据一致性，字段创建后Key不可修改。
                            </p>
                        ) : (
                            <p className="text-xs text-[var(--ew-text-muted)] mt-1 flex items-center gap-1">
                                <AlertCircle size={12}/> 系统内部使用的唯一标识，建议使用小写英文 (如 purchase_date)。
                            </p>
                        )}
                    </div>

                    {/* Field Type - Locked if editing to prevent data format issues */}
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">录入数据类型</label>
                        <div className={`grid grid-cols-2 gap-3 ${editingFieldId ? 'opacity-60 pointer-events-none' : ''}`}>
                            {FIELD_TYPES.map(t => {
                                const Icon = t.icon;
                                const isSelected = newField.field_type === t.code;
                                return (
                                    <label key={t.code} className={`
                                        flex items-center gap-3 p-3 border rounded-lg cursor-pointer transition-all
                                        ${isSelected ? 'border-[var(--ew-outline-soft)] bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] ring-1 ring-[var(--ew-secondary)]' : 'border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)]'}
                                    `}>
                                        <input 
                                            type="radio" name="ftype" className="hidden" 
                                            checked={isSelected}
                                            onChange={() => {
                                                setNewField({
                                                    ...newField, 
                                                    field_type: t.code as any,
                                                    options_code: '' // Reset enum selection if type changes
                                                })
                                            }}
                                            disabled={!!editingFieldId}
                                        />
                                        <div className={`p-2 rounded-full ${isSelected ? 'bg-[var(--ew-surface)]' : 'bg-[var(--ew-surface-container)]'}`}>
                                            <Icon size={16} />
                                        </div>
                                        <span className="text-sm font-medium">{t.label}</span>
                                    </label>
                                );
                            })}
                        </div>
                         {editingFieldId && (
                            <p className="text-xs text-[var(--ew-text-muted)] mt-1">数据类型不可变更，如需更改请删除后重建。</p>
                        )}
                    </div>

                    {/* DYNAMIC ENUM SELECTOR - Always editable if type is SELECT */}
                    {newField.field_type === 'SELECT' && (
                        <div className="animate-in fade-in slide-in-from-top-2 duration-200 bg-[var(--ew-surface-low)] p-4 rounded-lg border border-[var(--ew-outline-soft)]">
                            <label className="ew-label">选择关联的数据字典</label>
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <List className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={16} />
                                    <select 
                                        required
                                        className="w-full pl-10 pr-4 py-2 border border-[var(--ew-outline-soft)] bg-[var(--ew-surface)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] text-[var(--ew-text-secondary)]"
                                        value={newField.options_code}
                                        onChange={e => setNewField({...newField, options_code: e.target.value})}
                                    >
                                        <option value="" disabled>请选择一个数据字典...</option>
                                        {enumTypes.map(enumType => (
                                            <option key={enumType.code} value={enumType.code}>
                                                {enumType.name} ({enumType.code})
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <button 
                                    type="button"
                                    className="px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg text-[var(--ew-text-muted)] hover:text-[var(--ew-secondary)] hover:border-[var(--ew-outline-soft)]"
                                    title="管理数据字典"
                                    onClick={() => toast.info('请前往“通用枚举字典”模块添加新的枚举类型')}
                                >
                                    <ExternalLink size={18} />
                                </button>
                            </div>
                            <p className="text-xs text-[var(--ew-text-muted)] mt-2">
                                提示: 修改关联字典可能会导致旧数据在前端显示不一致。
                            </p>
                        </div>
                    )}

                    <div className="flex items-center gap-2 pt-2 border-t border-[var(--ew-outline-soft)]">
                        <input 
                            type="checkbox" id="req" className="w-4 h-4 text-[var(--ew-secondary)] rounded cursor-pointer"
                            checked={newField.required}
                            onChange={e => setNewField({...newField, required: e.target.checked})}
                        />
                        <label htmlFor="req" className="text-sm text-[var(--ew-text-secondary)] select-none cursor-pointer">将此字段设为必填项</label>
                    </div>

                    {/* 展示位置配置 - Requirements: 1.1 */}
                    <div className="mt-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                        <h4 className="text-sm font-medium text-[var(--ew-text-secondary)] mb-3 flex items-center gap-2">
                            <Eye size={14} className="text-[var(--ew-text-muted)]" />
                            展示位置配置
                        </h4>
                        <p className="text-xs text-[var(--ew-text-muted)] mb-3">
                            选择此字段在哪些位置显示（可多选）
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                            {DISPLAY_LOCATIONS.map(loc => {
                                const isChecked = (newField.display_locations || []).includes(loc.code);
                                return (
                                    <label 
                                        key={loc.code}
                                        className={`
                                            flex items-start gap-2 p-3 border rounded-lg cursor-pointer transition-all
                                            ${isChecked ? 'border-[var(--ew-outline-soft)] bg-[var(--ew-secondary-tint)]' : 'border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)]'}
                                        `}
                                    >
                                        <input 
                                            type="checkbox"
                                            className="w-4 h-4 text-[var(--ew-secondary)] rounded cursor-pointer mt-0.5"
                                            checked={isChecked}
                                            onChange={e => {
                                                const currentLocations = newField.display_locations || [];
                                                let newLocations: DisplayLocation[];
                                                if (e.target.checked) {
                                                    newLocations = [...currentLocations, loc.code];
                                                } else {
                                                    newLocations = currentLocations.filter(l => l !== loc.code);
                                                }
                                                // 同步更新 show_in_list
                                                const showInList = newLocations.includes('LIST');
                                                setNewField({
                                                    ...newField, 
                                                    display_locations: newLocations,
                                                    show_in_list: showInList
                                                });
                                            }}
                                        />
                                        <div>
                                            <span className={`text-sm font-medium ${isChecked ? 'text-[var(--ew-secondary)]' : 'text-[var(--ew-text-secondary)]'}`}>
                                                {loc.label}
                                            </span>
                                            <p className="text-xs text-[var(--ew-text-muted)] mt-0.5">{loc.description}</p>
                                        </div>
                                    </label>
                                );
                            })}
                        </div>
                        {(newField.display_locations || []).length === 0 && (
                            <p className="text-xs text-[var(--ew-tertiary)] mt-2 bg-[var(--ew-tertiary-tint)] p-2 rounded border border-[var(--ew-outline-soft)]">
                                提示：未选择任何展示位置，此字段将不会在任何界面显示
                            </p>
                        )}
                    </div>

                    {/* 动态列增强配置 - Requirements: 1.1, 3.1, 4.1, 6.1 */}
                    {/* 列表显示相关配置 - 仅在选择了列表页展示位置时显示 */}
                    {(newField.display_locations || []).includes('LIST') && (
                    <div className="mt-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                        <h4 className="text-sm font-medium text-[var(--ew-text-secondary)] mb-3 flex items-center gap-2">
                            <Settings size={14} className="text-[var(--ew-text-muted)]" />
                            列表显示配置
                        </h4>
                        
                        <div className="animate-in fade-in slide-in-from-top-2 duration-200 bg-[var(--ew-surface-low)] p-4 rounded-lg border border-[var(--ew-outline-soft)] space-y-4">
                            {/* 显示顺序 */}
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">显示顺序</label>
                                    <input 
                                        type="number"
                                        min="0"
                                        className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                        placeholder="0"
                                        value={newField.display_order ?? 0}
                                        onChange={e => setNewField({...newField, display_order: parseInt(e.target.value) || 0})}
                                    />
                                    <p className="text-xs text-[var(--ew-text-muted)] mt-1">数字越小越靠前</p>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">列宽 (px)</label>
                                    <input 
                                        type="number"
                                        min="50"
                                        max="500"
                                        className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                        placeholder="自动"
                                        value={newField.column_width ?? ''}
                                        onChange={e => {
                                            const val = e.target.value ? parseInt(e.target.value) : undefined;
                                            setNewField({...newField, column_width: val});
                                        }}
                                    />
                                    <p className="text-xs text-[var(--ew-text-muted)] mt-1">留空使用默认宽度</p>
                                </div>
                            </div>

                            {/* 可排序和可筛选开关 */}
                            <div className="flex items-center gap-6">
                                <div className="flex items-center gap-2">
                                    <input 
                                        type="checkbox" 
                                        id="sortable" 
                                        className="w-4 h-4 text-[var(--ew-secondary)] rounded cursor-pointer"
                                        checked={newField.sortable ?? false}
                                        onChange={e => setNewField({...newField, sortable: e.target.checked})}
                                    />
                                    <label htmlFor="sortable" className="text-sm text-[var(--ew-text-secondary)] select-none cursor-pointer">
                                        可排序
                                    </label>
                                </div>
                                <div className="flex items-center gap-2">
                                    <input 
                                        type="checkbox" 
                                        id="filterable" 
                                        className="w-4 h-4 text-[var(--ew-tertiary)] rounded cursor-pointer"
                                        checked={newField.filterable ?? false}
                                        onChange={e => setNewField({...newField, filterable: e.target.checked})}
                                    />
                                    <label htmlFor="filterable" className="text-sm text-[var(--ew-text-secondary)] select-none cursor-pointer">
                                        可筛选
                                    </label>
                                </div>
                            </div>
                        </div>
                    </div>
                    )}

                    {/* 取值方式配置 - Requirements: 3.1 */}
                    <div className="mt-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                        <h4 className="text-sm font-medium text-[var(--ew-text-secondary)] mb-3 flex items-center gap-2">
                            <Calculator size={14} className="text-[var(--ew-text-muted)]" />
                            取值方式配置
                        </h4>
                        <p className="text-xs text-[var(--ew-text-muted)] mb-3">
                            选择此字段值的来源方式
                        </p>
                        <div className="grid grid-cols-3 gap-3">
                            {VALUE_SOURCES.map(vs => {
                                const Icon = vs.icon;
                                const isSelected = newField.value_source === vs.code;
                                return (
                                    <label 
                                        key={vs.code}
                                        className={`
                                            flex flex-col items-center gap-2 p-3 border rounded-lg cursor-pointer transition-all text-center
                                            ${isSelected ? 'border-[var(--ew-outline-soft)] bg-[var(--ew-secondary-tint)] ring-1 ring-[var(--ew-secondary)]' : 'border-[var(--ew-outline-soft)] hover:bg-[var(--ew-surface-low)]'}
                                        `}
                                    >
                                        <input 
                                            type="radio"
                                            name="valueSource"
                                            className="hidden"
                                            checked={isSelected}
                                            onChange={() => setNewField({
                                                ...newField, 
                                                value_source: vs.code,
                                                // 切换取值方式时清空相关配置
                                                condition_rules: vs.code === 'CONDITION' ? (newField.condition_rules || []) : [],
                                                formula: vs.code === 'FORMULA' ? (newField.formula || '') : ''
                                            })}
                                        />
                                        <div className={`p-2 rounded-full ${isSelected ? 'bg-[var(--ew-surface)]' : 'bg-[var(--ew-surface-container)]'}`}>
                                            <Icon size={18} className={isSelected ? 'text-[var(--ew-secondary)]' : 'text-[var(--ew-text-muted)]'} />
                                        </div>
                                        <span className={`text-sm font-medium ${isSelected ? 'text-[var(--ew-secondary)]' : 'text-[var(--ew-text-secondary)]'}`}>
                                            {vs.label}
                                        </span>
                                        <p className="text-xs text-[var(--ew-text-muted)]">{vs.description}</p>
                                    </label>
                                );
                            })}
                        </div>
                        
                        {/* 默认值配置 - 仅手动输入时显示 */}
                        {newField.value_source === 'INPUT' && (
                            <div className="mt-4 animate-in fade-in slide-in-from-top-2 duration-200">
                                <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">默认值</label>
                                <input 
                                    type="text"
                                    className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                    placeholder="留空则无默认值"
                                    value={newField.default_value ?? ''}
                                    onChange={e => setNewField({...newField, default_value: e.target.value || undefined})}
                                />
                            </div>
                        )}

                        {/* 条件规则配置面板 - Requirements: 4.1, 4.2, 4.3 */}
                        {newField.value_source === 'CONDITION' && (
                            <div className="mt-4 animate-in fade-in slide-in-from-top-2 duration-200 bg-[var(--ew-surface-low)] p-4 rounded-lg border border-[var(--ew-outline-soft)]">
                                <div className="flex items-center justify-between mb-3">
                                    <label className="text-xs font-medium text-[var(--ew-text-secondary)]">条件规则</label>
                                    <button
                                        type="button"
                                        className="flex items-center gap-1 px-2 py-1 text-xs text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] rounded transition-colors"
                                        onClick={() => {
                                            const newRule: ConditionRule = {
                                                condition_field: '',
                                                operator: '=',
                                                condition_value: '',
                                                result_value: ''
                                            };
                                            setNewField({
                                                ...newField,
                                                condition_rules: [...(newField.condition_rules || []), newRule]
                                            });
                                        }}
                                    >
                                        <Plus size={12} />
                                        添加规则
                                    </button>
                                </div>
                                
                                {(newField.condition_rules || []).length === 0 ? (
                                    <p className="text-xs text-[var(--ew-text-muted)] text-center py-4">
                                        暂无条件规则，点击"添加规则"开始配置
                                    </p>
                                ) : (
                                    <div className="space-y-3">
                                        {(newField.condition_rules || []).map((rule, index) => {
                                            const entityType = newField.entity_type || activeEntity;
                                            const baseFields = ENTITY_BASE_FIELDS[entityType] || [];
                                            const customFields = fields.filter(f => f.key !== newField.key);
                                            
                                            return (
                                                <div key={index} className="bg-[var(--ew-surface)] p-3 rounded-lg border border-[var(--ew-outline-soft)] space-y-2">
                                                    <div className="flex items-center justify-between">
                                                        <span className="text-xs font-medium text-[var(--ew-text-muted)]">规则 {index + 1}</span>
                                                        <button
                                                            type="button"
                                                            className="p-1 text-[var(--ew-text-muted)] hover:text-[var(--ew-error)] hover:bg-[var(--ew-error-tint)] rounded transition-colors"
                                                            onClick={() => {
                                                                const newRules = [...(newField.condition_rules || [])];
                                                                newRules.splice(index, 1);
                                                                setNewField({...newField, condition_rules: newRules});
                                                            }}
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    </div>
                                                    
                                                    <div className="grid grid-cols-4 gap-2">
                                                        {/* 条件字段 */}
                                                        <select
                                                            className="px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded text-xs outline-none focus:ring-1 focus:ring-[var(--ew-secondary)]"
                                                            value={rule.condition_field}
                                                            onChange={e => {
                                                                const newRules = [...(newField.condition_rules || [])];
                                                                newRules[index] = {...rule, condition_field: e.target.value};
                                                                setNewField({...newField, condition_rules: newRules});
                                                            }}
                                                        >
                                                            <option value="">选择字段</option>
                                                            {baseFields.length > 0 && (
                                                                <optgroup label="基础字段">
                                                                    {baseFields.map(f => (
                                                                        <option key={`base_${f.key}`} value={f.key}>{f.label}</option>
                                                                    ))}
                                                                </optgroup>
                                                            )}
                                                            {customFields.length > 0 && (
                                                                <optgroup label="自定义字段">
                                                                    {customFields.map(f => (
                                                                        <option key={`custom_${f.key}`} value={f.key}>{f.label}</option>
                                                                    ))}
                                                                </optgroup>
                                                            )}
                                                        </select>
                                                        
                                                        {/* 运算符 */}
                                                        <select
                                                            className="px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded text-xs outline-none focus:ring-1 focus:ring-[var(--ew-secondary)]"
                                                            value={rule.operator}
                                                            onChange={e => {
                                                                const newRules = [...(newField.condition_rules || [])];
                                                                newRules[index] = {...rule, operator: e.target.value as CompareOperator};
                                                                setNewField({...newField, condition_rules: newRules});
                                                            }}
                                                        >
                                                            {COMPARE_OPERATORS.map(op => (
                                                                <option key={op.code} value={op.code}>{op.label}</option>
                                                            ))}
                                                        </select>
                                                        
                                                        {/* 条件值 */}
                                                        <input
                                                            type="text"
                                                            className="px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded text-xs outline-none focus:ring-1 focus:ring-[var(--ew-secondary)]"
                                                            placeholder="条件值"
                                                            value={rule.condition_value}
                                                            onChange={e => {
                                                                const newRules = [...(newField.condition_rules || [])];
                                                                newRules[index] = {...rule, condition_value: e.target.value};
                                                                setNewField({...newField, condition_rules: newRules});
                                                            }}
                                                        />
                                                        
                                                        {/* 结果值 */}
                                                        <input
                                                            type="text"
                                                            className="px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded text-xs outline-none focus:ring-1 focus:ring-[var(--ew-secondary)]"
                                                            placeholder="结果值"
                                                            value={rule.result_value}
                                                            onChange={e => {
                                                                const newRules = [...(newField.condition_rules || [])];
                                                                newRules[index] = {...rule, result_value: e.target.value};
                                                                setNewField({...newField, condition_rules: newRules});
                                                            }}
                                                        />
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                                
                                {/* 默认值 */}
                                <div className="mt-3 pt-3 border-t border-[var(--ew-outline-soft)]">
                                    <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">默认值（所有规则都不匹配时）</label>
                                    <input 
                                        type="text"
                                        className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                        placeholder="留空则显示为空"
                                        value={newField.default_value ?? ''}
                                        onChange={e => setNewField({...newField, default_value: e.target.value || undefined})}
                                    />
                                </div>
                            </div>
                        )}

                        {/* 公式配置面板 - Requirements: 5.1 */}
                        {newField.value_source === 'FORMULA' && (
                            <div className="mt-4 animate-in fade-in slide-in-from-top-2 duration-200 bg-[var(--ew-surface-low)] p-4 rounded-lg border border-[var(--ew-outline-soft)]">
                                <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">计算公式</label>
                                <input 
                                    type="text"
                                    className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm font-mono"
                                    placeholder="例如：total_amount - paid_amount"
                                    value={newField.formula ?? ''}
                                    onChange={e => setNewField({...newField, formula: e.target.value})}
                                />
                                <p className="text-xs text-[var(--ew-text-muted)] mt-2">
                                    支持运算符：+ - * / 和括号 ( )
                                </p>
                                
                                {/* 可用字段列表 */}
                                <div className="mt-3 pt-3 border-t border-[var(--ew-outline-soft)]">
                                    <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-2">可用字段参考</label>
                                    <div className="max-h-32 overflow-y-auto">
                                        {(() => {
                                            const entityType = newField.entity_type || activeEntity;
                                            const baseFields = ENTITY_BASE_FIELDS[entityType] || [];
                                            const customFields = fields.filter(f => f.key !== newField.key);
                                            // 只显示数字类型的字段
                                            const numericBaseFields = baseFields.filter(f => f.field_type === 'NUMBER');
                                            const numericCustomFields = customFields.filter(f => f.field_type === 'NUMBER');
                                            
                                            return (
                                                <div className="space-y-2">
                                                    {numericBaseFields.length > 0 && (
                                                        <div>
                                                            <span className="text-xs text-[var(--ew-text-muted)]">基础字段：</span>
                                                            <div className="flex flex-wrap gap-1 mt-1">
                                                                {numericBaseFields.map(f => (
                                                                    <button
                                                                        key={f.key}
                                                                        type="button"
                                                                        className="px-2 py-0.5 text-xs bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] rounded border border-[var(--ew-outline-soft)] hover:bg-[var(--ew-secondary-tint)] transition-colors font-mono"
                                                                        onClick={() => {
                                                                            const currentFormula = newField.formula || '';
                                                                            setNewField({
                                                                                ...newField,
                                                                                formula: currentFormula + (currentFormula ? ' ' : '') + f.key
                                                                            });
                                                                        }}
                                                                        title={`点击插入 ${f.label}`}
                                                                    >
                                                                        {f.key}
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    )}
                                                    {numericCustomFields.length > 0 && (
                                                        <div>
                                                            <span className="text-xs text-[var(--ew-text-muted)]">自定义字段：</span>
                                                            <div className="flex flex-wrap gap-1 mt-1">
                                                                {numericCustomFields.map(f => (
                                                                    <button
                                                                        key={f.key}
                                                                        type="button"
                                                                        className="px-2 py-0.5 text-xs bg-green-50 text-green-600 rounded border border-green-100 hover:bg-green-100 transition-colors font-mono"
                                                                        onClick={() => {
                                                                            const currentFormula = newField.formula || '';
                                                                            setNewField({
                                                                                ...newField,
                                                                                formula: currentFormula + (currentFormula ? ' ' : '') + f.key
                                                                            });
                                                                        }}
                                                                        title={`点击插入 ${f.label}`}
                                                                    >
                                                                        {f.key}
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        </div>
                                                    )}
                                                    {numericBaseFields.length === 0 && numericCustomFields.length === 0 && (
                                                        <p className="text-xs text-[var(--ew-text-muted)]">暂无可用的数字类型字段</p>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* 条件显示配置 - Requirements: 5.1 */}
                    <div className="mt-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                        <h4 className="text-sm font-medium text-[var(--ew-text-secondary)] mb-3 flex items-center gap-2">
                            <AlertCircle size={14} className="text-[var(--ew-text-muted)]" />
                            条件显示配置
                        </h4>
                        <p className="text-xs text-[var(--ew-text-muted)] mb-3">
                            配置此字段仅在特定条件下显示（例如：当"设备类型"等于"服务器"时才显示"机架位置"字段）
                        </p>
                        
                        <div className="grid grid-cols-2 gap-4">
                            {/* 条件字段选择器 */}
                            <div>
                                <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">条件字段</label>
                                {(() => {
                                    const entityType = newField.entity_type || activeEntity;
                                    const baseFields = ENTITY_BASE_FIELDS[entityType] || [];
                                    const customFields = fields.filter(f => f.key !== newField.key);
                                    
                                    return (
                                        <select 
                                            className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                            value={newField.condition_field ?? ''}
                                            onChange={e => setNewField({...newField, condition_field: e.target.value || undefined, condition_value: undefined})}
                                        >
                                            <option value="">无条件（始终显示）</option>
                                            {baseFields.length > 0 && (
                                                <optgroup label="基础字段">
                                                    {baseFields.map(f => (
                                                        <option key={`base_${f.key}`} value={f.key}>
                                                            {f.label}
                                                        </option>
                                                    ))}
                                                </optgroup>
                                            )}
                                            {customFields.length > 0 && (
                                                <optgroup label="自定义字段">
                                                    {customFields.map(f => (
                                                        <option key={`custom_${f.key}`} value={f.key}>
                                                            {f.label} ({f.key})
                                                        </option>
                                                    ))}
                                                </optgroup>
                                            )}
                                        </select>
                                    );
                                })()}
                            </div>
                            
                            {/* 条件值输入 */}
                            <div>
                                <label className="block text-xs font-medium text-[var(--ew-text-secondary)] mb-1">条件值</label>
                                {(() => {
                                    // 根据条件字段类型显示不同的输入控件
                                    // 先从自定义字段查找，再从基础字段查找
                                    const entityType = newField.entity_type || activeEntity;
                                    const baseFields = ENTITY_BASE_FIELDS[entityType] || [];
                                    const customFieldDef = fields.find(f => f.key === newField.condition_field);
                                    const baseFieldDef = baseFields.find(f => f.key === newField.condition_field);
                                    const conditionFieldDef = customFieldDef || baseFieldDef;
                                    
                                    if (!newField.condition_field) {
                                        return (
                                            <input 
                                                type="text"
                                                disabled
                                                className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] text-sm cursor-not-allowed"
                                                placeholder="请先选择条件字段"
                                            />
                                        );
                                    }
                                    
                                    if (conditionFieldDef?.field_type === 'SELECT') {
                                        const linkedEnum = enumTypes.find(e => e.code === conditionFieldDef.options_code);
                                        return (
                                            <select 
                                                className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                                value={newField.condition_value ?? ''}
                                                onChange={e => setNewField({...newField, condition_value: e.target.value || undefined})}
                                            >
                                                <option value="">请选择...</option>
                                                {linkedEnum?.items.map(item => (
                                                    <option key={item.id} value={item.id}>
                                                        {item.label}
                                                    </option>
                                                ))}
                                            </select>
                                        );
                                    }
                                    
                                    if (conditionFieldDef?.field_type === 'BOOLEAN') {
                                        return (
                                            <select 
                                                className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                                value={newField.condition_value ?? ''}
                                                onChange={e => setNewField({...newField, condition_value: e.target.value || undefined})}
                                            >
                                                <option value="">请选择...</option>
                                                <option value="true">是</option>
                                                <option value="false">否</option>
                                            </select>
                                        );
                                    }
                                    
                                    // 默认文本输入
                                    return (
                                        <input 
                                            type="text"
                                            className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] bg-[var(--ew-surface)] text-[var(--ew-text-primary)] text-sm"
                                            placeholder="输入条件值"
                                            value={newField.condition_value ?? ''}
                                            onChange={e => setNewField({...newField, condition_value: e.target.value || undefined})}
                                        />
                                    );
                                })()}
                            </div>
                        </div>
                        
                        {newField.condition_field && (
                            <p className="text-xs text-[var(--ew-secondary)] mt-2 bg-[var(--ew-secondary-tint)] p-2 rounded border border-[var(--ew-outline-soft)]">
                                {(() => {
                                    const entityType = newField.entity_type || activeEntity;
                                    const baseFields = ENTITY_BASE_FIELDS[entityType] || [];
                                    const customFieldDef = fields.find(f => f.key === newField.condition_field);
                                    const baseFieldDef = baseFields.find(f => f.key === newField.condition_field);
                                    const fieldLabel = customFieldDef?.label || baseFieldDef?.label || newField.condition_field;
                                    return `当 "${fieldLabel}" ${newField.condition_value ? `等于 "${newField.condition_value}"` : '有值'} 时显示此字段`;
                                })()}
                            </p>
                        )}
                    </div>
                </form>
                <div className="mt-6 flex justify-end gap-3">
                     <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)] rounded-lg text-sm font-medium">取消</button>
                     <button type="submit" form="fieldForm" className="px-4 py-2 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg text-sm font-medium hover:brightness-110 shadow-sm">
                         {editingFieldId ? '保存更改' : '确认添加'}
                     </button>
                </div>
            </Modal>
            <ConfirmDialog
                isOpen={confirmDeleteFieldId !== null}
                onClose={() => setConfirmDeleteFieldId(null)}
                onConfirm={confirmDeleteField}
                title="删除自定义字段"
                message="确定删除该字段吗？该操作不可恢复，已录入的数据将不再显示。"
                confirmText="确认删除"
                isDestructive
            />
        </div>
    );
};
