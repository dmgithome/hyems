import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import type { Company, Device, RepairOut, RepairTicket } from '../../types';
import { ProductSelect } from '../warehouse/common';
import {
  Dialog, EmptyRow, errMsg, Field, FilterChips, fmtDate, PageHeader, Pill, REPAIR_OUT_STATUS_TEXT, StatusPill, todayStr, useSiteVersion,
} from './common';

// --------------------------------------------
// 送修单（S6 需求 10.5）：返厂给供应商维修——供应商、发出日期、物流单号、预计返回日期、
// 是否在供应商质保内（按采购合同质保自动判断）、返回日期、维修结果、费用；超过预计返回日期提醒
// --------------------------------------------

type Filter = 'ALL' | 'PENDING' | 'SENT' | 'RETURNED';

export const RepairOutPage: React.FC = () => {
  const [rows, setRows] = useState<RepairOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [creating, setCreating] = useState(false);
  const [acting, setActing] = useState<{ out: RepairOut; kind: 'SEND' | 'RETURN' } | null>(null);
  const canEdit = useCan('repair.edit');
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getRepairOuts({ status: filter === 'ALL' ? undefined : filter })
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载送修单失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [filter, version]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="repair outs"
        title="送修单"
        subtitle="返厂维修需要送供应商时登记送修单；是否在供应商质保内按设备的采购合同质保自动判断，超过预计返回日期每天提醒。"
        actions={canEdit && <button type="button" className="ew-btn-primary" onClick={() => setCreating(true)}><Plus size={16} />登记送修单</button>}
      />
      <div className="ew-card p-4">
        <FilterChips value={filter} onChange={setFilter} options={[{ value: 'ALL', label: '全部' }, { value: 'PENDING', label: '待发出' }, { value: 'SENT', label: '已发出' }, { value: 'RETURNED', label: '已返回' }]} />
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">送修单号</th>
              <th className="text-left">维修工单</th>
              <th className="text-left">设备 / 部件</th>
              <th className="text-left">供应商</th>
              <th className="text-left">质保</th>
              <th className="text-left">发出 / 物流</th>
              <th className="text-left">预计返回</th>
              <th className="text-left">返回 / 结果</th>
              <th className="text-right">费用</th>
              <th className="text-left">状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={11} loading={loading} text="没有送修单" />
            ) : (
              rows.map((o) => (
                <tr key={o.id}>
                  <td className="font-mono text-xs">{o.out_no}</td>
                  <td className="font-mono text-xs">{o.ticket_no ?? '—'}</td>
                  <td className="text-xs">
                    {o.device_sn ? <span className="font-mono">{o.device_sn}</span> : null}
                    {o.model_name ? <div style={{ color: 'var(--ew-text-muted)' }}>{o.model_name}</div> : null}
                    {o.part_sn ? <div>部件 <span className="font-mono">{o.part_sn}</span></div> : null}
                    {!o.device_sn && !o.part_sn ? (o.part_product_id ? `物料 #${o.part_product_id}` : '—') : null}
                  </td>
                  <td>{o.supplier_name ?? '—'}</td>
                  <td>{o.in_supplier_warranty ? <Pill tone="success">质保内</Pill> : <Pill>质保外</Pill>}</td>
                  <td className="text-xs">{fmtDate(o.sent_at)}<div style={{ color: 'var(--ew-text-muted)' }}>{o.waybill ?? ''}</div></td>
                  <td className="text-xs" style={o.overdue ? { color: 'var(--ew-error)', fontWeight: 600 } : undefined}>{fmtDate(o.eta)}{o.overdue ? ' 已超期' : ''}</td>
                  <td className="text-xs">{fmtDate(o.returned_at)}<div>{o.result ?? ''}</div></td>
                  <td className="text-right font-mono">{o.fee != null ? `¥${o.fee}` : '—'}</td>
                  <td><StatusPill status={o.status} labels={REPAIR_OUT_STATUS_TEXT} /></td>
                  <td className="whitespace-nowrap text-right text-xs">
                    {canEdit && o.status === 'PENDING' && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setActing({ out: o, kind: 'SEND' })}>发出</button>}
                    {canEdit && o.status === 'SENT' && <button type="button" className="underline" style={{ color: 'var(--ew-secondary)' }} onClick={() => setActing({ out: o, kind: 'RETURN' })}>登记返回</button>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {creating && <RepairOutCreateDialog onClose={() => setCreating(false)} />}
      {acting && <RepairOutActionDialog out={acting.out} kind={acting.kind} onClose={() => setActing(null)} />}
    </div>
  );
};

/** 登记送修单：可从维修工单带入（ticketId），也可单独送修设备或部件 */
export const RepairOutCreateDialog: React.FC<{ ticketId?: number | null; ticketNo?: string; onClose: () => void; onDone?: () => void }> = ({ ticketId, ticketNo, onClose, onDone }) => {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [tickets, setTickets] = useState<RepairTicket[]>([]);
  const [ticket, setTicket] = useState<number | null>(ticketId ?? null);
  const [sn, setSn] = useState('');
  const [device, setDevice] = useState<Device | null>(null);
  const [partProduct, setPartProduct] = useState<number | null>(null);
  const [partSn, setPartSn] = useState('');
  const [supplier, setSupplier] = useState<number | null>(null);
  const [eta, setEta] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getCompanies().then((list: Company[]) => setCompanies(list)).catch(() => setCompanies([]));
    if (!ticketId) api.getRepairs().then((list: RepairTicket[]) => setTickets(list.filter((t) => t.status_id !== 'COMPLETED' && t.status_id !== 'CANCELLED'))).catch(() => setTickets([]));
  }, [ticketId]);

  const suppliers = useMemo(() => {
    const s = companies.filter((c) => c.type_code === 'SUPPLIER' || c.type_code === 'MANUFACTURER');
    return s.length ? s : companies;
  }, [companies]);

  const find = async () => {
    try {
      const res = await api.getDevices({ q: sn.trim(), limit: 5 });
      const d = res.data.find((x) => x.serial_number.toUpperCase() === sn.trim().toUpperCase()) ?? res.data[0] ?? null;
      setDevice(d);
      if (!d) toast.error('没有找到设备');
    } catch (e) {
      toast.error(errMsg(e, '查找失败'));
    }
  };

  const submit = async () => {
    if (!supplier) return toast.error('请选择供应商');
    if (!ticket && !device && !partSn.trim() && !partProduct) return toast.error('请选择维修工单，或填写送修的设备 / 部件');
    setBusy(true);
    try {
      const o = await api.createRepairOut({ ticket_id: ticket, device_id: device?.id ?? null, part_product_id: partProduct, part_sn: partSn.trim() || undefined, supplier_id: supplier, eta: eta || undefined });
      toast.success(`送修单 ${o.out_no} 已登记（${o.in_supplier_warranty ? '供应商质保内' : '质保外'}）`);
      onDone?.();
      onClose();
    } catch (e) {
      toast.error(errMsg(e, '登记失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title="登记送修单"
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '登记'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {ticketId ? (
          <div className="text-sm sm:col-span-2" style={{ color: 'var(--ew-text-secondary)' }}>维修工单：{ticketNo ?? `#${ticketId}`}（送修工单设备，可另填部件）</div>
        ) : (
          <Field label="维修工单" className="sm:col-span-2">
            <select className="ew-input" value={ticket ?? ''} onChange={(e) => setTicket(e.target.value ? Number(e.target.value) : null)}>
              <option value="">不关联工单</option>
              {tickets.map((t) => <option key={t.id} value={t.id}>{t.ticket_no} · {t.device_sn} · {t.terminal_customer_name ?? ''}</option>)}
            </select>
          </Field>
        )}
        {!ticket && (
          <Field label="送修设备序列号" className="sm:col-span-2">
            <div className="flex gap-2">
              <input className="ew-input font-mono" value={sn} onChange={(e) => { setSn(e.target.value); setDevice(null); }} onKeyDown={(e) => e.key === 'Enter' && void find()} />
              <button type="button" className="ew-btn-outline" onClick={() => void find()}>查找</button>
            </div>
            {device && <span className="ew-hint">{device.model_name} · {device.serial_number}</span>}
          </Field>
        )}
        <Field label="部件物料"><ProductSelect value={partProduct} onChange={setPartProduct} placeholder="（只送部件时选择）" /></Field>
        <Field label="部件序列号"><input className="ew-input font-mono" value={partSn} onChange={(e) => setPartSn(e.target.value)} /></Field>
        <Field label="供应商" required>
          <select className="ew-input" value={supplier ?? ''} onChange={(e) => setSupplier(e.target.value ? Number(e.target.value) : null)}>
            <option value="">请选择</option>
            {suppliers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="预计返回日期" hint="发出时必须有"><input type="date" className="ew-input" min={todayStr()} value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
};

const RepairOutActionDialog: React.FC<{ out: RepairOut; kind: 'SEND' | 'RETURN'; onClose: () => void }> = ({ out, kind, onClose }) => {
  const [date, setDate] = useState(todayStr());
  const [waybill, setWaybill] = useState('');
  const [eta, setEta] = useState(out.eta ?? '');
  const [result, setResult] = useState('');
  const [fee, setFee] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (kind === 'SEND' && !eta) return toast.error('请填写预计返回日期');
    if (kind === 'RETURN' && !result.trim()) return toast.error('请填写维修结果');
    if (kind === 'RETURN' && fee !== '' && !(Number(fee) >= 0)) return toast.error('费用不能为负');
    setBusy(true);
    try {
      if (kind === 'SEND') await api.sendRepairOut(out.id, { sent_at: date, waybill: waybill.trim() || undefined, eta });
      else await api.returnRepairOut(out.id, { returned_at: date, result: result.trim(), fee: fee === '' ? null : Number(fee) });
      toast.success(kind === 'SEND' ? '已登记发出' : '已登记返回');
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={() => !busy && onClose()} title={`${kind === 'SEND' ? '发出' : '返回'} · ${out.out_no}`}
      footer={<><button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button><button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>确定</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={kind === 'SEND' ? '发出日期' : '返回日期'}><input type="date" className="ew-input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        {kind === 'SEND' ? (
          <>
            <Field label="预计返回日期" required><input type="date" className="ew-input" value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
            <Field label="物流单号" className="sm:col-span-2"><input className="ew-input" value={waybill} onChange={(e) => setWaybill(e.target.value)} /></Field>
          </>
        ) : (
          <>
            <Field label="费用（元）" hint="质保内可不填"><input type="number" min={0} step="0.01" className="ew-input" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
            <Field label="维修结果" required className="sm:col-span-2"><textarea className="ew-input ew-textarea" rows={2} value={result} onChange={(e) => setResult(e.target.value)} /></Field>
          </>
        )}
      </div>
    </Dialog>
  );
};
