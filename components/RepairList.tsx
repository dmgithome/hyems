
import React, { useEffect, useState, useMemo } from 'react';
import { Can } from './Can';
import { api, generateCode } from '../services/api';
import { RepairTicketExtended, Company, EnumItem, RepairCategory, SortState, TerminalCustomer } from '../types';
import { Search, PenTool, Wrench, Clock, CheckCircle, AlertCircle, PlayCircle, FileCheck, Lock, Filter, HardDrive, Code, UserX, HelpCircle } from 'lucide-react';
import { Modal } from './Modal';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { RepairDetailModal } from './RepairDetailModal';
import { RepairLogsModal } from './RepairLogsModal';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { getColorMap } from './colorUtils';
import { toast } from 'sonner';

// 问题分类映射
const PROBLEM_CATEGORY_MAP: Record<RepairCategory, { label: string; icon: React.ElementType; color: string }> = {
  HARDWARE: { label: '硬件故障', icon: HardDrive, color: 'bg-[var(--ew-error-tint)] text-[var(--ew-error)] border-[var(--ew-outline-soft)]' },
  SOFTWARE: { label: '软件问题', icon: Code, color: 'bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] border-[var(--ew-outline-soft)]' },
  HUMAN_DAMAGE: { label: '人为损坏', icon: UserX, color: 'bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)] border-[var(--ew-outline-soft)]' },
  OTHER: { label: '其他', icon: HelpCircle, color: 'bg-[var(--ew-surface-low)] text-[var(--ew-text-secondary)] border-[var(--ew-outline-soft)]' },
};

