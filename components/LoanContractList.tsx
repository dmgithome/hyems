import React, { useEffect, useState, useMemo, useRef } from 'react';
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

// 状态徽章组件
const StatusBadge: React.FC<{ status: LoanContractStatus }> = ({ status }) => {
  const config = LOAN_CONTRACT_STATUS[status];
  if (!config) return <span className="text-slate-500">-</span>;
  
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
  if (!config) return <span className="text-slate-500">-</span>;
  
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
    <span className="flex items-center gap-1 px-2 py-1 bg-amber-50 text-amber-700 rounded-full text-xs font-medium border border-amber-200">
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
      .then(list => setTerminalCustomers(list))
      .catch(() => setTerminalCustomers([]))
      .finally(() => setTerminalCustomersLoading(false));
  }, [createModalOpen, createForm.customerId]);

  // 打开创建弹窗
  const openCreate = () => {
    const today = new Date().toISOString().split('T')[0];
    const nextMonth = new Date();
    nextMonth.setMonth(nextMonth.getMonth() + 1);
    const defaultEndDate = nextMonth.toISOString().split('T')[0];
    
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
      return <span className="text-slate-500 text-xs">已归还</span>;
    }
    if (isOverdue) {
      return <span className="text-red-600 text-xs font-bold">已逾期</span>;
    }
    return <span className="text-emerald-600 text-xs">借出中</span>;
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">出借合同管理</h1>
          <p className="text-slate-500">管理设备借用协议，跟踪押金和借出单。</p>
        </div>
        <button 
          onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors shadow-sm"
        >
          <Plus size={18} />
          新建出借合同
        </button>
      </div>

      {/* 搜索和筛选栏 */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4">
        <div className="flex flex-wrap gap-4 items-center">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input 
              type="text"
              placeholder="搜索合同编号、客户名称..."
              className="w-full pl-10 pr-4 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <select
            className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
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
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-slate-400">
                    加载数据中...
                  </td>
                </tr>
              ) : filteredContracts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-slate-400">
                    暂无出借合同记录。
                  </td>
                </tr>
              ) : (
                filteredContracts.map((contract) => (
                  <tr key={contract.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4">
                      <span className="font-mono font-medium text-slate-900">{contract.contract_no}</span>
                    </td>
                    <td className="px-6 py-4">
                      <div className="font-medium text-slate-800">{contract.customer_name}</div>
                    </td>
                    <td className="px-6 py-4 text-slate-600">
                      {contract.terminal_customer_name || '-'}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2 text-xs text-slate-600">
                        <Calendar size={12} />
                        {contract.start_date} ~ {contract.end_date}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="space-y-1">
                        <div className="font-medium text-slate-800">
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
                          className="flex items-center gap-1 text-slate-500 hover:text-slate-800 font-medium text-xs px-2 py-1"
                        >
                          <Eye size={14} />
                          详情
                        </button>
                        {contract.status === 'DRAFT' && (
                          <button 
                            onClick={() => handleStatusChange(contract, 'ACTIVE')}
                            className="flex items-center gap-1 text-emerald-600 hover:text-emerald-800 font-medium text-xs bg-emerald-50 px-3 py-1.5 rounded hover:bg-emerald-100 border border-emerald-200"
                          >
                            <CheckCircle size={12} />
                            生效
                          </button>
                        )}
                        {contract.status === 'ACTIVE' && (
                          <button 
                            onClick={() => handleStatusChange(contract, 'COMPLETED')}
                            className="flex items-center gap-1 text-blue-600 hover:text-blue-800 font-medium text-xs bg-blue-50 px-3 py-1.5 rounded hover:bg-blue-100 border border-blue-200"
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
            <label className="block text-sm font-medium text-slate-700 mb-1">客户 *</label>
            <select 
              required 
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
              value={createForm.customerId} 
              onChange={e => setCreateForm({...createForm, customerId: Number(e.target.value), terminalCustomerId: 0})}
            >
              <option value={0}>选择客户...</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">终端客户 *</label>
            <select
              required
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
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

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">开始日期 *</label>
              <input 
                type="date" 
                required 
                className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                value={createForm.startDate} 
                onChange={e => setCreateForm({...createForm, startDate: e.target.value})}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">结束日期 *</label>
              <input 
                type="date" 
                required 
                className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                value={createForm.endDate} 
                onChange={e => setCreateForm({...createForm, endDate: e.target.value})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">押金金额</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">¥</span>
              <input 
                type="number" 
                min="0"
                step="0.01"
                className="w-full pl-8 pr-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                placeholder="0 表示免押金"
                value={createForm.depositAmount || ''} 
                onChange={e => setCreateForm({...createForm, depositAmount: Number(e.target.value) || 0})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">合同条款</label>
            <textarea 
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900 resize-none"
              rows={3}
              placeholder="借用条款、注意事项等..."
              value={createForm.terms} 
              onChange={e => setCreateForm({...createForm, terms: e.target.value})}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">备注</label>
            <input 
              type="text" 
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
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
            className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm"
          >
            取消
          </button>
          <button 
            type="submit" 
            form="createLoanContract" 
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg font-medium text-sm hover:bg-indigo-700"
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
          <div className="py-8 text-center text-slate-400">加载中...</div>
        ) : selectedContract ? (
          <div className="space-y-6">
            {/* 基本信息 */}
            <div className="bg-slate-50 p-4 rounded-lg space-y-3 text-sm border border-slate-200">
              <div className="flex justify-between items-center">
                <span className="text-slate-500">合同编号:</span>
                <span className="font-mono font-medium">{selectedContract.contract_no}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">客户:</span>
                <span>{selectedContract.customer_name}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">终端客户:</span>
                <span>{selectedContract.terminal_customer_name || '-'}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">合同期限:</span>
                <span>{selectedContract.start_date} ~ {selectedContract.end_date}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">状态:</span>
                <StatusBadge status={selectedContract.status} />
              </div>
              {selectedContract.terms && (
                <div className="pt-2 border-t border-slate-200">
                  <span className="text-slate-500 block mb-1">合同条款:</span>
                  <p className="text-slate-700 whitespace-pre-wrap">{selectedContract.terms}</p>
                </div>
              )}
              {selectedContract.remarks && (
                <div className="pt-2 border-t border-slate-200">
                  <span className="text-slate-500 block mb-1">备注:</span>
                  <p className="text-slate-700">{selectedContract.remarks}</p>
                </div>
              )}
            </div>

            {/* 押金信息 */}
            <div className="bg-amber-50 p-4 rounded-lg border border-amber-200">
              <div className="flex justify-between items-center mb-3">
                <h4 className="text-sm font-bold text-amber-800 flex items-center gap-2">
                  <DollarSign size={16} />
                  押金信息
                </h4>
                <DepositStatusBadge status={selectedContract.deposit_status} />
              </div>
              <div className="text-sm space-y-2">
                <div className="flex justify-between">
                  <span className="text-amber-700">押金金额:</span>
                  <span className="font-medium text-amber-900">
                    {selectedContract.deposit_amount > 0 ? `¥${selectedContract.deposit_amount.toLocaleString()}` : '免押金'}
                  </span>
                </div>
              </div>
              
              {/* 押金记录 */}
              {depositRecords.length > 0 && (
                <div className="mt-3 pt-3 border-t border-amber-200">
                  <h5 className="text-xs font-medium text-amber-700 mb-2">押金记录</h5>
                  <div className="space-y-2">
                    {depositRecords.map(record => (
                      <div key={record.id} className="flex justify-between text-xs bg-white p-2 rounded border border-amber-100">
                        <span className={record.type === 'RECEIVE' ? 'text-emerald-600' : 'text-blue-600'}>
                          {record.type === 'RECEIVE' ? '收取' : '退还'} ¥{record.amount.toLocaleString()}
                        </span>
                        <span className="text-slate-500">{record.record_date}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {/* 押金操作按钮 */}
              {selectedContract.deposit_amount > 0 && (selectedContract.status === 'ACTIVE' || selectedContract.status === 'COMPLETED') && (
                <div className="mt-3 pt-3 border-t border-amber-200">
                  {selectedContract.status === 'COMPLETED' && selectedContract.deposit_status === 'RECEIVED' && (
                    <div className="text-xs text-amber-700 mb-2">合同已结束，请处理押金退还。</div>
                  )}
                  <div className="flex gap-2">
                    {selectedContract.deposit_status === 'PENDING' && (
                      <button
                        onClick={() => openDepositModal(selectedContract, 'RECEIVE')}
                        className="flex items-center gap-1 px-3 py-1.5 bg-emerald-600 text-white text-xs rounded hover:bg-emerald-700"
                      >
                        <Banknote size={12} />
                        收取押金
                      </button>
                    )}
                    {selectedContract.deposit_status === 'RECEIVED' && (
                      <button
                        onClick={() => openDepositModal(selectedContract, 'RETURN')}
                        className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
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
              <h4 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
                <FileText size={16} />
                关联借出单 ({selectedContract.loan_orders?.length || 0})
              </h4>
              {selectedContract.loan_orders && selectedContract.loan_orders.length > 0 ? (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 text-left">借出单号</th>
                        <th className="px-3 py-2 text-left">设备</th>
                        <th className="px-3 py-2 text-left">借出日期</th>
                        <th className="px-3 py-2 text-left">应还日期</th>
                        <th className="px-3 py-2 text-left">状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedContract.loan_orders.map(order => (
                        <tr key={order.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono">{order.loan_no}</td>
                          <td className="px-3 py-2">
                            <div className="max-w-[150px] truncate" title={order.device_model_names}>
                              {order.device_model_names}
                            </div>
                            <div className="text-slate-400">{order.device_sn_list.length} 台</div>
                          </td>
                          <td className="px-3 py-2 text-slate-600">{order.start_date}</td>
                          <td className="px-3 py-2 text-slate-600">{order.due_date}</td>
                          <td className="px-3 py-2">{renderLoanOrderStatus(order)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-center py-4 text-slate-400 text-sm border border-slate-200 rounded-lg bg-slate-50">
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
            <label className="block text-sm font-medium text-slate-700 mb-1">金额 *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">¥</span>
              <input 
                type="number" 
                required
                min="0.01"
                step="0.01"
                className="w-full pl-8 pr-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
                value={depositForm.amount || ''} 
                onChange={e => setDepositForm({...depositForm, amount: Number(e.target.value) || 0})}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">支付方式 *</label>
            <select 
              required 
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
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
            <label className="block text-sm font-medium text-slate-700 mb-1">备注</label>
            <input 
              type="text" 
              className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900"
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
            className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm"
          >
            取消
          </button>
          <button 
            type="submit" 
            form="depositForm" 
            className={`px-4 py-2 text-white rounded-lg font-medium text-sm ${
              depositForm.type === 'RECEIVE' 
                ? 'bg-emerald-600 hover:bg-emerald-700' 
                : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {depositForm.type === 'RECEIVE' ? '确认收取' : '确认退还'}
          </button>
        </div>
      </Modal>
    </div>
  );
};
