// 设备卡（登录用户）与公开简卡 + 免登录报修（医院人员）
import React, { useEffect, useState } from 'react';
import { ClipboardCheck, MapPin, Phone, Wrench } from 'lucide-react';
import { go, http, shortTime, uploadAttachment, useDraft, useRequestId, compressPhoto } from '../lib';
import { AttachmentList, Card, Empty, Field, Item, Page, PhotoPicker, Sheet, showToast, useApp } from '../ui';
import { StartInspectionSheet } from './Plans';

const STATUS_TONE: Record<string, string> = { STOCK: 'ok', SOLD: '', REPAIR: 'warn', LOAN: 'warn', REVERSED: 'bad' };

export function DevicePage({ sn, k }: { sn: string; k: string | null }) {
  const { toast } = useApp();
  const [card, setCard] = useState<any>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [locOpen, setLocOpen] = useState(false);
  const [inspect, setInspect] = useState<any[] | null>(null);

  const load = () =>
    http<any>(`/devices/by-sn/${encodeURIComponent(sn)}/card`).then(setCard).catch((e) => {
      if (e.status === 404) setMissing(true);
      else setError(e.message);
    });
  useEffect(() => {
    void load();
  }, [sn]);

  // 无权查看但扫的是设备码：按公开简卡显示，可以报修
  if (missing && k) return <PublicDevicePage sn={sn} k={k} />;
  if (missing) return <Page title="设备"><div className="m-banner bad">未找到该设备</div></Page>;
  if (error) return <Page title="设备"><div className="m-banner bad">{error}</div></Page>;
  if (!card) return <Page title="设备"><Empty>加载中…</Empty></Page>;

  const has = (a: string) => card.actions.includes(a);
  const returnLoan = async () => {
    if (!window.confirm(`确认借出单 ${card.active_loan.loan_no} 已归还入库？`)) return;
    try {
      await http(`/loans/${card.active_loan.id}/close`, { method: 'PUT', body: {} });
      toast('已归还入库');
      await load();
    } catch (e: any) {
      toast(e.message);
    }
  };
  const days = card.warranty_days_left;
  // 开始巡查：先列出该设备未完成的计划，也可临时巡查
  const openInspect = () => {
    http<any>(`/devices/${card.id}/site`).then((v) => setInspect(v.pending_plans ?? [])).catch(() => setInspect([]));
  };

  return (
    <Page title={card.model_name || '设备'}>
      <Card>
        <div className="m-row between">
          <div className="m-mono m-strong">{card.serial_number}</div>
          <span className={`m-pill ${STATUS_TONE[card.status_id] ?? ''}`}>{card.status_name}</span>
        </div>
        <dl className="m-grid2 m-kv" style={{ marginTop: 8 }}>
          <div><dt>型号</dt><dd>{card.model_name} {card.model_code ? <span className="m-muted">{card.model_code}</span> : null}</dd></div>
          <div><dt>维保截止</dt><dd>{card.warranty_end_date ? <>{card.warranty_end_date} <span className={`m-pill ${days < 0 ? 'bad' : days <= 30 ? 'warn' : 'ok'}`}>{days < 0 ? '已过保' : `剩 ${days} 天`}</span></> : '—'}</dd></div>
          <div><dt>所在单位</dt><dd>{card.terminal_customer_name || card.customer_name || '—'}</dd></div>
          <div><dt>位置</dt><dd>{card.location || '—'}</dd></div>
          {card.purchase_contract && <div><dt>采购合同</dt><dd><a href={`#/contract/PURCHASE/${card.purchase_contract.id}`}>{card.purchase_contract.contract_no}</a></dd></div>}
          {card.sales_contract && <div><dt>销售合同</dt><dd><a href={`#/contract/SALES/${card.sales_contract.id}`}>{card.sales_contract.contract_no}</a></dd></div>}
          {card.firmware_version && <div><dt>软件 / 固件</dt><dd>{card.firmware_version}</dd></div>}
        </dl>
        <div className="m-actions" style={{ marginTop: 8 }}>
          {has('REPAIR') && <button className="m-btn primary" onClick={() => go(`#/repair/new?sn=${encodeURIComponent(card.serial_number)}`)}><Wrench size={16} />报修</button>}
          {has('PROCESS_REPAIR') && <button className="m-btn" onClick={() => go(`#/repair/${card.open_repairs[0].id}`)}>处理维修</button>}
          {has('INSPECT') && <button className="m-btn" onClick={openInspect}><ClipboardCheck size={16} />开始巡查</button>}
          {has('LOCATION') && <button className="m-btn" onClick={() => setLocOpen(true)}><MapPin size={16} />更新位置</button>}
        </div>
        <div className="m-actions" style={{ marginTop: 8 }}>
          {has('LOAN') && <button className="m-btn sm" onClick={() => go(`#/loan?sn=${encodeURIComponent(card.serial_number)}`)}>借出</button>}
          {has('LOAN_RETURN') && <button className="m-btn sm" onClick={() => void returnLoan()}>归还入库</button>}
          {has('RETURN_RECEIVE') && <button className="m-btn sm" onClick={() => go(`#/return-receive/${card.pending_return.id}?sn=${encodeURIComponent(card.serial_number)}`)}>{card.pending_return.status === 'RECEIVED' ? '退货检验' : '退货收货'}</button>}
        </div>
        {card.active_loan && <div className="m-banner" style={{ marginTop: 8 }}>借出中：{card.active_loan.loan_no} {card.active_loan.borrower_name}，{card.active_loan.due_date} 到期</div>}
        {card.pending_return && <div className="m-banner" style={{ marginTop: 8 }}>{card.pending_return.status === 'RECEIVED' ? '退货已收货待检' : '待收货退货'}：{card.pending_return.rma_no}（{card.pending_return.type === 'REFUND' ? '退款' : '换货'}）{card.pending_return.reason}</div>}
      </Card>

      {card.open_repairs.length > 0 && (
        <Card title="未完成的维修" count={card.open_repairs.length}>
          {card.open_repairs.map((r: any) => (
            <Item key={r.id} href={`#/repair/${r.id}`} title={`${r.ticket_no} · ${r.status_name}`} sub={`${r.issue}${r.technician ? ` · ${r.technician}` : ''}`} />
          ))}
        </Card>
      )}
      {card.recent_repairs.length > 0 && (
        <Card title="最近维修">
          {card.recent_repairs.map((r: any) => (
            <Item key={r.id} href={`#/repair/${r.id}`} title={r.issue} sub={`${r.ticket_no}${r.result ? ` · ${r.result}` : ''}${r.completed_at ? ` · ${shortTime(r.completed_at)}` : ''}`} />
          ))}
        </Card>
      )}
      <Card title="生命周期">
        {card.timeline.length === 0 ? <Empty>暂无记录</Empty> : (
          <div className="m-timeline">
            {card.timeline.slice(0, 15).map((e: any, i: number) => (
              <div key={i} className={e.type === 'REVERSAL' ? 'bad' : e.type === 'REPAIR' ? 'now' : 'ok'}>
                <div>{e.title}</div>
                <div className="m-muted">{e.description}</div>
                <div className="m-muted m-small">{shortTime(e.date)}</div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {card.attachments.length > 0 && <Card title="现场照片与单据"><AttachmentList items={card.attachments} /></Card>}

      <LocationSheet open={locOpen} device={card} onClose={() => setLocOpen(false)} onDone={async () => { setLocOpen(false); await load(); }} />
      <StartInspectionSheet open={inspect !== null} deviceId={card.id} plans={inspect ?? []} title={`开始巡查 · ${card.serial_number}`} onClose={() => setInspect(null)} />
    </Page>
  );
}

function LocationSheet({ open, device, onClose, onDone }: { open: boolean; device: any; onClose: () => void; onDone: () => Promise<void> }) {
  const { toast } = useApp();
  const [location, setLocation] = useState(device.location || '');
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const { requestId } = useRequestId();
  const submit = async () => {
    if (!location.trim()) return toast('请填写位置');
    setBusy(true);
    try {
      for (const f of photos) await uploadAttachment('DEVICE', device.id, 'SITE_PHOTO', f);
      await http(`/devices/${device.id}/location`, { method: 'POST', body: { location: location.trim() }, requestId });
      toast('位置已更新');
      setPhotos([]);
      await onDone();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open={open} title="更新位置" onClose={onClose}>
      <Field label={`科室 / 具体位置${device.terminal_customer_name ? `（${device.terminal_customer_name}）` : ''}`}>
        <input className="m-input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="如：三楼 ICU 护士站" />
      </Field>
      <Field label="现场照片（可选）"><PhotoPicker files={photos} onChange={setPhotos} /></Field>
      <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '保存'}</button>
    </Sheet>
  );
}

/** 公开简卡：只显示名称、型号、序列号、所在单位、售后电话；医院人员免登录报修 */
export function PublicDevicePage({ sn, k }: { sn: string; k: string | null }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [draft, setDraft, clearDraft] = useDraft(`public-repair:${sn}`, { symptom: '', description: '', reporter_name: '', reporter_phone: '' });
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ticket_no: string; message: string; duplicate: boolean } | null>(null);
  const { requestId } = useRequestId();

  useEffect(() => {
    http<any>(`/public/devices/${encodeURIComponent(sn)}?k=${encodeURIComponent(k || '')}`).then(setData).catch((e) => setError(e.message));
  }, [sn, k]);

  if (error) return <Page title="设备报修" backable={false}><div className="m-banner bad">{error}</div></Page>;
  if (!data) return <Page title="设备报修" backable={false}><Empty>加载中…</Empty></Page>;
  const card = data.card;

  const submit = async () => {
    if (!draft.symptom) return showToast('请选择故障现象');
    if (!draft.reporter_name.trim()) return showToast('请填写称呼');
    if (!/^1\d{10}$/.test(draft.reporter_phone.trim())) return showToast('请填写 11 位手机号');
    setBusy(true);
    try {
      const ids: number[] = [];
      for (const f of photos) {
        const p = await compressPhoto(f);
        const form = new FormData();
        form.append('sn', sn);
        form.append('k', k || '');
        form.append('file', p.blob, p.name);
        ids.push((await http<{ id: number }>('/public/attachments', { form })).id);
      }
      const r = await http<any>('/public/repairs', { method: 'POST', requestId, body: { sn, k, ...draft, reporter_phone: draft.reporter_phone.trim(), photo_ids: ids } });
      clearDraft();
      setDone(r);
    } catch (e: any) {
      showToast(`${e.message}（已填写的内容已保留）`);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Page title="报修已提交" backable={false}>
        <Card>
          <div className="m-banner ok">{done.message}</div>
          <p>工单号：<span className="m-mono m-strong">{done.ticket_no}</span></p>
          {card.after_sales_phone && <a className="m-btn block" href={`tel:${card.after_sales_phone}`}><Phone size={16} />拨打售后 {card.after_sales_phone}</a>}
        </Card>
      </Page>
    );
  }

  return (
    <Page title="设备报修" backable={false}>
      <Card>
        <div className="m-strong">{card.model_name}</div>
        <div className="m-muted">型号 {card.model_code || '—'} · 序列号 <span className="m-mono">{card.serial_number}</span></div>
        {card.unit_name && <div className="m-muted">所在单位：{card.unit_name}</div>}
        {card.after_sales_phone && <a className="m-btn sm" style={{ marginTop: 8 }} href={`tel:${card.after_sales_phone}`}><Phone size={14} />售后电话 {card.after_sales_phone}</a>}
      </Card>
      {card.open_report_no && <div className="m-banner">已有报修 {card.open_report_no} 正在处理，工程师会尽快联系。</div>}
      <Card title="报修">
        <div className="m-stack">
          <Field label="故障现象">
            <div className="m-chips">
              {data.symptoms.map((s: string) => (
                <button type="button" key={s} className={`m-chip ${draft.symptom === s ? 'on' : ''}`} onClick={() => setDraft({ ...draft, symptom: s })}>{s}</button>
              ))}
            </div>
          </Field>
          <Field label="补充说明（可选）"><textarea className="m-input" rows={3} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
          <Field label="照片（最多 3 张）"><PhotoPicker files={photos} onChange={setPhotos} max={3} /></Field>
          <div className="m-grid2">
            <Field label="称呼"><input className="m-input" value={draft.reporter_name} onChange={(e) => setDraft({ ...draft, reporter_name: e.target.value })} placeholder="如：王护士" /></Field>
            <Field label="手机号"><input className="m-input" inputMode="numeric" maxLength={11} value={draft.reporter_phone} onChange={(e) => setDraft({ ...draft, reporter_phone: e.target.value })} /></Field>
          </div>
          <button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '提交报修'}</button>
        </div>
      </Card>
    </Page>
  );
}

