// 现场出入库：选合同与明细 → 连续扫序列号（实时校验，本机暂存，断网不丢）或填数量（数量物料）→ 确认后调用现有入库 / 出库接口
// 入库（及数量物料出库）按 id 选真实仓库与库位（WP4）；库位只在启用库位管理时出现（loadBins 未启用时为空）
import React, { useEffect, useMemo, useState } from 'react';
import { ScanLine, Trash2 } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { clearList, go, http, inWechat, loadBins, loadInboundWarehouses, loadJson, loadList, loadProducts, saveJson, saveList, shouldRenewRequestId, useRequestId, type BinLite, type ProductLite, type WarehouseLite } from '../lib';
import { Card, Empty, Field, Item, Page, useApp } from '../ui';
import { CameraScanner, wechatScan } from './Scan';

export function StockListPage({ direction }: { direction: 'IN' | 'OUT' }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    http<any>(`/mobile/stock-tasks?direction=${direction}`).then(setData).catch((e) => setError(e.message));
  }, [direction]);
  return (
    <Page title={direction === 'IN' ? '扫码入库' : '扫码出库'}>
      <div className="m-tabs">
        <button className={`m-tab ${direction === 'IN' ? 'on' : ''}`} onClick={() => go('#/stock/IN')}>待入库</button>
        <button className={`m-tab ${direction === 'OUT' ? 'on' : ''}`} onClick={() => go('#/stock/OUT')}>待出库</button>
      </div>
      {error && <div className="m-banner bad">{error}</div>}
      {!data && !error ? <Empty>加载中…</Empty> : data?.contracts.length === 0 ? <Empty>没有待{direction === 'IN' ? '入库' : '出库'}的合同</Empty> : data?.contracts.map((c: any) => (
        <Card key={c.contract_id} title={<>{c.contract_no}<span className="m-muted" style={{ fontWeight: 400 }}>{c.partner_name}</span></>}>
          {c.terminal_customer_name && <div className="m-muted">{c.terminal_customer_name}{c.delivery_deadline ? ` · 交货期 ${c.delivery_deadline}` : ''}</div>}
          {c.lines.map((l: any) => (
            <Item key={l.id} href={`#/stock/${direction}/${c.contract_type}/${c.contract_id}?line=${l.id}`} title={l.product_name} sub={`计划 ${l.quantity} · 已${direction === 'IN' ? '入库' : '出库'} ${l.done} · 剩余 ${l.remaining}`} />
          ))}
        </Card>
      ))}
    </Page>
  );
}

