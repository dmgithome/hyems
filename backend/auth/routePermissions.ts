// --------------------------------------------
// 路由权限表：每个 /api 接口需要的权限点（集中定义，便于审计）
// PUBLIC：免登录；LOGIN：登录即可（处理函数内可能再细分）；
// 字符串数组：具备其中任一权限即可；函数：按请求内容决定。
// 未登记的接口：GET 需登录，写操作仅系统管理员可用（默认拒绝）。
// --------------------------------------------
import type { Request } from 'express';

export type PermissionRequirement =
  | 'PUBLIC'
  | 'LOGIN'
  | string
  | string[]
  | ((req: Request, params: Record<string, string>) => string | string[]);

export interface RouteRule {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  permission: PermissionRequirement;
}

/** 审核状态接口只保留作废（需 void）；其余状态变化走合同流程，接口直接返回 409 说明 */
const auditStatusPermission = (prefix: 'purchase_contract' | 'sales_contract') => (req: Request) =>
  String(req.body?.audit_status || '') === 'VOID' ? `${prefix}.void` : 'LOGIN';

const contractPermPrefix = (type: string) => (String(type).toUpperCase() === 'PURCHASE' ? 'purchase_contract' : 'sales_contract');

const ENTITY_VIEW_PERMISSION: Record<string, string> = {
  PURCHASE_CONTRACT: 'purchase_contract.view',
  SALES_CONTRACT: 'sales_contract.view',
  DEVICE: 'device.view',
  REPAIR_TICKET: 'repair.view',
};

