// --------------------------------------------
// 手机端与公开接口入口（S4）
// --------------------------------------------
export { registerMobileRoutes, type MobileDeps } from './routes';
export { registerWechatRoutes } from './wechat';
export { createIdempotencyMiddleware } from './idempotency';
export { RepairService, type RepairDeps, type RepairCreateInput } from './repairs';
