import React, { useMemo, useState } from 'react';
import { BellRing, CalendarDays, LogOut, Route, Settings, ShieldCheck, Smartphone, UserCog, Workflow } from 'lucide-react';
import { ArrowLeftRight, ClipboardCheck, ClipboardList, ListChecks, PackageMinus, ScanSearch, Settings2, Trash2, Warehouse } from 'lucide-react';
import { BadgeCheck, BarChart3, Building2, CalendarCheck, FileSearch, GraduationCap, LayoutGrid, Send, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { ProfileModal } from './ProfileModal';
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
  RefreshCcw,
  Briefcase,
  ShoppingBag,
  Lightbulb,
  Sliders,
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
}

interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    title: '核心业务',
    items: [
      { icon: LayoutDashboard, label: '仪表盘', id: 'dashboard', perm: 'report.view' },
      { icon: Package, label: '库存总览', id: 'inventory', perm: 'stock.view' },
      { icon: ArrowDownToLine, label: '采购入库', id: 'purchase-inbounds', perm: 'stock.view' },
      { icon: ArrowUpFromLine, label: '销售出库', id: 'sales-outbounds', perm: 'stock.view' },
      { icon: Monitor, label: '设备台账', id: 'devices', perm: 'device.view' },
      { icon: Truck, label: '库存流水', id: 'movements', perm: 'stock.view' },
    ],
  },
  {
    title: '仓储作业',
    items: [
      { icon: Warehouse, label: '仓库与库位', id: 'warehouses', perm: ['warehouse.manage', 'stock.view'] },
      { icon: ClipboardCheck, label: '到货验收', id: 'inspections', perm: 'stock.inbound' },
      { icon: ArrowLeftRight, label: '调拨', id: 'transfers', perm: ['stock.transfer', 'stock.view'] },
      { icon: PackageMinus, label: '领用', id: 'material-issues', perm: ['stock.issue', 'stock.view'] },
      { icon: Trash2, label: '报废', id: 'scraps', perm: ['stock.scrap', 'stock.view'] },
      { icon: ClipboardList, label: '盘点', id: 'stocktakes', perm: ['stock.stocktake.manage', 'stock.view'] },
      { icon: ListChecks, label: '我的确认', id: 'my-confirms', perm: [] },
      { icon: ScanSearch, label: '在用设备核对', id: 'asset-checks', perm: 'device.view' },
      { icon: Settings2, label: '仓储设置', id: 'warehouse-settings', perm: ['warehouse.manage', 'flow.config.manage'] },
    ],
  },
  {
    title: '商务管理',
    items: [
      { icon: Route, label: '合同跟踪', id: 'contract-tracking', perm: [] },
      { icon: FileText, label: '采购合同', id: 'purchase-contracts', perm: 'purchase_contract.view' },
      { icon: FileText, label: '销售合同', id: 'sales-contracts', perm: 'sales_contract.view' },
      { icon: Users, label: '合作伙伴', id: 'partners', perm: 'partner.view' },
      { icon: ShoppingBag, label: '一次性采购', id: 'onetime', perm: 'onetime.view' },
    ],
  },
  {
    title: '售后与服务',
    items: [
      { icon: Wrench, label: '维修工单', id: 'repairs', perm: 'repair.view' },
      { icon: RefreshCcw, label: '退货管理 (RMA)', id: 'returns', perm: 'return.view' },
      { icon: FileText, label: '出借合同', id: 'loan-contracts', perm: 'loan_contract.view' },
      { icon: Briefcase, label: '借出管理 (Loan)', id: 'loans', perm: 'loan.view' },
      { icon: Lightbulb, label: '产品优化建议', id: 'improvements', perm: 'improvement.view' },
    ],
  },
  {
    // 现场运维（S6）：后端仍按记录细分（执行人、实施负责人、讲师、驻场、运维负责人、部门负责人）
    title: '现场运维',
    items: [
      { icon: Building2, label: '运维档案', id: 'site-profiles', perm: ['site.view', 'site.manage'] },
      { icon: BadgeCheck, label: '安装验收', id: 'acceptances', perm: ['site.view', 'site.acceptance'] },
      { icon: CalendarCheck, label: '巡查养护', id: 'maintenance', perm: ['site.view', 'site.inspect'] },
      { icon: TriangleAlert, label: '异常跟踪', id: 'site-issues', perm: ['site.view', 'site.inspect'] },
      { icon: Send, label: '送修单', id: 'repair-outs', perm: 'repair.view' },
      { icon: GraduationCap, label: '培训考核', id: 'trainings', perm: ['site.view', 'site.training'] },
      { icon: FileSearch, label: 'SPD 核查', id: 'spd-checks', perm: 'site.view' },
      { icon: LayoutGrid, label: '考核看板', id: 'assessment', perm: 'report.view' },
      { icon: BarChart3, label: '运维月报', id: 'monthly-reports', perm: 'report.view' },
      { icon: SlidersHorizontal, label: '检查项与计划规则', id: 'site-settings', perm: ['site.view', 'site.manage'] },
    ],
  },
  {
    title: '基础数据',
    items: [
      { icon: List, label: '物料字典', id: 'products', perm: 'product.view' },
      { icon: Database, label: '通用枚举字典', id: 'enums', perm: 'system.config.manage' },
    ],
  },
  {
    title: '系统管理',
    items: [
      { icon: UserCog, label: '用户与部门', id: 'users', perm: 'system.user.manage' },
      { icon: ShieldCheck, label: '角色与权限', id: 'roles', perm: 'system.role.manage' },
      { icon: Workflow, label: '合同流程配置', id: 'flow-config', perm: 'flow.config.manage' },
      { icon: CalendarDays, label: '工作日历', id: 'work-calendar', perm: ['system.config.manage', 'flow.config.manage'] },
      { icon: BellRing, label: '提醒规则', id: 'reminder-rules', perm: 'system.config.manage' },
    ],
  },
];

