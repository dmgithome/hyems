
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Can } from './Can';
import { api, generateCode } from '../services/api';
import { ReturnOrder, Company, EnumItem, SortState, EntityType, TerminalCustomer, SalesContract, SalesContractLine, calculateSuggestedDeduction } from '../types';
import { getColorMap } from './colorUtils';
import { Search, Plus, RotateCcw, CheckSquare, ArrowRightLeft, Lock, Filter, FileText, Package, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from './Modal';
import { CompanyComboSelect } from './CompanyComboSelect';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { useCan, useStore } from '../store/useStore';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from './SerialInput';
import { DevicePickerDialog } from './DevicePickerDialog';
import { PromptModal, usePrompt, WarehouseSelect } from './warehouse/common';
import { StockReversalModal } from './finance/StockReversalModal';
import { SCRAP_STATUS_LABELS } from '../shared/domain/inventory';
import type { SerialLookupRow } from '../shared/domain/serialEntry';
import {
  validateOptionalNonNegativeAmount,
  validateReturnQuantityAgainstShipped,
} from '../shared/domain/business';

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

export const ReturnList: React.FC = () => {
  const [returns, setReturns] = useState<ReturnOrder[]>([]);
  const [customers, setCustomers] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  // 退回设备（WP4）：扫码或输入 SN，查到后带出客户、医院、销售合同与物料（仍可修改）
  const [returnedState, setReturnedState] = useState<SerialEntryState | null>(null);
  const [returnedDevice, setReturnedDevice] = useState<SerialLookupRow | null>(null);
  // 换货设备：同一物料、可用的在库设备（扫码或从库存中选）
  const [returnedProduct, setReturnedProduct] = useState<{ id: number; name: string } | null>(null);
  const [replacementState, setReplacementState] = useState<SerialEntryState | null>(null);
  const [pickingReplacement, setPickingReplacement] = useState(false);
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
  const returnsRefreshVersion = useStore((state) => state.refreshVersions.returns);
  const canReverseStock = useCan('stock.reverse');
  // 收错时冲红退货入库单（退货单回到待收货）
  const [reversingDocId, setReversingDocId] = useState<number | null>(null);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [processModalOpen, setProcessModalOpen] = useState(false);
  const [selectedReturn, setSelectedReturn] = useState<ReturnOrder | null>(null);
  // 收货（经库存账进待检区）：检验合格后放入的仓库
  const [receiveTarget, setReceiveTarget] = useState<ReturnOrder | null>(null);
  const [receiveForm, setReceiveForm] = useState<{ warehouse_id: number | null; remarks: string }>({ warehouse_id: null, remarks: '' });
  const [receiving, setReceiving] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [prompt, ask] = usePrompt();

  // Forms
  // 销售合同关联状态 - Requirements: 1.1, 1.2
  const [customerSalesContracts, setCustomerSalesContracts] = useState<SalesContract[]>([]);
  const [contractLines, setContractLines] = useState<SalesContractLine[]>([]);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [linesLoading, setLinesLoading] = useState(false);

  const [createForm, setCreateForm] = useState({
      rma_no: '',
      customerId: 0,
      terminalCustomerId: 0,
      deviceSn: '',
      type: 'REFUND' as 'REFUND' | 'REPLACEMENT',
      reason: '',
      custom_fields: {} as Record<string, any>,
      // 合同关联字段 - Requirements: 1.1, 1.2, 1.3
      sales_contract_id: 0,
      contract_line_id: 0,
      return_quantity: 1,
      suggested_deduction: 0
  });

  const [processForm, setProcessForm] = useState({
      result: 'OK' as 'OK' | 'DAMAGED',
      replacementSn: '',
      // 抵扣金额调整字段 - Requirements: 2.2
      actual_deduction: 0,
      deduction_reason: '',
      // 合格放入的仓库（默认收货时选的）；损坏时的检验说明（写入报废单鉴定意见）
      target_warehouse_id: null as number | null,
      inspection_note: ''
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
  }, [returnsRefreshVersion]);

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

  // 换货：查退回设备的物料，换货设备只能选同一物料
  useEffect(() => {
    if (!processModalOpen || selectedReturn?.type !== 'REPLACEMENT') {
      setReturnedProduct(null);
      return;
    }
    let cancelled = false;
    api.lookupDevices([selectedReturn.device_sn], { mode: 'any' })
      .then(({ results }) => {
        const r = results[0];
        if (!cancelled) setReturnedProduct(r?.found && r.product_id ? { id: r.product_id, name: r.product_name ?? selectedReturn.product_model_name ?? '' } : null);
      })
      .catch(() => { if (!cancelled) setReturnedProduct(null); });
    return () => { cancelled = true; };
  }, [processModalOpen, selectedReturn]);

  /** 退回设备查到后：带出客户、终端客户、销售合同（用户仍可修改） */
  const applyReturnedDevice = (row: SerialLookupRow | null) => {
    setReturnedDevice(row);
    if (!row || !row.found) return;
    setCreateForm((prev) => ({
      ...prev,
      customerId: row.customer_id ?? prev.customerId,
      terminalCustomerId: row.terminal_customer_id ?? (row.customer_id && row.customer_id !== prev.customerId ? 0 : prev.terminalCustomerId),
      sales_contract_id: row.sales_contract_id ?? prev.sales_contract_id,
      contract_line_id: row.sales_contract_id && row.sales_contract_id !== prev.sales_contract_id ? 0 : prev.contract_line_id,
    }));
  };

  // 合同明细加载后：按退回设备的物料自动选中明细行
  useEffect(() => {
    if (!returnedDevice?.product_id || createForm.contract_line_id || createForm.sales_contract_id !== returnedDevice.sales_contract_id) return;
    const line = contractLines.find((l) => l.product_model_id === returnedDevice.product_id);
    if (line) setCreateForm((prev) => ({ ...prev, contract_line_id: line.id, return_quantity: 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractLines, returnedDevice]);

  const openCreate = () => {
      setCreateForm({
          rma_no: generateCode('TH'),
          customerId: 0, terminalCustomerId: 0, deviceSn: '', type: 'REFUND', reason: '', custom_fields: {},
          sales_contract_id: 0, contract_line_id: 0, return_quantity: 1, suggested_deduction: 0
      });
      setCustomerSalesContracts([]);
      setContractLines([]);
      setReturnedDevice(null);
      setReturnedState(null);
      setCreateModalOpen(true);
  }

  useEffect(() => {
    if (!createModalOpen) return;
    if (!createForm.customerId) {
      setTerminalCustomers([]);
      setCustomerSalesContracts([]);
      return;
    }
    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(createForm.customerId)
      .then(list => {
        setTerminalCustomers(list);
        if (list.length === 1) {
          setCreateForm(prev => (prev.terminalCustomerId === 0 || !list.some(t => t.id === prev.terminalCustomerId))
            ? { ...prev, terminalCustomerId: list[0].id }
            : prev);
        }
      })
      .catch(() => setTerminalCustomers([]))
      .finally(() => setTerminalCustomersLoading(false));
    
    // 加载客户的销售合同列表 - Requirements: 1.1
    setContractsLoading(true);
    api.getCustomerSalesContracts(createForm.customerId)
      .then(list => setCustomerSalesContracts(list))
      .catch(() => setCustomerSalesContracts([]))
      .finally(() => setContractsLoading(false));
  }, [createModalOpen, createForm.customerId]);

  // 加载销售合同明细行 - Requirements: 1.2
  useEffect(() => {
    if (!createModalOpen) return;
    if (!createForm.sales_contract_id) {
      setContractLines([]);
      return;
    }
    setLinesLoading(true);
    api.getContractLinesForReturn(createForm.sales_contract_id)
      .then(list => setContractLines(list))
      .catch(() => setContractLines([]))
      .finally(() => setLinesLoading(false));
  }, [createModalOpen, createForm.sales_contract_id]);

  // 自动计算建议抵扣金额 - Requirements: 1.3
  useEffect(() => {
    if (!createForm.contract_line_id || !createForm.return_quantity) {
      setCreateForm(prev => ({ ...prev, suggested_deduction: 0 }));
      return;
    }
    const selectedLine = contractLines.find(l => l.id === createForm.contract_line_id);
    if (selectedLine) {
      const deduction = calculateSuggestedDeduction(selectedLine.unit_price, createForm.return_quantity);
      setCreateForm(prev => ({ ...prev, suggested_deduction: deduction }));
    }
  }, [createForm.contract_line_id, createForm.return_quantity, contractLines]);

	  const handleCreate = async (e: React.FormEvent) => {
	      e.preventDefault();
	      try {
	          if (!createForm.customerId) return toast.error('请选择客户');
	          if (!createForm.terminalCustomerId) return toast.error('请选择终端客户');
            const snBlock = serialEntryBlockMessage(returnedState, '设备 SN');
            if (snBlock) return toast.error(snBlock);
            if (!createForm.deviceSn.trim()) return toast.error('请输入设备 SN');
            if (createForm.sales_contract_id && createForm.contract_line_id) {
              const selectedLine = contractLines.find((line) => line.id === createForm.contract_line_id);
              if (!selectedLine) {
                toast.error('请选择有效的合同明细行');
                return;
              }
              const quantityViolations = validateReturnQuantityAgainstShipped(createForm.return_quantity, selectedLine.shipped_quantity);
              if (quantityViolations.length > 0) {
                toast.error(quantityViolations[0].message);
                return;
              }
            }
	          
	          // 构建请求数据，包含合同关联字段 - Requirements: 1.4
          const requestData: any = {
            rma_no: createForm.rma_no,
            customerId: createForm.customerId,
            terminalCustomerId: createForm.terminalCustomerId,
            deviceSn: createForm.deviceSn,
            type: createForm.type,
            reason: createForm.reason,
            custom_fields: createForm.custom_fields
          };
          
          // 添加合同关联字段（如果选择了合同）
          if (createForm.sales_contract_id) {
            requestData.sales_contract_id = createForm.sales_contract_id;
            if (createForm.contract_line_id) {
              requestData.contract_line_id = createForm.contract_line_id;
              requestData.return_quantity = createForm.return_quantity;
            }
          }
          
          await api.createReturnOrder(requestData);
          setCreateModalOpen(false);
          loadData();
          toast.success('退货单创建成功');
      } catch (err: any) {
          toast.error(err?.message || '创建失败：请确认设备 SN 存在且状态允许退货');
      }
  };

  const openReceive = (item: ReturnOrder) => {
      setReceiveTarget(item);
      setReceiveForm({ warehouse_id: null, remarks: '' });
  };

  const handleReceive = async () => {
      if (!receiveTarget) return;
      setReceiving(true);
      try {
          const r = await api.receiveReturn(receiveTarget.id, { warehouse_id: receiveForm.warehouse_id, remarks: receiveForm.remarks.trim() || undefined });
          setReceiveTarget(null);
          loadData();
          toast.success(`已收货，退货入库单 ${r.receive_doc_no ?? ''}，设备在待检区`);
      } catch (err: any) {
          toast.error(err?.message || '收货失败');
      } finally {
          setReceiving(false);
      }
  };

  const askCancel = (item: ReturnOrder) => ask({
      title: `取消退货申请 ${item.rma_no}`,
      label: '取消原因',
      placeholder: '如：客户不退了、登记错误',
      confirmText: '取消申请',
      danger: true,
      hint: '只能取消还没收货的退货申请；设备与库存不受影响。',
      onSubmit: async (reason) => {
          await api.cancelReturn(item.id, reason);
          loadData();
          toast.success('退货申请已取消');
      },
  });

	  const handleProcess = async () => {
	      if (!selectedReturn) return;
	      const replacementBlock = selectedReturn.type === 'REPLACEMENT' ? serialEntryBlockMessage(replacementState, '换货设备 SN') : null;
	      if (replacementBlock) {
	          toast.error(replacementBlock);
	          return;
	      }
	      if (selectedReturn.type === 'REPLACEMENT' && !processForm.replacementSn) {
	          toast.error('请选择换货发出的新设备');
	          return;
	      }
        if (selectedReturn.type === 'REFUND' && selectedReturn.sales_contract_id) {
          const deductionViolations = validateOptionalNonNegativeAmount(processForm.actual_deduction, {
            field: 'actual_deduction',
            label: '实际抵扣金额',
          });
          if (deductionViolations.length > 0) {
            toast.error(deductionViolations[0].message);
            return;
          }
        }
	      try {
          // 构建请求数据 - Requirements: 2.2, 3.1, 3.2
          const requestData: any = {
              result: processForm.result,
              replacementDeviceSn: processForm.replacementSn
          };
          if (processForm.result === 'OK' && processForm.target_warehouse_id) requestData.target_warehouse_id = processForm.target_warehouse_id;
          if (processForm.inspection_note.trim()) requestData.inspection_note = processForm.inspection_note.trim();
          
          // 退货退款类型：添加抵扣金额和调整原因 - Requirements: 2.2
          if (selectedReturn.type === 'REFUND' && selectedReturn.sales_contract_id) {
              requestData.actual_deduction = processForm.actual_deduction;
              if (processForm.deduction_reason) {
                  requestData.deduction_reason = processForm.deduction_reason;
              }
          }
          
          setProcessing(true);
          const r = await api.processReturn(selectedReturn.id, requestData);
          setProcessModalOpen(false);
          loadData();
          const docs = [r.process_doc_no, r.scrap ? `报废单 ${r.scrap.scrap_no}（${SCRAP_STATUS_LABELS[r.scrap.status as keyof typeof SCRAP_STATUS_LABELS] ?? r.scrap.status}）` : null, r.replacement_doc_no ? `换货出库 ${r.replacement_doc_no}` : null].filter(Boolean);
          toast.success(`退货处理完成${docs.length ? `：${docs.join('，')}` : ''}`);
      } catch (err: any) {
          toast.error(err?.message || '处理失败');
      } finally {
          setProcessing(false);
      }
  };

  const openProcess = (item: ReturnOrder) => {
      setSelectedReturn(item);
      // 初始化处理表单，使用建议抵扣金额作为默认值 - Requirements: 2.2
      setProcessForm({ 
          result: 'OK', 
          replacementSn: '',
          actual_deduction: item.suggested_deduction || 0,
          deduction_reason: '',
          target_warehouse_id: item.target_warehouse_id ?? null,
          inspection_note: ''
      });
      setProcessModalOpen(true);
  };

  const getStatusBadge = (status: string) => {
      const item = returnStatusMap[status];
	      if (item) {
	          const color = item.color || 'neutral';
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
          case 'PENDING': return <span className="bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)] px-2 py-1 rounded-full text-xs font-medium border border-[var(--ew-outline-soft)]">待处理</span>;
          case 'RECEIVED': return <span className="bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] px-2 py-1 rounded-full text-xs font-medium border border-[var(--ew-outline-soft)]">已收货待检</span>;
          case 'COMPLETED': return <span className="bg-[var(--ew-primary-tint)] text-[var(--ew-primary)] px-2 py-1 rounded-full text-xs font-medium border border-[var(--ew-outline-soft)]">已完成</span>;
          case 'CANCELLED': return <span className="bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] px-2 py-1 rounded-full text-xs font-medium border border-[var(--ew-outline-soft)]">已取消</span>;
          default: return <span className="bg-[var(--ew-surface-container)] text-[var(--ew-text-primary)] px-2 py-1 rounded-full text-xs font-medium">未知</span>;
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
      const colorClass = isRefund ? 'text-[var(--ew-text-secondary)]' : 'text-[var(--ew-secondary)]';

      return (
        <span className={`flex items-center gap-1 text-xs font-bold ${colorClass}`}>
          <Icon size={12}/> {label}
        </span>
      );
  };

  return (
    <div className="space-y-6">
       <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">退货管理</div>
          <h1 className="ew-page-title">退货管理 (RMA)</h1>
          <p className="ew-page-subtitle">登记客户退货申请；货到后收货进待检区，按检验结果入库或报废，退款抵扣或换货发出。</p>
        </div>
        <Can perm="return.edit">
          <button
              onClick={openCreate}
              className="ew-btn-primary"
          >
              <Plus size={18} />
              新建退货单
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        {/* 工具栏 - 动态筛选按钮 */}
        <div className="p-4 border-b" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          <div className="ew-table-toolbar">
            <div />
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
          </div>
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
              <th className="px-6 py-4">RMA 编号</th>
              <th className="px-6 py-4">类型</th>
                <th className="px-6 py-4">客户</th>
                <th className="px-6 py-4">终端客户</th>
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
          <tbody>
            {isLoading ? (
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载退货单中...</td></tr>
            ) : processedReturns.length === 0 ? (
               <tr><td colSpan={8 + columns.length} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无退货记录。</td></tr>
            ) : (
              processedReturns.map((item) => (
                <tr key={item.id}>
                  <td className="px-6 py-4 font-mono font-medium text-[var(--ew-text-primary)]">{item.rma_no}</td>
                  <td className="px-6 py-4">{getTypeBadge(item.type)}</td>
                  <td className="px-6 py-4">{item.customer_name}</td>
                  <td className="px-6 py-4">{(item as any).terminal_customer_name || '-'}</td>
                  <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{item.device_sn}</td>
                  <td className="px-6 py-4 text-[var(--ew-text-muted)] max-w-xs truncate">{item.reason}</td>
                  <td className="px-6 py-4">
                    {getStatusBadge(item.status)}
                    {item.status === 'RECEIVED' && item.device_warehouse_name && <div className="text-xs text-[var(--ew-text-muted)] mt-1">设备在{item.device_warehouse_name}</div>}
                    {item.scrap_no && <div className="text-xs text-[var(--ew-text-muted)] mt-1">报废单 {item.scrap_no}（{SCRAP_STATUS_LABELS[item.scrap_status as keyof typeof SCRAP_STATUS_LABELS] ?? item.scrap_status}）</div>}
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
                  <td className="px-6 py-4 text-right whitespace-nowrap">
                    {item.status === 'PENDING' ? (
                        <div className="inline-flex gap-2">
                            <Can perm="return.edit">
                                <button onClick={() => askCancel(item)} className="ew-btn-outline ew-btn-sm">取消</button>
                            </Can>
                            <Can perm="return.process">
                                <button onClick={() => openReceive(item)} className="ew-btn-primary ew-btn-sm">
                                    <Package size={13} />收货
                                </button>
                            </Can>
                        </div>
                    ) : item.status === 'RECEIVED' ? (
                        <Can perm="return.process">
                            <button 
                                onClick={() => openProcess(item)}
                                className="ew-btn-primary ew-btn-sm"
                            >
                                检验处理
                            </button>
                        </Can>
                    ) : (
                         <button 
                            onClick={() => {
                                setSelectedReturn(item);
                                setProcessModalOpen(true);
                            }}
                            className="ew-btn-outline ew-btn-sm"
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
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">RMA 单号</label>
                <div className="relative">
                    <input 
                        type="text" 
                        value={createForm.rma_no}
                        readOnly
                        className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                    />
                    <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                </div>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">退货类型</label>
                <div className="grid grid-cols-2 gap-4">
                    {(returnTypeItems.length ? returnTypeItems : [
                        { id: 'REFUND', label: '退货退款', color: 'neutral' },
                        { id: 'REPLACEMENT', label: '退货补发(换货)', color: 'neutral' },
                    ]).map(item => {
                        const isRefund = item.id === 'REFUND';
                        const selected = createForm.type === item.id;
                        const Icon = isRefund ? RotateCcw : ArrowRightLeft;
                        return (
                            <label
                                key={item.id}
                                className={`border rounded-lg p-3 cursor-pointer flex items-center justify-center gap-2 ${selected ? 'border-[var(--ew-secondary)] bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] ring-1 ring-[var(--ew-secondary)]' : 'border-[var(--ew-outline-soft)]'}`}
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
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                    退回设备 SN <span className="text-[var(--ew-error)]">*</span>
                </label>
                <SerialInput
                    single
                    value={createForm.deviceSn ? [createForm.deviceSn] : []}
                    onChange={(sns) => setCreateForm((prev) => ({ ...prev, deviceSn: sns[0] ?? '' }))}
                    onValidityChange={setReturnedState}
                    onResolved={applyReturnedDevice}
                    context={{ mode: 'returned' }}
                    placeholder="扫码或输入客户退回的 SN，自动带出客户、医院与销售合同"
                    autoFocus
                />
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                    客户 <span className="text-[var(--ew-error)]">*</span>
                </label>
                <CompanyComboSelect
                    companies={customers}
                    value={createForm.customerId}
                    placeholder="输入客户名称搜索选择..."
                    onChange={id => setCreateForm({
                        ...createForm,
                        customerId: id,
                        terminalCustomerId: 0,
                        sales_contract_id: 0,
                        contract_line_id: 0,
                        return_quantity: 1,
                        suggested_deduction: 0,
                    })}
                />
            </div>

            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                    终端客户 <span className="text-[var(--ew-error)]">*</span>
                </label>
                <select
                    required
                    className="ew-input"
                    value={createForm.terminalCustomerId}
                    disabled={!createForm.customerId || terminalCustomersLoading}
                    onChange={e => setCreateForm({ ...createForm, terminalCustomerId: Number(e.target.value) })}
                >
                    <option value={0} disabled>
                        {terminalCustomersLoading ? '加载中...' : (createForm.customerId ? '选择终端客户...' : '请先选择客户')}
                    </option>
                    {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
            </div>
            <div>
                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                    申请原因 <span className="text-[var(--ew-error)]">*</span>
                </label>
                <textarea 
                    required className="ew-input ew-textarea" rows={3}
                    placeholder="请描述退货或换货原因"
                    value={createForm.reason} onChange={e => setCreateForm({...createForm, reason: e.target.value})}
                />
            </div>

            {/* 销售合同关联区块 - Requirements: 1.1, 1.2, 1.3, 1.5 */}
            <div className="border-t border-[var(--ew-outline-soft)] pt-4 mt-4">
                <div className="flex items-center gap-2 mb-3">
                    <FileText size={16} className="text-[var(--ew-secondary)]" />
                    <span className="text-sm font-medium text-[var(--ew-text-secondary)]">关联销售合同（可选）</span>
                </div>
                
                {/* 销售合同选择 - Requirements: 1.1 */}
                <div className="mb-3">
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">销售合同</label>
                    <select
                        className="ew-input"
                        value={createForm.sales_contract_id}
                        disabled={!createForm.customerId || contractsLoading}
                        onChange={e => setCreateForm({
                            ...createForm, 
                            sales_contract_id: Number(e.target.value),
                            contract_line_id: 0,
                            return_quantity: 1,
                            suggested_deduction: 0
                        })}
                    >
                        <option value={0}>
                            {contractsLoading ? '加载中...' : (createForm.customerId ? '选择销售合同（可选）...' : '请先选择客户')}
                        </option>
                        {customerSalesContracts.map(c => (
                            <option key={c.id} value={c.id}>
                                {c.contract_no} - {c.project_name || c.terminal_customer_name || '未命名项目'} (¥{c.total_amount?.toLocaleString()})
                            </option>
                        ))}
                    </select>
                </div>

                {/* 合同明细行选择 - Requirements: 1.2 */}
                {createForm.sales_contract_id > 0 && (
                    <div className="mb-3">
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">合同明细行</label>
                        <select
                            className="ew-input"
                            value={createForm.contract_line_id}
                            disabled={linesLoading}
                            onChange={e => setCreateForm({
                                ...createForm, 
                                contract_line_id: Number(e.target.value),
                                return_quantity: 1
                            })}
                        >
                            <option value={0}>
                                {linesLoading ? '加载中...' : '选择明细行（可选）...'}
                            </option>
                            {contractLines.map(line => (
                                <option key={line.id} value={line.id}>
                                    {line.product_name} - 单价: ¥{line.unit_price?.toLocaleString()} / 已发货: {line.shipped_quantity}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* 退货数量和建议抵扣金额 - Requirements: 1.3 */}
                {createForm.contract_line_id > 0 && (
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">退货数量</label>
                            <input
                                type="number"
                                min={1}
                                max={contractLines.find(l => l.id === createForm.contract_line_id)?.shipped_quantity || 1}
                                className="ew-input"
                                value={createForm.return_quantity}
                                onChange={e => setCreateForm({...createForm, return_quantity: Math.max(1, Number(e.target.value))})}
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">建议抵扣金额</label>
                            <div className="relative">
                                <input
                                    type="text"
                                    readOnly
                                    className="ew-input ew-input-readonly font-mono pr-8"
                                    value={`¥ ${createForm.suggested_deduction.toLocaleString()}`}
                                />
                                <Package size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                            </div>
                            <p className="text-xs text-[var(--ew-text-muted)] mt-1">= 单价 × 退货数量（处理时可调整）</p>
                        </div>
                    </div>
                )}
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
             <button type="button" onClick={() => setCreateModalOpen(false)} className="px-4 py-2 text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)] rounded-lg font-medium text-sm">取消</button>
             <button type="submit" form="createRMA" className="px-4 py-2 bg-[var(--ew-tertiary)] text-[var(--ew-on-primary)] rounded-lg font-medium text-sm hover:brightness-110">提交申请</button>
        </div>
      </Modal>

      {/* PROCESS / DETAIL MODAL */}
      <Modal isOpen={processModalOpen} onClose={() => setProcessModalOpen(false)} title="RMA 详情与处理">
         {selectedReturn && (
             <div className="space-y-6">
                 <div className="bg-[var(--ew-surface-low)] p-4 rounded-lg text-sm border border-[var(--ew-outline-soft)]">
                     <p><span className="text-[var(--ew-text-muted)]">RMA 编号:</span> <span className="font-mono font-bold">{selectedReturn.rma_no}</span></p>
                     <p><span className="text-[var(--ew-text-muted)]">退回设备:</span> {selectedReturn.product_model_name} (SN: {selectedReturn.device_sn})</p>
                     <p><span className="text-[var(--ew-text-muted)]">处理类型:</span> <span className="font-bold text-[var(--ew-secondary)]">{selectedReturn.type === 'REFUND' ? '退款' : '换货补发'}</span></p>
                     <p><span className="text-[var(--ew-text-muted)]">设备现状:</span> {selectedReturn.device_status_name || '—'}{selectedReturn.device_warehouse_name ? `（${selectedReturn.device_warehouse_name}）` : ''}</p>
                 </div>

                 {/* 库存单据：收货（进待检区）→ 检验移库 / 报废单 → 换货出库 */}
                 {(selectedReturn.receive_doc_no || selectedReturn.process_doc_no || selectedReturn.scrap_no || selectedReturn.replacement_doc_no || selectedReturn.status === 'CANCELLED') && (
                     <div className="p-4 rounded-lg text-sm border border-[var(--ew-outline-soft)] space-y-1">
                         <div className="font-medium text-[var(--ew-text-secondary)] mb-1">库存单据</div>
                         {selectedReturn.receive_doc_no && <p><span className="text-[var(--ew-text-muted)]">退货入库（待检区）:</span> <span className="font-mono">{selectedReturn.receive_doc_no}</span>{selectedReturn.inbound_date ? ` · ${selectedReturn.inbound_date}` : ''}</p>}
                         {selectedReturn.target_warehouse_name && selectedReturn.status !== 'CANCELLED' && <p><span className="text-[var(--ew-text-muted)]">{selectedReturn.status === 'COMPLETED' ? '合格放入:' : '检验合格后放入:'}</span> {selectedReturn.target_warehouse_name}</p>}
                         {selectedReturn.process_doc_no && <p><span className="text-[var(--ew-text-muted)]">{selectedReturn.inspection_result === 'DAMAGED' ? '检验不合格（移入不合格区）:' : '检验合格入库:'}</span> <span className="font-mono">{selectedReturn.process_doc_no}</span></p>}
                         {selectedReturn.scrap_no && <p><span className="text-[var(--ew-text-muted)]">报废单:</span> <span className="font-mono">{selectedReturn.scrap_no}</span>（{SCRAP_STATUS_LABELS[selectedReturn.scrap_status as keyof typeof SCRAP_STATUS_LABELS] ?? selectedReturn.scrap_status}）</p>}
                         {selectedReturn.replacement_doc_no && <p><span className="text-[var(--ew-text-muted)]">换货出库:</span> <span className="font-mono">{selectedReturn.replacement_doc_no}</span>（{selectedReturn.replacement_sn}）</p>}
                         {selectedReturn.status === 'CANCELLED' && <p><span className="text-[var(--ew-text-muted)]">已取消:</span> {selectedReturn.cancel_reason || '—'}</p>}
                         {selectedReturn.status === 'RECEIVED' && selectedReturn.receive_doc_id && canReverseStock && (
                             <div className="pt-2">
                                 <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setReversingDocId(selectedReturn.receive_doc_id ?? null)}>收错了，冲红收货</button>
                             </div>
                         )}
                     </div>
                 )}

                 {/* 关联合同信息显示 - Requirements: 1.5, 2.5 */}
                 {selectedReturn.sales_contract_id && (
                     <div className="bg-[var(--ew-secondary-tint)] p-4 rounded-lg text-sm border border-[var(--ew-outline-soft)]">
                         <div className="flex items-center gap-2 mb-2">
                             <FileText size={16} className="text-[var(--ew-secondary)]" />
                             <span className="font-medium text-[var(--ew-secondary)]">关联销售合同</span>
                         </div>
                         <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                             <p><span className="text-[var(--ew-secondary)]">合同编号:</span> <span className="font-mono font-medium text-[var(--ew-secondary)]">{selectedReturn.sales_contract_no}</span></p>
                             {selectedReturn.return_quantity && (
                                 <p><span className="text-[var(--ew-secondary)]">退货数量:</span> <span className="font-medium text-[var(--ew-secondary)]">{selectedReturn.return_quantity}</span></p>
                             )}
                             {selectedReturn.unit_price !== undefined && selectedReturn.unit_price !== null && (
                                 <p><span className="text-[var(--ew-secondary)]">单价:</span> <span className="font-mono font-medium text-[var(--ew-secondary)]">¥ {selectedReturn.unit_price.toLocaleString()}</span></p>
                             )}
                             {selectedReturn.suggested_deduction !== undefined && selectedReturn.suggested_deduction !== null && (
                                 <p><span className="text-[var(--ew-secondary)]">建议抵扣:</span> <span className="font-mono font-medium text-[var(--ew-secondary)]">¥ {selectedReturn.suggested_deduction.toLocaleString()}</span></p>
                             )}
                         </div>
                         {/* 已处理的退货单显示实际抵扣金额 - Requirements: 2.5 */}
                         {selectedReturn.status === 'COMPLETED' && selectedReturn.actual_deduction !== undefined && selectedReturn.actual_deduction !== null && (
                             <div className="mt-2 pt-2 border-t border-[var(--ew-outline-soft)]">
                                 <p><span className="text-[var(--ew-secondary)]">实际抵扣金额:</span> <span className="font-mono font-bold text-[var(--ew-secondary)]">¥ {selectedReturn.actual_deduction.toLocaleString()}</span></p>
                                 {selectedReturn.deduction_reason && (
                                     <p className="text-xs text-[var(--ew-secondary)] mt-1">调整原因: {selectedReturn.deduction_reason}</p>
                                 )}
                             </div>
                         )}
                     </div>
                 )}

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

                 {selectedReturn.status === 'RECEIVED' ? (
                     <div className="space-y-4 pt-4 border-t border-[var(--ew-outline-soft)]">
                         <h3 className="font-bold text-[var(--ew-text-primary)]">检验处理</h3>
                         <div>
                             <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">1. 检验结果</label>
                             <select 
                                className="ew-input"
                                value={processForm.result}
                                onChange={(e) => setProcessForm({...processForm, result: e.target.value as any})}
                             >
                                 <option value="OK">完好 / 可再销售（从待检区入库）</option>
                                 <option value="DAMAGED">损坏（移入不合格区，生成报废单）</option>
                             </select>
                             {processForm.result === 'OK' ? (
                                 <div className="mt-3">
                                     <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">放入仓库</label>
                                     <WarehouseSelect
                                         value={processForm.target_warehouse_id}
                                         onChange={(id) => setProcessForm((prev) => ({ ...prev, target_warehouse_id: id }))}
                                         scope="available"
                                         placeholder={selectedReturn.target_warehouse_name ? `收货时选的：${selectedReturn.target_warehouse_name}` : '设备原仓库（停用时默认总仓）'}
                                     />
                                 </div>
                             ) : (
                                 <div className="mt-3">
                                     <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">检验说明（写入报废单鉴定意见）</label>
                                     <textarea
                                         className="ew-input ew-textarea"
                                         rows={2}
                                         placeholder={`不填时用退货原因：${selectedReturn.reason}`}
                                         value={processForm.inspection_note}
                                         onChange={(e) => setProcessForm({ ...processForm, inspection_note: e.target.value })}
                                     />
                                     <p className="text-xs text-[var(--ew-text-muted)] mt-1">报废单按“仓储设置”中的报废确认环节处理；未配置确认环节时直接报废出库。</p>
                                 </div>
                             )}
                         </div>

                         {/* 退货退款类型：抵扣金额调整 - Requirements: 2.2 */}
                         {selectedReturn.type === 'REFUND' && selectedReturn.sales_contract_id && (
                             <div className="pt-4 border-t border-[var(--ew-outline-soft)]">
                                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">2. 财务抵扣金额调整</label>
                                <div className="bg-[var(--ew-secondary-tint)] p-3 rounded-lg border border-[var(--ew-outline-soft)] mb-3">
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="text-[var(--ew-secondary)]">关联合同:</span>
                                        <span className="font-mono font-medium text-[var(--ew-secondary)]">{selectedReturn.sales_contract_no}</span>
                                    </div>
                                    <div className="flex items-center justify-between text-sm mt-1">
                                        <span className="text-[var(--ew-secondary)]">建议抵扣金额:</span>
                                        <span className="font-mono font-medium text-[var(--ew-secondary)]">¥ {(selectedReturn.suggested_deduction || 0).toLocaleString()}</span>
                                    </div>
                                    {selectedReturn.unit_price && selectedReturn.return_quantity && (
                                        <div className="text-xs text-[var(--ew-secondary)] mt-1">
                                            = 单价 ¥{selectedReturn.unit_price.toLocaleString()} × 退货数量 {selectedReturn.return_quantity}
                                        </div>
                                    )}
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">实际抵扣金额</label>
                                        <input
                                            type="number"
                                            min={0}
                                            step={0.01}
                                            className="ew-input"
                                            value={processForm.actual_deduction}
                                            onChange={e => setProcessForm({...processForm, actual_deduction: Number(e.target.value)})}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">调整原因（可选）</label>
                                        <input
                                            type="text"
                                            placeholder="如：折旧、损耗等"
                                            className="ew-input"
                                            value={processForm.deduction_reason}
                                            onChange={e => setProcessForm({...processForm, deduction_reason: e.target.value})}
                                        />
                                    </div>
                                </div>
                                {processForm.actual_deduction !== (selectedReturn.suggested_deduction || 0) && (
                                    <p className="text-xs text-[var(--ew-tertiary)] mt-2">
                                        ⚠️ 实际抵扣金额与建议金额不同，差额: ¥ {Math.abs(processForm.actual_deduction - (selectedReturn.suggested_deduction || 0)).toLocaleString()}
                                    </p>
                                )}
                             </div>
                         )}

                         {/* 退货换货类型：换货设备选择 - Requirements: 3.1, 3.2 */}
                         {selectedReturn.type === 'REPLACEMENT' && (
                             <div className="pt-4 border-t border-[var(--ew-outline-soft)]">
                                <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">2. 选择换货发出的新设备 (Outbound)</label>
                                <p className="text-xs text-[var(--ew-text-muted)] mb-2">
                                    只能选同一物料（{returnedProduct?.name || selectedReturn.product_model_name}）、可用的在库设备
                                </p>
                                <SerialInput
                                    single
                                    value={processForm.replacementSn ? [processForm.replacementSn] : []}
                                    onChange={(sns) => setProcessForm((prev) => ({ ...prev, replacementSn: sns[0] ?? '' }))}
                                    onValidityChange={setReplacementState}
                                    context={{ mode: 'out', product_id: returnedProduct?.id ?? null, product_name: returnedProduct?.name ?? null }}
                                    placeholder="扫码或输入换货设备 SN"
                                />
                                <div className="mt-2">
                                    <button type="button" className="ew-btn-outline ew-btn-sm" disabled={!returnedProduct} onClick={() => setPickingReplacement(true)}>
                                        <ListChecks size={13} />从库存中选
                                    </button>
                                </div>
                                {pickingReplacement && returnedProduct && (
                                    <DevicePickerDialog
                                        open
                                        onClose={() => setPickingReplacement(false)}
                                        title={`选择换货设备 · ${returnedProduct.name}`}
                                        mode="out"
                                        productId={returnedProduct.id}
                                        productName={returnedProduct.name}
                                        lockProduct
                                        max={1}
                                        initialSelected={processForm.replacementSn ? [processForm.replacementSn] : []}
                                        excludeSerials={[selectedReturn.device_sn]}
                                        onConfirm={(devices) => setProcessForm((prev) => ({ ...prev, replacementSn: devices[0]?.serial_number ?? '' }))}
                                    />
                                )}
                             </div>
                         )}

                         <div className="mt-4 flex justify-end gap-3">
                            <button onClick={() => setProcessModalOpen(false)} className="px-4 py-2 text-[var(--ew-text-muted)] hover:bg-[var(--ew-surface-low)] rounded-lg">取消</button>
                            <button onClick={handleProcess} disabled={processing} className="px-4 py-2 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg hover:brightness-110 font-medium shadow-sm">
                                {processing ? '提交中…' : <>确认处理 {selectedReturn.type === 'REPLACEMENT' && '& 换货发出'}</>}
                            </button>
                        </div>
                     </div>
                 ) : selectedReturn.status === 'PENDING' ? (
                     <div className="bg-[var(--ew-tertiary-tint)] text-[var(--ew-tertiary)] p-4 rounded-lg text-center font-medium border border-[var(--ew-outline-soft)]">
                         待收货：货到后点“收货”，设备进待检区后再按检验结果处理
                     </div>
                 ) : selectedReturn.status === 'CANCELLED' ? (
                     <div className="bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] p-4 rounded-lg text-center font-medium border border-[var(--ew-outline-soft)]">
                         该退货申请已取消
                     </div>
                 ) : (
                     <div className="bg-[var(--ew-primary-tint)] text-[var(--ew-primary)] p-4 rounded-lg text-center font-medium border border-[var(--ew-outline-soft)]">
                         该退货单已处理完成（{selectedReturn.inspection_result === 'DAMAGED' ? '损坏' : selectedReturn.inspection_result === 'OK' ? '完好入库' : selectedReturn.inspection_result}）
                     </div>
                 )}
             </div>
         )}
      </Modal>

      {/* RECEIVE MODAL：退货入库进待检区 */}
      <Modal
        isOpen={Boolean(receiveTarget)}
        onClose={() => !receiving && setReceiveTarget(null)}
        title={receiveTarget ? `退货收货 · ${receiveTarget.rma_no}` : '退货收货'}
        footer={
          <>
            <button type="button" className="ew-btn-outline" onClick={() => setReceiveTarget(null)} disabled={receiving}>取消</button>
            <button type="button" className="ew-btn-primary" onClick={() => void handleReceive()} disabled={receiving}>{receiving ? '提交中…' : '确认收货'}</button>
          </>
        }
      >
        {receiveTarget && (
          <div className="space-y-4 text-sm">
            <div className="bg-[var(--ew-surface-low)] p-4 rounded-lg border border-[var(--ew-outline-soft)]">
              <p><span className="text-[var(--ew-text-muted)]">退回设备:</span> {receiveTarget.product_model_name} (SN: <span className="font-mono">{receiveTarget.device_sn}</span>)</p>
              <p><span className="text-[var(--ew-text-muted)]">客户 / 医院:</span> {receiveTarget.customer_name} / {receiveTarget.terminal_customer_name || '—'}</p>
              <p><span className="text-[var(--ew-text-muted)]">设备现状:</span> {receiveTarget.device_status_name || '—'}</p>
            </div>
            <div className="ew-banner">
              收货后设备经“退货入库”进待检区（检验前不可用），解除与销售合同的关系，现场运维撤出；检验合格再放入下面的仓库，损坏的生成报废单。
            </div>
            <label className="ew-field">
              <span>检验合格后放入</span>
              <WarehouseSelect
                value={receiveForm.warehouse_id}
                onChange={(id) => setReceiveForm((prev) => ({ ...prev, warehouse_id: id }))}
                scope="available"
                placeholder="设备原仓库（停用时默认总仓）"
              />
            </label>
            <label className="ew-field">
              <span>备注（可选）</span>
              <input className="ew-input" value={receiveForm.remarks} onChange={(e) => setReceiveForm((prev) => ({ ...prev, remarks: e.target.value }))} placeholder="如：快递单号、外包装情况" />
            </label>
          </div>
        )}
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
      <StockReversalModal
        docId={reversingDocId}
        onClose={() => setReversingDocId(null)}
        onDone={() => {
          setProcessModalOpen(false);
          loadData();
        }}
      />
    </div>
  );
};
