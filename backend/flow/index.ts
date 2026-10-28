// --------------------------------------------
// 合同流程（S2）入口：server.ts 调用 setupFlow 注册附件与流程接口
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { registerAttachmentRoutes } from './attachments';
import { FlowEngine, type ContractOps } from './engine';
import { registerFlowRoutes } from './routes';

export { initFlowSchema } from './schema';
export { runFlowSchedulerOnce, startFlowScheduler } from './scheduler';
export { FlowError } from './common';
export type { ContractInfo, ContractOps } from './engine';
export { FlowEngine };
export { FlowViews } from './views';

export function setupFlow(app: Express, db: Database.Database, ops: ContractOps): FlowEngine {
  const engine = new FlowEngine(db, ops);
  registerAttachmentRoutes(app, db);
  registerFlowRoutes(app, db, engine);
  return engine;
}
