import React from 'react';
import { calculateProgress, getProgressColor, ProgressColor } from '../types';

interface ProgressBarProps {
  /** 当前值 */
  current: number;
  /** 总值 */
  total: number;
  /** 标签文本 */
  label?: string;
  /** 是否显示金额格式 */
  showAmount?: boolean;
  /** 是否显示百分比 */
  showPercentage?: boolean;
  /** 是否显示状态文本 */
  showStatus?: boolean;
  /** 进度条高度 */
  height?: 'sm' | 'md' | 'lg';
  /** 自定义类名 */
  className?: string;
}

/**
 * 进度条组件
 * Requirements: 8.4
 * - 进度条 UI
 * - 颜色状态映射（绿/黄/灰）
 * 
 * Property 11: 进度状态颜色映射
 * - 100% 显示绿色
 * - 0% 显示灰色
 * - 其他显示黄色
 */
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

  // 高度映射
  const heightClass = {
    sm: 'h-2',
    md: 'h-3',
    lg: 'h-4',
  }[height];

  // 颜色映射
  const colorClass = getColorClass(progressColor);

  // 状态文本映射
  const statusText = getStatusText(progressColor);

  return (
    <div className={`space-y-2 ${className}`}>
      {/* 标签和金额 */}
      {(label || showAmount) && (
        <div className="flex justify-between text-sm">
          {label && <span className="text-slate-600">{label}</span>}
          {showAmount && (
            <span className="font-medium">
              ¥{current.toLocaleString()} / ¥{total.toLocaleString()}
            </span>
          )}
        </div>
      )}

      {/* 进度条 */}
      <div className={`${heightClass} bg-slate-200 rounded-full overflow-hidden`}>
        <div
          className={`h-full transition-all duration-300 ${colorClass}`}
          style={{ width: `${progress}%` }}
        />
      </div>

      {/* 百分比和状态 */}
      {(showPercentage || showStatus) && (
        <div className="flex justify-between text-xs text-slate-500">
          {showPercentage && <span>{progress}%</span>}
          {showStatus && <span>{statusText}</span>}
        </div>
      )}
    </div>
  );
};

/**
 * 根据进度颜色获取 CSS 类名
 * Property 11: 进度状态颜色映射
 */
export function getColorClass(color: ProgressColor): string {
  switch (color) {
    case 'green':
      return 'bg-emerald-500';
    case 'yellow':
      return 'bg-amber-500';
    case 'gray':
    default:
      return 'bg-slate-300';
  }
}

/**
 * 根据进度颜色获取状态文本
 */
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

/**
 * 简化版进度条 - 仅显示进度条本身
 */
export const SimpleProgressBar: React.FC<{
  current: number;
  total: number;
  height?: 'sm' | 'md' | 'lg';
  className?: string;
}> = ({ current, total, height = 'sm', className = '' }) => {
  const progress = calculateProgress(current, total);
  const progressColor = getProgressColor(progress);
  const colorClass = getColorClass(progressColor);

  const heightClass = {
    sm: 'h-2',
    md: 'h-3',
    lg: 'h-4',
  }[height];

  return (
    <div className={`${heightClass} bg-slate-200 rounded-full overflow-hidden ${className}`}>
      <div
        className={`h-full transition-all duration-300 ${colorClass}`}
        style={{ width: `${progress}%` }}
      />
    </div>
  );
};

export default ProgressBar;
