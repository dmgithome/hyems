import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CheckCheck, Plus, Save, Search, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { useFocusTarget } from '../../store/navFocus';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import { OPERATION_STATUS_LABELS, validateConclusion, validateTrial, type AcceptanceTest, type OpenItem } from '../../shared/domain/siteOps';
import type { Acceptance, AcceptanceCandidate, AcceptanceContract, SiteConfirmRequest, SiteLocation } from '../../types';
import {
  cleanConfirm, ConfirmationList, ConfirmRequestFields, EmptyRow, errMsg, Field, FilterChips, fmtDate, fmtTime, InfoGrid, ISSUE_STATUS_TEXT, LogList,
  PageHeader, PromptModal, Section, StatusPill, todayStr, usePrompt, useSiteVersion, validateConfirmRequest,
} from './common';

// --------------------------------------------
// 安装验收（S6 需求 4）：从已审核销售合同的已出库设备中选设备与安装位置 → 测试项 → 进入试运行 →
// 结论（通过 / 有条件通过 + 遗留项 / 不通过）+ 院方确认（现场签名或短信）→ 设备在用、维保、计划、S2 / S3 联动。
// 不通过整改后同一验收单新一轮；已通过录错由运维负责人撤销（设备尚无巡查与维修记录时）。
// --------------------------------------------

const STATUS_TEXT: Record<string, string> = {
  INSTALLING: '安装测试中', TRIAL: '试运行', PENDING_CONFIRM: '待院方确认', ACCEPTED: '已通过', CONDITIONAL: '有条件通过', FAILED: '不通过',
};
const CONCLUSION_TEXT: Record<string, string> = { PASS: '通过', CONDITIONAL: '有条件通过', FAIL: '不通过' };
const TEST_RESULT_TEXT: Record<string, string> = { PASS: '通过', FAIL: '不通过', NA: '不适用' };
const LOG_TEXT: Record<string, string> = {
  CREATE: '创建', UPDATE: '修改', TRIAL: '进入试运行', FAIL: '验收不通过', REQUEST_CONFIRM: '发起院方确认', ACCEPTED: '验收生效', REVOKE: '撤销验收',
};
const EDITABLE = ['INSTALLING', 'TRIAL', 'FAILED'];

type Filter = 'ALL' | keyof typeof STATUS_TEXT;

