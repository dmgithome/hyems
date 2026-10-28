/**
 * DynamicColumnRenderer 组件
 * 根据字段类型渲染单元格内容，处理超长文本截断和 tooltip
 * 
 * Requirements: 2.1, 6.3
 */

import React, { useState, useRef, useEffect } from 'react';
import { DynamicColumn, EnumItem, formatFieldValue } from '../types';

interface DynamicColumnRendererProps {
  /** 列配置 */
  column: DynamicColumn;
  /** 字段值 */
  value: any;
  /** 枚举项列表（SELECT类型需要） */
  enumItems?: EnumItem[];
  /** 最大显示宽度（px），超出则截断 */
  maxWidth?: number;
}

/**
 * 动态列单元格渲染组件
 * - 根据字段类型格式化显示值
 * - 处理超长文本截断
 * - 提供 tooltip 查看完整内容
 */
export const DynamicColumnRenderer: React.FC<DynamicColumnRendererProps> = ({
  column,
  value,
  enumItems,
  maxWidth
}) => {
  const [showTooltip, setShowTooltip] = useState(false);
  const [isOverflow, setIsOverflow] = useState(false);
  const textRef = useRef<HTMLSpanElement>(null);

  // 格式化显示值
  const displayValue = formatFieldValue(value, column.field_type, enumItems);

  // 检测文本是否溢出
  useEffect(() => {
    if (textRef.current) {
      const isTextOverflow = textRef.current.scrollWidth > textRef.current.clientWidth;
      setIsOverflow(isTextOverflow);
    }
  }, [displayValue, maxWidth]);

  // 计算样式
  const cellStyle: React.CSSProperties = {
    maxWidth: maxWidth || column.width || 150,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    position: 'relative',
    display: 'inline-block'
  };

  // 根据字段类型添加额外样式
  const getTypeStyle = (): React.CSSProperties => {
    switch (column.field_type) {
      case 'NUMBER':
        return { textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
      case 'DATE':
        return { fontVariantNumeric: 'tabular-nums' };
      case 'BOOLEAN':
        return { textAlign: 'center' };
      default:
        return {};
    }
  };

  // 获取布尔值的颜色样式
  const getBooleanStyle = (): string => {
    if (column.field_type !== 'BOOLEAN') return '';
    if (displayValue === '是') return 'text-green-600';
    if (displayValue === '否') return 'text-[var(--ew-text-muted)]';
    return '';
  };

  return (
    <span
      ref={textRef}
      style={{ ...cellStyle, ...getTypeStyle() }}
      className={`${getBooleanStyle()} ${isOverflow ? 'cursor-help' : ''}`}
      onMouseEnter={() => isOverflow && setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      title={isOverflow ? displayValue : undefined}
    >
      {displayValue}
      
      {/* Tooltip - 使用原生 title 属性，这里保留扩展空间 */}
      {showTooltip && isOverflow && (
        <span
          className="absolute z-50 px-2 py-1 text-xs text-[var(--ew-on-primary)] bg-[var(--ew-text-primary)] rounded shadow-lg whitespace-normal max-w-xs"
          style={{
            bottom: '100%',
            left: '50%',
            transform: 'translateX(-50%)',
            marginBottom: '4px'
          }}
        >
          {displayValue}
        </span>
      )}
    </span>
  );
};

/**
 * 动态列表头渲染组件
 * 显示列标题和排序图标
 */
interface DynamicColumnHeaderProps {
  column: DynamicColumn;
  sortState?: { field: string; direction: 'asc' | 'desc' } | null;
  onSort?: (field: string) => void;
}

export const DynamicColumnHeader: React.FC<DynamicColumnHeaderProps> = ({
  column,
  sortState,
  onSort
}) => {
  const isSorted = sortState?.field === column.key;
  const sortDirection = isSorted ? sortState.direction : null;

  const handleClick = () => {
    if (column.sortable && onSort) {
      onSort(column.key);
    }
  };

  return (
    <th
      className={`px-4 py-3 text-left text-xs font-medium text-[var(--ew-text-muted)] uppercase tracking-wider ${
        column.sortable ? 'cursor-pointer hover:bg-[var(--ew-surface-low)] select-none' : ''
      }`}
      style={{ width: column.width || 'auto', minWidth: column.width }}
      onClick={handleClick}
    >
      <div className="flex items-center gap-1">
        <span>{column.label}</span>
        {column.sortable && (
          <span className="text-[var(--ew-text-muted)]">
            {sortDirection === 'asc' ? (
              <SortAscIcon />
            ) : sortDirection === 'desc' ? (
              <SortDescIcon />
            ) : (
              <SortNoneIcon />
            )}
          </span>
        )}
      </div>
    </th>
  );
};

// 排序图标组件
const SortAscIcon = () => (
  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
  </svg>
);

const SortDescIcon = () => (
  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
  </svg>
);

const SortNoneIcon = () => (
  <svg className="w-4 h-4 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4" />
  </svg>
);

export default DynamicColumnRenderer;
