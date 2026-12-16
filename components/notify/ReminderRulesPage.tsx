import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { BellRing, Save } from 'lucide-react';
import { api } from '../../services/api';
import { UserPicker } from '../UserPicker';
import { NOTIFY_CATEGORY_LABELS, NOTIFY_CHANNEL_LABELS, RECEIVER_LABELS, type NotifyCategory, type ReceiverSpec } from '../../shared/domain/notify';
import type { Role, UserSummary } from '../../types';

// --------------------------------------------
// 提醒规则（S4）：什么时候提醒、提前多久、提醒谁、是否必达；只控制提醒，不改变业务流程
// --------------------------------------------

const STANDARD_RECEIVERS = ['EVENT_RECEIVERS', 'OWNER', 'SUBMITTER', 'HANDLER', 'SITE_MANAGERS'] as const;
const SOURCE_LABEL: Record<string, string> = { EVENT: '业务事件', SCAN: '每日检查', DIGEST: '早报 / 周报', RECEIPT: '短信回执' };

interface RuleView {
  code: string;
  category: NotifyCategory;
  name: string;
  source: string;
  enabled: boolean;
  params: Record<string, number | boolean>;
  param_labels: Record<string, string>;
  receivers: ReceiverSpec[];
  must_reach: boolean;
  sms_receipt: boolean;
}

