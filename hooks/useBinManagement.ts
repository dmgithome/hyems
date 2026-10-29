import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';

// --------------------------------------------
// 库位管理开关（电脑端）：整个页面只请求一次，各组件共用；仓储设置里切换后立即生效。
// 默认不启用（库存只分仓库）：加载完成前按“不启用”处理，不会先闪出库位选择再消失。
// --------------------------------------------

let cached: boolean | null = null;
let loading: Promise<boolean> | null = null;
const listeners = new Set<(on: boolean) => void>();

function publish(on: boolean) {
  cached = on;
  listeners.forEach((l) => l(on));
}

/** 读取开关（已读过时直接返回缓存）；读取失败（如未登录）时按不启用，下次再试 */
export function loadBinManagement(): Promise<boolean> {
  if (cached !== null) return Promise.resolve(cached);
  loading ??= api.getBinManagement()
    .then((r) => {
      publish(Boolean(r.enabled));
      return Boolean(r.enabled);
    })
    .catch(() => false)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** 仓储设置切换后调用：所有用到开关的组件立即刷新 */
export function setBinManagementCache(on: boolean) {
  publish(on);
}

/** 是否启用库位管理（不启用时隐藏全部库位选择、库位列与移库） */
export function useBinManagement(): boolean {
  const [on, setOn] = useState<boolean>(cached ?? false);
  const userId = useStore((s) => s.currentUser?.id ?? null);
  useEffect(() => {
    listeners.add(setOn);
    if (cached === null) void loadBinManagement().then(setOn);
    else setOn(cached);
    return () => {
      listeners.delete(setOn);
    };
  }, [userId]);
  return on;
}
