// 安装验收（S6 需求 4）：我的验收单；验收单逐台位置、测试项（通过 / 不通过 / 不适用）、进入试运行、
// 给出结论（通过 / 有条件通过 + 遗留项 / 不通过）并请院方签名或发短信确认；不通过整改后重新进入试运行。
import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { OPERATION_STATUS_LABELS, validateConclusion, validateTrial, type AcceptanceTest, type OperationStatus } from '../../shared/domain/siteOps';
import { go, http, shortTime, shouldRenewRequestId, todayStr, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, UserSelect, VoiceTextarea, useApp } from '../ui';
import { ConfirmChooser, ConfirmationList } from './SiteConfirm';

const STATUS_TONE: Record<string, string> = { INSTALLING: 'warn', TRIAL: 'warn', PENDING_CONFIRM: 'warn', ACCEPTED: 'ok', CONDITIONAL: 'ok', FAILED: 'bad' };
const RESULT_LABEL: Record<string, string> = { PASS: '通过', FAIL: '不通过', NA: '不适用' };
const LOG_LABEL: Record<string, string> = { CREATE: '创建', UPDATE: '更新', TRIAL: '进入试运行', FAIL: '验收不通过', REQUEST_CONFIRM: '发起院方确认', ACCEPTED: '验收完成', REVOKE: '撤销验收' };
const CONCLUSIONS: Array<{ code: 'PASS' | 'CONDITIONAL' | 'FAIL'; label: string }> = [
  { code: 'PASS', label: '通过' }, { code: 'CONDITIONAL', label: '有条件通过' }, { code: 'FAIL', label: '不通过' },
];

export function AcceptanceListPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any[]>('/acceptances?mine=1').then(setRows).catch((e) => setError(e.message));
  }, []);
  const open = (rows ?? []).filter((a) => !['ACCEPTED', 'CONDITIONAL'].includes(a.status));
  const done = (rows ?? []).filter((a) => ['ACCEPTED', 'CONDITIONAL'].includes(a.status));
  const list = (items: any[]) => (
    <div className="m-list">
      {items.map((a) => (
        <Item
          key={a.id}
          href={`#/acceptance/${a.id}`}
          title={`${a.acceptance_no} · ${a.terminal_customer_name}`}
          sub={`${a.contract?.contract_no ?? ''} · ${a.device_count} 台${a.round_no > 1 ? ` · 第 ${a.round_no} 轮` : ''}`}
          right={<span className={`m-pill ${STATUS_TONE[a.status] ?? ''}`}>{a.status_label}</span>}
        />
      ))}
    </div>
  );
  return (
    <Page title="我的安装验收">
      {error && <div className="m-banner bad">{error}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>没有我负责的验收单（在电脑端从销售合同创建）</Empty> : rows && (
        <>
          {open.length > 0 && <Card title="进行中" count={open.length}>{list(open)}</Card>}
          {done.length > 0 && <Card title="已完成" count={done.length}>{list(done)}</Card>}
        </>
      )}
    </Page>
  );
}

interface OpenItemDraft { content: string; owner: { id: number; name: string } | null; due_date: string }

