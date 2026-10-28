import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  DEFAULT_WORK_CALENDAR,
  addWorkHours,
  computeDue,
  isWorkday,
  nextWorkdayStart,
  workHoursBetween,
  type WorkCalendar,
} from '../shared/domain/workCalendar';
import {
  buildKeyContent,
  computeProgress,
  decideResubmit,
  evaluateAutoCondition,
  isStepDone,
  isStuck,
  resolveStepHandlers,
  shouldAutoPass,
  validateFlowConfig,
  type FlowStepConfig,
  type TaskStatus,
} from '../shared/domain/contractFlow';

const cal: WorkCalendar = {
  ...DEFAULT_WORK_CALENDAR,
  // 2026-10-01 国庆放假，2026-10-10（周六）调休上班
  overrides: { '2026-10-01': false, '2026-10-02': false, '2026-10-10': true },
};

describe('Property 6: 工作时长可逆', () => {
  it('workHoursBetween(t, addWorkHours(t, h)) = h', () => {
    const start = Date.UTC(2026, 8, 25);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40 * 24 * 60 }).map((m) => start + m * 60_000),
        fc.double({ min: 0, max: 80, noNaN: true }),
        (t, h) => {
          const end = addWorkHours(t, h, cal);
          expect(Math.abs(workHoursBetween(t, end, cal) - h)).toBeLessThan(1 / 60);
        }
      )
    );
  });

  it('午休、周末、节假日不计时，调休上班计时', () => {
    // 2026-09-30（周三）17:00 东八区 = 09:00Z；加 2 个工作小时：节后 10-08 不是第一天，10-01/02 放假，10-03/04 周末
    const t = Date.parse('2026-09-30T09:00:00Z');
    const end = addWorkHours(t, 2, cal);
    // 周三 17:00-18:00 1 小时；10-01、10-02 放假；10-03（周六）、10-04（周日）休息；10-05（周一）09:00 起再 1 小时
    expect(end.toISOString()).toBe('2026-10-05T02:00:00.000Z');
    expect(isWorkday('2026-10-10', cal)).toBe(true);
    expect(isWorkday('2026-10-11', cal)).toBe(false);
    // 午休：11:00 起 2 小时 → 跨过 12:00-13:30，结束于 14:30
    expect(addWorkHours(Date.parse('2026-10-12T03:00:00Z'), 2, cal).toISOString()).toBe('2026-10-12T06:30:00.000Z');
  });

  it('1 工作日 = 7.5 工作小时；预警为时限的 80%；下一工作日上班时刻', () => {
    const arrived = '2026-10-12T01:00:00.000Z'; // 周一 09:00
    const due = computeDue(arrived, { time_limit: 1, time_unit: 'WORK_DAY' }, cal)!;
    expect(due.due_at).toBe('2026-10-12T10:00:00.000Z'); // 18:00
    expect(workHoursBetween(arrived, due.warn_at, cal)).toBeCloseTo(6, 5);
    expect(nextWorkdayStart('2026-10-09T10:00:00.000Z', cal).toISOString()).toBe('2026-10-10T01:00:00.000Z');
    expect(computeDue(arrived, { time_unit: 'CONTRACT_DATE', due_date_field: 'delivery_deadline' }, cal, {})).toBeNull();
  });
});

const baseStep = (over: Partial<FlowStepConfig>): FlowStepConfig => ({
  seq: 1, name: '审批', kind: 'APPROVE', handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY',
  overdue_action: 'REMIND', enabled: true, ...over,
});

