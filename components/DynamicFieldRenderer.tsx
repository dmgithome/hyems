
import React, { useEffect, useState, useMemo, useCallback, useImperativeHandle, forwardRef } from 'react';
import { api } from '../services/api';
import { 
    CustomFieldDefinition, 
    EntityType, 
    shouldShowField,
    evaluateConditionRules,
    evaluateFormula,
    DisplayLocation,
    filterFieldsByLocation,
    validateRequiredFields,
    validateSingleField,
    FieldValidationResult
} from '../types';
import { EnumSelect } from './EnumSelect';

interface DynamicFieldRendererProps {
    entityType: EntityType;
    values: Record<string, any>;
    onChange: (key: string, value: any) => void;
    readOnly?: boolean;
    /** 完整的记录数据，用于计算字段和条件判断 */
    record?: Record<string, any>;
    /** 展示位置，用于过滤字段 */
    location?: DisplayLocation;
    /** 是否显示验证错误 */
    showValidationErrors?: boolean;
    /** 验证错误回调 */
    onValidationChange?: (result: FieldValidationResult) => void;
    /** 当前可见字段数量变化回调（便于父容器在无字段时隐藏空卡片） */
    onVisibleCountChange?: (count: number) => void;
}

/** 暴露给父组件的方法 */
export interface DynamicFieldRendererRef {
    validate: () => FieldValidationResult;
    getFields: () => CustomFieldDefinition[];
}

