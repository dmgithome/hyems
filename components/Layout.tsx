import React, { useEffect, useMemo, useState } from 'react';
import { BellRing, CalendarDays, ChevronsUpDown, LogOut, Moon, PanelLeft, Route, Settings, ShieldCheck, Smartphone, Sun, UserCog, Workflow } from 'lucide-react';
import { ArrowLeftRight, ClipboardCheck, ClipboardList, Inbox, ListChecks, PackageMinus, ScanSearch, Settings2, Trash2, Warehouse } from 'lucide-react';
import { BadgeCheck, BarChart3, Building2, CalendarCheck, FileSearch, GraduationCap, LayoutGrid, Send, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { useBinManagement } from '../hooks/useBinManagement';
import { ProfileModal } from './ProfileModal';
import { cn } from '../lib/utils';
import { Avatar, AvatarFallback } from './ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import {
  LayoutDashboard,
  Package,
  Truck,
  ArrowDownToLine,
  ArrowUpFromLine,
  Users,
  FileText,
  Wrench,
  Monitor,
  Database,
  List,
  RefreshCcw,
  Briefcase,
  ShoppingBag,
  Lightbulb,
  Sliders,
  FileSpreadsheet,
  type LucideIcon,
} from 'lucide-react';

interface LayoutProps {
  children: React.ReactNode;
  activeTab: string;
  onTabChange: (tab: string) => void;
  theme: 'light' | 'dark';
  onThemeToggle: () => void;
}

interface NavItem {
  icon: LucideIcon;
  label: string;
  id: string;
  /** 具备其中任一权限点才显示菜单；空数组表示登录即可 */
  perm: string | string[];
  /** 按系统设置显示：设置关闭时菜单里不显示（页面仍可从待办等入口进入） */
  setting?: 'arrival_inspection';
}

interface NavSection {
  title: string;
  items: NavItem[];
}

