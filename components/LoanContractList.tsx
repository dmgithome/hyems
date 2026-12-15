import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Can } from './Can';
import { api, generateCode } from '../services/api';
import { 
  LoanContract, LoanOrder, Company, TerminalCustomer, EnumItem,
  LOAN_CONTRACT_STATUS, DEPOSIT_STATUS, LoanContractStatus, DepositStatus,
  isContractExpiringSoon, DepositRecord
} from '../types';
import { getColorMap } from './colorUtils';
import { 
  Search, Plus, Calendar, Clock, FileText, AlertTriangle, 
  DollarSign, Lock, X, Filter, Eye, CheckCircle, XCircle, Banknote
} from 'lucide-react';
import { Modal } from './Modal';
import { DynamicFieldRenderer } from './DynamicFieldRenderer';
import { DetailCustomFields } from './DetailCustomFields';
import { toast } from 'sonner';
import { useStore } from '../store/useStore';
import {
  validateLoanContractDates,
  validateOptionalNonNegativeAmount,
} from '../shared/domain/business';
import { localDate } from '../shared/domain/workCalendar';
import { calculateWarrantyEndDate } from '../shared/domain/siteOps';
import { CompanyComboSelect } from './CompanyComboSelect';

// 状态徽章组件
const StatusBadge: React.FC<{ status: LoanContractStatus }> = ({ status }) => {
  const config = LOAN_CONTRACT_STATUS[status];
  if (!config) return <span className="ew-pill ew-pill-neutral">-</span>;
  
  const c = getColorMap(config.color);
  return (
    <span
      className="px-2 py-1 rounded-full text-xs font-medium border"
      style={{ backgroundColor: c.bg100, color: c.text700, borderColor: c.border200 }}
    >
      {config.label}
    </span>
  );
};

// 押金状态徽章组件
const DepositStatusBadge: React.FC<{ status: DepositStatus }> = ({ status }) => {
  const config = DEPOSIT_STATUS[status];
  if (!config) return <span className="ew-pill ew-pill-neutral">-</span>;
  
  const c = getColorMap(config.color);
  return (
    <span
      className="px-2 py-1 rounded-full text-xs font-medium border"
      style={{ backgroundColor: c.bg100, color: c.text700, borderColor: c.border200 }}
    >
      {config.label}
    </span>
  );
};

// 到期预警徽章组件
const ExpiryWarningBadge: React.FC<{ contract: LoanContract }> = ({ contract }) => {
  const isExpiring = isContractExpiringSoon(contract);
  if (!isExpiring) return null;
  
  return (
    <span className="ew-pill ew-pill-warning">
      <AlertTriangle size={12} />
      即将到期
    </span>
  );
};