describe('Property 1: 配置合法', () => {
  const active = new Set([1, 2, 3]);
  const kindArb = fc.constantFrom<'APPROVE' | 'HANDLE' | 'AUTO'>('APPROVE', 'HANDLE', 'AUTO');

  it('接受当且仅当：有审批环节、审批在前、人员在职、时限为正、条件适用', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({
          kind: kindArb,
          user: fc.constantFrom(1, 2, 3, 9),
          limit: fc.constantFrom(null, 0, 2, -1),
          cond: fc.constantFrom('INBOUND_ALL', 'OUTBOUND_ALL', 'INVOICE_ALL'),
        }), { minLength: 1, maxLength: 6 }),
        (specs) => {
          const steps = specs.map((s, i) => baseStep({
            seq: i + 1, name: `环节${i + 1}`, kind: s.kind,
            handler_type: 'USERS', handler_user_ids: [s.user],
            time_limit: s.limit, time_unit: s.limit === null ? null : 'WORK_HOUR',
            auto_condition: s.kind === 'AUTO' ? s.cond : null,
          }));
          const firstNonApprove = steps.findIndex((s) => s.kind !== 'APPROVE');
          const expectedOk =
            steps.some((s) => s.kind === 'APPROVE') &&
            (firstNonApprove === -1 || steps.slice(firstNonApprove).every((s) => s.kind !== 'APPROVE')) &&
            steps.every((s) => active.has(s.handler_user_ids[0])) &&
            steps.every((s) => s.time_limit === null || (s.time_limit as number) > 0) &&
            steps.every((s) => s.kind !== 'AUTO' || s.auto_condition !== 'OUTBOUND_ALL');
          expect(validateFlowConfig('PURCHASE', steps, { activeUserIds: active }).length === 0).toBe(expectedOk);
        }
      )
    );
  });

  it('按合同日期只用于自动环节；超时转交需接手人', () => {
    const active2 = new Set([1]);
    expect(validateFlowConfig('PURCHASE', [baseStep({ time_unit: 'CONTRACT_DATE', due_date_field: 'delivery_deadline' })], { activeUserIds: active2 }).length).toBeGreaterThan(0);
    expect(validateFlowConfig('PURCHASE', [baseStep({ time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'FORWARD', forward_to_type: 'USER', forward_to_user_id: 5 })], { activeUserIds: active2 }).length).toBeGreaterThan(0);
    expect(validateFlowConfig('PURCHASE', [baseStep({ time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'FORWARD', forward_to_type: 'HANDLER_MANAGER', forward_after_work_hours: 7.5 })], { activeUserIds: active2 })).toEqual([]);
  });
});

describe('Property 2: 处理人永不为空、永不为停用人员', () => {
  it('任意人员状态、代理、上下级组合下返回非空的在职处理人', () => {
    fc.assert(
      fc.property(
        fc.subarray([1, 2, 3, 4, 5, 6]),
        fc.constantFrom<'USERS' | 'OWNER' | 'SUBMITTER_MANAGER'>('USERS', 'OWNER', 'SUBMITTER_MANAGER'),
        fc.subarray([1, 2, 3, 4, 5, 6]),
        fc.array(fc.tuple(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 })), { maxLength: 3 }),
        fc.option(fc.integer({ min: 1, max: 6 }), { nil: null }),
        fc.option(fc.integer({ min: 1, max: 6 }), { nil: null }),
        (activeList, handlerType, configured, delegationPairs, owner, manager) => {
          const active = new Set([...activeList, 99]);
          const { handlers } = resolveStepHandlers(
            { handler_type: handlerType, handler_user_ids: configured },
            {
              ownerId: owner, submitterId: 1, managerOf: new Map([[1, manager]]), activeUserIds: active,
              delegations: delegationPairs.map(([u, d]) => ({ user_id: u, delegate_user_id: d, start_at: '2026-01-01T00:00:00Z', end_at: '2027-01-01T00:00:00Z', status: 'ACTIVE' })),
              adminIds: [99], at: '2026-06-01T00:00:00Z',
            }
          );
          expect(handlers.length).toBeGreaterThan(0);
          for (const h of handlers) expect(active.has(h.handler_id)).toBe(true);
        }
      )
    );
  });

  it('代理期内交给代理人并保留原处理人', () => {
    const r = resolveStepHandlers(
      { handler_type: 'USERS', handler_user_ids: [2] },
      {
        ownerId: null, submitterId: 1, managerOf: new Map(), activeUserIds: new Set([1, 2, 3]),
        delegations: [{ user_id: 2, delegate_user_id: 3, start_at: '2026-01-01T00:00:00Z', end_at: '2027-01-01T00:00:00Z', status: 'ACTIVE' }],
        adminIds: [1], at: '2026-06-01T00:00:00Z',
      }
    );
    expect(r).toEqual({ handlers: [{ handler_id: 3, principal_id: 2 }], noHandler: false });
  });
});

describe('Property 3: 自动通过', () => {
  it('仅发起人、或与上一审批环节同一单人时自动通过，其余不通过', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 3 }),
        fc.option(fc.uniqueArray(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 2 }), { nil: null }),
        fc.constantFrom<'APPROVE' | 'HANDLE' | 'AUTO'>('APPROVE', 'HANDLE', 'AUTO'),
        (handlers, prev, kind) => {
          const result = shouldAutoPass(kind, handlers, 1, prev);
          const expected = kind !== 'APPROVE'
            ? null
            : handlers.length === 1 && handlers[0] === 1
              ? 'SUBMITTER'
              : handlers.length === 1 && prev && prev.length === 1 && prev[0] === handlers[0]
                ? 'SAME_AS_PREVIOUS'
                : null;
          expect(result).toBe(expected);
        }
      )
    );
  });
});