export const ReminderRulesPage: React.FC = () => {
  const [rules, setRules] = useState<RuleView[]>([]);
  const [channels, setChannels] = useState<Array<{ channel: string; configured: boolean; failed_7d: number }>>([]);
  const [settings, setSettings] = useState<{ after_sales_phone: string }>({ after_sales_phone: '' });
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [dirty, setDirty] = useState<Set<string>>(new Set());

  const load = async () => {
    const r = await api.getReminderRules();
    setRules(r.rules as RuleView[]);
    setChannels(r.channels);
    setSettings({ after_sales_phone: r.settings.after_sales_phone ?? '' });
    setDirty(new Set());
  };
  useEffect(() => {
    load().catch((e) => toast.error(e.message));
    api.getRoles().then(setRoles).catch(() => setRoles([]));
    api.getUserOptions().then(setUsers).catch(() => setUsers([]));
  }, []);

  const groups = useMemo(() => {
    const map = new Map<NotifyCategory, RuleView[]>();
    for (const r of rules) map.set(r.category, [...(map.get(r.category) ?? []), r]);
    return Array.from(map.entries());
  }, [rules]);

  const update = (code: string, patch: Partial<RuleView>) => {
    setRules((prev) => prev.map((r) => (r.code === code ? { ...r, ...patch } : r)));
    setDirty((prev) => new Set(prev).add(code));
  };

  const hasReceiver = (r: RuleView, spec: string) => r.receivers.some((x) => x === spec);
  const toggleReceiver = (r: RuleView, spec: ReceiverSpec) => {
    const key = JSON.stringify(spec);
    const exists = r.receivers.some((x) => JSON.stringify(x) === key);
    update(r.code, { receivers: exists ? r.receivers.filter((x) => JSON.stringify(x) !== key) : [...r.receivers, spec] });
  };

  const save = async (r: RuleView) => {
    try {
      await api.updateReminderRule(r.code, { enabled: r.enabled, params: r.params, receivers: r.receivers, must_reach: r.must_reach, sms_receipt: r.sms_receipt });
      setDirty((prev) => {
        const next = new Set(prev);
        next.delete(r.code);
        return next;
      });
      toast.success(`已保存：${r.name}`);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const saveSettings = async () => {
    try {
      setSettings(await api.updateNotifySettings(settings) as any);
      toast.success('已保存');
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <div className="ew-kicker">消息提醒</div>
        <h1 className="ew-page-title">提醒规则</h1>
        <p className="ew-page-subtitle">规则只决定什么时候提醒、提醒谁、走什么渠道，不影响审批、收款等业务本身。必达消息不受个人关闭和免打扰影响，微信没送达时补发短信。</p>
      </div>

      <div className="ew-card space-y-3">
        <h3 className="ew-section-title">推送渠道与售后设置</h3>
        <div className="flex flex-wrap gap-2">
          {channels.map((c) => (
            <span key={c.channel} className={`ew-pill ${c.configured ? 'ew-pill-success' : 'ew-pill-neutral'}`}>
              {NOTIFY_CHANNEL_LABELS[c.channel as keyof typeof NOTIFY_CHANNEL_LABELS] ?? c.channel}：{c.configured ? '已配置' : '未配置（只进消息中心）'}
              {c.failed_7d > 0 ? ` · 近 7 天失败 ${c.failed_7d} 条` : ''}
            </span>
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <label className="ew-field">
            <span>售后电话（印在设备标签、扫码简卡上）</span>
            <input className="ew-input" value={settings.after_sales_phone} onChange={(e) => setSettings({ ...settings, after_sales_phone: e.target.value })} placeholder="如 400-xxx-xxxx" />
          </label>
          <div className="flex items-end"><button className="ew-btn-primary" onClick={() => void saveSettings()}><Save size={16} />保存设置</button></div>
        </div>
      </div>

      {groups.map(([category, list]) => (
        <div key={category} className="ew-card space-y-3">
          <h3 className="ew-section-title flex items-center gap-2"><BellRing size={16} />{NOTIFY_CATEGORY_LABELS[category]}</h3>
          <div className="divide-y" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {list.map((r) => (
              <div key={r.code} className="grid gap-3 py-3 lg:grid-cols-[220px_1fr_auto]" style={{ borderColor: 'var(--ew-outline-soft)', opacity: r.enabled ? 1 : 0.6 }}>
                <div>
                  <label className="flex items-center gap-2 font-medium" style={{ color: 'var(--ew-text-primary)' }}>
                    <input type="checkbox" checked={r.enabled} onChange={(e) => update(r.code, { enabled: e.target.checked })} />
                    {r.name}
                  </label>
                  <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{SOURCE_LABEL[r.source] ?? r.source}</div>
                </div>
                <div className="space-y-2 text-sm">
                  {Object.keys(r.params).length > 0 && (
                    <div className="flex flex-wrap items-center gap-3">
                      {Object.entries(r.params).map(([k, v]) => (
                        <label key={k} className="flex items-center gap-2" style={{ color: 'var(--ew-text-secondary)' }}>
                          {r.param_labels[k] ?? k}
                          {typeof v === 'boolean' ? (
                            <input type="checkbox" checked={v} onChange={(e) => update(r.code, { params: { ...r.params, [k]: e.target.checked } })} />
                          ) : (
                            <div style={{ width: 80 }}><input type="number" min={0} className="ew-input" value={v} onChange={(e) => update(r.code, { params: { ...r.params, [k]: Number(e.target.value) } })} /></div>
                          )}
                        </label>
                      ))}
                    </div>
                  )}
                  {r.source !== 'RECEIPT' && r.code !== 'DIGEST_DAILY' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>提醒谁：</span>
                      {STANDARD_RECEIVERS.map((spec) => (
                        <button key={spec} type="button" className={hasReceiver(r, spec) ? 'ew-btn-secondary ew-btn-sm' : 'ew-btn-outline ew-btn-sm'} onClick={() => toggleReceiver(r, spec)}>
                          {RECEIVER_LABELS[spec]}
                        </button>
                      ))}
                      <div style={{ width: 168 }}>
                        <UserPicker
                          value={null}
                          placeholder="+ 指定人员"
                          excludeIds={r.receivers.filter((x): x is { user: number } => typeof x === 'object' && 'user' in x).map((x) => x.user)}
                          onChange={(id) => id && toggleReceiver(r, { user: id })}
                        />
                      </div>
                      <div style={{ width: 152 }}>
                        <select className="ew-input" value="" onChange={(e) => e.target.value && toggleReceiver(r, { role: e.target.value })}>
                          <option value="">+ 指定角色</option>
                          {roles.map((role) => <option key={role.code} value={role.code}>{role.name}</option>)}
                        </select>
                      </div>
                      {r.receivers.filter((x): x is { user: number } => typeof x === 'object' && 'user' in x).map((x) => (
                        <button key={`u-${x.user}`} type="button" className="ew-btn-secondary ew-btn-sm" title="点击移除" onClick={() => toggleReceiver(r, x)}>
                          人员：{users.find((u) => u.id === x.user)?.display_name ?? `#${x.user}`} ×
                        </button>
                      ))}
                      {r.receivers.filter((x): x is { role: string } => typeof x === 'object' && 'role' in x).map((x) => (
                        <button key={`r-${x.role}`} type="button" className="ew-btn-secondary ew-btn-sm" title="点击移除" onClick={() => toggleReceiver(r, x)}>
                          角色：{roles.find((role) => role.code === x.role)?.name ?? x.role} ×
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-4">
                    {r.source !== 'RECEIPT' && r.source !== 'DIGEST' && (
                      <label className="flex items-center gap-2" style={{ color: 'var(--ew-text-secondary)' }}>
                        <input type="checkbox" checked={r.must_reach} onChange={(e) => update(r.code, { must_reach: e.target.checked })} />必达（免打扰也发，微信不到补短信）
                      </label>
                    )}
                    {r.source === 'RECEIPT' && (
                      <label className="flex items-center gap-2" style={{ color: 'var(--ew-text-secondary)' }}>
                        <input type="checkbox" checked={r.sms_receipt} onChange={(e) => update(r.code, { sms_receipt: e.target.checked })} />给报修人发短信回执
                      </label>
                    )}
                  </div>
                </div>
                <div className="flex items-start">
                  <button className={dirty.has(r.code) ? 'ew-btn-primary ew-btn-sm' : 'ew-btn-outline ew-btn-sm'} disabled={!dirty.has(r.code)} onClick={() => void save(r)}>保存</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};
