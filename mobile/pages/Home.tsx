// 首页：待我处理（已超时 / 今天 / 其他，含仓储待办）、卡住的合同、到期款项、维保与借出到期、快捷入口；
// 现场运维（S6）入口与计数：我的计划、我的异常、验收、培训、SPD 核查（按权限显示）
import React, { useEffect, useState } from 'react';
import { ScanLine, Wrench, Wallet, MessageSquarePlus, PackagePlus, PackageMinus, Handshake, AlertTriangle, ClipboardList, CircleAlert, BadgeCheck, GraduationCap, FileSearch } from 'lucide-react';
import { go, http, shortTime, todayStr, yuan } from '../lib';
import { Card, Empty, Item, Page, SlaPill, useApp } from '../ui';

const KIND_LABEL: Record<string, string> = {
  FLOW_TASK: '合同', REPAIR: '维修', RECEIPT_CONFIRM: '收款', FOLLOWUP: '跟进',
  // 仓储（S5）
  CONFIRM: '确认', TRANSFER_RECEIVE: '调拨', STOCKTAKE: '盘点', INSPECTION: '验收', OLD_PART: '旧件',
};

interface SiteTile { label: string; icon: React.ComponentType<{ size?: number }>; to: string; count: number; alert: boolean }

/** 现场运维入口：各自读“我的”列表计数（读不到就只显示入口） */
function SiteTiles() {
  const { can } = useApp();
  const [tiles, setTiles] = useState<SiteTile[] | null>(null);
  useEffect(() => {
    const today = todayStr();
    const jobs: Array<Promise<SiteTile | null>> = [];
    const count = <T,>(path: string, fn: (rows: T[]) => Omit<SiteTile, 'label' | 'icon' | 'to'> | null, base: Pick<SiteTile, 'label' | 'icon' | 'to'>) =>
      http<T[]>(path).then((rows) => {
        const r = fn(rows);
        return r ? { ...base, ...r } : null;
      }).catch(() => ({ ...base, count: 0, alert: false }));
    if (can('site.inspect')) {
      jobs.push(count<any>('/maintenance-plans?mine=1&status=OPEN', (rows) => ({ count: rows.length, alert: rows.some((p) => p.status === 'OVERDUE' || p.due_date < today) }), { label: '我的计划', icon: ClipboardList, to: '#/plans' }));
    }
    if (can(['site.inspect', 'site.manage', 'site.view'])) {
      jobs.push(count<any>('/site-issues?mine=1&status=OPEN', (rows) => (rows.length || can(['site.inspect', 'site.manage']) ? { count: rows.length, alert: rows.some((i) => i.overdue) } : null), { label: '我的异常', icon: CircleAlert, to: '#/issues' }));
    }
    if (can('site.acceptance')) {
      jobs.push(count<any>('/acceptances?mine=1', (rows) => ({ count: rows.filter((a) => !['ACCEPTED', 'CONDITIONAL'].includes(a.status)).length, alert: false }), { label: '安装验收', icon: BadgeCheck, to: '#/acceptances' }));
    }
    if (can('site.training')) {
      jobs.push(count<any>('/trainings?mine=1', (rows) => ({ count: rows.filter((t) => t.signin_open).length, alert: false }), { label: '培训', icon: GraduationCap, to: '#/trainings' }));
    }
    if (can('site.view')) {
      // 只有驻场人员有核查待办
      jobs.push(count<any>('/spd-checks?mine=1', (rows) => (rows.length ? { count: rows.filter((c) => c.status !== 'SUBMITTED').length, alert: false } : null), { label: 'SPD 核查', icon: FileSearch, to: '#/spd-check' }));
    }
    if (!jobs.length) return setTiles([]);
    void Promise.all(jobs).then((r) => setTiles(r.filter((x): x is SiteTile => Boolean(x))));
  }, []);
  if (!tiles?.length) return null;
  return (
    <Card title="现场运维">
      <div className="m-shortcuts">
        {tiles.map((x) => {
          const Icon = x.icon;
          return (
            <button key={x.label} className={`m-shortcut ${x.alert ? 'alert' : ''}`} onClick={() => go(x.to)}>
              <span className="m-shortcut-icon"><Icon size={20} /></span>
              {x.label}
              {x.count > 0 && <span className="m-badge">{x.count > 99 ? '99+' : x.count}</span>}
            </button>
          );
        })}
      </div>
    </Card>
  );
}

