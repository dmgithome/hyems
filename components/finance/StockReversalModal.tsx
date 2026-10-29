import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Modal } from '../Modal';
import { api } from '../../services/api';
import type { StockReverseCheck } from '../../types';
import { movementTypeLabel } from '../../shared/domain/inventory';

// --------------------------------------------
// 入库 / 出库冲红（S3）：货没发出、扫错、录错时撤回单据影响；客户收到后退回请走退货
// S5：领用、盘盈 / 盘亏、位置调整单与数量物料的出入库按通用冲红（序列号可勾选，数量行可部分冲红）
// --------------------------------------------

export const REVERSIBLE_DOC_TYPES = ['PURCHASE_IN', 'SALES_OUT', 'ISSUE_OUT', 'STOCKTAKE_GAIN', 'STOCKTAKE_LOSS', 'LOCATION_ADJUST', 'BIN_MOVE', 'RETURN_IN'];

export const DOC_TYPE_LABELS: Record<string, string> = {
  PURCHASE_IN: '采购入库',
  SALES_OUT: '销售出库',
  PURCHASE_IN_REVERSAL: '入库冲红',
  SALES_OUT_REVERSAL: '出库冲红',
  ISSUE_OUT: '领用',
  STOCKTAKE_GAIN: '盘盈',
  STOCKTAKE_LOSS: '盘亏',
  LOCATION_ADJUST: '位置调整',
  BIN_MOVE: '移库',
  // 退货收货（进待检区）：收错时冲红，退货单回到待收货
  RETURN_IN: '退货收货',
};

/** 单据类型中文名；*_REVERSAL 统一显示为“xx冲红” */
export const docTypeLabel = (code?: string | null) => {
  if (!code) return '—';
  if (DOC_TYPE_LABELS[code]) return DOC_TYPE_LABELS[code];
  if (code.endsWith('_REVERSAL')) {
    const base = code.slice(0, -'_REVERSAL'.length);
    return `${DOC_TYPE_LABELS[base] ?? ''}冲红`;
  }
  // 其余按库存流水类型（如期初入库、期初在用）
  return movementTypeLabel(code);
};

interface Props {
  docId: number | null;
  onClose: () => void;
  onDone?: () => void;
}

