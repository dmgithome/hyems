// --------------------------------------------
// 组织规则：上下级防环、部门防环、代理解析、数据范围判定（纯函数）
// --------------------------------------------
import type { DataScopeType } from './permissions';

export interface RuleViolation {
  field: string;
  message: string;
}

/**
 * 把 userId 的上级设为 managerId 是否合法：不能是自己，也不能是自己的（间接）下级。
 * managerOf：当前每个用户的直属上级（不含本次修改）。
 */
export function validateManagerAssignment(
  userId: number,
  managerId: number | null | undefined,
  managerOf: ReadonlyMap<number, number | null | undefined>
): RuleViolation[] {
  if (managerId === null || managerId === undefined) return [];
  if (managerId === userId) return [{ field: 'manager_id', message: '不能把自己设为上级' }];
  const seen = new Set<number>();
  let cursor: number | null | undefined = managerId;
  while (cursor !== null && cursor !== undefined) {
    if (cursor === userId) return [{ field: 'manager_id', message: '不能把下级设为上级' }];
    if (seen.has(cursor)) break; // 既有数据已成环时停止，避免死循环
    seen.add(cursor);
    cursor = managerOf.get(cursor) ?? null;
  }
  return [];
}

/** 部门上级不能是自己或自己的下级部门 */
export function validateDepartmentParent(
  deptId: number | null,
  parentId: number | null | undefined,
  parentOf: ReadonlyMap<number, number | null | undefined>
): RuleViolation[] {
  if (parentId === null || parentId === undefined || deptId === null) return [];
  if (parentId === deptId) return [{ field: 'parent_id', message: '不能把自己设为上级部门' }];
  const seen = new Set<number>();
  let cursor: number | null | undefined = parentId;
  while (cursor !== null && cursor !== undefined) {
    if (cursor === deptId) return [{ field: 'parent_id', message: '不能把下级部门设为上级部门' }];
    if (seen.has(cursor)) break;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return [];
}

/** 部门及其全部下级部门 */
export function collectDepartmentTree(rootId: number, parentOf: ReadonlyMap<number, number | null | undefined>): Set<number> {
  const children = new Map<number, number[]>();
  for (const [id, parent] of parentOf) {
    if (parent === null || parent === undefined) continue;
    const list = children.get(parent) ?? [];
    list.push(id);
    children.set(parent, list);
  }
  const result = new Set<number>([rootId]);
  const queue = [rootId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of children.get(current) ?? []) {
      if (!result.has(child)) {
        result.add(child);
        queue.push(child);
      }
    }
  }
  return result;
}

export interface DelegationLike {
  id?: number;
  user_id: number;
  delegate_user_id: number;
  start_at: string;
  end_at: string;
  status: string;
}

export const isDelegationActiveAt = (d: DelegationLike, at: string) =>
  d.status === 'ACTIVE' && d.start_at <= at && at < d.end_at;

/** 当前实际处理人：代理期内为代理人，否则为本人。只解析一层（禁止代理链）。 */
export function resolveActingHandler(userId: number, at: string, delegations: DelegationLike[]): number {
  const active = delegations.find((d) => d.user_id === userId && isDelegationActiveAt(d, at));
  return active ? active.delegate_user_id : userId;
}

const overlaps = (a: { start_at: string; end_at: string }, b: { start_at: string; end_at: string }) =>
  a.start_at < b.end_at && b.start_at < a.end_at;

/** 新代理是否合法：时间顺序、不代理给自己、代理人同时段没有自己的代理、本人同时段没有其他代理 */
export function validateDelegation(
  input: { user_id: number; delegate_user_id: number; start_at: string; end_at: string },
  existing: DelegationLike[]
): RuleViolation[] {
  const violations: RuleViolation[] = [];
  if (!input.start_at || !input.end_at) {
    violations.push({ field: 'start_at', message: '请填写代理开始和结束时间' });
    return violations;
  }
  if (input.end_at <= input.start_at) violations.push({ field: 'end_at', message: '结束时间必须晚于开始时间' });
  if (input.user_id === input.delegate_user_id) violations.push({ field: 'delegate_user_id', message: '不能代理给自己' });
  const active = existing.filter((d) => d.status === 'ACTIVE');
  if (active.some((d) => d.user_id === input.delegate_user_id && overlaps(d, input))) {
    violations.push({ field: 'delegate_user_id', message: '代理人在该时段已设置了自己的代理' });
  }
  if (active.some((d) => d.delegate_user_id === input.user_id && overlaps(d, input))) {
    violations.push({ field: 'user_id', message: '你在该时段正在代理他人，不能再设置代理' });
  }
  if (active.some((d) => d.user_id === input.user_id && overlaps(d, input))) {
    violations.push({ field: 'start_at', message: '该时段已有代理设置' });
  }
  return violations;
}

