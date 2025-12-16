import React from 'react';
import { OperationLog } from '../types';
import { getColorMap } from './colorUtils';
import { 
  Clock, 
  CreditCard, 
  FileText, 
  Edit, 
  Plus, 
  Trash2, 
  Package, 
  RefreshCw,
  User
} from 'lucide-react';

interface OperationLogsPanelProps {
  logs: OperationLog[];
}

// 操作类型映射
const actionConfig: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  CREATE: { label: '创建', icon: <Plus size={14} />, color: 'emerald' },
  UPDATE: { label: '更新', icon: <Edit size={14} />, color: 'blue' },
  DELETE: { label: '删除', icon: <Trash2 size={14} />, color: 'red' },
  PAYMENT: { label: '付款', icon: <CreditCard size={14} />, color: 'orange' },
  RECEIPT: { label: '收款', icon: <CreditCard size={14} />, color: 'emerald' },
  INVOICE_IN: { label: '到票', icon: <FileText size={14} />, color: 'purple' },
  INVOICE_OUT: { label: '开票', icon: <FileText size={14} />, color: 'indigo' },
  STATUS_CHANGE: { label: '状态变更', icon: <RefreshCw size={14} />, color: 'amber' },
  INBOUND: { label: '入库', icon: <Package size={14} />, color: 'teal' },
  OUTBOUND: { label: '出库', icon: <Package size={14} />, color: 'cyan' },
};

export const OperationLogsPanel: React.FC<OperationLogsPanelProps> = ({ logs }) => {
  if (logs.length === 0) {
    return (
      <div className="text-center py-12 text-slate-400">
        <Clock size={48} className="mx-auto mb-3 opacity-50" />
        <p>暂无操作记录</p>
      </div>
    );
  }

  // 按日期分组
  const groupedLogs = logs.reduce((groups, log) => {
    const date = log.created_at.split('T')[0];
    if (!groups[date]) {
      groups[date] = [];
    }
    groups[date].push(log);
    return groups;
  }, {} as Record<string, OperationLog[]>);

  const formatTime = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    if (dateStr === today.toISOString().split('T')[0]) {
      return '今天';
    }
    if (dateStr === yesterday.toISOString().split('T')[0]) {
      return '昨天';
    }
    return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  };

  return (
    <div className="space-y-6">
      {Object.entries(groupedLogs).map(([date, dateLogs]: [string, OperationLog[]]) => (
        <div key={date} className="space-y-3">
          {/* 日期标题 */}
          <div className="flex items-center gap-2">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-xs font-medium text-slate-500 px-2">
              {formatDate(date)}
            </span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          {/* 时间线 */}
          <div className="relative pl-6">
            {/* 时间线竖线 */}
            <div className="absolute left-2 top-2 bottom-2 w-px bg-slate-200" />

            <div className="space-y-4">
              {dateLogs.map((log) => {
                const config = actionConfig[log.action] || {
                  label: log.action,
                  icon: <Edit size={14} />,
                  color: 'slate',
                };

                return (
                  <div key={log.id} className="relative flex gap-3">
                    {/* 时间线节点 */}
                    <div
                      className="absolute -left-4 w-4 h-4 rounded-full border-2 border-white shadow-sm flex items-center justify-center"
                      style={{
                        backgroundColor: getColorMap(config.color).bg100,
                        color: getColorMap(config.color).text700,
                      }}
                    >
                      {config.icon}
                    </div>

                    {/* 日志内容 */}
                    <div className="flex-1 bg-white border border-slate-200 rounded-lg p-3 shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1">
                          {/* 操作类型标签 */}
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border"
                            style={{
                              backgroundColor: getColorMap(config.color).bg50,
                              color: getColorMap(config.color).text700,
                              borderColor: getColorMap(config.color).border100,
                            }}
                          >
                            {config.icon}
                            {config.label}
                          </span>

                          {/* 描述 */}
                          <p className="text-sm text-slate-700 mt-2">
                            {log.description}
                          </p>

                          {/* 字段变更详情 */}
                          {log.field_name && (log.old_value || log.new_value) && (
                            <div className="mt-2 p-2 bg-slate-50 rounded text-xs">
                              <span className="text-slate-500">字段: </span>
                              <span className="font-medium">{log.field_name}</span>
                              <div className="flex items-center gap-2 mt-1">
                                {log.old_value && (
                                  <span className="text-red-600 line-through">
                                    {log.old_value}
                                  </span>
                                )}
                                {log.old_value && log.new_value && (
                                  <span className="text-slate-400">→</span>
                                )}
                                {log.new_value && (
                                  <span className="text-emerald-600">
                                    {log.new_value}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* 时间和操作人 */}
                        <div className="text-right text-xs text-slate-400 whitespace-nowrap">
                          <div>{formatTime(log.created_at)}</div>
                          <div className="flex items-center gap-1 mt-1 justify-end">
                            <User size={12} />
                            {log.operator}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};
