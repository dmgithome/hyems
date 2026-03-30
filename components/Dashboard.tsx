
import React, { useEffect, useState } from 'react';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, LineChart, Line,
  PieChart, Pie, Cell, Legend
} from 'recharts';
import { ArrowUpRight, ArrowDownRight, Package, AlertTriangle, RefreshCcw, Briefcase, 
  ShoppingCart, TrendingUp, Clock, Wrench, RotateCcw, FileText } from 'lucide-react';
import { api } from '../services/api';
import { DashboardStats, DashboardEnhancedStats } from '../types';
import { ChartSurface } from './ChartSurface';
import { useStore } from '../store/useStore';

const StatCard = ({ title, value, subtext, icon: Icon, trend, color }: any) => (
  <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
    <div className="flex justify-between items-start mb-4">
      <div className={`p-3 rounded-lg ${color}`}>
        <Icon size={24} className="text-white" />
      </div>
      {trend && (
        <span className={`flex items-center text-sm font-medium ${trend === 'up' ? 'text-emerald-600' : 'text-red-600'}`}>
          {trend === 'up' ? <ArrowUpRight size={16} /> : <ArrowDownRight size={16} />}
          {trend === 'up' ? '+12.5%' : '-4.2%'}
        </span>
      )}
    </div>
    <h3 className="text-slate-500 text-sm font-medium mb-1">{title}</h3>
    <div className="text-2xl font-bold text-slate-900">{value}</div>
    <div className="text-xs text-slate-400 mt-1">{subtext}</div>
  </div>
);

// 维修问题分类颜色映射
const REPAIR_CATEGORY_COLORS: Record<string, string> = {
  'HARDWARE': '#ef4444',
  'SOFTWARE': '#3b82f6',
  'HUMAN_DAMAGE': '#f59e0b',
  'OTHER': '#6b7280',
  '硬件故障': '#ef4444',
  '软件问题': '#3b82f6',
  '人为损坏': '#f59e0b',
  '其他': '#6b7280'
};

// 维修问题分类中文映射
const REPAIR_CATEGORY_LABELS: Record<string, string> = {
  'HARDWARE': '硬件故障',
  'SOFTWARE': '软件问题',
  'HUMAN_DAMAGE': '人为损坏',
  'OTHER': '其他'
};

