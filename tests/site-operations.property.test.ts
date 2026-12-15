import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { DEFAULT_WORK_CALENDAR } from '../shared/domain/workCalendar';
import {
  deviceWarrantyEnd,
  evaluateCheckItem,
  examResult,
  generateDateInPeriod,
  gradeQuiz,
  nextOperationStatus,
  periodKey,
  planKey,
  PLANNABLE_STATUSES,
  resolveDueDate,
  ruleGeneratesOn,
  scoresFromQuizRatio,
  selectQuizQuestions,
  signinOpen,
  tokenUsable,
  trainingTraceSummary,
  validateCheckResults,
  validateConclusion,
  validateQuizQuestions,
  validateSopGuide,
  validateSpdCheck,
  validateTrial,
  type OperationStatus,
} from '../shared/domain/siteOps';
import { DEFAULT_SLA, escalationStage, LEVEL1_KEYWORDS, predictLevel, repairSlaState } from '../shared/domain/repairSla';
import { assessCustomer, CELL_RANK, monthlyMetrics, type AssessmentFacts, type MonthlyInput } from '../shared/domain/assessment';
import { CHECK_ITEM_SEEDS, EXAM_ITEM_SEEDS, LEVEL_RULE_SEEDS, QUIZ_QUESTION_SEEDS, SOP_GUIDE_SEEDS } from '../shared/domain/siteSeeds';

const cal = DEFAULT_WORK_CALENDAR;
const dateArb = fc.date({ min: new Date('2026-01-01T00:00:00Z'), max: new Date('2027-12-31T00:00:00Z'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));

describe('Property 1: 计划生成幂等且只覆盖有效设备', () => {
  // 模拟计划生成：按规则、日期、设备运行状态插入唯一键
  const generate = (plans: Map<string, number>, devices: Array<{ id: number; status: OperationStatus }>, date: string) => {
    for (const rule of [{ kind: 'MONTHLY', freq: 'MONTHLY' as const, gen: 'M1' }, { kind: 'QUARTERLY', freq: 'QUARTERLY' as const, gen: 'QEND_M1' }]) {
      const genDate = generateDateInPeriod(rule.gen, date);
      if (!genDate || genDate > date) continue;
      for (const d of devices) {
        if (!PLANNABLE_STATUSES.includes(d.status)) continue;
        const k = planKey(d.id, rule.kind, periodKey(rule.freq, date));
        if (!plans.has(k)) plans.set(k, d.id);
      }
    }
  };
  it('任意设备集合、状态与重复执行：同一设备同一类别同一周期最多一条；停用 / 撤出 / 待安装不生成', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<OperationStatus>('PENDING_INSTALL', 'TRIAL', 'IN_USE', 'SUSPENDED', 'WITHDRAWN'), { minLength: 1, maxLength: 12 }),
        fc.array(dateArb, { minLength: 1, maxLength: 20 }),
        (statuses, dates) => {
          const devices = statuses.map((status, i) => ({ id: i + 1, status }));
          const plans = new Map<string, number>();
          for (const d of [...dates, ...dates]) generate(plans, devices, d);
          const keys = Array.from(plans.keys());
          expect(new Set(keys).size).toBe(keys.length);
          for (const id of plans.values()) expect(PLANNABLE_STATUSES).toContain(devices[id - 1].status);
        }
      )
    );
  });

  it('生成规则与截止日：M1 / QEND_M1 / MM-DD；截止遇非工作日提前', () => {
    expect(ruleGeneratesOn('M1', '2026-11-01')).toBe(true);
    expect(ruleGeneratesOn('QEND_M1', '2026-11-01')).toBe(false);
    expect(ruleGeneratesOn('QEND_M1', '2026-12-01')).toBe(true);
    expect(ruleGeneratesOn('10-01', '2026-10-01')).toBe(true);
    expect(resolveDueDate('M25', '2026-10-01', cal)).toBe('2026-10-23'); // 25 日是周日 → 前一个工作日（周五 23 日）
    expect(resolveDueDate('QEND_LAST_WORKDAY', '2026-12-01', cal)).toBe('2026-12-31');
    expect(resolveDueDate('12-15', '2026-10-01', cal)).toBe('2026-12-15');
    expect(periodKey('QUARTERLY', '2026-11-20')).toBe('2026Q4');
  });

  it('运行状态由单据驱动：只有试运行 → 在用；在用才能撤销验收；停用后恢复为在用', () => {
    expect(nextOperationStatus(null, 'SHIPPED')).toEqual({ status: 'PENDING_INSTALL' });
    expect(nextOperationStatus('PENDING_INSTALL', 'ACCEPTED')).toHaveProperty('error');
    expect(nextOperationStatus('TRIAL', 'ACCEPTED')).toEqual({ status: 'IN_USE' });
    expect(nextOperationStatus('IN_USE', 'ACCEPT_REVOKED')).toEqual({ status: 'TRIAL' });
    expect(nextOperationStatus('IN_USE', 'SUSPEND')).toEqual({ status: 'SUSPENDED' });
    expect(nextOperationStatus('SUSPENDED', 'RESUME')).toEqual({ status: 'IN_USE' });
    expect(nextOperationStatus('IN_USE', 'SHIP_REVERSED')).toHaveProperty('error');
  });
});

