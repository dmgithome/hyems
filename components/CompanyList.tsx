
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { api } from '../services/api';
import { Company, SortState, EnumItem, EntityType } from '../types';
import { Building2, Phone, Search, Plus, Edit, Trash2, Filter, Eye } from 'lucide-react';
import { Modal } from './Modal';
import { EnumSelect } from './EnumSelect';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { toast } from 'sonner';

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
      className={`p-4 bg-slate-50 rounded-lg border border-slate-200 ${hasContent === null ? 'opacity-0' : ''}`}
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

export const CompanyList: React.FC = () => {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  
  // 详情弹窗状态 - Requirements: 6.2
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedCompany, setSelectedCompany] = useState<Company | null>(null);
  
  // Form State
  const [formData, setFormData] = useState({
    name: '',
    type_code: '',
    contact_name: '',
    contact_phone: '',
    unified_social_credit_code: '',
    invoice_info: '',
    payment_info: '',
    custom_fields: {} as Record<string, any>
  });

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, formatValue, sortData, filterData } = useDynamicColumns({ entityType: 'COMPANY' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [enums, setEnums] = useState<Record<string, EnumItem[]>>({});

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
      setFormData({ name: '', type_code: '', contact_name: '', contact_phone: '', unified_social_credit_code: '', invoice_info: '', payment_info: '', custom_fields: {} });
      setIsEditMode(false);
      setIsModalOpen(true);
  };

  const openEdit = (company: Company) => {
      // 直接使用 type_code 字段，不再依赖 company_type_name 反推
      setFormData({
          name: company.name,
          type_code: company.type_code || '',
          contact_name: company.contact_name || '',
          contact_phone: company.contact_phone || '',
          unified_social_credit_code: company.unified_social_credit_code || '',
          invoice_info: company.invoice_info || '',
          payment_info: company.payment_info || '',
          custom_fields: company.custom_fields || {}
      });
      setEditId(company.id);
      setIsEditMode(true);
      setIsModalOpen(true);
  };

  const handleDelete = async (id: number) => {
      if(window.confirm("确定删除该合作伙伴吗?")) {
          try {
              await api.deleteCompany(id);
              toast.success("删除成功");
              loadData();
          } catch (err: any) {
              toast.error(err.message || "删除失败");
          }
      }
  };

  // 打开详情弹窗 - Requirements: 6.2
  const openDetails = (company: Company) => {
      setSelectedCompany(company);
      setIsDetailOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
    } catch (err) {
        toast.error("保存失败");
    }
  };

  // Client-side search for companies (usually list is small enough < 100)
  // 应用动态列排序和筛选后的数据 - Requirements: 3.2, 4.5
  const processedCompanies = useMemo(() => {
    // 先应用基础搜索
    let result = companies.filter(c => 
      c.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
      c.contact_name?.toLowerCase().includes(searchTerm.toLowerCase())
    );
    
    // 应用动态筛选
    result = filterData(result, dynamicFilterValues);
    
    // 应用动态排序
    result = sortData(result, dynamicSort);
    
    return result;
  }, [companies, searchTerm, dynamicFilterValues, dynamicSort, filterData, sortData]);

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">合作伙伴</h1>
          <p className="text-slate-500">管理供应商、客户及物流服务商信息。</p>
        </div>
        <button 
            onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors shadow-sm"
        >
            <Plus size={18} />
            新增伙伴
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center gap-4 justify-between">
            <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <input 
                    type="text" 
                    placeholder="搜索公司名称、联系人..." 
                    className="w-full pl-10 pr-4 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
            {/* 动态筛选按钮 - Requirements: 4.2 */}
            {filters.length > 0 && (
              <button
                onClick={() => setShowFilterPanel(!showFilterPanel)}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg border transition-colors ${
                  showFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k])
                    ? 'bg-blue-50 border-blue-300 text-blue-700'
                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Filter size={16} />
                <span>筛选</span>
                {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                  <span className="bg-blue-500 text-white text-xs px-1.5 py-0.5 rounded-full">
                    {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}
                  </span>
                )}
              </button>
            )}
        </div>
        
        {/* 动态筛选面板 - Requirements: 4.2, 4.3, 4.4 */}
        {showFilterPanel && filters.length > 0 && (
          <div className="px-4 pb-4 border-b border-slate-200">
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
          <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
            <tr>
              <th className="px-6 py-4">公司名称</th>
              <th className="px-6 py-4">类型</th>
              <th className="px-6 py-4">联系人</th>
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
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
               <tr><td colSpan={5 + columns.length} className="px-6 py-8 text-center text-slate-400">加载数据中...</td></tr>
            ) : processedCompanies.length === 0 ? (
               <tr><td colSpan={5 + columns.length} className="px-6 py-8 text-center text-slate-400">未找到匹配的合作伙伴。</td></tr>
            ) : (
              processedCompanies.map((company) => (
                <tr key={company.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500">
                            <Building2 size={16} />
                        </div>
                        <span className="font-medium text-slate-900">{company.name}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700">
                      {company.company_type_name || 'N/A'}
                    </span>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                        <span className="text-slate-900">{company.contact_name}</span>
                        {company.contact_phone && (
                             <span className="text-xs text-slate-500 flex items-center gap-1">
                                <Phone size={10} /> {company.contact_phone}
                             </span>
                        )}
                    </div>
                  </td>
                  <td className="px-6 py-4 font-mono text-slate-600">{company.unified_social_credit_code || '-'}</td>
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
                        <button onClick={() => openDetails(company)} className="p-1 text-slate-600 hover:bg-slate-50 rounded" title="查看详情">
                            <Eye size={16} />
                        </button>
                        <button onClick={() => openEdit(company)} className="p-1 text-blue-600 hover:bg-blue-50 rounded" title="编辑">
                            <Edit size={16} />
                        </button>
                        <button onClick={() => handleDelete(company.id)} className="p-1 text-red-600 hover:bg-red-50 rounded" title="删除">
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

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={isEditMode ? "编辑伙伴" : "新增伙伴"}>
        <form id="companyForm" onSubmit={handleSubmit} className="space-y-4">
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">公司名称</label>
                <input 
                    required
                    type="text" 
                    value={formData.name}
                    onChange={e => setFormData({...formData, name: e.target.value})}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">伙伴类型</label>
                <EnumSelect 
                    typeCode="COMPANY_TYPE"
                    value={formData.type_code}
                    onChange={(val) => setFormData({...formData, type_code: val})}
                    required
                    placeholder="选择伙伴类型..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-slate-900"
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">统一社会信用代码</label>
                <input 
                    type="text" 
                    value={formData.unified_social_credit_code}
                    onChange={e => setFormData({...formData, unified_social_credit_code: e.target.value})}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                />
            </div>
            <div className="grid grid-cols-2 gap-4">
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">联系人</label>
                    <input 
                        type="text" 
                        value={formData.contact_name}
                        onChange={e => setFormData({...formData, contact_name: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">联系电话</label>
                    <input 
                        type="text" 
                        value={formData.contact_phone}
                        onChange={e => setFormData({...formData, contact_phone: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                    />
                </div>
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">开票信息 (Invoice Info)</label>
                <textarea 
                    rows={2}
                    value={formData.invoice_info}
                    onChange={e => setFormData({...formData, invoice_info: e.target.value})}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-white text-slate-900"
                    placeholder="税号、地址、电话、开户行及账号..."
                />
            </div>
             <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">付款信息 (Payment Info)</label>
                <textarea 
                    rows={2}
                    value={formData.payment_info}
                    onChange={e => setFormData({...formData, payment_info: e.target.value})}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-white text-slate-900"
                    placeholder="收款账号、户名..."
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
             <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm">取消</button>
             <button type="submit" form="companyForm" className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium text-sm hover:bg-blue-700">保存</button>
        </div>
      </Modal>

      {/* 详情弹窗 - Requirements: 6.2, 6.6, 6.7, 6.8 */}
      <Modal isOpen={isDetailOpen} onClose={() => setIsDetailOpen(false)} title="合作伙伴详情">
        {selectedCompany && (
          <div className="space-y-6">
            {/* 基本信息区块 */}
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200">
              <div className="flex justify-between items-start mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-blue-100 flex items-center justify-center text-blue-600">
                    <Building2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-bold text-lg text-slate-800">{selectedCompany.name}</h3>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700 mt-1">
                      {selectedCompany.company_type_name || 'N/A'}
                    </span>
                  </div>
                </div>
                <button 
                  onClick={() => { setIsDetailOpen(false); openEdit(selectedCompany); }}
                  className="p-2 text-blue-600 hover:bg-blue-100 rounded"
                  title="编辑"
                >
                  <Edit size={16} />
                </button>
              </div>
              
              {/* 基础字段信息 */}
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-slate-400 block text-xs uppercase tracking-wide">联系人</span>
                  <span className="text-slate-700 font-medium">{selectedCompany.contact_name || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block text-xs uppercase tracking-wide">联系电话</span>
                  <span className="text-slate-700 font-medium flex items-center gap-1">
                    {selectedCompany.contact_phone ? (
                      <>
                        <Phone size={12} className="text-slate-400" />
                        {selectedCompany.contact_phone}
                      </>
                    ) : '-'}
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-400 block text-xs uppercase tracking-wide">统一社会信用代码</span>
                  <span className="text-slate-700 font-medium font-mono">{selectedCompany.unified_social_credit_code || '-'}</span>
                </div>
                {selectedCompany.invoice_info && (
                  <div className="col-span-2">
                    <span className="text-slate-400 block text-xs uppercase tracking-wide">开票信息</span>
                    <span className="text-slate-700 font-medium whitespace-pre-wrap">{selectedCompany.invoice_info}</span>
                  </div>
                )}
                {selectedCompany.payment_info && (
                  <div className="col-span-2">
                    <span className="text-slate-400 block text-xs uppercase tracking-wide">付款信息</span>
                    <span className="text-slate-700 font-medium whitespace-pre-wrap">{selectedCompany.payment_info}</span>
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
          </div>
        )}
      </Modal>
    </div>
  );
};
