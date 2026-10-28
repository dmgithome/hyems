// 我的：仓储作业入口、现场运维入口（S6）、代理设置、提醒设置（类别开关、免打扰）、微信绑定与解绑、深色模式、退出
import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, BadgeCheck, CircleAlert, ClipboardCheck, ClipboardList, FileSearch, GraduationCap, LogOut, Moon, PackageCheck, Stamp, Sun } from 'lucide-react';
import { http, shortTime } from '../lib';
import { Card, Empty, Field, Item, Page, Sheet, UserSelect, useApp } from '../ui';

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function MePage() {
  const { me, toast, refreshMe, can } = useApp();
  const [prefs, setPrefs] = useState<any>(null);
  const [delegations, setDelegations] = useState<any[]>([]);
  const [sheet, setSheet] = useState(false);
  const [form, setForm] = useState({ delegate: null as { id: number; name: string } | null, start: toLocalInput(new Date()), end: toLocalInput(new Date(Date.now() + 3 * 86_400_000)), reason: '' });
  const [theme, setTheme] = useState(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  const load = async () => {
    setPrefs(await http<any>('/me/notify-prefs').catch(() => null));
    setDelegations(await http<any[]>('/delegations').catch(() => []));
  };
  useEffect(() => {
    void load();
  }, []);

  const savePrefs = async (patch: any) => {
    try {
      setPrefs(await http<any>('/me/notify-prefs', { method: 'PUT', body: patch }));
    } catch (e: any) {
      toast(e.message);
    }
  };

  const createDelegation = async () => {
    if (!form.delegate) return toast('请选择代理人');
    try {
      await http('/delegations', { method: 'POST', body: { delegate_user_id: form.delegate.id, start_at: new Date(form.start).toISOString(), end_at: new Date(form.end).toISOString(), reason: form.reason || undefined } });
      toast('已设置代理，期间的待办会转给代理人');
      setSheet(false);
      await load();
      await refreshMe();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const cancelDelegation = async (id: number) => {
    try {
      await http(`/delegations/${id}/cancel`, { method: 'POST', body: {} });
      toast('已取消代理');
      await load();
      await refreshMe();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const unbind = async () => {
    if (!window.confirm('解绑后需要重新登录，确定解绑微信？')) return;
    try {
      await http('/wechat/unbind', { method: 'POST', body: {} });
      toast('已解绑');
      await refreshMe();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const logout = async () => {
    await http('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
    sessionStorage.setItem('ems-wx-tried', '1');
    window.location.hash = '#/login';
    await refreshMe();
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('ew-theme', next);
    setTheme(next);
  };

  const active = delegations.filter((d) => d.status === 'ACTIVE' && d.user_id === me.id && new Date(d.end_at) > new Date());
  const forMe = delegations.filter((d) => d.status === 'ACTIVE' && d.delegate_user_id === me.id && new Date(d.end_at) > new Date());

  return (
    <Page title="我的" backable={false}>
      <Card>
        <div className="m-strong" style={{ fontSize: 17 }}>{me.display_name}</div>
        <div className="m-muted">{me.department_name ?? ''} · {me.mobile}</div>
      </Card>

      <Card title="仓储">
        <div className="m-list">
          <Item href="#/stocktake" icon={<ClipboardList size={18} />} title="盘点任务" />
          <Item href="#/transfer" icon={<ArrowLeftRight size={18} />} title="调拨签收" />
          {can('stock.inbound') && <Item href="#/inspection" icon={<PackageCheck size={18} />} title="到货验收" />}
          {can(['stock.issue', 'stock.view']) && <Item href="#/issue" icon={<ClipboardCheck size={18} />} title="我的领用" />}
          <Item href="#/confirm" icon={<Stamp size={18} />} title="我的确认" />
        </div>
      </Card>

      {can(['site.view', 'site.inspect', 'site.acceptance', 'site.training']) && (
        <Card title="现场运维">
          <div className="m-list">
            {can('site.inspect') && <Item href="#/plans" icon={<ClipboardList size={18} />} title="我的巡查养护计划" />}
            {can(['site.view', 'site.inspect']) && <Item href="#/issues" icon={<CircleAlert size={18} />} title="我的异常跟踪" />}
            {can('site.acceptance') && <Item href="#/acceptances" icon={<BadgeCheck size={18} />} title="安装验收" />}
            {can('site.training') && <Item href="#/trainings" icon={<GraduationCap size={18} />} title="培训考核" />}
            {can('site.view') && <Item href="#/spd-check" icon={<FileSearch size={18} />} title="SPD 对接核查 / 新进人员" />}
          </div>
        </Card>
      )}

      <Card title="代理" count={<button className="m-btn sm" onClick={() => setSheet(true)}>设置代理</button>}>
        {active.length === 0 && forMe.length === 0 && <Empty>没有生效中的代理</Empty>}
        {active.map((d) => (
          <div key={d.id} className="m-item">
            <div className="m-grow">
              <div>由 {d.delegate_name} 代我处理</div>
              <div className="m-muted">{shortTime(d.start_at)} 至 {shortTime(d.end_at)}{d.reason ? ` · ${d.reason}` : ''}</div>
            </div>
            <button className="m-btn sm" onClick={() => void cancelDelegation(d.id)}>取消</button>
          </div>
        ))}
        {forMe.map((d) => (
          <div key={d.id} className="m-item"><div className="m-grow"><div>我代 {d.user_name} 处理</div><div className="m-muted">至 {shortTime(d.end_at)}</div></div></div>
        ))}
      </Card>

      <Card title="提醒设置">
        {!prefs ? <Empty>加载中…</Empty> : (
          <div className="m-stack">
            <div className="m-muted m-small">必达消息（加急、超时转交、找不到处理人等）不受下面开关影响。</div>
            {prefs.categories.map((c: any) => (
              <div key={c.code} className="m-row between">
                <span>{c.label}</span>
                <div className="m-row">
                  <label className="m-row m-small"><input type="checkbox" checked={c.wechat} onChange={(e) => void savePrefs({ categories: [{ ...c, wechat: e.target.checked }] })} />微信</label>
                  <label className="m-row m-small"><input type="checkbox" checked={c.sms} onChange={(e) => void savePrefs({ categories: [{ ...c, sms: e.target.checked }] })} />短信</label>
                </div>
              </div>
            ))}
            <div className="m-grid2">
              <Field label="免打扰开始"><input className="m-input" type="time" value={prefs.quiet_start} onChange={(e) => void savePrefs({ quiet_start: e.target.value })} /></Field>
              <Field label="免打扰结束"><input className="m-input" type="time" value={prefs.quiet_end} onChange={(e) => void savePrefs({ quiet_end: e.target.value })} /></Field>
            </div>
            <div className="m-muted m-small">免打扰期间的普通消息不推送，第二天早报里汇总。</div>
          </div>
        )}
      </Card>

      <Card title="微信">
        {prefs?.wechat_bound ? (
          <div className="m-row between">
            <span>已绑定{prefs.wechat_bound_at ? `（${shortTime(prefs.wechat_bound_at)}）` : ''}</span>
            <button className="m-btn sm danger" onClick={() => void unbind()}>解绑</button>
          </div>
        ) : (
          <div className="m-muted">未绑定。在微信里打开本页面并登录，即可绑定，之后自动登录、接收推送。</div>
        )}
      </Card>

      <div className="m-actions">
        <button className="m-btn" onClick={toggleTheme}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}{theme === 'dark' ? '浅色' : '深色'}</button>
        <button className="m-btn danger" onClick={() => void logout()}><LogOut size={16} />退出登录</button>
      </div>

      <Sheet open={sheet} title="设置代理" onClose={() => setSheet(false)}>
        <Field label="代理人"><UserSelect value={form.delegate} onChange={(u) => setForm({ ...form, delegate: u })} /></Field>
        <div className="m-grid2">
          <Field label="开始"><input className="m-input" type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field>
          <Field label="结束"><input className="m-input" type="datetime-local" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        </div>
        <Field label="原因（可选）"><input className="m-input" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="如：休假" /></Field>
        <button className="m-btn primary block" onClick={() => void createDelegation()}>确认</button>
      </Sheet>
    </Page>
  );
}
