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

const DEBOUNCE_DELAY = 300;

export const DynamicFilterPanel: React.FC<DynamicFilterPanelProps> = ({
  filters,
  values,
  onChange,
  onClear,
  collapsed = false
}) => {
  const [enums, setEnums] = useState<EnumType[]>([]);
  const [loading, setLoading] = useState(true);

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

  const getEnumItems = useCallback(
    (optionsCode?: string): EnumItem[] => {
      if (!optionsCode) return [];
      const enumType = enums.find((e) => e.code === optionsCode);
      return enumType?.items ?? [];
    },
    [enums]
  );

  const hasActiveFilters = Object.values(values).some(
    (v) => v !== null && v !== undefined && v !== ''
  );

  if (filters.length === 0) return null;

  if (collapsed && !hasActiveFilters) {
    return (
      <div className="py-2 text-sm" style={{ color: 'var(--ew-text-muted)' }}>
        暂无可用筛选条件
      </div>
    );
  }

  return (
    <div className="rounded-[1rem] p-4" style={{ background: 'var(--ew-surface-low)' }}>
      <div className="mb-3 flex items-center justify-between">
        <div>
          <div className="ew-kicker">filters</div>
          <h4 className="mt-1 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>动态筛选</h4>
        </div>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClear}
            className="ew-btn-outline px-4 py-2 text-xs"
          >
            清空筛选
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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
  const [localValue, setLocalValue] = useState(value ?? '');
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    setLocalValue(value ?? '');
  }, [value]);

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

  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  return (
    <div>
      <label className="mb-1 block text-xs font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--ew-text-muted)' }}>
        {filter.label}
      </label>

      {filter.field_type === 'TEXT' && (
        <input
          type="text"
          className="ew-input"
          value={localValue}
          onChange={handleTextChange}
          placeholder={`搜索 ${filter.label}...`}
        />
      )}

      {filter.field_type === 'NUMBER' && (
        <input
          type="number"
          className="ew-input"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
          placeholder={`输入 ${filter.label}...`}
        />
      )}

      {filter.field_type === 'SELECT' && (
        <select
          className="ew-input"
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

      {filter.field_type === 'BOOLEAN' && (
        <select
          className="ew-input"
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

      {filter.field_type === 'DATE' && (
        <div className="flex gap-2">
          <input
            type="date"
            className="ew-input flex-1"
            value={dateRange?.start ?? ''}
            onChange={(e) =>
              onDateRangeChange({
                ...dateRange,
                start: e.target.value || undefined
              })
            }
            placeholder="开始日期"
          />
          <span className="self-center" style={{ color: 'var(--ew-text-muted)' }}>-</span>
          <input
            type="date"
            className="ew-input flex-1"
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
