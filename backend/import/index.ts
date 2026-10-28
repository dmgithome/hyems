// --------------------------------------------
// 期初数据导入（WP3）入口：server.ts 调用 setupImport 建表、建服务、注册接口
// --------------------------------------------
import type { Express } from 'express';
import type Database from 'better-sqlite3';
import { initImportSchema } from './schema';
import { registerImportRoutes } from './routes';
import { ImportService, type ImportDeps } from './service';

export { initImportSchema, ImportService };
export type { ImportDeps };

export function setupImport(app: Express, db: Database.Database, deps: ImportDeps): ImportService {
  initImportSchema(db);
  const svc = new ImportService(db, deps);
  registerImportRoutes(app, svc);
  return svc;
}
