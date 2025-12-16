import React from 'react';
import { ExecutionStatus, FinancialStatus, calculateProgress, getProgressColor, ProgressColor } from '../types';

type BadgeVariant = 'execution' | 'financial' | 'progress' | 'custom';
type BadgeSize = 'sm' | 'md' | 'lg';

interface StatusBadgeProps {
  /** 状态值 */
  status?: ExecutionStatus | FinancialStatus | string;
  /** 徽章变体类型 */
  variant?: BadgeVariant;
  /** 徽章大小 */
  size?: BadgeSize;
  /** 自定义标签文本 */
  label?: string;
  /** 自定义颜色 */
  color?: ProgressColor | 'blue' | 'red' | 'purple';
  /** 是否显示圆点 */
  showDot?: boolean;
  /** 自定义类名 */
  className?: string;
}

/**
 * 状态徽章组件
 * Requirements: 1.4, 2.4, 3.4, 4.4
 * - 执行状态标签（未开始/部分执行/已完成）
 * - 财务状态标签（未开始/部分完成/已结清/已收齐）
 */
export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  variant = 'execution',
  size = 'md',
  label,
  color,
  showDot = true,
  className = '',
}) => {
  // 获取显示文本和颜色
  const { displayLabel, displayColor } = getStatusDisplay(status, variant as BadgeVariant, label, color);

  // 尺寸类名
  const sizeClass = getSizeClass(size as BadgeSize);

  // 颜色类名
  const colorClass = getBadgeColorClass(displayColor);

  return (
    <span
      className={`inline-flex items-center gap-1.5 font-medium rounded-full border ${sizeClass} ${colorClass} ${className}`}
    >
      {showDot && (
        <span className={`w-1.5 h-1.5 rounded-full ${getDotColorClass(displayColor)}`} />
      )}
      {displayLabel}
    </span>
  );
};

/**
 * 执行状态徽章
 * Requirements: 1.4, 3.4
 */
export const ExecutionStatusBadge: React.FC<{
  status: ExecutionStatus;
  type?: 'delivery' | 'shipment';
  size?: BadgeSize;
  className?: string;
}> = ({ status, type = 'delivery', size = 'md', className = '' }) => {
  const labels = type === 'delivery'
    ? { NOT_STARTED: '未入库', PARTIAL: '部分入库', COMPLETED: '已入库' }
    : { NOT_STARTED: '未发货', PARTIAL: '部分发货', COMPLETED: '已发货' };

  return (
    <StatusBadge
      status={status}
      variant="execution"
      label={labels[status]}
      size={size}
      className={className}
    />
  );
};

/**
 * 财务状态徽章
 * Requirements: 2.4, 4.4
 */
export const FinancialStatusBadge: React.FC<{
  status: FinancialStatus;
  type?: 'payment' | 'receipt';
  size?: BadgeSize;
  className?: string;
}> = ({ status, type = 'payment', size = 'md', className = '' }) => {
  const labels = type === 'payment'
    ? { NOT_STARTED: '未付款', PARTIAL: '部分付款', COMPLETED: '已结清' }
    : { NOT_STARTED: '未收款', PARTIAL: '部分收款', COMPLETED: '已收齐' };

  return (
    <StatusBadge
      status={status}
      variant="financial"
      label={labels[status]}
      size={size}
      className={className}
    />
  );
};

/**
 * 进度徽章 - 根据当前值和总值自动计算状态
 * Requirements: 8.4
 */
export const ProgressBadge: React.FC<{
  current: number;
  total: number;
  type?: 'execution' | 'financial';
  labels?: { notStarted: string; partial: string; completed: string };
  size?: BadgeSize;
  className?: string;
}> = ({
  current,
  total,
  type = 'execution',
  labels = { notStarted: '未开始', partial: '进行中', completed: '已完成' },
  size = 'md',
  className = '',
}) => {
  const progress = calculateProgress(current, total);
  const progressColor = getProgressColor(progress);

  let displayLabel: string;
  if (progress >= 100) {
    displayLabel = labels.completed;
  } else if (progress === 0) {
    displayLabel = labels.notStarted;
  } else {
    displayLabel = labels.partial;
  }

  return (
    <StatusBadge
      variant="progress"
      label={displayLabel}
      color={progressColor}
      size={size}
      className={className}
    />
  );
};

// ============================================
// 辅助函数
// ============================================

/**
 * 获取状态显示信息
 */
function getStatusDisplay(
  status: ExecutionStatus | FinancialStatus | string | undefined,
  variant: BadgeVariant,
  customLabel?: string,
  customColor?: ProgressColor | 'blue' | 'red' | 'purple'
): { displayLabel: string; displayColor: ProgressColor | 'blue' | 'red' | 'purple' } {
  // 如果有自定义标签和颜色，直接使用
  if (customLabel && customColor) {
    return { displayLabel: customLabel, displayColor: customColor };
  }

  // 根据状态和变体类型确定显示内容
  if (variant === 'execution' || variant === 'financial') {
    switch (status) {
      case 'COMPLETED':
        return {
          displayLabel: customLabel || '已完成',
          displayColor: customColor || 'green',
        };
      case 'PARTIAL':
        return {
          displayLabel: customLabel || '部分完成',
          displayColor: customColor || 'yellow',
        };
      case 'NOT_STARTED':
      default:
        return {
          displayLabel: customLabel || '未开始',
          displayColor: customColor || 'gray',
        };
    }
  }

  // 默认返回
  return {
    displayLabel: customLabel || String(status || '未知'),
    displayColor: customColor || 'gray',
  };
}

/**
 * 获取尺寸类名
 */
function getSizeClass(size: BadgeSize): string {
  switch (size) {
    case 'sm':
      return 'px-2 py-0.5 text-xs';
    case 'lg':
      return 'px-3.5 py-1.5 text-sm';
    case 'md':
    default:
      return 'px-2.5 py-1 text-xs';
  }
}

/**
 * 获取徽章背景和边框颜色类名
 * Property 11: 进度状态颜色映射
 */
function getBadgeColorClass(color: ProgressColor | 'blue' | 'red' | 'purple'): string {
  switch (color) {
    case 'green':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'yellow':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'blue':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'red':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'purple':
      return 'bg-purple-50 text-purple-700 border-purple-200';
    case 'gray':
    default:
      return 'bg-slate-50 text-slate-600 border-slate-200';
  }
}

/**
 * 获取圆点颜色类名
 */
function getDotColorClass(color: ProgressColor | 'blue' | 'red' | 'purple'): string {
  switch (color) {
    case 'green':
      return 'bg-emerald-500';
    case 'yellow':
      return 'bg-amber-500';
    case 'blue':
      return 'bg-blue-500';
    case 'red':
      return 'bg-red-500';
    case 'purple':
      return 'bg-purple-500';
    case 'gray':
    default:
      return 'bg-slate-400';
  }
}

export default StatusBadge;
