import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ListChecks, Lock, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { Modal } from '../Modal';
import { SerialInput, serialEntryBlockMessage, type SerialEntryState } from '../SerialInput';
import { DevicePickerDialog } from '../DevicePickerDialog';
import { TRACK_MODE_LABELS } from '../../shared/domain/inventory';
import { EmptyRow, FilterChips, Pill, PromptModal, WarehouseSelect, errMsg, fmtQty, fmtTime, usePrompt } from './common';
import type { ReservationLine, ReservationsView, StockReservation } from '../../types';

// --------------------------------------------
// 销售合同库存预留（S5 需求 5）：合同审核通过后锁定库存，其他合同不能出库；
// 序列号物料可指定设备或按入库先后自动选，数量物料按仓库填数量；释放须填原因。
// --------------------------------------------

const RES_STATUS: Record<StockReservation['status'], { label: string; tone: 'success' | 'neutral' | 'info' }> = {
  ACTIVE: { label: '有效', tone: 'info' },
  CONSUMED: { label: '已出库', tone: 'success' },
  RELEASED: { label: '已释放', tone: 'neutral' },
};

export const ReservationPanel: React.FC<{ contractId: number; auditStatus?: string | null }> = ({ contractId, auditStatus }) => {
  const [view, setView] = useState<ReservationsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [box, setBox] = useState<'ACTIVE' | 'ALL'>('ACTIVE');
  const [reserveLine, setReserveLine] = useState<ReservationLine | null>(null);
  const [prompt, ask] = usePrompt();

  const load = async () => {
    setLoading(true);
    try {
      setView(await api.getReservations(contractId));
    } catch (e) {
      toast.error(errMsg(e, '加载预留失败'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);

  const approved = (view?.contract.audit_status ?? auditStatus) === 'APPROVED';
  const lineName = useMemo(() => new Map<number, string>((view?.lines ?? []).map((l) => [l.id, l.product_name])), [view]);
  const reservations = (view?.reservations ?? []).filter((r) => box === 'ALL' || r.status === 'ACTIVE');

  const release = (r: StockReservation) =>
    ask({
      title: `释放预留 · ${r.serial_number || `${lineName.get(r.contract_line_id) ?? ''} × ${fmtQty(r.quantity)}`}`,
      label: '释放原因',
      placeholder: '如：客户改型号、改由其他仓库发货',
      confirmText: '确认释放',
      danger: true,
      onSubmit: async (reason) => {
        setView(await api.releaseReservation(r.id, reason));
        toast.success('已释放预留');
      },
    });

  return (
    <div className="space-y-4">
      <div className="ew-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}><Lock size={16} />明细预留情况</h4>
          <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => void load()}><RefreshCw size={14} />刷新</button>
        </div>
        {!approved && <div className="ew-banner ew-banner-warning text-xs">合同审核通过后才能预留库存。</div>}
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">产品</th>
                <th className="text-right">合同数量</th>
                <th className="text-right">已出库</th>
                <th className="text-right">已预留</th>
                <th className="text-right">待预留</th>
                <th className="text-right">可用库存</th>
                <th className="text-right">采购在途</th>
                <th className="text-left">提示</th>
                <th className="text-left">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading || !view || view.lines.length === 0 ? (
                <EmptyRow colSpan={9} loading={loading} text="合同暂无明细" />
              ) : (
                view.lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.product_name}
                      <span className="ml-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{TRACK_MODE_LABELS[l.track_mode] ?? l.track_mode}</span>
                    </td>
                    <td className="text-right font-mono">{fmtQty(l.quantity)}</td>
                    <td className="text-right font-mono">{fmtQty(l.shipped)}</td>
                    <td className="text-right font-mono">{fmtQty(l.reserved)}</td>
                    <td className="text-right font-mono" style={{ color: l.need > 0 ? 'var(--ew-tertiary)' : 'var(--ew-text-muted)' }}>{fmtQty(l.need)}</td>
                    <td className="text-right font-mono">{fmtQty(l.available)}</td>
                    <td className="text-right font-mono">{fmtQty(l.purchase_on_way)}</td>
                    <td className="text-xs" style={{ color: l.shortage ? 'var(--ew-error)' : 'var(--ew-text-muted)' }}>{l.shortage ?? (l.need === 0 ? '已全部预留或出库' : '')}</td>
                    <td>
                      {approved && l.need > 0 && (
                        <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setReserveLine(l)} disabled={l.available <= 0} title={l.available <= 0 ? '没有可用库存' : undefined}>
                          预留
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ew-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>预留记录</h4>
          <FilterChips<'ACTIVE' | 'ALL'>
            value={box}
            onChange={setBox}
            options={[
              { value: 'ACTIVE', label: '有效', count: (view?.reservations ?? []).filter((r) => r.status === 'ACTIVE').length },
              { value: 'ALL', label: '全部', count: view?.reservations.length ?? 0 },
            ]}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">产品</th>
                <th className="text-left">序列号 / 数量</th>
                <th className="text-left">仓库</th>
                <th className="text-left">状态</th>
                <th className="text-left">预留时间</th>
                <th className="text-left">说明</th>
                <th className="text-left">操作</th>
              </tr>
            </thead>
            <tbody>
              {reservations.length === 0 ? (
                <EmptyRow colSpan={7} loading={loading} text={box === 'ACTIVE' ? '没有有效预留' : '暂无预留记录'} />
              ) : (
                reservations.map((r) => (
                  <tr key={r.id}>
                    <td>{lineName.get(r.contract_line_id) ?? `明细#${r.contract_line_id}`}</td>
                    <td className="font-mono">{r.serial_number || fmtQty(r.quantity)}</td>
                    <td>{r.warehouse_name || '—'}</td>
                    <td><Pill tone={RES_STATUS[r.status]?.tone ?? 'neutral'}>{RES_STATUS[r.status]?.label ?? r.status}</Pill></td>
                    <td className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{fmtTime(r.created_at)}</td>
                    <td className="text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
                      {r.status === 'RELEASED' && `${fmtTime(r.closed_at)} 释放${r.release_reason ? `：${r.release_reason}` : ''}`}
                      {r.status === 'CONSUMED' && `${fmtTime(r.closed_at)} 出库${r.consumed_doc_no ? `（${r.consumed_doc_no}）` : ''}`}
                    </td>
                    <td>
                      {approved && r.status === 'ACTIVE' && (
                        <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => release(r)}>释放</button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {reserveLine && (
        <ReserveDialog
          contractId={contractId}
          line={reserveLine}
          onClose={() => setReserveLine(null)}
          onDone={(v) => { setView(v); setReserveLine(null); }}
        />
      )}
      <PromptModal state={prompt} onClose={() => ask(null)} />
    </div>
  );
};

const ReserveDialog: React.FC<{ contractId: number; line: ReservationLine; onClose: () => void; onDone: (v: ReservationsView) => void }> = ({ contractId, line, onClose, onDone }) => {
  const serial = line.track_mode !== 'QUANTITY';
  const stocked = line.warehouses.filter((w) => w.counts_available && w.available > 0);
  const [warehouseId, setWarehouseId] = useState<number | null>(serial ? null : stocked[0]?.warehouse_id ?? null);
  // 指定序列号：扫码枪 / 粘贴 / 从库存中选，实时校验可用、型号一致、未被预留（WP4）
  const [serials, setSerials] = useState<string[]>([]);
  const [serialState, setSerialState] = useState<SerialEntryState | null>(null);
  const [picking, setPicking] = useState(false);
  const current = stocked.find((w) => w.warehouse_id === warehouseId);
  const maxQty = Math.max(0, Math.min(line.need, warehouseId ? current?.available ?? 0 : line.available));
  const [quantity, setQuantity] = useState(String(Math.min(line.need, serial ? line.available : stocked[0]?.available ?? 0)));
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!serial && !warehouseId) return toast.error('请选择预留的仓库');
    const block = serial ? serialEntryBlockMessage(serialState) : null;
    if (block) return toast.error(block);
    const qty = Number(quantity);
    if (serials.length === 0 && !(qty > 0)) return toast.error('请填写预留数量');
    setBusy(true);
    try {
      const v = await api.createReservation(contractId, {
        line_id: line.id,
        ...(warehouseId ? { warehouse_id: warehouseId } : {}),
        ...(serial && serials.length ? { serial_numbers: serials } : { quantity: qty }),
      });
      toast.success('已预留');
      onDone(v);
    } catch (e) {
      toast.error(errMsg(e, '预留失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title={`预留库存 · ${line.product_name}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '确认预留'}</button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          待预留 {fmtQty(line.need)} · 可用 {fmtQty(line.available)}{line.purchase_on_way > 0 ? ` · 采购在途 ${fmtQty(line.purchase_on_way)}` : ''}
        </div>
        {line.shortage && <div className="ew-banner ew-banner-warning text-xs">{line.shortage}</div>}
        <label className="ew-field">
          <span>仓库{serial ? '（可选，不选则在全部可用仓库中选）' : ''}{!serial && <span className="text-[var(--ew-error)]"> *</span>}</span>
          {stocked.length > 0 ? (
            <select className="ew-input" value={warehouseId ?? ''} onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : null)}>
              {serial && <option value="">不限仓库</option>}
              {!serial && <option value="">请选择仓库</option>}
              {stocked.map((w) => (
                <option key={w.warehouse_id} value={w.warehouse_id}>{w.warehouse_name}（可用 {fmtQty(w.available)}）</option>
              ))}
            </select>
          ) : (
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} scope="available" placeholder={serial ? '不限仓库' : '请选择仓库'} />
          )}
        </label>
        {serial && (
          <div className="ew-field">
            <span>指定序列号（可选；不填则系统按入库先后自动选）</span>
            <SerialInput
              value={serials}
              onChange={setSerials}
              onValidityChange={setSerialState}
              context={{ mode: 'out', product_id: line.product_model_id, product_name: line.product_name, warehouse_id: warehouseId }}
              max={line.need}
              listHeight={160}
              actions={<button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setPicking(true)}><ListChecks size={13} />从库存中选</button>}
            />
            {serials.length > 0 && <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>已选 {serials.length} 台，按所选序列号预留</span>}
          </div>
        )}
        {picking && (
          <DevicePickerDialog
            open
            onClose={() => setPicking(false)}
            title={`选择预留的设备 · ${line.product_name}`}
            mode="out"
            productId={line.product_model_id}
            productName={line.product_name}
            lockProduct
            warehouseId={warehouseId}
            max={line.need}
            initialSelected={serials}
            onConfirm={(devices) => setSerials(devices.map((d) => d.serial_number))}
          />
        )}
        {(!serial || serials.length === 0) && (
          <label className="ew-field">
            <span>预留数量 <span className="text-[var(--ew-error)]">*</span></span>
            <input type="number" min={0} step="any" className="ew-input" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>最多 {fmtQty(maxQty)}{serial ? '，按入库先后自动选设备' : ''}</span>
          </label>
        )}
      </div>
    </Modal>
  );
};
