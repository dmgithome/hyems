

import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { api } from '../services/api';
import { Device, DeviceTimelineEvent, EnumItem, SortState, EntityType } from '../types';
import { Search, MapPin, Tag, Activity, Clock, Box, Wrench, Truck, Briefcase, RefreshCcw, Edit, Loader2, ShieldCheck, ShieldAlert, Filter, Undo2, QrCode } from 'lucide-react';
import { AttachmentPanel } from './AttachmentPanel';
import { useCan } from '../store/useStore';
import { useBinManagement } from '../hooks/useBinManagement';
import { devicePlaceText } from '../shared/domain/inventory';
import { openLabelWindow } from './deviceLabels';
import { Modal } from './Modal';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { Pagination } from './Pagination';
import { toast } from 'sonner';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { getColorMap } from './colorUtils';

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

export const DeviceList: React.FC = () => {
  const [devices, setDevices] = useState<Device[]>([]);
  // 设备二维码标签（S4）：扫码查看档案、医院人员扫码报修
  const canPrintLabels = useCan(['device.edit', 'stock.inbound']);
  // 未启用库位管理（默认）：在库设备的位置只显示仓库
  const binsOn = useBinManagement();
  const printLabels = async (ids: number[]) => {
    try {
      const r = await api.printDeviceLabels({ device_ids: ids });
      openLabelWindow(r.html);
    } catch (e: any) {
      toast.error(e?.message || '生成标签失败');
    }
  };
  const [isLoading, setIsLoading] = useState(true);
  
  // Pagination & Search State
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [pageSize] = useState(20);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  
  // Details Modal
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);
  const [history, setHistory] = useState<DeviceTimelineEvent[]>([]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);

  // Enum dictionary for device status
  const [deviceStatusMap, setDeviceStatusMap] = useState<Record<string, EnumItem>>({});
  
  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, loading: columnsLoading, formatValue, sortData, filterData } = useDynamicColumns({ entityType: 'DEVICE' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [enums, setEnums] = useState<Record<string, EnumItem[]>>({});

  const loadData = useCallback(() => {
    setIsLoading(true);
    api.getDevices({ 
        page: currentPage, 
        limit: pageSize, 
        q: searchTerm, 
        status: statusFilter 
    }).then((res) => {
      setDevices(res.data);
      setTotalCount(res.total);
      setIsLoading(false);
    }).catch(err => {
        toast.error("加载设备数据失败");
        setIsLoading(false);
    });
  }, [currentPage, pageSize, searchTerm, statusFilter]);

  useEffect(() => {
      loadData();
  }, [loadData]);

  // Load DEVICE_STATUS enum dictionary and all enums for dynamic columns
  useEffect(() => {
      api.getEnums()
        .then(allEnums => {
            const deviceStatus = allEnums.find(e => e.code === 'DEVICE_STATUS');
            if (deviceStatus) {
                const map: Record<string, EnumItem> = {};
                deviceStatus.items.forEach(item => { map[item.id] = item; });
                setDeviceStatusMap(map);
            }
            // 构建枚举映射表供动态列使用
            const enumMap: Record<string, EnumItem[]> = {};
            allEnums.forEach(e => { enumMap[e.code] = e.items; });
            setEnums(enumMap);
        })
        .catch(() => {
            // ignore and fall back to hard-coded colors
        });
  }, []);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearchTerm(e.target.value);
      setCurrentPage(1); // Reset to page 1 on search
  };

  const handleStatusChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
      setStatusFilter(e.target.value);
      setCurrentPage(1); // Reset to page 1 on filter
  };

  // 动态列排序处理 - Requirements: 3.2
  const handleDynamicSort = (fieldKey: string) => {
    setDynamicSort(prev => {
      if (prev?.field === fieldKey) {
        // 切换排序方向
        if (prev.direction === 'asc') {
          return { field: fieldKey, direction: 'desc' };
        }
        // 取消排序
        return null;
      }
      // 新排序字段，默认升序
      return { field: fieldKey, direction: 'asc' };
    });
  };

  // 动态筛选值变化处理 - Requirements: 4.5
  const handleDynamicFilterChange = (key: string, value: any) => {
    setDynamicFilterValues(prev => ({ ...prev, [key]: value }));
    setCurrentPage(1);
  };

  // 清空动态筛选
  const handleClearDynamicFilters = () => {
    setDynamicFilterValues({});
    setCurrentPage(1);
  };

  // 应用动态列排序和筛选后的数据 - Requirements: 3.2, 4.5
  const processedDevices = useMemo(() => {
    let result = [...devices];
    
    // 应用动态筛选
    result = filterData(result, dynamicFilterValues);
    
    // 应用动态排序
    result = sortData(result, dynamicSort);
    
    return result;
  }, [devices, dynamicFilterValues, dynamicSort, filterData, sortData]);

  const openDetails = async (device: Device) => {
      setSelectedDevice({...device}); // Clone
      setIsDetailOpen(true);
      setIsEditMode(false);
      setIsHistoryLoading(true);
      try {
          const events = await api.getDeviceHistory(device.serial_number);
          setHistory(events);
      } catch (err) {
          toast.error("获取设备历史记录失败");
      } finally {
          setIsHistoryLoading(false);
      }
  };

  const handleSave = async () => {
      if (selectedDevice) {
          try {
              await api.updateDevice(selectedDevice.id, {
                  location: selectedDevice.location,
                  custom_fields: selectedDevice.custom_fields
              });
              toast.success("设备信息已更新");
              setIsDetailOpen(false);
              loadData(); // Refresh list to reflect changes
          } catch (err) {
              toast.error("更新失败");
          }
      }
  };

  const getStatusColor = (statusName?: string) => {
    switch (statusName) {
      case '在库': return 'bg-[var(--ew-primary-tint)] text-[var(--ew-primary)]';
      case '已售出': return 'bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)]';
      case '维修中': return 'bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)]';
      case '已报废': return 'bg-[var(--ew-surface-container)] text-[var(--ew-text-primary)]';
      case '借出中': return 'bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)]';
      case '退货待检': return 'bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)]';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  const renderStatusPill = (statusName?: string, statusId?: string, size: 'xs' | 'sm' = 'xs') => {
	      if (statusId && deviceStatusMap[statusId]) {
	          const dict = deviceStatusMap[statusId];
	          const base = dict.color || 'neutral';
	          const sizeClasses = size === 'sm' ? 'px-3 py-1 text-sm' : 'px-2.5 py-0.5 text-xs';
	          const c = getColorMap(base);
	          return (
	              <span
	                  className={`inline-flex items-center rounded-full font-medium border ${sizeClasses}`}
	                  style={{ backgroundColor: c.bg100, color: c.text800, borderColor: c.border200 }}
	              >
	                  {dict.label}
	              </span>
	          );
	      }

      const legacy = getStatusColor(statusName);
      const sizeClasses = size === 'sm' ? 'px-3 py-1 text-sm' : 'px-2.5 py-0.5 text-xs';
      return (
          <span className={`inline-flex items-center rounded-full font-medium ${legacy} ${sizeClasses}`}>
              {statusName || '未知'}
          </span>
      );
  };

  const getWarrantyStatus = (endStr?: string) => {
      if (!endStr) return <span className="text-[var(--ew-text-muted)] text-xs">无维保信息</span>;
      const end = new Date(endStr);
      const now = new Date();
      const isExpired = now > end;
      
      return isExpired ? (
          <span className="inline-flex items-center gap-1 text-xs text-[var(--ew-error)] bg-[var(--ew-error-tint)] px-2 py-0.5 rounded border border-[var(--ew-outline-soft)]" title={`过期日: ${endStr}`}>
              <ShieldAlert size={10} /> 已过保
          </span>
      ) : (
          <span className="inline-flex items-center gap-1 text-xs text-[var(--ew-primary)] bg-[var(--ew-primary-tint)] px-2 py-0.5 rounded border border-[var(--ew-outline-soft)]" title={`有效期至: ${endStr}`}>
              <ShieldCheck size={10} /> 在保
          </span>
      );
  };

  const getTimelineIcon = (type: string) => {
      switch(type) {
          case 'INBOUND': return Box;
          case 'OUTBOUND': return Truck;
          case 'REPAIR': return Wrench;
          case 'LOAN': return Briefcase;
          case 'RMA': return RefreshCcw;
          case 'REVERSAL': return Undo2;
          default: return Activity;
      }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">device registry</div>
          <h1 className="ew-page-title">设备台账</h1>
          <p className="ew-page-subtitle">管理所有单品级设备的生命周期、维保与状态。</p>
        </div>
      </div>

      <div className="ew-card p-0 overflow-hidden flex flex-col min-h-[500px]">
        {/* Toolbar */}
        <div className="p-4 border-b border-[var(--ew-outline-soft)] bg-[var(--ew-surface-low)] flex flex-col sm:flex-row gap-4 justify-between items-center">
          <div className="flex gap-4 w-full sm:w-auto">
              <div className="relative w-full sm:w-80">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={16} />
                <input
                  type="text"
                  placeholder="搜索序列号、产品型号..."
                  value={searchTerm}
                  onChange={handleSearchChange}
                  className="w-full ew-input pl-10"
                />
              </div>
              <select
                className="ew-input"
                value={statusFilter}
                onChange={handleStatusChange}
              >
                  <option value="ALL">所有状态</option>
                  <option value="STOCK">在库 (In Stock)</option>
                  <option value="SOLD">已售出 (Sold)</option>
                  <option value="LOAN">借出中 (On Loan)</option>
                  <option value="REPAIR">维修/RMA (Service)</option>
                  <option value="REVERSED">已冲红</option>
              </select>
          </div>
          <div className="flex gap-2 items-center">
             {/* 动态筛选按钮 - Requirements: 4.2 */}
             {filters.length > 0 && (
               <button
                 onClick={() => setShowFilterPanel(!showFilterPanel)}
                 className={showFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k]) ? 'ew-btn-secondary ew-btn-sm' : 'ew-btn-outline ew-btn-sm'}
               >
                 <Filter size={16} />
                 <span>筛选</span>
                 {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                   <span className="bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] text-xs px-1.5 py-0.5 rounded-full">
                     {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}
                   </span>
                 )}
               </button>
             )}
             {canPrintLabels && devices.length > 0 && (
               <button onClick={() => void printLabels(devices.map((d) => d.id))} className="ew-btn-outline ew-btn-sm" title="为本页设备打印二维码标签（50×30mm）">
                 <QrCode size={16} />
                 <span>打印本页标签</span>
               </button>
             )}
             {isLoading && <Loader2 className="animate-spin text-[var(--ew-secondary)]" size={18} />}
          </div>
        </div>
        
        {/* 动态筛选面板 - Requirements: 4.2, 4.3, 4.4 */}
        {showFilterPanel && filters.length > 0 && (
          <div className="px-4 pb-4 border-b border-[var(--ew-outline-soft)]">
            <DynamicFilterPanel
              filters={filters}
              values={dynamicFilterValues}
              onChange={handleDynamicFilterChange}
              onClear={handleClearDynamicFilters}
            />
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto flex-1">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th className="px-6 py-4">设备序列号 (SN)</th>
                <th className="px-6 py-4">产品信息</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4">维保状态</th>
                <th className="px-6 py-4">位置 / 归属</th>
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
                <tr><td colSpan={6 + columns.length} className="px-6 py-12 text-center text-[var(--ew-text-muted)]">加载设备数据中...</td></tr>
              ) : processedDevices.length === 0 ? (
                <tr><td colSpan={6 + columns.length} className="px-6 py-12 text-center text-[var(--ew-text-muted)]">未找到匹配的设备。</td></tr>
              ) : (
                processedDevices.map((device) => (
                  <tr key={device.id} className="hover:bg-[var(--ew-surface-low)] transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-[var(--ew-surface-container)] rounded-lg text-[var(--ew-text-muted)]">
                            <Tag size={16} />
                        </div>
                        <span className="font-mono font-medium text-[var(--ew-text-secondary)]">{device.serial_number}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-medium text-[var(--ew-text-primary)]">{device.model_name}</span>
                        <span className="text-xs text-[var(--ew-text-muted)] font-mono">{device.model_code}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {renderStatusPill(device.status_name, device.status_id, 'xs')}
                    </td>
                    <td className="px-6 py-4">
                        {getWarrantyStatus(device.warranty_end_date)}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1">
                        {device.current_company_name ? (
                             <div className="flex items-center gap-1.5 text-[var(--ew-text-secondary)]">
                                <Activity size={14} className="text-[var(--ew-secondary)]"/>
                                <span>{device.current_company_name}</span>
                             </div>
                        ) : null}
                        {devicePlaceText(device, binsOn) ? (
                            <div className="flex items-center gap-1.5 text-[var(--ew-text-muted)] text-xs">
                                <MapPin size={12} />
                                <span>{devicePlaceText(device, binsOn)}</span>
                            </div>
                        ) : (
                            <span className="text-[var(--ew-text-muted)] text-xs italic">位置未登记</span>
                        )}
                      </div>
                    </td>
                    {/* 动态列单元格 - Requirements: 1.2, 2.1 */}
                    {columns.map(column => (
                      <td key={column.key} className="px-4 py-4">
                        <DynamicColumnRenderer
                          column={column}
                          value={device.custom_fields?.[column.key]}
                          enumItems={column.options_code ? enums[column.options_code] : undefined}
                          maxWidth={column.width}
                        />
                      </td>
                    ))}
                    <td className="px-6 py-4 text-right">
                      <button
                        onClick={() => openDetails(device)}
                        className="ew-btn-outline ew-btn-sm"
                      >
                        详情
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pagination 
            currentPage={currentPage} 
            totalCount={totalCount} 
            pageSize={pageSize} 
            onPageChange={setCurrentPage} 
        />
      </div>

      <Modal isOpen={isDetailOpen} onClose={() => setIsDetailOpen(false)} title="设备生命周期档案">
        {selectedDevice && (
            <div className="space-y-6">
                <div className="ew-card" style={{ background: 'var(--ew-surface-low)' }}>
                    <div className="flex justify-between items-start mb-4">
                        <div>
                            <h3 className="font-bold text-lg text-[var(--ew-text-primary)]">{selectedDevice.model_name}</h3>
                            <div className="text-[var(--ew-text-muted)] text-sm font-mono mt-1">SN: {selectedDevice.serial_number}</div>
                        </div>
                        <div className="flex gap-2">
                             {renderStatusPill(selectedDevice.status_name, selectedDevice.status_id, 'sm')}
                            <button onClick={() => setIsEditMode(!isEditMode)} className="ew-btn-outline ew-btn-icon-sm" title="编辑设备">
                                <Edit size={16} />
                            </button>
                        </div>
                    </div>
                    
                    {isEditMode ? (
                        <div className="space-y-3 bg-[var(--ew-surface)] p-3 rounded border border-[var(--ew-outline-soft)]">
                            <div>
                                <label className="ew-label">当前位置</label>
                                <input
                                    className="ew-input"
                                    value={selectedDevice.location}
                                    onChange={(e) => setSelectedDevice({...selectedDevice, location: e.target.value})}
                                />
                            </div>
                            <DynamicFieldRenderer 
                                entityType="DEVICE"
                                values={selectedDevice.custom_fields || {}}
                                onChange={(key, val) => setSelectedDevice(prev => prev ? ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}) : null)}
                                location="FORM_EDIT"
                                record={selectedDevice}
                            />
                            <div className="flex justify-end mt-2">
                                <button onClick={handleSave} className="ew-btn-primary ew-btn-sm">保存更改</button>
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* 基本信息区块 - Requirements: 6.1, 6.6 */}
                            <div className="grid grid-cols-2 gap-4 text-sm">
                                <div>
                                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">型号代码</span>
                                    <span className="text-[var(--ew-text-secondary)] font-medium">{selectedDevice.model_code}</span>
                                </div>
                                <div>
                                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">当前位置</span>
                                    <span className="text-[var(--ew-text-secondary)] font-medium">{devicePlaceText(selectedDevice, binsOn) || 'N/A'}</span>
                                </div>
                                <div>
                                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">安装日期</span>
                                    <span className="text-[var(--ew-text-secondary)] font-medium">{selectedDevice.install_date || '-'}</span>
                                </div>
                                <div>
                                    <span className="text-[var(--ew-text-muted)] block text-xs uppercase tracking-wide">维保到期</span>
                                    <div className="flex items-center gap-2">
                                        <span className="text-[var(--ew-text-secondary)] font-medium">{selectedDevice.warranty_end_date || '-'}</span>
                                        {getWarrantyStatus(selectedDevice.warranty_end_date)}
                                    </div>
                                </div>
                            </div>
                            {/* 基本信息区块自定义字段 - Requirements: 6.1, 6.6 */}
                            <DetailCustomFields 
                                entityType="DEVICE"
                                record={selectedDevice}
                                location="DETAIL_BASIC"
                                className="mt-4"
                            />
                        </>
                    )}
                </div>

                {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
                {!isEditMode && (
                    <ExtendedInfoSection
                        entityType="DEVICE"
                        record={selectedDevice}
                    />
                )}

                <div>
                    <h4 className="text-sm font-bold text-[var(--ew-text-primary)] mb-4 flex items-center gap-2">
                        <Clock size={16} /> 
                        历史追溯
                    </h4>
                    
                    {isHistoryLoading ? (
                        <div className="text-center py-8 text-[var(--ew-text-muted)] flex justify-center items-center gap-2">
                            <Loader2 className="animate-spin" size={16} /> 加载历史记录...
                        </div>
                    ) : (
                        <div className="relative pl-6 border-l-2 border-[var(--ew-outline-soft)] space-y-8 ml-3">
                            {history.length === 0 && (
                                <div className="text-sm text-[var(--ew-text-muted)] italic">暂无历史记录</div>
                            )}
                            {history.map((event, idx) => {
                                const Icon = getTimelineIcon(event.type);
                                return (
                                    <div key={idx} className="relative">
                                        <div className="absolute -left-[31px] bg-[var(--ew-surface)] border-2 border-[var(--ew-outline-soft)] rounded-full p-1" style={{ color: event.type === 'REVERSAL' ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>
                                            <Icon size={14} />
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <span className="text-xs font-mono text-[var(--ew-text-muted)]">{event.date}</span>
                                            <span className="text-sm font-bold text-[var(--ew-text-primary)]">{event.title}</span>
                                            <span className="text-sm text-[var(--ew-text-secondary)] bg-[var(--ew-surface-low)] p-2 rounded border border-[var(--ew-outline-soft)] inline-block">
                                                {event.description}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
                <AttachmentPanel entityType="DEVICE" entityId={selectedDevice.id} title="设备附件" kinds={['SITE_PHOTO', 'SIGNOFF', 'ACCEPTANCE', 'OTHER']} defaultKind="SITE_PHOTO" />
            </div>
        )}
      </Modal>
    </div>
  );
};
