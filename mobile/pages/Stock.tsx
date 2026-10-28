// 现场出入库：选合同与明细 → 连续扫序列号（实时校验，本机暂存，断网不丢）→ 确认后调用现有入库 / 出库接口
import React, { useEffect, useMemo, useState } from 'react';
import { ScanLine, Trash2 } from 'lucide-react';
import { parseScanText } from '../../shared/domain/deviceCode';
import { clearList, go, http, inWechat, loadList, saveList, useRequestId } from '../lib';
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
  const [warehouses, setWarehouses] = useState<Array<{ id: string; label: string }>>([]);
  const [warehouse, setWarehouse] = useState('');
  const key = `stock:${direction}:${contractType}:${contractId}:${lineId}`;
  const [list, setList] = useState<string[]>(() => loadList(key));
  const [manual, setManual] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { requestId, reset } = useRequestId();

  useEffect(() => {
    http<any>(`/mobile/stock-tasks?direction=${direction}`).then((d) => setContract(d.contracts.find((c: any) => c.contract_id === contractId) ?? null)).catch((e) => toast(e.message));
    if (direction === 'IN') {
      http<any[]>('/enums').then((all) => {
        const items = all.find((e) => e.code === 'WAREHOUSE')?.items ?? [];
        setWarehouses(items);
        setWarehouse((w) => w || items[0]?.label || '主仓库');
      }).catch(() => setWarehouse('主仓库'));
    }
  }, [direction, contractId]);
  const line = useMemo(() => contract?.lines.find((l: any) => l.id === lineId), [contract, lineId]);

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
      const r = await http<any>(`/mobile/stock-check?direction=${direction}&sn=${encodeURIComponent(sn)}${line ? `&product_model_id=${line.product_model_id}` : ''}`);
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
    if (!line || list.length === 0) return;
    if (direction === 'IN' && !warehouse) return toast('请选择仓库');
    setBusy(true);
    try {
      const path = direction === 'IN' ? `/purchase-contracts/${contractId}/inbound` : `/sales-contracts/${contractId}/outbound`;
      await http(path, { method: 'POST', requestId, body: direction === 'IN' ? { contract_line_id: line.id, warehouse, serial_numbers: list } : { contract_line_id: line.id, serial_numbers: list } });
      clearList(key);
      setList([]);
      reset();
      toast(`${direction === 'IN' ? '入库' : '出库'}成功，共 ${list.length} 台`);
      go(`#/stock/${direction}`);
    } catch (e: any) {
      toast(`${e.message}（已扫列表已保留）`);
    } finally {
      setBusy(false);
    }
  };

  if (!contract) return <Page title="扫码"><Empty>加载中…</Empty></Page>;
  if (!line) return <Page title="扫码"><div className="m-banner bad">该明细已完成或不存在</div></Page>;

  return (
    <Page
      title={`${direction === 'IN' ? '入库' : '出库'} · ${contract.contract_no}`}
      actions={<button className="m-btn primary block" disabled={busy || list.length === 0} onClick={() => void confirm()}>{busy ? '提交中…' : `确认${direction === 'IN' ? '入库' : '出库'} ${list.length} 台`}</button>}
    >
      <Card>
        <div className="m-strong">{line.product_name}</div>
        <div className="m-muted">剩余 {line.remaining} 台 · 已扫 {list.length} 台</div>
        {direction === 'IN' && (
          <Field label="仓库">
            <select className="m-input" value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
              {warehouses.length === 0 && <option value={warehouse}>{warehouse}</option>}
              {warehouses.map((w) => <option key={w.id} value={w.label}>{w.label}</option>)}
            </select>
          </Field>
        )}
      </Card>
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
    </Page>
  );
}
