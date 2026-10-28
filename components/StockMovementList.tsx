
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
          <div className="ew-kicker">stock movements</div>
          <h1 className="ew-page-title">库存流水</h1>
          <p className="ew-page-subtitle">查看所有物资的入库、出库、退货及调拨记录。</p>
        </div>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="p-4 border-b" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          <div className="ew-kicker">timeline</div>
        </div>
        <table className="ew-table w-full text-sm text-left">
          <thead>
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
          <tbody>
            {isLoading ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载流水记录中...</td></tr>
            ) : movements.length === 0 ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">暂无流水记录。</td></tr>
            ) : (
              movements.map((item) => (
                <tr key={item.id} className="hover:bg-[var(--ew-surface-low)]">
                  <td className="px-6 py-4 text-[var(--ew-text-muted)]">
                    <div className="flex items-center gap-2">
                        <Calendar size={14} />
                        <span className="font-mono">{item.movement_date}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    {(() => {
                      const dict = movementTypeMap[item.movement_type_id];
                      if (dict) {
                        const base = dict.color || (item.quantity > 0 ? 'success' : 'warning');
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
                        <span className={item.quantity > 0 ? 'ew-pill ew-pill-success' : 'ew-pill ew-pill-warning'}>
                          {item.movement_type_name}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)] font-mono text-xs">
                      {item.related_document_no ? (
                          <div className="ew-pill ew-pill-info w-fit">
                              <FileText size={10} />
                              {item.related_document_no}
                          </div>
                      ) : (
                          <span style={{ color: 'var(--ew-text-muted)' }}>-</span>
                      )}
                  </td>
                  <td className="px-6 py-4 font-medium text-[var(--ew-text-primary)]">
                    <div className="flex items-center gap-2">
                        <Package size={16} className="text-[var(--ew-text-muted)]"/>
                        {item.model_name}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                    <div className="flex items-center gap-2">
                        <Warehouse size={16} className="text-[var(--ew-text-muted)]"/>
                        {item.warehouse}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-muted)] text-xs">
                    {item.operator ? (
                        <div className="flex items-center gap-1">
                            <User size={12}/> {item.operator}
                        </div>
                    ) : '-'}
                  </td>
                  <td className={`px-6 py-4 text-right font-bold font-mono`} style={{ color: item.quantity > 0 ? 'var(--ew-primary)' : 'var(--ew-tertiary)' }}>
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
