// --------------------------------------------
// 现场运维公共部分（S6）：依赖注入、编号、档案与终端客户查询、事件、日志
// --------------------------------------------
import type Database from 'better-sqlite3';
import { planExecutor, staffTerminalIds, type PlanActor } from '../../shared/domain/siteOps';
import type { WorkCalendar } from '../../shared/domain/workCalendar';
import { localDate } from '../../shared/domain/workCalendar';
import { actorCan, actorId, actorName, currentUser } from '../auth';
import { emitEvent, FlowError, nowIso, userName } from '../flow/common';
import type { RepairService } from '../mobile/repairs';
import type { WarehouseSetup } from '../warehouse';

export interface SiteDeps {
  calendar(): WorkCalendar;
  /** 具备 site.manage 权限的在职运维主管（无非管理员主管时兜底系统管理员） */
  siteManagerIds(): number[];
  /** 给非用户手机号发短信（院方确认、报修回执） */
  sms(phone: string, title: string, content: string, link: string): void;
  publicBaseUrl(): string;
  recheck(type: 'PURCHASE' | 'SALES', id: number): void;
  repairs: RepairService;
  warehouse: WarehouseSetup;
  logDevice(deviceId: number, description: string): void;
  logRepair(ticketId: number, action: string, description: string): void;
}

export const parseJson = <T,>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export class SiteCore {
  constructor(public db: Database.Database, public deps: SiteDeps) {}

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  me() {
    const u = currentUser();
    if (!u) throw new FlowError(401, '请先登录');
    return u;
  }

  today() {
    return localDate(Date.now());
  }

  /** 当前用户是否具备现场运维管理权限（site.manage，不再依赖单点用户设置） */
  isOpsLead() {
    const me = this.me();
    return me.id === 0 || me.roles.includes('ADMIN') || actorCan('site.manage');
  }

  /** 按日序号的编号：{prefix}-YYYYMMDD-NN */
  dailyNo(table: string, column: string, prefix: string, digits = 2) {
    const day = this.today().replace(/-/g, '');
    const head = `${prefix}-${day}-`;
    // 更正记录等带后缀的编号（如 XC-20261028-001-G1）不参与取号
    const rows = this.db.prepare(`SELECT ${column} AS no FROM ${table} WHERE ${column} LIKE ?`).all(`${head}%`) as any[];
    const n = rows.reduce((max, r) => Math.max(max, Number(/^\d+$/.exec(String(r.no).slice(head.length))?.[0] ?? 0)), 0) + 1;
    return `${head}${String(n).padStart(digits, '0')}`;
  }

  profile(terminalId: number | null | undefined) {
    if (!terminalId) return null;
    const p = this.db.prepare('SELECT * FROM site_profiles WHERE terminal_customer_id = ?').get(terminalId) as any;
    return p ? { ...p, site_staff_ids: parseJson<number[]>(p.site_staff_ids, []), managed_scopes: parseJson<string[]>(p.managed_scopes, []) } : null;
  }

  siteStaff(terminalId: number | null | undefined): number[] {
    return this.profile(terminalId)?.site_staff_ids ?? [];
  }

  /** 默认运维工程师；档案未填时兜底取首位在职运维主管 */
  engineerOf(terminalId: number | null | undefined): number | null {
    const p = this.profile(terminalId);
    if (p?.engineer_id && this.activeUser(p.engineer_id)) return p.engineer_id;
    return this.deps.siteManagerIds()[0] ?? null;
  }

  activeUser(id: number | null | undefined) {
    return Boolean(id && this.db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(id));
  }

  /** 巡查养护计划派给谁：驻场优先 → 默认运维工程师 → 首位在职运维主管（规则见 shared/domain/siteOps.ts planExecutor） */
  planExecutorOf(terminalId: number | null | undefined) {
    return planExecutor(this.profile(terminalId), (id) => this.activeUser(id), this.deps.siteManagerIds()[0] ?? null);
  }

  /** 用户驻场的医院 */
  staffTerminalsOf(userId: number): number[] {
    return staffTerminalIds(userId, this.db.prepare(`SELECT terminal_customer_id, site_staff_ids FROM site_profiles WHERE site_staff_ids IS NOT NULL AND site_staff_ids <> '[]'`).all() as any[]);
  }

  /** 当前操作人（判断能否执行巡查养护计划，规则见 canExecutePlan） */
  planActor(): PlanActor {
    const me = this.me();
    return { id: me.id, opsLead: this.isOpsLead(), staffTerminalIds: this.staffTerminalsOf(me.id) };
  }

  device(idOrSn: number | string) {
    const d = typeof idOrSn === 'number'
      ? (this.db.prepare('SELECT * FROM devices WHERE id = ?').get(idOrSn) as any)
      : (this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(idOrSn) as any);
    if (!d) throw new FlowError(404, '设备不存在');
    return d;
  }

  /** 设备所在终端客户：安装位置 → 销售合同 → 借出中的借出单 */
  terminalOfDevice(d: any): number | null {
    if (d.site_location_id) {
      const loc = this.db.prepare('SELECT terminal_customer_id FROM site_locations WHERE id = ?').get(d.site_location_id) as any;
      if (loc) return loc.terminal_customer_id;
    }
    if (d.sales_contract_id) {
      const c = this.db.prepare('SELECT terminal_customer_id FROM sales_contracts WHERE id = ?').get(d.sales_contract_id) as any;
      if (c?.terminal_customer_id) return c.terminal_customer_id;
    }
    const loan = this.db.prepare(`SELECT terminal_customer_id FROM loan_orders WHERE status = 'ACTIVE' AND device_sn_list LIKE ? ORDER BY id DESC LIMIT 1`).get(`%"${d.serial_number}"%`) as any;
    return loan?.terminal_customer_id ?? null;
  }

  /** 医院（终端客户）：companies 中 type_code = 'TERMINAL_CUSTOMER' 的记录 */
  terminal(id: number | null | undefined): { id: number; name: string } | null {
    if (!id) return null;
    return (this.db.prepare(`SELECT id, name FROM companies WHERE id = ? AND type_code = 'TERMINAL_CUSTOMER'`).get(id) as { id: number; name: string } | undefined) ?? null;
  }

  terminalName(id: number | null | undefined) {
    return id ? (this.terminal(id)?.name ?? `终端客户#${id}`) : '';
  }

  categoryOf(d: any): string {
    return ((this.db.prepare('SELECT device_category FROM products WHERE id = ?').get(d.product_model_id) as any)?.device_category as string) || 'OTHER';
  }

  locationText(locationId: number | null | undefined) {
    if (!locationId) return null;
    const l = this.db.prepare('SELECT * FROM site_locations WHERE id = ?').get(locationId) as any;
    return l ? [l.campus, l.building_floor, l.dept_name, l.spot].filter(Boolean).join(' / ') : null;
  }

  emit(eventType: string, input: { bizType: string; bizId: number; receivers: number[]; urgent?: boolean; payload: Record<string, unknown> }) {
    emitEvent(this.db, eventType, input);
  }

  userName(id: number | null | undefined) {
    return userName(this.db, id ?? null);
  }

  actor() {
    return { id: actorId(), name: actorName() };
  }

  now() {
    return nowIso();
  }
}
