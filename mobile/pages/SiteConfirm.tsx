// 院方确认（S6 需求 8）：巡查养护记录、维修工单关闭、安装验收共用。
// 现场手写签名（签名图作附件上传）或发短信链接给院内设备责任人；短信可重发，满 5 个工作日未确认可“未确认关闭”。
// 另含免登录的院方短信确认页 #/c/:token（确认 / 有异议）。
import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, MessageSquare, PenLine } from 'lucide-react';
import { go, http, maskPhone, shortTime, shouldRenewRequestId, uploadBlob, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, PhotoThumbs, Sheet, SignaturePad, VoiceTextarea, showToast, useApp, type SignaturePadHandle } from '../ui';

export type SiteBiz = 'INSPECTION' | 'REPAIR' | 'ACCEPTANCE';
/** 签名附件挂在哪个业务对象上 */
export const SIGN_ENTITY: Record<SiteBiz, string> = { INSPECTION: 'SITE_RECORD', REPAIR: 'REPAIR', ACCEPTANCE: 'ACCEPTANCE' };
export const BIZ_LABEL: Record<SiteBiz, string> = { INSPECTION: '巡查养护记录', REPAIR: '维修工单', ACCEPTANCE: '安装验收' };
export const bizLink = (biz: SiteBiz, id: number) => (biz === 'INSPECTION' ? `#/inspect/${id}` : biz === 'REPAIR' ? `#/repair/${id}` : `#/acceptance/${id}`);
export const CONFIRM_STATUS: Record<string, { label: string; tone: string }> = {
  SENT: { label: '待院方确认', tone: 'warn' },
  CONFIRMED: { label: '已确认', tone: 'ok' },
  OBJECTED: { label: '有异议', tone: 'bad' },
  EXPIRED: { label: '已失效', tone: '' },
  UNCONFIRMED_CLOSED: { label: '未确认关闭', tone: 'warn' },
  SUPERSEDED: { label: '已改为现场签名', tone: '' },
};

export interface ConfirmBody {
  mode: 'SIGNATURE' | 'SMS';
  signer_name?: string;
  signature_attachment_id?: number;
  phone?: string;
}

/**
 * 发起院方确认：现场签名 / 发短信。
 * 默认调用 POST /site-confirmations；验收单给出结论时由调用方传 submit（走 /acceptances/:id/request-confirm）。
 */
