// 到货验收：待检清单按到货单分组；扫序列号直接打开该台；逐台或按数量给结论——
// 合格：整机须勾完 4 项开箱检查，选放入的仓库（默认入库时的目标仓库；启用库位管理时可选库位）；不合格：写原因、拍照，移入不合格区。
// 数量物料可只验一部分（拆分，其余仍待检）；同一到货单可“本单全部合格”。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { ARRIVAL_CHECK_ITEMS } from '../../shared/domain/inventory';
import { http, loadBins, shortTime, shouldRenewRequestId, uploadAttachment, useRequestId } from '../lib';
import { Card, Empty, Field, Item, Page, PhotoPicker, Sheet, VoiceTextarea, useApp } from '../ui';
import { ScanInput } from './Scan';

const fmt = (n: number) => String(Math.round(Number(n) * 1000) / 1000);
/** 整机（成品 + 序列号管理）合格须完成开箱检查 */
const isFinished = (l: any) => (l.material_attribute || 'FINISHED') === 'FINISHED' && l.track_mode === 'SERIAL';

export function InspectionPage() {
  const { toast } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [sheet, setSheet] = useState<any[] | null>(null);
  const [hint, setHint] = useState<{ tone: string; text: string } | null>(null);

  const load = async () => {
    try {
      setRows(await http<any[]>('/inspections?status=PENDING'));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    void load();
    http<any[]>('/warehouses').then((list) => setWarehouses(list.filter((w) => w.counts_available))).catch(() => undefined);
  }, []);

  const groups = useMemo(() => {
    const map = new Map<number, { doc_id: number; doc_no: string; contract_no: string; supplier_name: string; lines: any[] }>();
    for (const r of rows ?? []) {
      const g = map.get(r.arrival_doc_id) ?? { doc_id: r.arrival_doc_id, doc_no: r.arrival_doc_no ?? `到货单#${r.arrival_doc_id}`, contract_no: r.contract_no ?? '', supplier_name: r.supplier_name ?? '', lines: [] };
      g.lines.push(r);
      map.set(r.arrival_doc_id, g);
    }
    return [...map.values()];
  }, [rows]);

  const onCode = (text: string) => {
    const parsed = parseScanText(text);
    const sn = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim().toUpperCase();
    const row = (rows ?? []).find((r) => String(r.serial_number ?? '').toUpperCase() === sn);
    if (!row) {
      navigator.vibrate?.([80, 60, 80]);
      return setHint({ tone: 'bad', text: `${sn} 不在待验收清单中` });
    }
    setHint(null);
    setSheet([row]);
  };

  return (
    <Page title="到货验收">
      {error && <div className="m-banner bad">{error}</div>}
      {rows && rows.length > 0 && <ScanInput onCode={onCode} label="扫序列号开箱验收" placeholder="序列号" />}
      {hint && <div className={`m-banner m-hint ${hint.tone}`} role="status">{hint.text}</div>}
      {!rows && !error ? <Empty>加载中…</Empty> : rows?.length === 0 ? <Empty>没有待验收的到货</Empty> : groups.map((g) => (
        <Card key={g.doc_id} title={<>{g.doc_no}<span className="m-muted" style={{ fontWeight: 400 }}>{g.supplier_name}</span></>} count={`${g.lines.length} 项`}>
          {g.contract_no && <div className="m-muted">采购合同 {g.contract_no}</div>}
          <div className="m-list">
            {g.lines.map((l) => (
              <Item
                key={l.id}
                onClick={() => setSheet([l])}
                title={l.serial_number ? <span className="m-mono">{l.serial_number}</span> : `${l.model_name} × ${fmt(l.quantity)}`}
                sub={`${l.serial_number ? `${l.model_name} · ` : ''}到货 ${shortTime(l.created_at)} · 拟放 ${l.intended_warehouse_name ?? '—'}`}
                right={<span className={`m-pill ${l.waiting_days >= 2 ? 'bad' : ''}`}>{l.waiting_days ? `等 ${l.waiting_days} 天` : '今天'}</span>}
              />
            ))}
          </div>
          {g.lines.length > 1 && <button className="m-btn block" style={{ marginTop: 8 }} onClick={() => setSheet(g.lines)}>本单全部合格（{g.lines.length} 项）</button>}
        </Card>
      ))}
      <InspectSheet lines={sheet} warehouses={warehouses} onClose={() => setSheet(null)} onDone={async (msg) => { toast(msg); setSheet(null); await load(); }} />
    </Page>
  );
}

