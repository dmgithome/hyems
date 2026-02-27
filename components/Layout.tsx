


import React, { useState } from 'react';
import { 
  LayoutDashboard, 
  Package, 
  Truck, 
  ArrowDownToLine,
  ArrowUpFromLine,
  Users, 
	  FileText, 
	  Menu, 
	  Bell,
	  Search,
  Wrench,
  Monitor,
  Database,
  List,
  RefreshCcw, // For Returns
  Briefcase,  // For Loans
  ShoppingBag, // For OneTime
  Lightbulb,    // For Improvements
  Sliders
} from 'lucide-react';

interface LayoutProps {
  children: React.ReactNode;
  activeTab: string;
  onTabChange: (tab: string) => void;
}

const SidebarItem = ({ icon: Icon, label, id, active, onClick }: any) => (
  <button
    onClick={() => onClick(id)}
    className={`w-full flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors duration-200
      ${active 
        ? 'bg-blue-50 text-blue-700 border-r-4 border-blue-600' 
        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
      }`}
  >
    <Icon size={18} />
    {label}
  </button>
);

export const Layout: React.FC<LayoutProps> = ({ children, activeTab, onTabChange }) => {
  const [sidebarOpen, setSidebarOpen] = useState(true);

  return (
    <div className="flex h-screen bg-slate-100 overflow-hidden">
      {/* Sidebar */}
      <aside 
        className={`${sidebarOpen ? 'w-64' : 'w-20'} bg-white border-r border-slate-200 flex flex-col transition-all duration-300 z-20`}
      >
        <div className="h-16 flex items-center px-6 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white font-bold">
              E
            </div>
            {sidebarOpen && <span className="font-bold text-lg text-slate-800">EquipFlow</span>}
          </div>
        </div>

        <nav className="flex-1 py-6 overflow-y-auto custom-scrollbar">
          <div className="px-4 mb-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
            {sidebarOpen ? '核心业务' : '...'}
          </div>
          <SidebarItem icon={LayoutDashboard} label="仪表盘" id="dashboard" active={activeTab === 'dashboard'} onClick={onTabChange} />
          <SidebarItem icon={Package} label="库存总览" id="inventory" active={activeTab === 'inventory'} onClick={onTabChange} />
          <SidebarItem icon={ArrowDownToLine} label="采购入库" id="purchase-inbounds" active={activeTab === 'purchase-inbounds'} onClick={onTabChange} />
          <SidebarItem icon={ArrowUpFromLine} label="销售出库" id="sales-outbounds" active={activeTab === 'sales-outbounds'} onClick={onTabChange} />
          <SidebarItem icon={Monitor} label="设备台账" id="devices" active={activeTab === 'devices'} onClick={onTabChange} />
          <SidebarItem icon={Truck} label="库存流水" id="movements" active={activeTab === 'movements'} onClick={onTabChange} />
          
          <div className="mt-6 px-4 mb-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
             {sidebarOpen ? '商务管理' : '...'}
          </div>
		  <SidebarItem icon={FileText} label="采购合同" id="purchase-contracts" active={activeTab === 'purchase-contracts'} onClick={onTabChange} />
		  <SidebarItem icon={FileText} label="销售合同" id="sales-contracts" active={activeTab === 'sales-contracts'} onClick={onTabChange} />
          <SidebarItem icon={Users} label="合作伙伴" id="partners" active={activeTab === 'partners'} onClick={onTabChange} />
          <SidebarItem icon={ShoppingBag} label="一次性采购" id="onetime" active={activeTab === 'onetime'} onClick={onTabChange} />
          
          <div className="mt-6 px-4 mb-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
             {sidebarOpen ? '售后与服务' : '...'}
          </div>
          <SidebarItem icon={Wrench} label="维修工单" id="repairs" active={activeTab === 'repairs'} onClick={onTabChange} />
          <SidebarItem icon={RefreshCcw} label="退货管理 (RMA)" id="returns" active={activeTab === 'returns'} onClick={onTabChange} />
          <SidebarItem icon={FileText} label="出借合同" id="loan-contracts" active={activeTab === 'loan-contracts'} onClick={onTabChange} />
          <SidebarItem icon={Briefcase} label="借出管理 (Loan)" id="loans" active={activeTab === 'loans'} onClick={onTabChange} />
          <SidebarItem icon={Lightbulb} label="产品优化建议" id="improvements" active={activeTab === 'improvements'} onClick={onTabChange} />

          <div className="mt-6 px-4 mb-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
             {sidebarOpen ? '基础数据' : '...'}
          </div>
          <SidebarItem icon={List} label="物料字典" id="products" active={activeTab === 'products'} onClick={onTabChange} />
          <SidebarItem icon={Database} label="通用枚举字典" id="enums" active={activeTab === 'enums'} onClick={onTabChange} />
        </nav>

	        <div className="p-4 border-t border-slate-100">
	          <SidebarItem icon={Sliders} label="业务字段配置" id="custom_fields" active={activeTab === 'custom_fields'} onClick={onTabChange} />
	        </div>
	      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/* Header */}
        <header className="h-16 bg-white border-b border-slate-200 flex items-center justify-between px-6 z-10">
          <button 
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-2 rounded-md hover:bg-slate-100 text-slate-500"
          >
            <Menu size={20} />
          </button>

          <div className="flex items-center gap-6">
            <div className="relative hidden md:block">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input 
                type="text" 
                placeholder="搜索全局信息..." 
                className="pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 w-64"
              />
            </div>
            
            <button className="relative p-2 rounded-full hover:bg-slate-100 text-slate-500">
              <Bell size={20} />
              <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-red-500 rounded-full border border-white"></span>
            </button>
            
            <div className="flex items-center gap-3 pl-6 border-l border-slate-200">
              <div className="text-right hidden sm:block">
                <div className="text-sm font-medium text-slate-800">管理员</div>
                <div className="text-xs text-slate-500">系统管理组</div>
              </div>
              <div className="w-9 h-9 bg-slate-200 rounded-full flex items-center justify-center text-slate-600">
                <Users size={18} />
              </div>
            </div>
          </div>
        </header>

        {/* Content Area */}
        <main className="flex-1 overflow-y-auto p-6 bg-slate-100">
          <div className="max-w-7xl mx-auto h-full">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};
