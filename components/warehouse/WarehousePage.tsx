import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import QRCode from 'qrcode';
import { Pencil, Plus, Printer, Warehouse as WarehouseIcon } from 'lucide-react';
import { api } from '../../services/api';
import { useCan, useStore } from '../../store/useStore';
import { useBinManagement } from '../../hooks/useBinManagement';
import { useZoneManagement } from '../../hooks/useZoneManagement';
import { Modal } from '../Modal';
import { ConfirmDialog } from '../ConfirmDialog';
import { openLabelWindow } from '../deviceLabels';
import { BIN_MANAGEMENT_OFF_TEXT, filterVisibleWarehouses, WAREHOUSE_TYPE_LABELS, ZONE_MANAGEMENT_OFF_TEXT } from '../../shared/domain/inventory';
import { AUTO_CODE_PLACEHOLDER } from '../../shared/domain/codeRules';
import type { BinLabels, TerminalCustomer, UserSummary, Warehouse, WarehouseDetail, WarehouseInput, WarehouseType } from '../../types';
import { EmptyRow, PageHeader, Pill, UserMultiPicker, errMsg, fmtQty } from './common';

// --------------------------------------------
// 仓库与库位（S5 需求 1）：仓库是主数据；现场备件仓关联终端客户；待检、不合格、维修、在途由系统预置
// 停用前须清空库存、完成调拨与盘点；库位可选，可打印库位码（手机盘点扫码切换库位）
// 库位管理默认不启用：不显示库位列与库位维护，只提示可在仓储设置中开启
// --------------------------------------------

const CREATABLE_TYPES: WarehouseType[] = ['HQ', 'SITE_SPARE'];


