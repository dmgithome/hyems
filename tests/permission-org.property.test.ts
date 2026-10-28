import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  ADMIN_ROLE,
  AMOUNT_FIELDS,
  BUILTIN_ROLES,
  PERMISSION_CODES,
  containsAmountField,
  maskAmounts,
  maskAmountsDeep,
  permissionsOfRoles,
} from '../shared/domain/permissions';
import {
  collectDepartmentTree,
  isRowInScope,
  resolveActingHandler,
  validateDelegation,
  validateManagerAssignment,
  type ScopeContext,
  type ScopeRule,
} from '../shared/domain/org';

const ALL_CODES = Array.from(PERMISSION_CODES);

describe('Property 1: 权限判定为角色并集', () => {
  it('非管理员的权限 = 各角色权限并集', () => {
    fc.assert(
      fc.property(
        fc.array(fc.subarray(ALL_CODES), { minLength: 1, maxLength: 5 }),
        (rolePerms) => {
          const map = new Map<string, Set<string>>(rolePerms.map((perms, i) => [`R${i}`, new Set(perms)]));
          const roles = rolePerms.map((_, i) => `R${i}`);
          const result = permissionsOfRoles(roles, map);
          const expected = new Set(rolePerms.flat());
          expect(Array.from(result).sort()).toEqual(Array.from(expected).sort());
        }
      )
    );
  });

  it('管理员恒拥有全部权限', () => {
    fc.assert(
      fc.property(fc.subarray(['R1', 'R2']), (others) => {
        const result = permissionsOfRoles([ADMIN_ROLE, ...others], new Map());
        expect(result.size).toBe(PERMISSION_CODES.size);
      })
    );
  });

  it('内置角色引用的权限点都在清单内', () => {
    for (const role of BUILTIN_ROLES) {
      if (role.permissions === 'ALL') continue;
      for (const p of role.permissions) expect(PERMISSION_CODES.has(p)).toBe(true);
    }
  });
});

describe('Property 2: 上下级无环', () => {
  it('接受的每一次设置之后，沿上级上溯总能终止', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 12 }),
        fc.array(fc.tuple(fc.nat(), fc.option(fc.nat(), { nil: null })), { maxLength: 40 }),
        (n, ops) => {
          const managerOf = new Map<number, number | null>();
          for (let i = 0; i < n; i++) managerOf.set(i, null);
          for (const [u, m] of ops) {
            const userId = u % n;
            const managerId = m === null ? null : m % n;
            if (validateManagerAssignment(userId, managerId, managerOf).length === 0) {
              managerOf.set(userId, managerId);
            }
          }
          for (let start = 0; start < n; start++) {
            const seen = new Set<number>();
            let cursor: number | null | undefined = start;
            while (cursor !== null && cursor !== undefined) {
              expect(seen.has(cursor)).toBe(false);
              seen.add(cursor);
              cursor = managerOf.get(cursor);
            }
          }
        }
      )
    );
  });

  it('部门树包含根与全部下级', () => {
    const parentOf = new Map<number, number | null>([[1, null], [2, 1], [3, 2], [4, null]]);
    expect(Array.from(collectDepartmentTree(1, parentOf)).sort()).toEqual([1, 2, 3]);
  });
});

const scopeArb: fc.Arbitrary<ScopeRule> = fc.oneof(
  fc.constant<ScopeRule>({ scope_type: 'ALL' }),
  fc.constant<ScopeRule>({ scope_type: 'SELF' }),
  fc.constant<ScopeRule>({ scope_type: 'DEPT' }),
  fc.constant<ScopeRule>({ scope_type: 'DEPT_TREE' }),
  fc.integer({ min: 1, max: 4 }).map<ScopeRule>((ref) => ({ scope_type: 'CUSTOMER', ref_id: ref })),
  fc.integer({ min: 1, max: 4 }).map<ScopeRule>((ref) => ({ scope_type: 'TERMINAL_CUSTOMER', ref_id: ref }))
);
const rowArb = fc.record({
  created_by_id: fc.integer({ min: 1, max: 6 }),
  owner_id: fc.integer({ min: 1, max: 6 }),
  customer_id: fc.integer({ min: 1, max: 4 }),
  terminal_customer_id: fc.integer({ min: 1, max: 4 }),
  contract_key: fc.integer({ min: 1, max: 8 }).map((n) => `SALES:${n}`),
});

