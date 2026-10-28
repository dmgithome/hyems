import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api';
import { Company, InventorySummary, TerminalCustomer } from '../types';
import { Download, PackagePlus } from 'lucide-react';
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

const renderStockStatus = (quantity: number) => {
  if (quantity === 0) {
    return <span className="ew-pill ew-pill-neutral">缺货</span>;
  }
  if (quantity < 20) {
    return <span className="ew-pill ew-pill-warning">低库存</span>;
  }
  return <span className="ew-pill ew-pill-success">充足</span>;
};

export const InventoryTable: React.FC = () => {
  const [data, setData] = useState<InventorySummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const inventoryRefreshVersion = useStore((state) => state.refreshVersions.inventory);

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
    api.getCustomerTerminalConsumableInventory({ companyId: selectedCompanyId, terminalCustomerId: selectedTerminalCustomerId })
      .then(rows => setCtInventory(rows as any))
      .catch(() => setCtInventory([]))
      .finally(() => setCtLoading(false));
  }, [selectedCompanyId, selectedTerminalCustomerId, inventoryRefreshVersion]);

  const ctTotalQty = useMemo(() => ctInventory.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0), [ctInventory]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="ew-kicker">inventory overview</div>
          <h1 className="ew-page-title">实时库存</h1>
          <p className="ew-page-subtitle">各仓库、客户现场与型号维度的实时在库数量与货值统计。</p>
        </div>
        <button type="button" className="ew-btn-outline">
          <Download size={16} />
          导出表格
        </button>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th>产品名称</th>
                <th>型号编码 (SKU)</th>
                <th>仓库</th>
                <th className="text-right">在库数量</th>
                <th className="text-right">预估货值</th>
                <th className="text-center">状态</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center" style={{ color: 'var(--ew-text-muted)' }}>加载库存数据中...</td>
                </tr>
              ) : data.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center" style={{ color: 'var(--ew-text-muted)' }}>暂无库存数据。请先在“产品型号”中定义产品并进行入库。</td>
                </tr>
              ) : (
                data.map((item, idx) => (
                  <tr key={idx}>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-[1rem]" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-secondary)' }}>
                          <PackagePlus size={16} />
                        </div>
                        <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{item.model_name}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>{item.model_code || '-'}</td>
                    <td className="px-6 py-4"><span className="ew-pill ew-pill-neutral">{item.warehouse}</span></td>
                    <td className="px-6 py-4 text-right font-mono font-bold" style={{ color: 'var(--ew-text-secondary)' }}>{item.quantity}</td>
                    <td className="px-6 py-4 text-right">
                      {item.total_value ? (
                        <span className="ew-pill ew-pill-success">¥ {item.total_value.toLocaleString()}</span>
                      ) : (
                        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>-</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-center">{renderStockStatus(item.quantity)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="border-b px-5 py-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <div className="ew-kicker">customer site inventory</div>
              <h2 className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-text-primary)' }}>客户现场耗材库存</h2>
              <p className="mt-1 text-sm" style={{ color: 'var(--ew-text-muted)' }}>按客户 + 终端客户 + 耗材明细汇总，由出库/退库/借出/维修出库流水推算。</p>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="ew-field min-w-[220px]">
                <span>客户</span>
                <select
                  className="ew-input"
                  value={selectedCompanyId}
                  onChange={e => {
                    setSelectedCompanyId(Number(e.target.value));
                    setSelectedTerminalCustomerId(0);
                  }}
                >
                  <option value={0}>选择客户...</option>
                  {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="ew-field min-w-[220px]">
                <span>终端客户</span>
                <select
                  className="ew-input"
                  value={selectedTerminalCustomerId}
                  disabled={!selectedCompanyId}
                  onChange={e => setSelectedTerminalCustomerId(Number(e.target.value))}
                >
                  <option value={0}>{selectedCompanyId ? '选择终端客户...' : '请先选择客户'}</option>
                  {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                </select>
              </label>
            </div>
          </div>
        </div>

        <div className="p-5">
          {!selectedCompanyId || !selectedTerminalCustomerId ? (
            <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>请选择客户与终端客户后查看库存。</div>
          ) : ctLoading ? (
            <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载库存中...</div>
          ) : (
            <>
              <div className="mb-3 text-xs" style={{ color: 'var(--ew-text-muted)' }}>当前汇总数量：<span className="font-mono font-bold" style={{ color: 'var(--ew-text-secondary)' }}>{ctTotalQty}</span></div>
              <div className="overflow-x-auto rounded-[1.5rem]" style={{ background: 'var(--ew-surface)' }}>
                <table className="ew-table w-full text-sm text-left">
                  <thead>
                    <tr>
                      <th>耗材/型号</th>
                      <th className="text-right">数量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ctInventory.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="px-4 py-8 text-center" style={{ color: 'var(--ew-text-muted)' }}>暂无库存流水</td>
                      </tr>
                    ) : (
                      ctInventory.map((row, idx) => (
                        <tr key={idx}>
                          <td className="px-4 py-3" style={{ color: 'var(--ew-text-primary)' }}>{row.model_name || `#${row.product_model_id}`}</td>
                          <td className="px-4 py-3 text-right font-mono font-bold" style={{ color: 'var(--ew-text-secondary)' }}>{row.quantity}</td>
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