describe('Property 5: 续审', () => {
  it('退回 / 撤回后内容未变从原环节继续，变了或不同意后开新一轮', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'RETURNED' | 'WITHDRAWN' | 'REJECTED' | 'REVOKED'>('RETURNED', 'WITHDRAWN', 'REJECTED', 'REVOKED'),
        fc.boolean(),
        fc.integer({ min: 1, max: 5 }),
        (status, same, seq) => {
          const prevHash = 'a';
          const decision = decideResubmit({ status, key_hash: prevHash, resume_seq: seq }, same ? 'a' : 'b');
          if ((status === 'RETURNED' || status === 'WITHDRAWN') && same) expect(decision).toEqual({ mode: 'RESUME', seq });
          else expect(decision).toEqual({ mode: 'NEW_ROUND' });
        }
      )
    );
  });

  it('关键内容与明细顺序无关、与无关字段无关', () => {
    const a = buildKeyContent({ partner_id: 1, adjustment_amount: 0, total_amount: 300, lines: [{ id: 1, product_model_id: 2, quantity: 1, unit_price: 100 }, { id: 2, product_model_id: 1, quantity: 2, unit_price: 100 }] });
    const b = buildKeyContent({ partner_id: 1, adjustment_amount: 0, total_amount: 300, lines: [{ id: 2, product_model_id: 1, quantity: 2, unit_price: 100 }, { id: 1, product_model_id: 2, quantity: 1, unit_price: 100 }] });
    const c = buildKeyContent({ partner_id: 1, adjustment_amount: 0, total_amount: 300, lines: [{ id: 2, product_model_id: 1, quantity: 2, unit_price: 100.01 }, { id: 1, product_model_id: 2, quantity: 1, unit_price: 100 }] });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('环节完成与自动条件', () => {
  const st = (...s: TaskStatus[]) => s.map((status) => ({ status }));
  it('任一人 / 全部人', () => {
    expect(isStepDone('APPROVE', 'ANY', st('PENDING', 'DONE'))).toBe(true);
    expect(isStepDone('APPROVE', 'ALL', st('PENDING', 'DONE'))).toBe(false);
    expect(isStepDone('APPROVE', 'ALL', st('TRANSFERRED', 'DONE', 'OFFLINE'))).toBe(true);
    expect(isStepDone('HANDLE', 'ANY', st('SKIPPED'))).toBe(true);
    expect(isStepDone('AUTO', 'ANY', st('PENDING'))).toBe(false);
  });

  it('付款比例按分计算', () => {
    const facts = { planned_quantity: 2, executed_quantity: 2, total_amount: 1000, paid_amount: 950, received_amount: 0, invoiced_amount: 0, dates: { warranty_end_date: '2026-10-01' }, today: '2026-10-28' };
    expect(evaluateAutoCondition('PAID_RATIO', '95', facts)).toBe(true);
    expect(evaluateAutoCondition('PAID_RATIO', '100', facts)).toBe(false);
    expect(evaluateAutoCondition('INBOUND_ALL', null, facts)).toBe(true);
    expect(evaluateAutoCondition('DATE_REACHED', 'warranty_end_date', facts)).toBe(true);
    expect(evaluateAutoCondition('DATE_REACHED', 'delivery_deadline', facts)).toBe(false);
  });
});

describe('Property 12: 卡住与进度', () => {
  it('卡住 ⇔ 预警 / 超时或退回滞留超过阈值；完成数不超过总数', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<'OK' | 'WARN' | 'OVERDUE'>('OK', 'WARN', 'OVERDUE'), { maxLength: 3 }),
        fc.option(fc.double({ min: 0, max: 40, noNaN: true }), { nil: null }),
        fc.array(fc.boolean(), { maxLength: 12 }),
        (slas, returned, done) => {
          const r = isStuck({ slas, returnedWorkHours: returned, returnedThresholdHours: 15 });
          expect(r.stuck).toBe(slas.some((s) => s !== 'OK') || (returned !== null && returned >= 15));
          const p = computeProgress(done);
          expect(p.done).toBeLessThanOrEqual(p.total);
          if (done.every(Boolean)) expect(p.done).toBe(p.total);
        }
      )
    );
  });
});
