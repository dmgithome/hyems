// --------------------------------------------
// 医院（终端客户）唯一来源：companies（type_code = 'TERMINAL_CUSTOMER'）+ terminal_customer_links
// 旧表 terminal_customers 只保留不删，只有启动迁移（migrate-terminal-customers.ts）读取。
// 这里放引用统计：哪些表引用了医院、某家医院被引用了多少（删除前检查用）。
// --------------------------------------------
import type Database from 'better-sqlite3';

/** 带 terminal_customer_id 列但不算“业务引用”的表 */
const NON_REFERENCE_TABLES = new Set(['terminal_customers', 'terminal_customer_links']);

/** 引用医院的表的中文名（删除提示用；未列出的显示表名） */
export const TERMINAL_CUSTOMER_REF_LABELS: Record<string, string> = {
  sales_contracts: '销售合同',
  repair_tickets: '维修工单',
  return_orders: '退货单',
  loan_orders: '借出单',
  loan_contracts: '出借合同',
  improvement_suggestions: '优化建议',
  stock_movements: '出入库记录',
  stock_documents: '库存单据',
  warehouses: '现场备件仓',
  asset_checks: '年度资产核对',
  site_profiles: '运维档案',
  site_locations: '安装位置',
  acceptances: '安装验收',
  maintenance_plans: '巡查养护计划',
  inspection_records: '巡查养护记录',
  site_issues: '现场异常',
  trainings: '培训',
  new_staff: '新员工登记',
  spd_checks: 'SPD 核查',
  user_data_scopes: '用户数据范围',
};

/** 所有带 terminal_customer_id 列的业务表（按库里实际表结构发现，新增表自动纳入） */
export function terminalCustomerColumnTables(db: Database.Database): string[] {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all() as Array<{ name: string }>;
  return tables
    .map((t) => t.name)
    .filter((name) => !NON_REFERENCE_TABLES.has(name))
    .filter((name) => (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).some((c) => c.name === 'terminal_customer_id'));
}

/** 某家医院被业务表、用户数据范围、运维档案附件引用的条数（按表） */
export function terminalCustomerRefs(db: Database.Database, terminalCustomerId: number): Array<{ table: string; label: string; count: number }> {
  const refs: Array<{ table: string; label: string; count: number }> = [];
  const push = (table: string, count: number) => {
    if (count > 0) refs.push({ table, label: TERMINAL_CUSTOMER_REF_LABELS[table] ?? table, count });
  };
  for (const table of terminalCustomerColumnTables(db)) {
    push(table, Number((db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE terminal_customer_id = ?`).get(terminalCustomerId) as any).n));
  }
  const hasTable = (name: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
  if (hasTable('user_data_scopes')) {
    push('user_data_scopes', Number((db.prepare(`SELECT COUNT(*) AS n FROM user_data_scopes WHERE scope_type = 'TERMINAL_CUSTOMER' AND ref_id = ?`).get(terminalCustomerId) as any).n));
  }
  return refs;
}
