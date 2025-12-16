
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { api, generateCode } from '../services/api';
import { ReturnOrder, Company, Device, EnumItem, SortState, EntityType } from '../types';
import { getColorMap } from './colorUtils';
import { Search, Plus, RotateCcw, CheckSquare, ArrowRightLeft, FileCheck, Lock, Filter } from 'lucide-react';
import { Modal } from './Modal';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';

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

export const ReturnList: React.FC = () => {
  const [returns, setReturns] = useState<ReturnOrder[]>([]);
  const [customers, setCustomers] = useState<Company[]>([]);
  const [availableDevices, setAvailableDevices] = useState<Device[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Enum dictionaries for return type & status
  const [returnTypeItems, setReturnTypeItems] = useState<EnumItem[]>([]);
  const [returnStatusMap, setReturnStatusMap] = useState<Record<string, EnumItem>>({});
  const [enums, setEnums] = useState<Record<string, EnumItem[]>>({});

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const { columns, filters, sortData, filterData } = useDynamicColumns({ entityType: 'RETURN' });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showFilterPanel, setShowFilterPanel] = useState(false);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [processModalOpen, setProcessModalOpen] = useState(false);
  const [selectedReturn, setSelectedReturn] = useState<ReturnOrder | null>(null);

  // Forms
  const [createForm, setCreateForm] = useState({
      rma_no: '',
      customerId: 0,
      deviceSn: '',
      type: 'REFUND' as 'REFUND' | 'REPLACEMENT',
      reason: '',
      custom_fields: {} as Record<string, any>
  });

  const [processForm, setProcessForm] = useState({
      result: 'OK' as 'OK' | 'DAMAGED',
      replacementSn: ''
  });

  const loadData = () => {
    setIsLoading(true);
    Promise.all([api.getReturnOrders(), api.getCompanies()]).then(([ret, comps]) => {
      setReturns(ret);
      setCustomers(comps.filter(c => c.type_code === 'CUSTOMER'));
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, []);

  // Load enum dictionaries for RETURN_TYPE and RETURN_STATUS
  useEffect(() => {
    api.getEnums()
      .then(allEnums => {
        const type = allEnums.find(e => e.code === 'RETURN_TYPE');
        const status = allEnums.find(e => e.code === 'RETURN_STATUS');

        if (type) setReturnTypeItems(type.items);
        if (status) {
          const map: Record<string, EnumItem> = {};
          status.items.forEach(i => {
            map[i.id] = i;
          });
          setReturnStatusMap(map);
        }
        // 构建枚举映射表供动态列使用
        const enumMap: Record<string, EnumItem[]> = {};
        allEnums.forEach(e => { enumMap[e.code] = e.items; });
        setEnums(enumMap);
      })
      .catch(() => {
        // ignore and rely on hard-coded fallbacks
      });
  }, []);

  // Fetch available replacement devices when processing a replacement
  useEffect(() => {
    if (processModalOpen && selectedReturn?.type === 'REPLACEMENT') {
         // In real app, we would filter by the SAME product model. 
         // Here we fetch all and let user pick, or we could fetch by ID if we had it handy in the object.
         // Let's approximate:
         api.getDevices().then(res => {
            // Filter: In Stock and Matches Model Name (Loose check for mock)
            // Fix: 使用 status_id 而不是 status_name 进行过滤，确保枚举一致性
            setAvailableDevices(res.data.filter(d => d.status_id === 'STOCK' && d.model_name === selectedReturn.product_model_name));
         });
    }
  }, [processModalOpen, selectedReturn]);

  const openCreate = () => {
      setCreateForm({
          rma_no: generateCode('TH'),
          customerId: 0, deviceSn: '', type: 'REFUND', reason: '', custom_fields: {}
      });
      setCreateModalOpen(true);
  }

  const handleCreate = async (e: React.FormEvent) => {
      e.preventDefault();
      try {
          await api.createReturnOrder(createForm);
          setCreateModalOpen(false);
          loadData();
      } catch (err) {
          alert("Error: Ensure Device SN exists.");
      }
  };

  const handleProcess = async () => {
      if (!selectedReturn) return;
      if (selectedReturn.type === 'REPLACEMENT' && !processForm.replacementSn) {
          alert("Please select a replacement device to ship out.");
          return;
      }
      try {
          await api.processReturn(selectedReturn.id, {
              result: processForm.result,
              replacementDeviceSn: processForm.replacementSn
          });
          setProcessModalOpen(false);
          loadData();
      } catch (err) {
          alert("Processing failed.");
      }
  };

  const openProcess = (item: ReturnOrder) => {
      setSelectedReturn(item);
      setProcessForm({ result: 'OK', replacementSn: '' });
      setProcessModalOpen(true);
  };

  const getStatusBadge = (status: string) => {
      const item = returnStatusMap[status];
	      if (item) {
	          const color = item.color || 'slate';
	          const c = getColorMap(color);
	          return (
	              <span
	                  className="px-2 py-1 rounded-full text-xs font-medium border"
	                  style={{ backgroundColor: c.bg100, color: c.text800, borderColor: c.border200 }}
	              >
	                  {item.label}
	              </span>
	          );
	      }

      switch(status) {
          case 'PENDING': return <span className="bg-amber-100 text-amber-800 px-2 py-1 rounded-full text-xs font-medium border border-amber-200">待处理</span>;
          case 'COMPLETED': return <span className="bg-emerald-100 text-emerald-800 px-2 py-1 rounded-full text-xs font-medium border border-emerald-200">已完成</span>;
          default: return <span className="bg-slate-100 text-slate-800 px-2 py-1 rounded-full text-xs font-medium">未知</span>;
      }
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
  const processedReturns = useMemo(() => {
    let result = [...returns];
    result = filterData(result, dynamicFilterValues);
    result = sortData(result, dynamicSort);
    return result;
  }, [returns, dynamicFilterValues, dynamicSort, filterData, sortData]);

  const getTypeBadge = (type: string) => {
      const item = returnTypeItems.find(i => i.id === type);
      const label = item?.label || (type === 'REFUND' ? '退款' : '换货');
      const isRefund = type === 'REFUND';
      const Icon = isRefund ? RotateCcw : ArrowRightLeft;
      const colorClass = isRefund ? 'text-slate-600' : 'text-blue-600';

      return (
        <span className={`flex items-center gap-1 text-xs font-bold ${colorClass}`}>
          <Icon size={12}/> {label}
        </span>
      );
  };

  return (
    <div className="space-y-6">
       <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">退货管理 (RMA)</h1>
          <p className="text-slate-500">处理客户退货申请，执行入库检查及退款或补发流程。</p>
        </div>
        <button 
            onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors shadow-sm"
        >
            <Plus size={18} />
            新建退货单
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        {/* 工具栏 - 动态筛选按钮 */}
        <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-end gap-4">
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
              <th className="px-6 py-4">RMA 编号</th>
              <th className="px-6 py-4">类型</th>
              <th className="px-6 py-4">客户</th>
              <th className="px-6 py-4">退回设备 (SN)</th>
              <th className="px-6 py-4">申请原因</th>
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
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
               <tr><td colSpan={7 + columns.length} className="px-6 py-8 text-center text-slate-400">加载退货单中...</td></tr>
            ) : processedReturns.length === 0 ? (
               <tr><td colSpan={7 + columns.length} className="px-6 py-8 text-center text-slate-400">暂无退货记录。</td></tr>
            ) : (
              processedReturns.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4 font-mono font-medium text-slate-900">{item.rma_no}</td>
                  <td className="px-6 py-4">{getTypeBadge(item.type)}</td>
                  <td className="px-6 py-4">{item.customer_name}</td>
                  <td className="px-6 py-4 font-mono text-slate-600">{item.device_sn}</td>
                  <td className="px-6 py-4 text-slate-500 max-w-xs truncate">{item.reason}</td>
                  <td className="px-6 py-4">{getStatusBadge(item.status)}</td>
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
                    {item.status === 'PENDING' ? (
                        <button 
                            onClick={() => openProcess(item)}
                            className="text-blue-600 hover:text-blue-800 font-medium text-xs bg-blue-50 px-3 py-1.5 rounded hover:bg-blue-100 border border-blue-200"
                        >
                            处理 / 入库
                        </button>
                    ) : (
                         <button 
                            onClick={() => {
                                setSelectedReturn(item);
                                setProcessModalOpen(true);
                            }}
                            className="text-slate-500 hover:text-slate-800 font-medium text-xs px-2"
                        >
                            详情
                        </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      {/* CREATE MODAL */}
      <Modal isOpen={createModalOpen} onClose={() => setCreateModalOpen(false)} title="新建 RMA 申请">
        <form id="createRMA" onSubmit={handleCreate} className="space-y-4">
             <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">RMA 单号</label>
                <div className="relative">
                    <input 
                        type="text" 
                        value={createForm.rma_no}
                        readOnly
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                    />
                    <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"/>
                </div>
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">退货类型</label>
                <div className="grid grid-cols-2 gap-4">
                    {(returnTypeItems.length ? returnTypeItems : [
                        { id: 'REFUND', label: '退货退款', color: 'slate' },
                        { id: 'REPLACEMENT', label: '退货补发(换货)', color: 'slate' },
                    ]).map(item => {
                        const isRefund = item.id === 'REFUND';
                        const selected = createForm.type === item.id;
                        const Icon = isRefund ? RotateCcw : ArrowRightLeft;
                        return (
                            <label
                                key={item.id}
                                className={`border rounded-lg p-3 cursor-pointer flex items-center justify-center gap-2 ${selected ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-500' : 'border-slate-200'}`}
                            >
                                <input
                                    type="radio"
                                    name="rmaType"
                                    className="hidden"
                                    onClick={() => setCreateForm({ ...createForm, type: item.id as 'REFUND' | 'REPLACEMENT' })}
                                />
                                <Icon size={16} /> {item.label}
                            </label>
                        );
                    })}
                </div>
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">客户</label>
                <select 
                    required className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                    value={createForm.customerId} onChange={e => setCreateForm({...createForm, customerId: Number(e.target.value)})}
                >
                    <option value={0}>选择客户...</option>
                    {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">退回设备 SN</label>
                <input 
                    required type="text" className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900" placeholder="输入客户退回的 SN"
                    value={createForm.deviceSn} onChange={e => setCreateForm({...createForm, deviceSn: e.target.value})}
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">申请原因</label>
                <textarea 
                    required className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900" rows={3}
                    value={createForm.reason} onChange={e => setCreateForm({...createForm, reason: e.target.value})}
                />
            </div>

            <DynamicFieldRenderer 
                entityType="RETURN"
                values={createForm.custom_fields}
                onChange={(key, val) => setCreateForm(prev => ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}))}
                location="FORM_CREATE"
                record={createForm}
            />

        </form>
        <div className="mt-6 flex justify-end gap-3">
             <button type="button" onClick={() => setCreateModalOpen(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm">取消</button>
             <button type="submit" form="createRMA" className="px-4 py-2 bg-orange-600 text-white rounded-lg font-medium text-sm hover:bg-orange-700">提交申请</button>
        </div>
      </Modal>

      {/* PROCESS / DETAIL MODAL */}
      <Modal isOpen={processModalOpen} onClose={() => setProcessModalOpen(false)} title="RMA 详情与处理">
         {selectedReturn && (
             <div className="space-y-6">
                 <div className="bg-slate-50 p-4 rounded-lg text-sm border border-slate-200">
                     <p><span className="text-slate-500">RMA 编号:</span> <span className="font-mono font-bold">{selectedReturn.rma_no}</span></p>
                     <p><span className="text-slate-500">退回设备:</span> {selectedReturn.product_model_name} (SN: {selectedReturn.device_sn})</p>
                     <p><span className="text-slate-500">处理类型:</span> <span className="font-bold text-blue-600">{selectedReturn.type === 'REFUND' ? '退款' : '换货补发'}</span></p>
                 </div>

                 {/* 基本信息区块 - Requirements: 6.4, 6.6 */}
                 <DetailCustomFields
                    entityType="RETURN"
                    record={selectedReturn}
                    location="DETAIL_BASIC"
                 />
                 
                 {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
                 <ExtendedInfoSection
                    entityType="RETURN"
                    record={selectedReturn}
                 />

                 {selectedReturn.status === 'PENDING' ? (
                     <div className="space-y-4 pt-4 border-t border-slate-100">
                         <h3 className="font-bold text-slate-900">执行处理</h3>
                         <div>
                             <label className="block text-sm font-medium text-slate-700 mb-2">1. 收货质检结果 (设备入库)</label>
                             <select 
                                className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                                value={processForm.result}
                                onChange={(e) => setProcessForm({...processForm, result: e.target.value as any})}
                             >
                                 <option value="OK">完好 / 可再销售 (Return to Stock)</option>
                                 <option value="DAMAGED">损坏 / 待修报废 (To Repair/Scrap)</option>
                             </select>
                         </div>

                         {selectedReturn.type === 'REPLACEMENT' && (
                             <div className="pt-4 border-t border-slate-100">
                                <label className="block text-sm font-medium text-slate-700 mb-2">2. 选择换货发出的新设备 (Outbound)</label>
                                {availableDevices.length > 0 ? (
                                    <select 
                                        className="w-full px-3 py-2 border border-blue-300 rounded-lg outline-none bg-blue-50 text-blue-900"
                                        value={processForm.replacementSn}
                                        onChange={(e) => setProcessForm({...processForm, replacementSn: e.target.value})}
                                    >
                                        <option value="">请选择库存设备...</option>
                                        {availableDevices.map(d => (
                                            <option key={d.id} value={d.serial_number}>{d.serial_number} (Location: {d.location})</option>
                                        ))}
                                    </select>
                                ) : (
                                    <div className="text-red-500 text-sm flex items-center gap-2">
                                        <FileCheck size={16}/> 警告: 库存中没有同型号的可用设备!
                                    </div>
                                )}
                             </div>
                         )}

                         <div className="mt-4 flex justify-end gap-3">
                            <button onClick={() => setProcessModalOpen(false)} className="px-4 py-2 text-slate-500 hover:bg-slate-50 rounded-lg">取消</button>
                            <button onClick={handleProcess} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium shadow-sm">
                                确认入库 {selectedReturn.type === 'REPLACEMENT' && '& 发货'}
                            </button>
                        </div>
                     </div>
                 ) : (
                     <div className="bg-emerald-50 text-emerald-700 p-4 rounded-lg text-center font-medium border border-emerald-100">
                         该退货单已处理完成 ({selectedReturn.inspection_result})
                     </div>
                 )}
             </div>
         )}
      </Modal>
    </div>
  );
};