export function ConfirmChooser({ biz, bizId, submit, check, defaultSigner, ownerHint, onDone, signatureOnly }: {
  biz: SiteBiz;
  bizId: number;
  submit?: (body: ConfirmBody, requestId: string) => Promise<unknown>;
  /** 提交前的校验（返回错误信息则不上传签名、不提交） */
  check?: () => string | null;
  defaultSigner?: string | null;
  ownerHint?: string | null;
  onDone: (mode: 'SIGNATURE' | 'SMS') => void;
  /** 短信确认等待中：只能改为现场签名（签名后未用的短信链接作废） */
  signatureOnly?: boolean;
}) {
  const { toast } = useApp();
  const [chosen, setMode] = useState<'SIGNATURE' | 'SMS'>('SIGNATURE');
  const mode = signatureOnly ? 'SIGNATURE' : chosen;
  const [signer, setSigner] = useState(defaultSigner ?? '');
  const signerTouched = useRef(false);
  const [phone, setPhone] = useState('');
  const [empty, setEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);
  // 签名图上传后，重试提交时复用（重新签名后作废）
  const uploaded = useRef<number | null>(null);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    if (!signerTouched.current) setSigner(defaultSigner ?? '');
  }, [defaultSigner]);

  const send = (body: ConfirmBody) =>
    submit ? submit(body, requestId) : http('/site-confirmations', { method: 'POST', requestId, body: { biz_type: biz, biz_id: bizId, ...body } });

  const run = async (fn: () => Promise<void>) => {
    const err = check?.();
    if (err) return toast(err);
    setBusy(true);
    try {
      await fn();
      reset();
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const sign = () => run(async () => {
    if (!signer.trim()) throw new Error('请填写签字人姓名');
    if (!pad.current || pad.current.isEmpty()) throw new Error('请院方在框内签名');
    if (!uploaded.current) {
      const blob = await pad.current.toBlob();
      if (!blob) throw new Error('签名图片生成失败，请重签');
      uploaded.current = (await uploadBlob(SIGN_ENTITY[biz], bizId, 'SITE_SIGNATURE', blob, `院方签名-${signer.trim()}.png`)).id;
    }
    await send({ mode: 'SIGNATURE', signer_name: signer.trim(), signature_attachment_id: uploaded.current });
    toast('院方已签名确认');
    onDone('SIGNATURE');
  });

  const sms = () => run(async () => {
    const p = phone.trim();
    if (p && !/^1\d{10}$/.test(p)) throw new Error('请填写 11 位手机号，或留空发给院内设备责任人');
    await send({ mode: 'SMS', phone: p || undefined });
    toast('短信已发送，院方点链接即可确认');
    onDone('SMS');
  });

  return (
    <Card title={signatureOnly ? '院方在场：改为现场签名' : '院方确认'}>
      {!signatureOnly && (
        <div className="m-seg two">
          <button type="button" className={mode === 'SIGNATURE' ? 'on' : ''} onClick={() => setMode('SIGNATURE')}><PenLine size={15} style={{ verticalAlign: -2 }} /> 现场签名</button>
          <button type="button" className={mode === 'SMS' ? 'on' : ''} onClick={() => setMode('SMS')}><MessageSquare size={15} style={{ verticalAlign: -2 }} /> 发短信确认</button>
        </div>
      )}
      {signatureOnly && <div className="m-muted m-small">签名后，已发出的短信链接随即作废。</div>}
      {mode === 'SIGNATURE' ? (
        <div className="m-stack" style={{ marginTop: 10 }}>
          <Field label="签字人（院方设备责任人）">
            <input className="m-input" value={signer} onChange={(e) => { signerTouched.current = true; setSigner(e.target.value); uploaded.current = null; }} placeholder="姓名" />
          </Field>
          <div className="m-row between"><span className="m-muted">请院方在下框内手写签名</span><button type="button" className="m-btn sm" style={{ visibility: empty ? 'hidden' : 'visible' }} onClick={() => pad.current?.clear()}>清除重签</button></div>
          <SignaturePad ref={pad} onChange={(e) => { setEmpty(e); uploaded.current = null; }} />
          <button className="m-btn primary block" disabled={busy} onClick={() => void sign()}>{busy ? '提交中…' : '确认签名'}</button>
        </div>
      ) : (
        <div className="m-stack" style={{ marginTop: 10 }}>
          <Field label="手机号（可选）">
            <input className="m-input" inputMode="numeric" maxLength={11} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="留空发给院内设备责任人" />
          </Field>
          {ownerHint && <div className="m-muted m-small">默认发给：{ownerHint}</div>}
          <div className="m-muted m-small">链接 7 天有效、只能用一次；1 个工作日未确认会自动重发一次。</div>
          <button className="m-btn primary block" disabled={busy} onClick={() => void sms()}>{busy ? '发送中…' : '发送确认短信'}</button>
        </div>
      )}
    </Card>
  );
}

/** 确认记录：短信待确认的可重发、未确认关闭（说明联系情况） */
export function ConfirmationList({ items, onChanged, canHandle = true }: { items: any[]; onChanged: () => void; canHandle?: boolean }) {
  const { toast } = useApp();
  const [closing, setClosing] = useState<any>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!items.length) return null;

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toast(label);
      setClosing(null);
      setNote('');
      onChanged();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="确认记录" count={items.length}>
      <div className="m-timeline">
        {[...items].reverse().map((c) => {
          const st = CONFIRM_STATUS[c.status] ?? { label: c.status, tone: '' };
          return (
            <div key={c.id} className={c.status === 'CONFIRMED' ? 'ok' : c.status === 'OBJECTED' ? 'bad' : c.status === 'SENT' ? 'now' : ''}>
              <div className="m-row between">
                <span>{c.mode === 'SIGNATURE' ? '现场签名' : c.mode === 'NONE' ? '按设置无需院方确认' : `短信 ${maskPhone(c.phone)}`}{c.batch_size > 1 ? ` · 同批 ${c.batch_size} 条` : ''}</span>
                <span className={`m-pill ${st.tone}`}>{st.label}</span>
              </div>
              <div className="m-muted m-small">
                {c.mode === 'SMS' ? `发送 ${shortTime(c.sent_at)}${c.resent_at ? ` · 重发 ${shortTime(c.resent_at)}` : ''}` : ''}
                {c.confirmed_at ? `${c.mode === 'SMS' ? ' · ' : ''}${c.status === 'OBJECTED' ? '提出异议' : '确认'} ${shortTime(c.confirmed_at)}` : ''}
                {c.signer_name ? ` · ${c.signer_name}` : ''}{c.created_by_name ? ` · 发起人 ${c.created_by_name}` : ''}
              </div>
              {c.objection && <div className="m-banner bad" style={{ marginTop: 4 }}>院方意见：{c.objection}</div>}
              {c.closed_note && c.status === 'UNCONFIRMED_CLOSED' && <div className="m-muted">联系情况：{c.closed_note}</div>}
              {c.signature_attachment_id && <div style={{ marginTop: 4 }}><PhotoThumbs ids={[c.signature_attachment_id]} signature /></div>}
              {canHandle && c.mode === 'SMS' && c.status === 'SENT' && (
                <div className="m-actions" style={{ marginTop: 6 }}>
                  <button className="m-btn sm" disabled={busy} onClick={() => void act(c.batch_size > 1 ? `已重发（整批 ${c.batch_size} 条一条短信），旧链接失效` : '已重发，旧链接失效', () => http(`/site-confirmations/${c.id}/resend`, { method: 'POST', body: {} }))}>重发短信</button>
                  <button className="m-btn sm" disabled={busy} onClick={() => setClosing(c)}>未确认关闭</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <Sheet open={Boolean(closing)} title="院方未确认关闭" onClose={() => setClosing(null)}>
        <div className="m-muted m-small">发起满 5 个工作日仍未确认时可关闭，报表中单独统计。{closing?.batch_size > 1 ? `同一条短信确认的 ${closing.batch_size} 条记录一起关闭。` : ''}</div>
        <Field label="与院方的联系情况（必填）"><VoiceTextarea rows={3} value={note} onChange={setNote} placeholder="如：已电话联系 3 次，责任人出差" /></Field>
        <button className="m-btn primary block" disabled={busy} onClick={() => {
          if (!note.trim()) return toast('请说明与院方的联系情况');
          void act('已标记为院方未确认关闭', () => http(`/site-confirmations/${closing.id}/close-unconfirmed`, { method: 'POST', body: { note: note.trim() } }));
        }}>确认关闭</button>
      </Sheet>
    </Card>
  );
}

interface BizInfo {
  title: string;
  sub: string;
  hospital: string;
  terminalId: number | null;
  statusLabel: string;
  lines: string[];
  /** 可以发起确认 */
  canStart: boolean;
  /** 已完成确认（或已关闭） */
  done: boolean;
  /** 不能发起时的说明 */
  notReady: string | null;
  defaultSigner: string | null;
}

const REC_STATUS: Record<string, string> = { DRAFT: '执行中', PENDING_CONFIRM: '待院方确认', CONFIRMED: '院方已确认', UNCONFIRMED_CLOSED: '未确认关闭', VOID: '已作废', CLOSED: '已关闭', CORRECTION: '更正记录' };

async function loadBiz(biz: SiteBiz, id: number): Promise<BizInfo> {
  if (biz === 'INSPECTION') {
    const r = await http<any>(`/inspection-records/${id}`);
    const ng = (r.items ?? []).filter((it: any) => it.result === 'NG');
    return {
      title: `${r.kind_label} ${r.record_no}`, sub: `${r.model_name ?? ''} ${r.device_sn ?? ''}`.trim(), hospital: r.terminal_customer_name ?? '', terminalId: r.terminal_customer_id ?? null,
      statusLabel: REC_STATUS[r.status] ?? r.status,
      lines: ng.length ? ng.map((it: any) => `异常：${it.name}${it.description ? `（${it.description}）` : ''}`) : [`${(r.items ?? []).length} 项检查全部正常`],
      canStart: r.status === 'PENDING_CONFIRM', done: ['CONFIRMED', 'UNCONFIRMED_CLOSED'].includes(r.status),
      notReady: r.status === 'DRAFT' ? '记录还没提交，请先完成检查并提交' : r.status === 'PENDING_CONFIRM' ? null : `记录${REC_STATUS[r.status] ?? r.status}，无需确认`,
      defaultSigner: null,
    };
  }
  if (biz === 'REPAIR') {
    const t = await http<any>(`/repairs/${id}/site`);
    const open = !['COMPLETED', 'CANCELLED'].includes(t.status_id);
    return {
      title: `维修工单 ${t.ticket_no}`, sub: `${t.product_name ?? ''} ${t.device_sn ?? ''}`.trim(), hospital: t.terminal_customer_name ?? '', terminalId: t.terminal_customer_id ?? null,
      statusLabel: t.status_name ?? t.status_id,
      lines: [`故障：${t.symptom || t.issue_description || ''}`, ...(t.cause_label ? [`原因：${t.cause_label}`] : []), ...(t.measure ? [`处理：${t.measure}`] : [])],
      canStart: Boolean(t.recovered_at) && open, done: t.status_id === 'COMPLETED',
      notReady: !open ? `工单${t.status_name ?? ''}` : !t.recovered_at ? '请先在工单上登记“已恢复”（原因、措施、复测照片）' : null,
      defaultSigner: t.reporter_name ?? null,
    };
  }
  const a = await http<any>(`/acceptances/${id}`);
  return {
    title: `安装验收 ${a.acceptance_no}`, sub: (a.devices ?? []).map((d: any) => `${d.model_name} ${d.serial_number}`).join('、'), hospital: a.terminal_customer_name ?? '', terminalId: a.terminal_customer_id ?? null,
    statusLabel: a.status_label ?? a.status,
    lines: [`结论：${a.conclusion === 'CONDITIONAL' ? '有条件通过' : a.conclusion === 'PASS' ? '通过' : a.conclusion === 'FAIL' ? '不通过' : '未给出'}`, ...(a.open_items ?? []).map((i: any) => `遗留：${i.content}（${i.due_date ?? ''}）`)],
    canStart: a.status === 'PENDING_CONFIRM', done: ['ACCEPTED', 'CONDITIONAL'].includes(a.status),
    notReady: a.status === 'PENDING_CONFIRM' ? null : ['ACCEPTED', 'CONDITIONAL'].includes(a.status) ? null : '请先在验收单上给出验收结论',
    defaultSigner: a.hospital_acceptor ?? null,
  };
}

/** #/confirm-sign/:bizType/:bizId：院方确认（选择现场签名或发短信；查看、重发、未确认关闭） */
export function ConfirmSignPage({ biz, bizId }: { biz: SiteBiz; bizId: number }) {
  const [info, setInfo] = useState<BizInfo | null>(null);
  const [list, setList] = useState<any[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [ownerName, setOwnerName] = useState<string | null>(null);
  const [sameHospital, setSameHospital] = useState<number[]>([]);
  const [error, setError] = useState('');
  const valid = (['INSPECTION', 'REPAIR', 'ACCEPTANCE'] as string[]).includes(biz) && bizId > 0;

  const load = async () => {
    try {
      const [b, l] = await Promise.all([loadBiz(biz, bizId), http<any[]>(`/site-confirmations?biz_type=${biz}&biz_id=${bizId}`)]);
      setInfo(b);
      setList(l);
      if (b.terminalId && owner === null) {
        http<any>(`/site-profiles/${b.terminalId}`)
          .then((p) => {
            setOwner(p.hospital_owner_name || p.hospital_owner_phone ? `${p.hospital_owner_name ?? ''} ${maskPhone(p.hospital_owner_phone)}`.trim() : '（运维档案未登记院内设备责任人，请输入手机号）');
            setOwnerName(p.hospital_owner_name || null);
          })
          .catch(() => setOwner(''));
      }
      // 巡查养护：同院还有待确认的记录时，可一次签名一起确认
      if (biz === 'INSPECTION' && b.terminalId && b.canStart) {
        http<any[]>(`/inspection-records?mine=1&status=PENDING_CONFIRM&terminal_customer_id=${b.terminalId}`)
          .then((rows) => setSameHospital(rows.map((r) => r.id)))
          .catch(() => setSameHospital([]));
      } else setSameHospital([]);
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (valid) void load();
  }, [biz, bizId]);

  if (!valid) return <Page title="院方确认"><div className="m-banner bad">链接不正确</div></Page>;
  if (error) return <Page title="院方确认"><div className="m-banner bad">{error}</div></Page>;
  if (!info) return <Page title="院方确认"><Empty>加载中…</Empty></Page>;
  const pending = list.find((c) => c.status === 'SENT');
  const last = list[list.length - 1];

  return (
    <Page title="院方确认">
      <Card>
        <div className="m-row between">
          <div className="m-strong m-grow">{info.title}</div>
          <span className={`m-pill ${info.done ? 'ok' : 'warn'}`}>{info.statusLabel}</span>
        </div>
        <div className="m-muted">{[info.hospital, info.sub].filter(Boolean).join(' · ')}</div>
        <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{info.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </Card>

      {info.done ? (
        <div className="m-banner ok">已完成院方确认{last?.status === 'UNCONFIRMED_CLOSED' ? '（院方未确认关闭）' : ''}</div>
      ) : pending ? (
        <>
          <div className="m-banner">已发短信到 {maskPhone(pending.phone)}，等待院方点链接确认。院方在场时可直接现场签名。</div>
          {info.canStart && <ConfirmChooser biz={biz} bizId={bizId} signatureOnly defaultSigner={info.defaultSigner ?? ownerName} onDone={() => void load()} />}
        </>
      ) : info.canStart ? (
        <>
          {last?.status === 'OBJECTED' && <div className="m-banner bad">院方有异议：{last.objection}。处理后请重新发起确认。</div>}
          {sameHospital.length > 1 && sameHospital.includes(bizId) && (
            <button className="m-btn primary block" onClick={() => go(`#/confirm-batch?ids=${sameHospital.join(',')}`)}>
              <PenLine size={16} />本院共 {sameHospital.length} 条待确认，一次签名全部确认
            </button>
          )}
          <ConfirmChooser biz={biz} bizId={bizId} defaultSigner={info.defaultSigner ?? ownerName} ownerHint={owner} onDone={() => void load()} />
        </>
      ) : (
        info.notReady && <div className="m-banner">{info.notReady}</div>
      )}

      <ConfirmationList items={list} onChanged={() => void load()} />

      <div className="m-actions">
        <button className="m-btn" onClick={() => go(bizLink(biz, bizId))}>查看{BIZ_LABEL[biz]}</button>
        {biz === 'INSPECTION' && info.done && <button className="m-btn primary" onClick={() => go('#/plans')}>回到我的计划</button>}
      </div>
    </Page>
  );
}

// ==========================================================
// 按批院方确认 #/confirm-batch?ids=1,2,3（巡查养护）：同一医院的一批记录一次签名或一条短信
// ==========================================================
export function ConfirmBatchPage({ ids }: { ids: number[] }) {
  const [records, setRecords] = useState<any[] | null>(null);
  const [owner, setOwner] = useState<{ name: string | null; hint: string } | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ mode: 'SIGNATURE' | 'SMS'; count: number } | null>(null);

  const load = () =>
    Promise.all(ids.map((id) => http<any>(`/inspection-records/${id}`)))
      .then((rows) => {
        setRecords(rows);
        return rows;
      })
      .catch((e) => {
        setError(e.message);
        return [] as any[];
      });
  useEffect(() => {
    if (!ids.length) return;
    void load().then((rows) => {
      const tid = rows[0]?.terminal_customer_id;
      if (tid) {
        http<any>(`/site-profiles/${tid}`)
          .then((p) => setOwner({ name: p.hospital_owner_name || null, hint: p.hospital_owner_name || p.hospital_owner_phone ? `${p.hospital_owner_name ?? ''} ${maskPhone(p.hospital_owner_phone)}`.trim() : '（运维档案未登记院内设备责任人，请输入手机号）' }))
          .catch(() => setOwner({ name: null, hint: '' }));
      }
    });
  }, [ids.join(',')]);

  if (!ids.length) return <Page title="院方确认"><div className="m-banner bad">链接不正确</div></Page>;
  if (error) return <Page title="院方确认"><div className="m-banner bad">{error}</div></Page>;
  if (!records) return <Page title="院方确认"><Empty>加载中…</Empty></Page>;
  const pending = records.filter((r) => r.status === 'PENDING_CONFIRM');
  const hospitals = new Set(pending.map((r) => r.terminal_customer_id ?? 0));
  const ngCount = pending.filter((r) => r.outcome === 'HAS_ISSUE').length;
  const waitingSms = pending.filter((r) => (r.confirmations ?? []).some((c: any) => c.status === 'SENT'));
  const pendingIds = pending.map((r) => r.id);

  return (
    <Page title="院方确认">
      <Card title={records[0]?.terminal_customer_name || '院方确认'} count={pending.length ? `${pending.length} 条待确认` : `${records.length} 条`}>
        {pending.length > 0 && <div className={`m-banner ${ngCount ? 'bad' : 'ok'}`}>{ngCount ? `${pending.length - ngCount} 条全部正常，${ngCount} 条有异常` : `${pending.length} 条全部正常`}</div>}
        <div className="m-list">
          {records.map((r) => (
            <Item key={r.id} href={`#/inspect/${r.id}`} title={`${r.kind_label} · ${r.model_name ?? ''}`} sub={`${r.device_sn} · ${r.record_no}${r.entry_mode === 'BATCH' ? ' · 一键完成' : ''}`}
              right={r.status === 'PENDING_CONFIRM' ? <span className={`m-pill ${r.outcome === 'HAS_ISSUE' ? 'bad' : 'ok'}`}>{r.outcome === 'HAS_ISSUE' ? '有异常' : '正常'}</span> : <span className="m-pill">{REC_STATUS[r.status] ?? r.status}</span>} />
          ))}
        </div>
      </Card>
      {done ? (
        <>
          <div className="m-banner ok">{done.mode === 'SIGNATURE' ? `院方已签名确认 ${done.count} 条记录` : `确认短信已发出：${done.count} 条记录一个链接`}</div>
          <button className="m-btn primary block" onClick={() => go('#/plans')}>回到我的计划</button>
        </>
      ) : pending.length === 0 ? (
        <div className="m-banner">这些记录都已确认或不需要确认</div>
      ) : hospitals.size > 1 ? (
        <div className="m-banner bad">一次确认的记录须属于同一家医院</div>
      ) : (
        <>
          {waitingSms.length > 0 && <div className="m-banner">其中 {waitingSms.length} 条已发短信等待确认；现场签名后未用的短信链接作废。</div>}
          <ConfirmChooser
            biz="INSPECTION"
            bizId={pendingIds[0]}
            signatureOnly={waitingSms.length > 0}
            defaultSigner={owner?.name ?? null}
            ownerHint={owner?.hint ?? null}
            submit={(body, requestId) => http('/site-confirmations/batch', { method: 'POST', requestId, body: { biz_type: 'INSPECTION', biz_ids: pendingIds, ...body } })}
            onDone={(mode) => {
              setDone({ mode, count: pendingIds.length });
              void load();
            }}
          />
          <div className="m-muted m-small">一次签名（或一条短信）确认以上 {pendingIds.length} 条记录；短信确认时院方点一个链接确认全部，有异议也是整批。</div>
        </>
      )}
    </Page>
  );
}

// ==========================================================
// 免登录：院方短信确认 #/c/:token
// ==========================================================
export function PublicConfirmPage({ token }: { token: string }) {
  const [data, setData] = useState<any>(null);
  const [gone, setGone] = useState('');
  const [mode, setMode] = useState<'CONFIRM' | 'OBJECT' | null>(null);
  const [signer, setSigner] = useState('');
  const [objection, setObjection] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    document.title = '院方确认';
    http<any>(`/public/confirm/${encodeURIComponent(token)}`).then(setData).catch((e) => setGone(e.status === 410 || e.status === 404 ? '链接已失效，请联系工程师' : e.message));
  }, [token]);

  const submit = async (action: 'CONFIRM' | 'OBJECT') => {
    if (action === 'OBJECT' && !objection.trim()) return showToast('请填写异议内容');
    setBusy(true);
    try {
      const r = await http<any>(`/public/confirm/${encodeURIComponent(token)}`, {
        method: 'POST', requestId,
        body: { action, objection: action === 'OBJECT' ? objection.trim() : undefined, signer_name: signer.trim() || undefined },
      });
      setResult(r?.message ?? (action === 'CONFIRM' ? '已确认，谢谢' : '已提交异议，工程师会与你联系'));
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      if (e.status === 410) setGone('链接已失效，请联系工程师');
      else showToast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="院方确认" backable={false}>
      {gone ? (
        <div className="m-banner bad">{gone}</div>
      ) : result ? (
        <div className="m-done"><CheckCircle2 size={48} /><div className="m-strong" style={{ fontSize: 17 }}>{result}</div><div className="m-muted">可以关闭本页面</div></div>
      ) : !data ? (
        <Empty>加载中…</Empty>
      ) : (
        <>
          <Card>
            <div className="m-muted">{data.hospital}</div>
            <div className="m-strong" style={{ fontSize: 17 }}>{data.title}</div>
            <dl className="m-kv" style={{ marginTop: 8 }}>
              <dt>设备</dt><dd>{data.device || '—'}</dd>
              <dt>日期</dt><dd>{data.date || '—'}</dd>
            </dl>
            <ul style={{ margin: 0, paddingLeft: 18 }}>{(data.lines ?? []).map((l: string, i: number) => <li key={i}>{l}</li>)}</ul>
          </Card>
          {(data.records ?? []).length > 1 && (
            <Card title="明细" count={`${data.records.length} 条`}>
              {data.records.map((r: any, i: number) => (
                <div key={i} className={`m-check-item ${r.has_issue ? 'ng' : ''}`}>
                  <div className="m-strong">{r.device || r.title}</div>
                  <div className="m-muted m-small">{r.title} · {r.date}</div>
                  {(r.lines ?? []).map((l: string, j: number) => <div key={j} className="m-small">{l}</div>)}
                </div>
              ))}
            </Card>
          )}
          {mode === null && (
            <div className="m-actions">
              <button className="m-btn" onClick={() => setMode('OBJECT')}>有异议</button>
              <button className="m-btn primary" onClick={() => setMode('CONFIRM')}>确认</button>
            </div>
          )}
          {mode === 'CONFIRM' && (
            <Card>
              <div className="m-stack">
                <Field label="您的姓名（可选）"><input className="m-input" value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={30} /></Field>
                <button className="m-btn primary block" disabled={busy} onClick={() => void submit('CONFIRM')}>{busy ? '提交中…' : data.count > 1 ? `确认以上 ${data.count} 条无误` : '确认无误'}</button>
                <button className="m-btn block" onClick={() => setMode(null)}>返回</button>
              </div>
            </Card>
          )}
          {mode === 'OBJECT' && (
            <Card>
              <div className="m-stack">
                <Field label="异议内容（必填）"><textarea className="m-input" rows={4} value={objection} onChange={(e) => setObjection(e.target.value)} placeholder="请说明哪里不符" /></Field>
                <Field label="您的姓名（可选）"><input className="m-input" value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={30} /></Field>
                <button className="m-btn danger block" disabled={busy} onClick={() => void submit('OBJECT')}>{busy ? '提交中…' : '提交异议'}</button>
                <button className="m-btn block" onClick={() => setMode(null)}>返回</button>
              </div>
            </Card>
          )}
          <div className="m-muted m-small" style={{ textAlign: 'center' }}>{data.count > 1 ? '确认或有异议对以上全部记录生效；' : ''}本链接只能使用一次</div>
        </>
      )}
    </Page>
  );
}
