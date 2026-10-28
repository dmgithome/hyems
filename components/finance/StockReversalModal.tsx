import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Modal } from '../Modal';
import { api } from '../../services/api';
import type { StockReverseCheck } from '../../types';

// --------------------------------------------
// 入库 / 出库冲红（S3）：货没发出、扫错、录错时撤回单据影响；客户收到后退回请走退货
// --------------------------------------------

export const REVERSIBLE_DOC_TYPES = ['PURCHASE_IN', 'SALES_OUT'];

export const DOC_TYPE_LABELS: Record<string, string> = {
  PURCHASE_IN: '采购入库',
  SALES_OUT: '销售出库',
  PURCHASE_IN_REVERSAL: '入库冲红',
  SALES_OUT_REVERSAL: '出库冲红',
};

interface Props {
  docId: number | null;
  onClose: () => void;
  onDone?: () => void;
}

export const StockReversalModal: React.FC<Props> = ({ docId, onClose, onDone }) => {
  const [check, setCheck] = useState<StockReverseCheck | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setCheck(null);
    setReason('');
    if (!docId) return;
    api.getStockReverseCheck(docId)
      .then((data) => {
        setCheck(data);
        setSelected(new Set(data.items.filter((i) => i.eligible).map((i) => i.serial_number)));
      })
      .catch((err) => {
        toast.error(err?.message || '加载单据失败');
        onClose();
      });
  }, [docId]);

  const isIn = check?.direction === 'IN';
  const toggle = (sn: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sn)) next.delete(sn);
      else next.add(sn);
      return next;
    });

  const submit = async () => {
    if (!docId || selected.size === 0) return toast.error('请选择要冲红的序列号');
    if (!reason.trim()) return toast.error('请填写冲红原因');
    setSubmitting(true);
    try {
      const res = await api.reverseStockDocument(docId, { serial_numbers: Array.from(selected), reason: reason.trim() });
      toast.success(`已生成冲红单 ${res.reversal_doc_no}（${res.count} 台）`);
      onDone?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || '冲红失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={docId != null} onClose={() => !submitting && onClose()} title={check ? `${isIn ? '入库' : '出库'}冲红 · ${check.document.doc_no}` : '冲红'} wide>
      {!check ? (
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <div className="space-y-4">
          <div className="ew-banner ew-banner-warning">
            {isIn
              ? '入库冲红用于扫错、录错或货未实际到达：撤回库存与已入库数量，设备档案标记为“已冲红”，之后可用同一序列号重新入库。'
              : '出库冲红用于货未实际发出、扫错：设备回到在库，已出库数量回退。客户已收到货的请走退货流程。'}
          </div>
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
          <label className="ew-field">
            <span>冲红原因 <span className="text-[var(--ew-error)]">*</span></span>
            <textarea className="ew-input ew-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：扫错序列号、货物未实际到达" disabled={submitting} />
          </label>
          <div className="flex items-center justify-between">
            <span className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>已选 {selected.size} 台</span>
            <div className="flex gap-3">
              <button type="button" className="ew-btn-outline" onClick={onClose} disabled={submitting}>取消</button>
              <button type="button" className="ew-btn-danger" onClick={() => void submit()} disabled={submitting || selected.size === 0 || !check.can_reverse}>
                {submitting ? '提交中…' : '确认冲红'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
