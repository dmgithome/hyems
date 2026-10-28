import { create } from 'zustand';
import type { CurrentUser } from '../types';

export const REFRESH_DOMAINS = [
  'contracts',
  'inventory',
  'stats',
  'returns',
  'loanContracts',
  'devices',
  'stockDocuments',
  'users',
  // S5：仓库与库位、验收、调拨、领用、报废
  'warehouse',
  'stocktake',
  'confirm',
  // S6：现场运维（档案、位置、验收、计划、记录、异常、培训、核查、月报）
  'site',
] as const;

export type RefreshDomain = typeof REFRESH_DOMAINS[number];

type RefreshState = Record<RefreshDomain, number>;

/** loading：启动时检查登录状态；anonymous：未登录 */
export type AuthStatus = 'loading' | 'anonymous' | 'authenticated';

interface AppState {
  refreshVersions: RefreshState;
  triggerRefresh: (domains?: RefreshDomain | RefreshDomain[]) => void;
  authStatus: AuthStatus;
  currentUser: CurrentUser | null;
  permissions: ReadonlySet<string>;
  setCurrentUser: (user: CurrentUser | null) => void;
}

const initialRefreshState: RefreshState = REFRESH_DOMAINS.reduce((acc, domain) => {
  acc[domain] = 0;
  return acc;
}, {} as RefreshState);

export const useStore = create<AppState>((set) => ({
  refreshVersions: initialRefreshState,
  triggerRefresh: (domains = [...REFRESH_DOMAINS]) =>
    set((state) => {
      const next = { ...state.refreshVersions };
      const targetDomains = Array.isArray(domains) ? domains : [domains];
      for (const domain of targetDomains) {
        next[domain] = (next[domain] || 0) + 1;
      }
      return { refreshVersions: next };
    }),
  authStatus: 'loading',
  currentUser: null,
  permissions: new Set(),
  setCurrentUser: (user) =>
    set({
      currentUser: user,
      permissions: new Set(user?.permissions ?? []),
      authStatus: user ? 'authenticated' : 'anonymous',
    }),
}));

export const notifyRefresh = (domains?: RefreshDomain | RefreshDomain[]) => {
  useStore.getState().triggerRefresh(domains);
};

/** 当前用户是否具备权限点（仅用于界面显隐，后端仍会校验） */
export const useCan = (permission: string | string[]) =>
  useStore((state) => (Array.isArray(permission) ? permission.some((p) => state.permissions.has(p)) : state.permissions.has(permission)));

/** 是否可以查看合同金额与单价 */
export const useCanViewAmounts = () => useCan('contract.amount.view');
