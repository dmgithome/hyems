// --------------------------------------------
// 手机端入口：登录态、微信自动登录、路由、底部导航
// 未登录扫设备码（#/d/:sn?k=）直接打开公开简卡与报修，不要求登录
// --------------------------------------------
import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Home as HomeIcon, Bell, ScanLine, FileText, User } from 'lucide-react';
import './mobile.css';
import { http, inWechat, setDraftUser, useRoute, type Route } from './lib';
import { AppContext, ToastHost, showToast, type MeUser } from './ui';
import { LoginPage } from './pages/Login';
import { HomePage } from './pages/Home';
import { MessagesPage } from './pages/Messages';
import { ScanPage } from './pages/Scan';
import { TaskPage, ContractPage, ContractsPage, ReceiptPage, FollowupPage } from './pages/Contracts';
import { DevicePage, PublicDevicePage } from './pages/Device';
import { RepairNewPage, RepairPage } from './pages/Repair';
import { StockListPage, StockScanPage } from './pages/Stock';
import { LoanPage, ReturnReceivePage } from './pages/Loan';
import { MePage } from './pages/Me';
import { StocktakeListPage, StocktakePage } from './pages/Stocktake';
import { TransferListPage, TransferReceivePage } from './pages/Transfer';
import { IssueListPage, IssueNewPage, IssuePage } from './pages/Issue';
import { InspectionPage } from './pages/Inspection';
import { ConfirmListPage, ConfirmTaskPage } from './pages/Confirm';

const NAV = [
  { hash: '#/', label: '首页', icon: HomeIcon, match: (p: string) => p === '/' },
  { hash: '#/messages', label: '消息', icon: Bell, match: (p: string) => p.startsWith('/messages') },
  { hash: '#/scan', label: '扫一扫', icon: ScanLine, match: (p: string) => p.startsWith('/scan'), scan: true },
  { hash: '#/contracts', label: '合同', icon: FileText, match: (p: string) => p.startsWith('/contract') },
  { hash: '#/me', label: '我的', icon: User, match: (p: string) => p.startsWith('/me') },
];

function Routes({ route }: { route: Route }) {
  const [a, b, c, d] = route.parts;
  switch (a) {
    case undefined: return <HomePage />;
    case 'messages': return <MessagesPage />;
    case 'scan': return <ScanPage />;
    case 'task': return <TaskPage taskId={Number(b)} />;
    case 'contracts': return <ContractsPage stuckOnly={route.query.get('stuck') === '1'} />;
    case 'contract': return <ContractPage type={String(b).toUpperCase() as 'PURCHASE' | 'SALES'} id={Number(c)} />;
    case 'receipt': return <ReceiptPage contractId={Number(route.query.get('contract')) || null} />;
    case 'followup': return <FollowupPage type={(route.query.get('type') || '').toUpperCase() || null} contractId={Number(route.query.get('contract')) || null} />;
    case 'd': return <DevicePage sn={b} k={route.query.get('k')} />;
    case 'repair': return b === 'new' ? <RepairNewPage sn={route.query.get('sn')} /> : <RepairPage id={Number(b)} />;
    case 'stock': return c ? <StockScanPage direction={b === 'OUT' ? 'OUT' : 'IN'} contractType={c} contractId={Number(d)} /> : <StockListPage direction={b === 'OUT' ? 'OUT' : 'IN'} />;
    case 'loan': return <LoanPage sn={route.query.get('sn')} />;
    case 'return-receive': return <ReturnReceivePage id={Number(b)} sn={route.query.get('sn')} />;
    case 'me': return <MePage />;
    // 仓储作业（S5）
    case 'stocktake': return b ? <React.Fragment key={b}><StocktakePage id={Number(b)} /></React.Fragment> : <StocktakeListPage />;
    case 'transfer': {
      const tid = b === 'receive' ? c : b;
      return tid ? <React.Fragment key={tid}><TransferReceivePage id={Number(tid)} /></React.Fragment> : <TransferListPage />;
    }
    case 'issue': {
      if (b === 'new') {
        const repair = route.query.get('repair');
        return <React.Fragment key={`new-${repair ?? ''}`}><IssueNewPage repairId={Number(repair) || null} /></React.Fragment>;
      }
      return b ? <React.Fragment key={b}><IssuePage id={Number(b)} /></React.Fragment> : <IssueListPage />;
    }
    case 'inspection': return <InspectionPage />;
    case 'confirm': return b ? <React.Fragment key={b}><ConfirmTaskPage id={Number(b)} /></React.Fragment> : <ConfirmListPage />;
    default: return <HomePage />;
  }
}

function App() {
  const route = useRoute();
  const [me, setMe] = useState<MeUser | null | undefined>(undefined);
  const [unread, setUnread] = useState(0);

  const refreshMe = useCallback(async () => {
    try {
      const user = await http<MeUser>('/auth/me');
      setDraftUser(user.id);
      setMe(user);
    } catch {
      setMe(null);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
    const onUnauthorized = () => setMe(null);
    window.addEventListener('ems:unauthorized', onUnauthorized);
    return () => window.removeEventListener('ems:unauthorized', onUnauthorized);
  }, [refreshMe]);

  // 未登录且在微信内：走网页授权自动登录（已绑定直接进入；未绑定回到登录页绑定）
  useEffect(() => {
    if (me !== null || route.parts[0] === 'login' || route.parts[0] === 'd' || !inWechat()) return;
    if (sessionStorage.getItem('ems-wx-tried')) return;
    http<{ enabled: boolean }>('/wechat/status').then((s) => {
      if (!s.enabled) return;
      sessionStorage.setItem('ems-wx-tried', '1');
      window.location.href = `/api/wechat/oauth/start?next=${encodeURIComponent(window.location.hash || '#/')}`;
    }).catch(() => undefined);
  }, [me, route.parts]);

  useEffect(() => {
    if (!me) return;
    const load = () => http<any>('/notifications?unread=1&page_size=1').then((r) => setUnread(r.unread)).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 60_000);
    return () => window.clearInterval(t);
  }, [me, route.path]);

  if (me === undefined) return <div className="m-empty" style={{ paddingTop: 120 }}>加载中…</div>;

  // 医院人员扫码：未登录也能看简卡、报修
  if (!me && route.parts[0] === 'd') {
    return <div className="m-app no-nav"><PublicDevicePage sn={route.parts[1]} k={route.query.get('k')} /><ToastHost /></div>;
  }
  if (!me || me.must_change_password || route.parts[0] === 'login') {
    return (
      <div className="m-app no-nav">
        <LoginPage me={me ?? null} query={route.query} onDone={refreshMe} />
        <ToastHost />
      </div>
    );
  }

  const can = (p: string | string[]) => (Array.isArray(p) ? p.some((x) => me.permissions.includes(x)) : me.permissions.includes(p));
  return (
    <AppContext.Provider value={{ me, can, toast: showToast, refreshMe, unread, setUnread }}>
      <div className="m-app">
        <Routes route={route} />
      </div>
      <nav className="m-nav">
        {NAV.map((n) => {
          const Icon = n.icon;
          const on = n.match(route.path);
          return (
            <a key={n.hash} href={n.hash} className={`${on ? 'on' : ''} ${n.scan ? 'scan' : ''}`}>
              {n.scan ? <span className="m-scan-btn"><Icon size={24} /></span> : <Icon size={22} />}
              {n.label}
              {n.hash === '#/messages' && unread > 0 && <span className="m-badge">{unread > 99 ? '99+' : unread}</span>}
            </a>
          );
        })}
      </nav>
      <ToastHost />
    </AppContext.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

