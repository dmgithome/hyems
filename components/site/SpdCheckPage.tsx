import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Send } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { useFocusTarget } from '../../store/navFocus';
import { Modal } from '../Modal';
import { previousMonth, SEVERITY_LABELS, validateSpdCheck, type Severity } from '../../shared/domain/siteOps';
import type { SpdCheck, SpdCheckInput } from '../../types';
import {
  AttachmentLink, Dialog, EmptyRow, errMsg, Field, fmtTime, PageHeader, Pill, StatusPill, TerminalSelect, todayStr, UploadButton, useSiteVersion, useTerminals,
} from './common';

// --------------------------------------------
// SPD 对接核查（S6 需求 16）：每月 5 日为有在用设备的医院生成上月核查待办（给驻场人员）；
// 填写日清差异总数与当日处理数、月结对账（三方确认附件）、近效期 / 库存下限 / 离线故障三类预警推送（各附截图）；
// 发现的问题可转异常跟踪。核查记录是考核第 34、35 项的证据。
// --------------------------------------------

const yes = (v: number | null | undefined) => Boolean(v);
const PUSHES: Array<{ key: 'push_expiry' | 'push_low_stock' | 'push_offline'; label: string }> = [
  { key: 'push_expiry', label: '近效期预警' },
  { key: 'push_low_stock', label: '库存下限预警' },
  { key: 'push_offline', label: '离线故障预警' },
];

