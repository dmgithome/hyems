import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createHmac } from 'node:crypto';
import {
  addToDeliveries,
  expandReceivers,
  isQuietTime,
  needSmsFallback,
  nextRetryDelayMs,
  planDelivery,
  scanDedupeKey,
  type NotifyCategory,
  type PendingDelivery,
  type UserReach,
} from '../shared/domain/notify';
import { deviceCodeUrl, parseScanText, signDeviceCode, verifyDeviceCode } from '../shared/domain/deviceCode';
import { nextRepairStatus, PUBLIC_DEVICE_FIELDS, toPublicDeviceCard, type RepairAction, type RepairState } from '../shared/domain/repairFlow';

// 手机端与通知（S4）规则层属性测试
const hmac = (key: string, msg: string) => new Uint8Array(createHmac('sha256', key).update(msg).digest());
const categoryArb = fc.constantFrom<NotifyCategory>('FLOW', 'MONEY', 'DEVICE', 'SYSTEM');
const hhmmArb = fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })).map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
const reachArb: fc.Arbitrary<UserReach> = fc.record({
  wechat_bound: fc.boolean(),
  has_mobile: fc.boolean(),
  has_email: fc.boolean(),
  prefs: fc.dictionary(categoryArb, fc.record({ wechat: fc.boolean(), sms: fc.boolean() })) as fc.Arbitrary<UserReach['prefs']>,
  quiet_start: fc.option(hhmmArb, { nil: null }),
  quiet_end: fc.option(hhmmArb, { nil: null }),
});
const BASE = Date.UTC(2026, 9, 28, 0, 0, 0);
const ALL_CHANNELS = { WECHAT: true, SMS: true, EMAIL: true };

