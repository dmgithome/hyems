import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Download, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { CHECK_KIND_LABELS, DEVICE_CATEGORY_LABELS, type CheckKind, type DeviceCategory, type ExamItem, type QuizQuestion, type ResultType, type SopGuide } from '../../shared/domain/siteOps';
import { DEFAULT_SLA, REPAIR_LEVEL_LABELS, type RepairLevel, type SlaConfig } from '../../shared/domain/repairSla';
import type { AnnualPlanView, CheckItem, CheckItemInput, EmergencyPlanSetting, InspectionConfirmModeSetting, PlanRule, RepairLevelRule } from '../../types';
import {
  AttachmentLink, Dialog, EmptyRow, errMsg, Field, FilterChips, FREQUENCY_TEXT, fmtTime, PageHeader, Pill, SopCardBox, UploadButton, useSiteVersion,
} from './common';

// --------------------------------------------
// 检查项与计划规则（S6 需求 5、6、11、15、17）：检查项按设备类别 × 检查类别维护（只影响之后开始的记录）；
// 计划规则（生成日、截止日）与年度运维计划；维修时限与分级规则；考核评分项（合计 100）；应急制度（第 37 项）
// 查看需 site.view，修改需 site.manage
// --------------------------------------------

type Tab = 'ITEMS' | 'RULES' | 'ACCEPTANCE' | 'REPAIR' | 'EXAM' | 'EMERGENCY';

const CATEGORY_KEYS = Object.keys(DEVICE_CATEGORY_LABELS) as DeviceCategory[];
const KIND_KEYS = Object.keys(CHECK_KIND_LABELS) as CheckKind[];
const RESULT_TYPE_TEXT: Record<ResultType, string> = { OK_NG: '正常 / 异常', NUMBER: '数值', TEXT: '文本' };
const categoryText = (c: string) => (c === 'ALL' ? '全部类别' : DEVICE_CATEGORY_LABELS[c as DeviceCategory] ?? c);

export const SiteSettingsPage: React.FC = () => {
  const [tab, setTab] = useState<Tab>('ITEMS');
  const canManage = useCan('site.manage');
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="运维配置"
        title="检查项与计划规则"
        subtitle={canManage ? '修改检查项只影响之后开始的巡查记录，已开始的记录保留当时的检查项。' : '你只有查看权限，修改需“管理运维档案、计划规则”权限。'}
      />
      <div className="ew-card p-4">
        <FilterChips
          value={tab}
          onChange={setTab}
          options={[
            { value: 'ITEMS', label: '检查项与 SOP 作业卡' },
            { value: 'RULES', label: '计划规则、院方确认与年度计划' },
            { value: 'ACCEPTANCE', label: '验收测试项' },
            { value: 'REPAIR', label: '维修时限与分级' },
            { value: 'EXAM', label: '考核评分项与随堂题库' },
            { value: 'EMERGENCY', label: '应急制度' },
          ]}
        />
      </div>
      {tab === 'ITEMS' && <CheckItemsPanel canManage={canManage} />}
      {tab === 'RULES' && <PlanRulesPanel canManage={canManage} />}
      {tab === 'ACCEPTANCE' && <AcceptanceTestsPanel canManage={canManage} />}
      {tab === 'REPAIR' && <RepairRulesPanel canManage={canManage} />}
      {tab === 'EXAM' && <ExamItemsPanel canManage={canManage} />}
      {tab === 'EMERGENCY' && <EmergencyPanel canManage={canManage} />}
    </div>
  );
};

// --------------------------------------------
// 检查项
// --------------------------------------------

const emptyItem = (category: string, kind: CheckKind): CheckItemInput => ({
  device_category: category, kind, item_group: '', name: '', standard: '', abnormal_guide: '', evidence_hint: '',
  is_key: false, result_type: 'OK_NG', unit: '', range_min: '', range_max: '', basis: '', enabled: true,
});

const CheckItemsPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [category, setCategory] = useState<DeviceCategory>('GZ');
  const [kind, setKind] = useState<CheckKind>('MONTHLY');
  const [rows, setRows] = useState<CheckItem[]>([]);
  const [sop, setSop] = useState<SopGuide | null>(null);
  const [editingSop, setEditingSop] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ id: number | null; data: CheckItemInput } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.getCheckItems({ device_category: category, kind, all: true }),
      api.getSopGuide(category, kind).catch(() => null),
    ])
      .then(([list, guide]) => {
        if (!cancelled) {
          setRows(list);
          setSop(guide);
        }
      })
      .catch((e) => toast.error(errMsg(e, '加载检查项失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [category, kind, version]);

  const resetPreset = async () => {
    const label = `${DEVICE_CATEGORY_LABELS[category]} · ${CHECK_KIND_LABELS[kind]}`;
    if (!window.confirm(`确定将“${label}”恢复为精简标准预置检查项与 SOP 吗？\n（已开始或已提交的历史巡查记录不受影响）`)) return;
    setBusy(true);
    try {
      const r = await api.resetCheckItemsPreset(category, kind);
      setRows(r.items);
      setSop(r.sop);
      toast.success('已恢复为精简标准预置项与 SOP');
    } catch (e) {
      toast.error(errMsg(e, '恢复预置失败'));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!editing) return;
    const d = editing.data;
    if (!d.name.trim()) return toast.error('请填写检查项目');
    if (d.result_type === 'NUMBER' && d.range_min !== '' && d.range_max !== '' && d.range_min != null && d.range_max != null && Number(d.range_min) > Number(d.range_max)) {
      return toast.error('合格范围下限不能大于上限');
    }
    setBusy(true);
    try {
      const data: CheckItemInput = {
        ...d,
        name: d.name.trim(),
        range_min: d.result_type === 'NUMBER' ? d.range_min : null,
        range_max: d.result_type === 'NUMBER' ? d.range_max : null,
      };
      if (editing.id) await api.updateCheckItem(editing.id, data);
      else await api.createCheckItem(data);
      toast.success('检查项已保存');
      setEditing(null);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (it: CheckItem) => {
    try {
      await api.updateCheckItem(it.id, { ...toInput(it), enabled: !it.enabled });
      toast.success(it.enabled ? '已停用' : '已启用');
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const d = editing?.data;
  const setD = (patch: Partial<CheckItemInput>) => editing && setEditing({ ...editing, data: { ...editing.data, ...patch } });

  return (
    <div className="ew-card space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="设备类别">
          <select className="ew-input" value={category} onChange={(e) => setCategory(e.target.value as DeviceCategory)}>
            {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
          </select>
        </Field>
        <Field label="检查类别">
          <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value as CheckKind)}>
            {KIND_KEYS.map((k) => <option key={k} value={k}>{CHECK_KIND_LABELS[k]}</option>)}
          </select>
        </Field>
        <span className="pb-2 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          共 {rows.length} 项，启用 {rows.filter((r) => r.enabled).length} 项（建议保持 5～8 项核心必查，避免杂乱流于表面）。
        </span>
        {canManage && (
          <div className="ml-auto flex flex-wrap gap-2">
            {!(kind === 'SENSOR' && category !== 'SJ') && (
              <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={() => void resetPreset()} title="恢复为系统精简 SOP 标准模板">
                <RotateCcw size={14} />恢复标准预置
              </button>
            )}
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setEditingSop(true)}>
              <Pencil size={14} />{sop ? '编辑 SOP 作业卡' : '配置 SOP 作业卡'}
            </button>
            <button type="button" className="ew-btn-primary ew-btn-sm" onClick={() => setEditing({ id: null, data: emptyItem(category, kind) })}><Plus size={14} />新增检查项</button>
          </div>
        )}
      </div>

      {sop ? (
        <SopCardBox sop={sop} defaultOpen />
      ) : (
        <div className="rounded-xl border px-3 py-2 text-xs" style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-text-muted)' }}>
          当前类别尚未配置专属 SOP 作业卡{canManage ? '，可点击右上角“配置 SOP 作业卡”补充步骤或上传 SOP 文档。' : '。'}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-right">序号</th>
              <th className="text-left">分组</th>
              <th className="text-left">检查项目与留痕建议</th>
              <th className="text-left">SOP 操作标准与异常处置</th>
              <th className="text-left">关键项</th>
              <th className="text-left">结果类型</th>
              <th className="text-left">依据</th>
              <th className="text-left">状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading || rows.length === 0 ? (
              <EmptyRow colSpan={9} loading={loading} text="该类别还没有检查项" />
            ) : (
              rows.map((it) => (
                <tr key={it.id} style={it.enabled ? undefined : { opacity: 0.55 }}>
                  <td className="text-right font-mono">{it.seq}</td>
                  <td className="whitespace-nowrap text-xs">{it.item_group || '—'}</td>
                  <td>
                    <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{it.name}</div>
                    {it.evidence_hint && <div className="mt-0.5 text-xs" style={{ color: 'var(--ew-secondary)' }}>📷 {it.evidence_hint}</div>}
                  </td>
                  <td className="max-w-md space-y-1 text-xs">
                    <div>{it.standard || '—'}</div>
                    {it.abnormal_guide && <div style={{ color: 'var(--ew-text-muted)' }}>异常处置：{it.abnormal_guide}</div>}
                  </td>
                  <td>{it.is_key ? <Pill tone="warning">关键</Pill> : ''}</td>
                  <td className="whitespace-nowrap text-xs">
                    {RESULT_TYPE_TEXT[it.result_type] ?? it.result_type}
                    {it.result_type === 'NUMBER' && <div style={{ color: 'var(--ew-text-muted)' }}>{it.range_min ?? '—'}～{it.range_max ?? '—'} {it.unit ?? ''}</div>}
                  </td>
                  <td className="whitespace-nowrap text-xs">{it.basis || '—'}</td>
                  <td><Pill tone={it.enabled ? 'success' : 'neutral'}>{it.enabled ? '启用' : '停用'}</Pill></td>
                  <td className="whitespace-nowrap text-right">
                    {canManage && (
                      <>
                        <button type="button" className="ew-btn-icon-sm" title="编辑" onClick={() => setEditing({ id: it.id, data: toInput(it) })}><Pencil size={14} /></button>
                        <button type="button" className="ml-2 text-xs underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => void toggle(it)}>{it.enabled ? '停用' : '启用'}</button>
                      </>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editing && d && (
        <Dialog
          isOpen
          onClose={() => !busy && setEditing(null)}
          title={`${editing.id ? '编辑' : '新增'}检查项 · ${DEVICE_CATEGORY_LABELS[(d.device_category ?? category) as DeviceCategory] ?? d.device_category} · ${CHECK_KIND_LABELS[(d.kind ?? kind) as CheckKind]}`}
          wide
          footer={
            <>
              <button type="button" className="ew-btn-outline" onClick={() => setEditing(null)} disabled={busy}>取消</button>
              <button type="button" className="ew-btn-primary" onClick={() => void save()} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
            </>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {editing.id && <Field label="序号"><input type="number" className="ew-input" value={d.seq ?? ''} onChange={(e) => setD({ seq: e.target.value === '' ? undefined : Number(e.target.value) })} /></Field>}
            <Field label="分组"><input className="ew-input" value={d.item_group ?? ''} onChange={(e) => setD({ item_group: e.target.value })} placeholder="如：电源环境、核心功能" /></Field>
            <Field label="检查项目" required className="sm:col-span-2"><input className="ew-input" value={d.name} onChange={(e) => setD({ name: e.target.value })} /></Field>
            <Field label="SOP 操作步骤与合格判定标准" hint="现场人员点开即可查看怎么查、怎样算合格" className="sm:col-span-2">
              <textarea className="ew-input ew-textarea" rows={3} value={d.standard ?? ''} onChange={(e) => setD({ standard: e.target.value })} placeholder="如：1. 目视检查电源线无挤压破损；2. 手触插头无异常温升，未私接插线板。" />
            </Field>
            <Field label="异常现场处置指引" hint="当现场判定异常时，提示一线人员如何规范处置" className="sm:col-span-2">
              <textarea className="ew-input ew-textarea" rows={2} value={d.abnormal_guide ?? ''} onChange={(e) => setD({ abnormal_guide: e.target.value })} placeholder="如：发现私接插线板当场协调改接墙插；插头过热立即断电并转现场维修工单。" />
            </Field>
            <Field label="建议留痕说明（可选）" hint="引导操作人在正常情况下也随手拍或记备注（不死板卡死提交）" className="sm:col-span-2">
              <input className="ew-input" value={d.evidence_hint ?? ''} onChange={(e) => setD({ evidence_hint: e.target.value })} placeholder="如：建议拍柜屏温湿度与参考温湿度计同框照" />
            </Field>
            <Field label="结果类型">
              <select className="ew-input" value={d.result_type} onChange={(e) => setD({ result_type: e.target.value as ResultType })}>
                {(Object.keys(RESULT_TYPE_TEXT) as ResultType[]).map((k) => <option key={k} value={k}>{RESULT_TYPE_TEXT[k]}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 pt-6 text-sm">
              <input type="checkbox" checked={Boolean(d.is_key)} onChange={(e) => setD({ is_key: e.target.checked })} />
              关键项（异常时必须转异常跟踪或维修工单）
            </label>
            {d.result_type === 'NUMBER' && (
              <>
                <Field label="合格下限"><input type="number" step="any" className="ew-input" value={d.range_min ?? ''} onChange={(e) => setD({ range_min: e.target.value })} /></Field>
                <Field label="合格上限"><input type="number" step="any" className="ew-input" value={d.range_max ?? ''} onChange={(e) => setD({ range_max: e.target.value })} /></Field>
                <Field label="单位"><input className="ew-input" value={d.unit ?? ''} onChange={(e) => setD({ unit: e.target.value })} placeholder="如：℃" /></Field>
              </>
            )}
            <Field label="依据文件 / SOP 编号"><input className="ew-input" value={d.basis ?? ''} onChange={(e) => setD({ basis: e.target.value })} placeholder="如：HW-SOP-04 / HW-BD-01" /></Field>
          </div>
        </Dialog>
      )}

      {editingSop && (
        <SopEditDialog
          category={category}
          kind={kind}
          initial={sop}
          onClose={() => setEditingSop(false)}
          onSaved={(saved) => { setSop(saved); setEditingSop(false); }}
        />
      )}
    </div>
  );
};

const SopEditDialog: React.FC<{
  category: DeviceCategory;
  kind: CheckKind;
  initial: SopGuide | null;
  onClose: () => void;
  onSaved: (s: SopGuide) => void;
}> = ({ category, kind, initial, onClose, onSaved }) => {
  const [sopCode, setSopCode] = useState(initial?.sop_code ?? `HW-SOP-${category}`);
  const [title, setTitle] = useState(initial?.title ?? `${DEVICE_CATEGORY_LABELS[category]}${CHECK_KIND_LABELS[kind]} SOP`);
  const [ver, setVer] = useState(initial?.version ?? 'V2.0');
  const [prep, setPrep] = useState(initial?.prep_notes ?? '');
  const [stepsText, setStepsText] = useState((initial?.steps ?? []).join('\n'));
  const [attId, setAttId] = useState<number | null>(initial?.attachment_id ?? null);
  const [attName, setAttName] = useState<string | null>(initial?.attachment_name ?? null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const steps = stepsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!sopCode.trim() || !title.trim()) return toast.error('请填写 SOP 编号与标题');
    if (steps.length === 0) return toast.error('请至少填写 1 条标准作业步骤（每行一条）');
    setBusy(true);
    try {
      const saved = await api.saveSopGuide({
        device_category: category,
        kind,
        sop_code: sopCode.trim(),
        title: title.trim(),
        version: ver.trim() || 'V1.0',
        prep_notes: prep.trim() || null,
        steps,
        attachment_id: attId,
      });
      toast.success('SOP 作业指导卡已保存');
      onSaved(saved);
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      isOpen
      wide
      onClose={() => !busy && onClose()}
      title={`配置 SOP 作业卡 · ${DEVICE_CATEGORY_LABELS[category]} · ${CHECK_KIND_LABELS[kind]}`}
      footer={
        <>
          <button type="button" className="ew-btn-outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="ew-btn-primary" onClick={() => void save()} disabled={busy}>{busy ? '保存中…' : '保存 SOP'}</button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="SOP 编号" required><input className="ew-input font-mono" value={sopCode} onChange={(e) => setSopCode(e.target.value)} /></Field>
        <Field label="版本号"><input className="ew-input font-mono" value={ver} onChange={(e) => setVer(e.target.value)} placeholder="如：V2.0" /></Field>
        <Field label="完整 SOP 附件（PDF / 图示）">
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            {attId ? (
              <>
                <AttachmentLink id={attId} label={attName ?? '已传 SOP 文档'} />
                <button type="button" className="underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => { setAttId(null); setAttName(null); }}>清除</button>
              </>
            ) : null}
            <UploadButton
              entityType="SITE_SETTING"
              entityId={1}
              kind="SOP_DOC"
              label={attId ? '更换文档' : '上传 SOP'}
              accept=".pdf,.docx,image/*"
              onUploaded={(items) => { const last = items[items.length - 1]; setAttId(last.id); setAttName(last.file_name); }}
            />
          </div>
        </Field>
        <Field label="SOP 标题" required className="sm:col-span-3"><input className="ew-input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="作业前准备与临床沟通注意事项" className="sm:col-span-3">
          <textarea className="ew-input ew-textarea" rows={2} value={prep} onChange={(e) => setPrep(e.target.value)} placeholder="如：到场先与科室确认无急诊取用；备好无尘布、参考温湿度计及现行操作卡。" />
        </Field>
        <Field label="标准作业步骤（每行一步，建议 3～6 步简明实用）" required className="sm:col-span-3">
          <textarea className="ew-input ew-textarea" rows={5} value={stepsText} onChange={(e) => setStepsText(e.target.value)} placeholder={'查供电与散热环境\n查门锁可靠落锁与操作卡在位\n实测开门取放与自动盘点准确\n核查后台申领同步与预警记录'} />
        </Field>
      </div>
    </Dialog>
  );
};

const toInput = (it: CheckItem): CheckItemInput => ({
  seq: it.seq, item_group: it.item_group, name: it.name, standard: it.standard, abnormal_guide: it.abnormal_guide ?? '', evidence_hint: it.evidence_hint ?? '',
  is_key: Boolean(it.is_key), result_type: it.result_type,
  unit: it.unit, range_min: it.range_min ?? '', range_max: it.range_max ?? '', basis: it.basis, enabled: Boolean(it.enabled),
});

// --------------------------------------------
// 计划规则 + 年度运维计划
// --------------------------------------------

/** 巡查养护是否需要院方确认（WP2）：默认不需要（驻场自己做，提交即完成）；需要时同一医院一批记录一次签名或一条短信。维修、验收的院方确认不受影响 */
const InspectionConfirmModeCard: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [setting, setSetting] = useState<InspectionConfirmModeSetting | null>(null);
  const [value, setValue] = useState<'BATCH' | 'NONE'>('NONE');
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();
  useEffect(() => {
    let cancelled = false;
    api.getInspectionConfirmMode()
      .then((s) => { if (!cancelled) { setSetting(s); setValue(s.value); } })
      .catch((e) => toast.error(errMsg(e, '加载院方确认设置失败')));
    return () => { cancelled = true; };
  }, [version]);
  const save = async () => {
    setBusy(true);
    try {
      const s = await api.saveInspectionConfirmMode(value);
      setSetting(s);
      toast.success('已保存，之后提交的巡查养护记录按新设置处理');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };
  if (!setting) return null;
  return (
    <div className="ew-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ew-section-title">巡查养护院方确认</h3>
        {canManage && <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy || value === setting.value} onClick={() => void save()}><Save size={14} />保存</button>}
      </div>
      <div className="flex flex-col gap-2 text-sm">
        {(Object.keys(setting.options) as Array<'BATCH' | 'NONE'>).map((k) => (
          <label key={k} className="inline-flex items-center gap-2">
            <input type="radio" disabled={!canManage} checked={value === k} onChange={() => setValue(k)} />{setting.options[k]}
          </label>
        ))}
      </div>
      <div className="ew-hint">
        巡查养护由我方驻场 / 工程师完成，默认不需要院方确认：记录提交即完成（记为“院方已确认”并注明“按设置无需院方确认”），考核看板第 36 项、月报“记录完整率”按已确认计。
        只影响之后提交的记录；已在等待确认的记录照常确认。维修工单、安装验收的院方确认不受影响。
        {setting.updated_at ? ` 最近修改：${setting.updated_by_name ?? ''} ${fmtTime(setting.updated_at)}` : ''}
      </div>
    </div>
  );
};

const PlanRulesPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [rules, setRules] = useState<PlanRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [year, setYear] = useState(new Date().getFullYear() + 1);
  const [annual, setAnnual] = useState<AnnualPlanView | null>(null);
  const version = useSiteVersion();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getPlanRules()
      .then((list) => { if (!cancelled) setRules(list.map((r) => ({ ...r, enabled: Boolean(r.enabled) }))); })
      .catch((e) => toast.error(errMsg(e, '加载计划规则失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version]);

  useEffect(() => {
    let cancelled = false;
    api.getAnnualPlan(year)
      .then((v) => { if (!cancelled) setAnnual(v); })
      .catch((e) => { if (!cancelled) { setAnnual(null); toast.error(errMsg(e, '加载年度计划失败')); } });
    return () => { cancelled = true; };
  }, [year, version]);

  const update = (i: number, patch: Partial<PlanRule>) => setRules((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const isNew = (r: PlanRule) => r.id == null;

  const save = async () => {
    const keys = new Set<string>();
    for (const r of rules) {
      const k = `${r.device_category}:${r.kind}`;
      if (keys.has(k)) return toast.error(`${categoryText(r.device_category)} · ${CHECK_KIND_LABELS[r.kind]} 重复，每个类别每种检查只能有一条规则`);
      keys.add(k);
    }
    setBusy(true);
    try {
      const saved = await api.savePlanRules(rules.map((r) => ({ ...r, generate_rule: r.generate_rule.trim(), due_rule: r.due_rule.trim(), enabled: Boolean(r.enabled) })));
      setRules(saved.map((r) => ({ ...r, enabled: Boolean(r.enabled) })));
      toast.success('计划规则已保存，下次生成计划时生效');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api.generateMaintenancePlans();
      toast.success(r.created ? `已生成 ${r.created} 条计划` : '本周期计划都已生成，没有新增');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    try {
      await api.downloadAnnualPlan(year);
    } catch (e) {
      toast.error(errMsg(e, '导出失败'));
    }
  };

  return (
    <div className="space-y-4">
      <InspectionConfirmModeCard canManage={canManage} />
      <div className="ew-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ew-section-title">计划规则</h3>
          {canManage && (
            <div className="flex gap-2">
              <button type="button" className="ew-btn-outline ew-btn-sm" disabled={busy} onClick={() => void generate()} title="系统每天 0:30 自动生成；改了规则或补投用设备后可手动执行一次">立即生成本期计划</button>
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setRules((prev) => [...prev, { device_category: 'ALL', kind: 'MONTHLY', frequency: 'MONTHLY', generate_rule: 'M1', due_rule: 'M25', enabled: true }])}>
                <Plus size={14} />新增规则
              </button>
              <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void save()}><Save size={14} />保存规则</button>
            </div>
          )}
        </div>
        <div className="ew-hint">
          生成日：M1＝每月 1 日；QEND_M1＝季末月（3、6、9、12 月）1 日；10-01＝每年 10 月 1 日。
          截止日：M25＝当月 25 日；MEND＝当月最后一个工作日；QEND_LAST_WORKDAY＝季末月最后一个工作日；12-15＝当年 12 月 15 日（遇非工作日提前）。
          某类别没有专门规则时用“全部类别”的规则；不要的规则请停用。计划只为试运行、在用的设备生成，执行人优先为运维档案的驻场人员（第一位），没有驻场时为默认工程师；本院驻场都可以执行。
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">设备类别</th>
                <th className="text-left">检查类别</th>
                <th className="text-left">频率</th>
                <th className="text-left">生成日</th>
                <th className="text-left">截止日</th>
                <th className="text-left">启用</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {loading || rules.length === 0 ? (
                <EmptyRow colSpan={7} loading={loading} text="没有计划规则" />
              ) : (
                rules.map((r, i) => (
                  <tr key={r.id ?? `new-${i}`}>
                    <td>
                      {isNew(r) && canManage ? (
                        <select className="ew-input" value={r.device_category} onChange={(e) => update(i, { device_category: e.target.value })}>
                          <option value="ALL">全部类别</option>
                          {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
                        </select>
                      ) : categoryText(r.device_category)}
                    </td>
                    <td>
                      {isNew(r) && canManage ? (
                        <select className="ew-input" value={r.kind} onChange={(e) => update(i, { kind: e.target.value as CheckKind })}>
                          {KIND_KEYS.filter((k) => k !== 'SPECIAL').map((k) => <option key={k} value={k}>{CHECK_KIND_LABELS[k]}</option>)}
                        </select>
                      ) : CHECK_KIND_LABELS[r.kind] ?? r.kind}
                    </td>
                    <td>
                      <select className="ew-input" disabled={!canManage} value={r.frequency} onChange={(e) => update(i, { frequency: e.target.value as PlanRule['frequency'] })}>
                        {Object.entries(FREQUENCY_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </td>
                    <td><input className="ew-input w-28 font-mono" disabled={!canManage} value={r.generate_rule} onChange={(e) => update(i, { generate_rule: e.target.value })} /></td>
                    <td><input className="ew-input w-44 font-mono" disabled={!canManage} value={r.due_rule} onChange={(e) => update(i, { due_rule: e.target.value })} /></td>
                    <td><input type="checkbox" disabled={!canManage} checked={Boolean(r.enabled)} onChange={(e) => update(i, { enabled: e.target.checked })} /></td>
                    <td className="text-right">
                      {isNew(r) && canManage && <button type="button" className="ew-btn-icon-sm" title="移除" onClick={() => setRules((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}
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
          <h3 className="ew-section-title">年度运维计划（HW-TZ-04，由计划规则自动排出）</h3>
          <div className="flex items-center gap-2">
            <select className="ew-input w-28" value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[0, 1, 2].map((d) => new Date().getFullYear() - 1 + d).map((y) => <option key={y} value={y}>{y} 年</option>)}
            </select>
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => void exportCsv()}><Download size={14} />导出 CSV</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                {['月份', '巡查', '维护保养 / 检查', '培训', '升级改造 / 其他重点工作', '责任人'].map((h) => <th key={h} className="text-left">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {!annual ? <EmptyRow colSpan={6} loading /> : annual.rows.map((row) => (
                <tr key={row[0]}>{row.map((c, j) => <td key={j} className={j === 0 ? 'font-medium' : 'text-xs'}>{c || '—'}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

// --------------------------------------------
// 安装验收测试项模板（HW-IMP-01 §8）：新建验收单复制模板，已建的验收单保留自己的副本
// --------------------------------------------

interface TestRow {
  key: number;
  code: string;
  name: string;
  content: string;
  /** 已保存过的编码不改（便于对照历史验收单） */
  saved: boolean;
}

const AcceptanceTestsPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [rows, setRows] = useState<TestRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();

  const load = (list: Array<{ code: string; name: string; content?: string }>) =>
    setRows(list.map((t, i) => ({ key: i, code: t.code, name: t.name, content: t.content ?? '', saved: true })));

  useEffect(() => {
    api.getAcceptanceTestTemplate().then(load).catch((e) => { setRows([]); toast.error(errMsg(e, '加载验收测试项失败')); });
  }, [version]);

  const update = (key: number, patch: Partial<TestRow>) => setRows((prev) => (prev ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => setRows((prev) => {
    const list = [...(prev ?? [])];
    const j = i + d;
    if (j < 0 || j >= list.length) return list;
    [list[i], list[j]] = [list[j], list[i]];
    return list;
  });

  const add = () => setRows((prev) => [...(prev ?? []), { key: Date.now(), code: '', name: '', content: '', saved: false }]);

  const save = async () => {
    const list = rows ?? [];
    if (list.length === 0) return toast.error('请至少设置一项验收测试');
    const bad = list.findIndex((r) => !r.name.trim());
    if (bad >= 0) return toast.error(`第 ${bad + 1} 项须填写测试项名称`);
    setBusy(true);
    try {
      load(await api.saveAcceptanceTestTemplate(list.map((r) => ({ code: r.code.trim(), name: r.name.trim(), content: r.content.trim() }))));
      toast.success('验收测试项已保存，新增项已自动生成全局唯一编码');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ew-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ew-section-title">安装验收测试项（HW-IMP-01 §8）</h3>
        {canManage && (
          <div className="flex gap-2">
            <button type="button" className="ew-btn-outline ew-btn-sm" onClick={add}><Plus size={14} />新增测试项</button>
            <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy || !rows} onClick={() => void save()}><Save size={14} />保存</button>
          </div>
        )}
      </div>
      <div className="ew-hint">新建验收单时复制这里的测试项；已建的验收单保留建单时的测试项，可在验收单内单独增删。每项结果为通过 / 不通过 / 不适用。</div>
      <table className="ew-table w-full text-sm">
        <thead>
          <tr><th className="text-left">编码</th><th className="text-left">测试项</th><th className="text-left">测试内容与标准</th><th /></tr>
        </thead>
        <tbody>
          {!rows || rows.length === 0 ? (
            <EmptyRow colSpan={4} loading={!rows} text="没有测试项" />
          ) : (
            rows.map((r, i) => (
              <tr key={r.key}>
                <td className="whitespace-nowrap font-mono text-xs" style={{ color: r.code ? 'var(--ew-text-secondary)' : 'var(--ew-text-muted)' }}>
                  {r.code || '自动生成'}
                </td>
                <td><input className="ew-input min-w-[8rem]" disabled={!canManage} value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} /></td>
                <td className="w-1/2"><textarea className="ew-input ew-textarea" rows={2} disabled={!canManage} value={r.content} onChange={(e) => update(r.key, { content: e.target.value })} /></td>
                <td className="whitespace-nowrap text-right">
                  {canManage && (
                    <>
                      <button type="button" className="ew-btn-icon-sm" title="上移" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                      <button type="button" className="ew-btn-icon-sm" title="下移" disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
                      <button type="button" className="ew-btn-icon-sm" title="删除" onClick={() => setRows((prev) => (prev ?? []).filter((x) => x.key !== r.key))}><Trash2 size={14} /></button>
                    </>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
};

// --------------------------------------------
// 维修时限与分级规则
// --------------------------------------------

const SLA_FIELDS: Array<{ key: keyof SlaConfig; label: string; unit: string; hint: string }> = [
  { key: 'response_hours', label: '有效响应时限', unit: '小时', hint: '自然时间；到期前 30 分钟提醒，超时升级运维负责人，再过 2 小时升级部门负责人' },
  { key: 'onsite_hours', label: '到场时限', unit: '小时', hint: '需要到场时；到期前 12 小时提醒，超时提醒运维负责人' },
  { key: 'close_workdays', label: '恢复后关闭', unit: '个工作日', hint: '恢复后等待院方确认关闭的期限' },
  { key: 'hold_alert_workdays', label: '挂起提醒', unit: '个工作日', hint: '挂起超过该时长提醒运维负责人' },
];

const RepairRulesPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [sla, setSla] = useState<Record<keyof SlaConfig, string>>({ response_hours: '', onsite_hours: '', close_workdays: '', hold_alert_workdays: '' });
  const [rules, setRules] = useState<RepairLevelRule[]>([]);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();

  useEffect(() => {
    api.getRepairSla()
      .then((c) => setSla({ response_hours: String(c.response_hours), onsite_hours: String(c.onsite_hours), close_workdays: String(c.close_workdays), hold_alert_workdays: String(c.hold_alert_workdays) }))
      .catch((e) => toast.error(errMsg(e, '加载维修时限失败')));
    api.getRepairLevelRules().then(setRules).catch((e) => toast.error(errMsg(e, '加载分级规则失败')));
  }, [version]);

  const saveSla = async () => {
    for (const f of SLA_FIELDS) if (!(Number(sla[f.key]) > 0)) return toast.error(`${f.label}必须大于 0`);
    setBusy(true);
    try {
      await api.saveRepairSla(Object.fromEntries(SLA_FIELDS.map((f) => [f.key, Number(sla[f.key])])) as Partial<SlaConfig>);
      toast.success('维修时限已保存');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const saveRules = async () => {
    const bad = rules.findIndex((r) => !r.device_category || !r.symptom.trim() || ![1, 2, 3].includes(Number(r.level)));
    if (bad >= 0) return toast.error(`第 ${bad + 1} 条规则须有设备类别、故障现象与级别`);
    setBusy(true);
    try {
      setRules(await api.saveRepairLevelRules(rules.map((r) => ({ ...r, symptom: r.symptom.trim(), level: Number(r.level) }))));
      toast.success('分级规则已保存');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };

  const update = (i: number, patch: Partial<RepairLevelRule>) => setRules((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-4">
      <div className="ew-card space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="ew-section-title">维修时限（HW-INC-01）</h3>
          {canManage && <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void saveSla()}><Save size={14} />保存时限</button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {SLA_FIELDS.map((f) => (
            <Field key={f.key} label={`${f.label}（${f.unit}）`} hint={`${f.hint}；默认 ${DEFAULT_SLA[f.key]}`}>
              <input type="number" min={0} step="any" className="ew-input" disabled={!canManage} value={sla[f.key]} onChange={(e) => setSla({ ...sla, [f.key]: e.target.value })} />
            </Field>
          ))}
        </div>
      </div>
      <div className="ew-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ew-section-title">分级预判规则（设备类别 + 故障现象）</h3>
          {canManage && (
            <div className="flex gap-2">
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setRules((prev) => [...prev, { device_category: 'ALL', symptom: '', level: 2 }])}><Plus size={14} />新增规则</button>
              <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void saveRules()}><Save size={14} />保存规则</button>
            </div>
          )}
        </div>
        <div className="ew-hint">报修时按规则预判级别，工程师可调整（原因必填）；“冒烟、异味、进水”恒为一级；未命中规则为二级。故障现象需与报修时选的现象文字一致。</div>
        <table className="ew-table w-full text-sm">
          <thead>
            <tr><th className="text-left">设备类别</th><th className="text-left">故障现象</th><th className="text-left">级别</th><th /></tr>
          </thead>
          <tbody>
            {rules.length === 0 ? <EmptyRow colSpan={4} text="没有分级规则" /> : rules.map((r, i) => (
              <tr key={i}>
                <td>
                  <select className="ew-input" disabled={!canManage} value={r.device_category} onChange={(e) => update(i, { device_category: e.target.value })}>
                    <option value="ALL">全部类别</option>
                    {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
                  </select>
                </td>
                <td><input className="ew-input" disabled={!canManage} value={r.symptom} onChange={(e) => update(i, { symptom: e.target.value })} /></td>
                <td>
                  <select className="ew-input" disabled={!canManage} value={r.level} onChange={(e) => update(i, { level: Number(e.target.value) })}>
                    {([1, 2, 3] as RepairLevel[]).map((l) => <option key={l} value={l}>{REPAIR_LEVEL_LABELS[l]}</option>)}
                  </select>
                </td>
                <td className="text-right">{canManage && <button type="button" className="ew-btn-icon-sm" title="删除" onClick={() => setRules((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// --------------------------------------------
// 考核评分项（HW-BD-11）
// --------------------------------------------

const ExamItemsPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [items, setItems] = useState<ExamItem[]>([]);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();
  useEffect(() => {
    api.getExamItems().then(setItems).catch((e) => toast.error(errMsg(e, '加载考核评分项失败')));
  }, [version]);
  const total = useMemo(() => items.reduce((s, it) => s + Number(it.full_score || 0), 0), [items]);
  const update = (i: number, patch: Partial<ExamItem>) => setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, ...patch } : it)));
  const save = async () => {
    if (items.some((it) => !it.name.trim() || !(Number(it.full_score) > 0))) return toast.error('每项须填写项目名称和大于 0 的满分');
    if (total !== 100) return toast.error(`各项满分合计须为 100（当前 ${total}）`);
    setBusy(true);
    try {
      setItems(await api.saveExamItems(items.map((it) => ({ ...it, code: it.code.trim(), name: it.name.trim(), full_score: Number(it.full_score) }))));
      toast.success('考核评分项已保存，新增项已自动生成全局唯一编码');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="ew-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ew-section-title">实操考核评分项（讲师打分 / 批量考核）</h3>
          {canManage && (
            <div className="flex gap-2">
              <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => setItems((prev) => [...prev, { code: '', name: '', full_score: 10, is_key: false }])}><Plus size={14} />新增评分项</button>
              <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => void save()}><Save size={14} />保存</button>
            </div>
          )}
        </div>
        <div className="ew-hint">合格 = 总分 ≥ 80 且关键项全部通过（单项得分 ≥ 该项满分的 60%）。各项满分合计须为 100。</div>
        <table className="ew-table w-full text-sm">
          <thead>
            <tr><th className="text-left">编码</th><th className="text-left">项目</th><th className="text-right">满分</th><th className="text-left">关键项</th><th /></tr>
          </thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap font-mono text-xs" style={{ color: it.code ? 'var(--ew-text-secondary)' : 'var(--ew-text-muted)' }}>
                  {it.code || '自动生成'}
                </td>
                <td><input className="ew-input" disabled={!canManage} value={it.name} onChange={(e) => update(i, { name: e.target.value })} /></td>
                <td className="text-right"><input type="number" min={1} className="ew-input w-24 text-right" disabled={!canManage} value={it.full_score} onChange={(e) => update(i, { full_score: Number(e.target.value) })} /></td>
                <td><input type="checkbox" disabled={!canManage} checked={it.is_key} onChange={(e) => update(i, { is_key: e.target.checked })} /></td>
                <td className="text-right">{canManage && <button type="button" className="ew-btn-icon-sm" title="删除" onClick={() => setItems((prev) => prev.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2} className="text-right font-medium">合计</td>
              <td className="text-right font-mono" style={{ color: total === 100 ? 'var(--ew-text-primary)' : 'var(--ew-error)' }}>{total}</td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>

      <QuizQuestionsPanel canManage={canManage} />
    </div>
  );
};

const QuizQuestionsPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [filterCat, setFilterCat] = useState<string>('');
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ code: string; device_category: DeviceCategory | 'ALL'; question: string; optionsText: string; answer_index: number; explanation: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useSiteVersion();

  useEffect(() => {
    api.getQuizQuestions().then(setQuestions).catch((e) => toast.error(errMsg(e, '加载随堂题库失败')));
  }, [version]);

  const openEdit = (idx: number | null) => {
    if (idx === null) {
      setEditingIdx(-1);
      setDraft({ code: '', device_category: (filterCat as DeviceCategory | 'ALL') || 'ALL', question: '', optionsText: '', answer_index: 0, explanation: '' });
    } else {
      const q = questions[idx];
      setEditingIdx(idx);
      setDraft({ code: q.code, device_category: q.device_category, question: q.question, optionsText: q.options.join('\n'), answer_index: q.answer_index, explanation: q.explanation ?? '' });
    }
  };

  const persistAll = async (next: QuizQuestion[]) => {
    setBusy(true);
    try {
      const saved = await api.saveQuizQuestions(next);
      setQuestions(saved);
      setEditingIdx(null);
      setDraft(null);
      toast.success('随堂考核题库已保存');
    } catch (e) {
      toast.error(errMsg(e, '保存题库失败'));
    } finally {
      setBusy(false);
    }
  };

  const applyDraft = () => {
    if (!draft) return;
    const options = draft.optionsText.split(/\r?\n/).map((o) => o.trim()).filter(Boolean);
    if (!draft.question.trim()) return toast.error('请填写题目内容');
    if (options.length < 2 || options.length > 6) return toast.error('每题请填写 2～6 个选项（每行一个选项）');
    if (draft.answer_index < 0 || draft.answer_index >= options.length) return toast.error('请选择正确的标准答案序号');
    const item: QuizQuestion = {
      code: draft.code,
      device_category: draft.device_category,
      question: draft.question.trim(),
      options,
      answer_index: draft.answer_index,
      explanation: draft.explanation.trim() || null,
    };
    const next = editingIdx === -1 ? [...questions, item] : questions.map((q, i) => (i === editingIdx ? item : q));
    void persistAll(next);
  };

  const removeAt = (idx: number) => {
    if (questions.length <= 1) return toast.error('至少保留 1 道考题');
    if (!window.confirm('确认删除这道随堂考题？')) return;
    void persistAll(questions.filter((_, i) => i !== idx));
  };

  const visible = questions.map((q, idx) => ({ q, idx })).filter(({ q }) => !filterCat || q.device_category === filterCat);
  const draftOptions = draft ? draft.optionsText.split(/\r?\n/).map((o) => o.trim()).filter(Boolean) : [];

  return (
    <div className="ew-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ew-section-title">扫码随堂 SOP 考核题库（参训人手机签到后可选作答，自动判分留存答卷）</h3>
        <div className="flex flex-wrap items-center gap-2">
          <select className="ew-input w-44" value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
            <option value="">全部类别（{questions.length} 题）</option>
            <option value="ALL">通用安全与应急</option>
            {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
          </select>
          {canManage && <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => openEdit(null)}><Plus size={14} />新增考题</button>}
        </div>
      </div>
      <div className="ew-hint">新建培训时系统按培训勾选的“设备类别”自动匹配专项题 + 通用题（每次最多抽取 8 题，约 1 分钟答完）；参训人也可由讲师现场实操考核打分，两者不冲突。</div>
      <div className="overflow-x-auto">
        <table className="ew-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">适用类别</th>
              <th className="text-left">题目与选项（绿标为正确答案）</th>
              <th className="text-left">SOP 要点解析</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <EmptyRow colSpan={4} text="该类别暂无随堂考题" />
            ) : (
              visible.map(({ q, idx }) => (
                <tr key={q.code || idx}>
                  <td className="whitespace-nowrap text-xs">
                    <Pill tone={q.device_category === 'ALL' ? 'info' : 'neutral'}>
                      {q.device_category === 'ALL' ? '通用必知' : DEVICE_CATEGORY_LABELS[q.device_category as DeviceCategory] ?? q.device_category}
                    </Pill>
                  </td>
                  <td className="space-y-1">
                    <div className="font-medium" style={{ color: 'var(--ew-text-primary)' }}>{q.question}</div>
                    <div className="space-y-0.5 text-xs" style={{ color: 'var(--ew-text-secondary)' }}>
                      {q.options.map((opt, oi) => (
                        <div key={oi} style={oi === q.answer_index ? { color: 'var(--ew-success, #16a34a)', fontWeight: 600 } : undefined}>
                          {String.fromCharCode(65 + oi)}. {opt}{oi === q.answer_index ? ' ✓' : ''}
                        </div>
                      ))}
                    </div>
                  </td>
                  <td className="max-w-xs text-xs" style={{ color: 'var(--ew-text-muted)' }}>{q.explanation || '—'}</td>
                  <td className="whitespace-nowrap text-right">
                    {canManage && (
                      <>
                        <button type="button" className="ew-btn-icon-sm" title="编辑" disabled={busy} onClick={() => openEdit(idx)}><Pencil size={14} /></button>
                        <button type="button" className="ew-btn-icon-sm ml-1" title="删除" disabled={busy} onClick={() => removeAt(idx)}><Trash2 size={14} /></button>
                      </>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {draft && (
        <Dialog
          isOpen
          wide
          onClose={() => !busy && setDraft(null)}
          title={editingIdx === -1 ? '新增随堂 SOP 考题' : '编辑随堂 SOP 考题'}
          footer={
            <>
              <button type="button" className="ew-btn-outline" onClick={() => setDraft(null)} disabled={busy}>取消</button>
              <button type="button" className="ew-btn-primary" onClick={applyDraft} disabled={busy}>{busy ? '保存中…' : '保存考题'}</button>
            </>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="适用设备类别">
              <select className="ew-input" value={draft.device_category} onChange={(e) => setDraft({ ...draft, device_category: e.target.value as DeviceCategory | 'ALL' })}>
                <option value="ALL">通用安全与应急（所有设备培训通用）</option>
                {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
              </select>
            </Field>
            <Field label="标准答案">
              <select className="ew-input" value={draft.answer_index} onChange={(e) => setDraft({ ...draft, answer_index: Number(e.target.value) })}>
                {(draftOptions.length ? draftOptions : ['选项 A', '选项 B']).map((o, i) => (
                  <option key={i} value={i}>{String.fromCharCode(65 + i)}. {o.slice(0, 28)}</option>
                ))}
              </select>
            </Field>
            <Field label="题干" required className="sm:col-span-2">
              <input className="ew-input" value={draft.question} onChange={(e) => setDraft({ ...draft, question: e.target.value })} placeholder="如：诊断试剂智能柜发出超温报警时，首要处置是什么？" />
            </Field>
            <Field label="选项（每行一个选项，2～6 项）" required className="sm:col-span-2">
              <textarea className="ew-input ew-textarea" rows={4} value={draft.optionsText} onChange={(e) => setDraft({ ...draft, optionsText: e.target.value })} placeholder={'先按静音继续使用\n确认持续超温后立即将试剂转移至合格备用冷藏设备并扫码报修\n自行调高温度报警上限'} />
            </Field>
            <Field label="SOP 要点解析（交卷后展示给参训人巩固记忆）" className="sm:col-span-2">
              <input className="ew-input" value={draft.explanation} onChange={(e) => setDraft({ ...draft, explanation: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  );
};

// --------------------------------------------
// 应急制度（第 37 项）
// --------------------------------------------

const EmergencyPanel: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [plan, setPlan] = useState<EmergencyPlanSetting | null>(null);
  const version = useSiteVersion();
  useEffect(() => {
    api.getEmergencyPlan().then(setPlan).catch((e) => toast.error(errMsg(e, '加载应急制度失败')));
  }, [version]);
  const saveId = async (id: number | null) => {
    try {
      setPlan(await api.saveEmergencyPlan(id));
      toast.success(id ? '应急制度已更新' : '已清除');
    } catch (e) {
      toast.error(errMsg(e, '保存失败'));
    }
  };
  return (
    <div className="ew-card space-y-3">
      <h3 className="ew-section-title">应急制度（HW-INC-01）</h3>
      <div className="ew-hint">考核第 37 项“应急与报修”要求已上传应急制度文件；未上传时该项判为不达标。</div>
      {plan === null ? (
        <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>加载中…</div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {plan.attachment_id ? (
            <>
              <AttachmentLink id={plan.attachment_id} label={plan.file_name ?? '应急制度'} />
              <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>上传于 {fmtTime(plan.uploaded_at)}</span>
            </>
          ) : (
            <Pill tone="danger">未上传</Pill>
          )}
          {canManage && (
            <>
              <UploadButton entityType="SITE_SETTING" entityId={1} kind="EMERGENCY_PLAN" label={plan.attachment_id ? '上传新版本' : '上传应急制度'} accept=".pdf,.docx,image/*"
                onUploaded={(items) => void saveId(items[items.length - 1].id)} />
              {plan.attachment_id && <button type="button" className="text-xs underline" style={{ color: 'var(--ew-tertiary)' }} onClick={() => void saveId(null)}>清除</button>}
            </>
          )}
        </div>
      )}
    </div>
  );
};
