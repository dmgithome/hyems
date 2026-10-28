/**
 * 详情页自定义字段组件
 * 用于在详情页各区块渲染自定义字段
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
  EnumItem,
} from '../types';

interface DetailCustomFieldsProps {
  entityType: EntityType;
  record: Record<string, any>;
  location: 'DETAIL_BASIC' | 'DETAIL_EXTENDED' | 'DETAIL_FINANCIAL';
  className?: string;
}

export const DetailCustomFields: React.FC<DetailCustomFieldsProps> = ({
  entityType,
  record,
  location,
  className = '',
}) => {
  const [fields, setFields] = useState<CustomFieldDefinition[]>([]);
  const [enumsMap, setEnumsMap] = useState<Record<string, EnumItem[]>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const loadData = async () => {
      try {
        setLoading(true);
        const [fieldsData, enumsData] = await Promise.all([
          api.getCustomFields(entityType),
          api.getEnums(),
        ]);

        if (!isMounted) return;

        setFields(fieldsData);
        const enumMap: Record<string, EnumItem[]> = {};
        enumsData.forEach((enumType: { code: string; items: EnumItem[] }) => {
          enumMap[enumType.code] = enumType.items;
        });
        setEnumsMap(enumMap);
      } catch (err) {
        console.error('加载自定义字段失败:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    void loadData();
    return () => {
      isMounted = false;
    };
  }, [entityType]);

  const locationFilteredFields = useMemo(() => {
    return filterFieldsByLocation(fields, location as DisplayLocation);
  }, [fields, location]);

  const visibleFields = useMemo(() => {
    return locationFilteredFields.filter((field) => {
      return shouldShowField(
        {
          condition_field: field.condition_field,
          condition_value: field.condition_value,
        },
        record,
      );
    });
  }, [locationFilteredFields, record]);

  const getDisplayValue = (field: CustomFieldDefinition): string => {
    const customFields = record.custom_fields || {};
    let value: any;
    const valueSource = field.value_source || 'INPUT';

    if (valueSource === 'FORMULA' && field.formula) {
      const result = evaluateFormula(field.formula, record);
      if (result.error) return result.error;
      value = result.value;
    } else if (valueSource === 'CONDITION' && field.condition_rules) {
      value = evaluateConditionRules(field.condition_rules, record, field.default_value);
    } else {
      value = customFields[field.key];
    }

    if (value === null || value === undefined || value === '') return '-';

    if (field.field_type === 'SELECT' && field.options_code) {
      const enumItems = enumsMap[field.options_code];
      return formatFieldValue(value, field.field_type, enumItems);
    }

    return formatFieldValue(value, field.field_type);
  };

  if (loading) {
    return (
      <div className={`py-2 text-xs ${className}`} style={{ color: 'var(--ew-text-muted)' }}>
        加载扩展字段...
      </div>
    );
  }

  if (visibleFields.length === 0) return null;

  return (
    <div className={`grid grid-cols-2 gap-4 text-sm ${className}`}>
      {visibleFields.map((field) => (
        <div key={field.id} className="space-y-1">
          <span style={{ color: 'var(--ew-text-muted)' }}>{field.label}</span>
          <p className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{getDisplayValue(field)}</p>
        </div>
      ))}
    </div>
  );
};
