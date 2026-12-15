// --------------------------------------------
// 合同维保期自动起算（验收合格 → 自动回填维保开始与结束日期）
// --------------------------------------------
import type Database from 'better-sqlite3';
import { calculateWarrantyEndDate } from '../shared/domain/siteOps';

export type WarrantyContractKind = 'PURCHASE' | 'SALES';

/**
 * 合同对应验收合格后，按合同的 warranty_years 自动起算并回填 warranty_start_date 与 warranty_end_date。
 * - 首次验收合格：以 acceptedDate 为维保开始日期，按 warranty_years 推算截止日期；
 * - 分批验收：保留首次起算日，若新批次截止日期更晚则顺延 warranty_end_date。
 */
export function applyContractWarrantyOnAcceptance(
  db: Database.Database,
  type: WarrantyContractKind,
  contractId: number,
  acceptedDate: string
): { warranty_start_date: string; warranty_end_date: string } | null {
  if (!contractId || !/^\d{4}-\d{2}-\d{2}/.test(String(acceptedDate || ''))) return null;
  const table = type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
  const row = db
    .prepare(`SELECT warranty_years, warranty_start_date, warranty_end_date FROM ${table} WHERE id = ?`)
    .get(contractId) as { warranty_years?: number | null; warranty_start_date?: string | null; warranty_end_date?: string | null } | undefined;
  if (!row || !(Number(row.warranty_years) > 0)) return null;

  const day = String(acceptedDate).slice(0, 10);
  const computedEnd = calculateWarrantyEndDate(day, Number(row.warranty_years));
  if (!computedEnd) return null;

  const nextStart = row.warranty_start_date ? String(row.warranty_start_date).slice(0, 10) : day;
  const prevEnd = row.warranty_end_date ? String(row.warranty_end_date).slice(0, 10) : null;
  const nextEnd = prevEnd && prevEnd > computedEnd ? prevEnd : computedEnd;

  db.prepare(`UPDATE ${table} SET warranty_start_date = ?, warranty_end_date = ? WHERE id = ?`).run(nextStart, nextEnd, contractId);
  return { warranty_start_date: nextStart, warranty_end_date: nextEnd };
}
