
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Can } from './Can';
import { api } from '../services/api';
import { Company, SortState, EnumItem, EntityType, TerminalCustomer, TerminalCustomerStats } from '../types';
import { Building2, Phone, Search, Plus, Edit, Trash2, Filter, Eye } from 'lucide-react';
import { Modal } from './Modal';
import { EnumSelect } from './EnumSelect';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { CustomerLinkSelector } from './CustomerLinkSelector';
import { ConfirmDialog } from './ConfirmDialog';
import { toast } from 'sonner';
import { getCompanyTypeLabel } from '../shared/domain/company';

// 扩展信息区块组件 - Requirements: 6.7, 6.8
interface ExtendedInfoSectionProps {
  entityType: EntityType;
  record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  
  useEffect(() => {
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const content = containerRef.current.querySelector('.grid');
        setHasContent(content !== null && content.children.length > 0);
      }
    }, 100);
    
    return () => clearTimeout(timer);
  }, [entityType, record]);
  
  if (hasContent === false) {
    return null;
  }
  
  return (
    <div 
      ref={containerRef}
      className={`p-4 bg-[var(--ew-surface-low)] rounded-lg border border-[var(--ew-outline-soft)] ${hasContent === null ? 'opacity-0' : ''}`}
    >
      <h4 className="text-sm font-bold text-[var(--ew-text-primary)] mb-3">扩展信息</h4>
      <DetailCustomFields
        entityType={entityType}
        record={record}
        location="DETAIL_EXTENDED"
      />
    </div>
  );
};

