import React from 'react';
import { calculateProgress, getProgressColor, ProgressColor } from '../types';

interface ProgressBarProps {
  current: number;
  total: number;
  label?: string;
  showAmount?: boolean;
  showPercentage?: boolean;
  showStatus?: boolean;
  height?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const ProgressBar: React.FC<ProgressBarProps> = ({
  current,
  total,
  label,
  showAmount = true,
  showPercentage = true,
  showStatus = true,
  height = 'md',
  className = '',
}) => {
  const progress = calculateProgress(current, total);
  const progressColor = getProgressColor(progress);
  const heightClass = {
    sm: 'h-2',
    md: 'h-3',
    lg: 'h-4',
  }[height];
  const statusText = getStatusText(progressColor);

  return (
    <div className={`space-y-2 ${className}`}>
      {(label || showAmount) && (
        <div className="flex justify-between text-sm">
          {label && <span style={{ color: 'var(--ew-text-secondary)' }}>{label}</span>}
          {showAmount && (
            <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>
              ¥{current.toLocaleString()} / ¥{total.toLocaleString()}
            </span>
          )}
        </div>
      )}

      <div className={`${heightClass} overflow-hidden rounded-full`} style={{ background: 'var(--ew-surface-highest)' }}>
        <div
          className="h-full transition-all duration-300"
          style={{ width: `${progress}%`, background: getColorStyle(progressColor) }}
        />
      </div>

      {(showPercentage || showStatus) && (
        <div className="flex justify-between text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          {showPercentage && <span>{progress}%</span>}
          {showStatus && <span>{statusText}</span>}
        </div>
      )}
    </div>
  );
};

export function getColorClass(color: ProgressColor): string {
  switch (color) {
    case 'green':
      return 'bg-[var(--ew-primary)]';
    case 'yellow':
      return 'bg-[var(--ew-tertiary)]';
    case 'gray':
    default:
      return 'bg-[var(--ew-surface-highest)]';
  }
}

export function getColorStyle(color: ProgressColor): string {
  switch (color) {
    case 'green':
      return 'linear-gradient(135deg, var(--ew-primary) 0%, var(--ew-primary-container) 100%)';
    case 'yellow':
      return 'linear-gradient(135deg, var(--ew-tertiary) 0%, color-mix(in srgb, var(--ew-tertiary) 70%, var(--ew-primary) 30%) 100%)';
    case 'gray':
    default:
      return 'color-mix(in srgb, var(--ew-surface-highest) 90%, var(--ew-text-muted) 10%)';
  }
}

export function getStatusText(color: ProgressColor): string {
  switch (color) {
    case 'green':
      return '已完成';
    case 'yellow':
      return '进行中';
    case 'gray':
    default:
      return '未开始';
  }
}

export const SimpleProgressBar: React.FC<{
  current: number;
  total: number;
  height?: 'sm' | 'md' | 'lg';
  className?: string;
}> = ({ current, total, height = 'sm', className = '' }) => {
  const progress = calculateProgress(current, total);
  const progressColor = getProgressColor(progress);
  const heightClass = {
    sm: 'h-2',
    md: 'h-3',
    lg: 'h-4',
  }[height];

  return (
    <div className={`${heightClass} overflow-hidden rounded-full ${className}`} style={{ background: 'var(--ew-surface-highest)' }}>
      <div
        className="h-full transition-all duration-300"
        style={{ width: `${progress}%`, background: getColorStyle(progressColor) }}
      />
    </div>
  );
};

export default ProgressBar;
