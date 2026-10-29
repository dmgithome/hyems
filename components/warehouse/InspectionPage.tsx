import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ClipboardCheck, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { Modal } from '../Modal';
import { ARRIVAL_CHECK_ITEMS } from '../../shared/domain/inventory';
import {
  BinSelect, ConfirmProgress, EmptyRow, FilterChips, PageHeader, Pill, PromptModal, WarehouseSelect,
  errMsg, fmtQty, fmtTime, usePrompt,
} from './common';
import type { InspectionCheckCode, InspectionLine, InspectionResultInput } from '../../types';

// --------------------------------------------
// 到货验收（S5 需求 4）：开关在“仓储设置”；开启后采购入库先进待检区，
// 验收合格移入目标仓库，不合格移入不合格区后退回供应商或让步接收（经确认环节）。
// --------------------------------------------

type Box = 'PENDING' | 'FAIL' | 'ALL';

const CHECK_CODES = ARRIVAL_CHECK_ITEMS.map((c) => c.code) as InspectionCheckCode[];

/** 整机（成品 + 序列号）合格须完成四项开箱检查 */
const needsChecks = (l: InspectionLine) => (l.material_attribute || 'FINISHED') === 'FINISHED' && (l.track_mode || 'SERIAL') === 'SERIAL';

const resultPill = (l: InspectionLine) => {
  if (!l.result) return <Pill tone="info">待检</Pill>;
  if (l.result === 'PASS') return <Pill tone="success">合格</Pill>;
  if (l.result === 'CONCESSION') return <Pill tone="success">让步接收</Pill>;
  if (l.result === 'RETURNED') return <Pill tone="neutral">已退供应商</Pill>;
  if (l.result === 'FAIL') return l.disposal === 'CONCESSION' ? <Pill tone="warning">不合格 · 让步接收确认中</Pill> : <Pill tone="danger">不合格</Pill>;
  return <Pill>{l.result}</Pill>;
};

const itemText = (l: InspectionLine) => (l.serial_number ? l.serial_number : `${fmtQty(l.quantity)}`);