export function HomePage() {
  const { me, setUnread } = useApp();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    http<any>('/mobile/home').then((d) => {
      setData(d);
      setUnread(d.unread);
    }).catch((e) => setError(e.message));
  }, []);

  const s = data?.shortcuts ?? {};
  const shortcuts = [
    { show: true, label: '扫一扫', icon: ScanLine, to: '#/scan' },
    { show: s.repair, label: '报修', icon: Wrench, to: '#/scan?then=repair' },
    { show: s.receipt, label: '登记收款', icon: Wallet, to: '#/receipt' },
    { show: s.followup, label: '记跟进', icon: MessageSquarePlus, to: '#/followup' },
    { show: s.stock_in, label: '扫码入库', icon: PackagePlus, to: '#/stock/IN' },
    { show: s.stock_out, label: '扫码出库', icon: PackageMinus, to: '#/stock/OUT' },
    { show: s.loan, label: '借出', icon: Handshake, to: '#/loan' },
  ].filter((x) => x.show);

  const todoList = (items: any[]) =>
    items.map((t) => (
      <Item
        key={`${t.kind}-${t.id}`}
        href={t.link_path}
        title={<>{t.urgent && <span className="m-pill bad">加急</span>} {t.title}</>}
        sub={[KIND_LABEL[t.kind], t.sub].filter(Boolean).join(' · ') + (t.due_at ? ` · 截止 ${shortTime(t.due_at)}` : '')}
        right={<SlaPill sla={t.sla} />}
      />
    ));

  return (
    <Page title={`你好，${me.display_name}`} backable={false}>
      {me.acting_delegation && <div className="m-banner">你的待办已由 {me.acting_delegation.delegate_name} 代理至 {shortTime(me.acting_delegation.end_at)}</div>}
      <div className="m-shortcuts">
        {shortcuts.map((x) => {
          const Icon = x.icon;
          return (
            <button key={x.label} className="m-shortcut" onClick={() => go(x.to)}>
              <span className="m-shortcut-icon"><Icon size={20} /></span>
              {x.label}
            </button>
          );
        })}
      </div>
      {error && <div className="m-banner bad">{error}</div>}
      <SiteTiles />
      {!data ? <Empty>加载中…</Empty> : (
        <>
          {data.stuck_contracts > 0 && (
            <a className="m-banner" href="#/contracts?stuck=1"><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> 我发起或负责的合同中有 {data.stuck_contracts} 份卡住了，点此查看</a>
          )}
          <Card title="待我处理" count={data.todo_count}>
            {data.todo_count === 0 && <Empty>都处理完了</Empty>}
            {data.todos.overdue.length > 0 && <><div className="m-muted m-small" style={{ color: 'var(--ew-error)' }}>已超时</div>{todoList(data.todos.overdue)}</>}
            {data.todos.today.length > 0 && <><div className="m-muted m-small">今天到期</div>{todoList(data.todos.today)}</>}
            {data.todos.other.length > 0 && <><div className="m-muted m-small">其他</div>{todoList(data.todos.other)}</>}
          </Card>
          {data.money_due.length > 0 && (
            <Card title="7 天内到期的款项" count={data.money_due.length}>
              {data.money_due.map((m: any, i: number) => (
                <Item
                  key={i}
                  href={`#/contract/${m.contract_type}/${m.contract_id}`}
                  title={`${m.direction === 'IN' ? '应收' : '应付'} ${m.term_name} ${yuan(m.amount)}`}
                  sub={`${m.contract_no} ${m.partner_name ?? ''}`}
                  right={<span className={`m-pill ${m.status === 'OVERDUE' ? 'bad' : 'warn'}`}>{m.status === 'OVERDUE' ? '已逾期' : shortTime(m.plan_date)}</span>}
                />
              ))}
            </Card>
          )}
          {data.device_due.length > 0 && (
            <Card title="维保与借出到期" count={data.device_due.length}>
              {data.device_due.map((d: any, i: number) => (
                <Item
                  key={i}
                  href={d.link_path}
                  title={d.kind === 'WARRANTY' ? `维保到期 · ${d.terminal_customer_name ?? d.contract_no}` : `借出到期 · ${d.borrower_name ?? ''}`}
                  sub={d.kind === 'WARRANTY' ? `${d.contract_no} · ${d.device_count} 台` : `${d.loan_no}${d.terminal_customer_name ? ` · ${d.terminal_customer_name}` : ''}`}
                  right={<span className={`m-pill ${d.overdue ? 'bad' : 'warn'}`}>{d.overdue ? '已逾期' : shortTime(d.due_date)}</span>}
                />
              ))}
            </Card>
          )}
        </>
      )}
    </Page>
  );
}

