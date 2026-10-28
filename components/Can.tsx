import React from 'react';
import { useCan } from '../store/useStore';

/** 按权限渲染：无权限时不渲染（仅界面显隐，后端仍会校验） */
export const Can: React.FC<{ perm: string | string[]; children: React.ReactNode; fallback?: React.ReactNode }> = ({ perm, children, fallback = null }) => {
  const allowed = useCan(perm);
  return <>{allowed ? children : fallback}</>;
};
