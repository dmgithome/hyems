/**
 * 详情页自定义字段组件
 * 用于在详情页各区块渲染自定义字段
 * 
 * Requirements: 8.1, 8.2, 8.3, 8.4, 8.5
 */

import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../services/api';
import {
  CustomFieldDefinition,
  EntityType,
  DisplayLocation,
  filterFieldsByLocation,
  shouldShowField,
  evaluateConditionRules,
  evaluateFormula,
  formatFieldValue,
  EnumItem
} from '../types';

interface DetailCustomFieldsProps {
  /** 实体类型 */
  entityType: EntityType;
  /** 完整的记录数据 */
  record: Record<string, any>;
  /** 展示位置 */
  location: 'DETAIL_BASIC' | 'DETAIL_EXTENDED' | 'DETAIL_FINANCIAL';
  /** 自定义类名 */
  className?: string;
}

export const DetailCustomFields: React.FC<DetailCustomFieldsProps> = ({
  entityType,
  record,
  location,
  className = ''
}) => {
  const [fields, setFields] = useState<CustomFieldDefinition[]>([]);
  const [enumsMap, setEnumsMap] = useState<Record<string, EnumItem[]>>({});
  const [loading, setLoading] = useState(true);

  // 加载字段定义和枚举数据
  useEffect(() => {
    let isMounted = true;
    
    const loadData = async () => {
      try {
        setLoading(true);
        
        // 并行加载字段定义和枚举数据
        const [fieldsData, enumsData] = await Promise.all([
          api.getCustomFields(entityType),
          api.getEnums()
        ]);
        
        if (!isMounted) return;
        
        setFields(fieldsData);
        
        // 构建枚举映射
        const enumMap: Record<string, EnumItem[]> = {};
        enumsData.forEach((enumType: { code: string; items: EnumItem[] }) => {
          enumMap[enumType.code] = enumType.items;
        });
        setEnumsMap(enumMap);
        
      } catch (err) {
        console.error('加载自定义字段失败:', err);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };
    
    loadData();
    
    return () => {
      isMounted = false;
    };
  }, [entityType]);

  // 根据展示位置过滤字段 - Requirements: 8.1
  const locationFilteredFields = useMemo(() => {
    return filterFieldsByLocation(fields, location as DisplayLocation);
  }, [fields, location]);

  // 根据条件显示规则过滤可见字段
  // 支持基础字段和自定义字段作为条件字段
  const visibleFields = useMemo(() => {
    return locationFilteredFields.filter(field => {
      // 传入完整的 record，支持基础字段条件显示
      return shouldShowField(
        {
          condition_field: field.condition_field,
          condition_value: field.condition_value
        },
        record
      );
    });
  }, [locationFilteredFields, record]);

  /**
   * 获取字段的显示值
   * Requirements: 8.4, 8.5
   * - 空值显示占位符"-"
   * - SELECT 类型显示枚举标签
   * - 计算字段显示计算结果
   */
  const getDisplayValue = (field: CustomFieldDefinition): string => {
    const customFields = record.custom_fields || {};
    let value: any;

    // 根据取值方式获取值
    const valueSource = field.value_source || 'INPUT';
    
    if (valueSource === 'FORMULA' && field.formula) {
      // 计算字段 - Requirements: 8.4
      const result = evaluateFormula(field.formula, record);
      if (result.error) {
        return result.error;
      }
      value = result.value;
    } else if (valueSource === 'CONDITION' && field.condition_rules) {
      // 条件判断字段
      value = evaluateConditionRules(
        field.condition_rules,
        record,
        field.default_value
      );
    } else {
      // 手动输入字段
      value = customFields[field.key];
    }

    // 空值显示占位符 - Requirements: 8.4
    if (value === null || value === undefined || value === '') {
      return '-';
    }

    // SELECT 类型显示枚举标签 - Requirements: 8.5
    if (field.field_type === 'SELECT' && field.options_code) {
      const enumItems = enumsMap[field.options_code];
      return formatFieldValue(value, field.field_type, enumItems);
    }

    // 其他类型使用通用格式化
    return formatFieldValue(value, field.field_type);
  };

  // 加载中状态
  if (loading) {
    return (
      <div className={`text-xs text-slate-400 py-2 ${className}`}>
        加载扩展字段...
      </div>
    );
  }

  // 没有可显示的字段
  if (visibleFields.length === 0) {
    return null;
  }

  return (
    <div className={`grid grid-cols-2 gap-4 text-sm ${className}`}>
      {visibleFields.map(field => (
        <div key={field.id} className="space-y-1">
          <span className="text-slate-500">{field.label}</span>
          <p className="font-medium">{getDisplayValue(field)}</p>
        </div>
      ))}
    </div>
  );
};
