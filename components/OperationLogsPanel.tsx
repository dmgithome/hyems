import React from 'react';
import { OperationLog } from '../types';
import { localDate } from '../shared/domain/workCalendar';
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
  User,
} from 'lucide-react';

interface OperationLogsPanelProps {
  logs: OperationLog[];
}

const actionConfig: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  CREATE: { label: '创建', icon: <Plus size={14} />, color: 'success' },
  UPDATE: { label: '更新', icon: <Edit size={14} />, color: 'info' },
  DELETE: { label: '删除', icon: <Trash2 size={14} />, color: 'danger' },
  PAYMENT: { label: '付款', icon: <CreditCard size={14} />, color: 'warning' },
  RECEIPT: { label: '收款', icon: <CreditCard size={14} />, color: 'success' },
  INVOICE_IN: { label: '到票', icon: <FileText size={14} />, color: 'info' },
  INVOICE_OUT: { label: '开票', icon: <FileText size={14} />, color: 'info' },
  STATUS_CHANGE: { label: '状态变更', icon: <RefreshCw size={14} />, color: 'warning' },
  INBOUND: { label: '入库', icon: <Package size={14} />, color: 'success' },
  OUTBOUND: { label: '出库', icon: <Package size={14} />, color: 'success' },
};

export const OperationLogsPanel: React.FC<OperationLogsPanelProps> = ({ logs }) => {
  if (logs.length === 0) {
    return (
      <div className="ew-card text-center">
        <Clock size={40} className="mx-auto mb-3 opacity-60" style={{ color: 'var(--ew-text-muted)' }} />
        <p style={{ color: 'var(--ew-text-muted)' }}>暂无操作记录</p>
      </div>
    );
  }

  const groupedLogs = logs.reduce((groups, log) => {
    const ts = Date.parse(log.created_at);
    const date = Number.isFinite(ts) ? localDate(ts) : log.created_at.split('T')[0].split(' ')[0];
    if (!groups[date]) groups[date] = [];
    groups[date].push(log);
    return groups;
  }, {} as Record<string, OperationLog[]>);

  const formatTime = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  };

  const formatDate = (dateStr: string) => {
    const todayStr = localDate(Date.now());
    const yesterdayStr = localDate(Date.now() - 86_400_000);

    if (dateStr === todayStr) return '今天';
    if (dateStr === yesterdayStr) return '昨天';
    const date = new Date(`${dateStr}T00:00:00+08:00`);
    return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  };

  return (
    <div className="space-y-6">
      {Object.entries(groupedLogs as Record<string, OperationLog[]>).map(([date, dateLogs]) => (
        <div key={date} className="space-y-3">
          <div className="flex items-center gap-3">
            <div className="h-px flex-1" style={{ background: 'var(--ew-outline-soft)' }} />
            <span className="ew-kicker">{formatDate(date)}</span>
            <div className="h-px flex-1" style={{ background: 'var(--ew-outline-soft)' }} />
          </div>

          <div className="relative pl-8">
            <div className="absolute bottom-2 left-3 top-2 w-px" style={{ background: 'var(--ew-outline-soft)' }} />

            <div className="space-y-4">
              {dateLogs.map((log) => {
                const config = actionConfig[log.action] || {
                  label: log.action,
                  icon: <Edit size={14} />,
                  color: 'neutral',
                };
                const color = getColorMap(config.color);

                return (
                  <div key={log.id} className="relative flex gap-4">
                    <div
                      className="absolute -left-[1.35rem] flex h-8 w-8 items-center justify-center rounded-full border"
                      style={{
                        background: color.bg100,
                        color: color.text700,
                        borderColor: color.border100,
                        boxShadow: 'var(--ew-shadow-sm)',
                      }}
                    >
                      {config.icon}
                    </div>

                    <div className="ew-card flex-1 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex-1">
                          <span
                            className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.15em]"
                            style={{ background: color.bg50, color: color.text700, borderColor: color.border100 }}
                          >
                            {config.icon}
                            {config.label}
                          </span>

                          <p className="mt-3 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>{log.description}</p>

                          {log.field_name && (log.old_value || log.new_value) && (
                            <div className="mt-3 rounded-lg px-3 py-3 text-xs" style={{ background: 'var(--ew-surface-low)' }}>
                              <span style={{ color: 'var(--ew-text-muted)' }}>字段：</span>
                              <span className="font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{log.field_name}</span>
                              <div className="mt-2 flex items-center gap-2 break-all">
                                {log.old_value && <span style={{ color: 'var(--ew-error)', textDecoration: 'line-through' }}>{log.old_value}</span>}
                                {log.old_value && log.new_value && <span style={{ color: 'var(--ew-text-muted)' }}>→</span>}
                                {log.new_value && <span style={{ color: 'var(--ew-primary)' }}>{log.new_value}</span>}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="whitespace-nowrap text-right text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                          <div>{formatTime(log.created_at)}</div>
                          <div className="mt-1 flex items-center justify-end gap-1">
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