// 菜单按业务顺序（WP6）：工作台 → 合同 → 库存 → 现场运维 → 报表 → 基础数据 → 系统设置。
// id 与权限点不变；调整分组时只改这里。
export const NAV_SECTIONS: NavSection[] = [
  {
    title: '工作台',
    items: [
      { icon: Inbox, label: '我的待办', id: 'my-todos', perm: [] },
      { icon: LayoutDashboard, label: '仪表盘', id: 'dashboard', perm: 'report.view' },
      { icon: Route, label: '合同跟踪', id: 'contract-tracking', perm: [] },
    ],
  },
  {
    title: '合同',
    items: [
      { icon: FileText, label: '采购合同', id: 'purchase-contracts', perm: 'purchase_contract.view' },
      { icon: FileText, label: '销售合同', id: 'sales-contracts', perm: 'sales_contract.view' },
      { icon: FileText, label: '出借合同', id: 'loan-contracts', perm: 'loan_contract.view' },
      { icon: ShoppingBag, label: '一次性采购', id: 'onetime', perm: 'onetime.view' },
    ],
  },
  {
    title: '库存',
    items: [
      { icon: Package, label: '库存总览', id: 'inventory', perm: 'stock.view' },
      { icon: Monitor, label: '设备台账', id: 'devices', perm: 'device.view' },
      { icon: ArrowDownToLine, label: '采购入库', id: 'purchase-inbounds', perm: 'stock.view' },
      { icon: ArrowUpFromLine, label: '销售出库', id: 'sales-outbounds', perm: 'stock.view' },
      { icon: Briefcase, label: '借出管理', id: 'loans', perm: 'loan.view' },
      { icon: RefreshCcw, label: '退货管理', id: 'returns', perm: 'return.view' },
      { icon: ClipboardCheck, label: '到货验收', id: 'inspections', perm: 'stock.inbound', setting: 'arrival_inspection' },
      { icon: ArrowLeftRight, label: '调拨', id: 'transfers', perm: ['stock.transfer', 'stock.view'] },
      { icon: PackageMinus, label: '领用', id: 'material-issues', perm: ['stock.issue', 'stock.view'] },
      { icon: Trash2, label: '报废', id: 'scraps', perm: ['stock.scrap', 'stock.view'] },
      { icon: ClipboardList, label: '盘点', id: 'stocktakes', perm: ['stock.stocktake.manage', 'stock.view'] },
      { icon: Truck, label: '库存流水', id: 'movements', perm: 'stock.view' },
    ],
  },
  {
    // 现场运维（S6）：后端仍按记录细分（执行人、实施负责人、讲师、驻场、运维负责人、部门负责人）
    title: '现场运维',
    items: [
      { icon: Building2, label: '运维档案', id: 'site-profiles', perm: ['site.view', 'site.manage'] },
      { icon: BadgeCheck, label: '安装验收', id: 'acceptances', perm: ['site.view', 'site.acceptance'] },
      { icon: CalendarCheck, label: '巡查养护', id: 'maintenance', perm: ['site.view', 'site.inspect'] },
      { icon: Wrench, label: '维修工单', id: 'repairs', perm: 'repair.view' },
      { icon: Send, label: '送修单', id: 'repair-outs', perm: 'repair.view' },
      { icon: TriangleAlert, label: '异常跟踪', id: 'site-issues', perm: ['site.view', 'site.inspect'] },
      { icon: GraduationCap, label: '培训考核', id: 'trainings', perm: ['site.view', 'site.training'] },
      { icon: FileSearch, label: 'SPD 核查', id: 'spd-checks', perm: 'site.view' },
      { icon: ScanSearch, label: '在用设备核对', id: 'asset-checks', perm: 'device.view' },
      { icon: Lightbulb, label: '产品优化建议', id: 'improvements', perm: 'improvement.view' },
    ],
  },
  {
    title: '报表',
    items: [
      { icon: LayoutGrid, label: '考核看板', id: 'assessment', perm: 'report.view' },
      { icon: BarChart3, label: '运维月报', id: 'monthly-reports', perm: 'report.view' },
    ],
  },
  {
    title: '基础数据',
    items: [
      { icon: List, label: '物料字典', id: 'products', perm: 'product.view' },
      { icon: Users, label: '合作伙伴', id: 'partners', perm: 'partner.view' },
      { icon: Warehouse, label: '仓库与库位', id: 'warehouses', perm: ['warehouse.manage', 'stock.view'] },
      { icon: FileSpreadsheet, label: '期初数据导入', id: 'opening-import', perm: 'system.data.import' },
      { icon: Database, label: '通用枚举字典', id: 'enums', perm: 'system.config.manage' },
    ],
  },
  {
    title: '系统设置',
    items: [
      { icon: UserCog, label: '用户与部门', id: 'users', perm: 'system.user.manage' },
      { icon: ShieldCheck, label: '角色与权限', id: 'roles', perm: 'system.role.manage' },
      { icon: Workflow, label: '合同流程配置', id: 'flow-config', perm: 'flow.config.manage' },
      { icon: CalendarDays, label: '工作日历', id: 'work-calendar', perm: ['system.config.manage', 'flow.config.manage'] },
      { icon: BellRing, label: '提醒规则', id: 'reminder-rules', perm: 'system.config.manage' },
      { icon: SlidersHorizontal, label: '检查项与计划规则', id: 'site-settings', perm: ['site.view', 'site.manage'] },
      { icon: Settings2, label: '仓储设置', id: 'warehouse-settings', perm: ['warehouse.manage', 'flow.config.manage'] },
      { icon: Sliders, label: '业务字段配置', id: 'custom_fields', perm: 'system.config.manage' },
    ],
  },
];

/** 不在菜单里、但可以从其他页面进入的页面（我的确认的待办已并入「我的待办」） */
const HIDDEN_ITEMS: Array<NavItem & { section: string }> = [
  { icon: ListChecks, label: '我的确认', id: 'my-confirms', perm: [], section: '工作台' },
];

const navAllowed = (item: NavItem, permissions: ReadonlySet<string>) => {
  const perms = Array.isArray(item.perm) ? item.perm : [item.perm];
  return perms.length === 0 || perms.some((p) => permissions.has(p));
};

/** 当前用户可进入的页面（菜单按权限过滤，后端仍会校验） */
export const allowedTabs = (permissions: ReadonlySet<string>): string[] =>
  [...NAV_SECTIONS.flatMap((s) => s.items), ...HIDDEN_ITEMS].filter((i) => navAllowed(i, permissions)).map((i) => i.id);

