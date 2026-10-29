import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Pencil, Plus, Save, Search } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { Modal } from '../Modal';
import { UserPicker } from '../UserPicker';
import {
  DEPT_TYPE_LABELS, MANAGED_SCOPE_LABELS, OPERATION_STATUS_LABELS, SALES_SCALE_OPTIONS, type DeptType, type ManagedScope, type OperationStatus,
} from '../../shared/domain/siteOps';
import type { SiteLocation, SiteLocationInput, SiteOpenWork, SiteProfile, SiteProfileRow } from '../../types';
import {
  AttachmentLink, Dialog, EmptyRow, errMsg, Field, FilterChips, fmtTime, PageHeader, Pill, UploadButton, UserMultiPicker, useSiteVersion,
} from './common';

// --------------------------------------------
// 运维档案（S6 需求 1、2）：每家医院的院内责任人、驻场、默认工程师、报修受理人、售后电话、规模、管理范围、
// 责任确认书（HW-BD-13）与配置适配性自查表（HW-BD-15）；安装位置（科室类型用于第 31 项选型对照）。
// 改默认工程师时可把原工程师在本院未完成的计划、工单、异常一并转交。
// --------------------------------------------

type ListFilter = 'ALL' | 'GAPS' | 'IN_USE';

export const SiteProfilePage: React.FC = () => {
  const [rows, setRows] = useState<SiteProfileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ListFilter>('ALL');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getSiteProfiles()
      .then((list) => { if (!cancelled) setRows(list); })
      .catch((e) => toast.error(errMsg(e, '加载运维档案失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows
      .filter((r) => filter === 'ALL' || (filter === 'GAPS' ? r.in_use > 0 && r.gaps.length > 0 : r.in_use > 0))
      .filter((r) => !kw || [r.terminal_customer_name, r.hospital_owner_name, r.engineer_name, ...r.site_staff_names].some((x) => String(x ?? '').toLowerCase().includes(kw)));
  }, [rows, filter, q]);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="site profiles"
        title="运维档案"
        subtitle="每家医院谁负责、出了问题找谁。有设备进入试运行或在用时，必须填好院内设备责任人（含手机）与默认运维工程师，否则不能验收，系统也会提醒补齐。"
      />
      <div className="ew-card space-y-3 p-4">
        <FilterChips
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'ALL', label: '全部医院', count: rows.length },
            { value: 'IN_USE', label: '有在用设备', count: rows.filter((r) => r.in_use > 0).length },
            { value: 'GAPS', label: '档案待补齐', count: rows.filter((r) => r.in_use > 0 && r.gaps.length > 0).length },
          ]}
        />
        <div className="relative max-w-md">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
          <input className="ew-input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索医院、责任人、工程师、驻场" />
        </div>
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">医院（终端客户）</th>
              <th className="text-left">院内设备责任人</th>
              <th className="text-left">默认运维工程师</th>
              <th className="text-left">驻场人员</th>
              <th className="text-right">试运行 / 在用</th>
              <th className="text-left">缺项</th>
            </tr>
          </thead>
          <tbody>
            {loading || filtered.length === 0 ? (
              <EmptyRow colSpan={6} loading={loading} text="暂无医院" />
            ) : (
              filtered.map((r) => (
                <tr key={r.terminal_customer_id} className="cursor-pointer" onClick={() => setOpenId(r.terminal_customer_id)}>
                  <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{r.terminal_customer_name}</td>
                  <td>{r.hospital_owner_name || '—'}</td>
                  <td>{r.engineer_name || '—'}</td>
                  <td>{r.site_staff_names.join('、') || '—'}</td>
                  <td className="text-right font-mono">{r.in_use}</td>
                  <td>
                    {!r.has_profile ? <Pill tone={r.in_use > 0 ? 'danger' : 'neutral'}>未建档</Pill>
                      : r.gaps.length === 0 ? <Pill tone="success">齐全</Pill>
                        : <Pill tone={r.in_use > 0 ? 'warning' : 'neutral'} title={r.gaps.join('、')}>缺 {r.gaps.join('、')}</Pill>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {openId != null && <SiteProfileModal terminalId={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
};

// --------------------------------------------
// 档案详情：档案 / 安装位置
// --------------------------------------------

interface ProfileForm {
  hospital_owner_name: string;
  hospital_owner_phone: string;
  site_staff_ids: number[];
  engineer_id: number | null;
  dispatcher_id: number | null;
  service_phone: string;
  sales_scale: string;
  managed_scopes: string[];
  responsibility_attachment_id: number | null;
  self_check_attachment_id: number | null;
}

const toForm = (p: SiteProfile): ProfileForm => ({
  hospital_owner_name: p.hospital_owner_name ?? '',
  hospital_owner_phone: p.hospital_owner_phone ?? '',
  site_staff_ids: p.site_staff_ids ?? [],
  engineer_id: p.engineer_id ?? null,
  dispatcher_id: p.dispatcher_id ?? null,
  service_phone: p.service_phone ?? '',
  sales_scale: p.sales_scale ?? '',
  managed_scopes: p.managed_scopes ?? [],
  responsibility_attachment_id: p.responsibility_attachment_id ?? null,
  self_check_attachment_id: p.self_check_attachment_id ?? null,
});

const SiteProfileModal: React.FC<{ terminalId: number; onClose: () => void }> = ({ terminalId, onClose }) => {
  const [p, setP] = useState<SiteProfile | null>(null);
  const [tab, setTab] = useState<'PROFILE' | 'LOCATIONS'>('PROFILE');
  const [form, setForm] = useState<ProfileForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [transferAsk, setTransferAsk] = useState<{ work: SiteOpenWork; fromName: string } | null>(null);
  const canManage = useCan('site.manage');
  const version = useSiteVersion();

  useEffect(() => {
    api.getSiteProfile(terminalId)
      .then((v) => { setP(v); setForm(toForm(v)); })
      .catch((e) => { toast.error(errMsg(e, '加载档案失败')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId, version]);

  if (!p || !form) {
    return (
      <Modal isOpen onClose={onClose} title="运维档案" wide>
        <div className="py-8 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      </Modal>
    );
  }

  const set = (patch: Partial<ProfileForm>) => setForm({ ...form, ...patch });

  const doSave = async (transfer: boolean) => {
    setBusy(true);
    try {
      const saved = await api.saveSiteProfile(terminalId, {
        hospital_owner_name: form.hospital_owner_name.trim() || null,
        hospital_owner_phone: form.hospital_owner_phone.trim() || null,
        site_staff_ids: form.site_staff_ids,
        engineer_id: form.engineer_id,
        dispatcher_id: form.dispatcher_id,
        service_phone: form.service_phone.trim() || null,
        sales_scale: form.sales_scale || null,
        managed_scopes: form.managed_scopes,
        responsibility_attachment_id: form.responsibility_attachment_id,
        self_check_attachment_id: form.self_check_attachment_id,
        transfer_open_work: transfer,
      });
      setP(saved);
      setForm(toForm(saved));
      setTransferAsk(null);
      toast.success(transfer ? '档案已保存，未完成的工作已转给新工程师' : '档案已保存');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (form.hospital_owner_phone.trim() && !/^1\d{10}$/.test(form.hospital_owner_phone.trim())) return toast.error('责任人手机须为 11 位手机号');
    const oldEngineer = p.engineer_id ?? null;
    if (oldEngineer && form.engineer_id && form.engineer_id !== oldEngineer) {
      try {
        const work = await api.getSiteOpenWork(terminalId, oldEngineer);
        if (work.plans + work.tickets + work.issues > 0) {
          setTransferAsk({ work, fromName: p.engineer_name ?? `#${oldEngineer}` });
          return;
        }
      } catch (e) {
        toast.error(errMsg(e));
        return;
      }
    }
    await doSave(false);
  };

  const counts = Object.entries(p.device_counts).filter(([, n]) => Number(n) > 0);

  return (
    <Modal isOpen onClose={() => !busy && onClose()} title={`运维档案 · ${p.terminal_customer_name}`} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <FilterChips value={tab} onChange={setTab} options={[{ value: 'PROFILE', label: '档案' }, { value: 'LOCATIONS', label: '安装位置', count: p.locations.length }]} />
          <span className="ml-auto text-xs" style={{ color: 'var(--ew-text-muted)' }}>
            设备：{counts.length ? counts.map(([k, n]) => `${OPERATION_STATUS_LABELS[k as OperationStatus] ?? '未投用'} ${n}`).join('，') : '无'}
            {p.updated_at ? ` · 最近修改 ${fmtTime(p.updated_at)}` : ''}
          </span>
        </div>
        {p.gaps.length > 0 && <div className="ew-banner ew-banner-warning text-sm">档案缺：{p.gaps.join('、')}。缺这些项时不能安装验收，计划执行人会落到运维负责人。</div>}

        {tab === 'PROFILE' ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="院内设备责任人" required>
                <input className="ew-input" value={form.hospital_owner_name} disabled={!canManage} onChange={(e) => set({ hospital_owner_name: e.target.value })} />
              </Field>
              <Field label="责任人手机" required hint="院方短信确认发到这个手机">
                <input className="ew-input" value={form.hospital_owner_phone} disabled={!canManage} onChange={(e) => set({ hospital_owner_phone: e.target.value })} />
              </Field>
              <Field label="售后电话" hint="印在设备标签上">
                <input className="ew-input" value={form.service_phone} disabled={!canManage} onChange={(e) => set({ service_phone: e.target.value })} />
              </Field>
              <Field label="默认运维工程师" required hint="报修默认处理人；没有驻场人员时为巡查计划执行人">
                <UserPicker value={form.engineer_id} disabled={!canManage} onChange={(id) => set({ engineer_id: id })} />
              </Field>
              <Field label="报修受理人" hint="可代工程师处理工单">
                <UserPicker value={form.dispatcher_id} disabled={!canManage} onChange={(id) => set({ dispatcher_id: id })} placeholder="不指定" />
              </Field>
              <Field label="耗材年销售额档次" hint="第 30 项规模适配">
                <select className="ew-input" value={form.sales_scale} disabled={!canManage} onChange={(e) => set({ sales_scale: e.target.value })}>
                  <option value="">未填写</option>
                  {SALES_SCALE_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
            </div>
            <Field label="驻场人员" hint="巡查养护（计划派给第一位，本院驻场都可执行）、SPD 核查、新进人员登记由驻场人员负责">
              <UserMultiPicker value={form.site_staff_ids} disabled={!canManage} onChange={(ids) => set({ site_staff_ids: ids })} emptyText="未指定" />
            </Field>
            <div>
              <span className="ew-label">管理范围（第 29 项）</span>
              <div className="flex flex-wrap gap-4 text-sm">
                {(Object.keys(MANAGED_SCOPE_LABELS) as ManagedScope[]).map((k) => (
                  <label key={k} className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={form.managed_scopes.includes(k)}
                      onChange={(e) => set({ managed_scopes: e.target.checked ? [...form.managed_scopes, k] : form.managed_scopes.filter((x) => x !== k) })}
                    />
                    {MANAGED_SCOPE_LABELS[k]}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>责任确认书（HW-BD-13）</div>
                <div className="flex items-center gap-2">
                  <AttachmentLink id={form.responsibility_attachment_id} label="查看签字确认书" />
                  {canManage && (
                    <UploadButton entityType="SITE_PROFILE" entityId={terminalId} kind="RESPONSIBILITY" label={form.responsibility_attachment_id ? '重新上传' : '上传'}
                      onUploaded={(items) => set({ responsibility_attachment_id: items[items.length - 1].id })} />
                  )}
                </div>
              </div>
              <div className="space-y-1 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>
                  配置适配性自查表（HW-BD-15）{p.self_check_year ? <span className="text-xs font-normal" style={{ color: 'var(--ew-text-muted)' }}>　{p.self_check_year} 年度</span> : null}
                </div>
                <div className="flex items-center gap-2">
                  <AttachmentLink id={form.self_check_attachment_id} label="查看自查表" />
                  {canManage && (
                    <UploadButton entityType="SITE_PROFILE" entityId={terminalId} kind="SELF_CHECK" label={form.self_check_attachment_id ? '上传本年度' : '上传'}
                      onUploaded={(items) => set({ self_check_attachment_id: items[items.length - 1].id })} />
                  )}
                </div>
              </div>
            </div>
            {canManage && (form.responsibility_attachment_id !== (p.responsibility_attachment_id ?? null) || form.self_check_attachment_id !== (p.self_check_attachment_id ?? null)) && (
              <div className="ew-hint">附件已上传，点“保存档案”后生效。</div>
            )}
            <div className="flex justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--ew-outline-soft)' }}>
              <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>关闭</button>
              {canManage && <button type="button" className="ew-btn-primary" onClick={() => void save()} disabled={busy}><Save size={16} />{busy ? '保存中…' : '保存档案'}</button>}
            </div>
          </div>
        ) : (
          <LocationTable terminalId={terminalId} canManage={canManage} />
        )}
      </div>

      {transferAsk && (
        <Dialog
          isOpen
          onClose={() => !busy && setTransferAsk(null)}
          title="默认运维工程师变更"
          footer={
            <>
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => setTransferAsk(null)}>取消</button>
              <button type="button" className="ew-btn-outline" disabled={busy} onClick={() => void doSave(false)}>只改档案</button>
              <button type="button" className="ew-btn-primary" disabled={busy} onClick={() => void doSave(true)}>一并转给新工程师</button>
            </>
          }
        >
          <div className="space-y-2 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
            <p>{transferAsk.fromName} 在本院还有未完成的工作：</p>
            <ul className="list-disc pl-5">
              <li>巡查养护计划 {transferAsk.work.plans} 条</li>
              <li>维修工单 {transferAsk.work.tickets} 张</li>
              <li>异常跟踪 {transferAsk.work.issues} 条</li>
            </ul>
            <p>是否把未完成的计划、工单、异常一并转给新工程师？</p>
          </div>
        </Dialog>
      )}
    </Modal>
  );
};

// --------------------------------------------
// 安装位置
// --------------------------------------------

const emptyLocation = (terminalId: number): SiteLocationInput => ({
  terminal_customer_id: terminalId, campus: '', building_floor: '', dept_name: '', dept_type: 'WARD', spot: '', contact_name: '', contact_phone: '',
});

const LocationTable: React.FC<{ terminalId: number; canManage: boolean }> = ({ terminalId, canManage }) => {
  const [list, setList] = useState<SiteLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ id: number | null; data: SiteLocationInput } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getSiteLocations(terminalId, true)
      .then((rows) => { if (!cancelled) setList(rows); })
      .catch((e) => toast.error(errMsg(e, '加载安装位置失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [terminalId, version]);

  const save = async () => {
    if (!editing) return;
    if (!editing.data.dept_name.trim()) return toast.error('请填写科室名称');
    setBusy(true);
    try {
      const data = { ...editing.data, dept_name: editing.data.dept_name.trim() };
      if (editing.id) await api.updateSiteLocation(editing.id, data);
      else await api.createSiteLocation(data);
      toast.success('安装位置已保存');
      setEditing(null);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (l: SiteLocation) => {
    setBusy(true);
    try {
      await api.updateSiteLocation(l.id, { ...l, status: l.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' });
      toast.success(l.status === 'ACTIVE' ? '已停用' : '已启用');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const d = editing?.data;
  const setD = (patch: Partial<SiteLocationInput>) => editing && setEditing({ ...editing, data: { ...editing.data, ...patch } });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>科室类型用于第 31 项“设备选型合理性”对照；还有设备的位置不能停用，请先搬迁或撤出。</span>
        {canManage && <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setEditing({ id: null, data: emptyLocation(terminalId) })}><Plus size={14} />新增位置</button>}
      </div>
      <table className="ew-table w-full text-sm">
        <thead>
          <tr>
            <th className="text-left">院区</th>
            <th className="text-left">楼层</th>
            <th className="text-left">科室</th>
            <th className="text-left">科室类型</th>
            <th className="text-left">具体位置</th>
            <th className="text-left">科室联系人</th>
            <th className="text-left">状态</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {loading || list.length === 0 ? (
            <EmptyRow colSpan={8} loading={loading} text="还没有登记安装位置" />
          ) : (
            list.map((l) => (
              <tr key={l.id} style={l.status === 'DISABLED' ? { opacity: 0.55 } : undefined}>
                <td>{l.campus || '—'}</td>
                <td>{l.building_floor || '—'}</td>
                <td className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{l.dept_name}</td>
                <td>{l.dept_type_label}</td>
                <td>{l.spot || '—'}</td>
                <td>{[l.contact_name, l.contact_phone].filter(Boolean).join(' ') || '—'}</td>
                <td><Pill tone={l.status === 'ACTIVE' ? 'success' : 'neutral'}>{l.status === 'ACTIVE' ? '启用' : '已停用'}</Pill></td>
                <td className="whitespace-nowrap text-right">
                  {canManage && (
                    <>
                      <button type="button" className="ew-btn-icon-sm" title="编辑" onClick={() => setEditing({ id: l.id, data: { ...l } })}><Pencil size={14} /></button>
                      <button type="button" className="ml-2 text-xs underline" style={{ color: 'var(--ew-tertiary)' }} disabled={busy} onClick={() => void toggle(l)}>{l.status === 'ACTIVE' ? '停用' : '启用'}</button>
                    </>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      {editing && d && (
        <Dialog
          isOpen
          onClose={() => !busy && setEditing(null)}
          title={editing.id ? '编辑安装位置' : '新增安装位置'}
          footer={
            <>
              <button type="button" className="ew-btn-outline" onClick={() => setEditing(null)} disabled={busy}>取消</button>
              <button type="button" className="ew-btn-primary" onClick={() => void save()} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
            </>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="院区"><input className="ew-input" value={d.campus ?? ''} onChange={(e) => setD({ campus: e.target.value })} placeholder="如：本部、东院" /></Field>
            <Field label="楼层"><input className="ew-input" value={d.building_floor ?? ''} onChange={(e) => setD({ building_floor: e.target.value })} placeholder="如：3 号楼 2F" /></Field>
            <Field label="科室名称" required><input className="ew-input" value={d.dept_name} onChange={(e) => setD({ dept_name: e.target.value })} /></Field>
            <Field label="科室类型" required>
              <select className="ew-input" value={d.dept_type} onChange={(e) => setD({ dept_type: e.target.value as DeptType })}>
                {(Object.keys(DEPT_TYPE_LABELS) as DeptType[]).map((k) => <option key={k} value={k}>{DEPT_TYPE_LABELS[k]}</option>)}
              </select>
            </Field>
            <Field label="具体位置"><input className="ew-input" value={d.spot ?? ''} onChange={(e) => setD({ spot: e.target.value })} placeholder="如：护士站旁" /></Field>
            <div />
            <Field label="科室联系人"><input className="ew-input" value={d.contact_name ?? ''} onChange={(e) => setD({ contact_name: e.target.value })} /></Field>
            <Field label="联系电话"><input className="ew-input" value={d.contact_phone ?? ''} onChange={(e) => setD({ contact_phone: e.target.value })} /></Field>
          </div>
        </Dialog>
      )}
    </div>
  );
};
