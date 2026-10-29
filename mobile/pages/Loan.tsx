// 借出（选生效中的出借合同、扫设备、填天数）与退货收货（先收货进待检区，再按检验结果处理、换货设备），调用现有接口
import React, { useEffect, useState } from 'react';
import { ScanLine, Trash2 } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { go, http, inWechat, useRequestId } from '../lib';
import { Card, Empty, Field, Page, useApp } from '../ui';
import { wechatScan } from './Scan';

const resolveDevice = async (text: string) => {
  const parsed = parseScanText(text);
  const sn = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim();
  return http<any>(`/devices/by-sn/${encodeURIComponent(sn)}/card`);
};

export function LoanPage({ sn }: { sn: string | null }) {
  const { toast } = useApp();
  const [contracts, setContracts] = useState<any[]>([]);
  const [contractId, setContractId] = useState(0);
  const [days, setDays] = useState('7');
  const [devices, setDevices] = useState<Array<{ id: number; sn: string; model: string }>>([]);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const { requestId } = useRequestId();

  const add = async (text: string) => {
    try {
      const d = await resolveDevice(text);
      if (d.status_id !== 'STOCK') return toast(`${d.serial_number} 当前为“${d.status_name}”，不能借出`);
      setDevices((prev) => (prev.some((x) => x.id === d.id) ? prev : [...prev, { id: d.id, sn: d.serial_number, model: d.model_name }]));
    } catch (e: any) {
      toast(e.message);
    }
  };

  useEffect(() => {
    http<any[]>('/loan-contracts').then((rows) => setContracts(rows.filter((c) => c.status === 'ACTIVE'))).catch(() => setContracts([]));
    if (sn) void add(sn);
  }, []);

  const submit = async () => {
    if (!contractId) return toast('请选择出借合同');
    if (!(Number(days) > 0)) return toast('请填写借用天数');
    if (devices.length === 0) return toast('请扫描要借出的设备');
    setBusy(true);
    try {
      const now = new Date();
      const loanNo = `JC-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getTime()).slice(-5)}`;
      await http('/loans', { method: 'POST', requestId, body: { loan_no: loanNo, loan_contract_id: contractId, durationDays: Number(days), deviceIds: devices.map((d) => d.id) } });
      toast(`已借出 ${devices.length} 台`);
      go(`#/d/${encodeURIComponent(devices[0].sn)}`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="借出" actions={<button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : `确认借出 ${devices.length} 台`}</button>}>
      <Card>
        <div className="m-stack">
          <Field label="出借合同（生效中）">
            <select className="m-input" value={contractId || ''} onChange={(e) => setContractId(Number(e.target.value))}>
              <option value="">请选择</option>
              {contracts.map((c) => <option key={c.id} value={c.id}>{c.contract_no} {c.terminal_customer_name || c.customer_name}</option>)}
            </select>
          </Field>
          {contracts.length === 0 && <div className="m-muted">没有生效中的出借合同，请先在电脑端创建并生效</div>}
          <Field label="借用天数"><input className="m-input" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        </div>
      </Card>
      {inWechat() && <button className="m-btn block" onClick={() => void wechatScan().then((t) => t && add(t))}><ScanLine size={18} />扫设备</button>}
      <form className="m-row" onSubmit={(e) => { e.preventDefault(); void add(manual); setManual(''); }}>
        <input className="m-input m-grow" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="输入序列号" />
        <button className="m-btn">添加</button>
      </form>
      <Card title="借出设备" count={devices.length}>
        {devices.length === 0 ? <Empty>还没有设备</Empty> : devices.map((d) => (
          <div className="m-item" key={d.id}>
            <div className="m-grow"><div className="m-mono">{d.sn}</div><div className="m-muted">{d.model}</div></div>
            <button className="m-icon-btn" aria-label="移除" onClick={() => setDevices(devices.filter((x) => x.id !== d.id))}><Trash2 size={16} /></button>
          </div>
        ))}
      </Card>
    </Page>
  );
}

export function ReturnReceivePage({ id, sn }: { id: number; sn: string | null }) {
  const { toast } = useApp();
  const [card, setCard] = useState<any>(null);
  const [result, setResult] = useState<'OK' | 'DAMAGED'>('OK');
  const [replacement, setReplacement] = useState('');
  const [deduction, setDeduction] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  const load = () => (sn ? http<any>(`/devices/by-sn/${encodeURIComponent(sn)}/card`).then(setCard).catch((e) => toast(e.message)) : Promise.resolve());
  useEffect(() => {
    void load();
  }, [sn]);
  const order = card?.pending_return;
  if (!card) return <Page title="退货收货"><Empty>加载中…</Empty></Page>;
  if (!order || order.id !== id) return <Page title="退货收货"><div className="m-banner bad">该设备没有待处理的退货单</div></Page>;

  // 第一步：收货（经库存账进待检区，检验合格后放入设备原仓库）
  const receive = async () => {
    setBusy(true);
    try {
      const r = await http<any>(`/returns/${id}/receive`, { method: 'POST', requestId, body: {} });
      toast(`已收货${r?.receive_doc_no ? ` ${r.receive_doc_no}` : ''}，设备在待检区`);
      reset();
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  // 第二步：按检验结果处理（合格入库 / 损坏生成报废单），换货发出，退款抵扣
  const submit = async () => {
    if (order.type === 'REPLACEMENT' && !replacement.trim()) return toast('换货需扫描或输入换货设备序列号');
    setBusy(true);
    try {
      const parsed = parseScanText(replacement);
      const r = await http<any>(`/returns/${id}/process`, {
        method: 'PUT', requestId,
        body: {
          result,
          replacementDeviceSn: replacement.trim() ? (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value) : undefined,
          actual_deduction: deduction === '' ? undefined : Number(deduction),
          deduction_reason: reason || undefined,
          inspection_note: note.trim() || undefined,
        },
      });
      toast(r?.scrap ? `已处理，报废单 ${r.scrap.scrap_no}` : '退货已检验处理');
      go(`#/d/${encodeURIComponent(card.serial_number)}`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const head = (
    <Card>
      <div className="m-mono m-strong">{card.serial_number}</div>
      <div className="m-muted">{card.model_name} · {order.type === 'REFUND' ? '退款' : '换货'} · {order.reason}</div>
    </Card>
  );

  if (order.status === 'PENDING') {
    return (
      <Page title={`退货收货 · ${order.rma_no}`} actions={<button className="m-btn primary block" disabled={busy} onClick={() => void receive()}>{busy ? '提交中…' : '确认收货'}</button>}>
        {head}
        <div className="m-banner">收货后设备进待检区（检验前不可用），现场运维撤出；检验后再入库或报废。</div>
      </Page>
    );
  }

  return (
    <Page title={`退货检验 · ${order.rma_no}`} actions={<button className="m-btn primary block" disabled={busy} onClick={() => void submit()}>{busy ? '提交中…' : '确认处理'}</button>}>
      {head}
      {order.receive_doc_no && <div className="m-banner">已收货 {order.receive_doc_no}，设备在待检区</div>}
      <Card>
        <div className="m-stack">
          <Field label="检验结果">
            <div className="m-chips">
              <button type="button" className={`m-chip ${result === 'OK' ? 'on' : ''}`} onClick={() => setResult('OK')}>完好，可再入库</button>
              <button type="button" className={`m-chip ${result === 'DAMAGED' ? 'on' : ''}`} onClick={() => setResult('DAMAGED')}>损坏，报废</button>
            </div>
          </Field>
          {result === 'DAMAGED' && (
            <Field label="检验说明（写入报废单，可选）"><input className="m-input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          )}
          {order.type === 'REPLACEMENT' && (
            <Field label="换货设备序列号">
              <div className="m-row">
                <input className="m-input m-grow" value={replacement} onChange={(e) => setReplacement(e.target.value)} />
                {inWechat() && <button type="button" className="m-btn" onClick={() => void wechatScan().then((t) => t && setReplacement(t))}><ScanLine size={16} /></button>}
              </div>
            </Field>
          )}
          {order.type === 'REFUND' && order.sales_contract_id && (
            <>
              <Field label="实际抵扣金额（可选）"><input className="m-input" inputMode="decimal" value={deduction} onChange={(e) => setDeduction(e.target.value)} /></Field>
              <Field label="抵扣说明（可选）"><input className="m-input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            </>
          )}
        </div>
      </Card>
    </Page>
  );
}
