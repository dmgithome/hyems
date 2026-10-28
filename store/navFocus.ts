import { useEffect } from 'react';
import { create } from 'zustand';
import type { TodoTarget } from '../shared/domain/myTodos';

// --------------------------------------------
// 页面定位（WP6）：从「我的待办」等入口跳到某个页面并打开 / 定位某条记录。
// 发起方调用 openTarget(target) 并切换 tab；目标页面用 useFocusTarget(tab, fn) 取出属于自己的定位（只取一次）。
// 目标页面不支持定位时只切换页面。
// --------------------------------------------

interface NavFocusState {
  focus: (TodoTarget & { seq: number }) | null;
  openTarget: (target: TodoTarget) => void;
  clear: () => void;
}

let seq = 0;

export const useNavFocus = create<NavFocusState>((set) => ({
  focus: null,
  openTarget: (target) => set({ focus: { ...target, seq: ++seq } }),
  clear: () => set({ focus: null }),
}));

/** 目标页面：挂载时或收到新的定位请求时，取出属于本页面（tab）的定位并清除 */
export function useFocusTarget(tab: string, onFocus: (target: TodoTarget) => void) {
  const focus = useNavFocus((s) => s.focus);
  useEffect(() => {
    if (!focus || focus.tab !== tab) return;
    useNavFocus.getState().clear();
    onFocus(focus);
    // 只在新的定位请求或页面切换时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq, tab]);
}
