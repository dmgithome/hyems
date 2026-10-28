import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Lock, Plus, Printer, RefreshCw, Save, Trash2, Unlock } from 'lucide-react';
import { api } from '../../services/api';
import { previousMonth } from '../../shared/domain/siteOps';
import type { MonthlyPlanRow, MonthlyReport, MonthlyReportListItem, MonthlyWork } from '../../types';
import {
  EmptyRow, errMsg, fmtTime, PageHeader, Pill, PromptModal, Section, todayStr, usePrompt, useSiteVersion,
} from './common';

// --------------------------------------------
// 运维月报（S6 需求 18，HW-TZ-04）：每月 1 日自动生成上月草稿；13 项指标自动计算（分母为 0 显示“—”），
// 未达标须填写原因；本月完成工作、下月计划自动列出（自动条目只能加备注），可补充条目；
// 部门负责人定稿，发现数据有误可撤回定稿（原因必填、留痕）；打印版式
// --------------------------------------------

interface Row<T> {
  auto: boolean;
  /** 自动条目序号（后端按此回写备注） */
  key?: number;
  data: T;
}

const toRows = <T extends { manual?: boolean }>(list: T[]): Array<Row<T>> => {
  let k = 0;
  return list.map((w) => (w.manual ? { auto: false, data: w } : { auto: true, key: k++, data: w }));
};

export const MonthlyReportPage: React.FC = () => {
  const [list, setList] = useState<MonthlyReportListItem[]>([]);
  const [month, setMonth] = useState(previousMonth(todayStr()));
  const version = useSiteVersion();

  useEffect(() => {
    // 打开一个还没有月报的月份时后端会生成草稿，切换月份后重新取列表
    api.getMonthlyReports().then(setList).catch((e) => toast.error(errMsg(e, '加载月报列表失败')));
  }, [version, month]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="monthly report"
        title="运维月报"
        subtitle="每月 1 日自动生成上月草稿；指标口径与 HW-TZ-04 一致，不手算。运维负责人或部门负责人可编辑，部门负责人定稿。"
      />
      <div className="grid gap-5 lg:grid-cols-[14rem_1fr]">
        <div className="ew-card space-y-2 p-3">
          <input type="month" className="ew-input" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} title="打开任一月份（没有时自动生成草稿）" />
          <div className="space-y-1">
            {list.length === 0 && <div className="px-2 py-4 text-center text-xs" style={{ color: 'var(--ew-text-muted)' }}>还没有月报</div>}
            {list.map((r) => (
              <button
                key={r.month}
                type="button"
                className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm"
                style={r.month === month ? { background: 'var(--ew-primary-tint)', color: 'var(--ew-primary)' } : { color: 'var(--ew-text-secondary)' }}
                onClick={() => setMonth(r.month)}
              >
                <span className="font-mono">{r.month}</span>
                <Pill tone={r.status === 'FINAL' ? 'success' : 'info'}>{r.status === 'FINAL' ? '已定稿' : '草稿'}</Pill>
              </button>
            ))}
          </div>
        </div>
        <MonthlyReportView month={month} />
      </div>
    </div>
  );
};

