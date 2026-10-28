/**
 * useDynamicColumns Hook
 * 获取并缓存动态列配置，提供格式化、排序、筛选工具函数
 * 
 * Requirements: 1.2, 2.1, 2.2, 3.2, 4.5, 5.2
 * 
 * 列表列过滤逻辑：
 * - 优先使用 display_locations 字段，如果包含 'LIST' 则显示
 * - 兼容旧的 show_in_list 配置，如果 display_locations 为空则使用 show_in_list
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  EntityType,
  CustomFieldDefinition,
  DynamicColumn,
  DynamicFilter,
  SortState,
  EnumType,
  EnumItem,
  FieldType,
  formatFieldValue,
  sortByDynamicField,
  filterByDynamicFields,
  shouldShowField,
  getDefaultColumnWidth
} from '../types';
import { api } from '../services/api';

// 与 services/api.ts 一致：同源 /api（开发时经 Vite 代理），带登录 Cookie
const API_URL = '/api';

interface UseDynamicColumnsOptions {
  entityType: EntityType;
}

interface UseDynamicColumnsResult {
  /** 可显示的动态列 */
  columns: DynamicColumn[];
  /** 可筛选的字段 */
  filters: DynamicFilter[];
  /** 加载状态 */
  loading: boolean;
  /** 错误信息 */
  error: string | null;
  /** 格式化字段值 */
  formatValue: (column: DynamicColumn, value: any) => string;
  /** 排序数据 */
  sortData: <T extends { custom_fields?: Record<string, any> }>(
    data: T[],
    sort: SortState | null
  ) => T[];
  /** 筛选数据 */
  filterData: <T extends { custom_fields?: Record<string, any> }>(
    data: T[],
    filterValues: Record<string, any>
  ) => T[];
  /** 判断字段是否应该显示（条件显示） */
  shouldShow: (
    fieldKey: string,
    record: { custom_fields?: Record<string, any> }
  ) => boolean;
  /** 刷新列配置 */
  refresh: () => void;
}

// 缓存枚举数据
const enumCache: Map<string, EnumType[]> = new Map();

/**
 * 获取列表显示字段
 * 直接调用后端 API: GET /api/custom-fields/list-columns?type=xxx
 * 
 * 后端会根据以下逻辑过滤字段：
 * - 优先检查 display_locations 是否包含 'LIST'
 * - 兼容旧配置：如果 display_locations 为空，则使用 show_in_list 字段
 * 
 * Requirements: 1.2, 2.1, 2.2
 */
async function fetchListColumns(entityType: EntityType): Promise<CustomFieldDefinition[]> {
  try {
    const res = await fetch(`${API_URL}/custom-fields/list-columns?type=${entityType}`, { credentials: 'include' });
    if (!res.ok) {
      throw new Error(`Failed to fetch list columns: ${res.status}`);
    }
    return await res.json();
  } catch (e) {
    console.error('[useDynamicColumns] Failed to fetch list columns:', e);
    return [];
  }
}

/**
 * 获取枚举数据（带缓存）
 */
async function fetchEnums(): Promise<EnumType[]> {
  const cacheKey = 'all_enums';
  if (enumCache.has(cacheKey)) {
    return enumCache.get(cacheKey)!;
  }
  
  try {
    const enums = await api.getEnums();
    enumCache.set(cacheKey, enums);
    return enums;
  } catch (e) {
    console.error('[useDynamicColumns] Failed to fetch enums:', e);
    return [];
  }
}

export function useDynamicColumns(
  options: UseDynamicColumnsOptions
): UseDynamicColumnsResult {
  const { entityType } = options;
  
  const [fieldDefs, setFieldDefs] = useState<CustomFieldDefinition[]>([]);
  const [enums, setEnums] = useState<EnumType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // 加载字段定义和枚举数据
  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setError(null);

    Promise.all([
      fetchListColumns(entityType),
      fetchEnums()
    ])
      .then(([fields, enumData]) => {
        if (isMounted) {
          setFieldDefs(fields);
          setEnums(enumData);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (isMounted) {
          setError(e.message || '加载动态列配置失败');
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [entityType, refreshKey]);

  // 转换为 DynamicColumn 格式
  const columns = useMemo<DynamicColumn[]>(() => {
    return fieldDefs.map((field) => ({
      key: field.key,
      label: field.label,
      field_type: field.field_type,
      options_code: field.options_code,
      sortable: field.sortable ?? false,
      width: field.column_width ?? getDefaultColumnWidth(field.field_type)
    }));
  }, [fieldDefs]);

  // 转换为 DynamicFilter 格式（仅可筛选的字段）
  const filters = useMemo<DynamicFilter[]>(() => {
    return fieldDefs
      .filter((field) => field.filterable)
      .map((field) => ({
        key: field.key,
        label: field.label,
        field_type: field.field_type,
        options_code: field.options_code,
        value: null
      }));
  }, [fieldDefs]);

  // 获取枚举项
  const getEnumItems = useCallback(
    (optionsCode?: string): EnumItem[] => {
      if (!optionsCode) return [];
      const enumType = enums.find((e) => e.code === optionsCode);
      return enumType?.items ?? [];
    },
    [enums]
  );

  // 格式化字段值
  const formatValue = useCallback(
    (column: DynamicColumn, value: any): string => {
      const enumItems = getEnumItems(column.options_code);
      return formatFieldValue(value, column.field_type, enumItems);
    },
    [getEnumItems]
  );

  // 排序数据
  const sortData = useCallback(
    <T extends { custom_fields?: Record<string, any> }>(
      data: T[],
      sort: SortState | null
    ): T[] => {
      if (!sort) return data;
      
      // 查找字段类型
      const column = columns.find((c) => c.key === sort.field);
      if (!column) return data;
      
      return sortByDynamicField(data, sort.field, column.field_type, sort.direction);
    },
    [columns]
  );

  // 筛选数据
  const filterData = useCallback(
    <T extends { custom_fields?: Record<string, any> }>(
      data: T[],
      filterValues: Record<string, any>
    ): T[] => {
      // 构建筛选条件
      const activeFilters = filters
        .filter((f) => {
          const val = filterValues[f.key];
          // 检查是否有有效的筛选值
          if (f.field_type === 'DATE') {
            const dateRange = filterValues[`${f.key}_range`];
            return dateRange?.start || dateRange?.end || (val !== null && val !== undefined && val !== '');
          }
          return val !== null && val !== undefined && val !== '';
        })
        .map((f) => ({
          key: f.key,
          field_type: f.field_type,
          value: filterValues[f.key],
          dateRange: f.field_type === 'DATE' ? filterValues[`${f.key}_range`] : undefined
        }));

      if (activeFilters.length === 0) return data;
      
      return filterByDynamicFields(data, activeFilters);
    },
    [filters]
  );

  // 判断字段是否应该显示（条件显示）
  const shouldShow = useCallback(
    (
      fieldKey: string,
      record: { custom_fields?: Record<string, any> }
    ): boolean => {
      const fieldDef = fieldDefs.find((f) => f.key === fieldKey);
      if (!fieldDef) return false;
      
      return shouldShowField(
        {
          condition_field: fieldDef.condition_field,
          condition_value: fieldDef.condition_value
        },
        record
      );
    },
    [fieldDefs]
  );

  // 刷新
  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    // 清除枚举缓存
    enumCache.clear();
  }, []);

  return {
    columns,
    filters,
    loading,
    error,
    formatValue,
    sortData,
    filterData,
    shouldShow,
    refresh
  };
}