export const ROUTE_RULES: RouteRule[] = [
  // 认证与组织
  { method: 'GET', path: '/api/health', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/auth/login', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/auth/logout', permission: 'LOGIN' },
  { method: 'GET', path: '/api/auth/me', permission: 'LOGIN' },
  { method: 'POST', path: '/api/auth/change-password', permission: 'LOGIN' },
  { method: 'GET', path: '/api/departments', permission: 'LOGIN' },
  { method: 'POST', path: '/api/departments', permission: 'system.user.manage' },
  { method: 'PUT', path: '/api/departments/:id', permission: 'system.user.manage' },
  { method: 'DELETE', path: '/api/departments/:id', permission: 'system.user.manage' },
  { method: 'GET', path: '/api/users', permission: 'LOGIN' },
  { method: 'GET', path: '/api/users/:id', permission: 'system.user.manage' },
  { method: 'POST', path: '/api/users', permission: 'system.user.manage' },
  { method: 'PUT', path: '/api/users/:id', permission: 'system.user.manage' },
  { method: 'POST', path: '/api/users/:id/reset-password', permission: 'system.user.manage' },
  { method: 'GET', path: '/api/users/:id/handover-preview', permission: 'system.user.manage' },
  { method: 'POST', path: '/api/users/:id/disable', permission: 'system.user.manage' },
  { method: 'POST', path: '/api/users/:id/enable', permission: 'system.user.manage' },
  { method: 'GET', path: '/api/roles', permission: 'LOGIN' },
  { method: 'POST', path: '/api/roles', permission: 'system.role.manage' },
  { method: 'PUT', path: '/api/roles/:code', permission: 'system.role.manage' },
  { method: 'DELETE', path: '/api/roles/:code', permission: 'system.role.manage' },
  { method: 'GET', path: '/api/permissions', permission: 'system.role.manage' },
  { method: 'GET', path: '/api/delegations', permission: 'LOGIN' },
  { method: 'POST', path: '/api/delegations', permission: 'LOGIN' },
  { method: 'POST', path: '/api/delegations/:id/cancel', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/purchase-contracts/:id/owner', permission: 'contract.owner.transfer' },
  { method: 'PUT', path: '/api/sales-contracts/:id/owner', permission: 'contract.owner.transfer' },

  // 合同流程（S2）：任务处理、发起人操作的细分规则在流程引擎里判断
  { method: 'GET', path: '/api/contract-flows/conditions', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contract-flows/config/:contractType', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/contract-flows/config/:contractType', permission: 'flow.config.manage' },
  { method: 'GET', path: '/api/work-calendar', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/work-calendar', permission: ['system.config.manage', 'flow.config.manage'] },
  { method: 'POST', path: '/api/work-calendar/import', permission: ['system.config.manage', 'flow.config.manage'] },
  { method: 'GET', path: '/api/contracts/:type/:id/flow', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/preview', permission: (_req, p) => `${contractPermPrefix(p.type)}.submit` },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/submit', permission: (_req, p) => `${contractPermPrefix(p.type)}.submit` },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/withdraw', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/urge', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/offline-approval', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/:type/:id/flow/intervene', permission: 'flow.intervene' },
  { method: 'POST', path: '/api/contracts/:type/:id/revoke-approval', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contracts/:type/:id/change-requests', permission: 'LOGIN' },
  { method: 'POST', path: '/api/change-requests/:id/withdraw', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/:type/:id/followups', permission: 'LOGIN' },
  { method: 'POST', path: '/api/followups/:id/done', permission: 'LOGIN' },
  { method: 'GET', path: '/api/flow-tasks', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/approve', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/return', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/reject', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/comment', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/complete', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/manual-confirm', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/transfer', permission: 'LOGIN' },
  { method: 'POST', path: '/api/flow-tasks/:id/resubmit-step', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contract-tracking', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contract-tracking/board', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contract-tracking/digest', permission: 'LOGIN' },
  { method: 'POST', path: '/api/contracts/owner-transfer', permission: 'contract.owner.transfer' },
  // 附件：所属对象可见即可上传、查看（在接口内判断）
  { method: 'POST', path: '/api/attachments', permission: 'LOGIN' },
  { method: 'GET', path: '/api/attachments', permission: 'LOGIN' },
  { method: 'GET', path: '/api/attachments/:id/download', permission: 'LOGIN' },
  // 删除：上传人或管理员，且所属合同仍是草稿（在接口内判断）
  { method: 'DELETE', path: '/api/attachments/:id', permission: 'LOGIN' },

  // 款项计划、冲销红冲、收款确认、出入库冲红（S3）
  { method: 'GET', path: '/api/payment-term-presets/:type', permission: 'LOGIN' },
  { method: 'GET', path: '/api/contracts/:type/:id/payment-terms', permission: (_req, p) => `${contractPermPrefix(p.type)}.view` },
  { method: 'PUT', path: '/api/contracts/:type/:id/payment-terms', permission: (_req, p) => `${contractPermPrefix(p.type)}.edit` },
  { method: 'POST', path: '/api/finance/:kind/:id/reverse', permission: 'finance.reverse' },
  { method: 'POST', path: '/api/finance/receipts/:id/confirm', permission: 'finance.confirm' },
  { method: 'GET', path: '/api/system-settings/receipt-requires-confirm', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/receipt-requires-confirm', permission: 'system.config.manage' },
  { method: 'GET', path: '/api/stock-documents/:id/reverse-check', permission: 'stock.view' },
  { method: 'POST', path: '/api/stock-documents/:id/reverse', permission: 'stock.reverse' },

  // 仓储作业（S5）：单据级细分（签收人、领用人、复核人、盘点人、合同负责人）在服务内判断
  { method: 'GET', path: '/api/warehouses', permission: 'LOGIN' },
  { method: 'POST', path: '/api/warehouses', permission: 'warehouse.manage' },
  { method: 'GET', path: '/api/warehouses/:id', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/warehouses/:id', permission: 'warehouse.manage' },
  { method: 'POST', path: '/api/warehouses/:id/bins', permission: 'warehouse.manage' },
  { method: 'PUT', path: '/api/warehouses/:id/bins/:binId', permission: 'warehouse.manage' },
  { method: 'GET', path: '/api/warehouses/:id/bin-labels', permission: 'warehouse.manage' },
  { method: 'GET', path: '/api/bin-code/resolve', permission: 'LOGIN' },
  { method: 'GET', path: '/api/stock/summary', permission: ['stock.view', 'sales_contract.view'] },
  { method: 'GET', path: '/api/stock/serials', permission: 'stock.view' },
  { method: 'PUT', path: '/api/products/:id/stock-settings', permission: 'product.edit' },
  { method: 'POST', path: '/api/stock/bin-moves', permission: 'stock.transfer' },
  { method: 'GET', path: '/api/system-settings/bin-management', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/bin-management', permission: 'warehouse.manage' },
  { method: 'GET', path: '/api/system-settings/arrival-inspection', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/arrival-inspection', permission: 'warehouse.manage' },
  { method: 'GET', path: '/api/inspections', permission: 'stock.inbound' },
  { method: 'POST', path: '/api/inspections/:arrivalDocId/results', permission: 'stock.inbound' },
  { method: 'POST', path: '/api/inspections/:lineId/return-supplier', permission: 'stock.inbound' },
  { method: 'POST', path: '/api/inspections/:lineId/concession', permission: 'stock.inbound' },
  { method: 'GET', path: '/api/sales-contracts/:id/reservations', permission: ['sales_contract.view', 'stock.outbound'] },
  { method: 'POST', path: '/api/sales-contracts/:id/reservations', permission: ['sales_contract.view', 'stock.outbound'] },
  { method: 'POST', path: '/api/reservations/:id/release', permission: ['sales_contract.view', 'stock.outbound'] },
  { method: 'GET', path: '/api/transfers', permission: 'LOGIN' },
  { method: 'POST', path: '/api/transfers', permission: 'stock.transfer' },
  { method: 'GET', path: '/api/transfers/:id', permission: 'LOGIN' },
  { method: 'POST', path: '/api/transfers/:id/send', permission: 'stock.transfer' },
  { method: 'POST', path: '/api/transfers/:id/cancel', permission: 'stock.transfer' },
  { method: 'POST', path: '/api/transfers/:id/receive', permission: 'LOGIN' },
  { method: 'POST', path: '/api/transfers/:id/reassign-receiver', permission: 'LOGIN' },
  { method: 'POST', path: '/api/transfers/:id/reverse', permission: 'stock.transfer' },
  { method: 'GET', path: '/api/material-issues', permission: ['stock.issue', 'stock.view'] },
  { method: 'GET', path: '/api/material-issues/default-warehouse', permission: 'stock.issue' },
  { method: 'POST', path: '/api/material-issues', permission: 'stock.issue' },
  { method: 'GET', path: '/api/material-issues/:id', permission: ['stock.issue', 'stock.view'] },
  { method: 'POST', path: '/api/material-issues/:id/return', permission: 'stock.issue' },
  { method: 'POST', path: '/api/material-issues/:id/old-parts', permission: ['stock.issue', 'warehouse.manage'] },
  { method: 'GET', path: '/api/scrap-orders', permission: ['stock.scrap', 'stock.view'] },
  { method: 'POST', path: '/api/scrap-orders', permission: 'stock.scrap' },
  { method: 'GET', path: '/api/scrap-orders/:id', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/scrap-orders/:id', permission: 'stock.scrap' },
  { method: 'POST', path: '/api/scrap-orders/:id/submit', permission: 'stock.scrap' },
  { method: 'POST', path: '/api/scrap-orders/:id/withdraw', permission: 'stock.scrap' },
  { method: 'POST', path: '/api/scrap-orders/:id/cancel', permission: 'stock.scrap' },
  { method: 'POST', path: '/api/scrap-orders/:id/execute', permission: 'stock.scrap' },
  { method: 'POST', path: '/api/scrap-orders/:id/disposal', permission: 'stock.scrap' },
  { method: 'GET', path: '/api/scrap-orders/:id/export', permission: ['stock.scrap', 'stock.view'] },
  { method: 'GET', path: '/api/confirm-configs', permission: 'LOGIN' },
  { method: 'GET', path: '/api/confirm-configs/:bizType', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/confirm-configs/:bizType', permission: 'flow.config.manage' },
  { method: 'GET', path: '/api/confirm-tasks', permission: 'LOGIN' },
  { method: 'GET', path: '/api/confirm-tasks/:id', permission: 'LOGIN' },
  { method: 'GET', path: '/api/confirm-flows/:bizType/:bizId', permission: 'LOGIN' },
  { method: 'POST', path: '/api/confirm-tasks/:id/approve', permission: 'LOGIN' },
  { method: 'POST', path: '/api/confirm-tasks/:id/return', permission: 'LOGIN' },
  { method: 'POST', path: '/api/confirm-tasks/:id/reject', permission: 'LOGIN' },
  { method: 'POST', path: '/api/confirm-tasks/:id/transfer', permission: 'LOGIN' },
  { method: 'POST', path: '/api/confirm-tasks/:id/intervene', permission: 'flow.intervene' },
  { method: 'GET', path: '/api/stocktake-schedules', permission: 'stock.stocktake.manage' },
  { method: 'POST', path: '/api/stocktake-schedules', permission: 'stock.stocktake.manage' },
  { method: 'PUT', path: '/api/stocktake-schedules/:id', permission: 'stock.stocktake.manage' },
  { method: 'GET', path: '/api/stocktakes', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes', permission: 'stock.stocktake.manage' },
  { method: 'GET', path: '/api/stocktakes/:id', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/start', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/void', permission: 'stock.stocktake.manage' },
  { method: 'POST', path: '/api/stocktakes/:id/scans', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/stocktakes/:id/scans/:scanId', permission: 'LOGIN' },
  { method: 'GET', path: '/api/stocktakes/:id/progress', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/submit', permission: 'LOGIN' },
  { method: 'GET', path: '/api/stocktakes/:id/diffs', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/stocktakes/:id/diffs/:diffId', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/diffs/apply-suggestions', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/recount', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/review-confirm', permission: 'LOGIN' },
  { method: 'POST', path: '/api/stocktakes/:id/withdraw-confirm', permission: 'LOGIN' },
  { method: 'GET', path: '/api/stocktakes/:id/report', permission: 'LOGIN' },
  { method: 'GET', path: '/api/asset-checks', permission: 'device.view' },
  { method: 'POST', path: '/api/asset-checks/:id/result', permission: ['device.edit', 'device.view'] },

  // 消息中心、个人提醒设置、提醒规则（S4）
  { method: 'GET', path: '/api/notifications', permission: 'LOGIN' },
  { method: 'POST', path: '/api/notifications/read', permission: 'LOGIN' },
  { method: 'GET', path: '/api/me/notify-prefs', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/me/notify-prefs', permission: 'LOGIN' },
  { method: 'GET', path: '/api/reminder-rules', permission: 'system.config.manage' },
  { method: 'PUT', path: '/api/reminder-rules/:code', permission: 'system.config.manage' },
  { method: 'PUT', path: '/api/notify-settings', permission: 'system.config.manage' },
  // 微信：授权回调免登录；绑定、解绑、JS-SDK 需登录（解绑他人在接口内校验 system.user.manage）
  { method: 'GET', path: '/api/wechat/status', permission: 'PUBLIC' },
  { method: 'GET', path: '/api/wechat/oauth/start', permission: 'PUBLIC' },
  { method: 'GET', path: '/api/wechat/oauth/callback', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/wechat/bind', permission: 'LOGIN' },
  { method: 'POST', path: '/api/wechat/unbind', permission: 'LOGIN' },
  { method: 'GET', path: '/api/wechat/jssdk-config', permission: 'LOGIN' },
  // 手机端（数据范围在接口内判断）
  { method: 'GET', path: '/api/mobile/home', permission: 'LOGIN' },
  // 我的待办（WP6）：登录即可；各类待办按权限点与数据范围在 backend/todos.ts 里过滤（与手机首页一致）
  { method: 'GET', path: '/api/my-todos', permission: 'LOGIN' },
  { method: 'GET', path: '/api/mobile/task-ref/:id', permission: 'LOGIN' },
  { method: 'GET', path: '/api/mobile/contracts/:type/:id/summary', permission: 'LOGIN' },
  { method: 'GET', path: '/api/mobile/stock-tasks', permission: (req) => (String(req.query.direction || '').toUpperCase() === 'OUT' ? 'stock.outbound' : 'stock.inbound') },
  { method: 'GET', path: '/api/mobile/stock-check', permission: (req) => (String(req.query.direction || '').toUpperCase() === 'OUT' ? 'stock.outbound' : 'stock.inbound') },
  { method: 'GET', path: '/api/scan/resolve', permission: 'LOGIN' },
  { method: 'GET', path: '/api/devices/by-sn/:sn/card', permission: 'device.view' },
  { method: 'POST', path: '/api/devices/:id/location', permission: 'device.edit' },
  { method: 'POST', path: '/api/device-labels', permission: ['device.edit', 'stock.inbound'] },
  { method: 'POST', path: '/api/repairs/:id/accept', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/progress', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/complete', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/reopen', permission: 'repair.edit' },
  // 医院人员扫码报修（免登录；只返回白名单字段，校验设备码签名、限流）
  { method: 'GET', path: '/api/public/devices/:sn', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/public/attachments', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/public/repairs', permission: 'PUBLIC' },

  // 现场运维（S6）：执行人、实施负责人、讲师、责任人、驻场、运维负责人、部门负责人的细分在服务内判断
  { method: 'GET', path: '/api/site-profiles', permission: 'site.view' },
  { method: 'GET', path: '/api/site-profiles/:tid', permission: 'site.view' },
  { method: 'PUT', path: '/api/site-profiles/:tid', permission: 'site.manage' },
  { method: 'GET', path: '/api/site-profiles/:tid/open-work', permission: 'site.view' },
  { method: 'GET', path: '/api/site-locations', permission: 'site.view' },
  { method: 'POST', path: '/api/site-locations', permission: 'site.manage' },
  { method: 'PUT', path: '/api/site-locations/:id', permission: 'site.manage' },
  { method: 'PUT', path: '/api/products/:id/device-category', permission: 'product.edit' },
  { method: 'GET', path: '/api/devices/:id/site', permission: ['site.view', 'device.view'] },
  { method: 'POST', path: '/api/devices/:id/site-move', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/devices/:id/suspend', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/devices/:id/resume', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/devices/:id/withdraw', permission: 'site.manage' },
  { method: 'GET', path: '/api/system-settings/emergency-plan', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/emergency-plan', permission: 'site.manage' },
  { method: 'GET', path: '/api/system-settings/inspection-confirm-mode', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/inspection-confirm-mode', permission: 'site.manage' },
  { method: 'GET', path: '/api/acceptances', permission: 'site.view' },
  { method: 'GET', path: '/api/acceptances/contracts', permission: 'site.acceptance' },
  { method: 'GET', path: '/api/acceptance-tests', permission: 'site.view' },
  { method: 'PUT', path: '/api/acceptance-tests', permission: 'site.manage' },
  { method: 'GET', path: '/api/acceptances/candidates', permission: 'site.acceptance' },
  { method: 'GET', path: '/api/acceptances/:id', permission: 'site.view' },
  { method: 'POST', path: '/api/acceptances', permission: 'site.acceptance' },
  { method: 'PUT', path: '/api/acceptances/:id', permission: 'site.acceptance' },
  { method: 'POST', path: '/api/acceptances/:id/trial', permission: 'site.acceptance' },
  { method: 'POST', path: '/api/acceptances/:id/request-confirm', permission: 'site.acceptance' },
  { method: 'POST', path: '/api/acceptances/:id/revoke', permission: 'site.acceptance' },
  { method: 'GET', path: '/api/check-items', permission: 'site.view' },
  { method: 'POST', path: '/api/check-items', permission: 'site.manage' },
  { method: 'PUT', path: '/api/check-items/:id', permission: 'site.manage' },
  { method: 'GET', path: '/api/plan-rules', permission: 'site.view' },
  { method: 'PUT', path: '/api/plan-rules', permission: 'site.manage' },
  { method: 'GET', path: '/api/annual-plan', permission: ['site.view', 'report.view'] },
  { method: 'GET', path: '/api/annual-plan/export', permission: ['site.view', 'report.view'] },
  { method: 'GET', path: '/api/maintenance-plans', permission: 'site.view' },
  { method: 'POST', path: '/api/maintenance-plans/generate', permission: 'site.manage' },
  { method: 'POST', path: '/api/maintenance-plans/special', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/maintenance-plans/batch-reassign', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/maintenance-plans/batch-adjust', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/maintenance-plans/:id/reassign', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/maintenance-plans/:id/adjust', permission: ['site.inspect', 'site.manage'] },
  { method: 'GET', path: '/api/inspection-records', permission: 'site.view' },
  { method: 'POST', path: '/api/inspection-records/start', permission: 'site.inspect' },
  { method: 'POST', path: '/api/inspection-records/batch-complete', permission: 'site.inspect' },
  { method: 'POST', path: '/api/inspection-records/not-found', permission: 'site.inspect' },
  { method: 'GET', path: '/api/inspection-records/:id', permission: 'site.view' },
  { method: 'GET', path: '/api/inspection-records/:id/print', permission: 'site.view' },
  { method: 'PUT', path: '/api/inspection-records/:id', permission: 'site.inspect' },
  { method: 'POST', path: '/api/inspection-records/:id/submit', permission: 'site.inspect' },
  { method: 'POST', path: '/api/inspection-records/:id/correct', permission: 'site.inspect' },
  { method: 'POST', path: '/api/inspection-records/:id/void', permission: ['site.manage', 'site.inspect'] },
  { method: 'GET', path: '/api/site-confirmations', permission: ['site.view', 'repair.view'] },
  { method: 'POST', path: '/api/site-confirmations', permission: ['site.inspect', 'site.acceptance', 'repair.edit'] },
  { method: 'POST', path: '/api/site-confirmations/batch', permission: 'site.inspect' },
  { method: 'POST', path: '/api/site-confirmations/:id/resend', permission: ['site.inspect', 'site.acceptance', 'repair.edit'] },
  { method: 'POST', path: '/api/site-confirmations/:id/close-unconfirmed', permission: ['site.inspect', 'site.acceptance', 'repair.edit'] },
  { method: 'GET', path: '/api/public/confirm/:token', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/public/confirm/:token', permission: 'PUBLIC' },
  { method: 'GET', path: '/api/site-issues', permission: 'site.view' },
  { method: 'GET', path: '/api/site-issues/:id', permission: 'site.view' },
  { method: 'POST', path: '/api/site-issues', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/site-issues/:id/close', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/site-issues/:id/to-repair', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/site-issues/:id/transfer', permission: ['site.inspect', 'site.manage'] },
  { method: 'POST', path: '/api/site-issues/:id/adjust-due', permission: ['site.inspect', 'site.manage'] },
  { method: 'GET', path: '/api/system-settings/repair-sla', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/system-settings/repair-sla', permission: 'site.manage' },
  { method: 'GET', path: '/api/repair-level-rules', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/repair-level-rules', permission: 'site.manage' },
  { method: 'GET', path: '/api/repairs/:id/site', permission: 'repair.view' },
  { method: 'POST', path: '/api/repairs/:id/respond', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/onsite', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/hold', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/resume', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/recover', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/set-level', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/set-mode', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/reassign', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/cancel', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repairs/:id/depot-complete', permission: 'repair.edit' },
  { method: 'GET', path: '/api/repair-outs', permission: 'repair.view' },
  { method: 'POST', path: '/api/repair-outs', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repair-outs/:id/send', permission: 'repair.edit' },
  { method: 'POST', path: '/api/repair-outs/:id/return', permission: 'repair.edit' },
  { method: 'GET', path: '/api/exam-items', permission: 'LOGIN' },
  { method: 'PUT', path: '/api/exam-items', permission: 'site.manage' },
  { method: 'GET', path: '/api/trainings', permission: 'site.view' },
  { method: 'GET', path: '/api/trainings/:id', permission: 'site.view' },
  { method: 'GET', path: '/api/trainings/:id/print', permission: 'site.view' },
  { method: 'POST', path: '/api/trainings', permission: 'site.training' },
  { method: 'POST', path: '/api/trainings/:id/photos', permission: 'site.training' },
  { method: 'POST', path: '/api/trainings/:id/attendees', permission: 'site.training' },
  { method: 'POST', path: '/api/training-attendees/:id/void', permission: 'site.training' },
  { method: 'POST', path: '/api/training-attendees/:id/scores', permission: 'site.training' },
  { method: 'POST', path: '/api/exam-scores/:id/correct', permission: 'site.training' },
  { method: 'GET', path: '/api/public/trainings/:token', permission: 'PUBLIC' },
  { method: 'POST', path: '/api/public/trainings/:token/signin', permission: 'PUBLIC' },
  { method: 'GET', path: '/api/new-staff', permission: 'site.view' },
  { method: 'POST', path: '/api/new-staff', permission: 'site.view' },
  { method: 'GET', path: '/api/spd-checks', permission: 'site.view' },
  { method: 'GET', path: '/api/spd-checks/:id', permission: 'site.view' },
  { method: 'PUT', path: '/api/spd-checks/:id', permission: 'site.view' },
  { method: 'POST', path: '/api/spd-checks/:id/submit', permission: 'site.view' },
  { method: 'POST', path: '/api/spd-checks/:id/to-issue', permission: 'site.view' },
  { method: 'GET', path: '/api/assessment/board', permission: 'report.view' },
  { method: 'GET', path: '/api/assessment/evidence', permission: 'report.view' },
  { method: 'GET', path: '/api/monthly-reports', permission: 'report.view' },
  { method: 'GET', path: '/api/monthly-reports/:month', permission: 'report.view' },
  { method: 'PUT', path: '/api/monthly-reports/:month', permission: 'report.view' },
  { method: 'POST', path: '/api/monthly-reports/:month/regenerate', permission: 'report.view' },
  { method: 'POST', path: '/api/monthly-reports/:month/finalize', permission: 'report.view' },
  { method: 'POST', path: '/api/monthly-reports/:month/reopen', permission: 'report.view' },
  { method: 'GET', path: '/api/monthly-reports/:month/print', permission: 'report.view' },
  { method: 'GET', path: '/api/ledgers/:code', permission: 'report.view' },

  // 合作伙伴（列表供各业务下拉选择，登录即可读）
  { method: 'GET', path: '/api/companies', permission: 'LOGIN' },
  { method: 'POST', path: '/api/companies', permission: 'partner.edit' },
  { method: 'PUT', path: '/api/companies/:id', permission: 'partner.edit' },
  { method: 'DELETE', path: '/api/companies/:id', permission: 'partner.edit' },
  { method: 'GET', path: '/api/companies/:id/terminal-customers', permission: 'LOGIN' },
  { method: 'POST', path: '/api/companies/:id/terminal-customers', permission: 'partner.edit' },
  { method: 'PUT', path: '/api/companies/:id/terminal-customers/:terminalId', permission: 'partner.edit' },
  { method: 'DELETE', path: '/api/companies/:id/terminal-customers/:terminalId', permission: 'partner.edit' },
  { method: 'POST', path: '/api/customers/:id/link-terminal-customer', permission: 'partner.edit' },
  { method: 'DELETE', path: '/api/customers/:id/unlink-terminal-customer/:terminalId', permission: 'partner.edit' },
  { method: 'GET', path: '/api/terminal-customers', permission: 'LOGIN' },
  { method: 'GET', path: '/api/terminal-customers/:id/stats', permission: 'partner.view' },
  { method: 'GET', path: '/api/customers/:id/sales-contracts', permission: ['sales_contract.view', 'return.edit', 'loan.edit', 'loan_contract.edit'] },

  // 产品（列表供下拉选择，登录即可读；标准价按金额权限脱敏）
  { method: 'GET', path: '/api/products', permission: 'LOGIN' },
  { method: 'POST', path: '/api/products', permission: 'product.edit' },
  { method: 'PUT', path: '/api/products/:id', permission: 'product.edit' },
  { method: 'DELETE', path: '/api/products/:id', permission: 'product.edit' },

  // 采购合同
  { method: 'GET', path: '/api/purchase-contracts', permission: 'purchase_contract.view' },
  { method: 'POST', path: '/api/purchase-contracts', permission: 'purchase_contract.create' },
  { method: 'PUT', path: '/api/purchase-contracts/:id', permission: 'purchase_contract.edit' },
  { method: 'PUT', path: '/api/purchase-contracts/:id/audit-status', permission: auditStatusPermission('purchase_contract') },
  { method: 'POST', path: '/api/purchase-contracts/:id/change', permission: 'purchase_contract.change' },
  { method: 'GET', path: '/api/purchase-contracts/:id/versions', permission: 'purchase_contract.view' },
  { method: 'GET', path: '/api/purchase-contracts/:id/lines', permission: 'purchase_contract.view' },
  { method: 'POST', path: '/api/purchase-contracts/:id/lines', permission: 'purchase_contract.edit' },
  { method: 'PUT', path: '/api/purchase-contracts/:id/lines/:lineId', permission: 'purchase_contract.edit' },
  { method: 'DELETE', path: '/api/purchase-contracts/:id/lines/:lineId', permission: 'purchase_contract.edit' },
  { method: 'POST', path: '/api/purchase-contracts/:id/inbound', permission: 'stock.inbound' },
  { method: 'POST', path: '/api/purchase-contracts/:id/inbound-batch', permission: 'stock.inbound' },
  { method: 'GET', path: '/api/purchase-contracts/:id/payments', permission: 'purchase_contract.view' },
  { method: 'POST', path: '/api/purchase-contracts/:id/payments', permission: 'finance.payment.register' },

  // 销售合同
  { method: 'GET', path: '/api/sales-contracts', permission: 'sales_contract.view' },
  { method: 'POST', path: '/api/sales-contracts', permission: 'sales_contract.create' },
  { method: 'PUT', path: '/api/sales-contracts/:id', permission: 'sales_contract.edit' },
  { method: 'PUT', path: '/api/sales-contracts/:id/audit-status', permission: auditStatusPermission('sales_contract') },
  { method: 'POST', path: '/api/sales-contracts/:id/change', permission: 'sales_contract.change' },
  { method: 'GET', path: '/api/sales-contracts/:id/versions', permission: 'sales_contract.view' },
  { method: 'GET', path: '/api/sales-contracts/:id/lines', permission: 'sales_contract.view' },
  { method: 'POST', path: '/api/sales-contracts/:id/lines', permission: 'sales_contract.edit' },
  { method: 'PUT', path: '/api/sales-contracts/:id/lines/:lineId', permission: 'sales_contract.edit' },
  { method: 'DELETE', path: '/api/sales-contracts/:id/lines/:lineId', permission: 'sales_contract.edit' },
  { method: 'POST', path: '/api/sales-contracts/:id/outbound', permission: 'stock.outbound' },
  { method: 'POST', path: '/api/sales-contracts/:id/outbound-batch', permission: 'stock.outbound' },
  { method: 'GET', path: '/api/sales-contracts/:id/receipts', permission: 'sales_contract.view' },
  { method: 'POST', path: '/api/sales-contracts/:id/receipts', permission: 'finance.receipt.register' },

  // 合同日志、发票
  { method: 'GET', path: '/api/contract-logs/:id', permission: ['purchase_contract.view', 'sales_contract.view'] },
  {
    method: 'GET', path: '/api/contracts/:id/invoices',
    permission: (req) => (req.query.type === 'PURCHASE' ? 'purchase_contract.view' : 'sales_contract.view'),
  },
  { method: 'POST', path: '/api/contracts/:id/invoices', permission: 'finance.invoice.register' },

  // 库存与设备
  { method: 'GET', path: '/api/stock-documents', permission: 'stock.view' },
  { method: 'GET', path: '/api/stock-documents/:id', permission: 'stock.view' },
  { method: 'GET', path: '/api/devices', permission: 'device.view' },
  // 序列号查询（WP4，只读）：入库、出库、调拨、报废、领用、借出、退货、预留（合同负责人有 device.view）、报修的录入框都会用到
  {
    method: 'POST', path: '/api/devices/lookup',
    permission: ['device.view', 'stock.view', 'stock.inbound', 'stock.outbound', 'stock.transfer', 'stock.issue', 'stock.scrap', 'loan.edit', 'return.edit', 'return.process', 'repair.edit'],
  },
  { method: 'PUT', path: '/api/devices/:id', permission: 'device.edit' },
  { method: 'GET', path: '/api/device-history/:sn', permission: 'device.view' },
  { method: 'GET', path: '/api/inventory', permission: 'stock.view' },
  { method: 'GET', path: '/api/movements', permission: 'stock.view' },
  { method: 'GET', path: '/api/customer-terminal-consumables/inventory', permission: 'stock.view' },
  { method: 'GET', path: '/api/customer-terminal-consumables/movements', permission: 'stock.view' },

  // 维修
  { method: 'GET', path: '/api/repairs', permission: 'repair.view' },
  { method: 'GET', path: '/api/repairs/:id', permission: 'repair.view' },
  { method: 'POST', path: '/api/repairs', permission: 'repair.edit' },
  { method: 'PUT', path: '/api/repairs/:id/status', permission: 'repair.edit' },
  { method: 'PUT', path: '/api/repairs/:id', permission: 'repair.edit' },
  { method: 'GET', path: '/api/devices/:sn/repairs', permission: 'repair.view' },

  // 退货、借出、出借合同
  { method: 'GET', path: '/api/returns', permission: 'return.view' },
  { method: 'POST', path: '/api/returns', permission: 'return.edit' },
  { method: 'PUT', path: '/api/returns/:id/process', permission: 'return.process' },
  // 退货收货（经库存账进待检区）、取消待收货的退货申请
  { method: 'POST', path: '/api/returns/:id/receive', permission: 'return.process' },
  { method: 'POST', path: '/api/returns/:id/cancel', permission: 'return.edit' },
  { method: 'GET', path: '/api/loans', permission: 'loan.view' },
  { method: 'POST', path: '/api/loans', permission: 'loan.edit' },
  { method: 'PUT', path: '/api/loans/:id/close', permission: 'loan.edit' },
  { method: 'GET', path: '/api/loan-contracts', permission: 'loan_contract.view' },
  { method: 'POST', path: '/api/loan-contracts', permission: 'loan_contract.edit' },
  { method: 'GET', path: '/api/loan-contracts/:id', permission: 'loan_contract.view' },
  { method: 'PUT', path: '/api/loan-contracts/:id/status', permission: 'loan_contract.edit' },
  { method: 'POST', path: '/api/loan-contracts/:id/deposit', permission: 'deposit.register' },
  { method: 'GET', path: '/api/loan-contracts/:id/deposits', permission: 'loan_contract.view' },

  // 枚举、自定义字段（读供全部页面使用）
  { method: 'GET', path: '/api/enums', permission: 'LOGIN' },
  { method: 'POST', path: '/api/enums', permission: 'system.config.manage' },
  { method: 'PUT', path: '/api/enums/:code', permission: 'system.config.manage' },
  { method: 'DELETE', path: '/api/enums/:code', permission: 'system.config.manage' },
  { method: 'POST', path: '/api/enums/:code/items', permission: 'system.config.manage' },
  { method: 'PUT', path: '/api/enums/:code/items/:id', permission: 'system.config.manage' },
  { method: 'DELETE', path: '/api/enums/:code/items/:id', permission: 'system.config.manage' },
  { method: 'GET', path: '/api/custom-fields', permission: 'LOGIN' },
  { method: 'GET', path: '/api/custom-fields/list-columns', permission: 'LOGIN' },
  { method: 'POST', path: '/api/custom-fields', permission: 'system.config.manage' },
  { method: 'PUT', path: '/api/custom-fields/:id', permission: 'system.config.manage' },
  { method: 'DELETE', path: '/api/custom-fields/:id', permission: 'system.config.manage' },

  // 一次性采购、优化建议
  { method: 'GET', path: '/api/onetime', permission: 'onetime.view' },
  { method: 'POST', path: '/api/onetime', permission: 'onetime.edit' },
  { method: 'GET', path: '/api/improvements', permission: 'improvement.view' },
  { method: 'POST', path: '/api/improvements', permission: 'improvement.edit' },

  // 期初数据导入（WP3）
  { method: 'GET', path: '/api/import/kinds', permission: 'system.data.import' },
  { method: 'GET', path: '/api/import/batches', permission: 'system.data.import' },
  { method: 'GET', path: '/api/import/batches/:id/undo-check', permission: 'system.data.import' },
  { method: 'POST', path: '/api/import/batches/:id/undo', permission: 'system.data.import' },
  { method: 'GET', path: '/api/import/:kind/template', permission: 'system.data.import' },
  { method: 'POST', path: '/api/import/:kind/parse', permission: 'system.data.import' },
  { method: 'POST', path: '/api/import/:kind/preview', permission: 'system.data.import' },
  { method: 'POST', path: '/api/import/:kind/commit', permission: 'system.data.import' },

  // 报表与日志
  { method: 'GET', path: '/api/stats', permission: 'report.view' },
  { method: 'GET', path: '/api/stats/dashboard-enhanced', permission: 'report.view' },
  { method: 'GET', path: '/api/stats/warranty-expiring', permission: 'report.view' },
  { method: 'GET', path: '/api/stats/repair-stats', permission: 'report.view' },
  { method: 'GET', path: '/api/operation-logs', permission: 'system.log.view' },
  {
    method: 'GET', path: '/api/operation-logs/entity/:entityType/:entityId',
    permission: (_req, params) => ENTITY_VIEW_PERMISSION[params.entityType] ?? 'system.log.view',
  },
];

const compile = (path: string) => {
  const names: string[] = [];
  const pattern = path.replace(/:([A-Za-z_]+)/g, (_, name) => {
    names.push(name);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${pattern}/?$`), names };
};

const COMPILED = ROUTE_RULES.map((rule) => ({ rule, ...compile(rule.path) }));

/** 按方法和路径找规则；同时返回路径参数（权限函数可能用到） */
export function matchRouteRule(method: string, path: string): { rule: RouteRule; params: Record<string, string> } | null {
  // 先精确匹配静态路径（如 /api/custom-fields/list-columns 优先于 /api/custom-fields/:id）
  let best: { rule: RouteRule; params: Record<string, string>; dynamic: number } | null = null;
  for (const { rule, regex, names } of COMPILED) {
    if (rule.method !== method) continue;
    const m = regex.exec(path);
    if (!m) continue;
    const params: Record<string, string> = {};
    names.forEach((name, i) => (params[name] = decodeURIComponent(m[i + 1])));
    if (!best || names.length < best.dynamic) best = { rule, params, dynamic: names.length };
  }
  return best ? { rule: best.rule, params: best.params } : null;
}
