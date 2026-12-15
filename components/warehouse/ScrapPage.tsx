import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Download, ListChecks, Plus, Search, Send, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { Modal } from '../Modal';
import { ConfirmDialog } from '../ConfirmDialog';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from '../SerialInput';
import { DevicePickerDialog } from '../DevicePickerDialog';
import { SCRAP_EDITABLE, SCRAP_REASON_LABELS, SCRAP_STATUS_LABELS, type ScrapReason, type ScrapStatus } from '../../shared/domain/inventory';
import { localDate } from '../../shared/domain/workCalendar';
import type { ScrapInput, ScrapOrder } from '../../types';
import {
  BinSelect, ConfirmProgress, EmptyRow, errMsg, FilterChips, fmtAmount, fmtDate, fmtQty, fmtTime, PageHeader, Pill,
  ProductSelect, PromptModal, statusTone, usePrompt, useProducts, useWarehouses, WarehouseSelect,
} from './common';

// --------------------------------------------
// 报废（S5 需求 8）：申请 → 确认环节（默认运维负责人鉴定 → 部门负责人审批）→ 最后审批通过即自动报废出库 → 补登处置（可选）；
// 确认环节全部关闭时提交即报废出库；审批前可撤回，被退回后修改重提；
// 旧数据（审批通过但未出库）保留“补做报废出库”与撤销；可导出《报废情况说明》附表
// --------------------------------------------

type Filter = 'ALL' | ScrapStatus;

const SOURCE_LABELS: Record<string, string> = { MANUAL: '手工申请', STOCKTAKE: '盘点报损', ASSET_CHECK: '资产核对', RMA: '退货' };
const DISPOSAL_SUGGESTIONS = ['拆解回收', '变卖', '环保处理', '退回厂家', '销毁'];

const qtyTotal = (s: ScrapOrder) => s.lines.reduce((sum, l) => sum + Number(l.quantity), 0);
const editable = (s: ScrapOrder) => (SCRAP_EDITABLE as string[]).includes(s.status);

export const ScrapPage: React.FC = () => {
  const [rows, setRows] = useState<ScrapOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<ScrapOrder | 'NEW' | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const canScrap = useCan('stock.scrap');
  const version = useStore((s) => s.refreshVersions.warehouse);
  const confirmVersion = useStore((s) => s.refreshVersions.confirm);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getScrapOrders()
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载报废单失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version, confirmVersion]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows
      .filter((s) => filter === 'ALL' || s.status === filter)
      .filter((s) => !kw || [s.scrap_no, s.opinion, s.created_by_name, s.source_ref, ...s.lines.map((l) => `${l.model_name} ${l.serial_number ?? ''}`)]
        .some((x) => String(x || '').toLowerCase().includes(kw)));
  }, [rows, filter, q]);

  const options: Array<{ value: Filter; label: string; count?: number }> = [
    { value: 'ALL', label: '全部', count: rows.length },
    ...(Object.keys(SCRAP_STATUS_LABELS) as ScrapStatus[])
      .map((st) => ({ value: st as Filter, label: SCRAP_STATUS_LABELS[st], count: rows.filter((r) => r.status === st).length }))
      .filter((o) => o.count > 0 || ['DRAFT', 'CONFIRMING', 'APPROVED', 'DONE'].includes(o.value)),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="报废管理"
        title="报废"
        subtitle="报废申请经确认环节（在“仓储设置”中配置，可全部关闭）同意后自动报废出库，设备状态改为“已报废”；处置方式与凭证可稍后补登。"
        actions={canScrap && <button type="button" className="ew-btn-primary" onClick={() => setEditing('NEW')}><Plus size={16} />新建报废</button>}
      />

      <div className="ew-card space-y-3 p-4">
        <FilterChips value={filter} onChange={setFilter} options={options} />
        <div className="relative max-w-md">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索单号、序列号、物料、鉴定意见" />
        </div>
      </div>

      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">单号</th>
              <th className="text-left">原因</th>
              <th className="text-left">状态</th>
              <th className="text-right">物料</th>
              <th className="text-right">账面金额</th>
              <th className="text-left">来源</th>
              <th className="text-left">申请人</th>
              <th className="text-left">申请时间</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={8} loading={loading} text="暂无报废单" />
            ) : (
              filtered.map((s) => (
                <tr key={s.id} className="cursor-pointer" onClick={() => setOpenId(s.id)}>
                  <td className="font-mono">{s.scrap_no}</td>
                  <td>{SCRAP_REASON_LABELS[s.reason_code] ?? s.reason_code}</td>
                  <td>
                    <Pill tone={statusTone(s.status)}>{SCRAP_STATUS_LABELS[s.status] ?? s.status}</Pill>
                    {s.status === 'CONFIRMING' && s.confirm?.tasks.some((t) => t.mine) && <span className="ml-1"><Pill tone="info">待我确认</Pill></span>}
                  </td>
                  <td className="text-right font-mono">{s.lines.length} 项 / {fmtQty(qtyTotal(s))}</td>
                  <td className="text-right font-mono">{fmtAmount(s.total_amount)}</td>
                  <td>{SOURCE_LABELS[s.source] ?? s.source}{s.source_ref ? <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}> {s.source_ref}</span> : null}</td>
                  <td>{s.created_by_name}</td>
                  <td className="text-xs">{fmtTime(s.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <ScrapEditModal
          scrap={editing === 'NEW' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(s) => { setEditing(null); setOpenId(s.id); }}
        />
      )}
      {openId != null && !editing && <ScrapDetailModal id={openId} onClose={() => setOpenId(null)} onEdit={(s) => setEditing(s)} />}
    </div>
  );
};