export const DynamicFieldRenderer = forwardRef<DynamicFieldRendererRef, DynamicFieldRendererProps>(({ 
    entityType, values, onChange, readOnly = false, record, location, showValidationErrors = false, onValidationChange, onVisibleCountChange
}, ref) => {
    const [fields, setFields] = useState<CustomFieldDefinition[]>([]);
    const [loading, setLoading] = useState(true);
    const [isMounted, setIsMounted] = useState(true);
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const [touched, setTouched] = useState<Record<string, boolean>>({});

    useEffect(() => {
        setIsMounted(true);
        setLoading(true);
        api.getCustomFields(entityType).then(data => {
            if (isMounted) {
                setFields(data);
                setLoading(false);
            }
        }).catch(() => {
            if (isMounted) setLoading(false);
        });
        return () => { setIsMounted(false); };
    }, [entityType]);

    // 根据展示位置过滤字段 - Requirements: 1.2, 1.3, 1.4, 1.5
    const locationFilteredFields = useMemo(() => {
        if (!location) return fields;
        return filterFieldsByLocation(fields, location);
    }, [fields, location]);

    // 根据条件显示规则过滤可见字段 - Requirements: 5.2, 5.3, 5.4
    // 支持基础字段和自定义字段作为条件字段
    const visibleFields = useMemo(() => {
        // 构建完整的记录，包含基础字段和自定义字段
        const fullRecord = { ...record, custom_fields: values };
        return locationFilteredFields.filter(field => {
            // 使用 shouldShowField 判断条件显示
            return shouldShowField(
                {
                    condition_field: field.condition_field,
                    condition_value: field.condition_value
                },
                fullRecord
            );
        });
    }, [locationFilteredFields, values, record]);

    useEffect(() => {
        if (!loading) {
            onVisibleCountChange?.(visibleFields.length);
        }
    }, [loading, visibleFields.length, onVisibleCountChange]);

    // 计算字段的自动计算值 - Requirements: 5.4
    const computedValues = useMemo(() => {
        const result: Record<string, { value: any; error?: string }> = {};
        const fullRecord = { ...record, custom_fields: values };
        
        visibleFields.forEach(field => {
            if (field.value_source === 'FORMULA' && field.formula) {
                // 计算字段 - Requirements: 5.3, 5.4
                const formulaResult = evaluateFormula(field.formula, fullRecord);
                result[field.key] = {
                    value: formulaResult.value,
                    error: formulaResult.error
                };
            } else if (field.value_source === 'CONDITION' && field.condition_rules) {
                // 条件判断字段 - Requirements: 4.4
                const conditionValue = evaluateConditionRules(
                    field.condition_rules,
                    fullRecord,
                    field.default_value
                );
                result[field.key] = { value: conditionValue };
            }
        });
        
        return result;
    }, [visibleFields, values, record]);

    // 当计算值变化时，更新父组件的值 - Requirements: 5.4, 4.4
    useEffect(() => {
        Object.entries(computedValues).forEach(([key, computed]) => {
            if (computed.value !== undefined && computed.value !== values[key]) {
                onChange(key, computed.value);
            }
        });
    }, [computedValues]);

    /**
     * 判断字段是否可编辑
     * Requirements: 3.2, 7.3, 7.4
     * - INPUT 类型：可编辑
     * - CONDITION/FORMULA 类型：只读
     */
    const isFieldEditable = (field: CustomFieldDefinition): boolean => {
        // 如果整体是只读模式，所有字段都不可编辑
        if (readOnly) return false;
        
        // 根据 value_source 决定是否可编辑
        // INPUT 类型或未设置 value_source 时可编辑
        // CONDITION 和 FORMULA 类型为只读
        const valueSource = field.value_source || 'INPUT';
        return valueSource === 'INPUT';
    };

    /**
     * 获取字段的显示值
     * 对于计算字段和条件判断字段，使用计算后的值
     */
    const getFieldDisplayValue = (field: CustomFieldDefinition): any => {
        const computed = computedValues[field.key];
        if (computed !== undefined) {
            return computed.value ?? '';
        }
        return values[field.key] ?? '';
    };

    /**
     * 获取字段的错误信息（计算错误或验证错误）
     */
    const getFieldError = (field: CustomFieldDefinition): string | undefined => {
        // 计算字段的计算错误
        const computed = computedValues[field.key];
        if (computed?.error) return computed.error;
        
        // 必填字段的验证错误 - Requirements: 7.1, 7.2
        if (showValidationErrors || touched[field.key]) {
            return validationErrors[field.key];
        }
        return undefined;
    };

    /**
     * 验证所有必填字段
     * Requirements: 7.1, 7.2
     */
    const validate = useCallback((): FieldValidationResult => {
        const result = validateRequiredFields(visibleFields, values);
        
        // 更新验证错误状态
        const errors: Record<string, string> = {};
        result.errors.forEach(err => {
            errors[err.key] = err.message;
        });
        setValidationErrors(errors);
        
        // 通知父组件
        onValidationChange?.(result);
        
        return result;
    }, [visibleFields, values, onValidationChange]);

    /**
     * 处理字段失焦时的验证
     */
    const handleBlur = useCallback((field: CustomFieldDefinition) => {
        setTouched(prev => ({ ...prev, [field.key]: true }));
        
        // 单字段验证
        const error = validateSingleField(field, values[field.key]);
        setValidationErrors(prev => {
            if (error) {
                return { ...prev, [field.key]: error };
            } else {
                const { [field.key]: _, ...rest } = prev;
                return rest;
            }
        });
    }, [values]);

    /**
     * 处理字段值变化
     */
    const handleChange = useCallback((field: CustomFieldDefinition, value: any) => {
        onChange(field.key, value);
        
        // 如果字段已被触碰过，实时验证
        if (touched[field.key]) {
            const error = validateSingleField(field, value);
            setValidationErrors(prev => {
                if (error) {
                    return { ...prev, [field.key]: error };
                } else {
                    const { [field.key]: _, ...rest } = prev;
                    return rest;
                }
            });
        }
    }, [onChange, touched]);

    // 暴露方法给父组件
    useImperativeHandle(ref, () => ({
        validate,
        getFields: () => visibleFields
    }), [validate, visibleFields]);

    if (loading) return <div className="text-xs text-[var(--ew-text-muted)] py-2">加载扩展字段...</div>;
    if (fields.length === 0) return null;
    // 如果所有字段都因条件不满足而隐藏，也不显示整个区块
    if (visibleFields.length === 0) return null;

    return (
        <div className="space-y-4 pt-4 border-t border-[var(--ew-outline-soft)] mt-4">
            <h4 className="text-xs font-bold text-[var(--ew-text-muted)] uppercase tracking-wider mb-3">
                {visibleFields.length > 0 ? '扩展信息' : ''}
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {visibleFields.map(field => {
                    const editable = isFieldEditable(field);
                    const displayValue = getFieldDisplayValue(field);
                    const fieldError = getFieldError(field);
                    const isComputed = field.value_source === 'FORMULA' || field.value_source === 'CONDITION';
                    
                    return (
                        <div key={field.id} className={field.field_type === 'TEXT' && fields.length % 2 !== 0 ? 'col-span-1' : ''}>
                            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">
                                {field.label} 
                                {field.required && <span className="text-[var(--ew-error)]">*</span>}
                                {isComputed && (
                                    <span className="ml-1 text-xs text-[var(--ew-text-muted)]">
                                        ({field.value_source === 'FORMULA' ? '计算' : '条件'})
                                    </span>
                                )}
                            </label>
                            
                            {/* 显示计算错误 - Requirements: 5.5 */}
                            {fieldError && (
                                <div className="text-xs text-[var(--ew-error)] mb-1">{fieldError}</div>
                            )}
                            
                            {/* SELECT (ENUM) */}
                            {field.field_type === 'SELECT' && field.options_code ? (
                                <EnumSelect 
                                    typeCode={field.options_code}
                                    value={displayValue || ''}
                                    onChange={(val) => handleChange(field, val)}
                                    required={field.required}
                                    disabled={!editable}
                                    className={`w-full px-3 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] ${fieldError ? 'border-[var(--ew-outline-soft)]' : 'border-[var(--ew-outline-soft)]'} ${!editable ? 'bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed' : 'bg-[var(--ew-surface)] text-[var(--ew-text-primary)]'}`}
                                />
                            ) : field.field_type === 'BOOLEAN' ? (
                                 <select
                                    className={`w-full px-3 py-2 border rounded-lg outline-none ${fieldError ? 'border-[var(--ew-outline-soft)]' : 'border-[var(--ew-outline-soft)]'} ${!editable ? 'bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed' : 'bg-[var(--ew-surface)] text-[var(--ew-text-primary)]'}`}
                                    value={displayValue ? 'true' : 'false'}
                                    onChange={(e) => handleChange(field, e.target.value === 'true')}
                                    onBlur={() => handleBlur(field)}
                                    disabled={!editable}
                                 >
                                     <option value="false">否</option>
                                     <option value="true">是</option>
                                 </select>
                            ) : (
                                /* TEXT / NUMBER / DATE */
                                <input 
                                    type={field.field_type === 'NUMBER' ? 'number' : field.field_type === 'DATE' ? 'date' : 'text'}
                                    className={`w-full px-3 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-[var(--ew-secondary)] ${fieldError ? 'border-[var(--ew-outline-soft)]' : 'border-[var(--ew-outline-soft)]'} ${!editable ? 'bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed' : 'bg-[var(--ew-surface)] text-[var(--ew-text-primary)]'}`}
                                    value={displayValue ?? ''}
                                    onChange={(e) => handleChange(field, e.target.value)}
                                    onBlur={() => handleBlur(field)}
                                    required={field.required}
                                    disabled={!editable}
                                    readOnly={isComputed}
                                    placeholder={!editable ? '-' : `输入 ${field.label}...`}
                                />
                            )}
                            
                            {/* 显示验证错误 - Requirements: 7.2 */}
                            {fieldError && !computedValues[field.key]?.error && (
                                <div className="text-xs text-[var(--ew-error)] mt-1">{fieldError}</div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
});

// 设置显示名称，便于调试
DynamicFieldRenderer.displayName = 'DynamicFieldRenderer';
