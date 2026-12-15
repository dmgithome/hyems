import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { api, generateCode } from '../services/api';
import {
  PurchaseContract,
  SalesContract,
  Company,
  EnumItem,
  SortState,
  EntityType,
  TerminalCustomer,
  ProductModel,
} from '../types';
import { ContractDetailTabs } from './ContractDetailTabs';
import { ContractLinesTable } from './ContractLinesTable';
import {
  ContractDraftLinesEditor,
  calculateDraftLinesAmount,
  ContractDraftLineItem,
  createEmptyDraftLine,
  toDraftContractLine,
} from './ContractDraftLinesEditor';
import { CompanyComboSelect } from './CompanyComboSelect';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DynamicColumnRenderer, DynamicColumnHeader } from './DynamicColumnRenderer';
import { DynamicFilterPanel } from './DynamicFilterPanel';
import { useDynamicColumns } from '../hooks/useDynamicColumns';
import { getColorMap } from './colorUtils';
import { purchaseContractCreateSchema, salesContractCreateSchema } from '../shared/schemas/contract';
import { localDate } from '../shared/domain/workCalendar';
import { useCan, useCanViewAmounts, useStore } from '../store/useStore';
import { useFocusTarget } from '../store/navFocus';
import { UserPicker } from './UserPicker';
import { Modal } from './Modal';
import { CONTRACT_OWNER_ROLES } from '../shared/domain/permissions';
import { CurrentStepsCell, StuckFlag } from './flow/flowUi';
import type { ContractTrackingRow, PaymentTermDraft } from '../types';
import { PaymentTermsEditor, termsSignature, toTermDrafts } from './finance/PaymentTerms';

type ExecutionFilterOption = 'ALL' | 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';
type FinancialFilterOption = 'ALL' | 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';
type WorkbenchMode = 'list' | 'create' | 'view' | 'edit' | 'change';
type AuditStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID';

interface ContractListProps {
  type: 'purchase' | 'sales';
}

const purchaseSchema = purchaseContractCreateSchema;
const salesSchema = salesContractCreateSchema;

const getAuditToneClass = (status?: string) => {
  switch (status) {
    case 'APPROVED':
      return 'ew-pill-success';
    case 'PENDING_APPROVAL':
      return 'ew-pill-info';
    case 'REJECTED':
    case 'VOID':
      return 'ew-pill-danger';
    default:
      return 'ew-pill-neutral';
  }
};

const getAuditLabel = (status?: string) => {
  switch (status) {
    case 'APPROVED':
      return '已审核';
    case 'PENDING_APPROVAL':
      return '待审核';
    case 'REJECTED':
      return '不同意';
    case 'VOID':
      return '已作废';
    default:
      return '草稿';
  }
};

const getWorkbenchTitle = (type: 'purchase' | 'sales', mode: WorkbenchMode) => {
  const entityLabel = type === 'purchase' ? '采购合同' : '销售合同';
  switch (mode) {
    case 'create':
      return `新建${entityLabel}`;
    case 'edit':
      return `编辑${entityLabel}`;
    case 'change':
      return `发起${entityLabel}变更`;
    case 'view':
      return `${entityLabel}详情`;
    default:
      return entityLabel;
  }
};