export const AcceptancePage: React.FC = () => {
  const [rows, setRows] = useState<Acceptance[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const canAccept = useCan('site.acceptance');
  // 从「我的待办」进入：打开该验收单（WP6）
  useFocusTarget('acceptances', (t) => { if (t.id) setOpenId(t.id); });
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getAcceptances({ mine })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载验收单失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [mine, version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows
      .filter((a) => filter === 'ALL' || a.status === filter)
      .filter((a) => !kw || [a.acceptance_no, a.contract?.contract_no, a.contract?.project_name, a.terminal_customer_name, a.lead_engineer_name, ...a.devices.map((d) => d.serial_number)]
        .some((x) => String(x ?? '').toLowerCase().includes(kw)));
  }, [rows, filter, q]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="installation acceptance"
        title="安装验收"
        subtitle="设备装好测完，进入试运行；院方签字或短信确认后设备转为在用，记录投用日期、按合同计算维保截止，从下月起生成巡查计划，并完成合同流程“安装验收”环节。"
        actions={canAccept && <button type="button" className="ew-btn-primary" onClick={() => setCreating(true)}><Plus size={16} />新建验收单</button>}
      />
      <div className="ew-card space-y-3 p-4">
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[{ value: 'ALL' as Filter, label: '全部', count: rows.length }, ...Object.entries(STATUS_TEXT).map(([k, v]) => ({ value: k as Filter, label: v, count: rows.filter((r) => r.status === k).length }))]}
        />
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full max-w-md">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索单号、合同、医院、序列号" />
          </div>
          <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />只看我负责的</label>
        </div>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">验收单号</th>
              <th className="text-left">销售合同</th>
              <th className="text-left">医院</th>
              <th className="text-right">设备</th>
              <th className="text-left">实施负责人</th>
              <th className="text-left">状态</th>
              <th className="text-left">创建</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={7} loading={loading} text="暂无验收单" />
            ) : (
              filtered.map((a) => (
                <tr key={a.id} className="cursor-pointer" onClick={() => setOpenId(a.id)}>
                  <td className="font-mono">{a.acceptance_no}{a.round_no > 1 ? <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}> 第 {a.round_no} 轮</span> : null}</td>
                  <td>{a.contract?.contract_no ?? `#${a.sales_contract_id}`}<div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{a.contract?.project_name ?? ''}</div></td>
                  <td>{a.terminal_customer_name}</td>
                  <td className="text-right font-mono">{a.device_count ?? a.devices.length}</td>
                  <td>{a.lead_engineer_name ?? '—'}</td>
                  <td><StatusPill status={a.status} labels={STATUS_TEXT} />{a.revoked_at ? <span className="ml-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>曾撤销</span> : null}</td>
                  <td className="text-xs">{fmtTime(a.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {creating && <AcceptanceCreateModal onClose={() => setCreating(false)} onCreated={(a) => { setCreating(false); setOpenId(a.id); }} />}
      {openId != null && !creating && <AcceptanceDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
};

// --------------------------------------------
// 新建：选合同 → 选设备与安装位置
// --------------------------------------------

const AcceptanceCreateModal: React.FC<{ onClose: () => void; onCreated: (a: Acceptance) => void }> = ({ onClose, onCreated }) => {
  const me = useStore((s) => s.currentUser);
  const [contracts, setContracts] = useState<AcceptanceContract[] | null>(null);
  const [contractId, setContractId] = useState<number | null>(null);
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<AcceptanceCandidate[]>([]);
  const [locations, setLocations] = useState<SiteLocation[]>([]);
  const [picked, setPicked] = useState<Record<number, number | null>>({});
  const [lead, setLead] = useState<number | null>(me?.id ?? null);
  const [busy, setBusy] = useState(false);

  // 已审核、还有待验收设备的销售合同（安装验收权限即可，不需要销售合同查看权限）
  useEffect(() => {
    api.getAcceptanceContracts()
      .then(setContracts)
      .catch((e) => { setContracts([]); toast.error(errMsg(e, '加载可验收的销售合同失败')); });
  }, []);

  useEffect(() => {
    if (!contractId) {
      setCandidates([]);
      return;
    }
    api.getAcceptanceCandidates(contractId)
      .then((list) => {
        setCandidates(list);
        setPicked(Object.fromEntries(list.map((d) => [d.id, d.site_location_id ?? null])));
      })
      .catch((e) => toast.error(errMsg(e, '加载可验收设备失败')));
  }, [contractId]);

  useEffect(() => {
    if (!terminalId) {
      setLocations([]);
      return;
    }
    api.getSiteLocations(terminalId).then(setLocations).catch(() => setLocations([]));
  }, [terminalId]);

  const chooseContract = (id: number | null) => {
    const c = contracts?.find((x) => x.id === id);
    setContractId(id);
    setTerminalId(c?.terminal_customer_id ?? null);
  };

  const chosen = Object.entries(picked).filter(([id]) => candidates.some((c) => c.id === Number(id)));
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => setSelected(new Set(candidates.map((c) => c.id))), [candidates]);

  const submit = async () => {
    if (!contractId) return toast.error('请选择销售合同');
    const devices = chosen.filter(([id]) => selected.has(Number(id)));
    if (devices.length === 0) return toast.error('请选择本次验收的设备');
    const noLoc = devices.find(([, loc]) => !loc);
    if (noLoc) return toast.error(`${candidates.find((c) => c.id === Number(noLoc[0]))?.serial_number} 请选择安装位置`);
    setBusy(true);
    try {
      const a = await api.createAcceptance({ sales_contract_id: contractId, lead_engineer_id: lead ?? undefined, devices: devices.map(([id, loc]) => ({ device_id: Number(id), site_location_id: Number(loc) })) });
      toast.success(`验收单 ${a.acceptance_no} 已创建`);
      onCreated(a);
    } catch (e) {
      toast.error(errMsg(e, '创建失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title="新建安装验收"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '创建中…' : '创建验收单'}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="销售合同" required hint={contracts && contracts.length === 0 ? '没有待验收的合同：合同须已审核、有终端客户，且有已出库未验收的设备' : '只列已审核、还有待验收设备的合同'}>
            <select className="ew-input" value={contractId ?? ''} disabled={!contracts} onChange={(e) => chooseContract(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{contracts ? '请选择' : '加载中…'}</option>
              {(contracts ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.contract_no} · {c.terminal_customer_name}{c.project_name ? ` · ${c.project_name}` : ''}（待验收 {c.pending_devices} 台）</option>
              ))}
            </select>
          </Field>
          <Field label="实施负责人" hint="默认本人">
            <UserPicker value={lead} onChange={setLead} />
          </Field>
        </div>
        {contractId && (
          <>
            {locations.length === 0 && <div className="ew-banner ew-banner-warning text-sm">该医院还没有登记安装位置，请先在「运维档案 → 安装位置」中新增。</div>}
            <table className="ew-table w-full text-sm">
              <thead>
                <tr><th /><th className="text-left">序列号</th><th className="text-left">型号</th><th className="text-left">运行状态</th><th className="text-left">安装位置</th></tr>
              </thead>
              <tbody>
                {candidates.length === 0 ? (
                  <EmptyRow colSpan={5} text="本合同没有待验收的已出库设备（已在其他验收单中的设备不再列出）" />
                ) : (
                  candidates.map((c) => (
                    <tr key={c.id}>
                      <td><input type="checkbox" checked={selected.has(c.id)} onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(c.id); else next.delete(c.id);
                        setSelected(next);
                      }} /></td>
                      <td className="font-mono">{c.serial_number}</td>
                      <td>{c.model_name ?? '—'}</td>
                      <td>{c.operation_status ? OPERATION_STATUS_LABELS[c.operation_status] : '待安装'}</td>
                      <td>
                        <select className="ew-input" value={picked[c.id] ?? ''} onChange={(e) => setPicked({ ...picked, [c.id]: e.target.value ? Number(e.target.value) : null })}>
                          <option value="">请选择安装位置</option>
                          {locations.map((l) => <option key={l.id} value={l.id}>{l.text ?? l.dept_name}（{l.dept_type_label}）</option>)}
                        </select>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </>
        )}
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 详情：测试项、进入试运行、结论与院方确认、撤销
// --------------------------------------------

interface OpenItemRow extends OpenItem {
  key: number;
}

const AcceptanceDetailModal: React.FC<{ id: number; onClose: () => void }> = ({ id, onClose }) => {
  const [a, setA] = useState<Acceptance | null>(null);
  const [tests, setTests] = useState<AcceptanceTest[]>([]);
  const [busy, setBusy] = useState(false);
  const [conclusion, setConclusion] = useState<'PASS' | 'CONDITIONAL' | 'FAIL'>('PASS');
  const [acceptor, setAcceptor] = useState('');
  const [openItems, setOpenItems] = useState<OpenItemRow[]>([]);
  const [confirm, setConfirm] = useState<SiteConfirmRequest>({ mode: 'SIGNATURE' });
  const [prompt, ask] = usePrompt();
  const canAccept = useCan('site.acceptance');
  const version = useSiteVersion();

  const load = (v: Acceptance) => {
    setA(v);
    setTests(v.tests);
    setAcceptor(v.hospital_acceptor ?? '');
  };

  useEffect(() => {
    api.getAcceptance(id).then(load).catch((e) => { toast.error(errMsg(e, '加载验收单失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  if (!a) {
    return (
      <Modal isOpen onClose={onClose} title="安装验收" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const editable = canAccept && EDITABLE.includes(a.status);
  const testsDirty = JSON.stringify(tests) !== JSON.stringify(a.tests);

  const run = async (fn: () => Promise<Acceptance>, ok: string) => {
    setBusy(true);
    try {
      load(await fn());
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error(errMsg(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const updateTest = (i: number, patch: Partial<AcceptanceTest>) => setTests((prev) => prev.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));

  const saveTests = () => {
    if (tests.some((t) => !t.name?.trim())) return toast.error('测试项名称不能为空');
    return run(() => api.updateAcceptance(a.id, { tests: tests.map((t) => ({ ...t, name: t.name.trim() })) }), '测试结果已保存');
  };

  const trial = async () => {
    const v = validateTrial(tests);
    if (v.length) return toast.error(v[0].message);
    if (testsDirty && !(await saveTests())) return;
    await run(() => api.acceptanceTrial(a.id), a.status === 'FAILED' ? '已整改，重新进入试运行' : '设备已进入试运行');
  };

  const submitConclusion = async () => {
    const items: OpenItem[] = openItems.map(({ content, owner_id, due_date }) => ({ content: content.trim(), owner_id, due_date }));
    const v = validateConclusion(conclusion, conclusion === 'CONDITIONAL' ? items : []);
    if (v.length) return toast.error(v[0].message);
    if (conclusion !== 'FAIL') {
      const err = validateConfirmRequest(confirm);
      if (err) return toast.error(err);
    }
    const ok = await run(
      () => api.acceptanceRequestConfirm(a.id, {
        conclusion,
        hospital_acceptor: acceptor.trim() || undefined,
        open_items: conclusion === 'CONDITIONAL' ? items : [],
        ...(conclusion === 'FAIL' ? {} : cleanConfirm(confirm)),
      }),
      conclusion === 'FAIL' ? '已记为不通过，整改后可重新进入试运行' : confirm.mode === 'SIGNATURE' ? '院方已签名，验收生效' : '确认短信已发出，等待院方确认',
    );
    if (ok) {
      setOpenItems([]);
      setConfirm({ mode: 'SIGNATURE' });
    }
  };

  const revoke = () => ask({
    title: '撤销验收',
    label: '撤销原因',
    danger: true,
    confirmText: '撤销验收',
    hint: '仅运维负责人可撤销，且这批设备还没有巡查与维修记录。撤销后设备回到试运行，未完成计划取消，合同流程“安装验收”环节重新打开。',
    onSubmit: async (reason) => { load(await api.revokeAcceptance(a.id, reason)); toast.success('已撤销验收'); },
  });

  return (
    <>
      <Modal isOpen onClose={() => !busy && onClose()} title={`安装验收 ${a.acceptance_no}`} wide>
        <div className="space-y-4">
          <InfoGrid
            cols={3}
            items={[
              ['状态', <StatusPill status={a.status} text={a.status_label} />],
              ['轮次', `第 ${a.round_no} 轮`],
              ['销售合同', `${a.contract?.contract_no ?? `#${a.sales_contract_id}`}${a.contract?.project_name ? ` · ${a.contract.project_name}` : ''}`],
              ['医院', a.terminal_customer_name],
              ['实施负责人', a.lead_engineer_name ?? '—'],
              ['院方验收人', a.hospital_acceptor || '—'],
              ['进入试运行', fmtTime(a.trial_at)],
              ['结论', a.conclusion ? CONCLUSION_TEXT[a.conclusion] : '—'],
              ['验收时间', fmtTime(a.accepted_at)],
              ...(a.revoke_reason ? [['撤销原因', `${a.revoke_reason}（${fmtTime(a.revoked_at)}）`] as [string, React.ReactNode]] : []),
            ]}
          />

          <Section title={`设备（${a.devices.length} 台）`}>
            <table className="ew-table w-full text-xs">
              <thead>
                <tr><th className="text-left">序列号</th><th className="text-left">型号</th><th className="text-left">安装位置</th><th className="text-left">运行状态</th><th className="text-left">投用日期</th><th className="text-left">维保截止</th></tr>
              </thead>
              <tbody>
                {a.devices.map((d) => (
                  <tr key={d.device_id}>
                    <td className="font-mono">{d.serial_number}</td>
                    <td>{d.model_name ?? '—'}</td>
                    <td>{d.location ?? '—'}</td>
                    <td>{d.operation_status ? <StatusPill status={d.operation_status} text={OPERATION_STATUS_LABELS[d.operation_status]} /> : '待安装'}</td>
                    <td>{fmtDate(d.commissioned_at)}</td>
                    <td>{fmtDate(d.warranty_end_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section
            title="测试项（HW-IMP-01 §8）"
            actions={editable ? (
              <>
                <button type="button" className="ew-btn-outline ew-btn-sm" title="未标“不适用”的测试项全部设为通过，可再逐项修改" onClick={() => setTests((prev) => prev.map((t) => (t.result === 'NA' ? t : { ...t, result: 'PASS' })))}><CheckCheck size={14} />全部通过</button>
                <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setTests((prev) => [...prev, { code: `CUSTOM-${Date.now()}`, name: '', content: '', result: null, note: null }])}><Plus size={14} />增加测试项</button>
                <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy || !testsDirty} onClick={() => void saveTests()}><Save size={14} />保存测试结果</button>
              </>
            ) : undefined}
          >
            <table className="ew-table w-full text-xs">
              <thead>
                <tr><th className="text-left">测试项</th><th className="text-left">内容</th><th className="text-left">结果</th><th className="text-left">说明</th><th /></tr>
              </thead>
              <tbody>
                {tests.map((t, i) => (
                  <tr key={t.code}>
                    <td className="min-w-[8rem]">
                      {editable && t.code.startsWith('CUSTOM-') ? <input className="ew-input" value={t.name} onChange={(e) => updateTest(i, { name: e.target.value })} /> : <span className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{t.name}</span>}
                    </td>
                    <td className="max-w-md">
                      {editable && t.code.startsWith('CUSTOM-') ? <input className="ew-input" value={t.content ?? ''} onChange={(e) => updateTest(i, { content: e.target.value })} /> : t.content ?? ''}
                    </td>
                    <td>
                      {editable ? (
                        <select className="ew-input w-28" value={t.result ?? ''} onChange={(e) => updateTest(i, { result: (e.target.value || null) as AcceptanceTest['result'] })}>
                          <option value="">未填写</option>
                          {Object.entries(TEST_RESULT_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                      ) : t.result ? <StatusPill status={t.result === 'NA' ? 'NEUTRAL' : t.result} text={TEST_RESULT_TEXT[t.result]} /> : '—'}
                    </td>
                    <td>{editable ? <input className="ew-input" value={t.note ?? ''} onChange={(e) => updateTest(i, { note: e.target.value })} /> : t.note ?? ''}</td>
                    <td className="text-right">{editable && <button type="button" className="ew-btn-icon-sm" title="删除测试项" onClick={() => setTests((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={13} /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {editable && ['INSTALLING', 'FAILED'].includes(a.status) && (
              <div className="flex items-center justify-between gap-2">
                <span className="ew-hint">全部测试通过或不适用后，提交“进入试运行”，设备运行状态变为试运行。</span>
                <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void trial()}>{a.status === 'FAILED' ? '整改完成，重新进入试运行' : '进入试运行'}</button>
              </div>
            )}
          </Section>

          {canAccept && a.status === 'TRIAL' && (
            <Section title="验收结论与院方确认">
              <div className="flex flex-wrap gap-4 text-sm">
                {(['PASS', 'CONDITIONAL', 'FAIL'] as const).map((c) => (
                  <label key={c} className="inline-flex items-center gap-1.5"><input type="radio" checked={conclusion === c} onChange={() => setConclusion(c)} />{CONCLUSION_TEXT[c]}</label>
                ))}
              </div>
              <Field label="院方验收人">
                <input className="ew-input" value={acceptor} onChange={(e) => setAcceptor(e.target.value)} placeholder="院方设备责任人或验收人姓名" />
              </Field>
              {conclusion === 'CONDITIONAL' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>遗留项（进入异常跟踪）</span>
                    <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setOpenItems((prev) => [...prev, { key: Date.now(), content: '', owner_id: a.lead_engineer_id, due_date: todayStr() }])}><Plus size={14} />增加遗留项</button>
                  </div>
                  {openItems.map((it, i) => (
                    <div key={it.key} className="grid items-center gap-2 sm:grid-cols-[1fr_12rem_10rem_2rem]">
                      <input className="ew-input" value={it.content} placeholder="遗留内容" onChange={(e) => setOpenItems((prev) => prev.map((x, idx) => (idx === i ? { ...x, content: e.target.value } : x)))} />
                      <UserPicker value={it.owner_id} placeholder="责任人" onChange={(v) => setOpenItems((prev) => prev.map((x, idx) => (idx === i ? { ...x, owner_id: v } : x)))} />
                      <input type="date" className="ew-input" value={it.due_date ?? ''} onChange={(e) => setOpenItems((prev) => prev.map((x, idx) => (idx === i ? { ...x, due_date: e.target.value } : x)))} />
                      <button type="button" className="ew-btn-icon-sm" onClick={() => setOpenItems((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={13} /></button>
                    </div>
                  ))}
                </div>
              )}
              {conclusion !== 'FAIL' ? (
                <ConfirmRequestFields bizType="ACCEPTANCE" bizId={a.id} value={confirm} onChange={setConfirm} />
              ) : (
                <div className="ew-hint">不通过：记为不通过后整改，再提交“重新进入试运行”开始新一轮验收。</div>
              )}
              <div className="flex justify-end">
                <button type="button" className={conclusion === 'FAIL' ? 'ew-btn-danger' : 'ew-btn-primary'} disabled={busy} onClick={() => void submitConclusion()}>
                  {conclusion === 'FAIL' ? '记为不通过' : confirm.mode === 'SIGNATURE' ? '提交结论（院方已签名）' : '提交结论并发送确认短信'}
                </button>
              </div>
            </Section>
          )}

          {(a.confirmations.length > 0 || a.status === 'PENDING_CONFIRM') && (
            <ConfirmationList
              bizType="ACCEPTANCE"
              bizId={a.id}
              list={a.confirmations}
              canRequest={a.status === 'PENDING_CONFIRM'}
              canHandle={canAccept}
              onChanged={() => void api.getAcceptance(a.id).then(load)}
            />
          )}

          {a.issues.length > 0 && (
            <Section title="遗留项（异常跟踪）">
              <table className="ew-table w-full text-xs">
                <thead><tr><th className="text-left">编号</th><th className="text-left">内容</th><th className="text-left">期限</th><th className="text-left">状态</th></tr></thead>
                <tbody>
                  {a.issues.map((i) => (
                    <tr key={i.id}><td className="font-mono">{i.issue_no}</td><td>{i.description}</td><td>{i.due_date}</td><td><StatusPill status={i.status} labels={ISSUE_STATUS_TEXT} /></td></tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          <LogList logs={a.logs} labels={LOG_TEXT} />

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {canAccept && ['ACCEPTED', 'CONDITIONAL'].includes(a.status) && (
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={revoke}>撤销验收</button>
            )}
            <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>关闭</button>
          </div>
        </div>
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
    </>
  );
};
