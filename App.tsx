import React, { useEffect, useState } from 'react';
import { Toaster } from 'sonner';
import { Layout, allowedTabs } from './components/Layout';
import { LoginPage, ForceChangePasswordPage } from './components/LoginPage';
import { UserAdmin } from './components/UserAdmin';
import { RoleAdmin } from './components/RoleAdmin';
import { ContractTrackingPage } from './components/flow/ContractTrackingPage';
import { FlowConfigPage } from './components/flow/FlowConfigPage';
import { WorkCalendarPage } from './components/flow/WorkCalendarPage';
import { ReminderRulesPage } from './components/notify/ReminderRulesPage';
import { api } from './services/api';
import { useStore } from './store/useStore';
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
import { WarehousePage } from './components/warehouse/WarehousePage';
import { InspectionPage } from './components/warehouse/InspectionPage';
import { TransferPage } from './components/warehouse/TransferPage';
import { MaterialIssuePage } from './components/warehouse/MaterialIssuePage';
import { ScrapPage } from './components/warehouse/ScrapPage';
import { StocktakePage } from './components/warehouse/StocktakePage';
import { MyConfirmPage } from './components/warehouse/MyConfirmPage';
import { AssetCheckPage } from './components/warehouse/AssetCheckPage';
import { WarehouseSettingsPage } from './components/warehouse/WarehouseSettingsPage';
import { SiteProfilePage } from './components/site/SiteProfilePage';
import { AcceptancePage } from './components/site/AcceptancePage';
import { MaintenancePage } from './components/site/MaintenancePage';
import { SiteIssuePage } from './components/site/SiteIssuePage';
import { RepairOutPage } from './components/site/RepairOutPage';
import { TrainingPage } from './components/site/TrainingPage';
import { SpdCheckPage } from './components/site/SpdCheckPage';
import { AssessmentPage } from './components/site/AssessmentPage';
import { MonthlyReportPage } from './components/site/MonthlyReportPage';
import { SiteSettingsPage } from './components/site/SiteSettingsPage';
import { OpeningImportPage } from './components/import/OpeningImportPage';
import { MyTodoPage } from './components/MyTodoPage';
import { useNavFocus } from './store/navFocus';
import type { TodoTarget } from './shared/domain/myTodos';

const THEME_STORAGE_KEY = 'ew-theme';
type ThemeMode = 'light' | 'dark';