describe('Property 2: 时限计算', () => {
  it('达标只取决于报修到响应 / 到场的自然时长；恢复用时 = 总时长 − 挂起 ≥ 0', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 * 24 * 60 }), fc.integer({ min: 0, max: 10 * 24 * 60 }), fc.integer({ min: 0, max: 20 * 24 * 60 }),
        fc.integer({ min: 0, max: 30 * 24 * 60 }), fc.boolean(),
        (respondMin, onsiteMin, recoverMin, holdMin, needOnsite) => {
          const base = Date.parse('2026-10-28T01:00:00.000Z');
          const t = {
            reported_at: new Date(base).toISOString(),
            responded_at: new Date(base + respondMin * 60_000).toISOString(),
            need_onsite: needOnsite,
            onsite_at: new Date(base + onsiteMin * 60_000).toISOString(),
            recovered_at: new Date(base + recoverMin * 60_000).toISOString(),
            hold_minutes: holdMin,
          };
          const s = repairSlaState(t, DEFAULT_SLA, new Date(base + 40 * 86_400_000), cal);
          expect(s.response.met).toBe(respondMin <= 120);
          if (needOnsite) expect(s.onsite.met).toBe(onsiteMin <= 48 * 60);
          else expect(s.onsite.due).toBeNull();
          expect(s.recovery_minutes).toBe(Math.max(0, recoverMin - holdMin));
          expect(s.recovery_minutes).toBeGreaterThanOrEqual(0);
        }
      )
    );
  });

  it('未响应：到期前为空、超时为否；超时升级运维负责人，再过 2 小时升级部门负责人', () => {
    const t = { reported_at: '2026-10-28T01:00:00.000Z' };
    expect(repairSlaState(t, DEFAULT_SLA, '2026-10-28T02:00:00.000Z', cal).response.met).toBeNull();
    expect(repairSlaState(t, DEFAULT_SLA, '2026-10-28T03:30:00.000Z', cal).response).toMatchObject({ met: false, overdue_minutes: 30 });
    expect(escalationStage(t, DEFAULT_SLA, '2026-10-28T02:59:00.000Z')).toBe(0);
    expect(escalationStage(t, DEFAULT_SLA, '2026-10-28T03:01:00.000Z')).toBe(1);
    expect(escalationStage(t, DEFAULT_SLA, '2026-10-28T05:01:00.000Z')).toBe(2);
    expect(escalationStage({ ...t, responded_at: '2026-10-28T09:00:00.000Z' }, DEFAULT_SLA, '2026-10-29T00:00:00.000Z')).toBe(0);
    // 正在挂起：恢复用时扣除挂起至今
    const held = repairSlaState({ ...t, hold_started_at: '2026-10-28T02:00:00.000Z' }, DEFAULT_SLA, '2026-10-28T05:00:00.000Z', cal);
    expect(held.recovery_minutes).toBe(60);
    expect(held.on_hold).toBe(true);
  });
});

describe('Property 3: 分级确定', () => {
  it('结果确定；冒烟、异味、进水恒为一级；未命中规则为二级', () => {
    fc.assert(
      fc.property(fc.constantFrom('GZ', 'GW', 'DW', 'HJ', 'SJ', 'JQ', 'OTHER'), fc.string({ maxLength: 8 }), fc.option(fc.constantFrom(...LEVEL1_KEYWORDS)), (cat, sym, danger) => {
        const symptom = danger ? `${sym}${danger}` : sym;
        const a = predictLevel(cat, symptom, LEVEL_RULE_SEEDS);
        expect(predictLevel(cat, symptom, LEVEL_RULE_SEEDS)).toBe(a);
        if (danger) expect(a).toBe(1);
        else if (!LEVEL_RULE_SEEDS.some((r) => r.symptom === symptom.trim())) expect(a).toBe(2);
      })
    );
    expect(predictLevel('SJ', '温度报警', LEVEL_RULE_SEEDS)).toBe(1);
    expect(predictLevel('GZ', '温度报警', LEVEL_RULE_SEEDS)).toBe(2);
    expect(predictLevel('GZ', '其他', LEVEL_RULE_SEEDS)).toBe(3);
    expect(predictLevel('GZ', '其他', LEVEL_RULE_SEEDS, '设备冒烟了')).toBe(1);
  });
});