describe('S4 通知规则', () => {
  it('Property 1：合并后各投递消息的并集 = 需要推送的普通消息；必达单独一条', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ user: fc.integer({ min: 1, max: 3 }), category: categoryArb, must: fc.boolean(), gapSec: fc.integer({ min: 0, max: 900 }) }), { minLength: 1, maxLength: 40 }),
        (seq) => {
          const user: UserReach = { wechat_bound: true, has_mobile: true, has_email: false, prefs: {}, quiet_start: null, quiet_end: null };
          let now = BASE;
          const all: PendingDelivery[] = [];
          const normalIds = new Set<number>();
          seq.forEach((m, i) => {
            now += m.gapSec * 1000;
            const msg = { id: i + 1, user_id: m.user, category: m.category, must_reach: m.must };
            const plans = planDelivery(msg, user, now, ALL_CHANNELS);
            if (!m.must && plans.length) normalIds.add(msg.id);
            for (const d of addToDeliveries(all, msg, plans, now)) {
              const idx = d.merge_key ? all.findIndex((x) => x.merge_key === d.merge_key && x.send_after === d.send_after) : -1;
              if (idx >= 0) all[idx] = d;
              else all.push(d);
            }
          });
          const merged = new Set(all.filter((d) => d.merge_key).flatMap((d) => d.notification_ids));
          expect(merged).toEqual(normalIds);
          seq.forEach((m, i) => {
            if (!m.must) return;
            const holding = all.filter((d) => d.notification_ids.includes(i + 1));
            expect(holding).toHaveLength(1);
            expect(holding[0].notification_ids).toEqual([i + 1]);
            expect(holding[0].merge_key).toBeNull();
          });
          // 每个合并投递只含同一用户、同一类别
          for (const d of all.filter((x) => x.merge_key)) {
            const cats = new Set(d.notification_ids.map((id) => seq[id - 1].category));
            const users = new Set(d.notification_ids.map((id) => seq[id - 1].user));
            expect(cats.size).toBe(1);
            expect(users.size).toBe(1);
          }
        }
      )
    );
  });

  it('Property 2：免打扰时段内普通消息不投递，必达总能投递（有可用渠道时）', () => {
    fc.assert(
      fc.property(reachArb, categoryArb, fc.integer({ min: 0, max: 7 * 86_400 }), (user, category, offsetSec) => {
        const now = BASE + offsetSec * 1000;
        const quiet = isQuietTime(now, { start: user.quiet_start, end: user.quiet_end });
        const normal = planDelivery({ category, must_reach: false }, user, now, ALL_CHANNELS);
        if (quiet) expect(normal).toEqual([]);
        const must = planDelivery({ category, must_reach: true }, user, now, ALL_CHANNELS);
        if (user.wechat_bound || user.has_mobile) expect(must).toHaveLength(1);
        expect(must.every((p) => p.mode === 'IMMEDIATE')).toBe(true);
      })
    );
    // 默认 20:00～08:00：北京时间 21:00 免打扰、09:00 不免打扰
    expect(isQuietTime(Date.UTC(2026, 9, 28, 13, 0), { start: '20:00', end: '08:00' })).toBe(true);
    expect(isQuietTime(Date.UTC(2026, 9, 28, 1, 0), { start: '20:00', end: '08:00' })).toBe(false);
  });

  it('Property 3：短信只用于必达兜底，或用户主动开启该类别短信', () => {
    fc.assert(
      fc.property(reachArb, categoryArb, fc.boolean(), fc.boolean(), fc.integer({ min: 0, max: 86_400 }), (user, category, mustReach, wxAvailable, offsetSec) => {
        const now = BASE + offsetSec * 1000;
        const plans = planDelivery({ category, must_reach: mustReach }, user, now, { WECHAT: wxAvailable, SMS: true });
        const sms = plans.some((p) => p.channel === 'SMS');
        const wechatOk = wxAvailable && user.wechat_bound;
        const allowed = (mustReach && !wechatOk && user.has_mobile) || (!mustReach && Boolean(user.prefs[category]?.sms) && user.has_mobile);
        if (sms) expect(allowed).toBe(true);
        if (mustReach && !wechatOk && user.has_mobile) expect(sms).toBe(true);
        // 微信最终失败后的补发也只针对必达
        expect(needSmsFallback(mustReach, 'WECHAT', user, true)).toBe(mustReach && user.has_mobile);
      })
    );
  });

  it('Property 4：每日提醒去重键——同一规则、对象、日期相同，任一不同则不同', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.integer({ min: 1 }), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 5 }), (rule, objId, day, runs) => {
        const date = new Date(BASE + day * 86_400_000).toISOString().slice(0, 10);
        // 模拟消息表 UNIQUE (user_id, dedupe_key)：扫描执行多次，只有一条
        const store = new Set<string>();
        for (let i = 0; i < runs; i++) store.add(`7|${scanDedupeKey(rule, 'DEVICE', objId, date)}`);
        expect(store.size).toBe(1);
        const nextDay = new Date(BASE + (day + 1) * 86_400_000).toISOString().slice(0, 10);
        expect(scanDedupeKey(rule, 'DEVICE', objId, nextDay)).not.toBe(scanDedupeKey(rule, 'DEVICE', objId, date));
        expect(scanDedupeKey(rule, 'DEVICE', objId + 1, date)).not.toBe(scanDedupeKey(rule, 'DEVICE', objId, date));
      })
    );
  });

  it('接收人展开：去掉停用用户、去重；重试间隔 1、5、30 分钟后最终失败', () => {
    const ids = expandReceivers(['EVENT_RECEIVERS', 'OWNER', { role: 'FINANCE' }, { user: 9 }, 'SITE_MANAGERS'], {
      eventReceivers: [3, 4, 3], ownerId: 4, siteManagerIds: [9, 99], usersOfRole: () => [5, 6], activeUserIds: new Set([3, 4, 5, 9]),
    });
    expect(ids).toEqual([3, 4, 5, 9]);
    expect([1, 2, 3, 4].map(nextRetryDelayMs)).toEqual([60_000, 300_000, 1_800_000, null]);
  });
});