// 退货类型颜色映射
const RETURN_TYPE_COLORS: Record<string, string> = {
  'REFUND': '#f97316',      // 橙色 - 退款
  'REPLACEMENT': '#3b82f6', // 蓝色 - 换货补发
  '退款': '#f97316',
  '换货补发': '#3b82f6'
};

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

  if (!stats) return <div className="p-10 text-center text-slate-400">加载仪表盘数据中...</div>;

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">仪表盘</h1>
          <p className="text-slate-500">设备资产与库存状态概览。</p>
        </div>
        <button className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors">
          生成报表
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard 
          title="库存物资总量" 
          value={stats.totalInventoryCount} 
          subtext="全仓在库设备数量"
          icon={Package}
          color="bg-blue-500"
          trend="up"
        />
        <StatCard 
          title="借出设备" 
          value={stats.activeLoans} 
          subtext="当前外借中的设备"
          icon={Briefcase}
          color="bg-indigo-500"
          trend="up"
        />
        <StatCard 
          title="待处理退货" 
          value={stats.pendingReturns} 
          subtext="等待质检的 RMA 申请"
          icon={RefreshCcw}
          color="bg-purple-500"
          trend="up"
        />
        <StatCard 
          title="库存预警" 
          value={stats.lowStockItems} 
          subtext="低于安全库存的型号"
          icon={AlertTriangle}
          color="bg-amber-500"
          trend="down"
        />
      </div>

      {/* 采购/销售执行概览 - Requirements: 7.1, 7.2 */}
      {enhancedStats && enhancedStats.purchase && enhancedStats.sales && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 采购执行概览 */}
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-blue-100">
                <ShoppingCart size={20} className="text-blue-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">采购执行概览</h3>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_delivery' })}
              >
                <div className="text-2xl font-bold text-blue-600">{enhancedStats.purchase.pendingDeliveryCount}</div>
                <div className="text-xs text-slate-500 mt-1">待入库合同</div>
              </div>
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_payment' })}
              >
                <div className="text-2xl font-bold text-amber-600">
                  ¥{(enhancedStats.purchase.pendingPaymentAmount / 10000).toFixed(1)}万
                </div>
                <div className="text-xs text-slate-500 mt-1">待付款金额</div>
              </div>
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('purchase-contracts', { filter: 'pending_invoice' })}
              >
                <div className="text-2xl font-bold text-purple-600">
                  ¥{(enhancedStats.purchase.pendingInvoiceAmount / 10000).toFixed(1)}万
                </div>
                <div className="text-xs text-slate-500 mt-1">待到票金额</div>
              </div>
            </div>
          </div>

          {/* 销售执行概览 */}
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-emerald-100">
                <TrendingUp size={20} className="text-emerald-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">销售执行概览</h3>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_shipment' })}
              >
                <div className="text-2xl font-bold text-emerald-600">{enhancedStats.sales.pendingShipmentCount}</div>
                <div className="text-xs text-slate-500 mt-1">待发货合同</div>
              </div>
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_receipt' })}
              >
                <div className="text-2xl font-bold text-amber-600">
                  ¥{(enhancedStats.sales.pendingReceiptAmount / 10000).toFixed(1)}万
                </div>
                <div className="text-xs text-slate-500 mt-1">待收款金额</div>
              </div>
              <div 
                className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                onClick={() => onNavigate?.('sales-contracts', { filter: 'pending_invoice' })}
              >
                <div className="text-2xl font-bold text-purple-600">
                  ¥{(enhancedStats.sales.pendingInvoiceAmount / 10000).toFixed(1)}万
                </div>
                <div className="text-xs text-slate-500 mt-1">待开票金额</div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Main Chart */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <h3 className="text-lg font-bold text-slate-900 mb-6">近6个月库存流转</h3>
          <ChartSurface height={300}>
            {({ width, height }) => (
              <BarChart width={width} height={height} data={stats.monthlyMovement}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} dy={10} />
                <YAxis axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} />
                <Tooltip 
                  cursor={{fill: '#f1f5f9'}}
                  contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} 
                />
                <Bar dataKey="in" fill="#3b82f6" radius={[4, 4, 0, 0]} name="入库" />
                <Bar dataKey="out" fill="#94a3b8" radius={[4, 4, 0, 0]} name="出库" />
              </BarChart>
            )}
          </ChartSurface>
        </div>

        {/* Recent Activity / Secondary Viz */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <h3 className="text-lg font-bold text-slate-900 mb-6">库存货值趋势 (万元)</h3>
          <ChartSurface height={300}>
            {({ width, height }) => (
              <LineChart width={width} height={height} data={stats.monthlyMovement}>
                 <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                 <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} dy={10} />
                 <YAxis axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} />
                 <Tooltip />
                 <Line type="monotone" dataKey="in" stroke="#10b981" strokeWidth={3} dot={{r: 4}} activeDot={{r: 6}} name="货值" />
              </LineChart>
            )}
          </ChartSurface>
        </div>
      </div>

      {/* 退货和借出统计概览 - Requirements: 7.1, 7.2, 7.3 */}
      {enhancedStats && (enhancedStats.returnStats || enhancedStats.loanStats) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 退货统计 - Requirements: 7.1, 7.2 */}
          {enhancedStats.returnStats && (
            <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-2 rounded-lg bg-purple-100">
                  <RotateCcw size={20} className="text-purple-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">退货统计</h3>
              </div>
              <div className="grid grid-cols-3 gap-4 mb-4">
                <div 
                  className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                  onClick={() => onNavigate?.('returns', { filter: 'pending' })}
                >
                  <div className="text-2xl font-bold text-purple-600">{enhancedStats.returnStats.pendingCount}</div>
                  <div className="text-xs text-slate-500 mt-1">待处理退货</div>
                </div>
                {enhancedStats.returnStats.byType.map((item, index) => (
                  <div 
                    key={index}
                    className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                    onClick={() => onNavigate?.('returns', { filter: item.type.toLowerCase() })}
                  >
                    <div className="text-2xl font-bold" style={{ color: RETURN_TYPE_COLORS[item.type] || '#6b7280' }}>
                      {item.count}
                    </div>
                    <div className="text-xs text-slate-500 mt-1">{item.type_label}</div>
                  </div>
                ))}
              </div>
              {/* 退货类型分布饼图 */}
              {enhancedStats.returnStats.byType.length > 0 && (
                <ChartSurface height={180}>
                  {({ width, height }) => (
                    <PieChart width={width} height={height}>
                      <Pie
                        data={enhancedStats.returnStats.byType.map(item => ({
                          ...item,
                          name: item.type_label
                        }))}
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
                          <Cell 
                            key={`cell-${index}`} 
                            fill={RETURN_TYPE_COLORS[entry.type] || '#6b7280'} 
                          />
                        ))}
                      </Pie>
                      <Tooltip 
                        formatter={(value: number, name: string, props: any) => {
                          const item = props.payload;
                          if (item.type === 'REFUND' && item.total_amount > 0) {
                            return [`${value} 件 (¥${item.total_amount.toLocaleString()})`, '数量'];
                          }
                          return [`${value} 件`, '数量'];
                        }}
                        contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                      />
                      <Legend />
                    </PieChart>
                  )}
                </ChartSurface>
              )}
            </div>
          )}

          {/* 借出统计 - Requirements: 7.3 */}
          {enhancedStats.loanStats && (
            <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-2 rounded-lg bg-indigo-100">
                  <FileText size={20} className="text-indigo-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">借出统计</h3>
              </div>
              <div className="grid grid-cols-3 gap-4 mb-4">
                <div 
                  className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                  onClick={() => onNavigate?.('loans', { filter: 'active' })}
                >
                  <div className="text-2xl font-bold text-indigo-600">{enhancedStats.loanStats.activeCount}</div>
                  <div className="text-xs text-slate-500 mt-1">当前借出</div>
                </div>
                <div 
                  className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                  onClick={() => onNavigate?.('loans', { filter: 'overdue' })}
                >
                  <div className="text-2xl font-bold text-red-600">{enhancedStats.loanStats.overdueCount}</div>
                  <div className="text-xs text-slate-500 mt-1">逾期借出</div>
                </div>
                <div 
                  className="text-center p-3 bg-slate-50 rounded-lg cursor-pointer hover:bg-slate-100 transition-colors"
                  onClick={() => onNavigate?.('loan-contracts', { filter: 'expiring' })}
                >
                  <div className="text-2xl font-bold text-amber-600">{enhancedStats.loanStats.expiringContracts.length}</div>
                  <div className="text-xs text-slate-500 mt-1">即将到期合同</div>
                </div>
              </div>
              {/* 即将到期的出借合同列表 */}
              {enhancedStats.loanStats.expiringContracts.length > 0 && (
                <div className="mt-4">
                  <div className="text-sm font-medium text-slate-600 mb-2">即将到期的出借合同（7天内）</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200">
                          <th className="text-left py-2 px-2 font-medium text-slate-600">合同编号</th>
                          <th className="text-left py-2 px-2 font-medium text-slate-600">客户</th>
                          <th className="text-left py-2 px-2 font-medium text-slate-600">到期日</th>
                          <th className="text-left py-2 px-2 font-medium text-slate-600">剩余</th>
                        </tr>
                      </thead>
                      <tbody>
                        {enhancedStats.loanStats.expiringContracts.slice(0, 5).map((item, index) => (
                          <tr 
                            key={index} 
                            className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer"
                            onClick={() => onNavigate?.('loan-contracts', { contractId: item.contract_id })}
                          >
                            <td className="py-2 px-2 text-blue-600">{item.contract_no}</td>
                            <td className="py-2 px-2">{item.customer_name}</td>
                            <td className="py-2 px-2">{item.end_date}</td>
                            <td className="py-2 px-2">
                              <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                                item.days_remaining <= 3 
                                  ? 'bg-red-100 text-red-700' 
                                  : 'bg-amber-100 text-amber-700'
                              }`}>
                                {item.days_remaining}天
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 维保预警列表 - Requirements: 7.3, 7.5 */}
      {enhancedStats && enhancedStats.warrantyExpiring.length > 0 && (
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 rounded-lg bg-amber-100">
              <Clock size={20} className="text-amber-600" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">维保到期预警</h3>
            <span className="ml-auto text-sm text-slate-500">30天内到期</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="text-left py-2 px-3 font-medium text-slate-600">合同编号</th>
                  <th className="text-left py-2 px-3 font-medium text-slate-600">客户名称</th>
                  <th className="text-left py-2 px-3 font-medium text-slate-600">维保到期日</th>
                  <th className="text-left py-2 px-3 font-medium text-slate-600">剩余天数</th>
                  <th className="text-left py-2 px-3 font-medium text-slate-600">操作</th>
                </tr>
              </thead>
              <tbody>
                {enhancedStats.warrantyExpiring.map((item, index) => (
                  <tr key={index} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="py-2 px-3 text-blue-600">{item.contract_no}</td>
                    <td className="py-2 px-3">{item.customer_name}</td>
                    <td className="py-2 px-3">{item.warranty_end_date}</td>
                    <td className="py-2 px-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                        item.days_remaining <= 7 
                          ? 'bg-red-100 text-red-700' 
                          : item.days_remaining <= 14 
                            ? 'bg-amber-100 text-amber-700' 
                            : 'bg-yellow-100 text-yellow-700'
                      }`}>
                        {item.days_remaining}天
                      </span>
                    </td>
                    <td className="py-2 px-3">
                      <button 
                        className="text-blue-600 hover:text-blue-800 text-sm"
                        onClick={() => onNavigate?.('sales-contracts', { contractId: item.contract_id })}
                      >
                        查看详情
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 维修问题统计 - Requirements: 7.4 */}
      {enhancedStats && enhancedStats.repairStats && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 问题分类饼图 */}
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-red-100">
                <Wrench size={20} className="text-red-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">维修问题分类</h3>
            </div>
            <ChartSurface
              height={280}
              fallback={
                <div className="flex items-center justify-center h-full text-slate-400">
                  暂无维修数据
                </div>
              }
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
                        <Cell 
                          key={`cell-${index}`} 
                          fill={REPAIR_CATEGORY_COLORS[entry.category] || '#6b7280'} 
                        />
                      ))}
                    </Pie>
                    <Tooltip 
                      formatter={(value: number) => [`${value} 件`, '数量']}
                      contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                    />
                    <Legend />
                  </PieChart>
                ) : null
              }
            </ChartSurface>
          </div>

          {/* 高频故障产品柱状图 */}
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-orange-100">
                <AlertTriangle size={20} className="text-orange-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">高频故障产品 Top5</h3>
            </div>
            <ChartSurface
              height={280}
              fallback={
                <div className="flex items-center justify-center h-full text-slate-400">
                  暂无维修数据
                </div>
              }
            >
              {({ width, height }) =>
                enhancedStats.repairStats.topProducts.length > 0 ? (
                  <BarChart 
                    width={width}
                    height={height}
                    data={enhancedStats.repairStats.topProducts} 
                    layout="vertical"
                    margin={{ left: 20, right: 20 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke="#e2e8f0" />
                    <XAxis type="number" axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} />
                    <YAxis 
                      type="category" 
                      dataKey="product_name" 
                      axisLine={false} 
                      tickLine={false} 
                      tick={{fill: '#64748b', fontSize: 12}}
                      width={100}
                    />
                    <Tooltip 
                      formatter={(value: number) => [`${value} 件`, '维修次数']}
                      contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                    />
                    <Bar dataKey="count" fill="#f97316" radius={[0, 4, 4, 0]} name="维修次数" />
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
