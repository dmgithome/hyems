
import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { StockMovement, EnumItem } from '../types';
import { getColorMap } from './colorUtils';
import { ArrowRight, Calendar, Package, Warehouse, FileText, User } from 'lucide-react';

export const StockMovementList: React.FC = () => {
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Enum dictionary for stock movement types
  const [movementTypeMap, setMovementTypeMap] = useState<Record<string, EnumItem>>({});

  useEffect(() => {
    api.getMovements().then((data) => {
      setMovements(data);
      setIsLoading(false);
    });
  }, []);

  useEffect(() => {
    api.getEnums()
      .then(allEnums => {
        const movement = allEnums.find(e => e.code === 'STOCK_MOVEMENT_TYPE');
        if (movement) {
          const map: Record<string, EnumItem> = {};
          movement.items.forEach(item => { map[item.id] = item; });
          setMovementTypeMap(map);
        }
      })
      .catch(() => {
        // ignore, fall back to legacy labels/colors
      });
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">库存流水</h1>
          <p className="text-slate-500">查看所有物资的入库、出库、退货及调拨记录。</p>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
            <tr>
              <th className="px-6 py-4">日期</th>
              <th className="px-6 py-4">业务类型</th>
              <th className="px-6 py-4">关联单据</th>
              <th className="px-6 py-4">产品型号</th>
              <th className="px-6 py-4">仓库/位置</th>
              <th className="px-6 py-4">操作人</th>
              <th className="px-6 py-4 text-right">变动数量</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-slate-400">加载流水记录中...</td></tr>
            ) : movements.length === 0 ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-slate-400">暂无流水记录。</td></tr>
            ) : (
              movements.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4 text-slate-500">
                    <div className="flex items-center gap-2">
                        <Calendar size={14} />
                        <span className="font-mono">{item.movement_date}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    {(() => {
                      const dict = movementTypeMap[item.movement_type_id];
                      if (dict) {
                        const base = dict.color || (item.quantity > 0 ? 'emerald' : 'amber');
                        const c = getColorMap(base);
                        return (
                          <span
                            className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border"
                            style={{ backgroundColor: c.bg50, color: c.text700, borderColor: c.border100 }}
                          >
                            {dict.label}
                          </span>
                        );
                      }
                      return (
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium 
                          ${item.quantity > 0 
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' 
                              : 'bg-amber-50 text-amber-700 border-amber-100'}`}>
                          {item.movement_type_name}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-6 py-4 text-slate-600 font-mono text-xs">
                      {item.related_document_no ? (
                          <div className="flex items-center gap-1.5 text-blue-600 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 w-fit">
                              <FileText size={10} />
                              {item.related_document_no}
                          </div>
                      ) : (
                          <span className="text-slate-300">-</span>
                      )}
                  </td>
                  <td className="px-6 py-4 font-medium text-slate-900">
                    <div className="flex items-center gap-2">
                        <Package size={16} className="text-slate-400"/>
                        {item.model_name}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-slate-600">
                    <div className="flex items-center gap-2">
                        <Warehouse size={16} className="text-slate-400"/>
                        {item.warehouse}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-slate-500 text-xs">
                    {item.operator ? (
                        <div className="flex items-center gap-1">
                            <User size={12}/> {item.operator}
                        </div>
                    ) : '-'}
                  </td>
                  <td className={`px-6 py-4 text-right font-bold font-mono ${item.quantity > 0 ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {item.quantity > 0 ? `+${item.quantity}` : item.quantity}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
