
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Can } from './Can';
import { api, generateCode } from '../services/api';
import { LoanOrder, Company, Device, EnumItem, SortState, EntityType, TerminalCustomer, LoanContract } from '../types';
import { getColorMap } from './colorUtils';
import { Search, Plus, Calendar, Clock, Undo2, Lock, X, Filter, FileText } from 'lucide-react';
import { Modal } from './Modal';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { ConfirmDialog } from './ConfirmDialog';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { toast } from 'sonner';

// 扩展信息区块组件 - Requirements: 6.7, 6.8
interface ExtendedInfoSectionProps {
  entityType: EntityType;
  record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
  // 使用 ref 来检测 DetailCustomFields 是否渲染了内容
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  
  // 检测子组件是否有内容
  useEffect(() => {
    // 延迟检测，等待子组件渲染完成
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const content = containerRef.current.querySelector('.grid');
        setHasContent(content !== null && content.children.length > 0);
      }
    }, 100);
    
    return () => clearTimeout(timer);
  }, [entityType, record]);
  
  // 如果确定没有内容，不渲染整个区块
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

export const LoanList: React.FC = () => {
  const [loans, setLoans] = useState<LoanOrder[]>([]);
  const [borrowers, setBorrowers] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [inventory, setInventory] = useState<Device[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  
  // 出借合同列表（仅生效中的合同）- Requirements: 5.1
  const [loanContracts, setLoanContracts] = useState<LoanContract[]>([]);

  // Enum dictionary for loan status
  const [loanStatusMap, setLoanStatusMap] = useState<Record<string, EnumItem>>({});
  const [enums, setEnums] = useState<Record<string, EnumItem[]>>({});

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, sortData, filterData } = useDynamicColumns({ entityType: 'LOAN' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showFilterPanel, setShowFilterPanel] = useState(false);

  // Detail Modal
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedLoan, setSelectedLoan] = useState<LoanOrder | null>(null);
  const [confirmReturnLoanId, setConfirmReturnLoanId] = useState<number | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
      loan_no: '',
      loanContractId: 0,  // 出借合同ID - Requirements: 5.1
      borrowerId: 0,
      terminalCustomerId: 0,
      duration: 7,
      selectedDeviceIds: [] as number[],
      purpose: '',
      custom_fields: {} as Record<string, any>
  });
  
  // Local search filter for the inventory selection modal
  const [deviceFilter, setDeviceFilter] = useState('');

  const loadData = () => {
    setIsLoading(true);
    Promise.all([
        api.getLoanOrders(), 
        api.getCompanies(),
        // Get all available devices (In Stock)
        // In a real huge app, we'd use a special search API for "available for loan", but filtered full list is fine for < 1000 items
        api.getDevices({ status: 'STOCK', limit: 1000 }),
        // 获取出借合同列表 - Requirements: 5.1
        api.getLoanContracts()
    ]).then(([loanList, comps, devRes, contracts]) => {
      setLoans(loanList);
      setBorrowers(comps.filter(c => c.type_code === 'CUSTOMER'));
      setInventory(devRes.data); // Use .data from paginated response
      // 仅保留生效中的合同供选择 - Requirements: 5.1
      setLoanContracts(contracts.filter(c => c.status === 'ACTIVE'));
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, []);

  // Load LOAN_STATUS enum dictionary
  useEffect(() => {
    api.getEnums()
      .then(allEnums => {
        const loanStatus = allEnums.find(e => e.code === 'LOAN_STATUS');
        if (loanStatus) {
          const map: Record<string, EnumItem> = {};
          loanStatus.items.forEach(item => {
            map[item.id] = item;
          });
          setLoanStatusMap(map);
        }
        // 构建枚举映射表供动态列使用
        const enumMap: Record<string, EnumItem[]> = {};
        allEnums.forEach(e => { enumMap[e.code] = e.items; });
        setEnums(enumMap);
      })
      .catch(() => {
        // ignore and use hard-coded badges as fallback
      });
  }, []);

  const openCreate = () => {
      setCreateForm({
          loan_no: generateCode('JH'),
          loanContractId: 0,  // 出借合同ID - Requirements: 5.1
          borrowerId: 0, 
          terminalCustomerId: 0, 
          duration: 7, 
          selectedDeviceIds: [], 
          purpose: '', 
          custom_fields: {}
      });
      setDeviceFilter('');
      setCreateModalOpen(true);
  };

  useEffect(() => {
    if (!createModalOpen) return;
    if (!createForm.borrowerId) {
      setTerminalCustomers([]);
      return;
    }
    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(createForm.borrowerId)
      .then(list => setTerminalCustomers(list))
      .catch(() => setTerminalCustomers([]))
      .finally(() => setTerminalCustomersLoading(false));
  }, [createModalOpen, createForm.borrowerId]);

  const handleCreate = async (e: React.FormEvent) => {
      e.preventDefault();
      // 验证出借合同 - Requirements: 5.1
      if(!createForm.loanContractId) {
          toast.error("请选择出借合同");
          return;
      }
      if(createForm.selectedDeviceIds.length === 0) {
          toast.error("请至少选择一台设备");
          return;
      }
      if(!createForm.borrowerId) {
          toast.error("请选择客户");
          return;
      }
      if(!createForm.terminalCustomerId) {
          toast.error("请选择终端客户");
          return;
      }
      try {
          await api.createLoanOrder({
              loan_no: createForm.loan_no,
              loan_contract_id: createForm.loanContractId,  // 关联出借合同 - Requirements: 5.1
              borrowerId: createForm.borrowerId,
              terminalCustomerId: createForm.terminalCustomerId,
              durationDays: createForm.duration,
              deviceIds: createForm.selectedDeviceIds,
              purpose: createForm.purpose,
              custom_fields: createForm.custom_fields
          });
          toast.success("借出单创建成功");
          setCreateModalOpen(false);
          loadData();
      } catch (e: any) {
          toast.error(e?.message || "创建失败，请重试");
      }
  };

  const handleReturn = (id: number) => {
      setConfirmReturnLoanId(id);
  };

  const confirmReturn = async () => {
      if (confirmReturnLoanId === null) return;
      try {
          await api.closeLoanOrder(confirmReturnLoanId);
          toast.success("归还入库成功");
          loadData();
      } catch (e) {
          toast.error("操作失败");
          throw e;
      }
  };

  const toggleDeviceSelection = (id: number) => {
      setCreateForm(prev => {
          if (prev.selectedDeviceIds.includes(id)) {
              return { ...prev, selectedDeviceIds: prev.selectedDeviceIds.filter(d => d !== id) };
          } else {
              return { ...prev, selectedDeviceIds: [...prev.selectedDeviceIds, id] };
          }
      });
  };
  
  const filteredInventory = useMemo(() => {
      const lower = deviceFilter.toLowerCase();
      return inventory.filter(d => 
          d.serial_number.toLowerCase().includes(lower) || 
          d.model_name.toLowerCase().includes(lower)
      );
  }, [inventory, deviceFilter]);

  const selectedDevicesSummary = useMemo(() => {
      return inventory.filter(d => createForm.selectedDeviceIds.includes(d.id));
  }, [inventory, createForm.selectedDeviceIds]);

  const renderStatusBadge = (item: LoanOrder) => {
      const isOverdue = item.status === 'ACTIVE' && new Date(item.due_date) < new Date();
      const code = item.status === 'RETURNED' ? 'RETURNED' : (isOverdue ? 'OVERDUE' : 'ACTIVE');
      const dict = loanStatusMap[code];

	      if (dict) {
	          const base = dict.color || 'neutral';
	          const font = code === 'OVERDUE' ? 'font-bold' : 'font-medium';
	          const c = getColorMap(base);
	          return (
	              <span
	                  className={`px-2 py-1 rounded-full text-xs ${font} border`}
	                  style={{ backgroundColor: c.bg100, color: c.text700, borderColor: c.border200 }}
	              >
	                  {dict.label}
	              </span>
	          );
	      }

      // Fallback to legacy badges
      if (item.status === 'RETURNED') {
          return <span className="bg-[var(--ew-surface-container)] text-[var(--ew-text-secondary)] px-2 py-1 rounded-full text-xs border border-[var(--ew-outline-soft)]">已结单</span>;
      }
      if (isOverdue) {
          return <span className="bg-[var(--ew-error-tint)] text-[var(--ew-error)] px-2 py-1 rounded-full text-xs font-bold border border-[var(--ew-outline-soft)]">已逾期</span>;
      }
      return <span className="bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] px-2 py-1 rounded-full text-xs font-medium border border-[var(--ew-outline-soft)]">借出中</span>;
  };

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

  // 应用动态列排序和筛选后的数据 - Requirements: 3.2, 4.5
  const processedLoans = useMemo(() => {
    let result = [...loans];
    result = filterData(result, dynamicFilterValues);
    result = sortData(result, dynamicSort);
    return result;
  }, [loans, dynamicFilterValues, dynamicSort, filterData, sortData]);

  return (
    <div className="space-y-6">
       <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">loan orders</div>
          <h1 className="ew-page-title">借出管理 (Loan/Demo)</h1>
          <p className="ew-page-subtitle">管理样机、测试机借出流程，监控归还期限。</p>
        </div>
        <Can perm="loan.edit">
          <button
              onClick={openCreate}
              className="ew-btn-primary"
          >
              <Plus size={18} />
              新建借出
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        {/* 工具栏 - 动态筛选按钮 */}
        <div className="p-4 border-b" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          {filters.length > 0 && (
            <button
              onClick={() => setShowFilterPanel(!showFilterPanel)}
              className={showFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k]) ? 'ew-btn-secondary ew-btn-sm' : 'ew-btn-outline ew-btn-sm'}
            >
              <Filter size={16} />
              <span>筛选</span>
              {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                <span className="ew-pill ew-pill-info">
                  {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}
                </span>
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
            <thead>
              <tr>
                <th className="px-6 py-4">借出单号</th>
                {/* 出借合同编号列 - Requirements: 5.5 */}
                <th className="px-6 py-4">出借合同</th>
                <th className="px-6 py-4">客户</th>
                <th className="px-6 py-4">终端客户</th>
                <th className="px-6 py-4">设备信息</th>
                <th className="px-6 py-4">借出 / 归还日期</th>
                <th className="px-6 py-4">状态</th>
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
          <tbody>
            {isLoading ? (
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载数据中...</td></tr>
            ) : processedLoans.length === 0 ? (
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无借出记录。</td></tr>
            ) : (
              processedLoans.map((item) => {
                  const isOverdue = item.status === 'ACTIVE' && new Date(item.due_date) < new Date();
                  return (
                    // 逾期借出高亮显示 - Requirements: 7.4
                    <tr key={item.id} className={`hover:bg-[var(--ew-surface-low)] transition-colors ${isOverdue ? 'bg-[var(--ew-error-tint)]' : ''}`}>
                    <td className="px-6 py-4 font-mono font-medium text-[var(--ew-text-primary)]">{item.loan_no}</td>
                    {/* 出借合同编号列 - Requirements: 5.5 */}
                    <td className="px-6 py-4">
                        {item.loan_contract_no ? (
                            <span className="font-mono text-[var(--ew-secondary)] text-sm">{item.loan_contract_no}</span>
                        ) : (
                            <span className="text-[var(--ew-text-muted)] text-sm">-</span>
                        )}
                    </td>
                    <td className="px-6 py-4">
                        <div className="font-medium text-[var(--ew-text-primary)]">{item.borrower_name}</div>
                        <div className="text-xs text-[var(--ew-text-muted)]">{item.purpose}</div>
                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{(item as any).terminal_customer_name || '-'}</td>
                    <td className="px-6 py-4">
                        <div className="text-[var(--ew-text-secondary)] max-w-xs truncate" title={item.device_model_names}>
                            {item.device_model_names}
                        </div>
                        <div className="text-xs text-[var(--ew-text-muted)] mt-0.5">
                            共 {item.device_sn_list.length} 台
                        </div>
                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                        <div className="flex items-center gap-2 text-xs">
                            <Calendar size={12}/> {item.start_date}
                        </div>
                        <div className={`flex items-center gap-2 text-xs mt-1 ${isOverdue ? 'text-[var(--ew-error)] font-bold' : ''}`}>
                            <Clock size={12}/> {item.status === 'RETURNED' ? `已归还 (${item.return_date})` : `应还: ${item.due_date}`}
                        </div>
                    </td>
                    <td className="px-6 py-4">
                        {renderStatusBadge(item)}
                    </td>
                    {/* 动态列单元格 - Requirements: 1.2, 2.1 */}
                    {columns.map(column => (
                      <td key={column.key} className="px-4 py-4">
                        <DynamicColumnRenderer
                          column={column}
                          value={item.custom_fields?.[column.key]}
                          enumItems={column.options_code ? enums[column.options_code] : undefined}
                          maxWidth={column.width}
                        />
                      </td>
                    ))}
                    <td className="px-6 py-4 text-right">
                        <div className="flex justify-end gap-2">
                             <button 
                                onClick={() => { setSelectedLoan(item); setDetailModalOpen(true); }}
                        className="ew-btn-outline ew-btn-sm"
                            >
                                详情
                            </button>
                            {item.status === 'ACTIVE' && (
                                <button 
                                    onClick={() => handleReturn(item.id)}
                                    className="ew-btn-secondary ew-btn-sm"
                                >
                                    <Undo2 size={12} /> 归还入库
                                </button>
                            )}
                        </div>
                    </td>
                    </tr>
                  );
              })
            )}
          </tbody>
        </table>
        </div>
      </div>

      <Modal isOpen={createModalOpen} onClose={() => setCreateModalOpen(false)} title="新建设备借出">
        <form id="createLoan" onSubmit={handleCreate} className="space-y-4">
             <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">借出单号</label>
                <div className="relative">
                    <input 
                        type="text" 
                        value={createForm.loan_no}
                        readOnly
                        className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                    />
                    <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                </div>
            </div>
            
            {/* 出借合同选择 - Requirements: 5.1, 5.2 */}
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                    <span className="flex items-center gap-1">
                        <FileText size={14} />
                        出借合同 <span className="text-[var(--ew-error)]">*</span>
                    </span>
                </label>
                <select 
                    required 
                    className="ew-input"
                    value={createForm.loanContractId} 
                    onChange={e => {
                        const contractId = Number(e.target.value);
                        const selectedContract = loanContracts.find(c => c.id === contractId);
                        if (selectedContract) {
                            // 自动填充客户和终端客户 - Requirements: 5.2
                            setCreateForm({
                                ...createForm, 
                                loanContractId: contractId,
                                borrowerId: selectedContract.customer_id,
                                terminalCustomerId: selectedContract.terminal_customer_id
                            });
                        } else {
                            setCreateForm({
                                ...createForm, 
                                loanContractId: contractId,
                                borrowerId: 0,
                                terminalCustomerId: 0
                            });
                        }
                    }}
                >
                    <option value={0}>选择出借合同...</option>
                    {loanContracts.map(c => (
                        <option key={c.id} value={c.id}>
                            {c.contract_no} - {c.customer_name}
                        </option>
                    ))}
                </select>
                {loanContracts.length === 0 && (
                    <p className="text-xs text-[var(--ew-tertiary)] mt-1">暂无生效中的出借合同，请先创建出借合同</p>
                )}
            </div>
            
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">客户</label>
                <select 
                    required 
                    className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                    value={createForm.borrowerId} 
                    disabled
                    onChange={e => setCreateForm({...createForm, borrowerId: Number(e.target.value), terminalCustomerId: 0})}
                >
                    <option value={0}>选择出借合同后自动填充</option>
                    {borrowers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <p className="text-xs text-[var(--ew-text-muted)] mt-1">客户信息从出借合同自动继承</p>
            </div>

            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">终端客户</label>
                <select
                    required
                    className="w-full px-3 py-2 border border-[var(--ew-outline-soft)] rounded-lg outline-none bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                    value={createForm.terminalCustomerId}
                    disabled
                    onChange={e => setCreateForm({ ...createForm, terminalCustomerId: Number(e.target.value) })}
                >
                    <option value={0}>选择出借合同后自动填充</option>
                    {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
                <p className="text-xs text-[var(--ew-text-muted)] mt-1">终端客户信息从出借合同自动继承</p>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">借用用途</label>
                <input 
                    type="text" required className="ew-input"
                    placeholder="例如: 客户现场演示 / 临时周转"
                    value={createForm.purpose} onChange={e => setCreateForm({...createForm, purpose: e.target.value})}
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">预计时长 (天)</label>
                <input 
                    type="number" required className="ew-input"
                    value={createForm.duration} onChange={e => setCreateForm({...createForm, duration: Number(e.target.value)})}
                />
            </div>
            
            <DynamicFieldRenderer 
                entityType="LOAN"
                values={createForm.custom_fields}
                onChange={(key, val) => setCreateForm(prev => ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}))}
                location="FORM_CREATE"
                record={createForm}
            />

            <div className="border-t border-[var(--ew-outline-soft)] pt-4 mt-2">
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2 flex justify-between">
                    <span>选择设备</span>
                    <span className="text-[var(--ew-secondary)] bg-[var(--ew-secondary-tint)] px-2 py-0.5 rounded text-xs font-bold">已选 {createForm.selectedDeviceIds.length} 台</span>
                </label>
                
                {/* Search Box inside Modal */}
                <div className="relative mb-2">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={14} />
                    <input 
                        type="text"
                        placeholder="搜索SN或型号过滤..."
                        className="w-full ew-input pl-9"
                        value={deviceFilter}
                        onChange={(e) => setDeviceFilter(e.target.value)}
                    />
                </div>

                <div className="max-h-48 overflow-y-auto border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface-low)] p-2">
                    {inventory.length === 0 ? (
                        <p className="text-[var(--ew-text-muted)] text-xs p-2 text-center">库存中无可借出设备。</p>
                    ) : filteredInventory.length === 0 ? (
                        <p className="text-[var(--ew-text-muted)] text-xs p-2 text-center">未找到匹配的设备。</p>
                    ) : (
                        filteredInventory.map(dev => (
                            <label key={dev.id} className="flex items-center p-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded cursor-pointer hover:border-[var(--ew-secondary)] mb-1">
                                <input 
                                    type="checkbox" 
                                    className="mr-3 h-4 w-4 text-[var(--ew-secondary)]"
                                    checked={createForm.selectedDeviceIds.includes(dev.id)}
                                    onChange={() => toggleDeviceSelection(dev.id)}
                                />
                                <div className="text-sm">
                                    <span className="font-mono text-[var(--ew-text-secondary)] font-bold">{dev.serial_number}</span>
                                    <span className="text-[var(--ew-text-muted)] mx-2">|</span>
                                    <span className="text-[var(--ew-text-secondary)]">{dev.model_name}</span>
                                </div>
                            </label>
                        ))
                    )}
                </div>

                {/* Selected Summary Chips */}
                {selectedDevicesSummary.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                        {selectedDevicesSummary.map(d => (
                             <span key={d.id} className="flex items-center gap-1 bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] text-xs px-2 py-1 rounded border border-[var(--ew-outline-soft)]">
                                {d.serial_number}
                                <button type="button" onClick={() => toggleDeviceSelection(d.id)} className="hover:text-[var(--ew-error)]"><X size={12}/></button>
                             </span>
                        ))}
                    </div>
                )}
            </div>
        </form>
        <div className="mt-6 flex justify-end gap-3">
             <button type="button" onClick={() => setCreateModalOpen(false)} className="ew-btn-outline">取消</button>
             <button type="submit" form="createLoan" className="ew-btn-primary">提交借出单</button>
        </div>
      </Modal>

      {/* DETAIL MODAL */}
      <Modal isOpen={detailModalOpen} onClose={() => setDetailModalOpen(false)} title="借出单详情">
         {selectedLoan && (
             <div className="space-y-4">
                 <div className="bg-[var(--ew-surface-low)] p-4 rounded-lg space-y-2 text-sm border border-[var(--ew-outline-soft)]">
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">单号:</span> <span className="font-mono">{selectedLoan.loan_no}</span></div>
                    {/* 显示关联出借合同编号 - Requirements: 5.5 */}
                    {selectedLoan.loan_contract_no && (
                        <div className="flex justify-between">
                            <span className="text-[var(--ew-text-muted)]">出借合同:</span> 
                            <span className="font-mono text-[var(--ew-secondary)]">{selectedLoan.loan_contract_no}</span>
                        </div>
                    )}
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">客户:</span> <span>{selectedLoan.borrower_name}</span></div>
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">到期日:</span> <span>{selectedLoan.due_date}</span></div>
                 </div>
                 
                 {/* 基本信息区块 - Requirements: 6.5, 6.6 */}
                 <DetailCustomFields
                    entityType="LOAN"
                    record={selectedLoan}
                    location="DETAIL_BASIC"
                 />
                 
                 {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
                 <ExtendedInfoSection
                    entityType="LOAN"
                    record={selectedLoan}
                 />
                
                <div>
                    <h4 className="text-sm font-bold text-[var(--ew-text-secondary)] mb-2">包含设备</h4>
                    <ul className="list-disc pl-5 text-sm text-[var(--ew-text-secondary)] max-h-40 overflow-y-auto">
                        {selectedLoan.device_sn_list.map(sn => <li key={sn} className="font-mono">{sn}</li>)}
                    </ul>
                </div>
             </div>
         )}
      </Modal>
      <ConfirmDialog
        isOpen={confirmReturnLoanId !== null}
        onClose={() => setConfirmReturnLoanId(null)}
        onConfirm={confirmReturn}
        title="归还借出设备"
        message="确认该借出单的设备均已完好归还入库吗？"
        confirmText="确认归还"
      />
    </div>
  );
};