describe('Property 4: 确认链接', () => {
  it('只能用一次；过期不可用', () => {
    fc.assert(
      fc.property(fc.constantFrom('SENT', 'CONFIRMED', 'OBJECTED', 'UNCONFIRMED_CLOSED', 'EXPIRED'), fc.integer({ min: -10, max: 10 }), (status, days) => {
        const now = '2026-10-28T00:00:00.000Z';
        const expires = new Date(Date.parse(now) + days * 86_400_000).toISOString();
        const r = tokenUsable({ status, expires_at: expires, token_hash: 'x' }, now);
        if (status !== 'SENT') expect(r).toBe('USED');
        else expect(r).toBe(days > 0 ? 'OK' : 'EXPIRED');
      })
    );
    expect(tokenUsable(null, '2026-10-28')).toBe('NOT_FOUND');
  });
});

describe('Property 6: 看板单调', () => {
  const factsArb: fc.Arbitrary<AssessmentFacts> = fc.record({
    profile: fc.option(fc.record({
      managed_scopes: fc.subarray(['HIGH', 'LOW', 'REAGENT', 'GENERAL'] as const) as any,
      hospital_owner_name: fc.option(fc.constant('张主任'), { nil: null }),
      engineer_id: fc.option(fc.constant(5), { nil: null }),
      responsibility_attachment_id: fc.option(fc.constant(9), { nil: null }),
    }), { nil: null }),
    devices: fc.array(fc.record({
      id: fc.integer({ min: 1, max: 6 }), sn: fc.constant('SN'),
      category: fc.option(fc.constantFrom('GZ', 'GW', 'DW', 'HJ', 'SJ', 'JQ'), { nil: null }) as any,
      dept_type: fc.option(fc.constantFrom('OR', 'INTERVENTION', 'LAB', 'WARD', 'CENTRAL', 'OTHER'), { nil: null }) as any,
    }), { maxLength: 6 }),
    self_check_uploaded: fc.boolean(),
    latest_monthly: fc.option(fc.record({ month: fc.constant('2026-10'), inspected_ids: fc.subarray([1, 2, 3, 4, 5, 6]), op_card_ng_ids: fc.subarray([1, 2, 3]) }), { nil: null }),
    months: fc.constant(['2026-09', '2026-10']),
    spd: fc.subarray([
      { month: '2026-09', daily_done: true, monthly_done: false, expiry: true, low_stock: false, offline: false },
      { month: '2026-10', daily_done: false, monthly_done: true, expiry: false, low_stock: false, offline: false },
    ]),
    coverage: fc.constant([{ month: '2026-10', in_use: 3, inspected: 1, all_confirmed: false }]),
    has_inspection: fc.boolean(),
    emergency_plan_uploaded: fc.boolean(),
    overdue_open_tickets: fc.integer({ min: 0, max: 3 }),
    training: fc.record({ has_training: fc.boolean(), uncovered_depts: fc.subarray(['手术室', '检验科']), new_staff_total: fc.constant(2), new_staff_passed: fc.integer({ min: 0, max: 2 }) }),
  }) as fc.Arbitrary<AssessmentFacts>;
  // 补充证据的操作：上传附件、补齐巡查 / 核查 / 培训、关闭工单
  const addEvidence = (f: AssessmentFacts, which: number): AssessmentFacts => {
    const g: AssessmentFacts = JSON.parse(JSON.stringify(f));
    switch (which) {
      case 0: g.self_check_uploaded = true; break;
      case 1: if (g.profile) g.profile.responsibility_attachment_id = 9; break;
      case 2: g.emergency_plan_uploaded = true; break;
      case 3: g.overdue_open_tickets = 0; break;
      case 4: g.has_inspection = true; g.coverage = g.coverage.map((c) => ({ ...c, inspected: c.in_use, all_confirmed: true })); break;
      case 5: g.latest_monthly = { month: '2026-10', inspected_ids: g.devices.map((d) => d.id), op_card_ng_ids: [] }; break;
      case 6: g.spd = g.months.map((m) => ({ month: m, daily_done: true, monthly_done: true, expiry: true, low_stock: true, offline: true })); break;
      case 7: g.training = { ...g.training, has_training: true, uncovered_depts: [], new_staff_passed: g.training.new_staff_total }; break;
    }
    return g;
  };
  it('补充任一缺失证据后，各项状态不倒退', () => {
    fc.assert(
      fc.property(factsArb, fc.integer({ min: 0, max: 7 }), (f, which) => {
        const before = assessCustomer(f);
        const after = assessCustomer(addEvidence(f, which));
        before.forEach((c, i) => expect(CELL_RANK[after[i].status]).toBeGreaterThanOrEqual(CELL_RANK[c.status]));
      }),
      { numRuns: 500 }
    );
  });
});

