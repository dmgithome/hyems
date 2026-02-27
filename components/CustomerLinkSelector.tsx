import React, { useEffect, useState, useMemo } from 'react';
import { api } from '../services/api';
import { Company } from '../types';
import { Check, Star, X, Search, AlertCircle } from 'lucide-react';

/**
 * 关联客户选择器组件
 * Requirements: 2.1, 2.4
 * 
 * 功能：
 * - 多选客户（从 type_code='CUSTOMER' 的合作伙伴中选择）
 * - 设置主关联
 * - 至少选择一个的校验
 */
interface CustomerLinkSelectorProps {
  selectedIds: number[];
  primaryId: number;
  onChange: (ids: number[], primaryId: number) => void;
  error?: string;
}

interface CustomerOption {
  id: number;
  name: string;
}

export const CustomerLinkSelector: React.FC<CustomerLinkSelectorProps> = ({
  selectedIds,
  primaryId,
  onChange,
  error
}) => {
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  // 加载客户列表
  useEffect(() => {
    setLoading(true);
    api.getCompanies()
      .then((companies: Company[]) => {
        // 过滤出类型为"客户"的合作伙伴
        const customerList = companies
          .filter(c => c.type_code === 'CUSTOMER')
          .map(c => ({ id: c.id, name: c.name }));
        setCustomers(customerList);
      })
      .catch(() => {
        setCustomers([]);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  // 搜索过滤
  const filteredCustomers = useMemo(() => {
    if (!searchTerm.trim()) return customers;
    const term = searchTerm.toLowerCase();
    return customers.filter(c => c.name.toLowerCase().includes(term));
  }, [customers, searchTerm]);

  // 已选中的客户
  const selectedCustomers = useMemo(() => {
    return customers.filter(c => selectedIds.includes(c.id));
  }, [customers, selectedIds]);

  // 切换选中状态
  const toggleSelect = (customerId: number) => {
    let newIds: number[];
    let newPrimaryId = primaryId;

    if (selectedIds.includes(customerId)) {
      // 取消选中
      newIds = selectedIds.filter(id => id !== customerId);
      // 如果取消的是主关联，重新设置主关联为第一个
      if (customerId === primaryId && newIds.length > 0) {
        newPrimaryId = newIds[0];
      } else if (newIds.length === 0) {
        newPrimaryId = 0;
      }
    } else {
      // 选中
      newIds = [...selectedIds, customerId];
      // 如果是第一个选中的，自动设为主关联
      if (newIds.length === 1) {
        newPrimaryId = customerId;
      }
    }

    onChange(newIds, newPrimaryId);
  };

  // 设置主关联
  const setPrimary = (customerId: number) => {
    if (selectedIds.includes(customerId)) {
      onChange(selectedIds, customerId);
    }
  };

  // 移除已选客户
  const removeSelected = (customerId: number) => {
    const newIds = selectedIds.filter(id => id !== customerId);
    let newPrimaryId = primaryId;
    
    if (customerId === primaryId && newIds.length > 0) {
      newPrimaryId = newIds[0];
    } else if (newIds.length === 0) {
      newPrimaryId = 0;
    }
    
    onChange(newIds, newPrimaryId);
  };

  const hasError = error || (selectedIds.length === 0);

  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium text-slate-700">
        关联客户 <span className="text-red-500">*</span>
      </label>
      
      {/* 已选客户展示 */}
      {selectedCustomers.length > 0 && (
        <div className="flex flex-wrap gap-2 p-3 bg-slate-50 rounded-lg border border-slate-200">
          {selectedCustomers.map(customer => (
            <div
              key={customer.id}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-sm ${
                customer.id === primaryId
                  ? 'bg-blue-100 text-blue-800 border border-blue-300'
                  : 'bg-white text-slate-700 border border-slate-300'
              }`}
            >
              {customer.id === primaryId && (
                <Star size={12} className="text-blue-600 fill-blue-600" />
              )}
              <span>{customer.name}</span>
              {customer.id !== primaryId && (
                <button
                  type="button"
                  onClick={() => setPrimary(customer.id)}
                  className="p-0.5 hover:bg-slate-100 rounded"
                  title="设为主关联"
                >
                  <Star size={12} className="text-slate-400" />
                </button>
              )}
              <button
                type="button"
                onClick={() => removeSelected(customer.id)}
                className="p-0.5 hover:bg-slate-100 rounded"
                title="移除"
              >
                <X size={12} className="text-slate-400" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 搜索框 */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
        <input
          type="text"
          placeholder="搜索客户..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full pl-10 pr-4 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white text-slate-900"
        />
      </div>

      {/* 客户列表 */}
      <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg">
        {loading ? (
          <div className="p-4 text-center text-slate-400 text-sm">加载中...</div>
        ) : filteredCustomers.length === 0 ? (
          <div className="p-4 text-center text-slate-400 text-sm">
            {searchTerm ? '未找到匹配的客户' : '暂无客户数据'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredCustomers.map(customer => {
              const isSelected = selectedIds.includes(customer.id);
              const isPrimary = customer.id === primaryId;
              
              return (
                <div
                  key={customer.id}
                  className={`flex items-center justify-between px-3 py-2 cursor-pointer transition-colors ${
                    isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                  onClick={() => toggleSelect(customer.id)}
                >
                  <div className="flex items-center gap-2">
                    <div className={`w-5 h-5 rounded border flex items-center justify-center ${
                      isSelected 
                        ? 'bg-blue-600 border-blue-600' 
                        : 'border-slate-300'
                    }`}>
                      {isSelected && <Check size={14} className="text-white" />}
                    </div>
                    <span className="text-sm text-slate-800">{customer.name}</span>
                    {isPrimary && (
                      <span className="text-xs text-blue-600 bg-blue-100 px-1.5 py-0.5 rounded">
                        主关联
                      </span>
                    )}
                  </div>
                  {isSelected && !isPrimary && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPrimary(customer.id);
                      }}
                      className="text-xs text-slate-500 hover:text-blue-600 px-2 py-1 hover:bg-blue-50 rounded"
                    >
                      设为主关联
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 错误提示 */}
      {hasError && (
        <div className="flex items-center gap-1.5 text-red-600 text-sm">
          <AlertCircle size={14} />
          <span>{error || '请至少选择一个关联客户'}</span>
        </div>
      )}

      {/* 提示信息 */}
      <p className="text-xs text-slate-500">
        选择与该终端客户关联的客户，带 <Star size={10} className="inline text-blue-600 fill-blue-600" /> 标记的为主关联客户
      </p>
    </div>
  );
};
