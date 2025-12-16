


import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { InventorySummary } from '../types';
import { Filter, Download, MoreHorizontal, PackagePlus, DollarSign } from 'lucide-react';

export const InventoryTable: React.FC = () => {
  const [data, setData] = useState<InventorySummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const loadData = () => {
    setIsLoading(true);
    api.getInventory().then((res) => {
      setData(res);
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, []);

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
    </div>
  );
};
