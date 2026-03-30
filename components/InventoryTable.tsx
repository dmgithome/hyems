


import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api';
import { Company, InventorySummary, TerminalCustomer } from '../types';
import { Filter, Download, MoreHorizontal, PackagePlus, DollarSign } from 'lucide-react';
import { useStore } from '../store/useStore';

type CustomerTerminalInventoryRow = {
  company_id: number;
  company_name?: string;
  terminal_customer_id: number;
  terminal_customer_name?: string;
  product_model_id: number;
  model_name?: string;
  quantity: number;
};

export const InventoryTable: React.FC = () => {
  const [data, setData] = useState<InventorySummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const inventoryRefreshVersion = useStore((state) => state.refreshVersions.inventory);

  // New: customer + terminal customer + consumable inventory
  const [companies, setCompanies] = useState<Company[]>([]);
  const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState(0);
  const [selectedTerminalCustomerId, setSelectedTerminalCustomerId] = useState(0);
  const [ctInventory, setCtInventory] = useState<CustomerTerminalInventoryRow[]>([]);
  const [ctLoading, setCtLoading] = useState(false);

  const loadData = () => {
    setIsLoading(true);
    api.getInventory().then((res) => {
      setData(res);
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, [inventoryRefreshVersion]);

  useEffect(() => {
    api.getCompanies().then(list => {
      setCompanies(list.filter(c => c.type_code === 'CUSTOMER'));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedCompanyId) {
      setTerminalCustomers([]);
      setSelectedTerminalCustomerId(0);
      return;
    }
    api.getTerminalCustomers(selectedCompanyId)
      .then(list => setTerminalCustomers(list))
      .catch(() => setTerminalCustomers([]));
  }, [selectedCompanyId]);

  useEffect(() => {
    if (!selectedCompanyId || !selectedTerminalCustomerId) {
      setCtInventory([]);
      return;
    }
    setCtLoading(true);
    api.getCustomerTerminalConsumableInventory({
      companyId: selectedCompanyId,
      terminalCustomerId: selectedTerminalCustomerId,
    })
      .then(rows => setCtInventory(rows as any))
      .catch(() => setCtInventory([]))
      .finally(() => setCtLoading(false));
  }, [selectedCompanyId, selectedTerminalCustomerId, inventoryRefreshVersion]);

  const ctTotalQty = useMemo(() => ctInventory.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0), [ctInventory]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">实时库存</h1>
          <p className="text-slate-500">各仓库及型号的实时在库数量与货值统计。</p>
        </div>
        <div className="flex gap-3">
          <button className="flex items-center gap-2 px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50">
            <Download size={16} />
            导出表格
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
              <tr>
                <th className="px-6 py-4">产品名称</th>
                <th className="px-6 py-4">型号编码 (SKU)</th>
                <th className="px-6 py-4">仓库</th>
                <th className="px-6 py-4 text-right">在库数量</th>
                <th className="px-6 py-4 text-right">预估货值</th>
                <th className="px-6 py-4 text-center">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-slate-400">
                    加载库存数据中...
                  </td>
                </tr>
              ) : data.length === 0 ? (
                  <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-slate-400">
                    暂无库存数据。请先在“产品型号”中定义产品并进行入库。
                  </td>
                </tr>
              ) : (
                data.map((item, idx) => (
                  <tr key={idx} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4 font-medium text-slate-900">
                        <div className="flex items-center gap-2">
                             <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500">
                                <PackagePlus size={16} />
                             </div>
                             {item.model_name}
                        </div>
                    </td>
                    <td className="px-6 py-4 text-slate-500 font-mono text-xs">{item.model_code || '-'}</td>
                    <td className="px-6 py-4">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-800">
                        {item.warehouse}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right font-mono text-slate-700 font-bold">{item.quantity}</td>
                    <td className="px-6 py-4 text-right">
                        {item.total_value ? (
                            <span className="text-emerald-700 font-mono text-xs font-bold bg-emerald-50 px-2 py-1 rounded">
                                ¥ {item.total_value.toLocaleString()}
                            </span>
                        ) : (
                            <span className="text-slate-400 text-xs">-</span>
                        )}
                    </td>
                    <td className="px-6 py-4 text-center">
                      {item.quantity === 0 ? (
                         <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 bg-slate-50 px-2 py-1 rounded-md">
                          缺货
                        </span>
                      ) : item.quantity < 20 ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 bg-amber-50 px-2 py-1 rounded-md">
                          低库存
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 bg-emerald-50 px-2 py-1 rounded-md">
                          充足
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 客户+终端客户+耗材 明细库存 */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 bg-slate-50">
          <div className="flex flex-col md:flex-row md:items-end gap-3 justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900">客户现场耗材库存</h2>
              <p className="text-slate-500 text-sm">按客户 + 终端客户 + 耗材明细汇总（由出库/退库/借出/维修出库流水推算）。</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">客户</label>
                <select
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
                  value={selectedCompanyId}
                  onChange={e => {
                    setSelectedCompanyId(Number(e.target.value));
                    setSelectedTerminalCustomerId(0);
                  }}
                >
                  <option value={0}>选择客户...</option>
                  {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">终端客户</label>
                <select
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
                  value={selectedTerminalCustomerId}
                  disabled={!selectedCompanyId}
                  onChange={e => setSelectedTerminalCustomerId(Number(e.target.value))}
                >
                  <option value={0}>{selectedCompanyId ? '选择终端客户...' : '请先选择客户'}</option>
                  {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4">
          {!selectedCompanyId || !selectedTerminalCustomerId ? (
            <div className="text-sm text-slate-400">请选择客户与终端客户后查看库存。</div>
          ) : ctLoading ? (
            <div className="text-sm text-slate-400">加载库存中...</div>
          ) : (
            <>
              <div className="text-xs text-slate-500 mb-3">当前汇总数量：<span className="font-mono font-bold text-slate-700">{ctTotalQty}</span></div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3">耗材/型号</th>
                      <th className="px-4 py-3 text-right">数量</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ctInventory.length === 0 ? (
                      <tr><td colSpan={2} className="px-4 py-6 text-center text-slate-400">暂无库存流水</td></tr>
                    ) : (
                      ctInventory.map((r, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="px-4 py-3 text-slate-800">{r.model_name || `#${r.product_model_id}`}</td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-slate-700">{r.quantity}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