export const SpdCheckPage: React.FC = () => {
  const [month, setMonth] = useState(previousMonth(todayStr()));
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [mine, setMine] = useState(false);
  const [rows, setRows] = useState<SpdCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<SpdCheck | null>(null);
  const terminals = useTerminals();
  // 从「我的待办」进入：切到该核查的月份并打开（WP6）
  useFocusTarget('spd-checks', (t) => {
    if (!t.id) return;
    api.getSpdCheck(t.id)
      .then((c) => { setMonth(c.month); setOpen(c); })
      .catch((e) => toast.error(errMsg(e, '加载核查记录失败')));
  });
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getSpdChecks({ month: month || undefined, terminal_customer_id: terminalId, mine })
      .then((list) => {
        if (cancelled) return;
        setRows(list);
        setOpen((cur) => (cur ? list.find((x) => x.id === cur.id) ?? cur : cur));
      })
      .catch((e) => toast.error(errMsg(e, '加载核查记录失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [month, terminalId, mine, version]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="spd check"
        title="SPD 核查"
        subtitle="每月 5 日系统为有在用设备的医院生成上月核查待办，由驻场人员填写日清月结与三类预警推送情况并附截图；提交后不可修改。"
      />
      <div className="ew-card flex flex-wrap items-center gap-3 p-4">
        <input type="month" className="ew-input w-44" value={month} onChange={(e) => setMonth(e.target.value)} />
        <div className="w-64"><TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} /></div>
        <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我驻场的医院</label>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">医院</th>
              <th className="text-left">月份</th>
              <th className="text-right">日清差异 / 当日处理</th>
              <th className="text-left">月结对账</th>
              <th className="text-left">预警推送</th>
              <th className="text-left">状态</th>
              <th className="text-left">核查人</th>
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={7} loading={loading} text="该月没有核查待办（每月 5 日自动生成）" />
            ) : (
              rows.map((c) => (
                <tr key={c.id} className="cursor-pointer" onClick={() => setOpen(c)}>
                  <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{c.terminal_customer_name}</td>
                  <td>{c.month}</td>
                  <td className="text-right font-mono">{c.daily_diff_total ?? '—'} / {c.daily_diff_same_day ?? '—'}</td>
                  <td>{c.monthly_reconciled == null ? '—' : yes(c.monthly_reconciled) ? <Pill tone="success">已完成</Pill> : <Pill tone="warning">未完成</Pill>}</td>
                  <td className="text-xs">{PUSHES.map((p) => `${p.label.replace('预警', '')}${c[p.key] == null ? '—' : yes(c[p.key]) ? '✓' : '✗'}`).join('　')}</td>
                  <td><StatusPill status={c.status} text={c.status === 'SUBMITTED' ? '已提交' : '待填写'} /></td>
                  <td>{c.checker_name ?? '—'}{c.submitted_at ? <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{fmtTime(c.submitted_at)}</div> : null}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {open && <SpdCheckModal check={open} onClose={() => setOpen(null)} />}
    </div>
  );
};

type Form = {
  daily_diff_total: string;
  daily_diff_same_day: string;
  monthly_reconciled: boolean;
  monthly_attachment_id: number | null;
  push_expiry: boolean;
  push_expiry_attachment_id: number | null;
  push_low_stock: boolean;
  push_low_stock_attachment_id: number | null;
  push_offline: boolean;
  push_offline_attachment_id: number | null;
  note: string;
};

const toForm = (c: SpdCheck): Form => ({
  daily_diff_total: c.daily_diff_total == null ? '' : String(c.daily_diff_total),
  daily_diff_same_day: c.daily_diff_same_day == null ? '' : String(c.daily_diff_same_day),
  monthly_reconciled: yes(c.monthly_reconciled), monthly_attachment_id: c.monthly_attachment_id,
  push_expiry: yes(c.push_expiry), push_expiry_attachment_id: c.push_expiry_attachment_id,
  push_low_stock: yes(c.push_low_stock), push_low_stock_attachment_id: c.push_low_stock_attachment_id,
  push_offline: yes(c.push_offline), push_offline_attachment_id: c.push_offline_attachment_id,
  note: c.note ?? '',
});

const toInput = (f: Form): SpdCheckInput => ({
  daily_diff_total: f.daily_diff_total === '' ? null : Number(f.daily_diff_total),
  daily_diff_same_day: f.daily_diff_same_day === '' ? null : Number(f.daily_diff_same_day),
  monthly_reconciled: f.monthly_reconciled, monthly_attachment_id: f.monthly_attachment_id,
  push_expiry: f.push_expiry, push_expiry_attachment_id: f.push_expiry_attachment_id,
  push_low_stock: f.push_low_stock, push_low_stock_attachment_id: f.push_low_stock_attachment_id,
  push_offline: f.push_offline, push_offline_attachment_id: f.push_offline_attachment_id,
  note: f.note.trim() || null,
});

const SpdCheckModal: React.FC<{ check: SpdCheck; onClose: () => void }> = ({ check, onClose }) => {
  const [f, setF] = useState<Form>(toForm(check));
  const [busy, setBusy] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const canView = useCan('site.view');
  const editable = check.status === 'PENDING' && canView;
  useEffect(() => setF(toForm(check)), [check]);

  const save = async (submit: boolean) => {
    const input = toInput(f);
    const v = validateSpdCheck(input, submit);
    if (v.length) return toast.error(v[0].message);
    setBusy(true);
    try {
      if (submit) await api.submitSpdCheck(check.id, input);
      else await api.saveSpdCheck(check.id, input);
      toast.success(submit ? '核查记录已提交' : '已保存');
      if (submit) onClose();
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const slot = (flagKey: keyof Form, attKey: keyof Form, label: string, attLabel: string) => (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
      <label className="inline-flex min-w-[10rem] items-center gap-1.5 font-medium" style={{ color: 'var(--ew-text-primary)' }}>
        <input type="checkbox" disabled={!editable} checked={Boolean(f[flagKey])} onChange={(e) => setF({ ...f, [flagKey]: e.target.checked })} />
        {label}
      </label>
      <AttachmentLink id={f[attKey] as number | null} label={attLabel} />
      {editable && (
        <UploadButton entityType="SPD_CHECK" entityId={check.id} kind="SCREENSHOT" label={f[attKey] ? '重新上传' : `上传${attLabel}`} accept="image/*,.pdf,.xlsx"
          onUploaded={(items) => setF((prev) => ({ ...prev, [attKey]: items[items.length - 1].id }))} />
      )}
    </div>
  );

  return (
    <>
      <Modal isOpen onClose={() => !busy && onClose()} title={`SPD 核查 · ${check.terminal_customer_name} · ${check.month}`}
        footer={
          <>
            <button type="button" className="ew-btn-outline" onClick={() => setIssueOpen(true)} disabled={busy}>发现问题，转异常跟踪</button>
            <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>关闭</button>
            {editable && <button type="button" className="ew-btn-outline" onClick={() => void save(false)} disabled={busy}>保存</button>}
            {editable && <button type="button" className="ew-btn-primary" onClick={() => void save(true)} disabled={busy}><Send size={16} />提交</button>}
          </>
        }>
        <div className="space-y-3">
          {check.status === 'SUBMITTED' && <div className="ew-hint">已于 {fmtTime(check.submitted_at)} 由 {check.checker_name ?? '—'} 提交，不可修改。</div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="日清差异总数" required><input type="number" min={0} className="ew-input" disabled={!editable} value={f.daily_diff_total} onChange={(e) => setF({ ...f, daily_diff_total: e.target.value })} /></Field>
            <Field label="其中当日处理数" required><input type="number" min={0} className="ew-input" disabled={!editable} value={f.daily_diff_same_day} onChange={(e) => setF({ ...f, daily_diff_same_day: e.target.value })} /></Field>
          </div>
          {slot('monthly_reconciled', 'monthly_attachment_id', '月结对账已完成', '三方确认附件')}
          {PUSHES.map((p) => <React.Fragment key={p.key}>{slot(p.key, `${p.key}_attachment_id` as keyof Form, `${p.label}已推送到 SPD`, '截图')}</React.Fragment>)}
          <Field label="备注"><textarea className="ew-input ew-textarea" rows={2} disabled={!editable} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          <div className="ew-hint">勾选“已完成 / 已推送”时须上传对应附件；提交时日清两项必填。</div>
        </div>
      </Modal>
      {issueOpen && <ToIssueDialog check={check} onClose={() => setIssueOpen(false)} />}
    </>
  );
};

const ToIssueDialog: React.FC<{ check: SpdCheck; onClose: () => void }> = ({ check, onClose }) => {
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<Severity>('MEDIUM');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!description.trim()) return toast.error('请填写问题说明');
    setBusy(true);
    try {
      const i = await api.spdCheckToIssue(check.id, { description: description.trim(), severity });
      toast.success(`已生成异常 ${i.issue_no}，责任人 ${i.owner_name ?? ''}`.trim());
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title="核查问题转异常跟踪"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>转异常跟踪</button></>}>
      <div className="space-y-3">
        <Field label="严重程度">
          <select className="ew-input" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {(Object.keys(SEVERITY_LABELS) as Severity[]).map((k) => <option key={k} value={k}>{SEVERITY_LABELS[k]}</option>)}
          </select>
        </Field>
        <Field label="问题说明" required><textarea className="ew-input ew-textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="如：离线故障预警未推送到 SPD" /></Field>
        <div className="ew-hint">责任人为该院默认运维工程师。</div>
      </div>
    </Dialog>
  );
};