export function StockScanPage({ direction, contractType, contractId }: { direction: 'IN' | 'OUT'; contractType: string; contractId: number }) {
  const { toast } = useApp();
  const lineId = Number(new URLSearchParams(window.location.hash.split('?')[1] || '').get('line'));
  const [contract, setContract] = useState<any>(null);
  const [products, setProducts] = useState<ProductLite[] | null>(null);
  // WP4：仓库按 id 选真实仓库（不再按旧枚举名称、对不上时也不会静默进主仓）
  const [warehouses, setWarehouses] = useState<WarehouseLite[] | null>(null);
  const [warehouseId, setWarehouseId] = useState<number | null>(() => loadJson<number | null>('stock:last-warehouse', null));
  const [bins, setBins] = useState<BinLite[]>([]);
  const [binId, setBinId] = useState<number | null>(null);
  const key = `stock:${direction}:${contractType}:${contractId}:${lineId}`;
  const [list, setList] = useState<string[]>(() => loadList(key));
  const [quantity, setQuantity] = useState('');
  const [manual, setManual] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    http<any>(`/mobile/stock-tasks?direction=${direction}`).then((d) => setContract(d.contracts.find((c: any) => c.contract_id === contractId) ?? null)).catch((e) => toast(e.message));
    loadProducts().then(setProducts).catch(() => setProducts([]));
  }, [direction, contractId]);
  const line = useMemo(() => contract?.lines.find((l: any) => l.id === lineId), [contract, lineId]);
  const product = useMemo(() => (line ? (products ?? []).find((p) => p.id === line.product_model_id) ?? null : null), [products, line]);
  const byQuantity = product?.track_mode === 'QUANTITY';
  const unit = byQuantity ? product?.unit || '' : '台';
  // 入库都要选仓库；数量物料出库也要选从哪个仓库出（序列号出库按设备所在位置）
  const needWarehouse = direction === 'IN' || byQuantity;

  useEffect(() => {
    if (!needWarehouse || warehouses) return;
    loadInboundWarehouses()
      .then((list) => {
        setWarehouses(list);
        setWarehouseId((cur) => (cur && list.some((w) => w.id === cur) ? cur : (list.find((w) => w.code === 'WH-001') ?? list.find((w) => w.type === 'HQ') ?? list[0])?.id ?? null));
      })
      .catch((e) => { setWarehouses([]); toast(`加载仓库失败：${e.message}`); });
  }, [needWarehouse, warehouses]);

  useEffect(() => {
    setBinId(null);
    if (!warehouseId) return setBins([]);
    loadBins(warehouseId).then(setBins).catch(() => setBins([]));
  }, [warehouseId]);

  const update = (next: string[]) => {
    setList(next);
    saveList(key, next);
  };

  const add = async (text: string) => {
    const parsed = parseScanText(text);
    const sn = (parsed.kind === 'DEVICE_CODE' ? parsed.sn : parsed.value).trim();
    if (!sn) return;
    if (list.includes(sn)) return setMessage({ ok: false, text: `${sn} 已在列表中` });
    if (line && list.length >= line.remaining) return setMessage({ ok: false, text: `已达剩余数量 ${line.remaining} 台` });
    try {
      const r = await http<any>(`/mobile/stock-check?direction=${direction}&sn=${encodeURIComponent(sn)}${line ? `&product_model_id=${line.product_model_id}` : ''}${direction === 'OUT' ? `&contract_id=${contractId}` : ''}`);
      if (!r.ok) return setMessage({ ok: false, text: r.message });
      update([...list, sn]);
      setMessage({ ok: true, text: `已加入 ${sn}${r.reused ? '（沿用冲红前的设备档案）' : ''}` });
    } catch (e: any) {
      // 断网：先暂存，确认时由服务端校验
      if (e.status === 0) {
        update([...list, sn]);
        setMessage({ ok: true, text: `网络不通，${sn} 已暂存在本机，联网后确认时校验` });
      } else setMessage({ ok: false, text: e.message });
    }
  };

  const confirm = async () => {
    if (!line) return;
    if (needWarehouse && !warehouseId) return toast('请选择仓库');
    const qty = Number(quantity);
    if (byQuantity) {
      if (!(qty > 0)) return toast('请填写数量');
      if (qty > line.remaining) return toast(`超过剩余数量 ${line.remaining}`);
    } else if (list.length === 0) return;
    setBusy(true);
    try {
      const path = direction === 'IN' ? `/purchase-contracts/${contractId}/inbound` : `/sales-contracts/${contractId}/outbound`;
      const place = needWarehouse ? { warehouse_id: warehouseId, ...(binId ? { bin_id: binId } : {}) } : {};
      const body = byQuantity ? { contract_line_id: line.id, ...place, quantity: qty } : { contract_line_id: line.id, ...place, serial_numbers: list };
      const r = await http<any>(path, { method: 'POST', requestId, body });
      if (warehouseId && direction === 'IN') saveJson('stock:last-warehouse', warehouseId);
      clearList(key);
      setList([]);
      setQuantity('');
      reset();
      toast(`${direction === 'IN' ? '入库' : '出库'}成功，共 ${byQuantity ? `${qty}${unit}` : `${list.length} 台`}${r?.inspection ? '，已进入待检区' : ''}`);
      go(`#/stock/${direction}`);
    } catch (e: any) {
      if (shouldRenewRequestId(e)) reset();
      toast(`${e.message}${byQuantity ? '' : '（已扫列表已保留）'}`);
    } finally {
      setBusy(false);
    }
  };

  // 物料清单加载完才知道按序列号还是按数量（避免先打开摄像头）
  if (!contract || products === null) return <Page title="扫码"><Empty>加载中…</Empty></Page>;
  if (!line) return <Page title="扫码"><div className="m-banner bad">该明细已完成或不存在</div></Page>;

  const count = byQuantity ? Number(quantity) || 0 : list.length;
  return (
    <Page
      title={`${direction === 'IN' ? '入库' : '出库'} · ${contract.contract_no}`}
      actions={<button className="m-btn primary block" disabled={busy || count <= 0} onClick={() => void confirm()}>{busy ? '提交中…' : `确认${direction === 'IN' ? '入库' : '出库'} ${byQuantity ? `${count}${unit}` : `${count} 台`}`}</button>}
    >
      <Card>
        <div className="m-strong">{line.product_name}</div>
        <div className="m-muted">剩余 {line.remaining} {unit}{byQuantity ? ' · 按数量管理' : ` · 已扫 ${list.length} 台`}</div>
        {needWarehouse && (
          <>
            <Field label={direction === 'IN' ? '入库仓库' : '出库仓库'}>
              <select className="m-input" value={warehouseId ?? ''} onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">{warehouses === null ? '加载中…' : warehouses.length === 0 ? '没有可用的仓库' : '请选择仓库'}</option>
                {(warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </Field>
            {bins.length > 0 && (
              <Field label="库位（可选）">
                <select className="m-input" value={binId ?? ''} onChange={(e) => setBinId(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">不分库位</option>
                  {bins.map((b) => <option key={b.id} value={b.id}>{b.code}{b.remark ? ` · ${b.remark}` : ''}</option>)}
                </select>
              </Field>
            )}
          </>
        )}
        {byQuantity && (
          <Field label={`${direction === 'IN' ? '入库' : '出库'}数量${unit ? `（${unit}）` : ''}`}>
            <div className="m-row">
              <input className="m-input m-grow" type="number" inputMode="decimal" min={0} step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder={`最多 ${line.remaining}`} />
              <button className="m-btn" onClick={() => setQuantity(String(line.remaining))}>全部剩余</button>
            </div>
          </Field>
        )}
      </Card>
      {!byQuantity && (
        <>
          {inWechat() ? (
            <button className="m-btn block" onClick={() => void wechatScan().then((t) => t && add(t))}><ScanLine size={18} />扫一个</button>
          ) : (
            <CameraScanner onCode={(t) => void add(t)} paused={busy} />
          )}
          <form className="m-row" onSubmit={(e) => { e.preventDefault(); void add(manual); setManual(''); }}>
            <input className="m-input m-grow" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="手动输入或扫码枪录入序列号" autoCapitalize="characters" />
            <button className="m-btn">添加</button>
          </form>
          {message && <div className={`m-banner ${message.ok ? 'ok' : 'bad'}`}>{message.text}</div>}
          <Card title="已扫序列号" count={list.length}>
            {list.length === 0 ? <Empty>还没有扫码</Empty> : (
              <div className="m-list m-scan-list">
                {list.map((sn) => (
                  <div className="m-item" key={sn}>
                    <span className="m-mono m-grow">{sn}</span>
                    <button className="m-icon-btn" aria-label="移除" onClick={() => update(list.filter((x) => x !== sn))}><Trash2 size={16} /></button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
