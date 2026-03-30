
import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { api, generateCode } from '../services/api';
import { PurchaseContract, SalesContract, Company, EnumItem, PurchaseContractLine, SalesContractLine, SortState, EntityType, TerminalCustomer, ProductModel } from '../types';
import { Plus, Eye, Edit, Search, Filter, ChevronDown, ChevronRight } from 'lucide-react';
import { Modal } from './Modal';
import { ContractDetailTabs } from './ContractDetailTabs';
import { ContractLinesTable } from './ContractLinesTable';
import { ContractDraftLinesEditor, calculateDraftLinesAmount, ContractDraftLineItem, toDraftContractLine } from './ContractDraftLinesEditor';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { getColorMap } from './colorUtils';
import { purchaseContractCreateSchema, salesContractCreateSchema } from '../shared/schemas/contract';
import { useStore } from '../store/useStore';

// 执行状态筛选选项
type ExecutionFilterOption = 'ALL' | 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';
// 财务状态筛选选项
type FinancialFilterOption = 'ALL' | 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';

interface ContractListProps {
    type: 'purchase' | 'sales';
}

// --- ZOD SCHEMAS (契约冻结来源于 shared) ---
const purchaseSchema = purchaseContractCreateSchema;
const salesSchema = salesContractCreateSchema;