describe('S4 设备码', () => {
  it('Property 5：校验码只对同一密钥、同一序列号成立；改动序列号任一字符即失败', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 30 }), fc.string({ minLength: 8, maxLength: 32 }), fc.nat(), fc.string({ minLength: 1, maxLength: 1 }), (sn, secret, pos, ch) => {
        const sig = signDeviceCode(sn, secret, hmac);
        expect(sig).toMatch(/^[A-Z2-7]{8}$/);
        expect(verifyDeviceCode(sn, sig, secret, hmac)).toBe(true);
        expect(verifyDeviceCode(sn, sig.toLowerCase(), secret, hmac)).toBe(true);
        const i = pos % sn.length;
        const tampered = sn.slice(0, i) + ch + sn.slice(i + 1);
        if (tampered !== sn) expect(verifyDeviceCode(tampered, sig, secret, hmac)).toBe(false);
        expect(verifyDeviceCode(sn, sig, `${secret}x`, hmac)).toBe(false);
      })
    );
  });

  it('扫码解析：设备码取序列号与校验码；条码与手动输入按原文', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0), (sn) => {
        const sig = signDeviceCode(sn, 'secret-1234', hmac);
        const parsed = parseScanText(deviceCodeUrl('https://ems.example.com/', sn, sig));
        expect(parsed).toEqual({ kind: 'DEVICE_CODE', sn, sig });
      })
    );
    expect(parseScanText('CODE_128,SN-ABC-001')).toEqual({ kind: 'RAW', value: 'SN-ABC-001' });
    expect(parseScanText('  SN-XYZ  ')).toEqual({ kind: 'RAW', value: 'SN-XYZ' });
    expect(deviceCodeUrl('https://ems.example.com', 'A B', 'ABCDEFGH')).toBe('https://ems.example.com/mobile.html#/d/A%20B?k=ABCDEFGH');
  });
});

describe('S4 维修与公开简卡', () => {
  it('Property 6：公开简卡只含白名单字段', () => {
    fc.assert(
      fc.property(
        fc.record({ serial_number: fc.string(), model_name: fc.option(fc.string()), model_code: fc.option(fc.string()) }),
        fc.dictionary(fc.string(), fc.anything()),
        (device, extraFields) => {
          const card = toPublicDeviceCard({ ...extraFields, ...device } as any, { unit_name: 'x', after_sales_phone: '400', open_report_no: null, ...({ sales_contract_no: 'SO-1', total_amount: 1 } as any) });
          expect(Object.keys(card).sort()).toEqual([...PUBLIC_DEVICE_FIELDS].sort());
        }
      )
    );
  });

  it('Property 8：维修状态只在 待处理→维修中→已完成、已完成→维修中 之间变化；完成时分类与结果必填', () => {
    const actionArb = fc.record({
      action: fc.constantFrom<RepairAction>('ACCEPT', 'COMPLETE', 'REOPEN'),
      category: fc.option(fc.constantFrom('HARDWARE', 'SOFTWARE', 'OTHER', 'BAD'), { nil: null }),
      result: fc.option(fc.constantFrom('已更换主板', '', '  '), { nil: null }),
      reason: fc.option(fc.constantFrom('故障复现', ''), { nil: null }),
    });
    const allowed = new Set(['PENDING>PROCESSING', 'PROCESSING>COMPLETED', 'COMPLETED>PROCESSING']);
    fc.assert(
      fc.property(fc.option(fc.constantFrom('HARDWARE'), { nil: null }), fc.array(actionArb, { maxLength: 20 }), (initialCategory, ops) => {
        let state: RepairState = { status_id: 'PENDING', problem_category: initialCategory, result_notes: null };
        for (const op of ops) {
          const r = nextRepairStatus(state, op.action, { problem_category: op.category, result_notes: op.result, reason: op.reason });
          if ('error' in r) continue;
          expect(allowed.has(`${state.status_id}>${r.status}`)).toBe(true);
          if (r.status === 'COMPLETED') {
            const category = op.category ?? state.problem_category;
            expect(['HARDWARE', 'SOFTWARE', 'HUMAN_DAMAGE', 'OTHER']).toContain(category);
            expect(String(op.result ?? state.result_notes ?? '').trim()).not.toBe('');
          }
          if (state.status_id === 'COMPLETED') expect(String(op.reason ?? '').trim()).not.toBe('');
          state = { status_id: r.status, problem_category: op.category ?? state.problem_category, result_notes: op.result ?? state.result_notes };
        }
      })
    );
  });
});
