import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';

// --------------------------------------------
// 功能区管理开关（电脑端）：整个页面只请求一次，各组件共用；仓储设置里切换后立即生效。
// 默认不启用（聚焦多仓管理，只显示常规仓与现场备件仓）：加载完成前按“不启用”处理，避免闪烁出系统功能区。
// --------------------------------------------

let cached: boolean | null = null;
let loading: Promise<boolean> | null = null;
const listeners = new Set<(on: boolean) => void>();

function publish(on: boolean) {
  cached = on;
  listeners.forEach((l) => l(on));
}

/** 读取开关（已读过时直接返回缓存）；读取失败（如未登录）时按不启用，下次再试 */
export function loadZoneManagement(): Promise<boolean> {
  if (cached !== null) return Promise.resolve(cached);
  loading ??= api.getZoneManagement()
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
export function setZoneManagementCache(on: boolean) {
  publish(on);
}

/** 是否启用功能区管理（不启用时默认隐藏在途、待检区、不合格区、维修区） */
export function useZoneManagement(): boolean {
  const [on, setOn] = useState<boolean>(cached ?? false);
  const userId = useStore((s) => s.currentUser?.id ?? null);
  useEffect(() => {
    listeners.add(setOn);
    if (cached === null) void loadZoneManagement().then(setOn);
    else setOn(cached);
    return () => {
      listeners.delete(setOn);
    };
  }, [userId]);
  return on;
}