export const LoanContractList: React.FC = () => {
  const [contracts, setContracts] = useState<LoanContract[]>([]);
  const [customers, setCustomers] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  // 搜索和筛选
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  // 创建合同弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    customerId: 0,
    terminalCustomerId: 0,
    startDate: '',
    endDate: '',
    depositAmount: 0,
    terms: '',
    remarks: '',
    custom_fields: {} as Record<string, any>
  });

  // 详情弹窗
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedContract, setSelectedContract] = useState<(LoanContract & { loan_orders: LoanOrder[] }) | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // 押金操作弹窗
  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [depositForm, setDepositForm] = useState({
    type: 'RECEIVE' as 'RECEIVE' | 'RETURN',
    amount: 0,
    paymentMethod: '',
    remarks: ''
  });
  const [depositRecords, setDepositRecords] = useState<DepositRecord[]>([]);
  const loanContractsRefreshVersion = useStore((state) => state.refreshVersions.loanContracts);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [contractList, companyList] = await Promise.all([
        api.getLoanContracts(),
        api.getCompanies()
      ]);
      setContracts(contractList);
      setCustomers(companyList.filter(c => c.type_code === 'CUSTOMER'));
    } catch (error) {
      toast.error('加载数据失败');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loanContractsRefreshVersion]);

  // 加载终端客户
  useEffect(() => {
    if (!createModalOpen) return;
    if (!createForm.customerId) {
      setTerminalCustomers([]);
      return;
    }
    setTerminalCustomersLoading(true);
    api.getTerminalCustomers(createForm.customerId)
      .then((list) => {
        setTerminalCustomers(list);
        if (list.length === 1) {
          setCreateForm((prev) => (prev.customerId === createForm.customerId && !prev.terminalCustomerId ? { ...prev, terminalCustomerId: list[0].id } : prev));
        }
      })
      .catch(() => setTerminalCustomers([]))
      .finally(() => setTerminalCustomersLoading(false));
  }, [createModalOpen, createForm.customerId]);

  const applyLoanMonths = (months: number) => {
    const base = createForm.startDate || localDate(Date.now());
    const end = calculateWarrantyEndDate(base, months / 12) || base;
    setCreateForm((prev) => ({ ...prev, startDate: base, endDate: end }));
  };

  // 打开创建弹窗
  const openCreate = () => {
    const today = localDate(Date.now());
    const defaultEndDate = calculateWarrantyEndDate(today, 1 / 12) || today;
    
    setCreateForm({
      customerId: 0,
      terminalCustomerId: 0,
      startDate: today,
      endDate: defaultEndDate,
      depositAmount: 0,
      terms: '',
      remarks: '',
      custom_fields: {}
    });
    setCreateModalOpen(true);
  };

  // 创建合同
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.customerId) {
      toast.error('请选择客户');
      return;
    }
    if (!createForm.terminalCustomerId) {
      toast.error('请选择终端客户');
      return;
    }
    if (!createForm.startDate || !createForm.endDate) {
      toast.error('请填写合同期限');
      return;
    }
    const dateViolations = validateLoanContractDates({
      start_date: createForm.startDate,
      end_date: createForm.endDate,
    });
    if (dateViolations.length > 0) {
      toast.error(dateViolations[0].message);
      return;
    }
    const depositViolations = validateOptionalNonNegativeAmount(createForm.depositAmount, {
      field: 'deposit_amount',
      label: '押金金额',
    });
    if (depositViolations.length > 0) {
      toast.error(depositViolations[0].message);
      return;
    }

    try {
      const result = await api.createLoanContract({
        customer_id: createForm.customerId,
        terminal_customer_id: createForm.terminalCustomerId,
        start_date: createForm.startDate,
        end_date: createForm.endDate,
        deposit_amount: createForm.depositAmount,
        terms: createForm.terms,
        remarks: createForm.remarks,
        custom_fields: createForm.custom_fields
      });
      toast.success(`出借合同创建成功，编号：${result.contract_no}`);
      setCreateModalOpen(false);
      loadData();
    } catch (error: any) {
      toast.error(error.message || '创建失败');
    }
  };

  // 查看详情
  const openDetail = async (contract: LoanContract) => {
    setDetailLoading(true);
    setDetailModalOpen(true);
    try {
      const detail = await api.getLoanContractDetail(contract.id);
      setSelectedContract(detail);
      // 同时加载押金记录
      const records = await api.getDepositRecords(contract.id);
      setDepositRecords(records);
    } catch (error) {
      toast.error('加载详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  // 更新合同状态
  const handleStatusChange = async (contract: LoanContract, newStatus: LoanContractStatus) => {
    try {
      await api.updateLoanContractStatus(contract.id, newStatus);
      toast.success('状态更新成功');
      loadData();
      // 如果详情弹窗打开，刷新详情
      if (selectedContract?.id === contract.id) {
        openDetail(contract);
      }
    } catch (error: any) {
      toast.error(error.message || '状态更新失败');
    }
  };

  // 打开押金操作弹窗
  const openDepositModal = (contract: LoanContract, type: 'RECEIVE' | 'RETURN') => {
    setDepositForm({
      type,
      amount: contract.deposit_amount,
      paymentMethod: '',
      remarks: ''
    });
    setDepositModalOpen(true);
  };

  // 记录押金
  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedContract) return;
    
    if (!depositForm.amount || depositForm.amount <= 0) {
      toast.error('请输入有效金额');
      return;
    }
    if (!depositForm.paymentMethod) {
      toast.error('请选择支付方式');
      return;
    }

    try {
      await api.recordDeposit(selectedContract.id, {
        type: depositForm.type,
        amount: depositForm.amount,
        payment_method: depositForm.paymentMethod,
        remarks: depositForm.remarks
      });
      toast.success(depositForm.type === 'RECEIVE' ? '押金收取成功' : '押金退还成功');
      setDepositModalOpen(false);
      // 刷新详情
      openDetail(selectedContract);
      loadData();
    } catch (error: any) {
      toast.error(error.message || '操作失败');
    }
  };

  // 筛选后的合同列表
  const filteredContracts = useMemo(() => {
    let result = [...contracts];
    
    // 搜索过滤
    if (searchTerm) {
      const lower = searchTerm.toLowerCase();
      result = result.filter(c => 
        c.contract_no.toLowerCase().includes(lower) ||
        c.customer_name.toLowerCase().includes(lower) ||
        (c.terminal_customer_name || '').toLowerCase().includes(lower)
      );
    }
    
    // 状态过滤
    if (statusFilter) {
      result = result.filter(c => c.status === statusFilter);
    }
    
    return result;
  }, [contracts, searchTerm, statusFilter]);

  // 渲染借出单状态
  const renderLoanOrderStatus = (order: LoanOrder) => {
    const isOverdue = order.status === 'ACTIVE' && new Date(order.due_date) < new Date();
    if (order.status === 'RETURNED') {
      return <span className="text-[var(--ew-text-muted)] text-xs">已归还</span>;
    }
    if (isOverdue) {
      return <span className="text-[var(--ew-error)] text-xs font-bold">已逾期</span>;
    }
    return <span className="text-[var(--ew-primary)] text-xs">借出中</span>;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">出借管理</div>
          <h1 className="ew-page-title">出借合同管理</h1>
          <p className="ew-page-subtitle">管理设备借用协议，跟踪押金和借出单。</p>
        </div>
        <Can perm="loan_contract.edit">
          <button
            onClick={openCreate}
            className="ew-btn-primary"
          >
            <Plus size={18} />
            新建出借合同
          </button>
        </Can>
      </div>

      {/* 搜索和筛选栏 */}
      <div className="ew-card p-4">
        <div className="ew-table-toolbar">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" size={16} />
            <input
              type="text"
              placeholder="搜索合同编号、客户名称..."
              className="ew-input pl-10"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <select
            className="ew-input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">全部状态</option>
            {Object.entries(LOAN_CONTRACT_STATUS).map(([key, val]) => (
              <option key={key} value={key}>{val.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* 合同列表 */}
      <div className="ew-card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th className="px-6 py-4">合同编号</th>
                <th className="px-6 py-4">客户</th>
                <th className="px-6 py-4">终端客户</th>
                <th className="px-6 py-4">合同期限</th>
                <th className="px-6 py-4">押金</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4">预警</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">
                    加载数据中...
                  </td>
                </tr>
              ) : filteredContracts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">
                    暂无出借合同记录。
                  </td>
                </tr>
              ) : (
                filteredContracts.map((contract) => (
                  <tr key={contract.id}>
                    <td className="px-6 py-4">
                      <span className="font-mono font-medium text-[var(--ew-text-primary)]">{contract.contract_no}</span>
                    </td>
                    <td className="px-6 py-4">
                      <div className="font-medium text-[var(--ew-text-primary)]">{contract.customer_name}</div>
                    </td>
                    <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                      {contract.terminal_customer_name || '-'}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2 text-xs text-[var(--ew-text-secondary)]">
                        <Calendar size={12} />
                        {contract.start_date} ~ {contract.end_date}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="space-y-1">
                        <div className="font-medium text-[var(--ew-text-primary)]">
                          {contract.deposit_amount > 0 ? `¥${contract.deposit_amount.toLocaleString()}` : '免押金'}
                        </div>
                        <DepositStatusBadge status={contract.deposit_status} />
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={contract.status} />
                    </td>
                    <td className="px-6 py-4">
                      <ExpiryWarningBadge contract={contract} />
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex justify-end gap-2">
                        <button 
                          onClick={() => openDetail(contract)}
                          className="ew-btn-outline ew-btn-sm"
                        >
                          <Eye size={14} />
                          详情
                        </button>
                        {contract.status === 'DRAFT' && (
                          <button 
                            onClick={() => handleStatusChange(contract, 'ACTIVE')}
                            className="ew-btn-secondary px-3 py-2"
                          >
                            <CheckCircle size={12} />
                            生效
                          </button>
                        )}
                        {contract.status === 'ACTIVE' && (
                          <button 
                            onClick={() => handleStatusChange(contract, 'COMPLETED')}
                            className="ew-btn-primary ew-btn-sm"
                          >
                            <CheckCircle size={12} />
                            结束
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

      {/* 创建合同弹窗 */}
      <Modal isOpen={createModalOpen} onClose={() => setCreateModalOpen(false)} title="新建出借合同">
        <form id="createLoanContract" onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">客户 *</label>
            <CompanyComboSelect
              companies={customers}
              value={createForm.customerId}
              placeholder="输入客户名称搜索选择…"
              onChange={(id) => setCreateForm({ ...createForm, customerId: id, terminalCustomerId: 0 })}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">终端客户 <span className="text-[var(--ew-error)]">*</span></label>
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

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">开始日期 <span className="text-[var(--ew-error)]">*</span></label>
              <input 
                type="date" 
                required 
                className="ew-input"
                value={createForm.startDate} 
                onChange={e => setCreateForm({...createForm, startDate: e.target.value})}
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-sm font-medium text-[var(--ew-text-secondary)]">结束日期 <span className="text-[var(--ew-error)]">*</span></label>
                <div className="flex items-center gap-1">
                  {[
                    { m: 1, label: '1个月' },
                    { m: 3, label: '3个月' },
                    { m: 6, label: '6个月' },
                    { m: 12, label: '1年' },
                  ].map((opt) => (
                    <button key={opt.m} type="button" onClick={() => applyLoanMonths(opt.m)} className="ew-btn-outline ew-btn-sm px-1.5 py-0.5 text-xs">
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <input 
                type="date" 
                required 
                className="ew-input"
                value={createForm.endDate} 
                onChange={e => setCreateForm({...createForm, endDate: e.target.value})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">押金金额</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]">¥</span>
              <input 
                type="number" 
                min="0"
                step="0.01"
                className="w-full ew-input pl-8"
                placeholder="0 表示免押金"
                value={createForm.depositAmount || ''} 
                onChange={e => setCreateForm({...createForm, depositAmount: Number(e.target.value) || 0})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">合同条款</label>
            <textarea 
              className="ew-input resize-none"
              rows={3}
              placeholder="借用条款、注意事项等..."
              value={createForm.terms} 
              onChange={e => setCreateForm({...createForm, terms: e.target.value})}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">备注</label>
            <input 
              type="text" 
              className="ew-input"
              placeholder="其他备注信息..."
              value={createForm.remarks} 
              onChange={e => setCreateForm({...createForm, remarks: e.target.value})}
            />
          </div>

          <DynamicFieldRenderer 
            entityType="LOAN"
            values={createForm.custom_fields}
            onChange={(key, val) => setCreateForm(prev => ({...prev, custom_fields: {...prev.custom_fields, [key]: val}}))}
            location="FORM_CREATE"
            record={createForm}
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
            form="createLoanContract" 
            className="ew-btn-primary"
          >
            创建合同
          </button>
        </div>
      </Modal>

      {/* 详情弹窗 */}
      <Modal 
        isOpen={detailModalOpen} 
        onClose={() => { setDetailModalOpen(false); setSelectedContract(null); }} 
        title="出借合同详情"
      >
        {detailLoading ? (
          <div className="py-8 text-center text-[var(--ew-text-muted)]">加载中...</div>
        ) : selectedContract ? (
          <div className="space-y-6">
            {/* 基本信息 */}
            <div className="bg-[var(--ew-surface-low)] p-4 rounded-lg space-y-3 text-sm border border-[var(--ew-outline-soft)]">
              <div className="flex justify-between items-center">
                <span className="text-[var(--ew-text-muted)]">合同编号:</span>
                <span className="font-mono font-medium">{selectedContract.contract_no}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--ew-text-muted)]">客户:</span>
                <span>{selectedContract.customer_name}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--ew-text-muted)]">终端客户:</span>
                <span>{selectedContract.terminal_customer_name || '-'}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--ew-text-muted)]">合同期限:</span>
                <span>{selectedContract.start_date} ~ {selectedContract.end_date}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--ew-text-muted)]">状态:</span>
                <StatusBadge status={selectedContract.status} />
              </div>
              {selectedContract.terms && (
                <div className="pt-2 border-t border-[var(--ew-outline-soft)]">
                  <span className="text-[var(--ew-text-muted)] block mb-1">合同条款:</span>
                  <p className="text-[var(--ew-text-secondary)] whitespace-pre-wrap">{selectedContract.terms}</p>
                </div>
              )}
              {selectedContract.remarks && (
                <div className="pt-2 border-t border-[var(--ew-outline-soft)]">
                  <span className="text-[var(--ew-text-muted)] block mb-1">备注:</span>
                  <p className="text-[var(--ew-text-secondary)]">{selectedContract.remarks}</p>
                </div>
              )}
            </div>

            {/* 押金信息 */}
            <div className="bg-[var(--ew-tertiary-tint)] p-4 rounded-lg border border-[var(--ew-outline-soft)]">
              <div className="flex justify-between items-center mb-3">
                <h4 className="text-sm font-bold text-[var(--ew-tertiary)] flex items-center gap-2">
                  <DollarSign size={16} />
                  押金信息
                </h4>
                <DepositStatusBadge status={selectedContract.deposit_status} />
              </div>
              <div className="text-sm space-y-2">
                <div className="flex justify-between">
                  <span className="text-[var(--ew-tertiary)]">押金金额:</span>
                  <span className="font-medium text-[var(--ew-tertiary)]">
                    {selectedContract.deposit_amount > 0 ? `¥${selectedContract.deposit_amount.toLocaleString()}` : '免押金'}
                  </span>
                </div>
              </div>
              
              {/* 押金记录 */}
              {depositRecords.length > 0 && (
                <div className="mt-3 pt-3 border-t border-[var(--ew-outline-soft)]">
                  <h5 className="text-xs font-medium text-[var(--ew-tertiary)] mb-2">押金记录</h5>
                  <div className="space-y-2">
                    {depositRecords.map(record => (
                      <div key={record.id} className="flex justify-between text-xs bg-[var(--ew-surface)] p-2 rounded border border-[var(--ew-outline-soft)]">
                        <span className={record.type === 'RECEIVE' ? 'text-[var(--ew-primary)]' : 'text-[var(--ew-secondary)]'}>
                          {record.type === 'RECEIVE' ? '收取' : '退还'} ¥{record.amount.toLocaleString()}
                        </span>
                        <span className="text-[var(--ew-text-muted)]">{record.record_date}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {/* 押金操作按钮 */}
              {selectedContract.deposit_amount > 0 && (selectedContract.status === 'ACTIVE' || selectedContract.status === 'COMPLETED') && (
                <div className="mt-3 pt-3 border-t border-[var(--ew-outline-soft)]">
                  {selectedContract.status === 'COMPLETED' && selectedContract.deposit_status === 'RECEIVED' && (
                    <div className="text-xs text-[var(--ew-tertiary)] mb-2">合同已结束，请处理押金退还。</div>
                  )}
                  <div className="flex gap-2">
                    {selectedContract.deposit_status === 'PENDING' && (
                      <button
                        onClick={() => openDepositModal(selectedContract, 'RECEIVE')}
                        className="flex items-center gap-1 px-3 py-1.5 bg-[var(--ew-primary)] text-[var(--ew-on-primary)] text-xs rounded hover:brightness-110"
                      >
                        <Banknote size={12} />
                        收取押金
                      </button>
                    )}
                    {selectedContract.deposit_status === 'RECEIVED' && (
                      <button
                        onClick={() => openDepositModal(selectedContract, 'RETURN')}
                        className="flex items-center gap-1 px-3 py-1.5 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] text-xs rounded hover:brightness-110"
                      >
                        <Banknote size={12} />
                        退还押金
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 关联借出单列表 */}
            <div>
              <h4 className="text-sm font-bold text-[var(--ew-text-secondary)] mb-3 flex items-center gap-2">
                <FileText size={16} />
                关联借出单 ({selectedContract.loan_orders?.length || 0})
              </h4>
              {selectedContract.loan_orders && selectedContract.loan_orders.length > 0 ? (
                <div className="border border-[var(--ew-outline-soft)] rounded-lg overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-[var(--ew-surface-low)] text-[var(--ew-text-muted)]">
                      <tr>
                        <th className="px-3 py-2 text-left">借出单号</th>
                        <th className="px-3 py-2 text-left">设备</th>
                        <th className="px-3 py-2 text-left">借出日期</th>
                        <th className="px-3 py-2 text-left">应还日期</th>
                        <th className="px-3 py-2 text-left">状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
                      {selectedContract.loan_orders.map(order => (
                        <tr key={order.id} className="hover:bg-[var(--ew-surface-low)]">
                          <td className="px-3 py-2 font-mono">{order.loan_no}</td>
                          <td className="px-3 py-2">
                            <div className="max-w-[150px] truncate" title={order.device_model_names}>
                              {order.device_model_names}
                            </div>
                            <div className="text-[var(--ew-text-muted)]">{order.device_sn_list.length} 台</div>
                          </td>
                          <td className="px-3 py-2 text-[var(--ew-text-secondary)]">{order.start_date}</td>
                          <td className="px-3 py-2 text-[var(--ew-text-secondary)]">{order.due_date}</td>
                          <td className="px-3 py-2">{renderLoanOrderStatus(order)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-center py-4 text-[var(--ew-text-muted)] text-sm border border-[var(--ew-outline-soft)] rounded-lg bg-[var(--ew-surface-low)]">
                  暂无关联借出单
                </div>
              )}
            </div>

            {/* 自定义字段 */}
            <DetailCustomFields
              entityType="LOAN"
              record={selectedContract}
              location="DETAIL_BASIC"
            />
          </div>
        ) : null}
      </Modal>

      {/* 押金操作弹窗 */}
      <Modal 
        isOpen={depositModalOpen} 
        onClose={() => setDepositModalOpen(false)} 
        title={depositForm.type === 'RECEIVE' ? '收取押金' : '退还押金'}
      >
        <form id="depositForm" onSubmit={handleDeposit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">金额 *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]">¥</span>
              <input 
                type="number" 
                required
                min="0.01"
                step="0.01"
                className="w-full ew-input pl-8"
                value={depositForm.amount || ''} 
                onChange={e => setDepositForm({...depositForm, amount: Number(e.target.value) || 0})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">支付方式 *</label>
            <select 
              required 
              className="ew-input"
              value={depositForm.paymentMethod} 
              onChange={e => setDepositForm({...depositForm, paymentMethod: e.target.value})}
            >
              <option value="">选择支付方式...</option>
              <option value="BANK_TRANSFER">银行转账</option>
              <option value="CASH">现金</option>
              <option value="WECHAT">微信支付</option>
              <option value="ALIPAY">支付宝</option>
              <option value="CHECK">支票</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">备注</label>
            <input 
              type="text" 
              className="ew-input"
              placeholder="备注信息..."
              value={depositForm.remarks} 
              onChange={e => setDepositForm({...depositForm, remarks: e.target.value})}
            />
          </div>
        </form>
        <div className="mt-6 flex justify-end gap-3">
          <button 
            type="button" 
            onClick={() => setDepositModalOpen(false)} 
            className="ew-btn-outline"
          >
            取消
          </button>
          <button 
            type="submit" 
            form="depositForm" 
            className={`px-4 py-2 text-[var(--ew-on-primary)] rounded-lg font-medium text-sm ${
              depositForm.type === 'RECEIVE' 
                ? 'bg-[var(--ew-primary)] hover:brightness-110' 
                : 'bg-[var(--ew-secondary)] hover:brightness-110'
            }`}
          >
            {depositForm.type === 'RECEIVE' ? '确认收取' : '确认退还'}
          </button>
        </div>
      </Modal>
    </div>
  );
};