export const CompanyList: React.FC = () => {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<'PARTNER' | 'TERMINAL_CUSTOMER'>('PARTNER');
  
  // 详情弹窗状态 - Requirements: 6.2
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedCompany, setSelectedCompany] = useState<Company | null>(null);
  const [terminalCustomerStats, setTerminalCustomerStats] = useState<TerminalCustomerStats | null>(null);
  const [terminalCustomerStatsLoading, setTerminalCustomerStatsLoading] = useState(false);
  const [confirmDeleteCompanyId, setConfirmDeleteCompanyId] = useState<number | null>(null);
  const [confirmUnlinkTerminalCustomerId, setConfirmUnlinkTerminalCustomerId] = useState<number | null>(null);
  const [confirmDeleteTerminal, setConfirmDeleteTerminal] = useState<TerminalCustomer | null>(null);

  // 终端客户维护
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [terminalModalOpen, setTerminalModalOpen] = useState(false);
  const [terminalEditId, setTerminalEditId] = useState<number | null>(null);
  const [terminalForm, setTerminalForm] = useState({
    name: '',
    contact_name: '',
    contact_phone: '',
    address: '',
    notes: '',
  });
  
  // 客户详情中的终端客户关联管理 - Requirements: 5.1, 5.3, 5.4
  const [linkedTerminalCustomers, setLinkedTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [linkedTerminalLoading, setLinkedTerminalLoading] = useState(false);
  const [linkSelectorOpen, setLinkSelectorOpen] = useState(false);
  const [allTerminalCustomers, setAllTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [allTerminalLoading, setAllTerminalLoading] = useState(false);
  
  // Form State
  const [formData, setFormData] = useState({
    name: '',
    type_code: '',
    contact_name: '',
    contact_phone: '',
    unified_social_credit_code: '',
    address: '',
    notes: '',
    invoice_info: '',
    payment_info: '',
    custom_fields: {} as Record<string, any>,
    // 终端客户关联字段 - Requirements: 2.1, 2.4
    linked_customer_ids: [] as number[],
    primary_customer_id: 0
  });

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, formatValue, sortData, filterData } = useDynamicColumns({ entityType: 'COMPANY' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [enums, setEnums] = useState<Record<string, EnumItem[]>>({});

  const renderCompanyTypeLabel = (company: Company) =>
    getCompanyTypeLabel(company, enums.COMPANY_TYPE) || '-';

  const loadData = () => {
    setIsLoading(true);
    api.getCompanies().then(data => {
      setCompanies(data);
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, []);

  // 加载枚举数据供动态列使用
  useEffect(() => {
    api.getEnums().then(allEnums => {
      const enumMap: Record<string, EnumItem[]> = {};
      allEnums.forEach(e => { enumMap[e.code] = e.items; });
      setEnums(enumMap);
    }).catch(() => {});
  }, []);

  // 动态列排序处理 - Requirements: 3.2
  const handleDynamicSort = (fieldKey: string) => {
    setDynamicSort(prev => {
      if (prev?.field === fieldKey) {
        if (prev.direction === 'asc') return { field: fieldKey, direction: 'desc' };
        return null;
      }
      return { field: fieldKey, direction: 'asc' };
    });
  };

  // 动态筛选值变化处理 - Requirements: 4.5
  const handleDynamicFilterChange = (key: string, value: any) => {
    setDynamicFilterValues(prev => ({ ...prev, [key]: value }));
  };

  // 清空动态筛选
  const handleClearDynamicFilters = () => {
    setDynamicFilterValues({});
  };

  const openCreate = () => {
      setFormData({ 
        name: '', 
        type_code: activeTab === 'TERMINAL_CUSTOMER' ? 'TERMINAL_CUSTOMER' : '', 
        contact_name: '', 
        contact_phone: '', 
        unified_social_credit_code: '', 
        address: '',
        notes: '',
        invoice_info: '', 
        payment_info: '', 
        custom_fields: {},
        linked_customer_ids: [],
        primary_customer_id: 0
      });
      setIsEditMode(false);
      setIsModalOpen(true);
  };

  const openEdit = (company: Company) => {
      // 直接使用 type_code 字段，不再依赖 company_type_name 反推
      // 提取关联客户信息 - Requirements: 2.3
      const linkedIds = company.linked_customers?.map(lc => lc.customer_id) || [];
      const primaryCustomer = company.linked_customers?.find(lc => lc.is_primary);
      const primaryId = primaryCustomer?.customer_id || (linkedIds.length > 0 ? linkedIds[0] : 0);
      
      setFormData({
          name: company.name,
          type_code: company.type_code || '',
          contact_name: company.contact_name || '',
          contact_phone: company.contact_phone || '',
          unified_social_credit_code: company.unified_social_credit_code || '',
          address: company.address || '',
          notes: company.notes || '',
          invoice_info: company.invoice_info || '',
          payment_info: company.payment_info || '',
          custom_fields: company.custom_fields || {},
          linked_customer_ids: linkedIds,
          primary_customer_id: primaryId
      });
      setEditId(company.id);
      setIsEditMode(true);
      setIsModalOpen(true);
  };

  const handleDelete = (id: number) => {
      setConfirmDeleteCompanyId(id);
  };

  const confirmDeleteCompany = async () => {
      if (confirmDeleteCompanyId === null) return;
      try {
          await api.deleteCompany(confirmDeleteCompanyId);
          toast.success("删除成功");
          loadData();
      } catch (err: any) {
          toast.error(err.message || "删除失败");
          throw err;
      }
  };

  // 打开详情弹窗 - Requirements: 6.2
  const openDetails = async (company: Company) => {
      setSelectedCompany(company);
      setIsDetailOpen(true);
      setTerminalCustomerStats(null);
      // 如果是客户类型，加载关联的终端客户列表 - Requirements: 5.1
      if (company.type_code === 'CUSTOMER') {
        await loadLinkedTerminalCustomers(company.id);
      }
      // 如果是终端客户，加载业务统计 - Requirements: 7.1 - 7.4
      if (company.type_code === 'TERMINAL_CUSTOMER') {
        await loadTerminalCustomerStats(company.id);
      }
  };
  
  // 加载客户关联的终端客户列表 - Requirements: 5.1
  const loadLinkedTerminalCustomers = async (customerId: number) => {
    setLinkedTerminalLoading(true);
    try {
      const list = await api.getTerminalCustomers(customerId);
      setLinkedTerminalCustomers(list);
    } catch (e: any) {
      setLinkedTerminalCustomers([]);
      toast.error(e?.message || '加载关联终端客户失败');
    } finally {
      setLinkedTerminalLoading(false);
    }
  };
  
  // 加载所有终端客户（用于关联选择器）- Requirements: 5.3
  const loadAllTerminalCustomers = async () => {
    setAllTerminalLoading(true);
    try {
      const list = await api.getAllTerminalCustomers();
      setAllTerminalCustomers(list);
    } catch (e: any) {
      setAllTerminalCustomers([]);
      toast.error(e?.message || '加载终端客户列表失败');
    } finally {
      setAllTerminalLoading(false);
    }
  };

  // 加载终端客户业务统计 - Requirements: 7.1 - 7.4
  const loadTerminalCustomerStats = async (terminalCustomerId: number) => {
    setTerminalCustomerStatsLoading(true);
    try {
      const stats = await api.getTerminalCustomerStats(terminalCustomerId);
      setTerminalCustomerStats(stats);
    } catch (e: any) {
      setTerminalCustomerStats(null);
      toast.error(e?.message || '加载终端客户统计失败');
    } finally {
      setTerminalCustomerStatsLoading(false);
    }
  };
  
  // 打开关联终端客户选择器 - Requirements: 5.3
  const openLinkSelector = async () => {
    setLinkSelectorOpen(true);
    await loadAllTerminalCustomers();
  };
  
  // 关联终端客户 - Requirements: 5.3
  const handleLinkTerminalCustomer = async (terminalCustomerId: number) => {
    if (!selectedCompany) return;
    try {
      await api.linkTerminalCustomer(selectedCompany.id, terminalCustomerId);
      toast.success('关联成功');
      setLinkSelectorOpen(false);
      await loadLinkedTerminalCustomers(selectedCompany.id);
    } catch (e: any) {
      toast.error(e?.message || '关联失败');
    }
  };
  
  // 解除终端客户关联 - Requirements: 5.4
  const handleUnlinkTerminalCustomer = async (terminalCustomerId: number) => {
    if (!selectedCompany) return;
    setConfirmUnlinkTerminalCustomerId(terminalCustomerId);
  };

  const confirmUnlinkTerminalCustomer = async () => {
    if (!selectedCompany || confirmUnlinkTerminalCustomerId === null) return;
    try {
      await api.unlinkTerminalCustomer(selectedCompany.id, confirmUnlinkTerminalCustomerId);
      toast.success('已解除关联');
      await loadLinkedTerminalCustomers(selectedCompany.id);
    } catch (e: any) {
      toast.error(e?.message || '解除关联失败');
      throw e;
    }
  };

  // 客户详情中查看终端客户详情 - Requirements: 5.2
  const openLinkedTerminalCustomerDetails = async (terminalCustomerId: number) => {
    const tcCompany = companies.find(c => c.id === terminalCustomerId);
    if (!tcCompany) {
      toast.error('未找到终端客户详情，请刷新后重试');
      return;
    }
    await openDetails(tcCompany);
  };

  const loadTerminalCustomers = async (companyId: number) => {
    setTerminalCustomersLoading(true);
    try {
      const list = await api.getTerminalCustomers(companyId);
      setTerminalCustomers(list);
    } catch (e: any) {
      setTerminalCustomers([]);
      toast.error(e?.message || '加载终端客户失败');
    } finally {
      setTerminalCustomersLoading(false);
    }
  };

  const openTerminalManager = async (company: Company) => {
    setSelectedCompany(company);
    setTerminalModalOpen(true);
    setTerminalEditId(null);
    setTerminalForm({ name: '', contact_name: '', contact_phone: '', address: '', notes: '' });
    await loadTerminalCustomers(company.id);
  };

  const openTerminalEdit = (tc: TerminalCustomer) => {
    setTerminalEditId(tc.id);
    setTerminalForm({
      name: tc.name || '',
      contact_name: tc.contact_name || '',
      contact_phone: tc.contact_phone || '',
      address: tc.address || '',
      notes: tc.notes || '',
    });
  };

  const submitTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCompany) return;
    if (!terminalForm.name.trim()) {
      toast.error('终端客户名称必填');
      return;
    }
    try {
      if (terminalEditId) {
        await api.updateTerminalCustomer(selectedCompany.id, terminalEditId, {
          name: terminalForm.name,
          contact_name: terminalForm.contact_name || undefined,
          contact_phone: terminalForm.contact_phone || undefined,
          address: terminalForm.address || undefined,
          notes: terminalForm.notes || undefined,
        });
        toast.success('终端客户已更新');
      } else {
        await api.createTerminalCustomer(selectedCompany.id, {
          name: terminalForm.name,
          contact_name: terminalForm.contact_name || undefined,
          contact_phone: terminalForm.contact_phone || undefined,
          address: terminalForm.address || undefined,
          notes: terminalForm.notes || undefined,
        });
        toast.success('终端客户已创建');
      }
      setTerminalEditId(null);
      setTerminalForm({ name: '', contact_name: '', contact_phone: '', address: '', notes: '' });
      await loadTerminalCustomers(selectedCompany.id);
      // 终端客户就是“终端客户”页里的医院，刷新合作伙伴列表
      loadData();
    } catch (err: any) {
      toast.error(err?.message || '保存终端客户失败');
    }
  };

  const deleteTerminal = async (tc: TerminalCustomer) => {
    if (!selectedCompany) return;
    setConfirmDeleteTerminal(tc);
  };

  const confirmDeleteTerminalCustomer = async () => {
    if (!selectedCompany || !confirmDeleteTerminal) return;
    try {
      const result = await api.deleteTerminalCustomer(selectedCompany.id, confirmDeleteTerminal.id);
      toast.success(result?.deleted === false ? '已解除与本客户的关联（该终端客户仍关联其他客户）' : '删除成功');
      await loadTerminalCustomers(selectedCompany.id);
      loadData();
    } catch (e: any) {
      toast.error(e?.message || '删除失败');
      throw e;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // 终端客户类型验证 - Requirements: 2.1, 2.2
    if (formData.type_code === 'TERMINAL_CUSTOMER') {
      if (formData.linked_customer_ids.length === 0) {
        toast.error('请至少选择一个关联客户');
        return;
      }
    }
    
    try {
        if (isEditMode && editId) {
             await api.updateCompany(editId, formData);
             toast.success("更新成功");
        } else {
             await api.createCompany(formData);
             toast.success("创建成功");
        }
        setIsModalOpen(false);
        loadData();
    } catch (err: any) {
        toast.error(err?.message || "保存失败");
    }
  };

  // Client-side search for companies (usually list is small enough < 100)
  // 应用动态列排序和筛选后的数据 - Requirements: 3.2, 4.5
  const processedCompanies = useMemo(() => {
    // 先按 Tab 过滤（合作伙伴 vs 终端客户）
    let result = activeTab === 'TERMINAL_CUSTOMER'
      ? companies.filter(c => c.type_code === 'TERMINAL_CUSTOMER')
      : companies.filter(c => c.type_code !== 'TERMINAL_CUSTOMER');

    // 基础搜索：名称 / 联系人 / 电话 / 地址（终端客户强调地址搜索）
    const term = searchTerm.trim().toLowerCase();
    if (term) {
      result = result.filter(c => {
        const haystack = [
          c.name,
          c.contact_name,
          c.contact_phone,
          c.address
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(term);
      });
    }
    
    // 应用动态筛选
    result = filterData(result, dynamicFilterValues);
    
    // 应用动态排序
    result = sortData(result, dynamicSort);
    
    return result;
  }, [companies, activeTab, searchTerm, dynamicFilterValues, dynamicSort, filterData, sortData]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">partner management</div>
          <h1 className="ew-page-title">合作伙伴</h1>
          <p className="ew-page-subtitle">
            {activeTab === 'TERMINAL_CUSTOMER'
              ? '独立维护终端客户资料，并与客户保持关联约束。'
              : '管理供应商、客户及物流服务商信息。'}
          </p>

          <div className="mt-3 inline-flex rounded-lg border p-1" style={{ background: 'var(--ew-surface-low)', borderColor: 'var(--ew-outline-soft)' }}>
            <button type="button" onClick={() => setActiveTab('PARTNER')} className={activeTab === 'PARTNER' ? 'ew-btn-primary px-4 py-2' : 'ew-btn-outline px-4 py-2'}>
              合作伙伴
            </button>
            <button type="button" onClick={() => setActiveTab('TERMINAL_CUSTOMER')} className={activeTab === 'TERMINAL_CUSTOMER' ? 'ew-btn-primary px-4 py-2' : 'ew-btn-outline px-4 py-2'}>
              终端客户
            </button>
          </div>
        </div>
        <Can perm="partner.edit">
          <button onClick={openCreate} className="ew-btn-primary">
            <Plus size={18} />
            {activeTab === 'TERMINAL_CUSTOMER' ? '新增终端客户' : '新增伙伴'}
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="flex items-center justify-between gap-4 border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
            <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ew-text-muted)' }} />
                <input
                    type="text"
                    placeholder={activeTab === 'TERMINAL_CUSTOMER' ? '搜索名称、联系人、地址...' : '搜索公司名称、联系人、电话...'}
                    className="ew-input pl-10"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
            {filters.length > 0 && (
              <button
                onClick={() => setShowFilterPanel(!showFilterPanel)}
                className={showFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k]) ? 'ew-btn-secondary px-4 py-2' : 'ew-btn-outline px-4 py-2'}
              >
                <Filter size={16} />
                <span>筛选</span>
                {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                  <span className="ew-pill ew-pill-info">{Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}</span>
                )}
              </button>
            )}
        </div>
        
        {/* 动态筛选面板 - Requirements: 4.2, 4.3, 4.4 */}
        {showFilterPanel && filters.length > 0 && (
          <div className="px-4 pb-4 border-b" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            <DynamicFilterPanel
              filters={filters}
              values={dynamicFilterValues}
              onChange={handleDynamicFilterChange}
              onClear={handleClearDynamicFilters}
            />
          </div>
        )}

        {/* 表格容器 - 支持水平滚动 Requirements: 6.2 */}
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm text-left">
	          <thead className="bg-[var(--ew-surface-low)] text-[var(--ew-text-muted)] font-medium border-b border-[var(--ew-outline-soft)]">
	            <tr>
	              <th className="px-6 py-4">公司名称</th>
	              <th className="px-6 py-4">类型</th>
	              <th className="px-6 py-4">联系人</th>
	              <th className="px-6 py-4">地址</th>
	              <th className="px-6 py-4">信用代码</th>
	              {/* 动态列表头 - Requirements: 1.2, 1.4, 3.2 */}
	              {columns.map(column => (
                <DynamicColumnHeader
                  key={column.key}
                  column={column}
                  sortState={dynamicSort}
                  onSort={handleDynamicSort}
                />
              ))}
              <th className="px-6 py-4 text-right">操作</th>
            </tr>
          </thead>
	          <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
	            {isLoading ? (
	               <tr><td colSpan={6 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载数据中...</td></tr>
	            ) : processedCompanies.length === 0 ? (
	               <tr>
                    <td colSpan={6 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">
                      {activeTab === 'TERMINAL_CUSTOMER' ? '未找到匹配的终端客户。' : '未找到匹配的合作伙伴。'}
                    </td>
                  </tr>
	            ) : (
	              processedCompanies.map((company) => (
                <tr key={company.id}>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-[var(--ew-surface-container)] flex items-center justify-center text-[var(--ew-text-muted)]">
                            <Building2 size={16} />
                        </div>
                        <div className="flex flex-col">
                          <span className="font-medium text-[var(--ew-text-primary)]">{company.name}</span>
                          {/* 终端客户显示关联客户信息 - Requirements: 1.2 */}
                          {company.type_code === 'TERMINAL_CUSTOMER' && company.linked_customers && company.linked_customers.length > 0 && (
                            <span className="text-xs text-[var(--ew-text-muted)]">
                              关联: {company.linked_customers.map(c => c.customer_name).join(', ')}
                            </span>
                          )}
                        </div>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)]">
                      {renderCompanyTypeLabel(company)}
                    </span>
                  </td>
	                  <td className="px-6 py-4">
	                    <div className="flex flex-col">
	                        <span className="text-[var(--ew-text-primary)]">{company.contact_name}</span>
	                        {company.contact_phone && (
	                             <span className="text-xs text-[var(--ew-text-muted)] flex items-center gap-1">
	                                <Phone size={10} /> {company.contact_phone}
	                             </span>
	                        )}
	                    </div>
	                  </td>
	                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
	                    <span className="max-w-[240px] truncate block">{company.address || '-'}</span>
	                  </td>
	                  <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{company.unified_social_credit_code || '-'}</td>
                  {/* 动态列单元格 - Requirements: 1.2, 2.1 */}
                  {columns.map(column => (
                    <td key={column.key} className="px-4 py-4">
                      <DynamicColumnRenderer
                        column={column}
                        value={company.custom_fields?.[column.key]}
                        enumItems={column.options_code ? enums[column.options_code] : undefined}
                        maxWidth={column.width}
                      />
                    </td>
                  ))}
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                        <button onClick={() => openDetails(company)} className="p-1 text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)] rounded" title="查看详情">
                            <Eye size={16} />
                        </button>
                        <button onClick={() => openEdit(company)} className="p-1 text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] rounded" title="编辑">
                            <Edit size={16} />
                        </button>
                        <button onClick={() => handleDelete(company.id)} className="p-1 text-[var(--ew-error)] hover:bg-[var(--ew-error-tint)] rounded" title="删除">
                            <Trash2 size={16} />
                        </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={
          isEditMode
            ? (formData.type_code === 'TERMINAL_CUSTOMER' ? '编辑终端客户' : '编辑伙伴')
            : (activeTab === 'TERMINAL_CUSTOMER' ? '新增终端客户' : '新增伙伴')
        }
      >
        <form id="companyForm" onSubmit={handleSubmit} className="space-y-4">
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">公司名称</label>
                <input 
                    required
                    type="text" 
                    value={formData.name}
                    onChange={e => setFormData({...formData, name: e.target.value})}
                    className="ew-input"
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">伙伴类型</label>
                <EnumSelect 
                    typeCode="COMPANY_TYPE"
                    value={formData.type_code}
                    onChange={(val) => setFormData({...formData, type_code: val, linked_customer_ids: [], primary_customer_id: 0})}
                    required
                    disabled={activeTab === 'TERMINAL_CUSTOMER'}
                    placeholder="选择伙伴类型..."
                    className="ew-input"
                />
            </div>
            
            {/* 终端客户关联客户选择器 - Requirements: 1.4, 2.1 */}
            {formData.type_code === 'TERMINAL_CUSTOMER' && (
              <CustomerLinkSelector
                selectedIds={formData.linked_customer_ids}
                primaryId={formData.primary_customer_id}
                onChange={(ids, primaryId) => setFormData({
                  ...formData,
                  linked_customer_ids: ids,
                  primary_customer_id: primaryId
                })}
              />
            )}
            
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">统一社会信用代码</label>
                <input 
                    type="text" 
                    value={formData.unified_social_credit_code}
                    onChange={e => setFormData({...formData, unified_social_credit_code: e.target.value})}
                    className="ew-input"
                />
            </div>
            <div className="grid grid-cols-2 gap-4">
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">联系人</label>
                    <input 
                        type="text" 
                        value={formData.contact_name}
                        onChange={e => setFormData({...formData, contact_name: e.target.value})}
                        className="ew-input"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">联系电话</label>
                    <input 
                        type="text" 
                        value={formData.contact_phone}
                        onChange={e => setFormData({...formData, contact_phone: e.target.value})}
                        className="ew-input"
                    />
                </div>
            </div>

            {/* 终端客户地址 - Requirements: 1.2 */}
            {formData.type_code === 'TERMINAL_CUSTOMER' && (
              <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">地址</label>
                <input
                  type="text"
                  value={formData.address}
                  onChange={e => setFormData({ ...formData, address: e.target.value })}
                  className="ew-input"
                  placeholder="例如：XX市XX区XX路..."
                />
              </div>
            )}
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">开票信息 (Invoice Info)</label>
                <textarea 
                    rows={2}
                    value={formData.invoice_info}
                    onChange={e => setFormData({...formData, invoice_info: e.target.value})}
                    className="ew-input"
                    placeholder="税号、地址、电话、开户行及账号..."
                />
            </div>
             <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">付款信息 (Payment Info)</label>
                <textarea 
                    rows={2}
                    value={formData.payment_info}
                    onChange={e => setFormData({...formData, payment_info: e.target.value})}
                    className="ew-input"
                    placeholder="收款账号、户名..."
                />
            </div>

            <div>
              <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">备注</label>
              <textarea
                rows={2}
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                className="ew-input"
                placeholder="补充说明..."
              />
            </div>
            
            {/* Dynamic Fields */}
            <DynamicFieldRenderer 
                entityType="COMPANY"
                values={formData.custom_fields}
                onChange={(key, val) => setFormData(prev => ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}))}
                location={formData.id ? 'FORM_EDIT' : 'FORM_CREATE'}
                record={formData}
            />
        </form>
        <div className="mt-6 flex justify-end gap-3">
             <button type="button" onClick={() => setIsModalOpen(false)} className="ew-btn-outline">取消</button>
             <button type="submit" form="companyForm" className="ew-btn-primary">保存</button>
        </div>
      </Modal>

      {/* 详情弹窗 - Requirements: 6.2, 6.6, 6.7, 6.8 */}
      <Modal isOpen={isDetailOpen} onClose={() => setIsDetailOpen(false)} title="合作伙伴详情">
        {selectedCompany && (
          <div className="space-y-6">
            {/* 基本信息区块 */}
            <div className="ew-card" style={{ background: 'var(--ew-surface-low)' }}>
              <div className="flex justify-between items-start mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-[var(--ew-secondary-tint)] flex items-center justify-center text-[var(--ew-secondary)]">
                    <Building2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-bold text-lg text-[var(--ew-text-primary)]">{selectedCompany.name}</h3>
                    <span className="ew-pill ew-pill-info mt-1">
                      {renderCompanyTypeLabel(selectedCompany)}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() => { setIsDetailOpen(false); openEdit(selectedCompany); }}
                  className="ew-btn-outline ew-btn-icon-sm"
                  title="编辑"
                >
                  <Edit size={16} />
                </button>
              </div>
              
              {/* 基础字段信息 */}
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">联系人</span>
                  <span className="text-[var(--ew-text-secondary)] font-medium">{selectedCompany.contact_name || '-'}</span>
                </div>
                <div>
                  <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">联系电话</span>
                  <span className="text-[var(--ew-text-secondary)] font-medium flex items-center gap-1">
                    {selectedCompany.contact_phone ? (
                      <>
                        <Phone size={12} className="text-[var(--ew-text-muted)]" />
                        {selectedCompany.contact_phone}
                      </>
                    ) : '-'}
                  </span>
                </div>
	                <div className="col-span-2">
	                  <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">统一社会信用代码</span>
	                  <span className="text-[var(--ew-text-secondary)] font-medium font-mono">{selectedCompany.unified_social_credit_code || '-'}</span>
	                </div>
	                {selectedCompany.address && (
	                  <div className="col-span-2">
	                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">地址</span>
	                    <span className="text-[var(--ew-text-secondary)] font-medium whitespace-pre-wrap">{selectedCompany.address}</span>
	                  </div>
	                )}
	                {selectedCompany.notes && (
	                  <div className="col-span-2">
	                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">备注</span>
	                    <span className="text-[var(--ew-text-secondary)] font-medium whitespace-pre-wrap">{selectedCompany.notes}</span>
	                  </div>
	                )}
	                {selectedCompany.invoice_info && (
	                  <div className="col-span-2">
	                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">开票信息</span>
	                    <span className="text-[var(--ew-text-secondary)] font-medium whitespace-pre-wrap">{selectedCompany.invoice_info}</span>
	                  </div>
	                )}
                {selectedCompany.payment_info && (
                  <div className="col-span-2">
                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">付款信息</span>
                    <span className="text-[var(--ew-text-secondary)] font-medium whitespace-pre-wrap">{selectedCompany.payment_info}</span>
                  </div>
                )}
              </div>
              
              {/* 基本信息区块自定义字段 - Requirements: 6.6 */}
              <DetailCustomFields 
                entityType="COMPANY"
                record={selectedCompany}
                location="DETAIL_BASIC"
                className="mt-4"
              />
            </div>

            {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
            <ExtendedInfoSection
              entityType="COMPANY"
              record={selectedCompany}
            />

            {/* 终端客户业务统计 - Requirements: 7.1 - 7.4 */}
            {selectedCompany.type_code === 'TERMINAL_CUSTOMER' && (
              <div className="ew-card" style={{ background: 'var(--ew-surface)' }}>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h4 className="text-sm font-bold text-[var(--ew-text-primary)]">业务统计</h4>
                    <p className="text-xs text-[var(--ew-text-muted)] mt-1">用于快速判断终端客户业务活跃度。</p>
                  </div>
                </div>

                {terminalCustomerStatsLoading ? (
                  <div className="text-sm text-[var(--ew-text-muted)] py-4 text-center">加载统计中...</div>
                ) : !terminalCustomerStats ? (
                  <div className="text-sm text-[var(--ew-text-muted)] py-4 text-center">暂无统计数据</div>
                ) : (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">销售合同</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.sales_contracts.count} 单
                      </div>
                      <div className="text-xs text-[var(--ew-text-muted)] mt-0.5">
                        合计金额：{terminalCustomerStats.sales_contracts.amount}
                      </div>
                    </div>
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">维修工单</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.repair_tickets.count} 单
                      </div>
                    </div>
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">退货单</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.return_orders.count} 单
                      </div>
                    </div>
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">借出单</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.loan_orders.count} 单
                      </div>
                    </div>
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">改进建议</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.improvement_suggestions.count} 条
                      </div>
                    </div>
                    <div className="ew-card p-3" style={{ background: 'var(--ew-surface-low)' }}>
                      <div className="text-xs text-[var(--ew-text-muted)]">库存(终端客户维度)</div>
                      <div className="mt-1 font-semibold text-[var(--ew-text-primary)]">
                        {terminalCustomerStats.inventory.total_quantity}
                      </div>
                      <div className="text-xs text-[var(--ew-text-muted)] mt-0.5">
                        覆盖型号：{terminalCustomerStats.inventory.product_models}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 关联终端客户列表（仅客户）- Requirements: 5.1, 5.3, 5.4 */}
            {selectedCompany.type_code === 'CUSTOMER' && (
              <div className="ew-card" style={{ background: 'var(--ew-surface)' }}>
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h4 className="text-sm font-bold text-[var(--ew-text-primary)]">关联终端客户</h4>
                    <p className="text-xs text-[var(--ew-text-muted)] mt-1">该客户关联的终端客户，可在合同/出库/售后单据中选择。</p>
                  </div>
                  <button
                    type="button"
                    onClick={openLinkSelector}
                    className="ew-btn-primary ew-btn-sm"
                  >
                    <Plus size={14} />
                    关联终端客户
                  </button>
                </div>
                
                {/* 关联终端客户列表 - Requirements: 5.1 */}
                {linkedTerminalLoading ? (
                  <div className="text-sm text-[var(--ew-text-muted)] py-4 text-center">加载中...</div>
                ) : linkedTerminalCustomers.length === 0 ? (
                  <div className="text-sm text-[var(--ew-text-muted)] py-4 text-center border border-dashed border-[var(--ew-outline-soft)] rounded-lg">
                    暂无关联终端客户，点击上方按钮添加关联
                  </div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
	                    {linkedTerminalCustomers.map(tc => (
	                      <div key={tc.id} className="flex items-center justify-between p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg">
	                        <div className="flex-1 min-w-0">
	                          <div className="flex items-center gap-2">
	                            <span className="text-sm font-medium text-[var(--ew-text-primary)] truncate">{tc.name}</span>
	                            {tc.is_primary && (
	                              <span className="px-1.5 py-0.5 text-xs bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] rounded">主关联</span>
	                            )}
	                          </div>
	                          <div className="text-xs text-[var(--ew-text-muted)] mt-0.5">
	                            {tc.contact_name || '-'} / {tc.contact_phone || '-'}
	                            {tc.address && <span className="ml-2">{tc.address}</span>}
	                          </div>
	                        </div>
	                        <div className="ml-2 flex items-center gap-2">
	                          <button
	                            type="button"
	                            onClick={() => openLinkedTerminalCustomerDetails(tc.id)}
	                            className="ew-btn-outline ew-btn-sm"
	                            title="查看终端客户详情"
	                          >
	                            查看
	                          </button>
	                          <button
	                            type="button"
	                            onClick={() => handleUnlinkTerminalCustomer(tc.id)}
	                            className="ew-btn-danger ew-btn-sm"
	                            title="解除关联"
	                          >
	                            解除关联
	                          </button>
	                        </div>
	                      </div>
	                    ))}
	                  </div>
	                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 终端客户维护弹窗 */}
      <Modal
        isOpen={terminalModalOpen}
        onClose={() => {
          setTerminalModalOpen(false);
          setTerminalEditId(null);
          setTerminalForm({ name: '', contact_name: '', contact_phone: '', address: '', notes: '' });
        }}
        title={selectedCompany ? `终端客户维护 - ${selectedCompany.name}` : '终端客户维护'}
      >
        {!selectedCompany ? (
          <div className="text-sm text-[var(--ew-text-muted)]">请先选择客户</div>
        ) : (
          <div className="space-y-4">
            <form onSubmit={submitTerminal} className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">终端客户名称</label>
                <input
                  value={terminalForm.name}
                  onChange={e => setTerminalForm({ ...terminalForm, name: e.target.value })}
                  className="ew-input"
                  placeholder="例如：XX医院 / XX工厂 / XX门店"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">联系人</label>
                  <input
                    value={terminalForm.contact_name}
                    onChange={e => setTerminalForm({ ...terminalForm, contact_name: e.target.value })}
                    className="ew-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">联系电话</label>
                  <input
                    value={terminalForm.contact_phone}
                    onChange={e => setTerminalForm({ ...terminalForm, contact_phone: e.target.value })}
                    className="ew-input"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">地址</label>
                <input
                  value={terminalForm.address}
                  onChange={e => setTerminalForm({ ...terminalForm, address: e.target.value })}
                  className="ew-input"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">备注</label>
                <textarea
                  rows={2}
                  value={terminalForm.notes}
                  onChange={e => setTerminalForm({ ...terminalForm, notes: e.target.value })}
                  className="ew-input"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                {terminalEditId && (
                  <button
                    type="button"
                    onClick={() => {
                      setTerminalEditId(null);
                      setTerminalForm({ name: '', contact_name: '', contact_phone: '', address: '', notes: '' });
                    }}
                    className="px-3 py-2 bg-[var(--ew-surface-container)] text-[var(--ew-text-secondary)] rounded-lg text-sm"
                  >
                    取消编辑
                  </button>
                )}
                <button type="submit" className="px-3 py-2 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg text-sm hover:brightness-110">
                  {terminalEditId ? '保存修改' : '新增终端客户'}
                </button>
              </div>
            </form>

            <div className="border-t border-[var(--ew-outline-soft)] pt-4">
              <div className="text-sm font-bold text-[var(--ew-text-primary)] mb-2">终端客户列表</div>
              {terminalCustomersLoading ? (
                <div className="text-sm text-[var(--ew-text-muted)]">加载中...</div>
              ) : terminalCustomers.length === 0 ? (
                <div className="text-sm text-[var(--ew-text-muted)]">暂无终端客户</div>
              ) : (
                <div className="space-y-2">
                  {terminalCustomers.map(tc => (
                    <div key={tc.id} className="flex items-center justify-between p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg">
                      <div>
                        <div className="text-sm font-medium text-[var(--ew-text-primary)]">{tc.name}</div>
                        <div className="text-xs text-[var(--ew-text-muted)]">{(tc.contact_name || '-') + ' / ' + (tc.contact_phone || '-')}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openTerminalEdit(tc)}
                          className="px-2 py-1 text-xs bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded hover:bg-[var(--ew-surface-low)]"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteTerminal(tc)}
                          className="px-2 py-1 text-xs bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded hover:bg-[var(--ew-surface-low)] text-[var(--ew-error)]"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
      
      {/* 关联终端客户选择器弹窗 - Requirements: 5.3 */}
      <Modal
        isOpen={linkSelectorOpen}
        onClose={() => setLinkSelectorOpen(false)}
        title="关联终端客户"
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--ew-text-secondary)]">
            选择要关联到 <span className="font-medium text-[var(--ew-text-primary)]">{selectedCompany?.name}</span> 的终端客户：
          </p>
          
          {allTerminalLoading ? (
            <div className="text-sm text-[var(--ew-text-muted)] py-8 text-center">加载终端客户列表中...</div>
          ) : allTerminalCustomers.length === 0 ? (
            <div className="text-sm text-[var(--ew-text-muted)] py-8 text-center border border-dashed border-[var(--ew-outline-soft)] rounded-lg">
              暂无可关联的终端客户，请先在合作伙伴模块中创建终端客户
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {allTerminalCustomers
                .filter(tc => !linkedTerminalCustomers.some(ltc => ltc.id === tc.id))
                .map(tc => (
                  <div 
                    key={tc.id} 
                    className="flex items-center justify-between p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg hover:bg-[var(--ew-surface-low)] cursor-pointer transition-colors"
                    onClick={() => handleLinkTerminalCustomer(tc.id)}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-[var(--ew-text-primary)] truncate">{tc.name}</div>
                      <div className="text-xs text-[var(--ew-text-muted)]">
                        {tc.contact_name || '-'} / {tc.contact_phone || '-'}
                        {tc.address && <span className="ml-2">{tc.address}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ml-2 px-3 py-1.5 text-xs bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded hover:brightness-110"
                    >
                      关联
                    </button>
                  </div>
                ))}
              {allTerminalCustomers.filter(tc => !linkedTerminalCustomers.some(ltc => ltc.id === tc.id)).length === 0 && (
                <div className="text-sm text-[var(--ew-text-muted)] py-4 text-center">
                  所有终端客户都已关联到此客户
                </div>
              )}
            </div>
          )}
          
          <div className="flex justify-end pt-2 border-t border-[var(--ew-outline-soft)]">
            <button
              type="button"
              onClick={() => setLinkSelectorOpen(false)}
              className="px-4 py-2 text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)] rounded-lg font-medium text-sm"
            >
              关闭
            </button>
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmDeleteCompanyId !== null}
        onClose={() => setConfirmDeleteCompanyId(null)}
        onConfirm={confirmDeleteCompany}
        title="删除合作伙伴"
        message="删除后将无法恢复，确定继续吗？"
        confirmText="确认删除"
        isDestructive
      />
      <ConfirmDialog
        isOpen={confirmUnlinkTerminalCustomerId !== null}
        onClose={() => setConfirmUnlinkTerminalCustomerId(null)}
        onConfirm={confirmUnlinkTerminalCustomer}
        title="解除终端客户关联"
        message="解除后该终端客户将不再关联到当前客户，确定继续吗？"
        confirmText="确认解除"
        isDestructive
      />
      <ConfirmDialog
        isOpen={confirmDeleteTerminal !== null}
        onClose={() => setConfirmDeleteTerminal(null)}
        onConfirm={confirmDeleteTerminalCustomer}
        title="删除终端客户"
        message={confirmDeleteTerminal ? `确定从本客户移除终端客户“${confirmDeleteTerminal.name}”吗？若它还关联其他客户，只解除与本客户的关联；否则删除该终端客户。` : '确定删除该终端客户吗？'}
        confirmText="确认删除"
        isDestructive
      />
    </div>
  );
};