export const RepairList: React.FC = () => {
  const [tickets, setTickets] = useState<RepairTicketExtended[]>([]);
  const [customers, setCustomers] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  // 问题分类筛选
  const [categoryFilter, setCategoryFilter] = useState<RepairCategory | ''>('');

  // Enum dictionary for repair status
  const [repairStatusMap, setRepairStatusMap] = useState<Record<string, EnumItem>>({});

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, formatValue, sortData, filterData } = useDynamicColumns({ entityType: 'REPAIR' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showDynamicFilterPanel, setShowDynamicFilterPanel] = useState(false);
  const [allEnums, setAllEnums] = useState<Record<string, EnumItem[]>>({});
  
  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [processModalOpen, setProcessModalOpen] = useState(false);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<RepairTicketExtended | null>(null);

  // New Ticket Form
  const [newTicket, setNewTicket] = useState({
      ticket_no: '',
      deviceSn: '',
      customerId: 0,
      terminalCustomerId: 0,
      issue: '',
      problem_category: '' as RepairCategory | '',
      custom_fields: {} as Record<string, any>
  });

  const loadData = () => {
    setIsLoading(true);
    Promise.all([api.getRepairs(), api.getCompanies()]).then(([data, companyList]) => {
      setTickets(data);
      setCustomers(companyList.filter(c => c.type_code === 'CUSTOMER'));
      setIsLoading(false);
    });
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

  // 根据筛选条件过滤工单（包含动态列筛选和排序）- Requirements: 3.2, 4.5
  const filteredTickets = useMemo(() => {
    let result = tickets.filter(ticket => {
      if (categoryFilter && (ticket as any).problem_category !== categoryFilter) {
        return false;
      }
      return true;
    });
    
    // 应用动态筛选
    result = filterData(result, dynamicFilterValues);
    
    // 应用动态排序
    result = sortData(result, dynamicSort);
    
    return result;
  }, [tickets, categoryFilter, dynamicFilterValues, dynamicSort, filterData, sortData]);

  // 获取问题分类样式
  const getCategoryStyle = (category?: RepairCategory) => {
    if (!category || !PROBLEM_CATEGORY_MAP[category]) {
      return { label: '未分类', icon: HelpCircle, color: 'bg-[var(--ew-surface-low)] text-[var(--ew-text-muted)] border-[var(--ew-outline-soft)]' };
    }
    return PROBLEM_CATEGORY_MAP[category];
  };

  useEffect(() => {
    loadData();
  }, []);

  // Load REPAIR_STATUS enum dictionary and all enums for dynamic columns
  useEffect(() => {
    api.getEnums()
      .then(enumList => {
        const repairStatus = enumList.find(e => e.code === 'REPAIR_STATUS');
        if (repairStatus) {
          const map: Record<string, EnumItem> = {};
          repairStatus.items.forEach(item => {
            map[item.id] = item;
          });
          setRepairStatusMap(map);
        }
        
        // 构建枚举映射表供动态列使用
        const enumMap: Record<string, EnumItem[]> = {};
        enumList.forEach(e => { enumMap[e.code] = e.items; });
        setAllEnums(enumMap);
      })
      .catch(() => {
        // ignore and keep hard-coded styles as fallback
      });
  }, []);

  const openCreate = () => {
      setNewTicket({
          ticket_no: generateCode('WX'),
          deviceSn: '', customerId: 0, terminalCustomerId: 0, issue: '', problem_category: '', custom_fields: {}
      });
      setCreateModalOpen(true);
  };

  useEffect(() => {
    if (!createModalOpen) return;
    if (!newTicket.customerId) {
      setTerminalCustomers([]);
      return;
    }
    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(newTicket.customerId)
      .then(list => setTerminalCustomers(list))
      .catch(() => setTerminalCustomers([]))
      .finally(() => setTerminalCustomersLoading(false));
  }, [createModalOpen, newTicket.customerId]);

  const handleCreateTicket = async (e: React.FormEvent) => {
      e.preventDefault();

      if (!newTicket.problem_category) {
          toast.error('请选择问题分类');
          return;
      }

      try {
          if (!newTicket.customerId) {
              toast.error('请选择客户');
              return;
          }
          if (!newTicket.terminalCustomerId) {
              toast.error('请选择终端客户');
              return;
          }
          await api.createRepair(newTicket);
          setCreateModalOpen(false);
          loadData();
          toast.success('创建成功');
      } catch (e: any) {
          toast.error(e?.message || '创建失败');
      }
  };

  const handleStatusUpdate = async (status: string) => {
      if (!selectedTicket) return;
      try {
          // 已完成的工单问题复现：重新打开，原因必填
          let reason: string | undefined;
          if (status === '维修中' && selectedTicket.status_name === '已完成') {
              reason = window.prompt('请填写重新打开的原因（如：问题复现）')?.trim() || undefined;
              if (!reason) return;
          }
          await api.updateRepairStatus(selectedTicket.id, status, status === '维修中' ? 'CurrentUser' : undefined, reason);
          setProcessModalOpen(false);
          loadData();
      } catch (e: any) {
          toast.error(e?.message || '状态更新失败');
      }
  };

  const openProcessModal = (ticket: RepairTicketExtended) => {
      setSelectedTicket(ticket);
      setProcessModalOpen(true);
  };

  const openDetailModal = (ticket: RepairTicketExtended) => {
      setSelectedTicket(ticket);
      setDetailModalOpen(true);
  };

  const openLogsModal = (ticket: RepairTicketExtended) => {
      setSelectedTicket(ticket);
      setLogsModalOpen(true);
  };

	  const getStatusStyle = (statusName?: string, statusId?: string) => {
	    // Prefer unified enum dictionary when available
	    if (statusId && repairStatusMap[statusId]) {
	      const dict = repairStatusMap[statusId];
	      const base = dict.color || 'neutral';
	      const c = getColorMap(base);

	      let Icon = Clock;
	      if (statusId === 'PENDING') Icon = AlertCircle;
	      else if (statusId === 'PROCESSING') Icon = Wrench;
	      else if (statusId === 'COMPLETED') Icon = CheckCircle;

	      return {
	        icon: Icon,
	        className: '',
	        style: { backgroundColor: c.bg50, color: c.text700, borderColor: c.border100 } as React.CSSProperties,
	        label: dict.label,
	      };
	    }

	    // Fallback to legacy hard-coded styles based on status name
	    switch (statusName) {
	      case '待处理': return { icon: AlertCircle, className: 'bg-[var(--ew-error-tint)] text-[var(--ew-error)] border-[var(--ew-outline-soft)]', label: statusName };
	      case '维修中': return { icon: Wrench, className: 'bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)] border-[var(--ew-outline-soft)]', label: statusName };
	      case '已完成': return { icon: CheckCircle, className: 'bg-[var(--ew-primary-tint)] text-[var(--ew-primary)] border-[var(--ew-outline-soft)]', label: statusName };
	      default: return { icon: Clock, className: 'bg-[var(--ew-surface-low)] text-[var(--ew-text-secondary)] border-[var(--ew-outline-soft)]', label: statusName || '未知' };
	    }
	  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">repair tickets</div>
          <h1 className="ew-page-title">售后维修</h1>
          <p className="ew-page-subtitle">管理设备报修、维修进度及服务记录。</p>
        </div>
        <Can perm="repair.edit">
          <button
              onClick={openCreate}
              className="ew-btn-primary"
          >
              <PenTool size={18} />
              新建工单
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="flex gap-4 flex-wrap items-center border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
             <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={16} />
                <input
                    type="text"
                    placeholder="搜索工单号、序列号..."
                    className="w-full ew-input pl-10"
                />
            </div>
            {/* 问题分类筛选 */}
            <div className="relative">
                <Filter className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={16} />
                <select
                    value={categoryFilter}
                    onChange={e => setCategoryFilter(e.target.value as RepairCategory | '')}
                    className="w-full ew-input pl-10 appearance-none cursor-pointer min-w-[140px]"
                >
                    <option value="">全部分类</option>
                    <option value="HARDWARE">硬件故障</option>
                    <option value="SOFTWARE">软件问题</option>
                    <option value="HUMAN_DAMAGE">人为损坏</option>
                    <option value="OTHER">其他</option>
                </select>
            </div>
            {/* 动态筛选按钮 - Requirements: 4.2 */}
            {filters.length > 0 && (
              <button
                onClick={() => setShowDynamicFilterPanel(!showDynamicFilterPanel)}
                className={showDynamicFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k]) ? 'ew-btn-secondary ew-btn-sm' : 'ew-btn-outline ew-btn-sm'}
              >
                <Filter size={14} />
                <span>自定义筛选</span>
                {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                  <span className="ew-pill ew-pill-info">
                    {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}
                  </span>
                )}
              </button>
            )}
        </div>
        
        {/* 动态筛选面板 - Requirements: 4.2, 4.3, 4.4 */}
        {showDynamicFilterPanel && filters.length > 0 && (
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
                <th className="px-6 py-4">工单号</th>
              <th className="px-6 py-4">设备信息</th>
              <th className="px-6 py-4">问题分类</th>
              <th className="px-6 py-4">故障描述</th>
              <th className="px-6 py-4">客户/终端客户</th>
              <th className="px-6 py-4">当前状态</th>
              <th className="px-6 py-4">技术员</th>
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
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载维修工单中...</td></tr>
            ) : filteredTickets.length === 0 ? (
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无维修工单。</td></tr>
            ) : (
              filteredTickets.map((item) => {
                const statusStyle = getStatusStyle(item.status_name, item.status_id);
                const StatusIcon = statusStyle.icon;
                const categoryStyle = getCategoryStyle((item as any).problem_category);
                const CategoryIcon = categoryStyle.icon;
                return (
                  <tr key={item.id}>
                    <td className="px-6 py-4 font-mono font-medium text-[var(--ew-text-primary)]">
                      {item.ticket_no}
                      {(item as any).source === 'PUBLIC_SCAN' && <div className="ew-pill ew-pill-info mt-1 font-sans">扫码报修</div>}
                      {(item as any).source === 'MOBILE' && <div className="ew-pill ew-pill-neutral mt-1 font-sans">手机</div>}
                      {(item as any).reporter_phone && <div className="text-xs font-sans text-[var(--ew-text-muted)]">报修人 {(item as any).reporter_name || ''} {(item as any).reporter_phone}</div>}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-medium text-[var(--ew-text-primary)]">{item.product_name}</span>
                        <span className="text-xs text-[var(--ew-text-muted)] font-mono">SN: {item.device_sn}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${categoryStyle.color}`}>
                        <CategoryIcon size={12} />
                        {categoryStyle.label}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)] max-w-xs truncate" title={item.issue_description}>
                      {item.issue_description}
                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                      <div className="flex flex-col">
                        <span>{item.customer_name || 'N/A'}</span>
                        <span className="text-xs text-[var(--ew-text-muted)]">{(item as any).terminal_customer_name || '-'}</span>
                      </div>
                    </td>
	                    <td className="px-6 py-4">
	                      <span
	                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${statusStyle.className}`}
	                        style={statusStyle.style}
	                      >
	                        <StatusIcon size={12} />
	                        {statusStyle.label}
	                      </span>
	                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                      {item.technician || <span className="text-[var(--ew-text-muted)] italic">未分配</span>}
                    </td>
                    {/* 动态列单元格 - Requirements: 1.2, 2.1 */}
                    {columns.map(column => (
                      <td key={column.key} className="px-4 py-4">
                        <DynamicColumnRenderer
                          column={column}
                          value={item.custom_fields?.[column.key]}
                          enumItems={column.options_code ? allEnums[column.options_code] : undefined}
                          maxWidth={column.width}
                        />
                      </td>
                    ))}
					<td className="px-6 py-4 text-right">
						<div className="flex items-center justify-end gap-2">
							<button 
								onClick={() => openDetailModal(item)}
                                    className="ew-btn-primary ew-btn-sm"
							>
								处理
							</button>
							<button 
								onClick={() => openLogsModal(item)}
								className="ew-btn-outline ew-btn-sm"
							>
								记录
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
      </div>

       {/* Create Ticket Modal */}
       <Modal isOpen={createModalOpen} onClose={() => setCreateModalOpen(false)} title="新建维修工单">
        <form id="ticketForm" onSubmit={handleCreateTicket} className="space-y-4">
             <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">工单编号 (Auto)</label>
                <div className="relative">
                    <input 
                        type="text" 
                        value={newTicket.ticket_no}
                        readOnly
                        className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                    />
                     <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                </div>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">设备序列号 (SN)</label>
                <input 
                    required
                    type="text" 
                    value={newTicket.deviceSn}
                    onChange={e => setNewTicket({...newTicket, deviceSn: e.target.value})}
                    className="ew-input"
                    placeholder="扫描或输入 SN..."
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">报修客户</label>
                <select 
                    required
                    value={newTicket.customerId}
                    onChange={e => setNewTicket({...newTicket, customerId: Number(e.target.value), terminalCustomerId: 0})}
                    className="ew-input"
                >
                    <option value={0} disabled>选择客户...</option>
                    {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
            </div>

            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">终端客户</label>
                <select
                    required
                    value={newTicket.terminalCustomerId}
                    disabled={!newTicket.customerId || terminalCustomersLoading}
                    onChange={e => setNewTicket({ ...newTicket, terminalCustomerId: Number(e.target.value) })}
                    className="ew-input"
                >
                    <option value={0} disabled>
                        {terminalCustomersLoading ? '加载中...' : (newTicket.customerId ? '选择终端客户...' : '请先选择客户')}
                    </option>
                    {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                  <span className="text-[var(--ew-error)]">*</span> 问题分类
                </label>
                <select
                    required
                    value={newTicket.problem_category}
                    onChange={e => setNewTicket({ ...newTicket, problem_category: e.target.value as RepairCategory })}
                    className="ew-input"
                >
                    <option value="" disabled>选择问题分类...</option>
                    <option value="HARDWARE">硬件故障</option>
                    <option value="SOFTWARE">软件问题</option>
                    <option value="HUMAN_DAMAGE">人为损坏</option>
                    <option value="OTHER">其他</option>
                </select>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">故障描述</label>
                <textarea 
                    required
                    value={newTicket.issue}
                    onChange={e => setNewTicket({...newTicket, issue: e.target.value})}
                    className="w-full ew-input h-24"
                    placeholder="请详细描述故障现象..."
                />
            </div>

            {/* Dynamic Fields */}
            <DynamicFieldRenderer 
                entityType="REPAIR"
                values={newTicket.custom_fields}
                onChange={(key, val) => setNewTicket(prev => ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}))}
                location="FORM_CREATE"
                record={newTicket}
            />

        </form>
        <div className="mt-6 flex justify-end gap-3">
             <button 
                type="button" 
                onClick={() => setCreateModalOpen(false)}
                className="ew-btn-outline"
             >
                取消
             </button>
             <button 
                type="submit" 
                form="ticketForm"
                className="ew-btn-primary"
             >
                创建工单
             </button>
        </div>
      </Modal>

      {/* Process Ticket Modal (Legacy - kept for backward compatibility) */}
      <Modal isOpen={processModalOpen} onClose={() => setProcessModalOpen(false)} title="工单详情与处理">
        {selectedTicket && (
            <div className="space-y-6">
                <div className="bg-[var(--ew-surface-low)] p-4 rounded-lg space-y-2 text-sm border border-[var(--ew-outline-soft)]">
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">工单号:</span> <span className="font-mono">{selectedTicket.ticket_no}</span></div>
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">设备:</span> <span>{selectedTicket.product_name} ({selectedTicket.device_sn})</span></div>
                    <div className="flex justify-between"><span className="text-[var(--ew-text-muted)]">故障:</span> <span>{selectedTicket.issue_description}</span></div>
                </div>

                {/* Read-only fields view */}
                <DynamicFieldRenderer 
                    entityType="REPAIR"
                    values={selectedTicket.custom_fields || {}}
                    onChange={() => {}}
                    readOnly
                    record={selectedTicket}
                    location="DETAIL_BASIC"
                />

                <div className="grid grid-cols-2 gap-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                    <button 
                        onClick={() => handleStatusUpdate('维修中')}
                        disabled={selectedTicket.status_name === '维修中'}
                        className={`flex flex-col items-center justify-center p-6 border-2 rounded-xl transition-all
                            ${selectedTicket.status_name === '维修中' 
                                ? 'border-[var(--ew-outline-soft)] bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)] cursor-default ring-2 ring-amber-200' 
                                : 'border-[var(--ew-outline-soft)] hover:border-amber-400 hover:bg-[var(--ew-tertiary-tint)] text-[var(--ew-text-secondary)] hover:text-[var(--ew-tertiary)]'}`}
                    >
                        <Wrench size={32} className="mb-2" />
                        <span className="font-bold">开始维修</span>
                        <span className="text-xs mt-1 text-center opacity-80">标记为维修中</span>
                    </button>

                    <button 
                        onClick={() => handleStatusUpdate('已完成')}
                        disabled={selectedTicket.status_name === '已完成'}
                         className="flex flex-col items-center justify-center p-6 border-2 border-[var(--ew-outline-soft)] rounded-xl hover:border-emerald-400 hover:bg-[var(--ew-primary-tint)] text-[var(--ew-text-secondary)] hover:text-[var(--ew-primary)] transition-all"
                    >
                        <FileCheck size={32} className="mb-2" />
                        <span className="font-bold">维修完成</span>
                        <span className="text-xs mt-1 text-center opacity-80">结束工单并入库</span>
                    </button>
                </div>
            </div>
        )}
      </Modal>

      {/* Repair Detail Modal - 完整维修信息表单 */}
      <RepairDetailModal
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        ticket={selectedTicket}
        onUpdate={loadData}
      />

      {/* Repair Logs Modal - 操作记录独立展示 */}
      <RepairLogsModal
        isOpen={logsModalOpen}
        onClose={() => setLogsModalOpen(false)}
        ticket={selectedTicket}
      />
    </div>
  );
};
