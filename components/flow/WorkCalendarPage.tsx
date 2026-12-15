import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CalendarCheck2, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { api } from '../../services/api';
import { useCan } from '../../store/useStore';
import { chinaHolidaysForYear } from '../../shared/domain/chinaHolidays';
import type { WorkCalendarView } from '../../types';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
type DayOverride = { is_workday: boolean; remark: string | null };
const pad = (n: number) => String(n).padStart(2, '0');

/** 工作日历：每日工作时段、默认工作日、节假日与调休（S2 需求 8.1） */
export const WorkCalendarPage: React.FC = () => {
  const canEdit = useCan(['system.config.manage', 'flow.config.manage']);
  const [cal, setCal] = useState<WorkCalendarView | null>(null);
  const [segments, setSegments] = useState<Array<[string, string]>>([]);
  const [workdays, setWorkdays] = useState<number[]>([]);
  const [overrides, setOverrides] = useState<Record<string, DayOverride | null>>({});
  const overrideEntries = () => Object.entries(overrides) as Array<[string, DayOverride | null]>;
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return { y: d.getFullYear(), m: d.getMonth() + 1 };
  });
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, []);

  const load = async () => {
    const view = await api.getWorkCalendar();
    setCal(view);
    setSegments(view.segments);
    setWorkdays(view.workdays);
    setOverrides(Object.fromEntries(view.days.map((d) => [d.date, { is_workday: d.is_workday, remark: d.remark }])));
  };

  useEffect(() => {
    load().catch((e) => toast.error(e.message));
  }, []);

  const isoWeekday = (date: string) => {
    const [y, m, d] = date.split('-').map(Number);
    const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return w === 0 ? 7 : w;
  };
  const isWork = (date: string) => {
    const o = overrides[date];
    return o ? o.is_workday : workdays.includes(isoWeekday(date));
  };

  /** 点一天：默认 → 放假 / 调休上班（与默认相反）→ 恢复默认 */
  const toggleDay = (date: string) => {
    if (!canEdit) return;
    setOverrides((prev) => {
      const next = { ...prev };
      if (prev[date]) next[date] = null;
      else next[date] = { is_workday: !workdays.includes(isoWeekday(date)), remark: null };
      return next;
    });
  };

  const days = useMemo(() => {
    const first = new Date(Date.UTC(month.y, month.m - 1, 1));
    const count = new Date(Date.UTC(month.y, month.m, 0)).getUTCDate();
    const lead = (first.getUTCDay() + 6) % 7;
    return [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month.y}-${pad(month.m)}-${pad(i + 1)}`)];
  }, [month]);

  const save = async () => {
    setSaving(true);
    try {
      const original = new Map<string, WorkCalendarView['days'][number]>((cal?.days ?? []).map((d) => [d.date, d]));
      const changedDays = overrideEntries()
        .filter(([date, o]) => {
          const was = original.get(date);
          if (!o) return Boolean(was);
          return !was || was.is_workday !== o.is_workday || (was.remark ?? null) !== (o.remark ?? null);
        })
        .map(([date, o]) => ({ date, is_workday: o ? o.is_workday : null, remark: o?.remark ?? null }));
      await api.saveWorkCalendar({ segments, workdays, days: changedDays });
      toast.success('工作日历已保存，之后到达的环节按新日历计算截止时间');
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const special = useMemo(
    () =>
      (overrideEntries().filter(([date, o]) => o && date.startsWith(`${month.y}-`)) as Array<[string, DayOverride]>)
        .sort(([a], [b]) => a.localeCompare(b)),
    [overrides, month.y]
  );
  const yearPreset = useMemo(() => chinaHolidaysForYear(month.y), [month.y]);

  const restoreStatutoryHolidays = async () => {
    if (!canEdit || yearPreset.length === 0) return;
    setImporting(true);
    try {
      await api.importWorkCalendar(yearPreset);
      toast.success(`已同步 ${month.y} 年中国法定节假日与调休安排（共 ${yearPreset.length} 天）`);
      await load();
    } catch (e: any) {
      toast.error(e.message || '导入法定节假日失败');
    } finally {
      setImporting(false);
    }
  };
  const dailyHours = segments.reduce((sum, [s, e]) => {
    const [sh, sm] = s.split(':').map(Number);
    const [eh, em] = e.split(':').map(Number);
    return sum + Math.max(0, eh * 60 + em - sh * 60 - sm) / 60;
  }, 0);

  return (
    <div className="space-y-5">
      <div>
        <div className="ew-kicker">工作日历</div>
        <h1 className="ew-page-title">工作日历</h1>
        <p className="ew-page-subtitle">合同流程的“工作小时 / 工作日”时限按这里计算：午休、周末、节假日不计时，调休上班计时。</p>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="ew-card space-y-4">
          <div>
            <div className="ew-label">每日工作时段（每天 {Math.round(dailyHours * 10) / 10} 小时，即 1 个工作日）</div>
            <div className="mt-2 space-y-2">
              {segments.map(([s, e], i) => (
                <div key={i} className="flex items-center gap-2">
                  <div className="min-w-0 flex-1"><input type="time" className="ew-input" disabled={!canEdit} value={s} onChange={(ev) => setSegments(segments.map((x, j) => (j === i ? [ev.target.value, x[1]] : x)))} /></div>
                  <span>～</span>
                  <div className="min-w-0 flex-1"><input type="time" className="ew-input" disabled={!canEdit} value={e} onChange={(ev) => setSegments(segments.map((x, j) => (j === i ? [x[0], ev.target.value] : x)))} /></div>
                  {canEdit && segments.length > 1 && <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => setSegments(segments.filter((_, j) => j !== i))}><X size={14} /></button>}
                </div>
              ))}
              {canEdit && <button className="ew-btn-outline ew-btn-sm" onClick={() => setSegments([...segments, ['19:00', '21:00']])}><Plus size={14} />添加时段</button>}
            </div>
          </div>
          <div>
            <div className="ew-label">默认工作日</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {WEEKDAYS.map((w, i) => (
                <label key={w} className="flex items-center gap-1 text-sm">
                  <input type="checkbox" disabled={!canEdit} checked={workdays.includes(i + 1)} onChange={(e) => setWorkdays(e.target.checked ? [...workdays, i + 1].sort() : workdays.filter((d) => d !== i + 1))} />{w}
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="ew-label mb-0">{month.y} 年节假日与调休（{special.length} 天）</div>
              {canEdit && yearPreset.length > 0 && (
                <button
                  type="button"
                  className="ew-btn-outline ew-btn-sm text-xs"
                  disabled={importing}
                  onClick={() => void restoreStatutoryHolidays()}
                  title={`一键补齐或恢复 ${month.y} 年国务院公布的法定节假日与调休安排`}
                >
                  <CalendarCheck2 size={13} />
                  {importing ? '同步中…' : `同步 ${month.y} 法定节假日`}
                </button>
              )}
            </div>
            <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
              {special.length === 0 ? (
                <div className="py-3 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                  {month.y} 年暂无特殊节假日或调休记录。
                </div>
              ) : (
                special.map(([date, o]) => (
                  <div key={date} className="flex items-center gap-2 text-sm">
                    <button
                      type="button"
                      className="font-mono hover:underline"
                      onClick={() => setMonth({ y: Number(date.slice(0, 4)), m: Number(date.slice(5, 7)) })}
                      title="点击定位到该月"
                    >
                      {date}
                    </button>
                    <span className={`ew-pill whitespace-nowrap ${o!.is_workday ? 'ew-pill-info' : 'ew-pill-warning'}`}>{o!.is_workday ? '调休上班' : '放假'}</span>
                    <input className="ew-input" disabled={!canEdit} placeholder="备注，如 国庆" value={o!.remark ?? ''} onChange={(e) => setOverrides({ ...overrides, [date]: { is_workday: o.is_workday, remark: e.target.value || null } })} />
                    {canEdit && <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => setOverrides({ ...overrides, [date]: null })}><X size={14} /></button>}
                  </div>
                ))
              )}
            </div>
          </div>
          {canEdit && <button className="ew-btn-primary w-full justify-center" disabled={saving} onClick={save}>{saving ? '保存中…' : '保存工作日历'}</button>}
        </div>

        <div className="ew-card xl:col-span-2">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => setMonth((p) => (p.m === 1 ? { y: p.y - 1, m: 12 } : { y: p.y, m: p.m - 1 }))}><ChevronLeft size={16} /></button>
              <button
                type="button"
                className="ew-btn-outline ew-btn-sm text-xs"
                onClick={() => {
                  const d = new Date();
                  setMonth({ y: d.getFullYear(), m: d.getMonth() + 1 });
                }}
              >
                今天
              </button>
            </div>
            <div className="font-semibold text-[var(--ew-text-primary)]">{month.y} 年 {month.m} 月</div>
            <button className="ew-btn-outline ew-btn-icon-sm" onClick={() => setMonth((p) => (p.m === 12 ? { y: p.y + 1, m: 1 } : { y: p.y, m: p.m + 1 }))}><ChevronRight size={16} /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs text-[var(--ew-text-muted)]">
            {WEEKDAYS.map((w) => <div key={w} className="py-1">{w}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {days.map((date, i) => {
              if (!date) return <div key={`blank-${i}`} />;
              const work = isWork(date);
              const o = overrides[date];
              const isToday = date === todayStr;
              return (
                <button
                  key={date}
                  type="button"
                  onClick={() => toggleDay(date)}
                  title={o ? `${o.is_workday ? '调休上班' : '放假'}${o.remark ? `：${o.remark}` : ''}` : work ? '工作日' : '休息日'}
                  className="flex h-14 flex-col items-center justify-center rounded-lg text-sm"
                  style={{
                    background: o ? (o.is_workday ? 'var(--ew-secondary-tint)' : 'var(--ew-tertiary-tint)') : work ? 'var(--ew-surface-low)' : 'transparent',
                    color: work ? 'var(--ew-text-primary)' : 'var(--ew-text-muted)',
                    border: isToday ? '1.5px solid var(--ew-primary)' : '1px solid var(--ew-outline-soft)',
                    cursor: canEdit ? 'pointer' : 'default',
                  }}
                >
                  <span className="font-medium">{Number(date.slice(8))}</span>
                  <span className="max-w-full truncate px-1 text-[10px]">{o ? (o.is_workday ? o.remark || '调休上班' : o.remark || '放假') : work ? '' : '休'}</span>
                </button>
              );
            })}
          </div>
          {canEdit && <p className="ew-hint mt-3">点日期在“放假 / 调休上班”与默认之间切换，保存后生效。</p>}
        </div>
      </div>
    </div>
  );
};
