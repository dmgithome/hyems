// --------------------------------------------
// 用户体系入口：server.ts 只需调用 setupAuth
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { createAuthMiddleware } from './middleware';
import { activateDueDelegations, registerAuthRoutes } from './routes';

export { actorId, actorName, currentUser, actorCan } from './context';
export { canViewAmounts, deviceScopeSql, scopeCanSee, scopeFilter } from './middleware';
export { validateContractOwner, writeOrgLog } from './routes';
export { initAuthSchema, isAuthOff } from './schema';

/** 挂载认证中间件与组织接口。须在 express.json 之后、业务路由之前调用；建表见 initAuthSchema。 */
export function setupAuth(app: Express, db: Database.Database) {
  app.use(createAuthMiddleware(db));
  registerAuthRoutes(app, db);
}

let delegationTimer: NodeJS.Timeout | null = null;

/** 每分钟检查一次到期生效的代理（服务监听时启动） */
export function startAuthJobs(db: Database.Database) {
  if (delegationTimer) return;
  delegationTimer = setInterval(() => {
    try {
      activateDueDelegations(db);
    } catch (e) {
      console.error('代理生效检查失败', e);
    }
  }, 60_000);
  delegationTimer.unref();
}

export function stopAuthJobs() {
  if (delegationTimer) clearInterval(delegationTimer);
  delegationTimer = null;
}
