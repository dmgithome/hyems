import { create } from 'zustand';

export const REFRESH_DOMAINS = [
  'contracts',
  'inventory',
  'stats',
  'returns',
  'loanContracts',
  'devices',
  'stockDocuments',
] as const;

export type RefreshDomain = typeof REFRESH_DOMAINS[number];

type RefreshState = Record<RefreshDomain, number>;

interface AppState {
  refreshVersions: RefreshState;
  triggerRefresh: (domains?: RefreshDomain | RefreshDomain[]) => void;
  currentUser: {
    name: string;
    role: string;
  };
}

const initialRefreshState: RefreshState = REFRESH_DOMAINS.reduce((acc, domain) => {
  acc[domain] = 0;
  return acc;
}, {} as RefreshState);

export const useStore = create<AppState>((set) => ({
  refreshVersions: initialRefreshState,
  triggerRefresh: (domains = REFRESH_DOMAINS) =>
    set((state) => {
      const next = { ...state.refreshVersions };
      const targetDomains = Array.isArray(domains) ? domains : [domains];
      for (const domain of targetDomains) {
        next[domain] = (next[domain] || 0) + 1;
      }
      return { refreshVersions: next };
    }),
  currentUser: {
    name: 'Admin',
    role: 'Administrator',
  },
}));

export const notifyRefresh = (domains?: RefreshDomain | RefreshDomain[]) => {
  useStore.getState().triggerRefresh(domains);
};