export const InspectionPage: React.FC = () => {
  const [box, setBox] = useState<Box>('PENDING');
  const [lines, setLines] = useState<InspectionLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [inspectDocId, setInspectDocId] = useState<number | null>(null);
  const [concessionLine, setConcessionLine] = useState<InspectionLine | null>(null);
  const [prompt, ask] = usePrompt();
  const version = useStore((s) => s.refreshVersions.warehouse);

  const load = async () => {
    setLoading(true);
    try {
      setLines(await api.getInspections(box));
    } catch (e) {
      toast.error(errMsg(e, '加载验收记录失败'));
      setLines([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, version]);

  useEffect(() => {
    api.getArrivalInspectionSetting().then((r) => setEnabled(r.enabled)).catch(() => setEnabled(null));
  }, [version]);

  // 待检：按到货单分组
  const groups = useMemo(() => {
    const map = new Map<number, InspectionLine[]>();
    for (const l of lines.filter((x) => !x.result)) map.set(l.arrival_doc_id, [...(map.get(l.arrival_doc_id) ?? []), l]);
    return Array.from(map.entries()).map(([docId, list]) => ({
      docId,
      list,
      head: list[0],
      waiting: Math.max(...list.map((l) => l.waiting_days ?? 0)),
    }));
  }, [lines]);

  const inspectGroup = groups.find((g) => g.docId === inspectDocId) ?? null;

  const returnSupplier = (l: InspectionLine) =>
    ask({
      title: `退回供应商 · ${l.model_name} ${itemText(l)}`,
      label: '退回原因',
      placeholder: '如：外观破损，与供应商确认退换',
      confirmText: '确认退回',
      danger: true,
      hint: '退回后生成出库单，并减少采购合同的已入库数量。',
      onSubmit: async (reason) => {
        const r = await api.inspectionReturnSupplier(l.id, reason);
        toast.success(`已退回供应商（${r.doc_no}）`);
        await load();
      },
    });

  const failRow = (l: InspectionLine) => (
    <div className="flex flex-wrap gap-2">
      {l.result === 'FAIL' && !l.disposal && (
        <>
          <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => returnSupplier(l)}>退回供应商</button>
          <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setConcessionLine(l)}>让步接收</button>
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="arrival inspection"
        title="到货验收"
        subtitle="采购到货先进入待检区，开箱检查合格后移入目标仓库才能出库、预留、领用；不合格移入不合格区，可退回供应商或让步接收（经确认环节）。"
        actions={<button type="button" className="ew-btn-outline" onClick={() => void load()}><RefreshCw size={16} />刷新</button>}
      />

      {enabled === false && (
        <div className="ew-banner ew-banner-warning text-sm">“到货需验收”当前为关闭：采购入库直接进入目标仓库，不产生待检记录。如需开启，请到「仓储作业 → 仓储设置」打开开关。</div>
      )}

      <FilterChips<Box>
        value={box}
        onChange={setBox}
        options={[
          { value: 'PENDING', label: '待检' },
          { value: 'FAIL', label: '不合格' },
          { value: 'ALL', label: '全部' },
        ]}
      />

      {box === 'PENDING' && (
        loading ? (
          <div className="ew-card text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
        ) : groups.length === 0 ? (
          <div className="ew-card text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>没有待检的到货</div>
        ) : (
          <div className="space-y-3">
            {groups.map((g) => (
              <div key={g.docId} className="ew-card space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{g.head.arrival_doc_no || `到货单#${g.docId}`}</span>
                      {g.waiting >= 2 ? <Pill tone="danger">已等 {g.waiting} 天</Pill> : <Pill tone="info">已等 {g.waiting} 天</Pill>}
                      <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{g.list.length} 项待检</span>
                    </div>
                    <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                      合同 {g.head.contract_no || '—'} · 供应商 {g.head.supplier_name || '—'} · 合格后放入 {g.head.intended_warehouse_name || '—'} · 到货 {fmtTime(g.head.created_at)}
                    </div>
                  </div>
                  <button type="button" className="ew-btn-primary" onClick={() => setInspectDocId(g.docId)}>
                    <ClipboardCheck size={16} />验收
                  </button>
                </div>
                <table className="ew-table w-full text-sm">
                  <thead>
                    <tr>
                      <th className="text-left">物料</th>
                      <th className="text-left">序列号 / 数量</th>
                      <th className="text-left">管理方式</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.list.map((l) => (
                      <tr key={l.id}>
                        <td>{l.model_name}{l.model_code ? <span className="ml-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>{l.model_code}</span> : null}</td>
                        <td className="font-mono">{itemText(l)}</td>
                        <td className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{l.track_mode === 'QUANTITY' ? '数量' : needsChecks(l) ? '整机（须开箱检查）' : '序列号'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )
      )}

      {box !== 'PENDING' && (
        <div className="ew-card overflow-x-auto p-0">
          <table className="ew-table w-full text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
            <thead>
              <tr>
                <th className="text-left">到货单 / 合同</th>
                <th className="text-left">物料</th>
                <th className="text-left">序列号 / 数量</th>
                <th className="text-left">结论</th>
                <th className="text-left">原因 / 去向</th>
                <th className="text-left">验收时间</th>
                <th className="text-left">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading || lines.length === 0 ? (
                <EmptyRow colSpan={7} loading={loading} text={box === 'FAIL' ? '没有待处理的不合格品' : '暂无验收记录'} />
              ) : (
                lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <div className="font-mono text-xs">{l.arrival_doc_no || `#${l.arrival_doc_id}`}</div>
                      <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{l.contract_no || '—'} · {l.supplier_name || '—'}</div>
                    </td>
                    <td>{l.model_name}</td>
                    <td className="font-mono">{itemText(l)}</td>
                    <td>{resultPill(l)}</td>
                    <td className="min-w-[14rem] max-w-[22rem] text-xs" style={{ color: 'var(--ew-text-secondary)', whiteSpace: 'normal' }}>
                      {l.reason && <div>{l.reason}</div>}
                      {(l.result === 'PASS' || l.result === 'CONCESSION') && l.target_warehouse_name && <div style={{ color: 'var(--ew-text-muted)' }}>放入 {l.target_warehouse_name}</div>}
                      {l.disposal === 'CONCESSION' && l.confirm && <div className="mt-1"><ConfirmProgress flow={l.confirm} title="让步接收确认" compact /></div>}
                    </td>
                    <td className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{fmtTime(l.inspected_at)}</td>
                    <td>{l.result ? failRow(l) : <button type="button" className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setInspectDocId(l.arrival_doc_id)}>验收</button>}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {inspectDocId != null && (
        <InspectDialog
          docId={inspectDocId}
          lines={inspectGroup?.list ?? lines.filter((l) => l.arrival_doc_id === inspectDocId && !l.result)}
          onClose={() => setInspectDocId(null)}
          onDone={() => { setInspectDocId(null); void load(); }}
        />
      )}
      {concessionLine && (
        <ConcessionDialog line={concessionLine} onClose={() => setConcessionLine(null)} onDone={() => { setConcessionLine(null); void load(); }} />
      )}
      <PromptModal state={prompt} onClose={() => ask(null)} />
    </div>
  );
};

// --------------------------------------------
// 验收弹窗：逐台 / 按数量给结论
// --------------------------------------------
interface RowState {
  selected: boolean;
  result: 'PASS' | 'FAIL';
  quantity: string;
  checks: Partial<Record<InspectionCheckCode, boolean>>;
  reason: string;
}

const InspectDialog: React.FC<{ docId: number; lines: InspectionLine[]; onClose: () => void; onDone: () => void }> = ({ docId, lines, onClose, onDone }) => {
  const [rows, setRows] = useState<Record<number, RowState>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, { selected: true, result: 'PASS', quantity: String(l.quantity), checks: {}, reason: '' } as RowState]))
  );
  const [targetId, setTargetId] = useState<number | null>(lines[0]?.intended_warehouse_id ?? null);
  const [binId, setBinId] = useState<number | null>(null);
  const binsOn = useBinManagement();
  const [busy, setBusy] = useState(false);

  const patch = (id: number, p: Partial<RowState>) => setRows((prev) => ({ ...prev, [id]: { ...prev[id], ...p } }));
  const selectedLines = lines.filter((l) => rows[l.id]?.selected);
  const allChecked = () =>
    setRows((prev) => {
      const next = { ...prev };
      for (const l of lines) if (l.track_mode !== 'QUANTITY') next[l.id] = { ...next[l.id], checks: Object.fromEntries(CHECK_CODES.map((c) => [c, true])) };
      return next;
    });
  const setAllResult = (result: 'PASS' | 'FAIL') =>
    setRows((prev) => {
      const next = { ...prev };
      for (const l of lines) if (next[l.id]?.selected) next[l.id] = { ...next[l.id], result };
      return next;
    });

  const submit = async () => {
    if (selectedLines.length === 0) return toast.error('请选择要验收的物料');
    const results: InspectionResultInput[] = [];
    for (const l of selectedLines) {
      const r = rows[l.id];
      const name = l.serial_number || l.model_name;
      if (r.result === 'PASS' && needsChecks(l)) {
        const missing = ARRIVAL_CHECK_ITEMS.filter((c) => !r.checks[c.code as InspectionCheckCode]).map((c) => c.label);
        if (missing.length) return toast.error(`${name}：整机合格须完成开箱检查（${missing.join('、')}）`);
      }
      if (r.result === 'FAIL' && !r.reason.trim()) return toast.error(`${name}：请填写不合格原因`);
      let quantity: number | undefined;
      if (!l.serial_number) {
        quantity = Number(r.quantity);
        if (!(quantity > 0) || quantity > l.quantity) return toast.error(`${name}：验收数量需大于 0 且不超过 ${fmtQty(l.quantity)}`);
      }
      if (r.result === 'PASS' && !targetId) return toast.error('请选择合格品放入的仓库');
      results.push({
        line_id: l.id,
        result: r.result,
        ...(quantity != null ? { quantity } : {}),
        ...(l.serial_number ? { checks: r.checks } : {}),
        ...(r.reason.trim() ? { reason: r.reason.trim() } : {}),
        ...(r.result === 'PASS' ? { target_warehouse_id: targetId!, ...(binsOn && binId ? { target_bin_id: binId } : {}) } : {}),
      });
    }
    setBusy(true);
    try {
      const res = await api.recordInspection(docId, results);
      const pass = results.filter((r) => r.result === 'PASS').length;
      toast.success(`已记录 ${results.length} 项（合格 ${pass}，不合格 ${results.length - pass}）${res.doc_nos?.length ? `，单据 ${res.doc_nos.join('、')}` : ''}`);
      onDone();
    } catch (e) {
      toast.error(errMsg(e, '验收失败'));
    } finally {
      setBusy(false);
    }
  };

  const head = lines[0];
  return (
    <Modal
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title={`验收 · ${head?.arrival_doc_no || `到货单#${docId}`}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy || selectedLines.length === 0}>
            {busy ? '提交中…' : `提交验收（${selectedLines.length} 项）`}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
          合同 {head?.contract_no || '—'} · 供应商 {head?.supplier_name || '—'}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="ew-field">
            <span>合格品放入 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect value={targetId} onChange={(id) => { setTargetId(id); setBinId(null); }} scope="available" />
          </label>
          {binsOn && (
            <label className="ew-field">
              <span>库位（可选）</span>
              <BinSelect warehouseId={targetId} value={binId} onChange={setBinId} />
            </label>
          )}
          <div className="flex items-end gap-2">
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={allChecked}>检查项全部勾选</button>
            <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => setAllResult('PASS')}>全部合格</button>
            <button type="button" className="ew-btn-subtle ew-btn-sm" onClick={() => setAllResult('FAIL')}>全部不合格</button>
          </div>
        </div>
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          整机须完成四项开箱检查才能判合格；数量物料可只验一部分（填写本次验收数量），剩余继续待检。不合格品移入不合格区。
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm [&_th]:whitespace-nowrap">
            <thead>
              <tr>
                <th className="w-8" />
                <th className="text-left">物料 / 序列号</th>
                <th className="text-left">数量</th>
                <th className="text-left">结论</th>
                <th className="text-left">开箱检查</th>
                <th className="text-left">原因 / 备注</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const r = rows[l.id];
                return (
                  <tr key={l.id} style={r.selected ? undefined : { opacity: 0.5 }}>
                    <td><input type="checkbox" checked={r.selected} onChange={(e) => patch(l.id, { selected: e.target.checked })} /></td>
                    <td>
                      <div>{l.model_name}</div>
                      {l.serial_number && <div className="font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>{l.serial_number}</div>}
                    </td>
                    <td>
                      {l.serial_number ? '1' : (
                        <input type="number" min={0} step="any" max={l.quantity} className="ew-input w-24" value={r.quantity} onChange={(e) => patch(l.id, { quantity: e.target.value })} disabled={!r.selected} />
                      )}
                      {!l.serial_number && <div className="text-[11px]" style={{ color: 'var(--ew-text-muted)' }}>共 {fmtQty(l.quantity)}</div>}
                    </td>
                    <td>
                      <select className="ew-input w-24" value={r.result} onChange={(e) => patch(l.id, { result: e.target.value as 'PASS' | 'FAIL' })} disabled={!r.selected}>
                        <option value="PASS">合格</option>
                        <option value="FAIL">不合格</option>
                      </select>
                    </td>
                    <td>
                      {l.track_mode === 'QUANTITY' ? <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>—</span> : (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                          {ARRIVAL_CHECK_ITEMS.map((c) => (
                            <label key={c.code} className="inline-flex items-center gap-1" style={{ color: 'var(--ew-text-secondary)' }}>
                              <input
                                type="checkbox"
                                checked={Boolean(r.checks[c.code as InspectionCheckCode])}
                                onChange={(e) => patch(l.id, { checks: { ...r.checks, [c.code]: e.target.checked } })}
                                disabled={!r.selected}
                              />
                              {c.label}
                            </label>
                          ))}
                          {needsChecks(l) && <span style={{ color: 'var(--ew-text-muted)' }}>（整机必检）</span>}
                        </div>
                      )}
                    </td>
                    <td>
                      <input
                        className="ew-input"
                        value={r.reason}
                        onChange={(e) => patch(l.id, { reason: e.target.value })}
                        placeholder={r.result === 'FAIL' ? '不合格原因（必填）' : '备注（可选）'}
                        disabled={!r.selected}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
};

// --------------------------------------------
// 让步接收：理由 + 合格后放入的仓库，经确认环节同意后转入
// --------------------------------------------
const ConcessionDialog: React.FC<{ line: InspectionLine; onClose: () => void; onDone: () => void }> = ({ line, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [targetId, setTargetId] = useState<number | null>(line.intended_warehouse_id ?? null);
  const [binId, setBinId] = useState<number | null>(null);
  const binsOn = useBinManagement();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!reason.trim()) return toast.error('请填写让步接收理由');
    if (!targetId) return toast.error('请选择接收后放入的仓库');
    setBusy(true);
    try {
      const r = await api.inspectionConcession(line.id, { reason: reason.trim(), target_warehouse_id: targetId, ...(binsOn && binId ? { target_bin_id: binId } : {}) });
      toast.success(r.confirm?.status === 'APPROVED' ? '已让步接收，已移入所选仓库' : '已提交让步接收，等待确认');
      onDone();
    } catch (e) {
      toast.error(errMsg(e, '提交失败'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title={`让步接收 · ${line.model_name} ${itemText(line)}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? '提交中…' : '提交确认'}</button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>不合格原因：{line.reason || '—'}</div>
        <label className="ew-field">
          <span>让步接收理由 <span className="text-[var(--ew-error)]">*</span></span>
          <textarea className="ew-input ew-textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：外包装轻微破损，设备功能正常，客户同意接收" />
        </label>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="ew-field">
            <span>接收后放入 <span className="text-[var(--ew-error)]">*</span></span>
            <WarehouseSelect value={targetId} onChange={(id) => { setTargetId(id); setBinId(null); }} scope="available" />
          </label>
          {binsOn && (
            <label className="ew-field">
              <span>库位（可选）</span>
              <BinSelect warehouseId={targetId} value={binId} onChange={setBinId} />
            </label>
          )}
        </div>
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>提交后按“仓储设置 → 确认环节 → 让步接收”配置的环节确认，同意后自动移入所选仓库。</div>
      </div>
    </Modal>
  );
};