// --------------------------------------------
// 新建 / 修改
// --------------------------------------------

interface QtyRow {
  key: number;
  product_id: number | null;
  warehouse_id: number | null;
  bin_id: number | null;
  quantity: string;
}

const ScrapEditModal: React.FC<{ scrap: ScrapOrder | null; onClose: () => void; onSaved: (s: ScrapOrder) => void }> = ({ scrap, onClose, onSaved }) => {
  const { warehouses } = useWarehouses(false);
  // 未启用库位管理（默认）：数量物料只选所在仓库
  const binsOn = useBinManagement();
  const products = useProducts();
  const [reason, setReason] = useState<ScrapReason>(scrap?.reason_code ?? 'DAMAGED');
  const [opinion, setOpinion] = useState(scrap?.opinion ?? '');
  const [dataCleared, setDataCleared] = useState(Boolean(scrap?.data_cleared));
  // 序列号：扫码枪 / 粘贴 / 从库存中选，实时校验在库、未预留（WP4）
  const [serials, setSerials] = useState<string[]>(() => (scrap?.lines ?? []).filter((l) => l.serial_number).map((l) => String(l.serial_number)));
  const [serialState, setSerialState] = useState<SerialEntryState | null>(null);
  const [picking, setPicking] = useState(false);
  const [qtyRows, setQtyRows] = useState<QtyRow[]>(
    (scrap?.lines ?? []).filter((l) => !l.serial_number).map((l, i) => ({ key: i + 1, product_id: l.product_id, warehouse_id: l.warehouse_id, bin_id: l.bin_id || null, quantity: String(l.quantity) }))
  );
  const [busy, setBusy] = useState(false);

  const updateRow = (key: number, patch: Partial<QtyRow>) => setQtyRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async (andSubmit: boolean) => {
    if (!opinion.trim()) return toast.error('请填写鉴定意见');
    const qtyLines = qtyRows.filter((r) => r.product_id || r.quantity || r.warehouse_id);
    const bad = qtyLines.find((r) => !r.product_id || !r.warehouse_id || !(Number(r.quantity) > 0));
    if (bad) return toast.error('按数量报废的物料请选择物料、所在仓库并填写大于 0 的数量');
    const block = serialEntryBlockMessage(serialState);
    if (block) return toast.error(block);
    const lines: ScrapInput['lines'] = [
      ...serials.map((sn) => ({ serial_number: sn })),
      ...qtyLines.map((r) => ({ product_id: r.product_id!, warehouse_id: r.warehouse_id!, bin_id: binsOn ? r.bin_id : null, quantity: Number(r.quantity) })),
    ];
    if (lines.length === 0) return toast.error('请添加报废物料');
    const data: ScrapInput = { reason_code: reason, opinion: opinion.trim(), data_cleared: dataCleared, lines };
    setBusy(true);
    try {
      let saved: ScrapOrder;
      if (scrap) {
        saved = await api.updateScrapOrder(scrap.id, data);
        if (andSubmit) saved = await api.submitScrapOrder(scrap.id);
      } else {
        saved = await api.createScrapOrder({ ...data, submit: andSubmit });
      }
      toast.success(!andSubmit ? `已保存 ${saved.scrap_no}` : saved.status === 'DONE' ? `报废单 ${saved.scrap_no} 已报废出库` : `报废单 ${saved.scrap_no} 已提交确认，通过后自动报废出库`);
      onSaved(saved);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title={scrap ? `修改报废单 ${scrap.scrap_no}` : '新建报废申请'}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-outline" onClick={() => void submit(false)} disabled={busy}>保存草稿</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit(true)} disabled={busy}><Send size={16} />{scrap && scrap.status !== 'DRAFT' ? '保存并重新提交' : '保存并提交'}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="ew-field">
            <span>报废原因 <span className="text-[var(--ew-error)]">*</span></span>
            <select className="ew-input" value={reason} onChange={(e) => setReason(e.target.value as ScrapReason)}>
              {(Object.keys(SCRAP_REASON_LABELS) as ScrapReason[]).map((k) => <option key={k} value={k}>{SCRAP_REASON_LABELS[k]}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 pt-6 text-sm" style={{ color: 'var(--ew-text-primary)' }}>
            <input type="checkbox" checked={dataCleared} onChange={(e) => setDataCleared(e.target.checked)} />
            含数据部件已清除（硬盘、存储卡等）
          </label>
        </div>
        <label className="ew-field">
          <span>鉴定意见 <span className="text-[var(--ew-error)]">*</span></span>
          <textarea className="ew-input ew-textarea" rows={3} value={opinion} onChange={(e) => setOpinion(e.target.value)} placeholder="如：主板烧毁，厂家确认无法维修" />
        </label>
        <div className="ew-field">
          <span>序列号物料（扫码枪、粘贴或从库存中选；设备须在库、未被预留，所在仓库按设备当前位置自动带出）</span>
          <SerialInput
            value={serials}
            onChange={setSerials}
            onValidityChange={setSerialState}
            context={{ mode: 'stock' }}
            actions={<button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setPicking(true)}><ListChecks size={13} />从库存中选</button>}
          />
        </div>
        {picking && (
          <DevicePickerDialog
            open
            onClose={() => setPicking(false)}
            title="选择报废的设备"
            mode="stock"
            initialSelected={serials}
            onConfirm={(devices) => setSerials(devices.map((d) => d.serial_number))}
          />
        )}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium" style={{ color: 'var(--ew-text-primary)' }}>按数量管理的物料</span>
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setQtyRows((prev) => [...prev, { key: Date.now(), product_id: null, warehouse_id: null, bin_id: null, quantity: '' }])}>
              <Plus size={14} />添加物料
            </button>
          </div>
          {qtyRows.length > 0 && (
            <table className="ew-table w-full text-sm">
              <thead>
                <tr><th className="text-left">物料</th><th className="text-left">所在仓库</th>{binsOn && <th className="text-left">库位</th>}<th className="text-right">数量</th><th /></tr>
              </thead>
              <tbody>
                {qtyRows.map((r) => (
                  <tr key={r.key}>
                    <td><ProductSelect products={products} trackMode="QUANTITY" value={r.product_id} onChange={(id) => updateRow(r.key, { product_id: id })} /></td>
                    <td><WarehouseSelect scope="all" warehouses={warehouses} value={r.warehouse_id} onChange={(id) => updateRow(r.key, { warehouse_id: id, bin_id: null })} /></td>
                    {binsOn && <td><BinSelect warehouseId={r.warehouse_id} value={r.bin_id} onChange={(id) => updateRow(r.key, { bin_id: id })} /></td>}
                    <td className="text-right"><input type="number" min={0} step="any" className="ew-input w-24 text-right" value={r.quantity} onChange={(e) => updateRow(r.key, { quantity: e.target.value })} /></td>
                    <td className="text-right"><button type="button" className="ew-btn-icon-sm" onClick={() => setQtyRows((prev) => prev.filter((x) => x.key !== r.key))} aria-label="删除"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 详情：提交、撤回、撤销、报废出库、处置登记、导出
// --------------------------------------------

const ScrapDetailModal: React.FC<{ id: number; onClose: () => void; onEdit: (s: ScrapOrder) => void }> = ({ id, onClose, onEdit }) => {
  const [s, setS] = useState<ScrapOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [prompt, ask] = usePrompt();
  const [executeOpen, setExecuteOpen] = useState(false);
  const [disposalOpen, setDisposalOpen] = useState(false);
  const [disposal, setDisposal] = useState({ disposal_mode: '', disposal_date: localDate(Date.now()), note: '' });
  const canScrap = useCan('stock.scrap');
  const version = useStore((st) => st.refreshVersions.warehouse);
  const confirmVersion = useStore((st) => st.refreshVersions.confirm);

  useEffect(() => {
    api.getScrapOrder(id).then(setS).catch((e) => { toast.error(errMsg(e, '加载报废单失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version, confirmVersion]);

  if (!s) {
    return (
      <Modal isOpen onClose={onClose} title="报废单" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const run = async (fn: () => Promise<ScrapOrder>, ok: string) => {
    setBusy(true);
    try {
      setS(await fn());
      toast.success(ok);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => ask({
    title: '撤销报废单',
    label: '撤销原因',
    danger: true,
    confirmText: '撤销',
    hint: s.status === 'APPROVED' ? '报废单已审批通过但尚未出库，撤销后设备保持在库。' : undefined,
    onSubmit: async (reason) => { setS(await api.cancelScrapOrder(s.id, reason)); toast.success('已撤销'); },
  });

  const saveDisposal = async () => {
    if (!disposal.disposal_mode.trim()) return toast.error('请填写处置方式');
    await run(() => api.scrapDisposal(s.id, { disposal_mode: disposal.disposal_mode.trim(), disposal_date: disposal.disposal_date || undefined, note: disposal.note.trim() || undefined }), '处置已登记');
    setDisposalOpen(false);
  };

  const download = async () => {
    try {
      await api.downloadScrapExport(s.id);
    } catch (e) {
      toast.error(errMsg(e, '导出失败'));
    }
  };

  const info: Array<[string, React.ReactNode]> = [
    ['状态', <Pill tone={statusTone(s.status)}>{SCRAP_STATUS_LABELS[s.status] ?? s.status}</Pill>],
    ['报废原因', SCRAP_REASON_LABELS[s.reason_code] ?? s.reason_code],
    ['含数据部件已清除', s.data_cleared ? '是' : '否'],
    ['来源', `${SOURCE_LABELS[s.source] ?? s.source}${s.source_ref ? ` ${s.source_ref}` : ''}`],
    ['申请', `${s.created_by_name} · ${fmtTime(s.created_at)}`],
    ['账面金额', fmtAmount(s.total_amount)],
  ];
  if (s.out_doc_no) info.push(['报废出库单', s.out_doc_no]);
  if (s.disposal_mode) info.push(['处置', `${s.disposal_mode} · ${fmtDate(s.disposal_date)}${s.disposal_note ? ` · ${s.disposal_note}` : ''}`]);
  if (s.cancel_reason) info.push(['撤销原因', s.cancel_reason]);

  return (
    <>
      <Modal isOpen onClose={() => !busy && onClose()} title={`报废单 ${s.scrap_no}`} wide>
        <div className="space-y-4">
          <div className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {info.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <span className="w-32 shrink-0" style={{ color: 'var(--ew-text-muted)' }}>{k}</span>
                <span style={{ color: 'var(--ew-text-primary)' }}>{v}</span>
              </div>
            ))}
          </div>
          <div className="text-sm">
            <span style={{ color: 'var(--ew-text-muted)' }}>鉴定意见：</span>
            <span style={{ color: 'var(--ew-text-primary)' }}>{s.opinion}</span>
          </div>

          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">物料</th>
                <th className="text-left">序列号</th>
                <th className="text-right">数量</th>
                <th className="text-left">所在仓库</th>
                <th className="text-right">账面金额</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.model_name}{l.model_code ? <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>（{l.model_code}）</span> : null}</td>
                  <td className="font-mono">{l.serial_number || '—'}</td>
                  <td className="text-right font-mono">{fmtQty(l.quantity)}</td>
                  <td>{l.warehouse_name ?? '—'}</td>
                  <td className="text-right font-mono">{fmtAmount(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <ConfirmProgress flow={s.confirm} />
          {s.status === 'CONFIRMING' && s.confirm?.tasks.some((t) => t.mine) && (
            <div className="ew-hint">你是当前环节的确认人，请到「我的确认」中处理。</div>
          )}

          {disposalOpen && (
            <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <div className="font-semibold text-sm" style={{ color: 'var(--ew-text-primary)' }}>处置登记</div>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="ew-field">
                  <span>处置方式 <span className="text-[var(--ew-error)]">*</span></span>
                  <input className="ew-input" list="scrap-disposal-modes" value={disposal.disposal_mode} onChange={(e) => setDisposal({ ...disposal, disposal_mode: e.target.value })} />
                  <datalist id="scrap-disposal-modes">{DISPOSAL_SUGGESTIONS.map((m) => <option key={m} value={m} />)}</datalist>
                </label>
                <label className="ew-field">
                  <span>处置日期</span>
                  <input type="date" className="ew-input" value={disposal.disposal_date} onChange={(e) => setDisposal({ ...disposal, disposal_date: e.target.value })} />
                </label>
                <label className="ew-field">
                  <span>备注（凭证号、回收单位等）</span>
                  <input className="ew-input" value={disposal.note} onChange={(e) => setDisposal({ ...disposal, note: e.target.value })} />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className="ew-btn-outline" onClick={() => setDisposalOpen(false)} disabled={busy}>取消</button>
                <button type="button" className="ew-btn-primary" onClick={() => void saveDisposal()} disabled={busy}>保存</button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            <button type="button" className="ew-btn-outline" onClick={() => void download()}><Download size={16} />导出附表</button>
            {editable(s) && canScrap && (
              <>
                <button type="button" className="ew-btn-outline" disabled={busy} onClick={cancel}>撤销</button>
                <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => onEdit(s)}>修改</button>
                <button type="button" className="ew-btn-primary" disabled={busy} onClick={() => void run(async () => {
                  const r = await api.submitScrapOrder(s.id);
                  if (r.status === 'DONE') toast.info('确认已通过，已自动报废出库');
                  return r;
                }, '已提交')}><Send size={16} />{s.status === 'DRAFT' ? '提交' : '重新提交'}</button>
              </>
            )}
            {s.status === 'CONFIRMING' && s.confirm?.can_withdraw && (
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => void run(() => api.withdrawScrapOrder(s.id), '已撤回，可修改后重新提交')}>撤回</button>
            )}
            {/* 旧数据：改版前审批通过、尚未出库的报废单（现在审批通过即自动出库） */}
            {s.status === 'APPROVED' && canScrap && (
              <>
                <button type="button" className="ew-btn-outline" disabled={busy} onClick={cancel}>撤销</button>
                <button type="button" className="ew-btn-danger" disabled={busy} onClick={() => setExecuteOpen(true)} title="审批已通过但尚未出库的旧报废单">补做报废出库</button>
              </>
            )}
            {s.status === 'DONE' && canScrap && !disposalOpen && (
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => {
                setDisposal({ disposal_mode: s.disposal_mode ?? '', disposal_date: s.disposal_date ?? localDate(Date.now()), note: s.disposal_note ?? '' });
                setDisposalOpen(true);
              }}>{s.disposal_mode ? '修改处置' : '处置登记'}</button>
            )}
            <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>关闭</button>
          </div>
        </div>
      </Modal>
      <PromptModal state={prompt} onClose={() => ask(null)} />
      <ConfirmDialog
        isOpen={executeOpen}
        onClose={() => setExecuteOpen(false)}
        onConfirm={() => run(() => api.executeScrapOrder(s.id), '已报废出库')}
        title="补做报废出库"
        message={`这是审批已通过但尚未出库的报废单。确认将 ${s.lines.length} 项物料报废出库？序列号设备状态将改为“已报废”，数量物料从所在仓库扣减。`}
        confirmText="报废出库"
        isDestructive
      />
    </>
  );
};
