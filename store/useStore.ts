import { create } from 'zustand';

interface AppState {
  refreshTrigger: number;
  triggerRefresh: () => void;
  currentUser: {
    name: string;
    role: string;
  };
}

export const useStore = create<AppState>((set) => ({
  refreshTrigger: 0,
  triggerRefresh: () => set((state) => ({ refreshTrigger: state.refreshTrigger + 1 })),
  currentUser: {
    name: 'Admin',
    role: 'Administrator'
  }
}));