const CUSTOM_FIELDS_ITEM: NavItem = { icon: Sliders, label: '业务字段配置', id: 'custom_fields', perm: 'system.config.manage' };

const navAllowed = (item: NavItem, permissions: ReadonlySet<string>) => {
  const perms = Array.isArray(item.perm) ? item.perm : [item.perm];
  return perms.length === 0 || perms.some((p) => permissions.has(p));
};

/** 当前用户可进入的页面（菜单按权限过滤，后端仍会校验） */
export const allowedTabs = (permissions: ReadonlySet<string>): string[] =>
  [...NAV_SECTIONS.flatMap((s) => s.items), CUSTOM_FIELDS_ITEM].filter((i) => navAllowed(i, permissions)).map((i) => i.id);

const SidebarItem: React.FC<{
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onClick: (tab: string) => void;
}> = ({ item, active, collapsed, onClick }) => {
  const Icon = item.icon;

  return (
    <button
      type="button"
      onClick={() => onClick(item.id)}
      title={collapsed ? item.label : undefined}
      className="group flex w-full items-center gap-3 rounded-[1rem] px-3 py-3 text-sm font-medium transition-all duration-200"
      style={active
        ? {
            background: 'var(--ew-primary-tint)',
            color: 'var(--ew-primary)',
            boxShadow: 'inset 4px 0 0 color-mix(in srgb, var(--ew-primary) 75%, transparent)',
          }
        : {
            color: 'var(--ew-text-secondary)',
          }}
      onMouseEnter={(event) => {
        if (!active) {
          event.currentTarget.style.background = 'color-mix(in srgb, var(--ew-surface-low) 88%, transparent)';
          event.currentTarget.style.color = 'var(--ew-text-primary)';
        }
      }}
      onMouseLeave={(event) => {
        if (!active) {
          event.currentTarget.style.background = 'transparent';
          event.currentTarget.style.color = 'var(--ew-text-secondary)';
        }
      }}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-full" style={{ background: active ? 'color-mix(in srgb, var(--ew-primary) 14%, transparent)' : 'transparent' }}>
        <Icon size={18} />
      </span>
      {!collapsed && <span className="truncate">{item.label}</span>}
    </button>
  );
};

