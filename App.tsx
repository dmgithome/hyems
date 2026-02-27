import React, { useState } from 'react';
import { Toaster } from 'sonner';
import { Layout } from './components/Layout';
import { Dashboard } from './components/Dashboard';
import { InventoryTable } from './components/InventoryTable';
import { DeviceList } from './components/DeviceList';
import { StockMovementList } from './components/StockMovementList';
import { CompanyList } from './components/CompanyList';
import { ContractList } from './components/ContractList';
import { RepairList } from './components/RepairList';
import { ReturnList } from './components/ReturnList';
import { LoanList } from './components/LoanList';
import { LoanContractList } from './components/LoanContractList';
import { ProductList } from './components/ProductList';
import { EnumList } from './components/EnumList';
import { OneTimePurchaseList } from './components/OneTimePurchaseList';
import { ImprovementList } from './components/ImprovementList';
import { CustomFieldManager } from './components/CustomFieldManager';
import { PurchaseInboundList } from './components/PurchaseInboundList';
import { SalesOutboundList } from './components/SalesOutboundList';

const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState('dashboard');

  // 处理 Dashboard 导航
  const handleDashboardNavigate = (tab: string, params?: any) => {
    // 根据目标 tab 切换视图
    if (tab === 'purchase-contracts' || tab === 'sales-contracts') {
      setActiveTab(tab);
      // 可以通过 URL 参数或状态管理传递筛选条件
      // 这里简化处理，直接切换到对应合同页面
    } else {
      setActiveTab(tab);
    }
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard': return <Dashboard onNavigate={handleDashboardNavigate} />;
      case 'inventory': return <InventoryTable />;
      case 'purchase-inbounds': return <PurchaseInboundList />;
      case 'sales-outbounds': return <SalesOutboundList />;
      case 'devices': return <DeviceList />;
      case 'movements': return <StockMovementList />;
      case 'partners': return <CompanyList />;
      case 'purchase-contracts': return <ContractList type="purchase" />;
      case 'sales-contracts': return <ContractList type="sales" />;
      case 'repairs': return <RepairList />;
      case 'returns': return <ReturnList />;
      case 'loan-contracts': return <LoanContractList />;
      case 'loans': return <LoanList />;
      case 'onetime': return <OneTimePurchaseList />;
      case 'improvements': return <ImprovementList />;
      case 'products': return <ProductList />;
      case 'enums': return <EnumList />;
      case 'custom_fields': return <CustomFieldManager />;
      default:
        return (
          <div className="flex flex-col items-center justify-center h-96 text-slate-400">
            <h2 className="text-xl font-semibold mb-2 text-slate-600">功能建设中</h2>
            <p>"{activeTab}" 模块正在开发中...</p>
          </div>
        );
    }
  };

  return (
    <>
      <Layout activeTab={activeTab} onTabChange={setActiveTab}>
        {renderContent()}
      </Layout>
      <Toaster position="top-right" richColors />
    </>
  );
};

export default App;
