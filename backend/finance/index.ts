// --------------------------------------------
// 款项、财务更正（S3）入口
// --------------------------------------------
export { initFinanceSchema, receiptRequiresConfirm } from './schema';
export { FinanceService } from './service';
export { registerFinanceRoutes, receiptConfirmStatus, notifyPendingReceipt, runPaymentTermScheduler } from './routes';
export type { FinanceDeps } from './routes';