describe('Property 7: 月报口径', () => {
  const inputArb: fc.Arbitrary<MonthlyInput> = fc.record({
    month: fc.constant('2026-12'), quarter_end: fc.boolean(),
    in_use_ids: fc.uniqueArray(fc.integer({ min: 1, max: 20 }), { maxLength: 15 }),
    reagent_in_use_ids: fc.uniqueArray(fc.integer({ min: 1, max: 20 }), { maxLength: 5 }),
    records: fc.array(fc.record({ device_id: fc.integer({ min: 1, max: 20 }), kind: fc.constantFrom('MONTHLY', 'QUARTERLY'), confirmed: fc.boolean(), complete: fc.boolean() }), { maxLength: 30 }),
    quarter_records: fc.array(fc.record({ device_id: fc.integer({ min: 1, max: 20 }), kind: fc.constantFrom('QUARTERLY', 'SENSOR') }), { maxLength: 30 }),
    issues_due: fc.array(fc.record({ closed: fc.boolean() }), { maxLength: 10 }),
    tickets: fc.array(fc.record({ device_id: fc.integer({ min: 1, max: 20 }), responded: fc.boolean(), response_met: fc.boolean(), need_onsite: fc.boolean(), onsite_met: fc.boolean() }), { maxLength: 10 }),
    tickets_30d: fc.array(fc.record({ device_id: fc.integer({ min: 1, max: 5 }), cause_code: fc.option(fc.constantFrom('HARDWARE', 'NETWORK'), { nil: null }) }), { maxLength: 10 }),
    exams: fc.array(fc.record({ passed: fc.boolean() }), { maxLength: 10 }),
    new_staff: fc.array(fc.record({ passed: fc.boolean() }), { maxLength: 5 }),
    spd: fc.array(fc.record({ daily_total: fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }), daily_same_day: fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }), monthly_reconciled: fc.boolean(), push_all: fc.boolean() }), { maxLength: 5 }),
  });
  it('13 项等于逐条按定义计算；分母为 0 时为空', () => {
    fc.assert(
      fc.property(inputArb, (i) => {
        const m = monthlyMetrics(i);
        const ratio = (n: number, d: number) => (d === 0 ? null : n / d);
        const inUse = new Set(i.in_use_ids);
        expect(m[0].value).toBe(ratio(new Set(i.records.filter((r) => r.kind === 'MONTHLY' && inUse.has(r.device_id)).map((r) => r.device_id)).size, inUse.size));
        expect(m[1].value).toBe(i.quarter_end ? ratio(new Set(i.quarter_records.filter((r) => r.kind === 'QUARTERLY' && inUse.has(r.device_id)).map((r) => r.device_id)).size, inUse.size) : null);
        expect(m[2].value).toBe(ratio(i.records.filter((r) => r.confirmed && r.complete).length, i.records.length));
        expect(m[3].value).toBe(ratio(i.issues_due.filter((x) => x.closed).length, i.issues_due.length));
        const responded = i.tickets.filter((t) => t.responded);
        expect(m[4].value).toBe(ratio(responded.filter((t) => t.response_met).length, responded.length));
        const need = i.tickets.filter((t) => t.need_onsite);
        expect(m[5].value).toBe(ratio(need.filter((t) => t.onsite_met).length, need.length));
        const counts = new Map<string, number>();
        i.tickets_30d.filter((t) => t.cause_code).forEach((t) => counts.set(`${t.device_id}:${t.cause_code}`, (counts.get(`${t.device_id}:${t.cause_code}`) ?? 0) + 1));
        expect(m[6].numerator).toBe(new Set([...counts.entries()].filter(([, n]) => n >= 2).map(([k]) => k.split(':')[0])).size);
        expect(m[8].value).toBe(ratio(i.exams.filter((e) => e.passed).length, i.exams.length));
        const total = i.spd.reduce((s, c) => s + (c.daily_total ?? 0), 0);
        expect(m[10].value).toBe(ratio(i.spd.reduce((s, c) => s + (c.daily_same_day ?? 0), 0), total));
        m.forEach((x) => { if (x.denominator === 0) { expect(x.value).toBeNull(); expect(x.display).toBe('—'); } });
      })
    );
  });
});

