import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Search } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { useFocusTarget } from '../../store/navFocus';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { ConfirmDialog } from '../ConfirmDialog';
import { defaultIssueDue, SEVERITY_DUE_DAYS, SEVERITY_LABELS, type Severity } from '../../shared/domain/siteOps';
import type { Device, SiteIssue } from '../../types';
import {
  Dialog, EmptyRow, errMsg, Field, FilterChips, fmtTime, InfoGrid, ISSUE_SOURCE_TEXT, ISSUE_STATUS_TEXT, LogList, Overlay, PageHeader, PhotoField, Pill,
  StatusPill, TerminalSelect, todayStr, useSiteVersion, useTerminals,
} from './common';

// --------------------------------------------
// 异常跟踪（S6 需求 9）：来自巡查养护、验收遗留、SPD 核查或手工登记；
// 关闭前填写验证结果（可附照片）；可转维修工单、转交责任人、调整期限（原因必填）。
// 到期前 1 天提醒责任人，逾期每个工作日提醒，逾期 3 天提醒运维负责人。
// --------------------------------------------

type Filter = 'OPEN' | 'DONE' | 'TO_REPAIR' | 'CANCELLED' | 'ALL';
const SEVERITY_TONE: Record<Severity, 'danger' | 'warning' | 'neutral'> = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' };
const LOG_TEXT: Record<string, string> = { CREATE: '登记', CLOSE: '关闭', TO_REPAIR: '转维修工单', TRANSFER: '转交', ADJUST_DUE: '调整期限' };