export const ContractList: React.FC<ContractListProps> = ({ type }) => {
  const [purchaseContracts, setPurchaseContracts] = useState<PurchaseContract[]>([]);
  const [salesContracts, setSalesContracts] = useState<SalesContract[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [terminalCustomerCacheKey, setTerminalCustomerCacheKey] = useState<number | null>(null);

  const [paymentProgressMap, setPaymentProgressMap] = useState<Record<string, EnumItem>>({});
  const [invoiceProgressMap, setInvoiceProgressMap] = useState<Record<string, EnumItem>>({});
  const [receiveProgressMap, setReceiveProgressMap] = useState<Record<string, EnumItem>>({});

  const [products, setProducts] = useState<ProductModel[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [draftLines, setDraftLines] = useState<ContractDraftLineItem[]>([]);
  const [workbenchLinesLoading, setWorkbenchLinesLoading] = useState(false);
  const [workbenchAuditStatus, setWorkbenchAuditStatus] = useState<AuditStatus>('DRAFT');
  const [initialDraftLinesSignature, setInitialDraftLinesSignature] = useState('[]');
  const [initialCustomFieldsSignature, setInitialCustomFieldsSignature] = useState('{}');

  const [customFields, setCustomFields] = useState<Record<string, any>>({});
  const [visibleCustomFieldCount, setVisibleCustomFieldCount] = useState(0);
  // 款项计划（S3）：草稿随“保存合同”写入；变更模式随变更单提交
  const [termDrafts, setTermDrafts] = useState<PaymentTermDraft[]>([]);
  const [initialTermsSignature, setInitialTermsSignature] = useState('[]');
  const [lockedTermIds, setLockedTermIds] = useState<number[]>([]);
  const [changeReason, setChangeReason] = useState('');
  const [workbenchMode, setWorkbenchMode] = useState<WorkbenchMode>('list');
  const [activeContractId, setActiveContractId] = useState<number | null>(null);

  const [executionFilter, setExecutionFilter] = useState<ExecutionFilterOption>('ALL');
  const [financialFilter, setFinancialFilter] = useState<FinancialFilterOption>('ALL');

  const entityType: EntityType = type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
  const { columns, filters, formatValue, sortData, filterData } = useDynamicColumns({ entityType });
  const [dynamicSort, setDynamicSort] = useState<SortState | null>(null);
  const [dynamicFilterValues, setDynamicFilterValues] = useState<Record<string, any>>({});
  const [showDynamicFilterPanel, setShowDynamicFilterPanel] = useState(false);
  const [allEnums, setAllEnums] = useState<Record<string, EnumItem[]>>({});
  const contractRefreshVersion = useStore((state) => state.refreshVersions.contracts);
  const currentUser = useStore((state) => state.currentUser);
  // 当前环节与处理人（合同跟踪数据）
  const [currentSteps, setCurrentSteps] = useState<Map<number, ContractTrackingRow>>(new Map());
  useEffect(() => {
    api.getContractTracking({ box: 'all', type })
      .then((rows) => setCurrentSteps(new Map(rows.map((r) => [r.contract_id, r]))))
      .catch(() => setCurrentSteps(new Map()));
  }, [type, contractRefreshVersion]);

  // 权限（仅界面显隐，后端仍会校验）
  const permPrefix = type === 'purchase' ? 'purchase_contract' : 'sales_contract';
  const canCreate = useCan(`${permPrefix}.create`);
  const canEdit = useCan(`${permPrefix}.edit`);
  const canChange = useCan(`${permPrefix}.change`);
  const canTransferOwner = useCan('contract.owner.transfer');
  const canViewAmounts = useCanViewAmounts();
  const money = (value: unknown) => (canViewAmounts ? `¥${Number(value || 0).toLocaleString()}` : '—');
  const canModify = (status?: string) => status !== 'VOID' && (status === 'APPROVED' ? canChange : canEdit);

  // 合同负责人：新建时默认本人；之后通过“移交负责人”修改
  const [ownerId, setOwnerId] = useState<number | null>(null);
  const [ownerTransfer, setOwnerTransfer] = useState<{ owner_id: number | null; reason: string } | null>(null);

  const activeSchema = type === 'purchase' ? purchaseSchema : salesSchema;

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isDirty },
    watch,
  } = useForm({
    resolver: zodResolver(activeSchema),
  });

  const watchedValues = watch();
  const watchedCustomerId = type === 'sales' ? Number((watchedValues as any)?.customer_id || 0) : 0;
  const isWorkbenchActive = workbenchMode !== 'list';
  const isFormMode = workbenchMode === 'create' || workbenchMode === 'edit' || workbenchMode === 'change';
  const isViewMode = workbenchMode === 'view';
  const isChangeMode = workbenchMode === 'change';

  const allContracts = type === 'purchase' ? purchaseContracts : salesContracts;
  const selectedContract = useMemo(() => {
    if (!activeContractId) return null;
    return (allContracts as any[]).find((item) => item.id === activeContractId) || null;
  }, [activeContractId, allContracts]);

  const buildDraftLinesSignature = useCallback(
    (lines: ContractDraftLineItem[]) =>
      JSON.stringify(
        lines
          .filter((line) => Number(line.product_model_id || 0) > 0)
          .map((line) => ({
            id: line.id || null,
            product_model_id: Number(line.product_model_id || 0),
            product_name: line.product_name || '',
            quantity: Number(line.quantity || 0),
            unit_price: Number(line.unit_price || 0),
            amount: Number(line.amount || 0),
            delivered_quantity: Number(line.delivered_quantity || 0),
            shipped_quantity: Number(line.shipped_quantity || 0),
          }))
      ),
    []
  );

  const loadData = useCallback(() => {
    setIsLoading(true);
    Promise.all([type === 'purchase' ? api.getPurchaseContracts() : api.getSalesContracts(), api.getCompanies()])
      .then(([contracts, companyList]) => {
        if (type === 'purchase') setPurchaseContracts(contracts as PurchaseContract[]);
        else setSalesContracts(contracts as SalesContract[]);
        setCompanies(companyList);
      })
      .finally(() => setIsLoading(false));
  }, [type]);

  useEffect(() => {
    loadData();
  }, [loadData, contractRefreshVersion]);

  const loadWorkbenchTerms = useCallback(
    async (contractId: number) => {
      try {
        const view = await api.getPaymentTerms(type, contractId);
        const drafts = toTermDrafts(view);
        setTermDrafts(drafts);
        setInitialTermsSignature(termsSignature(drafts));
        setLockedTermIds(view.terms.filter((t) => t.settled_amount !== 0 || t.invoiced_amount !== 0).map((t) => t.id));
      } catch (err: any) {
        toast.error(err?.message || '加载款项失败');
      }
    },
    [type]
  );

  const loadWorkbenchLines = useCallback(
    async (contractId: number, options?: { markAsClean?: boolean }) => {
      if (!contractId) return;
      setWorkbenchLinesLoading(true);
      try {
        const lines = type === 'purchase'
          ? await api.getPurchaseContractLines(contractId)
          : await api.getSalesContractLines(contractId);
        const nextDraftLines = lines.map((line) => toDraftContractLine(type, line as any));
        setDraftLines(nextDraftLines);
        if (options?.markAsClean) {
          setInitialDraftLinesSignature(buildDraftLinesSignature(nextDraftLines));
        }
      } catch (err: any) {
        console.error(err);
        toast.error(err?.message || '加载合同明细失败');
      } finally {
        setWorkbenchLinesLoading(false);
      }
    },
    [buildDraftLinesSignature, type]
  );

  useEffect(() => {
    if (!isWorkbenchActive || !isFormMode) return;
    if (products.length > 0) return;

    setProductsLoading(true);
    api.getProducts()
      .then((data) => setProducts(data))
      .catch((err: any) => {
        console.error(err);
        toast.error(err?.message || '加载产品列表失败');
      })
      .finally(() => setProductsLoading(false));
  }, [isWorkbenchActive, isFormMode, products.length]);

  useEffect(() => {
    if (type !== 'sales') return;
    if (!isWorkbenchActive || !isFormMode) return;

    if (!watchedCustomerId) {
      setTerminalCustomers([]);
      setTerminalCustomerCacheKey(null);
      return;
    }

    const customerChanged = terminalCustomerCacheKey !== null && terminalCustomerCacheKey !== watchedCustomerId;
    if (terminalCustomerCacheKey !== watchedCustomerId) {
      setTerminalCustomerCacheKey(watchedCustomerId);
    }
    if (customerChanged) {
      setValue('terminal_customer_id', 0, { shouldValidate: true, shouldDirty: true });
    }

    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(watchedCustomerId)
      .then((list) => {
        setTerminalCustomers(list);
        if (list.length === 1 && (customerChanged || !Number((watchedValues as any)?.terminal_customer_id))) {
          setValue('terminal_customer_id', list[0].id, { shouldValidate: true, shouldDirty: customerChanged });
        }
      })
      .catch((err: any) => {
        console.error(err);
        setTerminalCustomers([]);
        toast.error(err?.message || '加载终端客户失败');
      })
      .finally(() => setTerminalCustomersLoading(false));
  }, [type, isWorkbenchActive, isFormMode, watchedCustomerId, terminalCustomerCacheKey, setValue]);

  const goodsAmount = useMemo(() => Number(calculateDraftLinesAmount(draftLines).toFixed(2)), [draftLines]);
  const rawAdjustment = Number((watchedValues as any)?.adjustment_amount ?? 0);
  const adjustmentAmountValue = Number.isFinite(rawAdjustment) ? rawAdjustment : 0;
  const derivedTotalAmount = useMemo(() => Number((goodsAmount + adjustmentAmountValue).toFixed(2)), [goodsAmount, adjustmentAmountValue]);
  const effectiveDraftLines = useMemo(
    () => draftLines.filter((line) => Number(line.product_model_id || 0) > 0 && Number(line.quantity || 0) > 0),
    [draftLines]
  );
  const effectiveDraftQty = useMemo(
    () => effectiveDraftLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
    [effectiveDraftLines]
  );
  const termSumCents = useMemo(
    () => termDrafts.reduce((sum, t) => sum + Math.round(Number(t.amount || 0) * 100), 0),
    [termDrafts]
  );
  const termsMatched = termDrafts.length === 0 || termSumCents === Math.round(derivedTotalAmount * 100);
  const supplierOptions = useMemo(() => companies.filter((item) => item.type_code === 'SUPPLIER'), [companies]);
  const customerOptions = useMemo(() => companies.filter((item) => item.type_code === 'CUSTOMER'), [companies]);
  const customFieldsSignature = useMemo(() => JSON.stringify(customFields || {}), [customFields]);
  const draftLinesSignature = useMemo(() => buildDraftLinesSignature(draftLines), [draftLines, buildDraftLinesSignature]);
  const termsChanged = termsSignature(termDrafts) !== initialTermsSignature;
  const hasUnsavedWorkbenchChanges = isDirty || draftLinesSignature !== initialDraftLinesSignature || customFieldsSignature !== initialCustomFieldsSignature || termsChanged;

  useEffect(() => {
    if (!isFormMode) return;
    setValue('total_amount', derivedTotalAmount, { shouldValidate: true, shouldDirty: false });
  }, [derivedTotalAmount, isFormMode, setValue]);

  useEffect(() => {
    api.getEnums()
      .then((enumGroups) => {
        const pay = enumGroups.find((item) => item.code === 'PAYMENT_PROGRESS');
        const inv = enumGroups.find((item) => item.code === 'INVOICE_PROGRESS');
        const rec = enumGroups.find((item) => item.code === 'RECEIVE_PROGRESS');

        if (pay) {
          const map: Record<string, EnumItem> = {};
          pay.items.forEach((item) => {
            map[item.id] = item;
          });
          setPaymentProgressMap(map);
        }
        if (inv) {
          const map: Record<string, EnumItem> = {};
          inv.items.forEach((item) => {
            map[item.id] = item;
          });
          setInvoiceProgressMap(map);
        }
        if (rec) {
          const map: Record<string, EnumItem> = {};
          rec.items.forEach((item) => {
            map[item.id] = item;
          });
          setReceiveProgressMap(map);
        }

        const enumMap: Record<string, EnumItem[]> = {};
        enumGroups.forEach((item) => {
          enumMap[item.code] = item.items;
        });
        setAllEnums(enumMap);
      })
      .catch(() => {
        // ignore enum errors for list rendering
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
        warranty_years: payload.warranty_years ?? '',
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
      warranty_years: payload.warranty_years ?? '',
      warranty_start_date: payload.warranty_start_date || '',
      warranty_end_date: payload.warranty_end_date || '',
      delivery_deadline: payload.delivery_deadline || '',
      remarks: payload.remarks || '',
    };
  };

  const resetWorkbenchState = useCallback(() => {
    setChangeReason('');
    setCustomFields({});
    setDraftLines([]);
    setTermDrafts([]);
    setInitialTermsSignature('[]');
    setLockedTermIds([]);
    setWorkbenchAuditStatus('DRAFT');
    setInitialDraftLinesSignature('[]');
    setInitialCustomFieldsSignature('{}');
    setWorkbenchLinesLoading(false);
    setTerminalCustomers([]);
    setTerminalCustomerCacheKey(null);
  }, []);

  const openCreate = useCallback(() => {
    resetWorkbenchState();
    setOwnerId(currentUser && currentUser.id > 0 ? currentUser.id : null);
    setDraftLines([createEmptyDraftLine(type)]);

    const today = localDate(Date.now());

    reset({
      contract_no: generateCode(type === 'purchase' ? 'PO' : 'SO'),
      total_amount: 0,
      adjustment_amount: 0,
      created_at: today,
      signed_date: today,
      warranty_years: 1,
      warranty_start_date: null,
      warranty_end_date: null,
      supplier_id: 0,
      customer_id: 0,
      terminal_customer_id: 0,
      project_name: '',
      delivery_deadline: '',
      notes: '',
      remarks: '',
    });

    setActiveContractId(null);
    setWorkbenchMode('create');
  }, [resetWorkbenchState, reset, type, currentUser]);

  const setWarrantyYearsQuick = useCallback(
    (years: number) => {
      setValue('warranty_years', years, { shouldValidate: true, shouldDirty: true });
    },
    [setValue]
  );

  const openContractWorkbench = useCallback(
    (contract: any, mode: Extract<WorkbenchMode, 'view' | 'edit' | 'change'>) => {
      resetWorkbenchState();
      setActiveContractId(contract.id);
      setWorkbenchMode(mode);
      setWorkbenchAuditStatus((contract.audit_status || 'DRAFT') as AuditStatus);
      const nextCustomFields = contract.custom_fields || {};
      setCustomFields(nextCustomFields);
      setInitialCustomFieldsSignature(JSON.stringify(nextCustomFields || {}));
      reset(buildFormValuesFromPayload(contract));
      if (mode === 'edit' || mode === 'change') {
        void loadWorkbenchLines(contract.id, { markAsClean: true });
        void loadWorkbenchTerms(contract.id);
      }
    },
    [resetWorkbenchState, reset, loadWorkbenchLines, loadWorkbenchTerms]
  );

  // 从「我的待办」进入（收款待确认、跟进到期）：列表加载后打开该合同（WP6）
  const [focusContractId, setFocusContractId] = useState<number | null>(null);
  useFocusTarget(type === 'purchase' ? 'purchase-contracts' : 'sales-contracts', (t) => { if (t.id) setFocusContractId(t.id); });
  useEffect(() => {
    if (!focusContractId || isLoading) return;
    const target = (allContracts as any[]).find((item) => item.id === focusContractId);
    setFocusContractId(null);
    if (target) openContractWorkbench(target, 'view');
    else toast.error('没有找到该合同，可能不在你的数据范围内');
  }, [focusContractId, isLoading, allContracts, openContractWorkbench]);

  const handleReturnToList = () => {
    setWorkbenchMode('list');
    setActiveContractId(null);
    resetWorkbenchState();
  };

  const onSubmit = async (data: any) => {
    try {
      const effectiveLines = draftLines.filter((line) => Number(line.product_model_id || 0) > 0);
      if (effectiveLines.length === 0) {
        toast.error(type === 'purchase' ? '请至少填写一条有效采购明细' : '请至少填写一条有效销售明细');
        return;
      }
      if (effectiveLines.some((line) => !(Number(line.quantity || 0) > 0) || Number(line.unit_price || 0) < 0)) {
        toast.error('明细数量必须大于 0 且单价不能为负');
        return;
      }
      if (termDrafts.length > 0 && !termsMatched) {
        toast.error('款项计划合计与合同总额不一致，请调整后再保存');
        return;
      }
      if (isChangeMode && !changeReason.trim()) {
        toast.error('变更原因必填');
        return;
      }

      const normalizedLines = effectiveLines.map(({ client_key, amount, delivered_quantity, shipped_quantity, ...line }) => ({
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
        ...(workbenchMode === 'create' && ownerId ? { owner_id: ownerId } : {}),
      };
      // 变更单：款项与明细一起提交（有款项时合计须等于变更后的总额）
      const changeTerms = isChangeMode && (termsChanged || termDrafts.length > 0) ? { terms: termDrafts } : {};

      let result: any;
      if (type === 'purchase') {
        const supplier = companies.find((item) => item.id === Number(data.supplier_id));
        payload = { ...payload, supplier_name: supplier?.name };
        if (isChangeMode && activeContractId) {
          result = await api.changePurchaseContract(activeContractId, { ...payload, ...changeTerms, reason: changeReason.trim() } as any);
        } else if (workbenchMode === 'edit' && activeContractId) {
          result = await api.updatePurchaseContract(activeContractId, payload);
        } else {
          result = await api.createPurchaseContract(payload);
        }
      } else {
        const customer = companies.find((item) => item.id === Number(data.customer_id));
        payload = { ...payload, sign_company_name: customer?.name };
        if (isChangeMode && activeContractId) {
          result = await api.changeSalesContract(activeContractId, { ...payload, ...changeTerms, reason: changeReason.trim() } as any);
        } else if (workbenchMode === 'edit' && activeContractId) {
          result = await api.updateSalesContract(activeContractId, payload);
        } else {
          result = await api.createSalesContract(payload);
        }
      }

      if (isChangeMode) {
        // 已审核合同的修改是变更单：审批通过后才写入合同
        const cr = result?.change_request;
        if (cr?.status === 'APPLY_FAILED') toast.error(`变更单 ${cr.change_no} 未生效：${cr.apply_error}`);
        else if (cr?.status === 'APPROVED') toast.success(`变更单 ${cr.change_no} 已生效`);
        else toast.success(`变更单 ${cr?.change_no ?? ''} 已提交审批，审批期间合同按原内容继续执行`);
        setChangeReason('');
        loadData();
        setWorkbenchMode('view');
        return;
      }

      const savedId = Number(result?.id || activeContractId);
      const nextAuditStatus = (result?.audit_status || 'DRAFT') as AuditStatus;
      if (termsChanged) {
        const saved = await api.savePaymentTerms(type, savedId, termDrafts);
        if (saved.warnings?.length) toast.warning(saved.warnings[0]);
      }
      const nextFormValues = buildFormValuesFromPayload(payload);

      setActiveContractId(savedId);
      setWorkbenchMode('edit');
      setChangeReason('');
      setWorkbenchAuditStatus(nextAuditStatus);
      reset(nextFormValues);
      setInitialCustomFieldsSignature(JSON.stringify(customFields || {}));
      await loadWorkbenchLines(savedId, { markAsClean: true });
      await loadWorkbenchTerms(savedId);
      loadData();

      toast.success('合同保存成功');
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || (isChangeMode ? '发起合同变更失败' : '操作失败'));
    }
  };

  const refreshWorkbenchExecution = async () => {
    if (!activeContractId) return;
    await loadWorkbenchLines(activeContractId, { markAsClean: true });
    loadData();
  };

  const handleDynamicSort = useCallback((fieldKey: string) => {
    setDynamicSort((prev) => {
      if (prev?.field === fieldKey) {
        if (prev.direction === 'asc') return { field: fieldKey, direction: 'desc' };
        return null;
      }
      return { field: fieldKey, direction: 'asc' };
    });
  }, []);

  const handleDynamicFilterChange = useCallback((key: string, value: any) => {
    setDynamicFilterValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleClearDynamicFilters = useCallback(() => {
    setDynamicFilterValues({});
  }, []);

  const getPaymentProgressCode = (contract: PurchaseContract): string => {
    const total = contract.total_amount || 0;
    const paid = contract.paid_amount || 0;
    if (!total || paid <= 0) return 'NOT_STARTED';
    if (paid >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  const getReceiveProgressCode = (contract: SalesContract): string => {
    const total = contract.total_amount || 0;
    const received = contract.received_amount || 0;
    if (!total || received <= 0) return 'NOT_STARTED';
    if (received >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  const getInvoiceProgressCode = (contract: SalesContract): string => {
    const total = contract.total_amount || 0;
    const invoiced = contract.invoiced_amount || 0;
    if (!total || invoiced <= 0) return 'NOT_STARTED';
    if (invoiced >= total) return 'COMPLETED';
    return 'PARTIAL';
  };

  const getExecutionStatusCode = (contract: any): ExecutionFilterOption => {
    const planned = Number(contract.planned_quantity || 0);
    const executed = Number(type === 'purchase' ? contract.inbound_quantity || 0 : contract.outbound_quantity || 0);
    if (planned <= 0) return executed > 0 ? 'PARTIAL' : 'NOT_STARTED';
    if (executed <= 0) return 'NOT_STARTED';
    if (executed >= planned) return 'COMPLETED';
    return 'PARTIAL';
  };

  const currentContracts = useMemo(() => {
    let result = allContracts.filter((contract: any) => {
      if (executionFilter !== 'ALL') {
        const execStatus = getExecutionStatusCode(contract);
        if (execStatus !== executionFilter) return false;
      }

      if (financialFilter !== 'ALL') {
        const financialStatus = type === 'purchase'
          ? (getPaymentProgressCode(contract as PurchaseContract) as FinancialFilterOption)
          : (getReceiveProgressCode(contract as SalesContract) as FinancialFilterOption);
        if (financialStatus !== financialFilter) return false;
      }

      return true;
    });

    result = filterData(result, dynamicFilterValues);
    result = sortData(result, dynamicSort);
    return result;
  }, [allContracts, executionFilter, financialFilter, type, dynamicFilterValues, dynamicSort, filterData, sortData]);

  const renderProgressBadge = (dict: Record<string, EnumItem>, code: string | undefined, fallback: string) => {
    if (code && dict[code]) {
      const item = dict[code];
      const base = item.color || 'neutral';
      const colorMap = getColorMap(base);
      return (
        <span
          className="inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.15em]"
          style={{ backgroundColor: colorMap.bg50, color: colorMap.text700, borderColor: colorMap.border100 }}
        >
          {item.label}
        </span>
      );
    }

    return <span className="ew-pill ew-pill-neutral">{fallback}</span>;
  };

  const financialAmount = type === 'purchase'
    ? Number((selectedContract as PurchaseContract | null)?.paid_amount || 0)
    : Number((selectedContract as SalesContract | null)?.received_amount || 0);
  const invoiceAmount = Number((selectedContract as any)?.invoiced_amount || 0);
  const headerGoodsAmount = isViewMode
    ? Number((selectedContract as any)?.goods_amount || 0)
    : goodsAmount;

  const renderListView = () => (
    <div className="space-y-6">
      <section className="ew-workbench-shell space-y-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="ew-kicker">合同管理</div>
            <h1 className="ew-page-title">{type === 'purchase' ? '采购合同' : '销售合同'}</h1>
            <p className="ew-page-subtitle">列表、详情、编辑、变更统一切换到同一工作台，减少弹窗层级。</p>
          </div>
          {canCreate && (
            <button type="button" onClick={openCreate} className="ew-btn-primary">
              新建合同
            </button>
          )}
        </div>

        <div className="ew-card space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="ew-kicker">筛选条件</div>
            <label className="ew-filter-field">
              <span>{type === 'purchase' ? '入库状态' : '出库状态'}</span>
              <select value={executionFilter} onChange={(e) => setExecutionFilter(e.target.value as ExecutionFilterOption)} className="ew-input">
                <option value="ALL">全部</option>
                <option value="NOT_STARTED">{type === 'purchase' ? '未到货' : '未出库'}</option>
                <option value="PARTIAL">{type === 'purchase' ? '部分入库' : '部分出库'}</option>
                <option value="COMPLETED">已完成</option>
              </select>
            </label>

            <label className="ew-filter-field">
              <span>{type === 'purchase' ? '付款状态' : '收款状态'}</span>
              <select value={financialFilter} onChange={(e) => setFinancialFilter(e.target.value as FinancialFilterOption)} className="ew-input">
                <option value="ALL">全部</option>
                <option value="NOT_STARTED">{type === 'purchase' ? '未付款' : '未收款'}</option>
                <option value="PARTIAL">{type === 'purchase' ? '部分付款' : '部分收款'}</option>
                <option value="COMPLETED">{type === 'purchase' ? '已结清' : '已收齐'}</option>
              </select>
            </label>

            {filters.length > 0 && (
              <button
                type="button"
                onClick={() => setShowDynamicFilterPanel((prev) => !prev)}
                className={showDynamicFilterPanel || Object.keys(dynamicFilterValues).some((key) => dynamicFilterValues[key]) ? 'ew-btn-secondary' : 'ew-btn-outline'}
              >
                自定义筛选
              </button>
            )}

            {(executionFilter !== 'ALL' || financialFilter !== 'ALL' || Object.keys(dynamicFilterValues).some((key) => dynamicFilterValues[key])) && (
              <button
                type="button"
                onClick={() => {
                  setExecutionFilter('ALL');
                  setFinancialFilter('ALL');
                  setDynamicFilterValues({});
                }}
                className="ew-btn-outline"
              >
                清除筛选
              </button>
            )}

            <div className="ml-auto text-sm text-[var(--ew-text-muted)]">显示 {currentContracts.length} / {allContracts.length} 条记录</div>
          </div>

          {showDynamicFilterPanel && filters.length > 0 && (
            <div className="rounded-lg bg-[var(--ew-surface-container)] p-4">
              <DynamicFilterPanel
                filters={filters}
                values={dynamicFilterValues}
                onChange={handleDynamicFilterChange}
                onClear={handleClearDynamicFilters}
              />
            </div>
          )}
        </div>

        <div className="ew-card p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="ew-table w-full text-sm text-left">
              <thead>
                <tr>
                  <th>合同编号</th>
                  <th>{type === 'purchase' ? '供应商' : '客户'}</th>
                  {type === 'sales' && <th>终端客户</th>}
                  {type === 'sales' && <th>项目名称</th>}
                  <th>负责人</th>
                  {canViewAmounts && <th className="text-right">总金额</th>}
                  {canViewAmounts && <th className="text-right">{type === 'purchase' ? '已付款' : '已收款'}</th>}
                  {type === 'purchase' ? <th>付款进度</th> : <><th>收款进度</th><th>开票进度</th></>}
                  <th>{type === 'purchase' ? '到货情况' : '出库情况'}</th>
                  <th>审核状态</th>
                  <th>当前环节 / 处理人</th>
                  {columns.map((column) => (
                    <DynamicColumnHeader key={column.key} column={column} sortState={dynamicSort} onSort={handleDynamicSort} />
                  ))}
                  <th className="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={(type === 'sales' ? 11 : 8) + (canViewAmounts ? 2 : 0) + columns.length} className="px-6 py-10 text-center text-[var(--ew-text-muted)]">
                      加载数据中...
                    </td>
                  </tr>
                ) : currentContracts.length === 0 ? (
                  <tr>
                    <td colSpan={(type === 'sales' ? 11 : 8) + (canViewAmounts ? 2 : 0) + columns.length} className="px-6 py-10 text-center text-[var(--ew-text-muted)]">
                      暂无合同记录。
                    </td>
                  </tr>
                ) : (
                  currentContracts.map((contract: any) => (
                    <tr key={contract.id}>
                      <td className="font-mono font-semibold text-[var(--ew-text-primary)]">{contract.contract_no}</td>
                      <td>{type === 'purchase' ? contract.supplier_name : contract.sign_company_name}</td>
                      {type === 'sales' && <td>{contract.terminal_customer_name || '-'}</td>}
                      {type === 'sales' && <td>{contract.project_name || '-'}</td>}
                      <td>{contract.owner_name || '-'}</td>
                      {canViewAmounts && <td className="text-right font-semibold">{money(contract.total_amount)}</td>}
                      {canViewAmounts && <td className="text-right">{money(type === 'purchase' ? contract.paid_amount : contract.received_amount)}</td>}
                      {type === 'purchase' ? (
                        <td>{renderProgressBadge(paymentProgressMap, getPaymentProgressCode(contract as PurchaseContract), '未付款')}</td>
                      ) : (
                        <>
                          <td>{renderProgressBadge(receiveProgressMap, getReceiveProgressCode(contract as SalesContract), '未收款')}</td>
                          <td>{renderProgressBadge(invoiceProgressMap, getInvoiceProgressCode(contract as SalesContract), '未开票')}</td>
                        </>
                      )}
                      <td>{type === 'purchase' ? contract.inbound_status || '未到货' : contract.outbound_status || '未出库'}</td>
                      <td>
                        <span className={`ew-pill ${getAuditToneClass(contract.audit_status)}`}>{getAuditLabel(contract.audit_status)}</span>
                      </td>
                      <td style={{ minWidth: 200 }}>
                        <CurrentStepsCell steps={currentSteps.get(contract.id)?.current_steps ?? []} compact />
                        {currentSteps.get(contract.id)?.stuck && <StuckFlag reasons={currentSteps.get(contract.id)!.stuck_reasons} />}
                      </td>
                      {columns.map((column) => (
                        <td key={column.key} className="px-4 py-4">
                          <DynamicColumnRenderer
                            column={column}
                            value={contract.custom_fields?.[column.key]}
                            enumItems={column.options_code ? allEnums[column.options_code] : undefined}
                            maxWidth={column.width}
                          />
                        </td>
                      ))}
                      <td>
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => openContractWorkbench(contract, 'view')} className="ew-btn-outline">
                            详情
                          </button>
                          {canModify(contract.audit_status) && (
                            <button
                              type="button"
                              onClick={() => openContractWorkbench(contract, contract.audit_status === 'APPROVED' ? 'change' : 'edit')}
                              className="ew-btn-secondary"
                            >
                              {contract.audit_status === 'APPROVED' ? '变更' : '编辑'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );

  const renderWorkbenchHeader = () => (
    <div className="ew-card">
      <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
        <div className="space-y-3">
          <button type="button" onClick={handleReturnToList} className="ew-btn-outline">
            返回列表
          </button>
          <div>
            <div className="ew-kicker">合同工作台</div>
            <h2 className="ew-page-title">{getWorkbenchTitle(type, workbenchMode)}</h2>
            <p className="ew-page-subtitle">
              {isViewMode
                ? '当前合同详情在页面内联展开，可直接切换到编辑或变更。'
                : '合同头、合同明细、执行区都收口在同一工作台中处理。'}
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:min-w-[360px]">
          <div className="ew-stat-card">
            <span className="ew-stat-label">审核状态</span>
            <div className="mt-2"><span className={`ew-pill ${getAuditToneClass(selectedContract?.audit_status || workbenchAuditStatus)}`}>{getAuditLabel(selectedContract?.audit_status || workbenchAuditStatus)}</span></div>
          </div>
          <div className="ew-stat-card">
            <span className="ew-stat-label">合同负责人</span>
            <div className="ew-stat-value text-base">{workbenchMode === 'create' ? (currentUser?.display_name ?? '-') : (selectedContract?.owner_name || '-')}</div>
          </div>
          {canViewAmounts && (
            <>
              <div className="ew-stat-card">
                <span className="ew-stat-label">{type === 'purchase' ? '财务累计' : '回款累计'}</span>
                <div className="ew-stat-value">{money(financialAmount)}</div>
              </div>
              <div className="ew-stat-card">
                <span className="ew-stat-label">货值合计</span>
                <div className="ew-stat-value">{money(headerGoodsAmount)}</div>
              </div>
              <div className="ew-stat-card">
                <span className="ew-stat-label">已开票 / 已到票</span>
                <div className="ew-stat-value">{money(invoiceAmount)}</div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  const renderReadonlyWorkbench = () => {
    if (!selectedContract) {
      return (
        <div className="ew-card text-center text-[var(--ew-text-muted)]">未找到合同数据，请返回列表重试。</div>
      );
    }

    return (
      <div className="space-y-6">
        {renderWorkbenchHeader()}
        <div className="ew-card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ew-outline-soft)] pb-4">
            <div>
              <div className="ew-kicker">快捷操作</div>
              <div className="text-lg font-semibold text-[var(--ew-text-primary)]">{selectedContract.contract_no}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              {canTransferOwner && selectedContract.audit_status !== 'VOID' && (
                <button type="button" className="ew-btn-outline" onClick={() => setOwnerTransfer({ owner_id: null, reason: '' })}>
                  移交负责人
                </button>
              )}
              {canModify(selectedContract.audit_status) && (
                <button
                  type="button"
                  onClick={() => openContractWorkbench(selectedContract, selectedContract.audit_status === 'APPROVED' ? 'change' : 'edit')}
                  className="ew-btn-primary"
                >
                  {selectedContract.audit_status === 'APPROVED' ? '发起变更' : '进入编辑'}
                </button>
              )}
            </div>
          </div>
          <div className="pt-6">
            <ContractDetailTabs contract={selectedContract} type={type} onUpdate={loadData} />
          </div>
        </div>
      </div>
    );
  };

  const renderCompactFormHeader = () => {
    const currentContractNo = String((watchedValues as any)?.contract_no || selectedContract?.contract_no || '');
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={handleReturnToList} className="ew-btn-outline">
            ← 返回列表
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-semibold tracking-tight" style={{ color: 'var(--ew-text-primary)' }}>
                {getWorkbenchTitle(type, workbenchMode)}
              </h2>
              <span className={`ew-pill ${getAuditToneClass(selectedContract?.audit_status || workbenchAuditStatus)}`}>
                {getAuditLabel(selectedContract?.audit_status || workbenchAuditStatus)}
              </span>
              {currentContractNo && (
                <span className="font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                  {currentContractNo}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
              {type === 'purchase'
                ? '按「供应商 → 采购明细与金额 → 付款计划」顺序录入，明细变动会自动重算总额与按比例付款计划。'
                : '按「客户与项目 → 销售明细与金额 → 收款计划」顺序录入，明细变动会自动重算总额与按比例收款计划。'}
            </p>
          </div>
        </div>
      </div>
    );
  };

  const renderFormWorkbench = () => {
    const isCreateOrDraftEdit = workbenchMode === 'create' || (workbenchMode === 'edit' && workbenchAuditStatus === 'DRAFT');
    const yuan = (n: number) => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    return (
      <div className="space-y-5 pb-4">
        {isCreateOrDraftEdit ? renderCompactFormHeader() : renderWorkbenchHeader()}

        <form id="contractWorkbenchForm" onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          {isChangeMode && (
            <div className="ew-banner ew-banner-warning">
              当前是发起变更单：提交后按“变更单经过的审批环节”审批，通过后才写入合同；审批期间合同按原内容继续执行。
            </div>
          )}

          {/* 1. 基本信息：3 列紧凑布局，高频必填全在第一行 */}
          <section className="ew-card space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="ew-section-title">1. 基本信息</h3>
              <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                <span style={{ color: 'var(--ew-error)' }}>*</span> 为必填项
              </span>
            </div>

            {type === 'purchase' ? (
              <>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="ew-field">
                    <span>供应商 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <input type="hidden" {...register('supplier_id')} />
                    <CompanyComboSelect
                      companies={supplierOptions}
                      value={Number((watchedValues as any)?.supplier_id || 0)}
                      disabled={workbenchMode !== 'create'}
                      placeholder="输入供应商名称搜索选择…"
                      onChange={(id) => setValue('supplier_id', id, { shouldValidate: true, shouldDirty: true })}
                    />
                    {(errors as any).supplier_id && <span className="ew-error-text">{(errors as any).supplier_id.message as string}</span>}
                  </div>
                  <label className="ew-field">
                    <span>签订日期 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <input type="date" {...register('created_at')} className="ew-input" />
                  </label>
                  <label className="ew-field">
                    <span>合同负责人</span>
                    {workbenchMode === 'create' ? (
                      <UserPicker value={ownerId} onChange={setOwnerId} roles={CONTRACT_OWNER_ROLES} placeholder="默认本人" />
                    ) : (
                      <input type="text" readOnly disabled value={selectedContract?.owner_name || currentUser?.display_name || '-'} className="ew-input ew-input-readonly" />
                    )}
                  </label>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <label className="ew-field">
                    <span>合同编号</span>
                    <input {...register('contract_no')} readOnly className="ew-input ew-input-readonly font-mono" />
                  </label>
                  <div className="ew-field">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[0.8125rem] font-medium" style={{ color: 'var(--foreground)' }}>维保期限（年）</span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3].map((yr) => (
                          <button
                            key={yr}
                            type="button"
                            onClick={() => setWarrantyYearsQuick(yr)}
                            className={`ew-btn-sm px-2 py-0.5 text-xs ${Number((watchedValues as any)?.warranty_years) === yr ? 'ew-btn-secondary' : 'ew-btn-outline'}`}
                          >
                            {yr}年
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      {...register('warranty_years')}
                      placeholder="如 1、2、3"
                      className="ew-input font-mono"
                    />
                    {(errors as any).warranty_years && <span className="ew-error-text">{(errors as any).warranty_years.message as string}</span>}
                  </div>
                  <div className="ew-field">
                    <span>维保起止日期（验收合格自动起算）</span>
                    <input
                      type="text"
                      readOnly
                      disabled
                      className="ew-input ew-input-readonly font-mono"
                      value={
                        (watchedValues as any)?.warranty_start_date && (watchedValues as any)?.warranty_end_date
                          ? `${(watchedValues as any).warranty_start_date} ～ ${(watchedValues as any).warranty_end_date}`
                          : ''
                      }
                      placeholder="待到货验收合格后自动计算"
                    />
                  </div>
                </div>

                <label className="ew-field">
                  <span>备注</span>
                  <textarea {...register('notes')} rows={2} className="ew-input ew-textarea" style={{ minHeight: '3.75rem' }} placeholder="可选：交货地点、特殊包装或质保约定…" />
                </label>
              </>
            ) : (
              <>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="ew-field">
                    <span>客户 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <input type="hidden" {...register('customer_id')} />
                    <CompanyComboSelect
                      companies={customerOptions}
                      value={Number((watchedValues as any)?.customer_id || 0)}
                      disabled={workbenchMode !== 'create'}
                      placeholder="输入客户名称搜索选择…"
                      onChange={(id) => setValue('customer_id', id, { shouldValidate: true, shouldDirty: true })}
                    />
                    {(errors as any).customer_id && <span className="ew-error-text">{(errors as any).customer_id.message as string}</span>}
                  </div>

                  <label className="ew-field">
                    <span>终端客户 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <select
                      {...register('terminal_customer_id')}
                      disabled={!watchedCustomerId || terminalCustomersLoading}
                      onChange={(e) => {
                        const nextValue = Number(e.target.value);
                        setValue('terminal_customer_id', nextValue, { shouldValidate: true, shouldDirty: true });
                      }}
                      className="ew-input"
                    >
                      <option value={0}>{terminalCustomersLoading ? '加载中...' : watchedCustomerId ? '选择终端客户...' : '请先选择客户'}</option>
                      {terminalCustomers.map((item) => (
                        <option key={item.id} value={item.id}>{item.name}</option>
                      ))}
                    </select>
                    {(errors as any).terminal_customer_id && <span className="ew-error-text">{(errors as any).terminal_customer_id.message as string}</span>}
                  </label>

                  <label className="ew-field">
                    <span>合同负责人</span>
                    {workbenchMode === 'create' ? (
                      <UserPicker value={ownerId} onChange={setOwnerId} roles={CONTRACT_OWNER_ROLES} placeholder="默认本人" />
                    ) : (
                      <input type="text" readOnly disabled value={selectedContract?.owner_name || currentUser?.display_name || '-'} className="ew-input ew-input-readonly" />
                    )}
                  </label>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <label className="ew-field">
                    <span>合同编号</span>
                    <input {...register('contract_no')} readOnly className="ew-input ew-input-readonly font-mono" />
                  </label>
                  <label className="ew-field">
                    <span>签订日期 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <input type="date" {...register('signed_date')} className="ew-input" />
                  </label>
                  <label className="ew-field">
                    <span>交付截止日期</span>
                    <input type="date" {...register('delivery_deadline')} className="ew-input" />
                  </label>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <label className="ew-field">
                    <span>项目名称 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                    <input {...register('project_name')} className="ew-input" placeholder="如：XX 医院智慧药房改造" />
                    {(errors as any).project_name && <span className="ew-error-text">{(errors as any).project_name.message as string}</span>}
                  </label>
                  <div className="ew-field">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[0.8125rem] font-medium" style={{ color: 'var(--foreground)' }}>维保期限（年）</span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3].map((yr) => (
                          <button
                            key={yr}
                            type="button"
                            onClick={() => setWarrantyYearsQuick(yr)}
                            className={`ew-btn-sm px-2 py-0.5 text-xs ${Number((watchedValues as any)?.warranty_years) === yr ? 'ew-btn-secondary' : 'ew-btn-outline'}`}
                          >
                            {yr}年
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      {...register('warranty_years')}
                      placeholder="如 1、2、3"
                      className="ew-input font-mono"
                    />
                    {(errors as any).warranty_years && <span className="ew-error-text">{(errors as any).warranty_years.message as string}</span>}
                  </div>
                  <div className="ew-field">
                    <span>维保起止日期（验收合格自动起算）</span>
                    <input
                      type="text"
                      readOnly
                      disabled
                      className="ew-input ew-input-readonly font-mono"
                      value={
                        (watchedValues as any)?.warranty_start_date && (watchedValues as any)?.warranty_end_date
                          ? `${(watchedValues as any).warranty_start_date} ～ ${(watchedValues as any).warranty_end_date}`
                          : ''
                      }
                      placeholder="待安装验收通过后自动计算"
                    />
                  </div>
                </div>

                <label className="ew-field">
                  <span>备注</span>
                  <textarea {...register('remarks')} rows={2} className="ew-input ew-textarea" style={{ minHeight: '3.75rem' }} placeholder="可选：交付要求、安装验收约定或补充说明…" />
                </label>
              </>
            )}
          </section>

          {/* 2. 明细与金额汇总（合二为一，先定合同总额再拆款项） */}
          <section className="ew-card space-y-4">
            <h3 className="ew-section-title">
              2. {type === 'purchase' ? '采购明细与金额' : '销售明细与金额'} <span style={{ color: 'var(--ew-error)' }}>*</span>
            </h3>
            <ContractDraftLinesEditor
              type={type}
              lines={draftLines}
              products={products}
              productsLoading={productsLoading}
              showExecutedColumn={workbenchMode !== 'create'}
              onChange={setDraftLines}
              summaryFooter={
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:min-w-[500px]">
                  <div className="rounded-lg border px-3 py-2" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
                    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>明细货值合计</div>
                    <div className="mt-1 font-mono text-base font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
                      {yuan(goodsAmount)}
                    </div>
                  </div>
                  <div className="rounded-lg border px-3 py-2" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                    <label className="block text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                      调整金额（运费/折扣）
                      <input
                        type="number"
                        step="0.01"
                        {...register('adjustment_amount')}
                        placeholder="0"
                        className="mt-1 w-full bg-transparent font-mono text-base font-semibold outline-none"
                        style={{ color: 'var(--ew-text-primary)' }}
                      />
                    </label>
                  </div>
                  <div
                    className="rounded-lg border px-3 py-2"
                    style={{ borderColor: 'var(--ew-primary)', background: 'color-mix(in srgb, var(--ew-primary) 7%, transparent)' }}
                  >
                    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>合同总额（自动计算）</div>
                    <input type="hidden" {...register('total_amount')} />
                    <div className="mt-1 font-mono text-base font-bold" style={{ color: 'var(--ew-primary)' }}>
                      {yuan(derivedTotalAmount)}
                    </div>
                  </div>
                </div>
              }
            />
            {(!isCreateOrDraftEdit && (financialAmount > 0 || invoiceAmount > 0)) && (
              <div className="grid gap-3 pt-1 sm:grid-cols-2">
                <div className="ew-read-panel">{type === 'purchase' ? '已付款' : '已收款'}：{yuan(financialAmount)}</div>
                <div className="ew-read-panel">{type === 'purchase' ? '已到票金额' : '已开票金额'}：{yuan(invoiceAmount)}</div>
              </div>
            )}
          </section>

          {/* 3. 付款 / 收款计划（在总额确定之后，按比例自动跟随总额重算） */}
          <section className="ew-card space-y-4">
            <div>
              <h3 className="ew-section-title">3. {type === 'purchase' ? '付款计划（可选）' : '收款计划（可选）'}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                按比例配置的款项会随明细与调整金额自动重算；不设置则按合同总额统计。
              </p>
            </div>
            <PaymentTermsEditor type={type} total={derivedTotalAmount} value={termDrafts} onChange={setTermDrafts} lockedIds={lockedTermIds} />
          </section>

          {isChangeMode && (
            <section className="ew-card">
              <label className="ew-field">
                <span>变更原因 <span style={{ color: 'var(--ew-error)' }}>*</span></span>
                <textarea
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  rows={3}
                  className="ew-input ew-textarea"
                  placeholder="请填写本次变更原因。"
                />
              </label>
            </section>
          )}

          {/* 自定义字段：无配置字段时自动隐藏，不留空卡片 */}
          <section className={`ew-card space-y-4 ${visibleCustomFieldCount === 0 ? 'hidden' : ''}`}>
            <h3 className="ew-section-title">4. 自定义字段</h3>
            <DynamicFieldRenderer
              entityType={type === 'purchase' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT'}
              values={customFields}
              onChange={(key, value) => setCustomFields((prev) => ({ ...prev, [key]: value }))}
              location={workbenchMode === 'create' ? 'FORM_CREATE' : 'FORM_EDIT'}
              record={{ ...watchedValues, total_amount: derivedTotalAmount, adjustment_amount: adjustmentAmountValue }}
              onVisibleCountChange={setVisibleCustomFieldCount}
            />
          </section>

          {/* 吸底固定汇总与操作栏 */}
          <div
            className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-3 shadow-lg backdrop-blur"
            style={{ background: 'color-mix(in srgb, var(--ew-surface) 94%, transparent)', borderColor: 'var(--ew-outline-soft)' }}
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span style={{ color: 'var(--ew-text-muted)' }}>
                有效明细 <strong style={{ color: 'var(--ew-text-primary)' }}>{effectiveDraftLines.length}</strong> 项 · 合计 <strong className="font-mono" style={{ color: 'var(--ew-text-primary)' }}>{effectiveDraftQty}</strong> 件
              </span>
              <span style={{ color: 'var(--ew-text-muted)' }}>
                合同总额 <strong className="ml-1 font-mono text-base font-bold" style={{ color: 'var(--ew-text-primary)' }}>{yuan(derivedTotalAmount)}</strong>
              </span>
              {termDrafts.length > 0 && (
                <span className={`ew-pill ${termsMatched ? 'ew-pill-success' : 'ew-pill-danger'}`}>
                  {termsMatched ? '款项计划已对齐' : '款项计划与总额不一致'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={handleReturnToList} className="ew-btn-outline">取消</button>
              <button type="submit" className="ew-btn-primary">
                {isChangeMode ? '提交变更单' : type === 'purchase' ? '保存采购合同' : '保存销售合同'}
              </button>
            </div>
          </div>
        </form>

        {activeContractId && (
          <section className="ew-card space-y-4">
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <div className="ew-kicker">执行与财务</div>
                <h3 className="ew-section-title">{type === 'purchase' ? '入库执行区' : '出库执行区'}</h3>
              </div>
              <span className={`ew-pill ${getAuditToneClass(workbenchAuditStatus)}`}>当前状态：{getAuditLabel(workbenchAuditStatus)}</span>
            </div>

            {hasUnsavedWorkbenchChanges ? (
              <div className="ew-banner ew-banner-warning">你当前有未保存的主单或明细改动。先保存，再执行{type === 'purchase' ? '入库' : '出库'}，避免执行基于旧明细。</div>
            ) : workbenchLinesLoading ? (
              <div className="py-10 text-center text-[var(--ew-text-muted)]">加载明细中...</div>
            ) : (
              <ContractLinesTable
                contractId={activeContractId}
                type={type}
                lines={draftLines as any}
                auditStatus={workbenchAuditStatus}
                onRefresh={() => {
                  void refreshWorkbenchExecution();
                }}
              />
            )}
          </section>
        )}
      </div>
    );
  };

  const submitOwnerTransfer = async () => {
    if (!selectedContract || !ownerTransfer?.owner_id) return toast.error('请选择新的合同负责人');
    try {
      const result = await api.transferContractOwner(type, selectedContract.id, ownerTransfer.owner_id, ownerTransfer.reason || undefined);
      toast.success(`合同负责人已移交给 ${result.owner_name}`);
      setOwnerTransfer(null);
      await loadData();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="ew-contract-page space-y-6">
      {workbenchMode === 'list' ? renderListView() : isViewMode ? renderReadonlyWorkbench() : renderFormWorkbench()}
      <Modal isOpen={ownerTransfer !== null} onClose={() => setOwnerTransfer(null)} title="移交合同负责人">
        {ownerTransfer && (
          <div className="space-y-4">
            <p className="text-sm text-[var(--ew-text-secondary)]">当前负责人：{selectedContract?.owner_name || '-'}。移交后合同跟踪、催办提醒都会找新负责人。</p>
            <label className="block">
              <span className="ew-label">新负责人</span>
              <UserPicker
                value={ownerTransfer.owner_id}
                onChange={(id) => setOwnerTransfer({ ...ownerTransfer, owner_id: id })}
                roles={CONTRACT_OWNER_ROLES}
                excludeIds={selectedContract?.owner_id ? [selectedContract.owner_id] : []}
                required
              />
            </label>
            <label className="block">
              <span className="ew-label">原因</span>
              <input className="ew-input" value={ownerTransfer.reason} onChange={(e) => setOwnerTransfer({ ...ownerTransfer, reason: e.target.value })} placeholder="如：分工调整" />
            </label>
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className="ew-btn-outline" onClick={() => setOwnerTransfer(null)}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={submitOwnerTransfer}>确认移交</button>
        </div>
      </Modal>
    </div>
  );
};
