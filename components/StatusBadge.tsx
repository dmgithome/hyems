import React from 'react';
import { ExecutionStatus, FinancialStatus, calculateProgress, getProgressColor, ProgressColor } from '../types';

type BadgeVariant = 'execution' | 'financial' | 'progress' | 'custom';
type BadgeSize = 'sm' | 'md' | 'lg';
type StatusTone = ProgressColor | 'info' | 'danger' | 'warning' | 'success' | 'neutral' | 'blue' | 'purple' | 'red';

interface StatusBadgeProps {
  status?: ExecutionStatus | FinancialStatus | string;
  variant?: BadgeVariant;
  size?: BadgeSize;
  label?: string;
  color?: StatusTone;
  showDot?: boolean;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  variant = 'execution',
  size = 'md',
  label,
  color,
  showDot = true,
  className = '',
}) => {
  const resolvedVariant = variant as BadgeVariant;
  const resolvedSize = size as BadgeSize;
  const { displayLabel, displayColor } = getStatusDisplay(status, resolvedVariant, label, color);
  const sizeClass = getSizeClass(resolvedSize);
  const toneStyle = getBadgeToneStyle(displayColor);

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-semibold tracking-[0.15em] ${sizeClass} ${className}`}
      style={toneStyle.container}
    >
      {showDot && (
        <span className="h-1.5 w-1.5 rounded-full" style={toneStyle.dot} />
      )}
      {displayLabel}
    </span>
  );
};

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
  labels = { notStarted: '未开始', partial: '进行中', completed: '已完成' },
  size = 'md',
  className = '',
}) => {
  const progress = calculateProgress(current, total);
  const progressColor = getProgressColor(progress);

  const displayLabel = progress >= 100
    ? labels.completed
    : progress === 0
      ? labels.notStarted
      : labels.partial;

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

function getStatusDisplay(
  status: ExecutionStatus | FinancialStatus | string | undefined,
  variant: BadgeVariant,
  customLabel?: string,
  customColor?: StatusTone
): { displayLabel: string; displayColor: StatusTone } {
  if (customLabel && customColor) {
    return { displayLabel: customLabel, displayColor: customColor };
  }

  if (variant === 'execution' || variant === 'financial') {
    switch (status) {
      case 'COMPLETED':
        return { displayLabel: customLabel || '已完成', displayColor: customColor || 'success' };
      case 'PARTIAL':
        return { displayLabel: customLabel || '部分完成', displayColor: customColor || 'warning' };
      case 'NOT_STARTED':
      default:
        return { displayLabel: customLabel || '未开始', displayColor: customColor || 'neutral' };
    }
  }

  return {
    displayLabel: customLabel || String(status || '未知'),
    displayColor: customColor || 'neutral',
  };
}

function getSizeClass(size: BadgeSize): string {
  switch (size) {
    case 'sm':
      return 'px-2 py-0.5 text-[11px]';
    case 'lg':
      return 'px-3.5 py-1.5 text-sm';
    case 'md':
    default:
      return 'px-2.5 py-1 text-xs';
  }
}

function getBadgeToneStyle(color: StatusTone) {
  switch (color) {
    case 'green':
    case 'success':
      return {
        container: {
          background: 'var(--ew-primary-tint)',
          color: 'var(--ew-primary)',
          borderColor: 'color-mix(in srgb, var(--ew-primary) 18%, transparent)',
        },
        dot: { background: 'var(--ew-primary)' },
      };
    case 'yellow':
    case 'warning':
      return {
        container: {
          background: 'var(--ew-tertiary-tint)',
          color: 'var(--ew-tertiary)',
          borderColor: 'color-mix(in srgb, var(--ew-tertiary) 18%, transparent)',
        },
        dot: { background: 'var(--ew-tertiary)' },
      };
    case 'blue':
    case 'purple':
    case 'info':
      return {
        container: {
          background: 'var(--ew-secondary-tint)',
          color: 'var(--ew-secondary)',
          borderColor: 'color-mix(in srgb, var(--ew-secondary) 18%, transparent)',
        },
        dot: { background: 'var(--ew-secondary)' },
      };
    case 'red':
    case 'danger':
      return {
        container: {
          background: 'var(--ew-error-tint)',
          color: 'var(--ew-error)',
          borderColor: 'color-mix(in srgb, var(--ew-error) 18%, transparent)',
        },
        dot: { background: 'var(--ew-error)' },
      };
    case 'gray':
    case 'neutral':
    default:
      return {
        container: {
          background: 'color-mix(in srgb, var(--ew-surface-highest) 72%, transparent)',
          color: 'var(--ew-text-secondary)',
          borderColor: 'var(--ew-outline-soft)',
        },
        dot: { background: 'var(--ew-text-muted)' },
      };
  }
}

export default StatusBadge;