/** 库位码打印：二维码内容 EMS-BIN:{仓库编码}:{库位编码}，与设备标签同尺寸（50×30mm），可选 A4 */
async function printBinLabels(data: BinLabels, layout: 'LABEL' | 'A4') {
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const labels = await Promise.all(data.labels.map(async (l) => {
    const svg = await QRCode.toString(l.text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    return `<div class="label"><div class="qr">${svg}</div><div class="info"><div class="wh">${esc(data.warehouse.name)}</div><div class="bin">${esc(l.code)}</div><div class="hint">库位码 · ${esc(data.warehouse.code)}</div></div></div>`;
  }));
  const css = layout === 'A4'
    ? '@page{size:A4;margin:8mm}.sheet{display:grid;grid-template-columns:repeat(3,63mm);gap:2mm}.label{width:63mm;height:30mm;border:1px dashed #ccc}'
    : '@page{size:50mm 30mm;margin:0}.label{width:50mm;height:30mm;page-break-after:always}';
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>库位码（${data.labels.length} 张）</title><style>
    body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}${css}
    .label{box-sizing:border-box;display:flex;align-items:center;gap:2mm;padding:2mm;overflow:hidden}
    .qr{width:24mm;height:24mm;flex:none}.qr svg{width:100%;height:100%}
    .info{min-width:0;line-height:1.3}.wh{font-size:2.6mm;color:#333}.bin{font-weight:700;font-size:5mm;font-family:monospace;word-break:break-all}.hint{font-size:2.3mm;color:#666}
  </style></head><body><div class="sheet">${labels.join('')}</div><script>window.onload=()=>window.print()</script></body></html>`;
  openLabelWindow(html);
}

interface FormState {
  id: number | null;
  code: string;
  name: string;
  type: WarehouseType;
  terminal_customer_id: number | null;
  address: string;
  manager_ids: number[];
}

const emptyForm = (): FormState => ({ id: null, code: '', name: '', type: 'HQ', terminal_customer_id: null, address: '', manager_ids: [] });

export const WarehousePage: React.FC = () => {
  const canManage = useCan('warehouse.manage');
  const version = useStore((s) => s.refreshVersions.warehouse);
  const [list, setList] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDisabled, setShowDisabled] = useState(false);
  const [showNonZeroZones, setShowNonZeroZones] = useState(false);
  const [users, setUsers] = useState<Map<number, UserSummary>>(new Map());
  const [terminals, setTerminals] = useState<TerminalCustomer[]>([]);

  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusTarget, setStatusTarget] = useState<Warehouse | null>(null);

  const [detail, setDetail] = useState<WarehouseDetail | null>(null);
  const [binRemark, setBinRemark] = useState('');
  const [binBusy, setBinBusy] = useState(false);
  const [printLayout, setPrintLayout] = useState<'LABEL' | 'A4'>('LABEL');
  const binsOn = useBinManagement();
  const zonesOn = useZoneManagement();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getWarehouses(true)
      .then((rows) => { if (!cancelled) setList(rows); })
      .catch((e) => { if (!cancelled) toast.error(errMsg(e, '加载仓库失败')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  useEffect(() => {
    api.getUserOptions().then((rows) => setUsers(new Map(rows.map((u) => [u.id, u])))).catch(() => undefined);
    api.getAllTerminalCustomers().then(setTerminals).catch(() => setTerminals([]));
  }, []);

  const shown = useMemo(
    () => filterVisibleWarehouses(list, { showDisabled, zonesOn, showNonZeroZones }),
    [list, showDisabled, zonesOn, showNonZeroZones]
  );
  const disabledCount = list.filter((w) => w.status !== 'ACTIVE' && (zonesOn || !w.system)).length;
  const nonZeroSystemZones = useMemo(
    () => (zonesOn ? [] : list.filter((w) => w.system && Number(w.stock_quantity || 0) > 0)),
    [list, zonesOn]
  );
  const offHint = useMemo(() => {
    if (!binsOn && !zonesOn) return '未启用功能区、库位管理，可在仓储设置中开启';
    if (!zonesOn) return ZONE_MANAGEMENT_OFF_TEXT;
    if (!binsOn) return BIN_MANAGEMENT_OFF_TEXT;
    return null;
  }, [binsOn, zonesOn]);

  const openCreate = () => setForm(emptyForm());
  const openEdit = (w: Warehouse) => setForm({
    id: w.id, code: w.code, name: w.name, type: w.type, terminal_customer_id: w.terminal_customer_id ?? null, address: w.address ?? '', manager_ids: [...w.manager_ids],
  });

  const saveForm = async () => {
    if (!form) return;
    if (!form.name.trim()) return toast.error('请填写仓库名称');
    if (form.type === 'SITE_SPARE' && !form.terminal_customer_id) return toast.error('现场备件仓必须选择所属终端客户');
    setSaving(true);
    try {
      const payload: WarehouseInput = { name: form.name.trim(), address: form.address.trim() || null, manager_ids: form.manager_ids };
      if (form.type === 'SITE_SPARE') payload.terminal_customer_id = form.terminal_customer_id;
      if (form.id) {
        const saved = await api.updateWarehouse(form.id, payload);
        if (detail?.id === saved.id) setDetail(saved);
        toast.success('已保存');
      } else {
        const created = await api.createWarehouse({ ...payload, type: form.type });
        toast.success(`仓库已创建（编码 ${created.code}）`);
      }
      setForm(null);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async () => {
    if (!statusTarget) return;
    const next = statusTarget.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      await api.updateWarehouse(statusTarget.id, { status: next });
      toast.success(next === 'DISABLED' ? `已停用 ${statusTarget.name}` : `已启用 ${statusTarget.name}`);
    } catch (e) {
      // 仍有库存或未完成单据时后端返回 409 及原因
      toast.error(errMsg(e, '操作失败'));
    }
  };

  const openDetail = async (w: Warehouse) => {
    try {
      setDetail(await api.getWarehouse(w.id));
      setBinRemark('');
    } catch (e) {
      toast.error(errMsg(e, '加载库位失败'));
    }
  };

  const addBin = async () => {
    if (!detail) return;
    setBinBusy(true);
    try {
      setDetail(await api.addWarehouseBin(detail.id, { remark: binRemark.trim() || undefined }));
      setBinRemark('');
      toast.success('库位已添加（编码由系统自动生成）');
    } catch (e) {
      toast.error(errMsg(e, '添加库位失败'));
    } finally {
      setBinBusy(false);
    }
  };

  const setBinStatus = async (binId: number, status: 'ACTIVE' | 'DISABLED') => {
    if (!detail) return;
    try {
      setDetail(await api.updateWarehouseBin(detail.id, binId, { status }));
    } catch (e) {
      toast.error(errMsg(e, '操作失败'));
    }
  };

  const print = async () => {
    if (!detail) return;
    try {
      const data = await api.getBinLabels(detail.id);
      if (data.labels.length === 0) return toast.error('没有启用的库位');
      await printBinLabels(data, printLayout);
    } catch (e) {
      toast.error(errMsg(e, '生成库位码失败'));
    }
  };

  const typeTone = (w: Warehouse) => (w.counts_available ? 'info' : w.type === 'NONCONFORMING' ? 'danger' : 'warning');

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="仓储管理"
        title={binsOn ? '仓库与库位' : '仓库'}
        subtitle={
          zonesOn
            ? '常规仓、现场备件仓的库存计入可用，可以出库、预留、领用；待检区、不合格区、维修区、在途由系统预置，不计入可用、不能停用（可改名）。'
            : '管理公司常规仓与现场备件仓，所有出入库、调拨、领用与盘点均按仓库记账。'
        }
        actions={canManage ? <button className="ew-btn-primary" onClick={openCreate}><Plus size={16} />新建仓库</button> : undefined}
      />

      <div className="ew-card p-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <span style={{ color: 'var(--ew-text-muted)' }}>共 {shown.length} 个仓库</span>
          {disabledCount > 0 && (
            <label className="flex items-center gap-1.5" style={{ color: 'var(--ew-text-secondary)' }}>
              <input type="checkbox" checked={showDisabled} onChange={(e) => setShowDisabled(e.target.checked)} />显示已停用（{disabledCount}）
            </label>
          )}
          {nonZeroSystemZones.length > 0 && (
            <label className="flex items-center gap-1.5" style={{ color: 'var(--ew-text-secondary)' }}>
              <input type="checkbox" checked={showNonZeroZones} onChange={(e) => setShowNonZeroZones(e.target.checked)} />
              显示有库存的系统功能区（{nonZeroSystemZones.length}）
            </label>
          )}
          {offHint && <span className="ml-auto text-xs" style={{ color: 'var(--ew-text-muted)' }}>{offHint}</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm text-left">
            <thead>
              <tr>
                <th className="whitespace-nowrap px-3">编码</th>
                <th className="whitespace-nowrap px-3">名称</th>
                <th className="whitespace-nowrap px-3">类型</th>
                <th className="whitespace-nowrap px-3">所属终端客户</th>
                <th className="whitespace-nowrap px-3">负责人</th>
                {binsOn && <th className="whitespace-nowrap px-3 text-right">库位</th>}
                <th className="whitespace-nowrap px-3 text-right">在库</th>
                <th className="whitespace-nowrap px-3">状态</th>
                <th className="whitespace-nowrap px-3">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading || shown.length === 0 ? (
                <EmptyRow colSpan={binsOn ? 9 : 8} loading={loading} text="暂无仓库" />
              ) : (
                shown.map((w) => (
                  <tr key={w.id} style={w.status !== 'ACTIVE' ? { opacity: 0.6 } : undefined}>
                    <td className="px-3 py-2.5 font-mono text-xs">{w.code}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{w.name}</div>
                      {w.address && <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{w.address}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <Pill tone={typeTone(w) as any}>{WAREHOUSE_TYPE_LABELS[w.type] ?? w.type}</Pill>
                      {!w.counts_available && <div className="mt-0.5 text-xs" style={{ color: 'var(--ew-text-muted)' }}>不计入可用</div>}
                    </td>
                    <td className="px-3 py-2.5">{w.terminal_customer_name || '—'}</td>
                    <td className="px-3 py-2.5">{w.manager_names.length ? w.manager_names.join('、') : <span style={{ color: 'var(--ew-text-muted)' }}>—</span>}</td>
                    {binsOn && <td className="px-3 py-2.5 text-right font-mono">{w.type === 'IN_TRANSIT' ? '—' : w.bin_count}</td>}
                    <td className="px-3 py-2.5 text-right font-mono">{fmtQty(w.stock_quantity)}</td>
                    <td className="px-3 py-2.5">
                      {w.status === 'ACTIVE' ? <Pill tone="success">启用</Pill> : <Pill tone="danger">已停用</Pill>}
                      {w.system && <span className="ml-1"><Pill>系统</Pill></span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {binsOn && w.type !== 'IN_TRANSIT' && (
                          <button className="ew-btn-outline ew-btn-sm text-xs" onClick={() => void openDetail(w)}><WarehouseIcon size={13} />库位</button>
                        )}
                        {canManage && (
                          <button className="ew-btn-outline ew-btn-sm text-xs" onClick={() => openEdit(w)}><Pencil size={13} />编辑</button>
                        )}
                        {canManage && !w.system && (
                          <button className="ew-btn-outline ew-btn-sm text-xs" onClick={() => setStatusTarget(w)}>
                            {w.status === 'ACTIVE' ? '停用' : '启用'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 新建 / 编辑 */}
      <Modal
        isOpen={form != null}
        onClose={() => !saving && setForm(null)}
        title={form?.id ? `编辑仓库 · ${form.code}` : '新建仓库'}
        footer={
          <>
            <button className="ew-btn-outline" onClick={() => setForm(null)} disabled={saving}>取消</button>
            <button className="ew-btn-primary" onClick={() => void saveForm()} disabled={saving}>{saving ? '保存中…' : '保存'}</button>
          </>
        }
      >
        {form && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="ew-field">
              <span>仓库编码</span>
              <input
                className="ew-input ew-input-readonly font-mono"
                value={form.id ? form.code : ''}
                readOnly
                disabled
                placeholder={form.type === 'SITE_SPARE' ? `${AUTO_CODE_PLACEHOLDER}（如 SP-001）` : `${AUTO_CODE_PLACEHOLDER}（如 WH-002）`}
              />
            </label>
            <label className="ew-field">
              <span>仓库名称 <span className="text-[var(--ew-error)]">*</span></span>
              <input className="ew-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如 XX医院备件仓" />
            </label>
            <label className="ew-field">
              <span>类型</span>
              {form.id ? (
                <input className="ew-input" disabled value={WAREHOUSE_TYPE_LABELS[form.type] ?? form.type} />
              ) : (
                <select className="ew-input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as WarehouseType, terminal_customer_id: null })}>
                  {CREATABLE_TYPES.map((t) => <option key={t} value={t}>{WAREHOUSE_TYPE_LABELS[t]}</option>)}
                </select>
              )}
            </label>
            {form.type === 'SITE_SPARE' ? (
              <label className="ew-field">
                <span>所属终端客户 <span className="text-[var(--ew-error)]">*</span></span>
                <select className="ew-input" value={form.terminal_customer_id ?? ''} onChange={(e) => setForm({ ...form, terminal_customer_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">请选择终端客户（医院）</option>
                  {terminals.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            ) : <div />}
            <label className="ew-field md:col-span-2">
              <span>地址</span>
              <input className="ew-input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="可选" />
            </label>
            <div className="ew-field md:col-span-2">
              <span>负责人（可多人；调拨签收、确认环节“仓库负责人”用）</span>
              <UserMultiPicker value={form.manager_ids} onChange={(ids) => setForm({ ...form, manager_ids: ids })} users={users} placeholder="添加负责人" emptyText="未指定负责人（调拨签收时由有调拨权限的人签收）" />
            </div>
            {!form.id && (
              <div className="text-xs md:col-span-2" style={{ color: 'var(--ew-text-muted)' }}>
                常规仓、现场备件仓计入可用。领用默认使用维修工单终端客户对应的现场备件仓，没有时用默认常规仓。
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 停用 / 启用 */}
      <ConfirmDialog
        isOpen={statusTarget != null}
        onClose={() => setStatusTarget(null)}
        onConfirm={toggleStatus}
        title={statusTarget?.status === 'ACTIVE' ? '停用仓库' : '启用仓库'}
        message={statusTarget?.status === 'ACTIVE'
          ? `确定停用「${statusTarget?.name}」？仓库仍有库存或未完成的调拨、盘点时不能停用。`
          : `确定重新启用「${statusTarget?.name}」？`}
        confirmText={statusTarget?.status === 'ACTIVE' ? '停用' : '启用'}
        isDestructive={statusTarget?.status === 'ACTIVE'}
      />

      {/* 库位 */}
      <Modal isOpen={binsOn && detail != null} onClose={() => setDetail(null)} title={detail ? `库位 · ${detail.name}` : '库位'} wide>
        {detail && (
          <div className="space-y-4">
            <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
              库位可选：不建库位时按整仓管理。库位编码由系统自动生成并全局唯一；有库存的库位不能停用。打印的库位码贴在货架上，手机盘点时扫库位码切换当前库位。
            </div>
            {canManage && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="ew-field">
                  <span>库位备注</span>
                  <input className="ew-input w-64" value={binRemark} onChange={(e) => setBinRemark(e.target.value)} placeholder="可选，如 A 区 1 号货架" onKeyDown={(e) => e.key === 'Enter' && void addBin()} />
                </label>
                <button className="ew-btn-primary" onClick={() => void addBin()} disabled={binBusy}><Plus size={15} />自动生成并添加库位</button>
                <div className="ml-auto flex items-end gap-2">
                  <select className="ew-input w-36" value={printLayout} onChange={(e) => setPrintLayout(e.target.value as 'LABEL' | 'A4')}>
                    <option value="LABEL">标签纸 50×30</option>
                    <option value="A4">A4 纸（3 列）</option>
                  </select>
                  <button className="ew-btn-outline whitespace-nowrap" onClick={() => void print()} disabled={!detail.bins.some((b) => b.status === 'ACTIVE')}><Printer size={15} />打印库位码</button>
                </div>
              </div>
            )}
            <div className="max-h-[50vh] overflow-y-auto">
              <table className="ew-table w-full text-sm text-left">
                <thead>
                  <tr>
                    <th className="whitespace-nowrap px-3">库位编码</th>
                    <th className="whitespace-nowrap px-3">备注</th>
                    <th className="whitespace-nowrap px-3">状态</th>
                    {canManage && <th className="whitespace-nowrap px-3">操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {detail.bins.length === 0 ? (
                    <EmptyRow colSpan={canManage ? 4 : 3} text="未建库位（按整仓管理）" />
                  ) : (
                    detail.bins.map((b) => (
                      <tr key={b.id} style={b.status !== 'ACTIVE' ? { opacity: 0.6 } : undefined}>
                        <td className="px-3 py-2 font-mono">{b.code}</td>
                        <td className="px-3 py-2">{b.remark || '—'}</td>
                        <td className="px-3 py-2">{b.status === 'ACTIVE' ? <Pill tone="success">启用</Pill> : <Pill tone="danger">已停用</Pill>}</td>
                        {canManage && (
                          <td className="px-3 py-2">
                            <button className="ew-btn-outline ew-btn-sm text-xs" onClick={() => void setBinStatus(b.id, b.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE')}>
                              {b.status === 'ACTIVE' ? '停用' : '启用'}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