export const StockReversalModal: React.FC<Props> = ({ docId, onClose, onDone }) => {
  const [check, setCheck] = useState<StockReverseCheck | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setCheck(null);
    setReason('');
    setQuantities({});
    if (!docId) return;
    api.getStockReverseCheck(docId)
      .then((data) => {
        setCheck(data);
        setSelected(new Set(data.items.filter((i) => i.eligible).map((i) => i.serial_number)));
        // 数量行默认冲红剩余全部
        setQuantities(Object.fromEntries((data.quantity_lines ?? []).map((q) => [q.line_id, String(q.remaining)])));
      })
      .catch((err) => {
        toast.error(err?.message || '加载单据失败');
        onClose();
      });
  }, [docId]);

  const generic = Boolean(check?.generic);
  const businessType = check?.document.business_type ?? '';
  const isIn = check?.direction === 'IN';
  const qtyLines = check?.quantity_lines ?? [];
  const qtyPicked = qtyLines
    .map((q) => ({ line_id: q.line_id, qty: Number(quantities[q.line_id] || 0), remaining: q.remaining, name: q.product_name }))
    .filter((q) => q.qty > 0);
  const toggle = (sn: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sn)) next.delete(sn);
      else next.add(sn);
      return next;
    });

  const submit = async () => {
    if (!docId) return;
    if (selected.size === 0 && qtyPicked.length === 0) return toast.error(qtyLines.length ? '请选择要冲红的序列号或填写冲红数量' : '请选择要冲红的序列号');
    const over = qtyPicked.find((q) => q.qty > q.remaining);
    if (over) return toast.error(`${over.name}最多还能冲红 ${over.remaining}`);
    if (!reason.trim()) return toast.error('请填写冲红原因');
    setSubmitting(true);
    try {
      const payload: { serial_numbers?: string[]; quantities?: Record<number, number>; reason: string } = { reason: reason.trim() };
      if (selected.size > 0) payload.serial_numbers = Array.from(selected);
      if (qtyPicked.length > 0) payload.quantities = Object.fromEntries(qtyPicked.map((q) => [q.line_id, q.qty]));
      const res = await api.reverseStockDocument(docId, payload);
      toast.success(`已生成冲红单 ${res.reversal_doc_no}${res.count ? `（${res.count}）` : ''}`);
      onDone?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || '冲红失败');
    } finally {
      setSubmitting(false);
    }
  };

  const banner = !check
    ? ''
    : generic && !['PURCHASE_IN', 'SALES_OUT'].includes(businessType)
      ? `${docTypeLabel(businessType)}单冲红：按原单据的记录把设备位置、状态与数量恢复到原单据之前${businessType === 'ISSUE_OUT' ? '，冲红部分视为已退料' : ''}。之后已有其他单据变动的设备不能冲红。`
      : isIn
        ? '入库冲红用于扫错、录错或货未实际到达：撤回库存与已入库数量，设备档案标记为“已冲红”，之后可用同一序列号重新入库。'
        : '出库冲红用于货未实际发出、扫错：设备回到在库，已出库数量回退。客户已收到货的请走退货流程。';

  const title = check ? `${generic ? `${docTypeLabel(businessType)}冲红` : `${isIn ? '入库' : '出库'}冲红`} · ${check.document.doc_no}` : '冲红';

  return (
    <Modal isOpen={docId != null} onClose={() => !submitting && onClose()} title={title} wide>
      {!check ? (
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <div className="space-y-4">
          <div className="ew-banner ew-banner-warning">{banner}</div>
          {check.items.length > 0 && (
            <div className="max-h-72 overflow-y-auto">
              <table className="ew-table w-full text-sm">
                <thead>
                  <tr>
                    <th className="w-10" />
                    <th className="text-left">序列号</th>
                    <th className="text-left">型号</th>
                    <th className="text-left">设备现状</th>
                    <th className="text-left">说明</th>
                  </tr>
                </thead>
                <tbody>
                  {check.items.map((item) => (
                    <tr key={item.serial_number}>
                      <td>
                        <input type="checkbox" disabled={!item.eligible || submitting} checked={selected.has(item.serial_number)} onChange={() => toggle(item.serial_number)} />
                      </td>
                      <td className="font-mono">{item.serial_number}</td>
                      <td>{item.product_name}</td>
                      <td>{item.reversed_at ? '已冲红' : item.device_status}</td>
                      <td className="text-xs" style={{ color: item.eligible ? 'var(--ew-text-muted)' : 'var(--ew-error)' }}>
                        {item.eligible ? '可冲红' : item.reversed_at ? `已于 ${item.reversed_at.slice(0, 10)} 冲红` : item.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {qtyLines.length > 0 && (
            <table className="ew-table w-full text-sm">
              <thead>
                <tr>
                  <th className="text-left">物料（按数量）</th>
                  <th className="text-right">原单数量</th>
                  <th className="text-right">还可冲红</th>
                  <th className="text-right">本次冲红</th>
                </tr>
              </thead>
              <tbody>
                {qtyLines.map((q) => (
                  <tr key={q.line_id}>
                    <td>{q.product_name}</td>
                    <td className="text-right font-mono">{q.quantity}</td>
                    <td className="text-right font-mono">{q.remaining}</td>
                    <td className="text-right">
                      {q.remaining > 0 ? (
                        <input
                          type="number"
                          min={0}
                          max={q.remaining}
                          step="any"
                          className="ew-input w-28 text-right"
                          value={quantities[q.line_id] ?? ''}
                          onChange={(e) => setQuantities((prev) => ({ ...prev, [q.line_id]: e.target.value }))}
                          disabled={submitting}
                        />
                      ) : (
                        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>已全部冲红</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <label className="ew-field">
            <span>冲红原因 <span className="text-[var(--ew-error)]">*</span></span>
            <textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：扫错序列号、货物未实际到达、调整有误" disabled={submitting} />
          </label>
          <div className="flex items-center justify-between">
            <span className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
              {check.items.length > 0 && `已选 ${selected.size} 台`}
              {check.items.length > 0 && qtyPicked.length > 0 && '，'}
              {qtyPicked.length > 0 && `数量 ${qtyPicked.length} 行`}
            </span>
            <div className="flex gap-3">
              <button type="button" className="ew-btn-outline" onClick={onClose} disabled={submitting}>取消</button>
              <button type="button" className="ew-btn-danger" onClick={() => void submit()} disabled={submitting || (selected.size === 0 && qtyPicked.length === 0) || !check.can_reverse}>
                {submitting ? '提交中…' : '确认冲红'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