const getInitialTheme = (): ThemeMode => {
  if (typeof window === 'undefined') return 'light';

  const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (storedTheme === 'light' || storedTheme === 'dark') {
    return storedTheme;
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

const App: React.FC = () => {
  // 登录后进入「我的待办」（WP6）
  const [activeTab, setActiveTab] = useState('my-todos');
  const [tabVisitSeq, setTabVisitSeq] = useState(0);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const { authStatus, currentUser, permissions, setCurrentUser } = useStore();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  // 启动时确认登录状态；未登录时 request 会把状态置为 anonymous
  useEffect(() => {
    api.getMe().then(setCurrentUser).catch(() => setCurrentUser(null));
  }, [setCurrentUser]);

  // 换了登录用户（退出后重新登录）时回到「我的待办」
  const userId = currentUser?.id ?? null;
  useEffect(() => {
    if (userId != null) setActiveTab('my-todos');
  }, [userId]);

  /** 从待办等入口跳到某页面；目标页面支持时打开对应记录（见 store/navFocus.ts） */
  const openTarget = (target: TodoTarget) => {
    useNavFocus.getState().openTarget(target);
    setActiveTab(target.tab);
  };

  // 当前页无权限时（登录后、角色调整后）显示第一个可用页面，避免先渲染无权限页面
  const tabs = allowedTabs(permissions);
  const currentTab = tabs.includes(activeTab) ? activeTab : tabs[0] ?? '';

  // 点击左侧菜单：切换页面或重复点击当前菜单时，均重置到该页面初始列表状态
  const handleTabChange = (tab: string) => {
    if (tab === currentTab) {
      setTabVisitSeq((n) => n + 1);
    } else {
      setActiveTab(tab);
    }
  };

  const toggleTheme = () => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  };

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
    switch (currentTab) {
      case 'my-todos': return <MyTodoPage onNavigate={openTarget} />;
      case 'dashboard': return <Dashboard onNavigate={handleDashboardNavigate} />;
      case 'inventory': return <InventoryTable />;
      case 'purchase-inbounds': return <PurchaseInboundList />;
      case 'sales-outbounds': return <SalesOutboundList />;
      case 'devices': return <DeviceList />;
      case 'movements': return <StockMovementList />;
      case 'warehouses': return <WarehousePage />;
      case 'inspections': return <InspectionPage />;
      case 'transfers': return <TransferPage />;
      case 'material-issues': return <MaterialIssuePage />;
      case 'scraps': return <ScrapPage />;
      case 'stocktakes': return <StocktakePage />;
      case 'my-confirms': return <MyConfirmPage onNavigate={setActiveTab} />;
      case 'asset-checks': return <AssetCheckPage />;
      case 'warehouse-settings': return <WarehouseSettingsPage />;
      // 现场运维（S6）
      case 'site-profiles': return <SiteProfilePage />;
      case 'acceptances': return <AcceptancePage />;
      case 'maintenance': return <MaintenancePage />;
      case 'site-issues': return <SiteIssuePage />;
      case 'repair-outs': return <RepairOutPage />;
      case 'trainings': return <TrainingPage />;
      case 'spd-checks': return <SpdCheckPage />;
      case 'assessment': return <AssessmentPage />;
      case 'monthly-reports': return <MonthlyReportPage />;
      case 'site-settings': return <SiteSettingsPage />;
      case 'partners': return <CompanyList />;
      case 'purchase-contracts': return <ContractList key="purchase-contracts" type="purchase" />;
      case 'sales-contracts': return <ContractList key="sales-contracts" type="sales" />;
      case 'repairs': return <RepairList />;
      case 'returns': return <ReturnList />;
      case 'loan-contracts': return <LoanContractList />;
      case 'loans': return <LoanList />;
      case 'onetime': return <OneTimePurchaseList />;
      case 'improvements': return <ImprovementList />;
      case 'products': return <ProductList />;
      case 'enums': return <EnumList />;
      case 'opening-import': return <OpeningImportPage />;
      case 'custom_fields': return <CustomFieldManager />;
      case 'users': return <UserAdmin />;
      case 'roles': return <RoleAdmin />;
      case 'contract-tracking': return <ContractTrackingPage />;
      case 'flow-config': return <FlowConfigPage />;
      case 'work-calendar': return <WorkCalendarPage />;
      case 'reminder-rules': return <ReminderRulesPage />;
      default:
        return (
          <div className="flex flex-col items-center justify-center h-96 text-slate-400">
            <h2 className="text-xl font-semibold mb-2 text-slate-600">功能建设中</h2>
            <p>"{currentTab}" 模块正在开发中...</p>
          </div>
        );
    }
  };

  if (authStatus === 'loading') {
    return <div className="flex h-screen items-center justify-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>;
  }
  if (authStatus === 'anonymous' || !currentUser) {
    return (
      <>
        <LoginPage theme={theme} onThemeToggle={toggleTheme} />
        <Toaster position="top-right" richColors theme={theme} />
      </>
    );
  }
  if (currentUser.must_change_password) {
    return <ForceChangePasswordPage theme={theme} onThemeToggle={toggleTheme} />;
  }
  if (tabs.length === 0) {
    return (
      <Layout activeTab="" onTabChange={setActiveTab} theme={theme} onThemeToggle={toggleTheme}>
        <div className="ew-empty p-10">你的账号还没有分配可用的功能，请联系系统管理员。</div>
      </Layout>
    );
  }

  return (
    <>
      <Layout activeTab={currentTab} onTabChange={handleTabChange} theme={theme} onThemeToggle={toggleTheme}>
        <React.Fragment key={`${currentTab}-${tabVisitSeq}`}>
          {renderContent()}
        </React.Fragment>
      </Layout>
      <Toaster position="top-right" richColors theme={theme} />
    </>
  );
};

export default App;