export const SiteIssuePage: React.FC = () => {
  const [rows, setRows] = useState<SiteIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const canEdit = useCan(['site.inspect', 'site.manage']);
  // 从「我的待办」进入：打开该异常（WP6）
  useFocusTarget('site-issues', (t) => { if (t.id) setOpenId(t.id); });
  const terminals = useTerminals();
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getSiteIssues({ status: filter === 'ALL' ? undefined : filter, terminal_customer_id: terminalId, mine })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载异常失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [filter, terminalId, mine, version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return !kw ? rows : rows.filter((i) => [i.issue_no, i.description, i.device_sn, i.terminal_customer_name, i.owner_name, i.source_ref].some((x) => String(x ?? '').toLowerCase().includes(kw)));
  }, [rows, q]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="issue tracking"
        title="异常跟踪"
        subtitle={`巡查发现的问题要有人跟到底。默认期限：高 ${SEVERITY_DUE_DAYS.HIGH} 天、中 ${SEVERITY_DUE_DAYS.MEDIUM} 天、低 ${SEVERITY_DUE_DAYS.LOW} 天；关闭前须填写验证结果。`}
        actions={canEdit && <button type="button" className="ew-btn-primary" onClick={() => setCreating(true)}><Plus size={16} />登记异常</button>}
      />
      <div className="ew-card space-y-3 p-4">
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[{ value: 'OPEN', label: '处理中' }, { value: 'DONE', label: '已关闭' }, { value: 'TO_REPAIR', label: '已转维修' }, { value: 'CANCELLED', label: '已取消' }, { value: 'ALL', label: '全部' }]}
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} />
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="编号、说明、序列号、责任人" />
          </div>
          <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我负责的</label>
        </div>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">编号</th>
              <th className="text-left">严重程度</th>
              <th className="text-left">说明</th>
              <th className="text-left">医院 / 设备</th>
              <th className="text-left">来源</th>
              <th className="text-left">责任人</th>
              <th className="text-left">期限</th>
              <th className="text-left">状态</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="没有异常" />
            ) : (
              filtered.map((i) => (
                <tr key={i.id} className="cursor-pointer" onClick={() => setOpenId(i.id)}>
                  <td className="font-mono text-xs">{i.issue_no}</td>
                  <td><Pill tone={SEVERITY_TONE[i.severity]}>{i.severity_label}</Pill></td>
                  <td className="max-w-md">{i.description}</td>
                  <td>{i.terminal_customer_name || '—'}<div className="font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>{i.device_sn ?? ''}</div></td>
                  <td className="text-xs">{ISSUE_SOURCE_TEXT[i.source] ?? i.source}<div style={{ color: 'var(--ew-text-muted)' }}>{i.source_ref ?? ''}</div></td>
                  <td>{i.owner_name ?? '—'}</td>
                  <td className="text-xs" style={i.overdue ? { color: 'var(--ew-error)', fontWeight: 600 } : undefined}>{i.due_date}{i.overdue ? ' 已逾期' : ''}</td>
                  <td><StatusPill status={i.status} labels={ISSUE_STATUS_TEXT} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {creating && <IssueCreateModal onClose={() => setCreating(false)} onCreated={(i) => { setCreating(false); setOpenId(i.id); }} />}
      {openId != null && !creating && <IssueDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
};

const IssueCreateModal: React.FC<{ onClose: () => void; onCreated: (i: SiteIssue) => void }> = ({ onClose, onCreated }) => {
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [sn, setSn] = useState('');
  const [device, setDevice] = useState<Device | null>(null);
  const [severity, setSeverity] = useState<Severity>('MEDIUM');
  const [description, setDescription] = useState('');
  const [workaround, setWorkaround] = useState('');
  const [owner, setOwner] = useState<number | null>(null);
  const [due, setDue] = useState(defaultIssueDue('MEDIUM', todayStr()));
  const [busy, setBusy] = useState(false);

  const find = async () => {
    if (!sn.trim()) return;
    try {
      const res = await api.getDevices({ q: sn.trim(), limit: 5 });
      const d = res.data.find((x) => x.serial_number.toUpperCase() === sn.trim().toUpperCase()) ?? res.data[0] ?? null;
      setDevice(d);
      if (!d) return toast.error('没有找到设备');
      const site = await api.getDeviceSite(d.id).catch(() => null);
      if (site?.terminal_customer_id) setTerminalId(site.terminal_customer_id);
    } catch (e) {
      toast.error(errMsg(e, '查找失败'));
    }
  };

  const submit = async () => {
    if (!terminalId && !device) return toast.error('请选择医院或设备');
    if (!description.trim()) return toast.error('请填写异常说明');
    setBusy(true);
    try {
      const i = await api.createSiteIssue({ terminal_customer_id: terminalId, device_id: device?.id ?? null, severity, description: description.trim(), workaround: workaround.trim() || null, owner_id: owner, due_date: due || null });
      toast.success(`异常 ${i.issue_no} 已登记`);
      onCreated(i);
    } catch (e) {
      toast.error(errMsg(e, '登记失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={() => !busy && onClose()} title="登记异常"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '登记'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="设备序列号" hint="可选；填写后自动带出医院">
          <div className="flex gap-2">
            <input className="ew-input font-mono" value={sn} onChange={(e) => { setSn(e.target.value); setDevice(null); }} onKeyDown={(e) => e.key === 'Enter' && void find()} />
            <button type="button" className="ew-btn-outline" onClick={() => void find()}>查找</button>
          </div>
        </Field>
        <Field label="医院" required><TerminalSelect value={terminalId} onChange={setTerminalId} placeholder="请选择医院" /></Field>
        {device && <div className="text-sm sm:col-span-2" style={{ color: 'var(--ew-text-secondary)' }}>设备：{device.model_name} · {device.serial_number}</div>}
        <Field label="严重程度" required>
          <select className="ew-input" value={severity} onChange={(e) => { const s = e.target.value as Severity; setSeverity(s); setDue(defaultIssueDue(s, todayStr())); }}>
            {(Object.keys(SEVERITY_LABELS) as Severity[]).map((k) => <option key={k} value={k}>{SEVERITY_LABELS[k]}（默认 {SEVERITY_DUE_DAYS[k]} 天）</option>)}
          </select>
        </Field>
        <Field label="要求完成日期"><input type="date" className="ew-input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="异常说明" required className="sm:col-span-2"><textarea className="ew-input ew-textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="临时措施" className="sm:col-span-2"><input className="ew-input" value={workaround} onChange={(e) => setWorkaround(e.target.value)} /></Field>
        <Field label="责任人" hint="不选则为该院默认运维工程师"><UserPicker value={owner} onChange={setOwner} placeholder="默认工程师" /></Field>
      </div>
    </Modal>
  );
};

type IssueAction = 'CLOSE' | 'TRANSFER' | 'ADJUST';

const IssueDetailModal: React.FC<{ id: number; onClose: () => void }> = ({ id, onClose }) => {
  const [i, setI] = useState<SiteIssue | null>(null);
  const [action, setAction] = useState<IssueAction | null>(null);
  const [toRepair, setToRepair] = useState(false);
  const canEdit = useCan(['site.inspect', 'site.manage']);
  const version = useSiteVersion();

  useEffect(() => {
    api.getSiteIssue(id).then(setI).catch((e) => { toast.error(errMsg(e, '加载异常失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  if (!i) {
    return (
      <Modal isOpen onClose={onClose} title="异常">
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }
  const open = i.status === 'OPEN';

  return (
    <>
      <Modal isOpen onClose={onClose} title={`异常 ${i.issue_no}`}>
        <div className="space-y-4">
          <InfoGrid
            items={[
              ['状态', <StatusPill status={i.status} labels={ISSUE_STATUS_TEXT} />],
              ['严重程度', <Pill tone={SEVERITY_TONE[i.severity]}>{i.severity_label}</Pill>],
              ['医院', i.terminal_customer_name || '—'],
              ['设备', i.device_sn ? `${i.model_name ?? ''} ${i.device_sn}` : '—'],
              ['来源', `${ISSUE_SOURCE_TEXT[i.source] ?? i.source}${i.source_ref ? ` ${i.source_ref}` : ''}`],
              ['责任人', i.owner_name ?? '—'],
              ['要求完成', <span style={i.overdue ? { color: 'var(--ew-error)' } : undefined}>{i.due_date}{i.overdue ? '（已逾期）' : ''}</span>],
              ['登记时间', fmtTime(i.created_at)],
              ...(i.adjust_reason ? [['期限调整', i.adjust_reason] as [string, React.ReactNode]] : []),
              ...(i.repair_ticket_id ? [['维修工单', `#${i.repair_ticket_id}`] as [string, React.ReactNode]] : []),
            ]}
          />
          <div className="text-sm"><span style={{ color: 'var(--ew-text-muted)' }}>说明：</span>{i.description}</div>
          {i.workaround && <div className="text-sm"><span style={{ color: 'var(--ew-text-muted)' }}>临时措施：</span>{i.workaround}</div>}
          {i.verify_result && (
            <div className="space-y-1 text-sm">
              <div><span style={{ color: 'var(--ew-text-muted)' }}>验证结果：</span>{i.verify_result}（{fmtTime(i.closed_at)}）</div>
              {i.verify_photo_ids.length > 0 && <PhotoField entityType="SITE_ISSUE" entityId={i.id} value={i.verify_photo_ids} onChange={() => undefined} disabled />}
            </div>
          )}
          <LogList logs={i.logs} labels={LOG_TEXT} />
          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {open && canEdit && (
              <>
                <button type="button" className="ew-btn-outline" onClick={() => setAction('ADJUST')}>调整期限</button>
                <button type="button" className="ew-btn-outline" onClick={() => setAction('TRANSFER')}>转交</button>
                {i.device_id && <button type="button" className="ew-btn-outline" onClick={() => setToRepair(true)}>转维修工单</button>}
                <button type="button" className="ew-btn-primary" onClick={() => setAction('CLOSE')}>验证关闭</button>
              </>
            )}
            <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
          </div>
        </div>
      </Modal>
      {action && <IssueActionDialog issue={i} action={action} onClose={() => setAction(null)} onDone={(x) => { setI(x); setAction(null); }} />}
      <Overlay>
        <ConfirmDialog
          isOpen={toRepair}
          onClose={() => setToRepair(false)}
          onConfirm={async () => {
            try {
              const x = await api.siteIssueToRepair(i.id);
              setI(x);
              toast.success(`已转维修工单 #${x.repair_ticket_id}（现场维修）`);
            } catch (e) {
              toast.error(errMsg(e));
            }
          }}
          title="转维修工单"
          message="将按本异常生成一张现场维修工单（关联保留），异常状态改为“已转维修”。"
          confirmText="转维修工单"
        />
      </Overlay>
    </>
  );
};

const ACTION_TITLE: Record<IssueAction, string> = { CLOSE: '验证关闭', TRANSFER: '转交责任人', ADJUST: '调整期限' };

const IssueActionDialog: React.FC<{ issue: SiteIssue; action: IssueAction; onClose: () => void; onDone: (i: SiteIssue) => void }> = ({ issue, action, onClose, onDone }) => {
  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<number[]>([]);
  const [to, setTo] = useState<number | null>(null);
  const [due, setDue] = useState(issue.due_date);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!text.trim()) return toast.error(action === 'CLOSE' ? '请填写验证结果' : '请填写原因');
    if (action === 'TRANSFER' && !to) return toast.error('请选择接手人');
    if (action === 'ADJUST' && !due) return toast.error('请选择新的期限');
    setBusy(true);
    try {
      const x = action === 'CLOSE' ? await api.closeSiteIssue(issue.id, { verify_result: text.trim(), photo_ids: photos })
        : action === 'TRANSFER' ? await api.transferSiteIssue(issue.id, to!, text.trim())
          : await api.adjustSiteIssueDue(issue.id, due, text.trim());
      toast.success(`${ACTION_TITLE[action]}完成`);
      onDone(x);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`${ACTION_TITLE[action]} · ${issue.issue_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确定'}</button></>}>
      <div className="space-y-3">
        {action === 'TRANSFER' && <Field label="接手人" required><UserPicker value={to} onChange={setTo} excludeIds={[issue.owner_id]} /></Field>}
        {action === 'ADJUST' && <Field label="新的期限" required><input type="date" className="ew-input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
        <Field label={action === 'CLOSE' ? '验证结果' : action === 'TRANSFER' ? '转交原因' : '调整原因'} required>
          <textarea className="ew-input ew-textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {action === 'CLOSE' && <Field label="验证照片"><PhotoField entityType="SITE_ISSUE" entityId={issue.id} value={photos} onChange={setPhotos} /></Field>}
      </div>
    </Dialog>
  );
};