export const Layout: React.FC<LayoutProps> = ({ children, activeTab, onTabChange, theme, onThemeToggle }) => {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const { currentUser, permissions, setCurrentUser } = useStore();

  const sidebarSections = useMemo(
    () => NAV_SECTIONS
      .map((section) => ({ ...section, items: section.items.filter((item) => navAllowed(item, permissions)) }))
      .filter((section) => section.items.length > 0),
    [permissions]
  );

  const logout = async () => {
    setMenuOpen(false);
    await api.logout().catch(() => undefined);
    setCurrentUser(null);
  };

  const handleTabChange = (tab: string) => {
    onTabChange(tab);
    if (window.innerWidth < 992) {
      setSidebarOpen(false);
    }
  };

  return (
    <div className="relative flex h-screen overflow-hidden" style={{ background: 'var(--ew-surface-low)' }}>
      <div
        className={`fixed inset-0 z-30 bg-black/35 backdrop-blur-[2px] transition-opacity duration-200 lg:hidden ${sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onClick={() => setSidebarOpen(false)}
      />

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r transition-all duration-300 lg:static lg:z-20 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'} ${sidebarOpen ? 'w-72' : 'lg:w-[72px]'}`}
        style={{
          background: 'color-mix(in srgb, var(--ew-surface) 82%, transparent)',
          borderColor: 'var(--ew-outline-soft)',
          backdropFilter: 'blur(20px)',
          boxShadow: 'var(--ew-shadow-md)',
        }}
      >
        <div className="flex h-16 items-center justify-between border-b px-5" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <div className="flex items-center gap-3 overflow-hidden">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-[1rem] font-bold"
              style={{
                background: 'linear-gradient(135deg, var(--ew-primary) 0%, var(--ew-primary-container) 100%)',
                color: 'var(--ew-on-primary)',
                boxShadow: 'var(--ew-shadow-sm)',
              }}
            >
              E
            </div>
            {sidebarOpen && (
              <div className="min-w-0">
                <div className="truncate text-base font-semibold" style={{ color: 'var(--ew-text-primary)' }}>EquipFlow</div>
                <div className="ew-kicker">ethereal workspace</div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setSidebarOpen((current) => !current)}
            className="hidden rounded-full p-2 transition-transform duration-200 hover:-translate-y-[1px] lg:inline-flex"
            style={{ color: 'var(--ew-text-secondary)' }}
            aria-label="切换侧边栏"
          >
            <Menu size={18} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-5">
          {sidebarSections.map((section) => (
            <div key={section.title} className="mb-6">
              <div className="px-3 pb-2">
                <div className="ew-kicker">{sidebarOpen ? section.title : '...'}</div>
              </div>
              <div className="space-y-1.5">
                {section.items.map((item) => (
                  <SidebarItem
                    key={item.id}
                    item={item}
                    active={activeTab === item.id}
                    collapsed={!sidebarOpen}
                    onClick={handleTabChange}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>

        {navAllowed(CUSTOM_FIELDS_ITEM, permissions) && (
          <div className="border-t p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            <SidebarItem
              item={CUSTOM_FIELDS_ITEM}
              active={activeTab === 'custom_fields'}
              collapsed={!sidebarOpen}
              onClick={handleTabChange}
            />
          </div>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden lg:pl-0">
        <header
          className="sticky top-0 z-10 flex h-16 items-center justify-between border-b px-4 sm:px-6"
          style={{
            background: 'color-mix(in srgb, var(--ew-surface) 80%, transparent)',
            borderColor: 'var(--ew-outline-soft)',
            backdropFilter: 'blur(18px)',
          }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen((current) => !current)}
              className="inline-flex rounded-full p-2 transition-transform duration-200 hover:-translate-y-[1px] lg:hidden"
              style={{ color: 'var(--ew-text-secondary)' }}
              aria-label="打开侧边栏"
            >
              <Menu size={20} />
            </button>
            <div className="hidden md:block">
              <div className="relative w-72 max-w-[40vw]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ew-text-muted)' }} />
                <input type="text" placeholder="搜索全局信息..." className="ew-input pl-10" />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:gap-4">
            <button type="button" onClick={onThemeToggle} className="ew-btn-outline px-4 py-2">
              {theme === 'dark' ? '切换浅色' : '切换深色'}
            </button>

            <button
              type="button"
              className="relative inline-flex rounded-full p-2 transition-transform duration-200 hover:-translate-y-[1px]"
              style={{ color: 'var(--ew-text-secondary)' }}
              aria-label="通知"
            >
              <Bell size={20} />
              <span
                className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full"
                style={{ background: 'var(--ew-error)', boxShadow: '0 0 0 2px var(--ew-surface)' }}
              />
            </button>

            <div className="relative border-l pl-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
              <button type="button" className="flex items-center gap-3" onClick={() => setMenuOpen((v) => !v)}>
                <div className="hidden text-right sm:block">
                  <div className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>{currentUser?.display_name ?? ''}</div>
                  <div className="text-xs" style={{ color: currentUser?.acting_delegation ? 'var(--ew-tertiary)' : 'var(--ew-text-muted)' }}>
                    {currentUser?.acting_delegation
                      ? `代理中：${currentUser.acting_delegation.delegate_name}`
                      : [currentUser?.department_name, currentUser?.title].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className="flex h-10 w-10 items-center justify-center rounded-full" style={{ background: 'var(--ew-surface-highest)', color: 'var(--ew-text-secondary)' }}>
                  <Users size={18} />
                </div>
              </button>
              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                  <div
                    className="absolute right-0 top-12 z-50 w-48 overflow-hidden rounded-xl border py-1 text-sm"
                    style={{ background: 'var(--ew-surface)', borderColor: 'var(--ew-outline-soft)', boxShadow: 'var(--ew-shadow-md)' }}
                  >
                    <button type="button" className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-[var(--ew-surface-low)]" onClick={() => { setMenuOpen(false); setProfileOpen(true); }}>
                      <Settings size={15} /> 个人设置
                    </button>
                    <a href="/mobile.html" target="_blank" rel="noreferrer" className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-[var(--ew-surface-low)]" onClick={() => setMenuOpen(false)}>
                      <Smartphone size={15} /> 打开手机端
                    </a>
                    <button type="button" className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-[var(--ew-surface-low)]" style={{ color: 'var(--ew-error)' }} onClick={logout}>
                      <LogOut size={15} /> 退出登录
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <ProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} />
        <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6" style={{ background: 'var(--ew-surface-low)' }}>
          <div className="mx-auto h-full max-w-[1600px]">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};