function InspectSheet({ lines, warehouses, onClose, onDone }: { lines: any[] | null; warehouses: any[]; onClose: () => void; onDone: (msg: string) => Promise<void> }) {
  const { toast } = useApp();
  const single = lines?.length === 1 ? lines[0] : null;
  const needChecks = (lines ?? []).some(isFinished);
  const [result, setResult] = useState<'PASS' | 'FAIL'>('PASS');
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [warehouseId, setWarehouseId] = useState(0);
  const [bins, setBins] = useState<any[]>([]);
  const [binId, setBinId] = useState(0);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef(new Map<File, number>());
  const { requestId, reset } = useRequestId();

  const defaultWarehouse = () => {
    const intended = lines?.[0]?.intended_warehouse_id;
    return warehouses.some((w) => w.id === intended) ? intended : warehouses[0]?.id ?? 0;
  };
  useEffect(() => {
    if (!lines) return;
    setResult('PASS');
    setChecks({});
    setWarehouseId(defaultWarehouse());
    setBinId(0);
    setQuantity(single && !single.serial_number ? fmt(single.quantity) : '');
    setReason('');
    setPhotos([]);
    uploaded.current = new Map();
    reset();
  }, [lines]);
  // 仓库清单晚于弹层到达时补上默认仓库（不清空已勾的检查项）
  useEffect(() => {
    if (lines && !warehouseId) setWarehouseId(defaultWarehouse());
  }, [warehouses]);

  useEffect(() => {
    if (!warehouseId) return setBins([]);
    // 未启用库位管理时没有库位可选
    loadBins(warehouseId).then(setBins).catch(() => setBins([]));
  }, [warehouseId]);

  if (!lines) return null;
  const allChecked = ARRIVAL_CHECK_ITEMS.every((c) => checks[c.code]);

  const submit = async () => {
    if (result === 'PASS') {
      if (needChecks && !allChecked) return toast(`整机合格须完成开箱检查：${ARRIVAL_CHECK_ITEMS.filter((c) => !checks[c.code]).map((c) => c.label).join('、')}`);
      if (!warehouseId) return toast('请选择合格后放入的仓库');
    } else if (!reason.trim()) return toast('请填写不合格原因');
    if (single && !single.serial_number) {
      const q = Number(quantity);
      if (!(q > 0 && q <= Number(single.quantity))) return toast(`验收数量需在 1～${fmt(single.quantity)} 之间`);
    }
    setBusy(true);
    try {
      let photoIds: number[] | undefined;
      if (result === 'FAIL' && single && photos.length) {
        for (const f of photos) {
          if (!uploaded.current.has(f)) uploaded.current.set(f, (await uploadAttachment('INSPECTION', single.id, 'SITE_PHOTO', f)).id);
        }
        photoIds = photos.map((f) => uploaded.current.get(f)!).filter(Boolean);
      }
      const anyChecked = Object.values(checks).some(Boolean);
      const results = lines.map((l) => ({
        line_id: l.id,
        result,
        quantity: single && !l.serial_number ? Number(quantity) : undefined,
        checks: needChecks || anyChecked ? checks : undefined,
        reason: result === 'FAIL' ? reason.trim() : undefined,
        target_warehouse_id: result === 'PASS' ? warehouseId : undefined,
        target_bin_id: result === 'PASS' && bins.length && binId ? binId : undefined,
        photo_attachment_ids: photoIds,
      }));
      await http(`/inspections/${lines[0].arrival_doc_id}/results`, { method: 'POST', requestId, body: { results } });
      await onDone(result === 'PASS' ? `已验收合格 ${lines.length > 1 ? `${lines.length} 项` : ''}` : '已记为不合格，移入不合格区');
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={single ? '开箱验收' : `本单全部合格（${lines.length} 项）`} onClose={onClose}>
      {single ? (
        <div>
          <div className="m-strong">{single.serial_number ? <span className="m-mono">{single.serial_number}</span> : single.model_name}</div>
          <div className="m-muted">{single.serial_number ? `${single.model_name} · ` : `到货 ${fmt(single.quantity)} · `}{single.arrival_doc_no} · {single.supplier_name ?? ''}</div>
        </div>
      ) : (
        <div className="m-muted">{lines.map((l) => l.serial_number ?? `${l.model_name}×${fmt(l.quantity)}`).join('、')}</div>
      )}

      {single && (
        <div className="m-actions">
          <button type="button" className={`m-btn ${result === 'PASS' ? 'primary' : ''}`} onClick={() => setResult('PASS')}>合格</button>
          <button type="button" className={`m-btn ${result === 'FAIL' ? 'danger' : ''}`} onClick={() => setResult('FAIL')}>不合格</button>
        </div>
      )}

      {single && !single.serial_number && (
        <Field label={`本次验收数量（共 ${fmt(single.quantity)}，少填则其余继续待检）`}>
          <input className="m-input" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </Field>
      )}

      {result === 'PASS' ? (
        <>
          <Field label={needChecks ? '开箱检查（整机须全部勾选）' : '开箱检查（可选）'}>
            <div className="m-stack" style={{ gap: 0 }}>
              {ARRIVAL_CHECK_ITEMS.map((c) => (
                <label key={c.code} className="m-check">
                  <input type="checkbox" checked={Boolean(checks[c.code])} onChange={(e) => setChecks({ ...checks, [c.code]: e.target.checked })} />{c.label}
                </label>
              ))}
              {!allChecked && <button type="button" className="m-btn sm" onClick={() => setChecks(Object.fromEntries(ARRIVAL_CHECK_ITEMS.map((c) => [c.code, true])))}>全部检查通过</button>}
            </div>
          </Field>
          <div className={bins.length > 0 ? 'm-grid2' : undefined}>
            <Field label="放入仓库">
              <select className="m-input" value={warehouseId} onChange={(e) => { setWarehouseId(Number(e.target.value)); setBinId(0); }}>
                {warehouses.length === 0 && <option value={0}>加载中…</option>}
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </Field>
            {bins.length > 0 && (
              <Field label="库位（可选）">
                <select className="m-input" value={binId} onChange={(e) => setBinId(Number(e.target.value))}>
                  <option value={0}>不指定</option>
                  {bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
                </select>
              </Field>
            )}
          </div>
        </>
      ) : (
        <>
          <Field label="不合格原因（必填）"><VoiceTextarea rows={2} value={reason} onChange={setReason} placeholder="如：外壳磕碰、缺电源线" /></Field>
          <Field label="照片"><PhotoPicker files={photos} onChange={setPhotos} max={4} /></Field>
          <div className="m-muted m-small">不合格品移入不合格区，之后可在电脑端选择退回供应商或让步接收。</div>
        </>
      )}

      <button className={`m-btn block ${result === 'PASS' ? 'primary' : 'danger'}`} disabled={busy} onClick={() => void submit()}>
        {busy ? '提交中…' : result === 'PASS' ? '确认合格' : '确认不合格'}
      </button>
    </Sheet>
  );
}