const SIDEBAR_STORAGE_KEY = 'ew-sidebar';

/** 侧边栏菜单项（portunex 样式：圆角胶囊、选中浅底加粗；收起时只显示图标并以提示显示名称） */
const SidebarItem: React.FC<{
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onClick: (tab: string) => void;
}> = ({ item, active, collapsed, onClick }) => {
  const Icon = item.icon;
  const button = (
    <button
      type="button"
      onClick={() => onClick(item.id)}
      data-active={active}
      className={cn(
        'flex h-9 w-full items-center gap-2.5 overflow-hidden rounded-full px-3 text-left text-sm text-sidebar-foreground/80 outline-none transition-colors',
        'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
        'data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground',
        collapsed && 'mx-auto size-9 justify-center px-0',
      )}
    >
      <Icon className="size-4 shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </button>
  );
  if (!collapsed) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
};

const initials = (name: string | undefined | null) => (name ? name.trim().slice(-2) : '用户');

export const Layout: React.FC<LayoutProps> = ({ children, activeTab, onTabChange, theme, onThemeToggle }) => {
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'collapsed');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const { currentUser, permissions, setCurrentUser } = useStore();

  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded');
  }, [collapsed]);

  // 切换页面后让当前菜单项保持在可见范围内
  useEffect(() => {
    document.querySelector('aside nav [data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeTab, collapsed]);

  // 按系统设置显示的菜单（到货验收默认关闭）；读不到时按关闭处理
  const [settings, setSettings] = useState<Record<NonNullable<NavItem['setting']>, boolean>>({ arrival_inspection: false });
  const warehouseVersion = useStore((s) => s.refreshVersions.warehouse);
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    api.getArrivalInspectionSetting()
      .then((r) => { if (!cancelled) setSettings((prev) => ({ ...prev, arrival_inspection: Boolean(r.enabled) })); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [currentUser?.id, warehouseVersion]);

  // 未启用库位管理（默认）时“仓库与库位”只叫“仓库”
  const binsOn = useBinManagement();
  const labelOf = (item: NavItem) => (item.id === 'warehouses' && !binsOn ? '仓库' : item.label);

  const sidebarSections = useMemo(
    () => NAV_SECTIONS
      .map((section) => ({ ...section, items: section.items.filter((item) => navAllowed(item, permissions) && (!item.setting || settings[item.setting])).map((item) => ({ ...item, label: labelOf(item) })) }))
      .filter((section) => section.items.length > 0),
    [permissions, settings, binsOn]
  );

  const current = useMemo(() => {
    for (const section of NAV_SECTIONS) {
      const item = section.items.find((i) => i.id === activeTab);
      if (item) return { section: section.title, label: labelOf(item) };
    }
    const hidden = HIDDEN_ITEMS.find((i) => i.id === activeTab);
    return hidden ? { section: hidden.section, label: hidden.label } : null;
  }, [activeTab, binsOn]);

  const logout = async () => {
    await api.logout().catch(() => undefined);
    setCurrentUser(null);
  };

  const handleTabChange = (tab: string) => {
    onTabChange(tab);
    setMobileOpen(false);
  };

  const toggleSidebar = () => {
    if (window.innerWidth < 1024) setMobileOpen((v) => !v);
    else setCollapsed((v) => !v);
  };

  const subtitle = currentUser?.acting_delegation
    ? `代理中：${currentUser.acting_delegation.delegate_name}`
    : [currentUser?.department_name, currentUser?.title].filter(Boolean).join(' · ');
  // 移动端抽屉始终展开显示
  const narrow = collapsed && !mobileOpen;

  const sidebar = (
    <aside
      className={cn(
        'fixed inset-y-0 left-0 z-40 flex flex-col bg-sidebar text-sidebar-foreground transition-[width,transform] duration-200 ease-linear lg:static lg:z-auto lg:translate-x-0',
        mobileOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full',
        narrow ? 'w-16' : 'w-64',
      )}
    >
      <div className={cn('flex h-16 shrink-0 items-center gap-3 border-b border-sidebar-border/60', narrow ? 'justify-center px-2' : 'px-4')}>
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">E</div>
        {!narrow && (
          <div className="min-w-0 leading-tight">
            <div className="truncate text-base font-semibold">EquipFlow</div>
            <div className="truncate text-xs text-muted-foreground">智能设备管理</div>
          </div>
        )}
      </div>

      <nav className={cn('flex-1 overflow-y-auto overflow-x-hidden py-3', narrow ? 'px-2' : 'px-3')}>
        {sidebarSections.map((section, index) => (
          <div key={section.title} className={cn(index > 0 && 'mt-4')}>
            {narrow
              ? index > 0 && <div className="mx-auto mb-3 h-px w-6 bg-sidebar-border" />
              : <div className="px-3 pb-1.5 text-xs font-medium text-muted-foreground">{section.title}</div>}
            <div className="flex flex-col gap-0.5">
              {section.items.map((item) => (
                <SidebarItem key={item.id} item={item} active={activeTab === item.id} collapsed={narrow} onClick={handleTabChange} />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className={cn('shrink-0 border-t border-sidebar-border/60', narrow ? 'p-2' : 'p-3')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex w-full items-center gap-2.5 rounded-xl p-2 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent',
                narrow && 'justify-center p-1',
              )}
            >
              <Avatar className="size-8 rounded-full">
                <AvatarFallback className="rounded-full bg-sidebar-accent text-xs font-medium">{initials(currentUser?.display_name)}</AvatarFallback>
              </Avatar>
              {!narrow && (
                <>
                  <div className="grid min-w-0 flex-1 text-sm leading-tight">
                    <span className="truncate font-semibold">{currentUser?.display_name ?? ''}</span>
                    <span className={cn('truncate text-xs', currentUser?.acting_delegation ? 'text-[var(--warning)]' : 'text-muted-foreground')}>{subtitle || '—'}</span>
                  </div>
                  <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side={narrow ? 'right' : 'top'} align="end" className="min-w-56 rounded-lg">
            <DropdownMenuLabel className="font-normal">
              <div className="text-sm font-medium">{currentUser?.display_name}</div>
              <div className="text-xs text-muted-foreground">{currentUser?.mobile}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setProfileOpen(true)}>
              <Settings className="size-4" /> 个人设置
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a href="/mobile.html" target="_blank" rel="noreferrer">
                <Smartphone className="size-4" /> 打开手机端
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onThemeToggle}>
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />} {theme === 'dark' ? '浅色模式' : '深色模式'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={logout}>
              <LogOut className="size-4" /> 退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  );

  return (
    <TooltipProvider delayDuration={0}>
      <div className="relative flex h-screen overflow-hidden bg-sidebar">
        <div
          className={cn('fixed inset-0 z-30 bg-black/50 transition-opacity duration-200 lg:hidden', mobileOpen ? 'opacity-100' : 'pointer-events-none opacity-0')}
          onClick={() => setMobileOpen(false)}
        />
        {sidebar}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden border-(--main-layout-border) bg-background lg:my-3 lg:mr-3 lg:rounded-3xl lg:border">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/60 px-4">
            <button
              type="button"
              onClick={toggleSidebar}
              className="inline-flex size-8 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              aria-label="切换侧边栏"
            >
              <PanelLeft className="size-4" />
            </button>
            <div className="mx-1 h-4 w-px bg-border" />
            {current ? (
              <div className="flex min-w-0 items-center gap-1.5 text-sm">
                <span className="hidden text-muted-foreground sm:inline">{current.section}</span>
                <span className="hidden text-muted-foreground sm:inline">/</span>
                <span className="truncate font-medium text-foreground">{current.label}</span>
              </div>
            ) : <span className="text-sm text-muted-foreground">EquipFlow</span>}
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={onThemeToggle}
                className="inline-flex size-8 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                aria-label={theme === 'dark' ? '切换浅色' : '切换深色'}
                title={theme === 'dark' ? '切换浅色' : '切换深色'}
              >
                {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
            </div>
          </header>

          <ProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} />
          <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
            <div className="mx-auto h-full max-w-[1600px]">
              {children}
            </div>
          </main>
        </div>
      </div>
    </TooltipProvider>
  );
};