describe('Property 8 及其他规则', () => {
  it('检查项：默认正常；数值超范围自动异常；异常须说明、照片、处置；关键项异常须选去向', () => {
    const items = [
      { id: 1, name: '门锁', is_key: true, result_type: 'OK_NG' as const },
      { id: 2, name: '温度偏差', is_key: true, result_type: 'NUMBER' as const, range_min: -0.5, range_max: 0.5 },
      { id: 3, name: '外观', is_key: false, result_type: 'OK_NG' as const },
    ];
    expect(evaluateCheckItem(items[2], undefined)).toBe('OK');
    expect(evaluateCheckItem(items[1], { check_item_id: 2, value: 0.6 })).toBe('NG');
    expect(validateCheckResults(items, [{ check_item_id: 2, value: 0.2 }])).toEqual([]);
    expect(validateCheckResults(items, [])[0].message).toBe('“温度偏差”请填写数值');
    const ng = { check_item_id: 1, result: 'NG' as const, description: '锁舌卡滞', photo_ids: [1], action: '已润滑' };
    expect(validateCheckResults(items, [ng, { check_item_id: 2, value: 0 }])[0].message).toContain('请选择转异常跟踪或维修工单');
    expect(validateCheckResults(items, [{ ...ng, transfer_to: 'REPAIR' }, { check_item_id: 2, value: 0 }])).toEqual([]);
    expect(validateCheckResults(items, [{ check_item_id: 3, result: 'NG', description: '划痕' }, { check_item_id: 2, value: 0 }])[0].message).toContain('请拍照');
  });

  it('考核：总分 ≥ 80 且关键项 ≥ 60%', () => {
    fc.assert(
      fc.property(fc.tuple(...EXAM_ITEM_SEEDS.map((it) => fc.integer({ min: 0, max: it.full_score }))), (scores) => {
        const s = Object.fromEntries(EXAM_ITEM_SEEDS.map((it, i) => [it.code, scores[i]]));
        const r = examResult(EXAM_ITEM_SEEDS, s);
        const total = scores.reduce((a, b) => a + b, 0);
        const keysOk = EXAM_ITEM_SEEDS.every((it, i) => !it.is_key || scores[i] >= it.full_score * 0.6);
        expect(r.total).toBe(total);
        expect(r.passed).toBe(total >= 80 && keysOk);
      })
    );
    expect(examResult(EXAM_ITEM_SEEDS, { THEORY: 30, LOGIN: 5, TAKE_RETURN: 30, STOCK_QUERY: 10, EXCEPTION: 20 })).toMatchObject({ total: 95, passed: false, failed_keys: ['登录与安全'] });
  });

  it('验收：全部通过才能试运行；有条件通过须遗留项完整；维保按月数顺延', () => {
    expect(validateTrial([{ code: 'A', name: '基础状态', result: 'PASS' }, { code: 'B', name: '接口', result: 'NA' }])).toEqual([]);
    expect(validateTrial([{ code: 'A', name: '基础状态', result: 'FAIL' }])[0].message).toBe('测试未通过：基础状态');
    expect(validateConclusion('CONDITIONAL', [])[0].message).toBe('有条件通过须填写遗留项');
    expect(validateConclusion('CONDITIONAL', [{ content: '补贴标识', owner_id: 1, due_date: '2026-11-10' }])).toEqual([]);
    expect(deviceWarrantyEnd('2026-11-15', { warranty_start_date: '2026-10-01', warranty_end_date: '2029-10-01' })).toBe('2029-11-15');
    expect(deviceWarrantyEnd('2026-11-15', { warranty_end_date: '2027-12-31' })).toBe('2027-12-31');
    // 优先按合同维保年限（年）自验收合格日起算
    expect(deviceWarrantyEnd('2026-12-14', { warranty_years: 2 })).toBe('2028-12-14');
    expect(deviceWarrantyEnd('2026-08-31', { warranty_years: 0.5 })).toBe('2027-02-28');
  });

  it('签到时间窗与 SPD 核查', () => {
    const tr = { start_at: '2026-10-28T06:00:00.000Z', minutes: 60 };
    expect(signinOpen(tr, '2026-10-28T05:31:00.000Z')).toBe(true);
    expect(signinOpen(tr, '2026-10-28T05:29:00.000Z')).toBe(false);
    expect(signinOpen(tr, '2026-10-28T09:00:00.000Z')).toBe(true);
    expect(signinOpen(tr, '2026-10-28T09:01:00.000Z')).toBe(false);
    expect(validateSpdCheck({ daily_diff_total: 3, daily_diff_same_day: 4 }, false)[0].message).toBe('当日处理数不能大于差异总数');
    expect(validateSpdCheck({ daily_diff_total: 3, daily_diff_same_day: 3, monthly_reconciled: true }, true)[0].message).toContain('三方确认附件');
  });

  it('精简检查项与 SOP 种子：每类 5～6 项核心必查、内嵌标准与处置指引、按设备真实形态区分、操作卡项可识别', () => {
    for (const cat of ['GZ', 'GW', 'DW', 'HJ', 'SJ', 'JQ', 'OTHER'] as const) {
      for (const kind of ['MONTHLY', 'QUARTERLY', 'ANNUAL', 'SPECIAL'] as const) {
        const list = CHECK_ITEM_SEEDS[kind]?.[cat] ?? [];
        expect(list.length).toBeGreaterThanOrEqual(5);
        expect(list.length).toBeLessThanOrEqual(7);
        for (const it of list) {
          expect(it.standard.trim().length).toBeGreaterThan(5);
          expect(it.abnormal_guide.trim().length).toBeGreaterThan(5);
          expect(it.name).not.toContain('____');
        }
        const sop = SOP_GUIDE_SEEDS.find((g) => g.device_category === cat && g.kind === kind);
        expect(sop).toBeTruthy();
        expect(validateSopGuide(sop!).violations).toEqual([]);
      }
      expect(CHECK_ITEM_SEEDS.MONTHLY![cat]!.some((i) => i.code === 'OP_CARD')).toBe(true);
    }
    // 开放式智能货架与转运机器人不应混入柜门、门封等错配检查项
    for (const kind of ['MONTHLY', 'QUARTERLY', 'ANNUAL', 'SPECIAL'] as const) {
      for (const it of CHECK_ITEM_SEEDS[kind]!.HJ!) expect(it.name).not.toMatch(/柜门|门封/);
      for (const it of CHECK_ITEM_SEEDS[kind]!.JQ!) expect(it.name).not.toMatch(/柜门|门封|脚轮/);
    }
    expect(CHECK_ITEM_SEEDS.SENSOR!.SJ!.filter((i) => i.result_type === 'NUMBER')).toHaveLength(2);
    expect(CHECK_ITEM_SEEDS.MONTHLY!.GZ).toHaveLength(6);
  });

  it('培训随堂考题与评分折算不变量：判分结论与 examResult 一致，总分精确相等', () => {
    expect(validateQuizQuestions(QUIZ_QUESTION_SEEDS)).toEqual([]);
    const qs = selectQuizQuestions(QUIZ_QUESTION_SEEDS, ['GZ', 'SJ']);
    expect(qs.length).toBeGreaterThanOrEqual(4);
    expect(qs.length).toBeLessThanOrEqual(8);
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 2 }), { minLength: qs.length, maxLength: qs.length }),
        (choices) => {
          const answers = Object.fromEntries(qs.map((q, idx) => [q.code, Math.min(choices[idx], q.options.length - 1)]));
          const g = gradeQuiz(qs, answers);
          expect(g.violations).toEqual([]);
          const itemScores = scoresFromQuizRatio(EXAM_ITEM_SEEDS, g.correct_count, g.question_count);
          const ex = examResult(EXAM_ITEM_SEEDS, itemScores);
          expect(ex.violations).toEqual([]);
          expect(ex.total).toBe(g.total_score);
          expect(ex.passed).toBe(g.passed);
        },
      ),
    );
    expect(trainingTraceSummary({ signed: 3, examined: 3, photo_count: 1, attachment_count: 0 }).ready).toBe(true);
    expect(trainingTraceSummary({ signed: 3, examined: 2, photo_count: 0, attachment_count: 0 }).gaps).toEqual(['待考核 1 人', '待传现场照片或附件']);
  });
});