// --------------------------------------------
// 数据范围
// --------------------------------------------
export type ScopedEntity =
  | 'PURCHASE_CONTRACT'
  | 'SALES_CONTRACT'
  | 'DEVICE'
  | 'REPAIR'
  | 'RETURN'
  | 'LOAN'
  | 'LOAN_CONTRACT'
  | 'ONE_TIME_PURCHASE'
  | 'IMPROVEMENT'
  | 'STOCK_DOCUMENT';

export interface ScopeRule {
  scope_type: DataScopeType;
  ref_id?: number | null;
}

export interface ScopeContext {
  userId: number;
  scopes: ScopeRule[];
  /** 本部门全部用户（DEPT） */
  deptUserIds: ReadonlySet<number>;
  /** 本部门及下级部门全部用户（DEPT_TREE） */
  deptTreeUserIds: ReadonlySet<number>;
  /** 我经办过的合同（S2 流程任务处理人等）："PURCHASE:12"、"SALES:8" */
  handledContracts?: ReadonlySet<string>;
}

/** 判定所需的行字段（各实体取其中适用的） */
export interface ScopedRow {
  created_by_id?: number | null;
  owner_id?: number | null;
  /** 当前处理人（维修工单的处理工程师）：与负责人同样算“我的” */
  handler_id?: number | null;
  customer_id?: number | null;
  terminal_customer_id?: number | null;
  /** 设备、库存单据等通过合同判定 */
  purchase_contract_visible?: boolean;
  sales_contract_visible?: boolean;
  sales_customer_id?: number | null;
  sales_terminal_customer_id?: number | null;
  contract_key?: string | null;
}

const isMine = (row: ScopedRow, userId: number) => row.created_by_id === userId || row.owner_id === userId || row.handler_id === userId;
const isInUserSet = (row: ScopedRow, users: ReadonlySet<number>) =>
  (row.created_by_id != null && users.has(row.created_by_id)) || (row.owner_id != null && users.has(row.owner_id)) || (row.handler_id != null && users.has(row.handler_id));

function matchesScope(entity: ScopedEntity, row: ScopedRow, scope: ScopeRule, ctx: ScopeContext): boolean {
  const viaContract = entity === 'DEVICE' || entity === 'STOCK_DOCUMENT';
  switch (scope.scope_type) {
    case 'ALL':
      return true;
    case 'SELF':
      return viaContract ? Boolean(row.purchase_contract_visible || row.sales_contract_visible) : isMine(row, ctx.userId);
    case 'DEPT':
      return viaContract ? Boolean(row.purchase_contract_visible || row.sales_contract_visible) : isInUserSet(row, ctx.deptUserIds);
    case 'DEPT_TREE':
      return viaContract ? Boolean(row.purchase_contract_visible || row.sales_contract_visible) : isInUserSet(row, ctx.deptTreeUserIds);
    case 'CUSTOMER':
      if (entity === 'PURCHASE_CONTRACT' || entity === 'ONE_TIME_PURCHASE') return false;
      if (viaContract) return row.sales_customer_id != null && row.sales_customer_id === scope.ref_id;
      return row.customer_id != null && row.customer_id === scope.ref_id;
    case 'TERMINAL_CUSTOMER':
      if (entity === 'PURCHASE_CONTRACT' || entity === 'ONE_TIME_PURCHASE') return false;
      if (viaContract) return row.sales_terminal_customer_id != null && row.sales_terminal_customer_id === scope.ref_id;
      return row.terminal_customer_id != null && row.terminal_customer_id === scope.ref_id;
    default:
      return false;
  }
}

/** 数据范围可见：各条范围取并集，再并上“我经办过的合同” */
export function isRowInScope(entity: ScopedEntity, row: ScopedRow, ctx: ScopeContext): boolean {
  if (ctx.scopes.some((s) => matchesScope(entity, row, s, ctx))) return true;
  if (row.contract_key && ctx.handledContracts?.has(row.contract_key)) return true;
  return false;
}

// --------------------------------------------
// 账号规则
// --------------------------------------------
/** 密码至少 8 位，同时包含字母和数字 */
export function validatePasswordStrength(password: unknown): RuleViolation[] {
  const value = typeof password === 'string' ? password : '';
  if (value.length < 8) return [{ field: 'password', message: '密码至少 8 位' }];
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return [{ field: 'password', message: '密码需同时包含字母和数字' }];
  return [];
}

/** 中国大陆手机号 */
export function validateMobile(mobile: unknown): RuleViolation[] {
  const value = typeof mobile === 'string' ? mobile.trim() : '';
  if (!/^1\d{10}$/.test(value)) return [{ field: 'mobile', message: '请填写 11 位手机号' }];
  return [];
}

/** 角色编码：大写字母开头，大写字母、数字、下划线 */
export function validateRoleCode(code: unknown): RuleViolation[] {
  const value = typeof code === 'string' ? code.trim() : '';
  if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(value)) return [{ field: 'code', message: '角色编码需为大写字母、数字、下划线，2～32 位' }];
  return [];
}