export function AcceptancePage({ id }: { id: number }) {
  const { toast } = useApp();
  const [a, setA] = useState<any>(null);
  const [error, setError] = useState('');
  const [tests, setTests] = useState<AcceptanceTest[]>([]);
  const [dirty, setDirty] = useState(false);
  const [conclusion, setConclusion] = useState<'PASS' | 'CONDITIONAL' | 'FAIL' | ''>('');
  const [acceptor, setAcceptor] = useState('');
  const [items, setItems] = useState<OpenItemDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const load = async () => {
    try {
      const v = await http<any>(`/acceptances/${id}`);
      setA(v);
      setTests(v.tests ?? []);
      setDirty(false);
      setAcceptor((x) => x || v.hospital_acceptor || '');
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
  }, [id]);

  if (error) return <Page title="安装验收"><div className="m-banner bad">{error}</div></Page>;
  if (!a) return <Page title="安装验收"><Empty>加载中…</Empty></Page>;

  const editableTests = ['INSTALLING', 'TRIAL', 'FAILED'].includes(a.status);
  const confirmations: any[] = a.confirmations ?? [];
  const pending = confirmations.find((c) => c.status === 'SENT');
  const lastConfirm = confirmations[confirmations.length - 1];
  const canConclude = a.status === 'TRIAL' || (a.status === 'PENDING_CONFIRM' && !pending);
  const openItems = () => items.map((i) => ({ content: i.content.trim(), owner_id: i.owner?.id ?? null, due_date: i.due_date || null }));

  const setTest = (code: string, patch: Partial<AcceptanceTest>) => {
    setTests((prev) => prev.map((t) => (t.code === code ? { ...t, ...patch } : t)));
    setDirty(true);
  };
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      reset();
      toast(label);
      await load();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  const saveTests = () => http(`/acceptances/${id}`, { method: 'PUT', body: { tests } });
  const trial = () => {
    const v = validateTrial(tests);
    if (v.length) return toast(v[0].message);
    void act('已进入试运行', async () => {
      if (dirty) await saveTests();
      await http(`/acceptances/${id}/trial`, { method: 'POST', requestId, body: {} });
    });
  };
  const checkConclusion = () => {
    if (!conclusion) return '请选择验收结论';
    const v = validateConclusion(conclusion, openItems());
    return v.length ? v[0].message : null;
  };

  return (
    <Page title={a.acceptance_no}>
      <Card>
        <div className="m-row between">
          <div className="m-strong m-grow">{a.terminal_customer_name}</div>
          <span className={`m-pill ${STATUS_TONE[a.status] ?? ''}`}>{a.status_label}</span>
        </div>
        <div className="m-muted">{a.contract?.contract_no}{a.contract?.project_name ? ` · ${a.contract.project_name}` : ''}</div>
        <div className="m-muted m-small">实施负责人 {a.lead_engineer_name}{a.round_no > 1 ? ` · 第 ${a.round_no} 轮` : ''}{a.trial_at ? ` · 试运行 ${shortTime(a.trial_at)}` : ''}{a.accepted_at ? ` · 验收 ${shortTime(a.accepted_at)}` : ''}</div>
        {a.revoke_reason && <div className="m-banner" style={{ marginTop: 6 }}>曾撤销验收：{a.revoke_reason}</div>}
      </Card>

      <Card title="设备与安装位置" count={`${a.devices.length} 台`}>
        <div className="m-list">
          {a.devices.map((d: any) => (
            <Item
              key={d.device_id}
              href={`#/d/${encodeURIComponent(d.serial_number)}`}
              title={<span className="m-mono">{d.serial_number}</span>}
              sub={`${d.model_name} · ${d.location ?? '未选位置'}`}
              right={<span className="m-pill">{OPERATION_STATUS_LABELS[d.operation_status as OperationStatus] ?? '待安装'}</span>}
            />
          ))}
        </div>
      </Card>

      <Card title="测试项" count={`${tests.filter((t) => t.result).length}/${tests.length}`}>
        {tests.map((t) => (
          <div key={t.code} className={`m-check-item ${t.result === 'FAIL' ? 'ng' : ''}`}>
            <div>{t.name}{t.content && <div className="m-muted m-small">{t.content}</div>}</div>
            {editableTests ? (
              <div className="m-seg">
                {(['PASS', 'FAIL', 'NA'] as const).map((r) => (
                  <button type="button" key={r} className={t.result === r ? `on ${r === 'FAIL' ? 'bad' : r === 'NA' ? 'na' : ''}` : ''} onClick={() => setTest(t.code, { result: r })}>{RESULT_LABEL[r]}</button>
                ))}
              </div>
            ) : (
              <div><span className={`m-pill ${t.result === 'PASS' ? 'ok' : t.result === 'FAIL' ? 'bad' : ''}`}>{t.result ? RESULT_LABEL[t.result] : '未填写'}</span></div>
            )}
            {editableTests && (t.result === 'FAIL' || t.note) ? (
              <input className="m-input" value={t.note ?? ''} placeholder={t.result === 'FAIL' ? '不通过的情况' : '备注'} onChange={(e) => setTest(t.code, { note: e.target.value })} />
            ) : t.note ? <div className="m-muted">{t.note}</div> : null}
          </div>
        ))}
        {editableTests && (
          <div className="m-actions" style={{ marginTop: 8 }}>
            {tests.some((t) => t.result !== 'PASS' && t.result !== 'NA') && (
              <button className="m-btn" disabled={busy} onClick={() => setTests((prev) => prev.map((t) => (t.result === 'NA' ? t : { ...t, result: 'PASS' })))}>测试项全部通过</button>
            )}
            {dirty && <button className="m-btn" disabled={busy} onClick={() => void act('测试结果已保存', saveTests)}>保存测试结果</button>}
            {['INSTALLING', 'FAILED'].includes(a.status) && (
              <button className="m-btn primary" disabled={busy} onClick={trial}>{a.status === 'FAILED' ? '整改完成，重新进入试运行' : '全部通过，进入试运行'}</button>
            )}
          </div>
        )}
        {a.status === 'INSTALLING' && <div className="m-muted m-small" style={{ marginTop: 6 }}>测试全部通过（或不适用）后进入试运行，设备运行状态变为“试运行”。</div>}
      </Card>

      {a.status === 'FAILED' && <div className="m-banner bad">上一轮验收不通过，请整改后重新进入试运行。</div>}
      {pending && <div className="m-banner">已发短信请院方确认，等待中。可在下方确认记录里重发；院方在场时可到“院方确认页”现场签名。</div>}
      {lastConfirm?.status === 'OBJECTED' && a.status === 'PENDING_CONFIRM' && <div className="m-banner bad">院方有异议：{lastConfirm.objection}。处理后请重新给出结论并发起确认。</div>}

      {canConclude && (
        <>
          <Card title="验收结论">
            <div className="m-stack">
              <div className="m-seg">
                {CONCLUSIONS.map((c) => <button type="button" key={c.code} className={conclusion === c.code ? `on ${c.code === 'FAIL' ? 'bad' : ''}` : ''} onClick={() => { setConclusion(c.code); if (c.code === 'CONDITIONAL' && items.length === 0) setItems([{ content: '', owner: null, due_date: '' }]); }}>{c.label}</button>)}
              </div>
              <Field label="院方验收人"><input className="m-input" value={acceptor} onChange={(e) => setAcceptor(e.target.value)} placeholder="姓名" /></Field>
              {conclusion === 'CONDITIONAL' && (
                <>
                  <div className="m-muted m-small">每条遗留项须有内容、责任人、期限，院方确认后进入异常跟踪。</div>
                  {items.map((it, i) => (
                    <div key={i} className="m-check-item">
                      <div className="m-row between"><span className="m-strong">遗留项 {i + 1}</span><button type="button" className="m-icon-btn" aria-label="删除" onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 size={16} /></button></div>
                      <VoiceTextarea rows={2} value={it.content} onChange={(v) => setItems(items.map((x, j) => (j === i ? { ...x, content: v } : x)))} placeholder="遗留内容" />
                      <Field label="责任人"><UserSelect value={it.owner} onChange={(u) => setItems(items.map((x, j) => (j === i ? { ...x, owner: u } : x)))} /></Field>
                      <Field label="期限"><input className="m-input" type="date" min={todayStr()} value={it.due_date} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, due_date: e.target.value } : x)))} /></Field>
                    </div>
                  ))}
                  <button type="button" className="m-btn sm" onClick={() => setItems([...items, { content: '', owner: null, due_date: '' }])}><Plus size={14} />添加遗留项</button>
                </>
              )}
              {conclusion === 'FAIL' && (
                <button className="m-btn danger block" disabled={busy} onClick={() => void act('已记为不通过，整改后重新验收', () => http(`/acceptances/${id}/request-confirm`, { method: 'POST', requestId, body: { conclusion: 'FAIL', hospital_acceptor: acceptor.trim() || undefined } }))}>记为不通过</button>
              )}
            </div>
          </Card>
          {(conclusion === 'PASS' || conclusion === 'CONDITIONAL') && (
            <ConfirmChooser
              biz="ACCEPTANCE"
              bizId={id}
              defaultSigner={acceptor}
              check={checkConclusion}
              submit={(body, rid) => http(`/acceptances/${id}/request-confirm`, { method: 'POST', requestId: rid, body: { conclusion, open_items: conclusion === 'CONDITIONAL' ? openItems() : [], hospital_acceptor: acceptor.trim() || body.signer_name || undefined, ...body } })}
              onDone={() => { setConclusion(''); setItems([]); void load(); }}
            />
          )}
        </>
      )}

      {['ACCEPTED', 'CONDITIONAL'].includes(a.status) && (
        <div className="m-banner ok">验收完成：设备已转为在用，从下月起生成巡查计划。{a.conclusion === 'CONDITIONAL' ? '遗留项已进入异常跟踪。' : ''}</div>
      )}
      {(a.open_items ?? []).length > 0 && !canConclude && (
        <Card title="遗留项" count={a.open_items.length}>
          {a.open_items.map((i: any, k: number) => <div key={k} className="m-muted">{k + 1}. {i.content}（{i.due_date}）</div>)}
        </Card>
      )}
      {(a.issues ?? []).length > 0 && (
        <Card title="异常跟踪" count={a.issues.length}>
          <div className="m-list">{a.issues.map((i: any) => <Item key={i.id} href="#/issues" title={i.issue_no} sub={`${i.description} · ${i.due_date}`} right={<span className={`m-pill ${i.status === 'OPEN' ? 'warn' : 'ok'}`}>{i.status === 'OPEN' ? '处理中' : '已关闭'}</span>} />)}</div>
        </Card>
      )}

      <ConfirmationList items={confirmations} onChanged={() => void load()} />
      {a.status === 'PENDING_CONFIRM' && <button className="m-btn block" onClick={() => go(`#/confirm-sign/ACCEPTANCE/${id}`)}>院方确认页</button>}

      {(a.logs ?? []).length > 0 && (
        <Card title="记录">
          <div className="m-timeline">
            {[...a.logs].reverse().map((l: any) => (
              <div key={l.id} className={l.action === 'ACCEPTED' ? 'ok' : ['FAIL', 'REVOKE'].includes(l.action) ? 'bad' : ''}>
                <div>{LOG_LABEL[l.action] ?? l.action} · {l.operator}</div>
                {l.comment && <div className="m-muted">{l.comment}</div>}
                <div className="m-muted m-small">{shortTime(l.created_at)}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}
