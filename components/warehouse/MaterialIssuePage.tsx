import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ListChecks, PackageMinus, Plus, Search, Trash2, Undo2 } from 'lucide-react';
import { api } from '../../services/api';
import { useFocusTarget } from '../../store/navFocus';
import { useCan, useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { Modal } from '../Modal';
import { StockReversalModal } from '../finance/StockReversalModal';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from '../SerialInput';
import { DevicePickerDialog } from '../DevicePickerDialog';
import { ISSUE_STATUS_LABELS, OLD_PART_DISPOSAL_LABELS, type OldPartDisposal } from '../../shared/domain/inventory';
import type { MaterialIssue, MaterialIssueCreateInput, ProductModel, RepairTicket } from '../../types';
import {
  BinSelect, EmptyRow, errMsg, FilterChips, fmtQty, fmtTime, PageHeader, Pill, ProductSelect, statusTone, useProducts, useWarehouses, WarehouseSelect,
} from './common';

// --------------------------------------------
// 领用、退料、旧件（S5 需求 7）：维修领用必须关联维修工单，默认工单终端客户的现场备件仓；
// 未使用的可退料；维修换下的旧件交回入维修区；领用可整单或部分冲红
// --------------------------------------------

type Filter = 'ALL' | 'MINE' | 'OLD_PART';

const pendingOldParts = (i: MaterialIssue) => i.lines.filter((l) => l.old_part_disposal !== 'NONE' && !l.old_part_received_at).length;

const purposeText = (i: MaterialIssue) =>
  i.purpose === 'REPAIR' ? `维修领用 ${i.repair_ticket?.ticket_no ?? ''}`.trim() : `其他：${i.purpose_text ?? ''}`;

const linesSummary = (i: MaterialIssue) => {
  const parts = i.lines.slice(0, 2).map((l) => (l.serial_number ? `${l.model_name} ${l.serial_number}` : `${l.model_name} × ${fmtQty(l.quantity)}`));
  return parts.join('；') + (i.lines.length > 2 ? ` 等 ${i.lines.length} 项` : '');
};

export const MaterialIssuePage: React.FC = () => {
  const [rows, setRows] = useState<MaterialIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  useFocusTarget('material-issues', (t) => { if (t.id) setOpenId(t.id); });
  const canIssue = useCan('stock.issue');
  const me = useStore((s) => s.currentUser);
  const version = useStore((s) => s.refreshVersions.warehouse);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getMaterialIssues()
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载领用单失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  const match = (i: MaterialIssue, f: Filter) => (f === 'ALL' ? true : f === 'MINE' ? i.created_by === me?.id : pendingOldParts(i) > 0);
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows
      .filter((i) => match(i, filter))
      .filter((i) => !kw || [i.issue_no, i.repair_ticket?.ticket_no, i.repair_ticket?.device_sn, i.purpose_text, i.warehouse_name, i.created_by_name, ...i.lines.map((l) => `${l.model_name} ${l.serial_number ?? ''} ${l.old_part_sn ?? ''}`)]
        .some((s) => String(s || '').toLowerCase().includes(kw)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, filter, q, me?.id]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="material issue"
        title="领用"
        subtitle="维修领用须关联维修工单，默认从终端客户的现场备件仓领；未用完的可退料，换下的旧件交回后入维修区。手机端维修工单内也可直接领用。"
        actions={canIssue && <button type="button" className="ew-btn-primary" onClick={() => setCreating(true)}><Plus size={16} />新建领用</button>}
      />

      <div className="ew-card space-y-3 p-4">
        <FilterChips<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'ALL', label: '全部', count: rows.length },
            { value: 'MINE', label: '我领用的', count: rows.filter((i) => match(i, 'MINE')).length },
            { value: 'OLD_PART', label: '旧件待交回', count: rows.filter((i) => match(i, 'OLD_PART')).length },
          ]}
        />
        <div className="relative max-w-md">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索单号、工单号、序列号、物料" />
        </div>
      </div>

      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">单号</th>
              <th className="text-left">用途</th>
              <th className="text-left">仓库</th>
              <th className="text-left">物料</th>
              <th className="text-left">状态</th>
              <th className="text-left">旧件</th>
              <th className="text-left">领用人</th>
              <th className="text-left">时间</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="暂无领用单" />
            ) : (
              filtered.map((i) => {
                const pending = pendingOldParts(i);
                return (
                  <tr key={i.id} className="cursor-pointer" onClick={() => setOpenId(i.id)}>
                    <td className="font-mono">{i.issue_no}</td>
                    <td>
                      {purposeText(i)}
                      {i.repair_ticket?.device_sn && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>设备 {i.repair_ticket.device_sn}{i.repair_ticket.terminal_customer_name ? ` · ${i.repair_ticket.terminal_customer_name}` : ''}</div>}
                    </td>
                    <td>{i.warehouse_name ?? '—'}</td>
                    <td className="max-w-[20rem] text-xs">{linesSummary(i)}</td>
                    <td><Pill tone={statusTone(i.status)}>{ISSUE_STATUS_LABELS[i.status] ?? i.status}</Pill></td>
                    <td>{pending > 0 ? <Pill tone="warning">待交回 {pending}</Pill> : <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>—</span>}</td>
                    <td>{i.created_by_name}</td>
                    <td className="text-xs">{fmtTime(i.created_at)}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {creating && <IssueCreateModal onClose={() => setCreating(false)} onCreated={(i) => { setCreating(false); setOpenId(i.id); }} />}
      {openId != null && <IssueDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
};

// --------------------------------------------
// 新建领用
// --------------------------------------------

interface LineRow {
  key: number;
  mode: 'SERIAL' | 'QUANTITY';
  serial_number: string;
  product_id: number | null;
  quantity: string;
  bin_id: number | null;
  old_part_sn: string;
  old_part_disposal: OldPartDisposal;
  /** 序列号录入框的校验状态（WP4） */
  serial_state: SerialEntryState | null;
}

const newLine = (mode: LineRow['mode'], serial = ''): LineRow => ({ key: Date.now() + Math.random(), mode, serial_number: serial, product_id: null, quantity: '', bin_id: null, old_part_sn: '', old_part_disposal: 'NONE', serial_state: null });

/** 维修工单 → 领用；也可从其他页面传入工单（preset） */
export const IssueCreateModal: React.FC<{ onClose: () => void; onCreated: (i: MaterialIssue) => void; presetTicketId?: number | null }> = ({ onClose, onCreated, presetTicketId }) => {
  const { warehouses } = useWarehouses(false);
  // 未启用库位管理（默认）：数量物料只填数量
  const binsOn = useBinManagement();
  const products = useProducts();
  const [purpose, setPurpose] = useState<'REPAIR' | 'OTHER'>('REPAIR');
  const [tickets, setTickets] = useState<RepairTicket[]>([]);
  const [ticketId, setTicketId] = useState<number | null>(presetTicketId ?? null);
  const [purposeText, setPurposeText] = useState('');
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [lines, setLines] = useState<LineRow[]>([newLine('SERIAL')]);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    api.getRepairs()
      .then((list: RepairTicket[]) => setTickets(list.filter((t) => t.status_id !== 'COMPLETED')))
      .catch(() => setTickets([]));
  }, []);

  // 默认仓库：维修工单终端客户的现场备件仓，没有则总仓
  useEffect(() => {
    if (purpose === 'REPAIR' && !ticketId) return;
    let cancelled = false;
    api.getDefaultIssueWarehouse(purpose === 'REPAIR' ? ticketId : null)
      .then((w) => { if (!cancelled && w?.counts_available) setWarehouseId(w.id); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [purpose, ticketId]);

  const update = (key: number, patch: Partial<LineRow>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async () => {
    if (purpose === 'REPAIR' && !ticketId) return toast.error('维修领用请选择维修工单');
    if (purpose === 'OTHER' && !purposeText.trim()) return toast.error('请填写用途');
    if (!warehouseId) return toast.error('请选择领用仓库');
    for (const l of lines) {
      const block = l.mode === 'SERIAL' ? serialEntryBlockMessage(l.serial_state) : null;
      if (block) return toast.error(block);
    }
    const filled = lines.filter((l) => (l.mode === 'SERIAL' ? l.serial_number.trim() : l.product_id || l.quantity));
    if (filled.length === 0) return toast.error('请添加领用物料');
    const payload: MaterialIssueCreateInput['lines'] = [];
    for (const l of filled) {
      if (l.mode === 'QUANTITY' && (!l.product_id || !(Number(l.quantity) > 0))) return toast.error('按数量领用的物料请选择物料并填写大于 0 的数量');
      const old = purpose === 'REPAIR' ? { old_part_sn: l.old_part_sn.trim() || undefined, old_part_disposal: l.old_part_disposal } : {};
      payload.push(l.mode === 'SERIAL'
        ? { serial_number: l.serial_number.trim(), ...old }
        : { product_id: l.product_id!, quantity: Number(l.quantity), bin_id: binsOn ? l.bin_id : null, ...old });
    }
    setBusy(true);
    try {
      const issue = await api.createMaterialIssue({
        purpose, warehouse_id: warehouseId, repair_ticket_id: purpose === 'REPAIR' ? ticketId : null,
        purpose_text: purpose === 'OTHER' ? purposeText.trim() : undefined, lines: payload,
      });
      toast.success(`已领用 ${issue.issue_no}`);
      onCreated(issue);
    } catch (e) {
      toast.error(errMsg(e, '领用失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title="新建领用"
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}><PackageMinus size={16} />{busy ? '提交中…' : '确认领用'}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="ew-field">
            <span>用途 <span className="text-[var(--ew-error)]">*</span></span>
            <select className="ew-input" value={purpose} onChange={(e) => setPurpose(e.target.value as 'REPAIR' | 'OTHER')} disabled={presetTicketId != null}>
              <option value="REPAIR">维修领用</option>
              <option value="OTHER">其他领用</option>
            </select>
          </label>
          {purpose === 'REPAIR' ? (
            <label className="ew-field">
              <span>维修工单 <span className="text-[var(--ew-error)]">*</span></span>
              <select className="ew-input" value={ticketId ?? ''} onChange={(e) => setTicketId(e.target.value ? Number(e.target.value) : null)} disabled={presetTicketId != null}>
                <option value="">请选择未完成的维修工单</option>
                {tickets.map((t) => (
                  <option key={t.id} value={t.id}>{t.ticket_no} · {t.device_sn ?? ''}{t.terminal_customer_name ? ` · ${t.terminal_customer_name}` : ''}</option>
                ))}
              </select>
            </label>
          ) : (
            <label className="ew-field">
              <span>用途说明 <span className="text-[var(--ew-error)]">*</span></span>
              <input className="ew-input" value={purposeText} onChange={(e) => setPurposeText(e.target.value)} placeholder="如：样机调试、展会" />
            </label>
          )}
          <label className="ew-field">
            <span>领用仓库 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect scope="available" warehouses={warehouses} value={warehouseId} onChange={(id) => { setWarehouseId(id); setLines((prev) => prev.map((l) => ({ ...l, bin_id: null }))); }} />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>领用物料</span>
            <div className="flex gap-2">
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => (warehouseId ? setPicking(true) : toast.error('请先选择领用仓库'))}><ListChecks size={14} />从库存中选</button>
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setLines((prev) => [...prev, newLine('SERIAL')])}><Plus size={14} />序列号物料</button>
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setLines((prev) => [...prev, newLine('QUANTITY')])}><Plus size={14} />数量物料</button>
            </div>
          </div>
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">物料 / 序列号</th>
                <th className="text-left">{binsOn ? '库位 / 数量' : '数量'}</th>
                {purpose === 'REPAIR' && <th className="text-left">换下旧件序列号</th>}
                {purpose === 'REPAIR' && <th className="text-left">旧件去向</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.key}>
                  {l.mode === 'SERIAL' ? (
                    <>
                      <td className="min-w-[16rem]">
                        <SerialInput
                          single
                          value={l.serial_number ? [l.serial_number] : []}
                          onChange={(sns) => update(l.key, { serial_number: sns[0] ?? '' })}
                          onValidityChange={(v) => update(l.key, { serial_state: v })}
                          context={{ mode: 'out', warehouse_id: warehouseId }}
                          placeholder="扫码或输入序列号"
                        />
                      </td>
                      <td className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>按序列号，1 件</td>
                    </>
                  ) : (
                    <>
                      <td><ProductSelect products={products as ProductModel[]} trackMode="QUANTITY" value={l.product_id} onChange={(id) => update(l.key, { product_id: id })} /></td>
                      <td>
                        <div className="flex gap-2">
                          {binsOn && <BinSelect warehouseId={warehouseId} value={l.bin_id} onChange={(id) => update(l.key, { bin_id: id })} className="ew-input w-32" />}
                          <input type="number" min={0} step="any" className="ew-input w-24 text-right" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} placeholder="数量" />
                        </div>
                      </td>
                    </>
                  )}
                  {purpose === 'REPAIR' && (
                    <td><input className="ew-input font-mono" value={l.old_part_sn} onChange={(e) => update(l.key, { old_part_sn: e.target.value })} placeholder="如有" /></td>
                  )}
                  {purpose === 'REPAIR' && (
                    <td>
                      <select className="ew-input" value={l.old_part_disposal} onChange={(e) => update(l.key, { old_part_disposal: e.target.value as OldPartDisposal })}>
                        {(Object.keys(OLD_PART_DISPOSAL_LABELS) as OldPartDisposal[]).map((k) => <option key={k} value={k}>{OLD_PART_DISPOSAL_LABELS[k]}</option>)}
                      </select>
                    </td>
                  )}
                  <td className="text-right">
                    <button type="button" className="ew-btn-icon-sm" onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))} aria-label="删除"><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {purpose === 'REPAIR' && <div className="ew-hint">登记了旧件去向（返修 / 报废 / 退供应商）的，领用后需交回旧件，入维修区。</div>}
          {picking && warehouseId && (
            <DevicePickerDialog
              open
              onClose={() => setPicking(false)}
              title="从领用仓库选设备"
              mode="out"
              warehouseId={warehouseId}
              lockWarehouse
              excludeSerials={lines.map((l) => l.serial_number).filter(Boolean)}
              onConfirm={(devices) => setLines((prev) => {
                const have = new Set(prev.map((l) => l.serial_number).filter(Boolean));
                const kept = prev.filter((l) => l.mode === 'QUANTITY' || l.serial_number || l.old_part_sn || (l.serial_state?.total ?? 0) > 0);
                return [...kept, ...devices.filter((d) => !have.has(d.serial_number)).map((d) => newLine('SERIAL', d.serial_number))];
              })}
            />
          )}
        </div>
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 领用详情：退料、旧件交回、冲红
// --------------------------------------------

const IssueDetailModal: React.FC<{ id: number; onClose: () => void }> = ({ id, onClose }) => {
  const [issue, setIssue] = useState<MaterialIssue | null>(null);
  const [mode, setMode] = useState<'VIEW' | 'RETURN' | 'OLD'>('VIEW');
  /** 勾选的明细与填写的值（退料：数量；旧件交回：旧件序列号） */
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [values, setValues] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState<number | null>(null);
  const canIssue = useCan('stock.issue');
  const canOldPart = useCan(['stock.issue', 'warehouse.manage']);
  const canReverse = useCan('stock.reverse');
  const version = useStore((s) => s.refreshVersions.warehouse);

  useEffect(() => {
    api.getMaterialIssue(id).then(setIssue).catch((e) => { toast.error(errMsg(e, '加载领用单失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version]);

  if (!issue) {
    return (
      <Modal isOpen onClose={onClose} title="领用单" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const returnable = issue.lines.filter((l) => Number(l.quantity) - Number(l.returned_quantity) > 0);
  const oldPending = issue.lines.filter((l) => l.old_part_disposal !== 'NONE' && !l.old_part_received_at);
  const active = issue.status !== 'REVERSED';

  const begin = (m: 'RETURN' | 'OLD') => {
    setMode(m);
    if (m === 'OLD') {
      setChecked(new Set(oldPending.map((l) => l.id)));
      setValues(Object.fromEntries(oldPending.map((l) => [l.id, l.old_part_sn ?? ''])));
    } else {
      setChecked(new Set());
      setValues(Object.fromEntries(returnable.map((l) => [l.id, String(Number(l.quantity) - Number(l.returned_quantity))])));
    }
  };
  const toggle = (lineId: number, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(lineId);
      else next.delete(lineId);
      return next;
    });

  const submitReturn = async () => {
    const lines = returnable
      .filter((l) => checked.has(l.id))
      .map((l) => ({ id: l.id, quantity: l.serial_number ? 1 : Number(values[l.id] || 0) }))
      .filter((x) => x.quantity > 0);
    if (lines.length === 0) return toast.error('请勾选退料的物料并填写数量');
    for (const x of lines) {
      const l = issue.lines.find((y) => y.id === x.id)!;
      const max = Number(l.quantity) - Number(l.returned_quantity);
      if (x.quantity > max) return toast.error(`${l.serial_number || l.model_name}最多还能退 ${fmtQty(max)}`);
    }
    setBusy(true);
    try {
      setIssue(await api.returnMaterialIssue(issue.id, lines));
      setMode('VIEW');
      toast.success('已退料，退回原仓库');
    } catch (e) {
      toast.error(errMsg(e, '退料失败'));
    } finally {
      setBusy(false);
    }
  };

  const submitOldParts = async () => {
    const chosen = oldPending.filter((l) => checked.has(l.id));
    const lines: Array<{ id: number; old_part_sn?: string }> = [];
    for (const l of chosen) {
      const sn = String(values[l.id] ?? '').trim();
      if (l.track_mode === 'SERIAL' && !sn) return toast.error(`${l.model_name}：请填写旧件序列号`);
      lines.push({ id: l.id, old_part_sn: sn || undefined });
    }
    if (lines.length === 0) return toast.error('请选择交回的旧件');
    setBusy(true);
    try {
      setIssue(await api.returnOldParts(issue.id, lines));
      setMode('VIEW');
      toast.success('旧件已交回，入维修区');
    } catch (e) {
      toast.error(errMsg(e, '交回失败'));
    } finally {
      setBusy(false);
    }
  };

  const info: Array<[string, React.ReactNode]> = [
    ['状态', <Pill tone={statusTone(issue.status)}>{ISSUE_STATUS_LABELS[issue.status] ?? issue.status}</Pill>],
    ['用途', purposeText(issue)],
    ['仓库', issue.warehouse_name ?? '—'],
    ['领用人', `${issue.created_by_name} · ${fmtTime(issue.created_at)}`],
  ];
  if (issue.repair_ticket) info.push(['维修设备', `${issue.repair_ticket.device_sn ?? '—'}${issue.repair_ticket.terminal_customer_name ? ` · ${issue.repair_ticket.terminal_customer_name}` : ''}`]);
  if (issue.out_doc) info.push(['领用出库单', `${issue.out_doc.doc_no}${issue.out_doc.reversed ? '（有冲红）' : ''}`]);

  return (
    <>
      <Modal isOpen onClose={() => !busy && onClose()} title={`领用单 ${issue.issue_no}`} wide>
        <div className="space-y-4">
          <div className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {info.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <span className="w-24 shrink-0" style={{ color: 'var(--ew-text-muted)' }}>{k}</span>
                <span style={{ color: 'var(--ew-text-primary)' }}>{v}</span>
              </div>
            ))}
          </div>

          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                {mode !== 'VIEW' && <th className="w-10" />}
                <th className="text-left">物料</th>
                <th className="text-left">序列号</th>
                <th className="text-right">领用</th>
                <th className="text-right">已退</th>
                <th className="text-left">旧件</th>
                <th className="text-left">旧件去向</th>
                <th className="text-left">旧件交回</th>
                {mode === 'RETURN' && <th className="text-right">本次退料</th>}
                {mode === 'OLD' && <th className="text-left">旧件序列号</th>}
              </tr>
            </thead>
            <tbody>
              {issue.lines.map((l) => {
                const remaining = Number(l.quantity) - Number(l.returned_quantity);
                const canPickReturn = mode === 'RETURN' && remaining > 0;
                const canPickOld = mode === 'OLD' && l.old_part_disposal !== 'NONE' && !l.old_part_received_at;
                const isChecked = checked.has(l.id);
                return (
                  <tr key={l.id}>
                    {mode !== 'VIEW' && (
                      <td>
                        {(canPickReturn || canPickOld) && (
                          <input type="checkbox" checked={isChecked} onChange={(e) => toggle(l.id, e.target.checked)} />
                        )}
                      </td>
                    )}
                    <td>{l.model_name}</td>
                    <td className="font-mono">{l.serial_number || '—'}</td>
                    <td className="text-right font-mono">{fmtQty(l.quantity)}</td>
                    <td className="text-right font-mono">{fmtQty(l.returned_quantity)}</td>
                    <td className="font-mono text-xs">{l.old_part_sn || '—'}</td>
                    <td>{OLD_PART_DISPOSAL_LABELS[l.old_part_disposal] ?? l.old_part_disposal}</td>
                    <td className="text-xs">
                      {l.old_part_disposal === 'NONE' ? '—' : l.old_part_received_at ? `已交回 ${fmtTime(l.old_part_received_at)}` : <Pill tone="warning">待交回</Pill>}
                    </td>
                    {mode === 'RETURN' && (
                      <td className="text-right">
                        {canPickReturn && isChecked && (l.serial_number ? '1' : (
                          <input type="number" min={0} max={remaining} step="any" className="ew-input w-24 text-right" value={values[l.id] ?? ''} onChange={(e) => setValues((prev) => ({ ...prev, [l.id]: e.target.value }))} />
                        ))}
                      </td>
                    )}
                    {mode === 'OLD' && (
                      <td>
                        {canPickOld && (
                          <input className="ew-input font-mono" value={values[l.id] ?? ''} onChange={(e) => setValues((prev) => ({ ...prev, [l.id]: e.target.value }))} placeholder={l.track_mode === 'SERIAL' ? '必填' : '无序列号可不填'} />
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {mode === 'VIEW' && active && canReverse && issue.lines.some((l) => Number(l.returned_quantity) > 0) && (
            <div className="ew-hint" style={{ color: 'var(--ew-error)' }}>本单已有退料：冲红时数量只填尚未退回的部分，已退料的不要重复冲红。</div>
          )}
          {mode === 'RETURN' && <div className="ew-hint">退料：领用后未使用的物料退回原仓库（{issue.warehouse_name}）。</div>}
          {mode === 'OLD' && <div className="ew-hint">旧件交回后入“维修区”，后续按去向返修、报废或退供应商。</div>}

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {mode === 'VIEW' ? (
              <>
                {active && canReverse && issue.out_doc && (
                  <button type="button" className="ew-btn-outline" onClick={() => setReversing(issue.out_doc!.id)}><Undo2 size={16} />冲红</button>
                )}
                {active && canOldPart && oldPending.length > 0 && <button type="button" className="ew-btn-outline" onClick={() => begin('OLD')}>旧件交回</button>}
                {active && canIssue && returnable.length > 0 && <button type="button" className="ew-btn-outline" onClick={() => begin('RETURN')}>退料</button>}
                <button type="button" className="ew-btn-outline" onClick={onClose}>关闭</button>
              </>
            ) : (
              <>
                <button type="button" className="ew-btn-outline" onClick={() => setMode('VIEW')} disabled={busy}>取消</button>
                <button type="button" className="ew-btn-primary" onClick={() => void (mode === 'RETURN' ? submitReturn() : submitOldParts())} disabled={busy}>
                  {busy ? '提交中…' : mode === 'RETURN' ? '确认退料' : '确认交回'}
                </button>
              </>
            )}
          </div>
        </div>
      </Modal>
      <StockReversalModal docId={reversing} onClose={() => setReversing(null)} onDone={() => api.getMaterialIssue(id).then(setIssue).catch(() => undefined)} />
    </>
  );
};