export const ContractList: React.FC<ContractListProps> = ({ type }) => {
  const [purchaseContracts, setPurchaseContracts] = useState<PurchaseContract[]>([]);
  const [salesContracts, setSalesContracts] = useState<SalesContract[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Sales contract: terminal customer options
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [terminalCustomerCacheKey, setTerminalCustomerCacheKey] = useState<number | null>(null);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [viewModalOpen, setViewModalOpen] = useState(false);
  const [selectedContractId, setSelectedContractId] = useState<number | null>(null);

  // Enum dictionaries for financial & logistics progress
  const [paymentProgressMap, setPaymentProgressMap] = useState<Record<string, EnumItem>>({});
  const [invoiceProgressMap, setInvoiceProgressMap] = useState<Record<string, EnumItem>>({});
  const [receiveProgressMap, setReceiveProgressMap] = useState<Record<string, EnumItem>>({});

  // Stock 执行入口已统一到合同明细行（ContractLinesTable 内）
  // 合同明细折叠展开：列表页直接看明细并执行入/出库（减少层级）
  const [expandedContractIds, setExpandedContractIds] = useState<Set<number>>(() => new Set());
  const [contractLinesMap, setContractLinesMap] = useState<Record<number, (PurchaseContractLine | SalesContractLine)[]>>({});
  const [contractLinesLoadingMap, setContractLinesLoadingMap] = useState<Record<number, boolean>>({});

  // 合同弹窗内的草稿明细与执行区
  const [products, setProducts] = useState<ProductModel[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [draftLines, setDraftLines] = useState<ContractDraftLineItem[]>([]);
  const [modalLinesLoading, setModalLinesLoading] = useState(false);
  const [modalAuditStatus, setModalAuditStatus] = useState<'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID'>('DRAFT');
  const [initialDraftLinesSignature, setInitialDraftLinesSignature] = useState('[]');
  const [initialCustomFieldsSignature, setInitialCustomFieldsSignature] = useState('{}');

  // Logic to switch schema based on type
  const activeSchema = type === 'purchase' ? purchaseSchema : salesSchema;
  
  const { register, handleSubmit, reset, setValue, formState: { errors, isDirty }, watch } = useForm({
    resolver: zodResolver(activeSchema)
  });

  // 监听表单所有字段值，用于传递给 DynamicFieldRenderer 支持基础字段条件/公式计算
  // Requirements: 2.4, 3.3, 3.4, 4.3
  const watchedValues = watch();

  const watchedCustomerId = type === 'sales' ? Number((watchedValues as any)?.customer_id || 0) : 0;

  // Load terminal customers when customer changes (sales contracts only)
  useEffect(() => {
    if (type !== 'sales') return;
    if (!createModalOpen) return;

    if (!watchedCustomerId) {
      setTerminalCustomers([]);
      setTerminalCustomerCacheKey(null);
      return;
    }

    // customer changed: clear previously selected terminal customer
    const customerChanged = terminalCustomerCacheKey !== null && terminalCustomerCacheKey !== watchedCustomerId;
    if (terminalCustomerCacheKey !== watchedCustomerId) {
      setTerminalCustomerCacheKey(watchedCustomerId);
    }
    if (customerChanged) {
      setValue('terminal_customer_id', 0, { shouldValidate: true, shouldDirty: true });
    }

    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(watchedCustomerId)
      .then(list => setTerminalCustomers(list))
      .catch((e: any) => {
        console.error(e);
        setTerminalCustomers([]);
        toast.error(e?.message || '加载终端客户失败');
      })
      .finally(() => setTerminalCustomersLoading(false));
  }, [type, createModalOpen, watchedCustomerId, terminalCustomerCacheKey, setValue]);

  const [customFields, setCustomFields] = useState<Record<string, any>>({});
  const [isEditMode, setIsEditMode] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [isChangeMode, setIsChangeMode] = useState(false);
  const [changeReason, setChangeReason] = useState('');

  // 筛选状态
  const [executionFilter, setExecutionFilter] = useState<ExecutionFilterOption>('ALL');
  const [financialFilter, setFinancialFilter] = useState<FinancialFilterOption>('ALL');

  // 动态列相关状态 - Requirements: 1.2, 2.1, 3.2, 4.5
  const entityType: EntityType = type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
  const { columns, filters, formatValue, sortData, filterData } = useDynamicColumns({ entityType });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showDynamicFilterPanel, setShowDynamicFilterPanel] = useState(false);
  const [allEnums, setAllEnums] = useState<Record<string, EnumItem[]>>({});
  const contractRefreshVersion = useStore((state) => state.refreshVersions.contracts);

  const loadData = () => {
    setIsLoading(true);
    Promise.all([
        type === 'purchase' ? api.getPurchaseContracts() : api.getSalesContracts(),
        api.getCompanies()
    ]).then(([contracts, companyList]) => {
        if (type === 'purchase') setPurchaseContracts(contracts as PurchaseContract[]);
        else setSalesContracts(contracts as SalesContract[]);
        setCompanies(companyList);
        setIsLoading(false);
    });
  };

  useEffect(() => { loadData(); }, [type, contractRefreshVersion]);

  // 切换采购/销售时，折叠展开状态与缓存明细都应重置
  useEffect(() => {
    setExpandedContractIds(new Set());
    setContractLinesMap({});
    setContractLinesLoadingMap({});
  }, [type]);

  const loadContractLines = async (contractId: number) => {
    if (!contractId) return;
    setContractLinesLoadingMap(prev => ({ ...prev, [contractId]: true }));
    try {
      const lines = type === 'purchase'
        ? await api.getPurchaseContractLines(contractId)
        : await api.getSalesContractLines(contractId);
      setContractLinesMap(prev => ({ ...prev, [contractId]: lines }));
    } catch (err) {
      console.error(err);
      toast.error('加载合同明细失败');
    } finally {
      setContractLinesLoadingMap(prev => ({ ...prev, [contractId]: false }));
    }
  };

  const toggleContractLines = async (contractId: number) => {
    const isExpanded = expandedContractIds.has(contractId);
    setExpandedContractIds(prev => {
      const next = new Set(prev);
      if (next.has(contractId)) next.delete(contractId);
      else next.add(contractId);
      return next;
    });

    // 展开时懒加载明细
    if (!isExpanded && !contractLinesMap[contractId] && !contractLinesLoadingMap[contractId]) {
      await loadContractLines(contractId);
    }
  };

  const refreshContractLines = (contractId: number) => {
    void (async () => {
      await loadContractLines(contractId);
      loadData(); // 同步刷新列表中的执行/财务汇总字段
    })();
  };

  const buildDraftLinesSignature = useCallback((lines: ContractDraftLineItem[]) => JSON.stringify(
    lines.map(line => ({
      id: line.id || null,
      product_model_id: Number(line.product_model_id || 0),
      product_name: line.product_name || '',
      quantity: Number(line.quantity || 0),
      unit_price: Number(line.unit_price || 0),
      amount: Number(line.amount || 0),
      delivered_quantity: Number(line.delivered_quantity || 0),
      shipped_quantity: Number(line.shipped_quantity || 0),
    }))
  ), []);

  const loadModalLines = useCallback(async (contractId: number, options?: { markAsClean?: boolean }) => {
    if (!contractId) return;
    setModalLinesLoading(true);
    try {
      const lines = type === 'purchase'
        ? await api.getPurchaseContractLines(contractId)
        : await api.getSalesContractLines(contractId);
      const nextDraftLines = (lines as (PurchaseContractLine | SalesContractLine)[]).map((line) =>
        toDraftContractLine(type, line as any)
      );
      setDraftLines(nextDraftLines);
      if (options?.markAsClean) {
        setInitialDraftLinesSignature(buildDraftLinesSignature(nextDraftLines));
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || '加载合同明细失败');
    } finally {
      setModalLinesLoading(false);
    }
  }, [type, buildDraftLinesSignature]);

  useEffect(() => {
    if (!createModalOpen) return;
    if (products.length > 0) return;

    setProductsLoading(true);
    api.getProducts()
      .then((data) => setProducts(data))
      .catch((err: any) => {
        console.error(err);
        toast.error(err?.message || '加载产品列表失败');
      })
      .finally(() => setProductsLoading(false));
  }, [createModalOpen, products.length]);

  useEffect(() => {
    if (!createModalOpen || !isEditMode || !editId) return;
    void loadModalLines(editId, { markAsClean: true });
  }, [createModalOpen, isEditMode, editId, loadModalLines]);

  const goodsAmount = useMemo(() => Number(calculateDraftLinesAmount(draftLines).toFixed(2)), [draftLines]);
  const adjustmentAmountValue = Number((watchedValues as any)?.adjustment_amount || 0);
  const derivedTotalAmount = useMemo(
    () => Number((goodsAmount + adjustmentAmountValue).toFixed(2)),
    [goodsAmount, adjustmentAmountValue]
  );
  const customFieldsSignature = useMemo(() => JSON.stringify(customFields || {}), [customFields]);
  const draftLinesSignature = useMemo(() => buildDraftLinesSignature(draftLines), [draftLines, buildDraftLinesSignature]);
  const hasUnsavedModalChanges = isDirty || draftLinesSignature !== initialDraftLinesSignature || customFieldsSignature !== initialCustomFieldsSignature;

  useEffect(() => {
    setValue('total_amount', derivedTotalAmount, { shouldValidate: true, shouldDirty: false });
  }, [derivedTotalAmount, setValue]);

  // Load enum dictionaries for contract progress (once)
  useEffect(() => {
    api.getEnums()
      .then(allEnums => {
        const pay = allEnums.find(e => e.code === 'PAYMENT_PROGRESS');
        const inv = allEnums.find(e => e.code === 'INVOICE_PROGRESS');
        const rec = allEnums.find(e => e.code === 'RECEIVE_PROGRESS');

        if (pay) {
          const map: Record<string, EnumItem> = {};
          pay.items.forEach(it => { map[it.id] = it; });
          setPaymentProgressMap(map);
        }
        if (inv) {
          const map: Record<string, EnumItem> = {};
          inv.items.forEach(it => { map[it.id] = it; });
          setInvoiceProgressMap(map);
        }
        if (rec) {
          const map: Record<string, EnumItem> = {};
          rec.items.forEach(it => { map[it.id] = it; });
          setReceiveProgressMap(map);
        }
        
        // 构建枚举映射表供动态列使用
        const enumMap: Record<string, EnumItem[]> = {};
        allEnums.forEach(e => { enumMap[e.code] = e.items; });
        setAllEnums(enumMap);
      })
      .catch(() => {
        // 字典加载失败时，退回纯金额显示，不影响使用
      });
  }, []);

  const buildFormValuesFromPayload = (payload: any) => {
      if (type === 'purchase') {
          return {
              contract_no: payload.contract_no,
              supplier_id: payload.supplier_id,
              total_amount: payload.total_amount,
              adjustment_amount: payload.adjustment_amount || 0,
              created_at: payload.created_at,
              warranty_start_date: payload.warranty_start_date || '',
              warranty_end_date: payload.warranty_end_date || '',
              notes: payload.notes || '',
          };
      }

      return {
          contract_no: payload.contract_no,
          customer_id: payload.customer_id,
          terminal_customer_id: payload.terminal_customer_id || 0,
          project_name: payload.project_name || '',
          total_amount: payload.total_amount,
          adjustment_amount: payload.adjustment_amount || 0,
          signed_date: payload.signed_date,
          warranty_start_date: payload.warranty_start_date || '',
          warranty_end_date: payload.warranty_end_date || '',
          delivery_deadline: payload.delivery_deadline || '',
          remarks: payload.remarks || '',
      };
  };

  const openCreate = () => {
      setIsEditMode(false);
      setEditId(null);
      setIsChangeMode(false);
      setChangeReason('');
      setCustomFields({});
      setModalAuditStatus('DRAFT');
      setDraftLines([]);
      setInitialDraftLinesSignature('[]');
      setInitialCustomFieldsSignature('{}');
      setModalLinesLoading(false);
      
      const today = new Date().toISOString().split('T')[0];
      const oneYearLater = new Date();
      oneYearLater.setFullYear(oneYearLater.getFullYear() + 1);
      const defaultWarrantyEnd = oneYearLater.toISOString().split('T')[0];
      
      const defaults = {
          contract_no: generateCode(type === 'purchase' ? 'PO' : 'SO'),
          total_amount: 0,
          adjustment_amount: 0,
          created_at: today,
          signed_date: today,
          warranty_start_date: type === 'sales' ? today : '',
          warranty_end_date: type === 'sales' ? defaultWarrantyEnd : '',
          supplier_id: 0,
          customer_id: 0,
          terminal_customer_id: 0,
          project_name: '',
          delivery_deadline: '',
          notes: '',
          remarks: '',
      };
      
      reset(defaults);
      setCreateModalOpen(true);
  };

  const openEdit = (contract: any, options?: { changeMode?: boolean }) => {
      const nextCustomFields = contract.custom_fields || {};
      setIsEditMode(true);
      setEditId(contract.id);
      setIsChangeMode(Boolean(options?.changeMode));
      setChangeReason('');
      setCustomFields(nextCustomFields);
      setInitialCustomFieldsSignature(JSON.stringify(nextCustomFields || {}));
      setDraftLines([]);
      setInitialDraftLinesSignature('[]');
      setModalAuditStatus(contract.audit_status || 'DRAFT');
      
      if (type === 'purchase') {
          reset({
              contract_no: contract.contract_no,
              supplier_id: contract.supplier_id,
              total_amount: contract.total_amount,
              adjustment_amount: contract.adjustment_amount || 0,
              created_at: contract.created_at,
              warranty_start_date: contract.warranty_start_date || '',
              warranty_end_date: contract.warranty_end_date || '',
              notes: contract.notes || '',
          });
      } else {
          reset({
              contract_no: contract.contract_no,
              customer_id: contract.customer_id,
              terminal_customer_id: contract.terminal_customer_id || 0,
              project_name: contract.project_name || '',
              total_amount: contract.total_amount,
              adjustment_amount: contract.adjustment_amount || 0,
              signed_date: contract.signed_date,
              warranty_start_date: contract.warranty_start_date || '',
              warranty_end_date: contract.warranty_end_date || '',
              delivery_deadline: contract.delivery_deadline || '',
              remarks: contract.remarks || '',
          });
      }
      setCreateModalOpen(true);
  };

  const onSubmit = async (data: any) => {
      try {
          if (draftLines.length === 0) {
              toast.error('请至少添加一条合同明细');
              return;
          }
          if (isChangeMode && !changeReason.trim()) {
              toast.error('变更原因必填');
              return;
          }

          const normalizedLines = draftLines.map(({ client_key, amount, delivered_quantity, shipped_quantity, ...line }) => ({
              ...line,
              quantity: Number(line.quantity || 0),
              unit_price: Number(line.unit_price || 0),
          }));

          let payload: any = {
              ...data,
              total_amount: derivedTotalAmount,
              adjustment_amount: adjustmentAmountValue,
              custom_fields: customFields,
              lines: normalizedLines,
          };

          let result: any;
          if (type === 'purchase') {
              const supplier = companies.find(c => c.id === data.supplier_id);
              payload = { ...payload, supplier_name: supplier?.name };
              if (isChangeMode && editId) {
                  result = await api.changePurchaseContract(editId, { ...payload, reason: changeReason.trim() });
              } else if (isEditMode && editId) {
                  result = await api.updatePurchaseContract(editId, payload);
              } else {
                  result = await api.createPurchaseContract(payload);
              }
          } else {
              const customer = companies.find(c => c.id === data.customer_id);
              payload = { ...payload, sign_company_name: customer?.name };
              if (isChangeMode && editId) {
                  result = await api.changeSalesContract(editId, { ...payload, reason: changeReason.trim() });
              } else if (isEditMode && editId) {
                  result = await api.updateSalesContract(editId, payload);
              } else {
                  result = await api.createSalesContract(payload);
              }
          }

          const savedId = Number(result?.id || editId);
          const nextAuditStatus = (result?.audit_status || 'DRAFT') as 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID';
          const nextFormValues = buildFormValuesFromPayload(payload);

          setEditId(savedId);
          setIsEditMode(true);
          setIsChangeMode(false);
          setChangeReason('');
          setModalAuditStatus(nextAuditStatus);
          reset(nextFormValues);
          setInitialCustomFieldsSignature(JSON.stringify(customFields || {}));
          await loadModalLines(savedId, { markAsClean: true });
          loadData();

          toast.success(isChangeMode ? '合同变更已提交，已切回草稿，可继续在弹窗内执行入库/出库' : '合同保存成功');
      } catch (err: any) {
          console.error(err);
          toast.error(err?.message || (isChangeMode ? '发起合同变更失败' : '操作失败'));
      }
  };

  const openViewDetails = (contract: any) => {
      setSelectedContractId(contract.id);
      setViewModalOpen(true);
  };

  const allContracts = type === 'purchase' ? purchaseContracts : salesContracts;
  const selectedContract = useMemo(() => {
    if (!selectedContractId) return null;
    return (allContracts as any[]).find(c => c.id === selectedContractId) || null;
  }, [selectedContractId, allContracts]);
  const editingContract = useMemo(() => {
    if (!isEditMode || !editId) return null;
    return (allContracts as any[]).find(c => c.id === editId) || null;
  }, [isEditMode, editId, allContracts]);

  const handleModalClose = () => {
    setCreateModalOpen(false);
    setIsEditMode(false);
    setEditId(null);
    setIsChangeMode(false);
    setChangeReason('');
    setDraftLines([]);
    setModalLinesLoading(false);
  };

  const refreshModalExecution = async () => {
    if (!editId) return;
    await loadModalLines(editId, { markAsClean: true });
    loadData();
  };

  // 动态列排序处理 - Requirements: 3.2
  const handleDynamicSort = useCallback((fieldKey: string) => {
    setDynamicSort(prev => {
      if (prev?.field === fieldKey) {
        if (prev.direction === 'asc') return { field: fieldKey, direction: 'desc' };
        return null;
      }
      return { field: fieldKey, direction: 'asc' };
    });
  }, []);

  // 动态筛选值变化处理 - Requirements: 4.5
  const handleDynamicFilterChange = useCallback((key: string, value: any) => {
    setDynamicFilterValues(prev => ({ ...prev, [key]: value }));
  }, []);

  // 清空动态筛选
  const handleClearDynamicFilters = useCallback(() => {
    setDynamicFilterValues({});
  }, []);

  // --- Progress helpers (computed on the fly, not persisted) ---
  const getPaymentProgressCode = (c: PurchaseContract): string => {
    const total = c.total_amount || 0;
    const paid = c.paid_amount || 0;
    if (!total || paid <= 0) return 'NOT_STARTED';
    if (paid >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  const getReceiveProgressCode = (c: SalesContract): string => {
    const total = c.total_amount || 0;
    const received = c.received_amount || 0;
    if (!total || received <= 0) return 'NOT_STARTED';
    if (received >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  const getInvoiceProgressCode = (c: SalesContract): string => {
    const total = c.total_amount || 0;
    const invoiced = c.invoiced_amount || 0;
    if (!total || invoiced <= 0) return 'NOT_STARTED';
    if (invoiced >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  // --- 执行状态计算辅助函数 ---
  const getExecutionStatusCode = (c: any): ExecutionFilterOption => {
    const planned = Number(c.planned_quantity || 0);
    const executed = Number(type === 'purchase' ? (c.inbound_quantity || 0) : (c.outbound_quantity || 0));

    // 无明细：按未开始处理（避免筛选误判）
    if (planned <= 0) return executed > 0 ? 'PARTIAL' : 'NOT_STARTED';
    if (executed <= 0) return 'NOT_STARTED';
    if (executed >= planned) return 'COMPLETED';
    return 'PARTIAL';
  };

  // --- 筛选后的合同列表（包含动态列筛选和排序） ---
  const currentContracts = useMemo(() => {
    let result = allContracts.filter((c: any) => {
      // 执行状态筛选
      if (executionFilter !== 'ALL') {
        const execStatus = getExecutionStatusCode(c);
        if (execStatus !== executionFilter) return false;
      }
      
      // 财务状态筛选
      if (financialFilter !== 'ALL') {
        let finStatus: FinancialFilterOption;
        if (type === 'purchase') {
          finStatus = getPaymentProgressCode(c as PurchaseContract) as FinancialFilterOption;
        } else {
          finStatus = getReceiveProgressCode(c as SalesContract) as FinancialFilterOption;
        }
        if (finStatus !== financialFilter) return false;
      }
      
      return true;
    });
    
    // 应用动态筛选 - Requirements: 4.5
    result = filterData(result, dynamicFilterValues);
    
    // 应用动态排序 - Requirements: 3.2
    result = sortData(result, dynamicSort);
    
    return result;
  }, [allContracts, executionFilter, financialFilter, type, dynamicFilterValues, dynamicSort, filterData, sortData]);

  const renderProgressBadge = (dict: Record<string, EnumItem>, code: string | undefined, fallback: string) => {
	    if (code && dict[code]) {
	      const item = dict[code];
	      const base = item.color || 'slate';
	      const c = getColorMap(base);
	      return (
	        <span
	          className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border"
	          style={{ backgroundColor: c.bg50, color: c.text700, borderColor: c.border100 }}
	        >
	          {item.label}
	        </span>
	      );
	    }
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-50 text-slate-600 border border-slate-200">
        {fallback}
      </span>
    );
  };

  const tableColSpan = (type === 'sales' ? 10 : 7) + columns.length;

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 capitalize">{type === 'purchase' ? '采购合同' : '销售合同'}</h1>
          <p className="text-slate-500">财务变更将自动记录在变更日志中。</p>
        </div>
        <button onClick={openCreate} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 shadow-sm">
            <Plus size={18} /> 新建合同
        </button>
      </div>

      {/* 筛选器 */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4">
        <div className="flex items-center gap-6 flex-wrap">
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <Filter size={16} className="text-slate-400" />
            <span className="font-medium">筛选:</span>
          </div>
          
          {/* 执行状态筛选 */}
          <div className="flex items-center gap-2">
            <label className="text-sm text-slate-600">{type === 'purchase' ? '入库状态:' : '出库状态:'}</label>
            <select
              value={executionFilter}
              onChange={(e) => setExecutionFilter(e.target.value as ExecutionFilterOption)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="ALL">全部</option>
              <option value="NOT_STARTED">{type === 'purchase' ? '未到货' : '未出库'}</option>
              <option value="PARTIAL">{type === 'purchase' ? '部分入库' : '部分出库'}</option>
              <option value="COMPLETED">{type === 'purchase' ? '已完成' : '已完成'}</option>
            </select>
          </div>

          {/* 财务状态筛选 */}
          <div className="flex items-center gap-2">
            <label className="text-sm text-slate-600">{type === 'purchase' ? '付款状态:' : '收款状态:'}</label>
            <select
              value={financialFilter}
              onChange={(e) => setFinancialFilter(e.target.value as FinancialFilterOption)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="ALL">全部</option>
              <option value="NOT_STARTED">{type === 'purchase' ? '未付款' : '未收款'}</option>
              <option value="PARTIAL">{type === 'purchase' ? '部分付款' : '部分收款'}</option>
              <option value="COMPLETED">{type === 'purchase' ? '已结清' : '已收齐'}</option>
            </select>
          </div>

          {/* 动态筛选按钮 - Requirements: 4.2 */}
          {filters.length > 0 && (
            <button
              onClick={() => setShowDynamicFilterPanel(!showDynamicFilterPanel)}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border transition-colors ${
                showDynamicFilterPanel || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k])
                  ? 'bg-blue-50 border-blue-300 text-blue-700'
                  : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Filter size={14} />
              <span>自定义筛选</span>
              {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length > 0 && (
                <span className="bg-blue-500 text-white text-xs px-1.5 py-0.5 rounded-full">
                  {Object.keys(dynamicFilterValues).filter(k => dynamicFilterValues[k]).length}
                </span>
              )}
            </button>
          )}

          {/* 清除筛选按钮 */}
          {(executionFilter !== 'ALL' || financialFilter !== 'ALL' || Object.keys(dynamicFilterValues).some(k => dynamicFilterValues[k])) && (
            <button
              onClick={() => {
                setExecutionFilter('ALL');
                setFinancialFilter('ALL');
                setDynamicFilterValues({});
              }}
              className="px-3 py-1.5 text-sm text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
            >
              清除筛选
            </button>
          )}

          {/* 筛选结果统计 */}
          <div className="ml-auto text-sm text-slate-500">
            显示 {currentContracts.length} / {allContracts.length} 条记录
          </div>
        </div>
        
        {/* 动态筛选面板 - Requirements: 4.2, 4.3, 4.4 */}
        {showDynamicFilterPanel && filters.length > 0 && (
          <div className="mt-4 pt-4 border-t border-slate-200">
            <DynamicFilterPanel
              filters={filters}
              values={dynamicFilterValues}
              onChange={handleDynamicFilterChange}
              onClear={handleClearDynamicFilters}
            />
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
         {/* 表格容器 - 支持水平滚动 Requirements: 6.2 */}
         <div className="overflow-x-auto">
           <table className="w-full text-sm text-left">
             <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
                <tr>
                    <th className="px-6 py-4">合同编号</th>
                    <th className="px-6 py-4">{type === 'purchase' ? '供应商' : '客户'}</th>
                    {type === 'sales' && <th className="px-6 py-4">终端客户</th>}
                    {type === 'sales' && <th className="px-6 py-4">项目名称</th>}
                    <th className="px-6 py-4 text-right">总金额</th>
                    <th className="px-6 py-4 text-right">{type === 'purchase' ? '已付款' : '已收款'}</th>
                    {type === 'purchase' ? (
                      <th className="px-6 py-4">付款进度</th>
                    ) : (
                      <>
                        <th className="px-6 py-4">收款进度</th>
                        <th className="px-6 py-4">开票进度</th>
                      </>
                    )}
                    <th className="px-6 py-4 text-center">{type === 'purchase' ? '到货情况' : '出库情况'}</th>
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
                    <tr><td colSpan={tableColSpan} className="px-6 py-8 text-center text-slate-400">加载数据中...</td></tr>
                 ) : currentContracts.length === 0 ? (
                    <tr><td colSpan={tableColSpan} className="px-6 py-8 text-center text-slate-400">暂无合同记录。</td></tr>
                 ) : (
                     currentContracts.map((c: any) => {
                         const isExpanded = expandedContractIds.has(c.id);
                         const lines = contractLinesMap[c.id] || [];
                         const isLinesLoading = contractLinesLoadingMap[c.id];
                         return (
                           <React.Fragment key={c.id}>
                             <tr className="hover:bg-slate-50">
                                 <td className="px-6 py-4 font-mono font-medium">{c.contract_no}</td>
                                 <td className="px-6 py-4">
                                     {type === 'purchase' ? c.supplier_name : c.sign_company_name}
                                 </td>
                                 {type === 'sales' && <td className="px-6 py-4">{c.terminal_customer_name || '-'}</td>}
                                 {type === 'sales' && <td className="px-6 py-4">{c.project_name || '-'}</td>}
                                 <td className="px-6 py-4 text-right font-bold">¥{c.total_amount?.toLocaleString()}</td>
                                 <td className={`px-6 py-4 text-right ${type === 'purchase' ? 'text-red-600' : 'text-emerald-600'}`}>
                                     ¥{(type === 'purchase' ? c.paid_amount : c.received_amount)?.toLocaleString() || 0}
                                 </td>
                                 {type === 'purchase' ? (
                                   <td className="px-6 py-4">
                                      {renderProgressBadge(paymentProgressMap, getPaymentProgressCode(c as PurchaseContract), '未付款')}
                                   </td>
                                 ) : (
                                   <>
                                     <td className="px-6 py-4">
                                        {renderProgressBadge(receiveProgressMap, getReceiveProgressCode(c as SalesContract), '未收款')}
                                     </td>
                                     <td className="px-6 py-4">
                                        {renderProgressBadge(invoiceProgressMap, getInvoiceProgressCode(c as SalesContract), '未开票')}
                                     </td>
                                   </>
                                 )}
                                 <td className="px-6 py-4 text-center text-xs text-slate-700">
                                    {type === 'purchase'
                                      ? (c.inbound_status || '未到货')
                                      : (c.outbound_status || '未出库')}
                                 </td>
                                 {/* 动态列单元格 - Requirements: 1.2, 2.1 */}
                                 {columns.map(column => (
                                   <td key={column.key} className="px-4 py-4">
                                     <DynamicColumnRenderer
                                       column={column}
                                       value={c.custom_fields?.[column.key]}
                                       enumItems={column.options_code ? allEnums[column.options_code] : undefined}
                                       maxWidth={column.width}
                                     />
                                   </td>
                                 ))}
                                 <td className="px-6 py-4">
                                   <div className="flex justify-end gap-2 flex-wrap">
                                     <button
                                       onClick={() => toggleContractLines(c.id)}
                                       className="px-2 py-1 text-xs rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 flex items-center gap-1"
                                     >
                                       {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                       明细
                                     </button>
                                     <button
                                       onClick={() => openViewDetails(c)}
                                       className="px-2 py-1 text-xs rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1"
                                     >
                                       <Eye size={14} />
                                       详情
                                     </button>
                                     <button
                                       onClick={() => openEdit(c, { changeMode: c.audit_status === 'APPROVED' })}
                                       disabled={c.audit_status === 'VOID'}
                                       className="px-2 py-1 text-xs rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 flex items-center gap-1"
                                     >
                                       <Edit size={14} />
                                       {c.audit_status === 'APPROVED' ? '变更' : '编辑'}
                                     </button>
                                   </div>
                                 </td>
                             </tr>

                             {isExpanded && (
                               <tr className="bg-slate-50/40">
                                 <td colSpan={tableColSpan} className="px-6 py-4">
                                   {isLinesLoading ? (
                                     <div className="py-6 text-center text-slate-400 text-sm">加载明细中...</div>
                                   ) : (
                                     <ContractLinesTable
                                       contractId={c.id}
                                       type={type}
                                       lines={lines as any}
                                       auditStatus={c.audit_status}
                                       onRefresh={() => refreshContractLines(c.id)}
                                     />
                                   )}
                                 </td>
                               </tr>
                             )}
                           </React.Fragment>
                         );
                     })
                 )}
             </tbody>
           </table>
         </div>
      </div>

      <Modal isOpen={createModalOpen} onClose={handleModalClose} title={isChangeMode ? `发起${type === 'purchase' ? '采购' : '销售'}合同变更` : isEditMode ? `编辑${type === 'purchase' ? '采购' : '销售'}合同` : `新建${type === 'purchase' ? '采购' : '销售'}合同`}>
          <div className="space-y-6">
            <form id="contractForm" onSubmit={handleSubmit(onSubmit)} className="space-y-6">
                {isChangeMode && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                      当前是变更流程。提交后合同会回到草稿状态，你可以继续在本弹窗里维护明细并执行入库/出库。
                    </div>
                )}

                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">合同编号</label>
                        <input {...register('contract_no')} readOnly className="w-full rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-slate-500" />
                    </div>
                    <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">签订日期</label>
                        <input type="date" {...register(type === 'purchase' ? 'created_at' : 'signed_date')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                </div>

                {type === 'purchase' ? (
                    <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">供应商</label>
                        <select {...register('supplier_id')} disabled={isEditMode} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100">
                            <option value={0}>选择供应商...</option>
                            {companies.filter(c => c.type_code === 'SUPPLIER').map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        {(errors as any).supplier_id && <span className="text-xs text-red-500">{(errors as any).supplier_id.message as string}</span>}
                    </div>
                ) : (
                    <div className="space-y-4">
                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">客户</label>
                        <select {...register('customer_id')} disabled={isEditMode} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100">
                            <option value={0}>选择客户...</option>
                            {companies.filter(c => c.type_code === 'CUSTOMER').map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        {(errors as any).customer_id && <span className="text-xs text-red-500">{(errors as any).customer_id.message as string}</span>}
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">终端客户</label>
                        <select
                          {...register('terminal_customer_id')}
                          disabled={!watchedCustomerId || terminalCustomersLoading}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setValue('terminal_customer_id', v, { shouldValidate: true, shouldDirty: true });
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                        >
                          <option value={0}>{terminalCustomersLoading ? '加载中...' : (watchedCustomerId ? '选择终端客户...' : '请先选择客户')}</option>
                          {terminalCustomers.map(tc => (
                            <option key={tc.id} value={tc.id}>{tc.name}</option>
                          ))}
                        </select>
                        {(errors as any).terminal_customer_id && <span className="text-xs text-red-500">{(errors as any).terminal_customer_id.message as string}</span>}
                      </div>
                    </div>
                )}

                {type === 'sales' && (
                    <>
                      <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">项目名称</label>
                          <input {...register('project_name')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                          {(errors as any).project_name && <span className="text-xs text-red-500">{(errors as any).project_name.message as string}</span>}
                      </div>

                      <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-3">
                          <h4 className="text-sm font-bold text-blue-800">维保信息</h4>
                          <div className="grid grid-cols-2 gap-4">
                              <div>
                                  <label className="mb-1 block text-sm font-medium text-slate-700">维保开始日期 <span className="text-red-500">*</span></label>
                                  <input type="date" {...register('warranty_start_date')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                                  {(errors as any).warranty_start_date && <span className="text-xs text-red-500">{(errors as any).warranty_start_date.message as string}</span>}
                              </div>
                              <div>
                                  <label className="mb-1 block text-sm font-medium text-slate-700">维保结束日期 <span className="text-red-500">*</span></label>
                                  <input type="date" {...register('warranty_end_date')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                                  {(errors as any).warranty_end_date && <span className="text-xs text-red-500">{(errors as any).warranty_end_date.message as string}</span>}
                              </div>
                          </div>
                      </div>
                    </>
                )}

                {type === 'purchase' && (
                  <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
                    <h4 className="text-sm font-bold text-slate-800">补充信息</h4>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">维保开始日期</label>
                        <input type="date" {...register('warranty_start_date')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">维保结束日期</label>
                        <input type="date" {...register('warranty_end_date')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">备注</label>
                      <textarea {...register('notes')} rows={3} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 resize-y" />
                    </div>
                  </div>
                )}

                {type === 'sales' && (
                  <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
                    <h4 className="text-sm font-bold text-slate-800">交付与备注</h4>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">交付截止日期</label>
                      <input type="date" {...register('delivery_deadline')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">备注</label>
                      <textarea {...register('remarks')} rows={3} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 resize-y" />
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">明细货值合计</label>
                            <div className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900">
                              ¥{goodsAmount.toLocaleString()}
                            </div>
                        </div>
                        <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">调整金额</label>
                            <input type="number" step="0.01" {...register('adjustment_amount')} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                        <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">合同总额</label>
                            <input type="number" step="0.01" {...register('total_amount')} readOnly className="w-full rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-slate-700" />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">{type === 'purchase' ? '已付款' : '已收款'}</label>
                            <div className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700">
                              ¥{(type === 'purchase'
                                ? (editingContract as PurchaseContract | null)?.paid_amount
                                : (editingContract as SalesContract | null)?.received_amount
                              )?.toLocaleString() || 0}
                            </div>
                        </div>
                        <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">{type === 'purchase' ? '已到票金额' : '已开票金额'}</label>
                            <div className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700">
                              ¥{(editingContract as any)?.invoiced_amount?.toLocaleString() || 0}
                            </div>
                        </div>
                    </div>
                    <p className="text-xs text-slate-500">
                      总额会按“明细货值合计 + 调整金额”自动回填；付款、收款、开票、到票仍在合同详情里追加登记。
                    </p>
                </div>

                <ContractDraftLinesEditor
                  type={type}
                  lines={draftLines}
                  products={products}
                  productsLoading={productsLoading}
                  onChange={setDraftLines}
                />

                {isChangeMode && (
                    <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">变更原因 <span className="text-red-500">*</span></label>
                        <textarea
                          value={changeReason}
                          onChange={(e) => setChangeReason(e.target.value)}
                          rows={3}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 resize-y"
                          placeholder="请填写本次变更原因。"
                        />
                    </div>
                )}

                <div className="space-y-2">
                  <h4 className="text-sm font-bold text-slate-800">自定义字段</h4>
                  <DynamicFieldRenderer 
                      entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'} 
                      values={customFields} 
                      onChange={(k, v) => setCustomFields(p => ({...p, [k]: v}))}
                      location={isEditMode ? 'FORM_EDIT' : 'FORM_CREATE'}
                      record={{ ...watchedValues, total_amount: derivedTotalAmount, adjustment_amount: adjustmentAmountValue }}
                  />
                </div>
            </form>

            {editId && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-bold text-slate-800">{type === 'purchase' ? '变更内入库' : '变更内出库'}</h4>
                    <p className="text-xs text-slate-500">合同保存后，可以直接在当前弹窗继续执行{type === 'purchase' ? '入库' : '出库'}。</p>
                  </div>
                  <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">当前状态：{modalAuditStatus}</span>
                </div>

                {hasUnsavedModalChanges ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                    你当前有未保存的主单或明细改动。先点“{isChangeMode ? '提交变更' : '提交'}”，再执行{type === 'purchase' ? '入库' : '出库'}，避免执行基于旧明细。
                  </div>
                ) : modalLinesLoading ? (
                  <div className="py-8 text-center text-sm text-slate-400">加载明细中...</div>
                ) : (
                  <ContractLinesTable
                    contractId={editId}
                    type={type}
                    lines={draftLines as any}
                    auditStatus={modalAuditStatus}
                    onRefresh={() => { void refreshModalExecution(); }}
                  />
                )}
              </div>
            )}

            <div className="flex justify-end gap-3">
                <button type="button" onClick={handleModalClose} className="rounded-lg bg-slate-100 px-4 py-2 text-slate-600">取消</button>
                <button type="submit" form="contractForm" className="rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700">{isChangeMode ? '提交变更' : '提交'}</button>
            </div>
          </div>
      </Modal>

	      {/* VIEW DETAILS MODAL（唯一标准详情入口） */}
	      <Modal isOpen={viewModalOpen} onClose={() => { setViewModalOpen(false); setSelectedContractId(null); }} title="合同详情">
	          {selectedContract ? (
	              <ContractDetailTabs
	                  contract={selectedContract}
	                  type={type}
	                  onUpdate={loadData}
	              />
	          ) : (
	              <div className="text-center py-8 text-slate-400 text-sm">暂无合同数据</div>
	          )}
	      </Modal>
	    </div>
	  );
	};
