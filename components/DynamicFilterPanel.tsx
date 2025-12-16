/**
 * DynamicFilterPanel 组件
 * 渲染动态筛选控件，支持文本输入、下拉选择、日期范围
 * 
 * Requirements: 4.2, 4.3, 4.4
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { DynamicFilter, EnumType, EnumItem } from '../types';
import { api } from '../services/api';

interface DynamicFilterPanelProps {
  /** 筛选字段配置 */
  filters: DynamicFilter[];
  /** 当前筛选值 */
  values: Record<string, any>;
  /** 筛选值变化回调 */
  onChange: (key: string, value: any) => void;
  /** 清空所有筛选 */
  onClear: () => void;
  /** 是否折叠显示 */
  collapsed?: boolean;
}

// 防抖延迟（毫秒）
const DEBOUNCE_DELAY = 300;

/**
 * 动态筛选面板组件
 */
export const DynamicFilterPanel: React.FC<DynamicFilterPanelProps> = ({
  filters,
  values,
  onChange,
  onClear,
  collapsed = false
}) => {
  const [enums, setEnums] = useState<EnumType[]>([]);
  const [loading, setLoading] = useState(true);

  // 加载枚举数据
  useEffect(() => {
    let isMounted = true;
    api.getEnums()
      .then((data) => {
        if (isMounted) {
          setEnums(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (isMounted) setLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  // 获取枚举项
  const getEnumItems = useCallback(
    (optionsCode?: string): EnumItem[] => {
      if (!optionsCode) return [];
      const enumType = enums.find((e) => e.code === optionsCode);
      return enumType?.items ?? [];
    },
    [enums]
  );

  // 检查是否有活跃的筛选
  const hasActiveFilters = Object.values(values).some(
    (v) => v !== null && v !== undefined && v !== ''
  );

  if (filters.length === 0) return null;

  if (collapsed && !hasActiveFilters) {
    return (
      <div className="text-sm text-slate-400 py-2">
        暂无可用筛选条件
      </div>
    );
  }

  return (
    <div className="bg-slate-50 rounded-lg p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h4 className="text-sm font-medium text-slate-600">动态筛选</h4>
        {hasActiveFilters && (
          <button
            onClick={onClear}
            className="text-xs text-blue-600 hover:text-blue-800"
          >
            清空筛选
          </button>
        )}
      </div>
      
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filters.map((filter) => (
          <FilterField
            key={filter.key}
            filter={filter}
            value={values[filter.key]}
            dateRange={values[`${filter.key}_range`]}
            enumItems={getEnumItems(filter.options_code)}
            loading={loading && filter.field_type === 'SELECT'}
            onChange={(val) => onChange(filter.key, val)}
            onDateRangeChange={(range) => onChange(`${filter.key}_range`, range)}
          />
        ))}
      </div>
    </div>
  );
};

/**
 * 单个筛选字段组件
 */
interface FilterFieldProps {
  filter: DynamicFilter;
  value: any;
  dateRange?: { start?: string; end?: string };
  enumItems: EnumItem[];
  loading: boolean;
  onChange: (value: any) => void;
  onDateRangeChange: (range: { start?: string; end?: string }) => void;
}

const FilterField: React.FC<FilterFieldProps> = ({
  filter,
  value,
  dateRange,
  enumItems,
  loading,
  onChange,
  onDateRangeChange
}) => {
  // 文本输入防抖
  const [localValue, setLocalValue] = useState(value ?? '');
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  // 同步外部值变化
  useEffect(() => {
    setLocalValue(value ?? '');
  }, [value]);

  // 处理文本输入（带防抖）
  const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setLocalValue(newValue);
    
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    
    debounceRef.current = setTimeout(() => {
      onChange(newValue);
    }, DEBOUNCE_DELAY);
  };

  // 清理防抖定时器
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const inputClassName = 
    'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-slate-900';

  return (
    <div>
      <label className="block text-xs font-medium text-slate-500 mb-1">
        {filter.label}
      </label>
      
      {/* TEXT - 文本输入框，支持模糊匹配 */}
      {filter.field_type === 'TEXT' && (
        <input
          type="text"
          className={inputClassName}
          value={localValue}
          onChange={handleTextChange}
          placeholder={`搜索 ${filter.label}...`}
        />
      )}

      {/* NUMBER - 数字输入框 */}
      {filter.field_type === 'NUMBER' && (
        <input
          type="number"
          className={inputClassName}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
          placeholder={`输入 ${filter.label}...`}
        />
      )}

      {/* SELECT - 下拉选择器 */}
      {filter.field_type === 'SELECT' && (
        <select
          className={inputClassName}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value || null)}
          disabled={loading}
        >
          <option value="">{loading ? '加载中...' : '全部'}</option>
          {enumItems.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      )}

      {/* BOOLEAN - 布尔选择器 */}
      {filter.field_type === 'BOOLEAN' && (
        <select
          className={inputClassName}
          value={value === true ? 'true' : value === false ? 'false' : ''}
          onChange={(e) => {
            if (e.target.value === '') onChange(null);
            else onChange(e.target.value === 'true');
          }}
        >
          <option value="">全部</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select>
      )}

      {/* DATE - 日期范围选择器 */}
      {filter.field_type === 'DATE' && (
        <div className="flex gap-2">
          <input
            type="date"
            className={`${inputClassName} flex-1`}
            value={dateRange?.start ?? ''}
            onChange={(e) =>
              onDateRangeChange({
                ...dateRange,
                start: e.target.value || undefined
              })
            }
            placeholder="开始日期"
          />
          <span className="self-center text-slate-400">-</span>
          <input
            type="date"
            className={`${inputClassName} flex-1`}
            value={dateRange?.end ?? ''}
            onChange={(e) =>
              onDateRangeChange({
                ...dateRange,
                end: e.target.value || undefined
              })
            }
            placeholder="结束日期"
          />
        </div>
      )}
    </div>
  );
};

export default DynamicFilterPanel;