const MonthlyReportView: React.FC<{ month: string }> = ({ month }) => {
  const [r, setR] = useState<MonthlyReport | null>(null);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [works, setWorks] = useState<Array<Row<MonthlyWork>>>([]);
  const [plan, setPlan] = useState<Array<Row<MonthlyPlanRow>>>([]);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [prompt, ask] = usePrompt();
  const version = useSiteVersion();

  const load = (x: MonthlyReport) => {
    setR(x);
    setReasons(Object.fromEntries(x.metrics.map((m) => [m.no, m.reason ?? ''])));
    setWorks(toRows(x.works));
    setPlan(toRows(x.plan));
    setNotes(x.notes ?? '');
  };

  useEffect(() => {
    let cancelled = false;
    setR(null);
    api.getMonthlyReport(month)
      .then((x) => { if (!cancelled) load(x); })
      .catch((e) => toast.error(errMsg(e, '加载月报失败')));
    return () => { cancelled = true; };
  }, [month, version]);

  const dirty = useMemo(() => {
    if (!r) return false;
    return JSON.stringify(reasons) !== JSON.stringify(Object.fromEntries(r.metrics.map((m) => [m.no, m.reason ?? ''])))
      || JSON.stringify(works.map((w) => w.data)) !== JSON.stringify(r.works)
      || JSON.stringify(plan.map((w) => w.data)) !== JSON.stringify(r.plan)
      || notes !== (r.notes ?? '');
  }, [r, reasons, works, plan, notes]);

  if (!r) return <div className="ew-card text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>;
  const draft = r.status === 'DRAFT';

  const run = async (fn: () => Promise<MonthlyReport>, ok: string) => {
    setBusy(true);
    try {
      load(await fn());
      toast.success(ok);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const payload = () => {
    const bad = [...works, ...plan].find((w) => !w.auto && !String(w.data.content ?? '').trim());
    if (bad) {
      toast.error('补充条目须填写内容');
      return null;
    }
    const pack = <T extends { manual?: boolean; note?: string }>(rows: Array<Row<T>>) => rows.map((w) => (w.auto ? { key: w.key, note: w.data.note ?? '' } : { ...w.data, manual: true }));
    return { reasons, works: pack(works), plan: pack(plan), notes };
  };

  const save = () => {
    const p = payload();
    if (p) void run(() => api.saveMonthlyReport(month, p), '月报已保存');
  };

  const regenerate = () => {
    if (dirty && !window.confirm('有未保存的修改，重新计算会以已保存的内容为准（已保存的原因与补充条目会保留）。继续？')) return;
    void run(() => api.regenerateMonthlyReport(month), '已按最新数据重新计算');
  };

  const finalize = async () => {
    if (dirty) {
      const p = payload();
      if (!p) return;
      setBusy(true);
      try {
        load(await api.saveMonthlyReport(month, p));
      } catch (e) {
        setBusy(false);
        return toast.error(errMsg(e));
      }
      setBusy(false);
    }
    await run(() => api.finalizeMonthlyReport(month), '月报已定稿');
  };

  const reopen = () => ask({
    title: `撤回定稿 · ${month}`,
    label: '撤回原因',
    danger: true,
    confirmText: '撤回定稿',
    hint: '撤回后月报回到草稿，撤回记录写入备注。',
    onSubmit: async (reason) => { load(await api.reopenMonthlyReport(month, reason)); toast.success('已撤回定稿'); },
  });

  const print = () => { api.printMonthlyReport(month).catch((e) => toast.error(errMsg(e, '打开打印版失败'))); };

  const updWork = (i: number, patch: Partial<MonthlyWork>) => setWorks((prev) => prev.map((w, idx) => (idx === i ? { ...w, data: { ...w.data, ...patch } } : w)));
  const updPlan = (i: number, patch: Partial<MonthlyPlanRow>) => setPlan((prev) => prev.map((w, idx) => (idx === i ? { ...w, data: { ...w.data, ...patch } } : w)));
  const cell = (value: string | undefined, onChange: (v: string) => void, editable: boolean, placeholder?: string, type = 'text') =>
    editable ? <input type={type} className="ew-input" value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /> : <span>{value || '—'}</span>;

  return (
    <div className="space-y-4">
      <div className="ew-card flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-bold" style={{ color: 'var(--ew-text-primary)' }}>{month.replace('-', ' 年 ')} 月</h3>
        <Pill tone={draft ? 'info' : 'success'}>{draft ? '草稿' : '已定稿'}</Pill>
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          生成 {fmtTime(r.generated_at)}{r.updated_by_name ? ` · ${r.updated_by_name} 编辑于 ${fmtTime(r.updated_at)}` : ''}{r.finalized_by_name ? ` · ${r.finalized_by_name} 定稿于 ${fmtTime(r.finalized_at)}` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={print}><Printer size={14} />打印</button>
          {draft && <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={regenerate}><RefreshCw size={14} />重新计算</button>}
          {draft && <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy || !dirty} onClick={save}><Save size={14} />保存</button>}
          {draft && <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void finalize()}><Lock size={14} />定稿</button>}
          {!draft && <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={reopen}><Unlock size={14} />撤回定稿</button>}
        </div>
      </div>

      <Section title="一、本月运维指标">
        <table className="ew-table w-full text-xs">
          <thead>
            <tr><th className="text-right">序号</th><th className="text-left">指标</th><th className="text-left">目标</th><th className="text-right">本月实际</th><th className="text-right">分子 / 分母</th><th className="text-left">未达标原因及措施</th></tr>
          </thead>
          <tbody>
            {r.metrics.map((m) => (
              <tr key={m.no}>
                <td className="text-right font-mono">{m.no}</td>
                <td>{m.name}</td>
                <td>{m.target}</td>
                <td className="text-right font-mono font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{m.display}</td>
                <td className="text-right font-mono">{m.denominator == null ? (m.numerator ?? '—') : `${m.numerator ?? 0} / ${m.denominator}`}</td>
                <td className="min-w-[16rem]">{cell(reasons[m.no], (v) => setReasons({ ...reasons, [m.no]: v }), draft, '达标可不填')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="ew-hint">分母为 0（如本月没有需要到场的工单）显示“—”，不计 0% 或 100%。定稿时未达标指标须填写原因。</div>
      </Section>

      <Section
        title="二、本月运维工作完成情况"
        actions={draft ? <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setWorks((prev) => [...prev, { auto: false, data: { manual: true, hospital: '', content: '', category: '', ref_no: '', note: '' } }])}><Plus size={14} />补充条目</button> : undefined}
      >
        <table className="ew-table w-full text-xs">
          <thead><tr><th className="text-left">医院 / 项目</th><th className="text-left">工作完成情况</th><th className="text-left">类别</th><th className="text-left">关联编号</th><th className="text-left">备注</th><th /></tr></thead>
          <tbody>
            {works.length === 0 ? <EmptyRow colSpan={6} text="本月没有自动列出的工作" /> : works.map((w, i) => (
              <tr key={i}>
                <td>{cell(w.data.hospital, (v) => updWork(i, { hospital: v }), draft && !w.auto)}</td>
                <td className="min-w-[14rem]">{cell(w.data.content, (v) => updWork(i, { content: v }), draft && !w.auto)}</td>
                <td>{cell(w.data.category, (v) => updWork(i, { category: v }), draft && !w.auto)}</td>
                <td className="font-mono">{cell(w.data.ref_no, (v) => updWork(i, { ref_no: v }), draft && !w.auto)}</td>
                <td>{cell(w.data.note, (v) => updWork(i, { note: v }), draft)}</td>
                <td className="whitespace-nowrap text-right">
                  {w.auto ? <span style={{ color: 'var(--ew-text-muted)' }}>自动</span> : draft && <button type="button" className="ew-btn-icon-sm" title="删除" onClick={() => setWorks((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={13} /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section
        title="三、下月工作计划"
        actions={draft ? <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setPlan((prev) => [...prev, { auto: false, data: { manual: true, hospital: '', content: '', category: '', owner: '', due_date: '' } }])}><Plus size={14} />补充条目</button> : undefined}
      >
        <table className="ew-table w-full text-xs">
          <thead><tr><th className="text-left">医院 / 项目</th><th className="text-left">计划工作内容</th><th className="text-left">类别</th><th className="text-left">责任人</th><th className="text-left">计划完成</th><th className="text-left">备注</th><th /></tr></thead>
          <tbody>
            {plan.length === 0 ? <EmptyRow colSpan={7} text="没有自动列出的计划" /> : plan.map((w, i) => (
              <tr key={i}>
                <td>{cell(w.data.hospital, (v) => updPlan(i, { hospital: v }), draft && !w.auto)}</td>
                <td className="min-w-[14rem]">{cell(w.data.content, (v) => updPlan(i, { content: v }), draft && !w.auto)}</td>
                <td>{cell(w.data.category, (v) => updPlan(i, { category: v }), draft && !w.auto)}</td>
                <td>{cell(w.data.owner, (v) => updPlan(i, { owner: v }), draft && !w.auto)}</td>
                <td>{cell(w.data.due_date, (v) => updPlan(i, { due_date: v }), draft && !w.auto, undefined, 'date')}</td>
                <td>{w.auto ? cell(w.data.note, (v) => updPlan(i, { note: v }), draft) : ''}</td>
                <td className="whitespace-nowrap text-right">
                  {w.auto ? <span style={{ color: 'var(--ew-text-muted)' }}>自动</span> : draft && <button type="button" className="ew-btn-icon-sm" title="删除" onClick={() => setPlan((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={13} /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="备注">
        {draft ? <textarea className="ew-input ew-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /> : <div className="whitespace-pre-wrap text-sm">{r.notes || '—'}</div>}
      </Section>
      <PromptModal state={prompt} onClose={() => ask(null)} />
    </div>
  );
};
