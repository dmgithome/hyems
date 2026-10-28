import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Download, FileArchive } from 'lucide-react';
import { api } from '../../services/api';
import { ASSESSMENT_ITEMS, CELL_STATUS_LABELS, type AssessmentCell, type CellStatus } from '../../shared/domain/assessment';
import type { AssessmentBoard } from '../../types';
import { Dialog, EmptyRow, errMsg, Field, PageHeader, Pill, TerminalSelect, useSiteVersion, useTerminals } from './common';

// --------------------------------------------
// 考核看板（S6 需求 17、18.2）：终端客户 × 评分项 29～38，证据齐全 / 有缺口 / 不达标 / 未开展，点开看缺什么；
// 证据包（按评分项分文件夹的 ZIP）；台账导出 HW-TZ-01～03。只取系统中真实发生的记录，缺口如实显示。
// --------------------------------------------

const TONE: Record<CellStatus, 'success' | 'warning' | 'danger' | 'neutral'> = { OK: 'success', GAP: 'warning', FAIL: 'danger', NOT_STARTED: 'neutral' };
const LEDGERS: Array<{ code: 'hw-tz-01' | 'hw-tz-02' | 'hw-tz-03'; label: string }> = [
  { code: 'hw-tz-01', label: 'HW-TZ-01 巡查维护台账' },
  { code: 'hw-tz-02', label: 'HW-TZ-02 故障闭环台账' },
  { code: 'hw-tz-03', label: 'HW-TZ-03 培训考核台账' },
];

export const AssessmentPage: React.FC = () => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [terminalId, setTerminalId] = useState<number | null>(null);
  const [board, setBoard] = useState<AssessmentBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [cell, setCell] = useState<{ terminal: string; terminalId: number; cell: AssessmentCell } | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const loadedTerminals = useTerminals();
  const version = useSiteVersion();
  // 只有报表权限时取不到运维档案列表，用看板里的医院
  const [boardTerminals, setBoardTerminals] = useState<Array<{ id: number; name: string }>>([]);
  const terminals = loadedTerminals.length ? loadedTerminals : boardTerminals;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getAssessmentBoard({ from: from || undefined, to: to || undefined, terminal_customer_id: terminalId })
      .then((b) => {
        if (cancelled) return;
        setBoard(b);
        if (!terminalId) setBoardTerminals(b.rows.map((r) => ({ id: r.terminal_customer_id, name: r.terminal_customer_name })));
      })
      .catch((e) => toast.error(errMsg(e, '加载考核看板失败')))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [from, to, terminalId, version]);

  const period = board?.period;
  const run = async (key: string, fn: () => Promise<void>) => {
    setDownloading(key);
    try {
      await fn();
    } catch (e) {
      toast.error(errMsg(e, '导出失败'));
    } finally {
      setDownloading(null);
    }
  };
  const evidence = (tid: number) => run(`ev-${tid}`, () => api.downloadEvidence({ terminal_customer_id: tid, from: period?.from, to: period?.to }));
  const ledger = (code: 'hw-tz-01' | 'hw-tz-02' | 'hw-tz-03') => run(code, () => api.downloadLedger(code, { from: period?.from, to: period?.to, terminal_customer_id: terminalId }));

  const items = board?.items ?? ASSESSMENT_ITEMS;
  const summary = (status: CellStatus) => board?.rows.reduce((n, r) => n + r.cells.filter((c) => c.status === status).length, 0) ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="assessment board"
        title="考核看板"
        subtitle="《SPD 运营质量评价体系》第 29～38 项：只取系统中真实发生的记录，缺口如实显示。默认期间为截至上月的最近 12 个月。"
      />
      <div className="ew-card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="开始月份"><input type="month" className="ew-input w-44" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="结束月份"><input type="month" className="ew-input w-44" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="医院"><div className="w-64"><TerminalSelect value={terminalId} onChange={setTerminalId} terminals={terminals} /></div></Field>
          {period && <span className="pb-2 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>期间：{period.from} 至 {period.to}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>台账导出（期间同上{terminalId ? '，仅所选医院' : '，全部医院'}）：</span>
          {LEDGERS.map((l) => (
            <button key={l.code} type="button" className="ew-btn-outline ew-btn-sm" disabled={downloading != null} onClick={() => void ledger(l.code)}>
              <Download size={14} />{downloading === l.code ? '导出中…' : l.label}
            </button>
          ))}
        </div>
        {board && (
          <div className="flex flex-wrap gap-2 text-xs">
            {(Object.keys(CELL_STATUS_LABELS) as CellStatus[]).map((s) => <Pill key={s} tone={TONE[s]}>{CELL_STATUS_LABELS[s]} {summary(s)}</Pill>)}
          </div>
        )}
      </div>
      <div className="ew-card overflow-x-auto p-0">
        <table className="ew-table w-full text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 text-left" style={{ background: 'var(--ew-surface-low)' }}>医院</th>
              {items.map((i) => <th key={i.no} className="text-center" title={i.name}>{i.no}<div className="font-normal normal-case tracking-normal">{i.name}</div></th>)}
              <th />
            </tr>
          </thead>
          <tbody>
            {loading || !board || board.rows.length === 0 ? (
              <EmptyRow colSpan={items.length + 2} loading={loading} text="没有有设备或档案的医院" />
            ) : (
              board.rows.map((r) => (
                <tr key={r.terminal_customer_id}>
                  <td className="sticky left-0 whitespace-nowrap font-medium" style={{ background: 'var(--ew-surface)', color: 'var(--ew-text-primary)' }}>{r.terminal_customer_name}</td>
                  {items.map((i) => {
                    const c = r.cells.find((x) => x.item === i.no);
                    return (
                      <td key={i.no} className="text-center">
                        {c ? (
                          <button type="button" onClick={() => setCell({ terminal: r.terminal_customer_name, terminalId: r.terminal_customer_id, cell: c })} title={c.missing.join('\n') || CELL_STATUS_LABELS[c.status]}>
                            <Pill tone={TONE[c.status]}>{CELL_STATUS_LABELS[c.status]}</Pill>
                          </button>
                        ) : '—'}
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap text-right">
                    <button type="button" className="ew-btn-outline ew-btn-sm" disabled={downloading != null} onClick={() => void evidence(r.terminal_customer_id)}>
                      <FileArchive size={14} />{downloading === `ev-${r.terminal_customer_id}` ? '打包中…' : '导出证据包'}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {cell && (
        <Dialog
          isOpen
          onClose={() => setCell(null)}
          title={`${cell.terminal} · 第 ${cell.cell.item} 项 ${items.find((i) => i.no === cell.cell.item)?.name ?? ''}`}
          footer={
            <>
              <button type="button" className="ew-btn-outline" disabled={downloading != null} onClick={() => void evidence(cell.terminalId)}><FileArchive size={16} />导出该院证据包</button>
              <button type="button" className="ew-btn-primary" onClick={() => setCell(null)}>关闭</button>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <Pill tone={TONE[cell.cell.status]}>{CELL_STATUS_LABELS[cell.cell.status]}</Pill>
            {cell.cell.missing.length === 0 ? (
              <div style={{ color: 'var(--ew-text-secondary)' }}>证据齐全。</div>
            ) : (
              <>
                <div style={{ color: 'var(--ew-text-secondary)' }}>缺少：</div>
                <ul className="list-disc space-y-1 pl-5" style={{ color: 'var(--ew-text-primary)' }}>
                  {cell.cell.missing.map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              </>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
};