describe('Property 3: 数据范围为并集且经办可见', () => {
  it('多条范围的结果 = 各条单独结果的并集 ∪ 经办', () => {
    fc.assert(
      fc.property(
        fc.array(scopeArb, { maxLength: 4 }),
        fc.array(rowArb, { maxLength: 20 }),
        fc.subarray(['SALES:1', 'SALES:2', 'SALES:3']),
        (scopes, rows, handled) => {
          const base = {
            userId: 1,
            deptUserIds: new Set([1, 2]),
            deptTreeUserIds: new Set([1, 2, 3]),
            handledContracts: new Set(handled),
          };
          const ctx: ScopeContext = { ...base, scopes };
          for (const row of rows) {
            const combined = isRowInScope('SALES_CONTRACT', row, ctx);
            const union =
              scopes.some((s) => isRowInScope('SALES_CONTRACT', row, { ...base, scopes: [s], handledContracts: new Set() })) ||
              handled.includes(row.contract_key);
            expect(combined).toBe(union);
          }
        }
      )
    );
  });

  it('采购合同不受客户、终端客户范围影响', () => {
    const ctx: ScopeContext = {
      userId: 1, deptUserIds: new Set(), deptTreeUserIds: new Set(),
      scopes: [{ scope_type: 'CUSTOMER', ref_id: 1 }, { scope_type: 'TERMINAL_CUSTOMER', ref_id: 1 }],
    };
    expect(isRowInScope('PURCHASE_CONTRACT', { customer_id: 1, terminal_customer_id: 1, created_by_id: 9 }, ctx)).toBe(false);
  });
});

describe('Property 4: 代理解析', () => {
  const iso = (d: number) => new Date(Date.UTC(2026, 0, 1) + d * 3600_000).toISOString();
  it('有效代理期内为代理人，否则为本人', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 50 }), fc.integer({ min: 0, max: 200 }), (start, len, t) => {
        const d = { user_id: 1, delegate_user_id: 2, start_at: iso(start), end_at: iso(start + len), status: 'ACTIVE' };
        const expected = t >= start && t < start + len ? 2 : 1;
        expect(resolveActingHandler(1, iso(t), [d])).toBe(expected);
        expect(resolveActingHandler(1, iso(t), [{ ...d, status: 'CANCELLED' }])).toBe(1);
      })
    );
  });

  it('禁止代理链：代理人同时段已有代理时拒绝', () => {
    const existing = [{ user_id: 2, delegate_user_id: 3, start_at: iso(0), end_at: iso(10), status: 'ACTIVE' }];
    expect(validateDelegation({ user_id: 1, delegate_user_id: 2, start_at: iso(5), end_at: iso(20) }, existing).length).toBeGreaterThan(0);
    expect(validateDelegation({ user_id: 1, delegate_user_id: 2, start_at: iso(10), end_at: iso(20) }, existing)).toEqual([]);
    expect(validateDelegation({ user_id: 1, delegate_user_id: 1, start_at: iso(0), end_at: iso(1) }, []).length).toBeGreaterThan(0);
    expect(validateDelegation({ user_id: 1, delegate_user_id: 2, start_at: iso(5), end_at: iso(5) }, []).length).toBeGreaterThan(0);
  });
});

describe('Property 6: 金额脱敏完整', () => {
  it('maskAmounts 只置空清单字段，其余不变', () => {
    const entities = Object.keys(AMOUNT_FIELDS);
    fc.assert(
      fc.property(
        fc.constantFrom(...entities),
        fc.dictionary(fc.constantFrom('id', 'contract_no', 'quantity', 'name', 'total_amount', 'unit_price', 'amount', 'paid_amount'), fc.oneof(fc.integer(), fc.string())),
        (entity, row) => {
          const masked = maskAmounts(entity, row, false);
          for (const [k, v] of Object.entries(row)) {
            if (AMOUNT_FIELDS[entity].includes(k)) expect(masked[k]).toBeNull();
            else expect(masked[k]).toEqual(v);
          }
          expect(maskAmounts(entity, row, true)).toBe(row);
        }
      )
    );
  });

  it('maskAmountsDeep 递归处理嵌套明细，且有权限时原样返回', () => {
    const contract = { id: 1, total_amount: 100, lines: [{ quantity: 2, unit_price: 50, amount: 100 }], stats: { pendingPaymentAmount: 9 } };
    const masked = maskAmountsDeep(contract, false);
    expect(masked).toEqual({ id: 1, total_amount: null, lines: [{ quantity: 2, unit_price: null, amount: null }], stats: { pendingPaymentAmount: null } });
    expect(maskAmountsDeep(contract, true)).toBe(contract);
  });

  it('containsAmountField 识别嵌套金额、忽略空值', () => {
    expect(containsAmountField({ name: 'a', lines: [{ quantity: 1, unit_price: 3 }] })).toBe(true);
    expect(containsAmountField({ name: 'a', total_amount: null, lines: [{ quantity: 1 }] })).toBe(false);
  });
});
