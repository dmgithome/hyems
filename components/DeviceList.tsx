

import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { api } from '../services/api';
import { Device, DeviceTimelineEvent, EnumItem, SortState, EntityType } from '../types';
import { Search, MapPin, Tag, Activity, Clock, Box, Wrench, Truck, Briefcase, RefreshCcw, Edit, Loader2, ShieldCheck, ShieldAlert, Filter } from 'lucide-react';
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

export const DeviceList: React.FC = () => {
  const [devices, setDevices] = useState<Device[]>([]);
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
      case '在库': return 'bg-emerald-100 text-emerald-800';
      case '已售出': return 'bg-blue-100 text-blue-800';
      case '维修中': return 'bg-amber-100 text-amber-800';
      case '已报废': return 'bg-slate-100 text-slate-800';
      case '借出中': return 'bg-indigo-100 text-indigo-800';
      case '退货待检': return 'bg-orange-100 text-orange-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  const renderStatusPill = (statusName?: string, statusId?: string, size: 'xs' | 'sm' = 'xs') => {
	      if (statusId && deviceStatusMap[statusId]) {
	          const dict = deviceStatusMap[statusId];
	          const base = dict.color || 'slate';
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
      if (!endStr) return <span className="text-slate-400 text-xs">无维保信息</span>;
      const end = new Date(endStr);
      const now = new Date();
      const isExpired = now > end;
      
      return isExpired ? (
          <span className="inline-flex items-center gap-1 text-xs text-red-600 bg-red-50 px-2 py-0.5 rounded border border-red-100" title={`过期日: ${endStr}`}>
              <ShieldAlert size={10} /> 已过保
          </span>
      ) : (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100" title={`有效期至: ${endStr}`}>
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
          default: return Activity;
      }
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">设备台账</h1>
          <p className="text-slate-500">管理所有单品级设备的生命周期、维保与状态。</p>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col min-h-[500px]">
        {/* Toolbar */}
        <div className="p-4 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row gap-4 justify-between items-center">
          <div className="flex gap-4 w-full sm:w-auto">
              <div className="relative w-full sm:w-80">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <input 
                  type="text" 
                  placeholder="搜索序列号、产品型号..." 
                  value={searchTerm}
                  onChange={handleSearchChange}
                  className="w-full pl-10 pr-4 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                />
              </div>
              <select 
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                value={statusFilter}
                onChange={handleStatusChange}
              >
                  <option value="ALL">所有状态</option>
                  <option value="STOCK">在库 (In Stock)</option>
                  <option value="SOLD">已售出 (Sold)</option>
                  <option value="LOAN">借出中 (On Loan)</option>
                  <option value="REPAIR">维修/RMA (Service)</option>
              </select>
          </div>
          <div className="flex gap-2 items-center">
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
             {isLoading && <Loader2 className="animate-spin text-blue-500" size={18} />}
          </div>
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

        {/* Table */}
        <div className="overflow-x-auto flex-1">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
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
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr><td colSpan={6 + columns.length} className="px-6 py-12 text-center text-slate-400">加载设备数据中...</td></tr>
              ) : processedDevices.length === 0 ? (
                <tr><td colSpan={6 + columns.length} className="px-6 py-12 text-center text-slate-400">未找到匹配的设备。</td></tr>
              ) : (
                processedDevices.map((device) => (
                  <tr key={device.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-slate-100 rounded-lg text-slate-500">
                            <Tag size={16} />
                        </div>
                        <span className="font-mono font-medium text-slate-700">{device.serial_number}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-medium text-slate-900">{device.model_name}</span>
                        <span className="text-xs text-slate-400 font-mono">{device.model_code}</span>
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
                             <div className="flex items-center gap-1.5 text-slate-700">
                                <Activity size={14} className="text-blue-500"/>
                                <span>{device.current_company_name}</span>
                             </div>
                        ) : null}
                        {device.location ? (
                            <div className="flex items-center gap-1.5 text-slate-500 text-xs">
                                <MapPin size={12} />
                                <span>{device.location}</span>
                            </div>
                        ) : (
                            <span className="text-slate-400 text-xs italic">位置未登记</span>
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
                        className="text-blue-600 hover:text-blue-800 font-medium text-xs bg-blue-50 px-3 py-1.5 rounded"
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
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200">
                    <div className="flex justify-between items-start mb-4">
                        <div>
                            <h3 className="font-bold text-lg text-slate-800">{selectedDevice.model_name}</h3>
                            <div className="text-slate-500 text-sm font-mono mt-1">SN: {selectedDevice.serial_number}</div>
                        </div>
                        <div className="flex gap-2">
                             {renderStatusPill(selectedDevice.status_name, selectedDevice.status_id, 'sm')}
                            <button onClick={() => setIsEditMode(!isEditMode)} className="p-1 text-blue-600 hover:bg-blue-100 rounded">
                                <Edit size={16} />
                            </button>
                        </div>
                    </div>
                    
                    {isEditMode ? (
                        <div className="space-y-3 bg-white p-3 rounded border border-slate-200">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">当前位置</label>
                                <input 
                                    className="w-full border border-slate-300 rounded px-2 py-1 text-sm bg-white text-slate-900"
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
                                <button onClick={handleSave} className="bg-blue-600 text-white px-3 py-1 rounded text-sm hover:bg-blue-700">保存更改</button>
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* 基本信息区块 - Requirements: 6.1, 6.6 */}
                            <div className="grid grid-cols-2 gap-4 text-sm">
                                <div>
                                    <span className="text-slate-400 block text-xs uppercase tracking-wide">型号代码</span>
                                    <span className="text-slate-700 font-medium">{selectedDevice.model_code}</span>
                                </div>
                                <div>
                                    <span className="text-slate-400 block text-xs uppercase tracking-wide">当前位置</span>
                                    <span className="text-slate-700 font-medium">{selectedDevice.location || 'N/A'}</span>
                                </div>
                                <div>
                                    <span className="text-slate-400 block text-xs uppercase tracking-wide">安装日期</span>
                                    <span className="text-slate-700 font-medium">{selectedDevice.install_date || '-'}</span>
                                </div>
                                <div>
                                    <span className="text-slate-400 block text-xs uppercase tracking-wide">维保到期</span>
                                    <div className="flex items-center gap-2">
                                        <span className="text-slate-700 font-medium">{selectedDevice.warranty_end_date || '-'}</span>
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
                    <h4 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                        <Clock size={16} /> 
                        历史追溯
                    </h4>
                    
                    {isHistoryLoading ? (
                        <div className="text-center py-8 text-slate-400 flex justify-center items-center gap-2">
                            <Loader2 className="animate-spin" size={16} /> 加载历史记录...
                        </div>
                    ) : (
                        <div className="relative pl-6 border-l-2 border-slate-100 space-y-8 ml-3">
                            {history.length === 0 && (
                                <div className="text-sm text-slate-400 italic">暂无历史记录</div>
                            )}
                            {history.map((event, idx) => {
                                const Icon = getTimelineIcon(event.type);
                                return (
                                    <div key={idx} className="relative">
                                        <div className="absolute -left-[31px] bg-white border-2 border-slate-200 rounded-full p-1 text-slate-500">
                                            <Icon size={14} />
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <span className="text-xs font-mono text-slate-400">{event.date}</span>
                                            <span className="text-sm font-bold text-slate-800">{event.title}</span>
                                            <span className="text-sm text-slate-600 bg-slate-50 p-2 rounded border border-slate-100 inline-block">
                                                {event.description}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        )}
      </Modal>
    </div>
  );
};
