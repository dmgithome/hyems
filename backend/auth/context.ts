// --------------------------------------------
// 请求上下文：当前登录用户（AsyncLocalStorage）
// 业务代码通过 actorName() / actorId() 取操作人，不再读请求体里的 operator。
// --------------------------------------------
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ScopeRule } from '../../shared/domain/org';

export interface AuthUser {
  /** 0 表示 EMS_AUTH_MODE=off 下的内置测试用户 */
  id: number;
  display_name: string;
  mobile: string;
  department_id: number | null;
  department_name: string | null;
  title: string | null;
  manager_id: number | null;
  roles: string[];
  permissions: Set<string>;
  scopes: ScopeRule[];
  must_change_password: boolean;
  /** 当前会话（off 模式为空） */
  session_token_hash: string | null;
  client: 'PC' | 'MOBILE';
}

export interface RequestContext {
  user: AuthUser;
  /** 本请求的数据范围判定器（middleware 创建，类型见 service.ts 的 RequestScope） */
  scope?: unknown;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithContext = <T>(context: RequestContext, fn: () => T): T => storage.run(context, fn);

export const currentContext = (): RequestContext | null => storage.getStore() ?? null;

export const currentUser = (): AuthUser | null => storage.getStore()?.user ?? null;

/** 写入 operator 列的显示名；无请求上下文时（启动种子、定时任务）为“系统” */
export const actorName = (): string => currentUser()?.display_name ?? '系统';

/** 写入 operator_id 列；内置测试用户与系统任务为 null */
export const actorId = (): number | null => {
  const user = currentUser();
  return user && user.id > 0 ? user.id : null;
};

export const actorCan = (permission: string): boolean => currentUser()?.permissions.has(permission) ?? false;
