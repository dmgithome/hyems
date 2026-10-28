import React, { useEffect, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, LineChart, Line,
  PieChart, Pie, Cell, Legend
} from 'recharts';
import {
  ArrowUpRight,
  ArrowDownRight,
  Package,
  AlertTriangle,
  RefreshCcw,
  Briefcase,
  ShoppingCart,
  TrendingUp,
  Clock,
  Wrench,
  RotateCcw,
  FileText,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../services/api';
import { DashboardStats, DashboardEnhancedStats } from '../types';
import { ChartSurface } from './ChartSurface';
import { useStore } from '../store/useStore';

const REPAIR_CATEGORY_COLORS: Record<string, string> = {
  HARDWARE: 'var(--ew-error)',
  SOFTWARE: 'var(--ew-secondary)',
  HUMAN_DAMAGE: 'var(--ew-tertiary)',
  OTHER: 'var(--ew-text-muted)',
  硬件故障: 'var(--ew-error)',
  软件问题: 'var(--ew-secondary)',
  人为损坏: 'var(--ew-tertiary)',
  其他: 'var(--ew-text-muted)',
};

const REPAIR_CATEGORY_LABELS: Record<string, string> = {
  HARDWARE: '硬件故障',
  SOFTWARE: '软件问题',
  HUMAN_DAMAGE: '人为损坏',
  OTHER: '其他',
};

const RETURN_TYPE_COLORS: Record<string, string> = {
  REFUND: 'var(--ew-tertiary)',
  REPLACEMENT: 'var(--ew-secondary)',
  退款: 'var(--ew-tertiary)',
  换货补发: 'var(--ew-secondary)',
};

const CHART_AXIS_TICK = { fill: 'var(--ew-text-muted)', fontSize: 12 };
const CHART_GRID = 'color-mix(in srgb, var(--ew-surface-highest) 72%, transparent)';
const TOOLTIP_STYLE = {
  background: 'var(--ew-surface)',
  border: '1px solid var(--ew-outline-soft)',
  borderRadius: '16px',
  boxShadow: 'var(--ew-shadow-md)',
  color: 'var(--ew-text-primary)',
};

const toneMap = {
  primary: {
    iconPanel: 'var(--ew-primary-tint)',
    iconColor: 'var(--ew-primary)',
    emphasis: 'var(--ew-primary)',
    statBackground: 'linear-gradient(180deg, color-mix(in srgb, var(--ew-primary-tint) 50%, var(--ew-surface)) 0%, color-mix(in srgb, var(--ew-surface-low) 90%, var(--ew-primary-tint) 10%) 100%)',
  },
  secondary: {
    iconPanel: 'var(--ew-secondary-tint)',
    iconColor: 'var(--ew-secondary)',
    emphasis: 'var(--ew-secondary)',
    statBackground: 'linear-gradient(180deg, color-mix(in srgb, var(--ew-secondary-tint) 50%, var(--ew-surface)) 0%, color-mix(in srgb, var(--ew-surface-low) 90%, var(--ew-secondary-tint) 10%) 100%)',
  },
  tertiary: {
    iconPanel: 'var(--ew-tertiary-tint)',
    iconColor: 'var(--ew-tertiary)',
    emphasis: 'var(--ew-tertiary)',
    statBackground: 'linear-gradient(180deg, color-mix(in srgb, var(--ew-tertiary-tint) 50%, var(--ew-surface)) 0%, color-mix(in srgb, var(--ew-surface-low) 90%, var(--ew-tertiary-tint) 10%) 100%)',
  },
  danger: {
    iconPanel: 'var(--ew-error-tint)',
    iconColor: 'var(--ew-error)',
    emphasis: 'var(--ew-error)',
    statBackground: 'linear-gradient(180deg, color-mix(in srgb, var(--ew-error-tint) 50%, var(--ew-surface)) 0%, color-mix(in srgb, var(--ew-surface-low) 90%, var(--ew-error-tint) 10%) 100%)',
  },
} as const;

type ToneKey = keyof typeof toneMap;

const PanelHeader: React.FC<{ title: string; icon: LucideIcon; tone: ToneKey; extra?: React.ReactNode }> = ({ title, icon: Icon, tone, extra }) => {
  const toneConfig = toneMap[tone];
  return (
    <div className="mb-4 flex items-center gap-3">
      <div className="flex h-11 w-11 items-center justify-center rounded-[1rem]" style={{ background: toneConfig.iconPanel, color: toneConfig.iconColor }}>
        <Icon size={20} />
      </div>
      <h3 className="text-lg font-bold" style={{ color: 'var(--ew-text-primary)' }}>{title}</h3>
      {extra && <div className="ml-auto">{extra}</div>}
    </div>
  );
};

const StatCard: React.FC<{
  title: string;
  value: number;
  subtext: string;
  icon: LucideIcon;
  trend?: 'up' | 'down';
  tone: ToneKey;
}> = ({ title, value, subtext, icon: Icon, trend, tone }) => {
  const toneConfig = toneMap[tone];

  return (
    <div className="ew-stat-card" style={{ background: toneConfig.statBackground }}>
      <div className="mb-4 flex items-start justify-between">
        <div className="flex h-12 w-12 items-center justify-center rounded-[1rem]" style={{ background: toneConfig.iconPanel, color: toneConfig.iconColor }}>
          <Icon size={24} />
        </div>
        {trend && (
          <span className="inline-flex items-center gap-1 text-sm font-medium" style={{ color: trend === 'up' ? 'var(--ew-primary)' : 'var(--ew-error)' }}>
            {trend === 'up' ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}
            {trend === 'up' ? '+12.5%' : '-4.2%'}
          </span>
        )}
      </div>
      <div className="ew-kicker">{title}</div>
      <div className="mt-2 text-[2rem] font-bold leading-none" style={{ color: 'var(--ew-text-primary)' }}>{value}</div>
      <div className="mt-2 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{subtext}</div>
    </div>
  );
};

const SummaryTile: React.FC<{
  value: React.ReactNode;
  label: string;
  tone: ToneKey;
  onClick?: () => void;
}> = ({ value, label, tone, onClick }) => {
  const toneConfig = toneMap[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-[1rem] p-4 text-center transition-all duration-200 hover:-translate-y-[1px]"
      style={{ background: 'var(--ew-surface-low)' }}
    >
      <div className="text-2xl font-bold" style={{ color: toneConfig.emphasis }}>{value}</div>
      <div className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{label}</div>
    </button>
  );
};

const DashboardTable: React.FC<{
  headers: string[];
  children: React.ReactNode;
}> = ({ headers, children }) => (
  <div className="overflow-x-auto rounded-[1.5rem]" style={{ background: 'var(--ew-surface)' }}>
    <table className="ew-table w-full text-sm">
      <thead>
        <tr>
          {headers.map((header) => (
            <th key={header} className="text-left">{header}</th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

const getUrgencyBadgeStyle = (level: 'danger' | 'warning' | 'neutral') => {
  if (level === 'danger') {
    return { background: 'var(--ew-error-tint)', color: 'var(--ew-error)' };
  }
  if (level === 'warning') {
    return { background: 'var(--ew-tertiary-tint)', color: 'var(--ew-tertiary)' };
  }
  return { background: 'color-mix(in srgb, var(--ew-surface-highest) 70%, transparent)', color: 'var(--ew-text-secondary)' };
};

const renderTooltip = (formatter?: (value: any, name: string, props: any) => any) => (
  <Tooltip formatter={formatter} contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'var(--ew-surface-low)' }} />
);

export const Dashboard: React.FC<{ onNavigate?: (tab: string, params?: any) => void }> = ({ onNavigate }) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [enhancedStats, setEnhancedStats] = useState<DashboardEnhancedStats | null>(null);
  const statsRefreshVersion = useStore((state) => state.refreshVersions.stats);

  useEffect(() => {
    api.getStats().then(setStats);
    api.getDashboardEnhancedStats().then(setEnhancedStats).catch(err => {
      console.warn('获取增强统计数据失败:', err);
    });
  }, [statsRefreshVersion]);

  if (!stats) {
    return <div className="ew-card text-center" style={{ color: 'var(--ew-text-muted)' }}>加载仪表盘数据中...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">dashboard overview</div>
          <h1 className="ew-page-title">仪表盘</h1>
          <p className="ew-page-subtitle">设备资产、库存、合同执行、售后状态一体化概览。</p>
        </div>
        <button type="button" className="ew-btn-primary">生成报表</button>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
        <StatCard title="库存物资总量" value={stats.totalInventoryCount} subtext="全仓在库设备数量" icon={Package} tone="secondary" trend="up" />
        <StatCard title="借出设备" value={stats.activeLoans} subtext="当前外借中的设备" icon={Briefcase} tone="primary" trend="up" />
        <StatCard title="待处理退货" value={stats.pendingReturns} subtext="等待质检的 RMA 申请" icon={RefreshCcw} tone="secondary" trend="up" />
        <StatCard title="库存预警" value={stats.lowStockItems} subtext="低于安全库存的型号" icon={AlertTriangle} tone="tertiary" trend="down" />
      </div>

      {enhancedStats && enhancedStats.purchase && enhancedStats.sales && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="ew-card">
            <PanelHeader title="采购执行概览" icon={ShoppingCart} tone="secondary" />
            <div className="grid grid-cols-3 gap-4">
              <SummaryTile value={enhancedStats.purchase.pendingDeliveryCount} label="待入库合同" tone="secondary" onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_delivery' })} />
              <SummaryTile value={`¥${(enhancedStats.purchase.pendingPaymentAmount / 10000).toFixed(1)}万`} label="待付款金额" tone="tertiary" onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_payment' })} />
              <SummaryTile value={`¥${(enhancedStats.purchase.pendingInvoiceAmount / 10000).toFixed(1)}万`} label="待到票金额" tone="secondary" onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_invoice' })} />
            </div>
          </div>

          <div className="ew-card">
            <PanelHeader title="销售执行概览" icon={TrendingUp} tone="primary" />
            <div className="grid grid-cols-3 gap-4">
              <SummaryTile value={enhancedStats.sales.pendingShipmentCount} label="待发货合同" tone="primary" onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_shipment' })} />
              <SummaryTile value={`¥${(enhancedStats.sales.pendingReceiptAmount / 10000).toFixed(1)}万`} label="待收款金额" tone="tertiary" onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_receipt' })} />
              <SummaryTile value={`¥${(enhancedStats.sales.pendingInvoiceAmount / 10000).toFixed(1)}万`} label="待开票金额" tone="secondary" onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_invoice' })} />
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="ew-card overflow-hidden">
          <PanelHeader title="近6个月库存流转" icon={Package} tone="secondary" />
          <ChartSurface height={300}>
            {({ width, height }) => (
              <BarChart width={width} height={height} data={stats.monthlyMovement}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={CHART_GRID} />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} dy={10} />
                <YAxis axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} />
                {renderTooltip()}
                <Bar dataKey="in" fill="var(--ew-secondary)" radius={[8, 8, 0, 0]} name="入库" />
                <Bar dataKey="out" fill="var(--ew-text-muted)" radius={[8, 8, 0, 0]} name="出库" />
              </BarChart>
            )}
          </ChartSurface>
        </div>

        <div className="ew-card overflow-hidden">
          <PanelHeader title="库存货值趋势 (万元)" icon={TrendingUp} tone="primary" />
          <ChartSurface height={300}>
            {({ width, height }) => (
              <LineChart width={width} height={height} data={stats.monthlyMovement}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={CHART_GRID} />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} dy={10} />
                <YAxis axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} />
                {renderTooltip()}
                <Line type="monotone" dataKey="in" stroke="var(--ew-primary)" strokeWidth={3} dot={{ r: 4, fill: 'var(--ew-primary)' }} activeDot={{ r: 6, fill: 'var(--ew-primary)' }} name="货值" />
              </LineChart>
            )}
          </ChartSurface>
        </div>
      </div>

      {enhancedStats && (enhancedStats.returnStats || enhancedStats.loanStats) && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {enhancedStats.returnStats && (
            <div className="ew-card">
              <PanelHeader title="退货统计" icon={RotateCcw} tone="secondary" />
              <div className="mb-4 grid grid-cols-3 gap-4">
                <SummaryTile value={enhancedStats.returnStats.pendingCount} label="待处理退货" tone="secondary" onClick={() => onNavigate?.('returns', { filter: 'pending' })} />
                {enhancedStats.returnStats.byType.map((item, index) => (
                  <SummaryTile key={index} value={item.count} label={item.type_label} tone={item.type === 'REFUND' ? 'tertiary' : 'secondary'} onClick={() => onNavigate?.('returns', { filter: item.type.toLowerCase() })} />
                ))}
              </div>
              {enhancedStats.returnStats.byType.length > 0 && (
                <ChartSurface height={180}>
                  {({ width, height }) => (
                    <PieChart width={width} height={height}>
                      <Pie
                        data={enhancedStats.returnStats.byType.map(item => ({ ...item, name: item.type_label }))}
                        cx="50%"
                        cy="50%"
                        innerRadius={40}
                        outerRadius={70}
                        paddingAngle={2}
                        dataKey="count"
                        nameKey="name"
                        label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                        labelLine={false}
                      >
                        {enhancedStats.returnStats.byType.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={RETURN_TYPE_COLORS[entry.type] || 'var(--ew-text-muted)'} />
                        ))}
                      </Pie>
                      {renderTooltip((value: number, _name: string, props: any) => {
                        const item = props.payload;
                        if (item.type === 'REFUND' && item.total_amount > 0) {
                          return [`${value} 件 (¥${item.total_amount.toLocaleString()})`, '数量'];
                        }
                        return [`${value} 件`, '数量'];
                      })}
                      <Legend />
                    </PieChart>
                  )}
                </ChartSurface>
              )}
            </div>
          )}

          {enhancedStats.loanStats && (
            <div className="ew-card">
              <PanelHeader title="借出统计" icon={FileText} tone="primary" />
              <div className="mb-4 grid grid-cols-3 gap-4">
                <SummaryTile value={enhancedStats.loanStats.activeCount} label="当前借出" tone="primary" onClick={() => onNavigate?.('loans', { filter: 'active' })} />
                <SummaryTile value={enhancedStats.loanStats.overdueCount} label="逾期借出" tone="danger" onClick={() => onNavigate?.('loans', { filter: 'overdue' })} />
                <SummaryTile value={enhancedStats.loanStats.expiringContracts.length} label="即将到期合同" tone="tertiary" onClick={() => onNavigate?.('loan-contracts', { filter: 'expiring' })} />
              </div>
              {enhancedStats.loanStats.expiringContracts.length > 0 && (
                <div className="mt-4">
                  <div className="mb-2 text-sm font-medium" style={{ color: 'var(--ew-text-secondary)' }}>即将到期的出借合同（7天内）</div>
                  <DashboardTable headers={['合同编号', '客户', '到期日', '剩余']}>
                    {enhancedStats.loanStats.expiringContracts.slice(0, 5).map((item, index) => (
                      <tr key={index} className="cursor-pointer" onClick={() => onNavigate?.('loan-contracts', { contractId: item.contract_id })}>
                        <td style={{ color: 'var(--ew-secondary)' }}>{item.contract_no}</td>
                        <td>{item.customer_name}</td>
                        <td>{item.end_date}</td>
                        <td>
                          <span className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold" style={getUrgencyBadgeStyle(item.days_remaining <= 3 ? 'danger' : 'warning')}>
                            {item.days_remaining}天
                          </span>
                        </td>
                      </tr>
                    ))}
                  </DashboardTable>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {enhancedStats && enhancedStats.warrantyExpiring.length > 0 && (
        <div className="ew-card">
          <PanelHeader title="维保到期预警" icon={Clock} tone="tertiary" extra={<span className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>30天内到期</span>} />
          <DashboardTable headers={['合同编号', '客户名称', '维保到期日', '剩余天数', '操作']}>
            {enhancedStats.warrantyExpiring.map((item, index) => (
              <tr key={index}>
                <td style={{ color: 'var(--ew-secondary)' }}>{item.contract_no}</td>
                <td>{item.customer_name}</td>
                <td>{item.warranty_end_date}</td>
                <td>
                  <span
                    className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold"
                    style={getUrgencyBadgeStyle(item.days_remaining <= 7 ? 'danger' : item.days_remaining <= 14 ? 'warning' : 'neutral')}
                  >
                    {item.days_remaining}天
                  </span>
                </td>
                <td>
                  <button type="button" className="ew-btn-outline px-4 py-2 text-xs" onClick={() => onNavigate?.('sales-contracts', { contractId: item.contract_id })}>
                    查看详情
                  </button>
                </td>
              </tr>
            ))}
          </DashboardTable>
        </div>
      )}

      {enhancedStats && enhancedStats.repairStats && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="ew-card overflow-hidden">
            <PanelHeader title="维修问题分类" icon={Wrench} tone="danger" />
            <ChartSurface
              height={280}
              fallback={<div className="flex h-full items-center justify-center" style={{ color: 'var(--ew-text-muted)' }}>暂无维修数据</div>}
            >
              {({ width, height }) =>
                enhancedStats.repairStats.byCategory.length > 0 ? (
                  <PieChart width={width} height={height}>
                    <Pie
                      data={enhancedStats.repairStats.byCategory.map(item => ({
                        ...item,
                        name: REPAIR_CATEGORY_LABELS[item.category] || item.category
                      }))}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={100}
                      paddingAngle={2}
                      dataKey="count"
                      nameKey="name"
                      label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                      labelLine={false}
                    >
                      {enhancedStats.repairStats.byCategory.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={REPAIR_CATEGORY_COLORS[entry.category] || 'var(--ew-text-muted)'} />
                      ))}
                    </Pie>
                    {renderTooltip((value: number) => [`${value} 件`, '数量'])}
                    <Legend />
                  </PieChart>
                ) : null
              }
            </ChartSurface>
          </div>

          <div className="ew-card overflow-hidden">
            <PanelHeader title="高频故障产品 Top5" icon={AlertTriangle} tone="tertiary" />
            <ChartSurface
              height={280}
              fallback={<div className="flex h-full items-center justify-center" style={{ color: 'var(--ew-text-muted)' }}>暂无维修数据</div>}
            >
              {({ width, height }) =>
                enhancedStats.repairStats.topProducts.length > 0 ? (
                  <BarChart width={width} height={height} data={enhancedStats.repairStats.topProducts} layout="vertical" margin={{ left: 20, right: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal vertical={false} stroke={CHART_GRID} />
                    <XAxis type="number" axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} />
                    <YAxis type="category" dataKey="product_name" axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} width={100} />
                    {renderTooltip((value: number) => [`${value} 件`, '维修次数'])}
                    <Bar dataKey="count" fill="var(--ew-tertiary)" radius={[0, 8, 8, 0]} name="维修次数" />
                  </BarChart>
                ) : null
              }
            </ChartSurface>
          </div>
        </div>
      )}
    </div>
  );
};
