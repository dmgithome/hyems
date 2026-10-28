import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ClipboardPaste, Download, FileUp, History, RefreshCw, Upload } from 'lucide-react';
import { api } from '../../services/api';
import {
  columnTitle,
  IMPORT_ACTION_LABELS,
  IMPORT_MAX_ROWS,
  OPENING_IMPORT_KINDS,
  parseDelimited,
  rowsFromMatrix,
  type ImportBatch,
  type ImportCommitResult,
  type ImportKind,
  type ImportKindView,
  type ImportPreviewResult,
  type ImportRowResult,
  type SourceRow,
} from '../../shared/domain/openingImport';
import { FilterChips, PageHeader, Pill, errMsg, fmtTime } from '../warehouse/common';

// --------------------------------------------
// 期初数据导入（WP3）：按推荐顺序逐类导入；每类：下载模板 → 上传 .xlsx / .csv 或粘贴从 Excel 复制的单元格
// → 预览逐行标错（红色错误、黄色提示）→ 没有错误才能导入（整批成功或整批不写）→ 导入记录
// --------------------------------------------

type RowFilter = 'all' | 'error' | 'warning';
const MAX_SHOWN = 500;

interface Loaded {
  source: string;
  fileName: string | null;
  rows: SourceRow[];
  headerFound: boolean;
  unknownHeaders: string[];
  missingRequired: string[];
}

const actionTone = (r: ImportRowResult) => (r.errors.length ? 'danger' : r.action === 'CREATE' ? 'success' : r.action === 'UPDATE' ? 'info' : 'neutral');

const rowStyle = (r?: ImportRowResult): React.CSSProperties | undefined => {
  if (!r) return undefined;
  if (r.errors.length) return { background: 'color-mix(in oklab, var(--destructive) 9%, transparent)' };
  if (r.warnings.length) return { background: 'color-mix(in oklab, var(--warning) 12%, transparent)' };
  return undefined;
};

export const OpeningImportPage: React.FC = () => {
  const [kinds, setKinds] = useState<ImportKindView[]>([]);
  const [kind, setKind] = useState<ImportKind>('products');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [paste, setPaste] = useState('');
  const [filter, setFilter] = useState<RowFilter>('all');
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const def = useMemo(() => kinds.find((k) => k.kind === kind) ?? (OPENING_IMPORT_KINDS.find((k) => k.kind === kind) as ImportKindView), [kinds, kind]);

  const loadKinds = useCallback(() => {
    api.getImportKinds().then(setKinds).catch((e) => toast.error(errMsg(e, '加载导入类别失败')));
  }, []);
  const loadBatches = useCallback(() => {
    api.getImportBatches().then(setBatches).catch(() => setBatches([]));
  }, []);
  useEffect(() => {
    loadKinds();
    loadBatches();
  }, [loadKinds, loadBatches]);

  const reset = () => {
    setLoaded(null);
    setPreview(null);
    setFilter('all');
  };

  const switchKind = (k: ImportKind) => {
    if (k === kind) return;
    if (loaded && !window.confirm('当前预览的数据尚未导入，切换类别后将清空，继续吗？')) return;
    setKind(k);
    reset();
    setResult(null);
    setPaste('');
  };

  const runPreview = async (next: Loaded) => {
    setLoaded(next);
    setPreview(null);
    setResult(null);
    setFilter('all');
    if (next.rows.length === 0) {
      toast.error('没有读到数据行');
      return;
    }
    if (next.rows.length > IMPORT_MAX_ROWS) {
      toast.error(`一次最多导入 ${IMPORT_MAX_ROWS} 行，请分批`);
      return;
    }
    setPreviewing(true);
    try {
      const p = await api.previewImport(kind, next.rows);
      setPreview(p);
      if (p.summary.error_rows > 0) setFilter('error');
    } catch (e) {
      toast.error(errMsg(e, '预览失败'));
    } finally {
      setPreviewing(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const r = await api.parseImportFile(kind, file);
      await runPreview({ source: `文件：${file.name}`, fileName: file.name, rows: r.rows, headerFound: r.header_found, unknownHeaders: r.unknown_headers, missingRequired: r.missing_required });
    } catch (e) {
      toast.error(errMsg(e, '读取文件失败'));
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const onPaste = async () => {
    if (!paste.trim()) {
      toast.error('请先粘贴从 Excel 复制的单元格');
      return;
    }
    const r = rowsFromMatrix(def, parseDelimited(paste, '\t'));
    await runPreview({ source: '粘贴', fileName: null, rows: r.rows, headerFound: r.header_found, unknownHeaders: r.unknown_headers, missingRequired: r.missing_required });
  };

  const commit = async () => {
    if (!loaded || !preview) return;
    const s = preview.summary;
    const text = `导入 ${s.total} 行「${def.label}」：新增 ${s.create}、更新 ${s.update}、跳过 ${s.skip}${s.warning_rows ? `（${s.warning_rows} 行有提示）` : ''}。整批写入，导入后不能撤销（错了用冲红、冲销或修改更正）。继续吗？`;
    if (!window.confirm(text)) return;
    setCommitting(true);
    try {
      const r = await api.commitImport(kind, loaded.rows, loaded.fileName);
      setResult(r);
      setLoaded(null);
      setPreview(null);
      setPaste('');
      toast.success(`已导入 ${r.summary.total} 行`);
      loadKinds();
      loadBatches();
    } catch (e) {
      toast.error(errMsg(e, '导入失败，未写入任何数据'));
      // 数据可能在预览后变化：重新预览显示最新的逐行结果
      void runPreview(loaded);
    } finally {
      setCommitting(false);
    }
  };

  const resultsByRow = useMemo(() => new Map((preview?.results ?? []).map((r) => [r.row_no, r])), [preview]);
  const shownRows = useMemo(() => {
    if (!loaded) return [];
    const rows = loaded.rows.filter((row) => {
      const r = resultsByRow.get(row.row_no);
      if (filter === 'error') return Boolean(r?.errors.length);
      if (filter === 'warning') return Boolean(r && !r.errors.length && r.warnings.length);
      return true;
    });
    return rows;
  }, [loaded, resultsByRow, filter]);

  const s = preview?.summary;
  const canCommit = Boolean(preview && s && s.total > 0 && s.error_rows === 0 && !previewing && !committing);

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="opening data"
        title="期初数据导入"
        subtitle="新系统上线时录入现有数据：物料、合作伙伴与医院、在库设备、数量库存、未执行完的合同、医院在用设备。每类先预览、逐行检查，全部无误才一次导入（整批成功或整批不写）。"
      />

      <div className="grid gap-5 lg:grid-cols-[18rem_1fr]">
        {/* 类别（推荐顺序） */}
        <div className="min-w-0 space-y-3">
          <div className="ew-banner text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
            请按顺序导入：后面的数据引用前面的（如在库设备引用物料与仓库，医院在用设备引用医院与销售合同）。仓库与库位请先在「仓库与库位」中建好。
          </div>
          <div className="ew-card overflow-hidden p-0">
            {(kinds.length ? kinds : (OPENING_IMPORT_KINDS as ImportKindView[])).map((k, i) => (
              <button
                key={k.kind}
                type="button"
                className="block w-full px-3 py-2.5 text-left text-sm transition-colors hover:bg-[var(--accent)]"
                style={{ background: k.kind === kind ? 'var(--accent)' : undefined, borderTop: i ? '1px solid var(--border)' : undefined }}
                onClick={() => switchKind(k.kind)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={k.kind === kind ? 'font-semibold' : 'font-medium'}>{k.order}. {k.label}</span>
                  {k.last_batch && <Pill tone="success">已导入</Pill>}
                </div>
                <div className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                  {k.last_batch ? `最近：${fmtTime(k.last_batch.created_at)}，${k.last_batch.row_count} 行` : `依赖：${k.depends}`}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* 当前类别（min-w-0：宽表格在卡片内横向滚动，不撑开页面） */}
        <div className="min-w-0 space-y-4">
          <div className="ew-card space-y-3 p-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
              <div>
                <h3 className="ew-section-title">{def.order}. {def.label}</h3>
                <p className="mt-1 text-sm" style={{ color: 'var(--ew-text-secondary)' }}>{def.summary}</p>
                <p className="mt-1 text-xs" style={{ color: 'var(--ew-text-muted)' }}>依赖：{def.depends}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="ew-btn-outline" onClick={() => api.downloadImportTemplate(kind).catch((e) => toast.error(errMsg(e, '下载模板失败')))}>
                  <Download size={16} />下载模板
                </button>
                <button type="button" className="ew-btn-primary" onClick={() => fileInput.current?.click()} disabled={previewing || committing}>
                  <FileUp size={16} />上传文件
                </button>
                <input ref={fileInput} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {def.columns.map((c) => (
                <span key={c.key} className="ew-chip" title={[c.note, c.example ? `示例：${c.example}` : ''].filter(Boolean).join('；')}>
                  {columnTitle(c)}
                </span>
              ))}
            </div>
            <label className="block">
              <span className="ew-label">或粘贴：在 Excel 中选中单元格（含表头行）复制后粘贴到这里；没有表头时按模板列顺序读取</span>
              <textarea
                className="ew-textarea font-mono text-xs"
                rows={5}
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder={def.columns.map((c) => columnTitle(c)).join('\t')}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="ew-btn-outline" onClick={() => void onPaste()} disabled={previewing || committing}>
                <ClipboardPaste size={16} />读取粘贴内容并预览
              </button>
              {loaded && (
                <button type="button" className="ew-btn-outline" onClick={() => void runPreview(loaded)} disabled={previewing || committing}>
                  <RefreshCw size={16} />重新预览
                </button>
              )}
              {loaded && (
                <button type="button" className="ew-btn-subtle" onClick={reset} disabled={committing}>清空</button>
              )}
            </div>
          </div>

          {result && (
            <div className="ew-card space-y-1 p-4 text-sm">
              <div className="font-medium" style={{ color: 'var(--success)' }}>
                已导入「{def.label}」{result.summary.total} 行：新增 {result.summary.create}、更新 {result.summary.update}、跳过 {result.summary.skip}（批次 #{result.batch_id}）
              </div>
              {result.doc_nos.length > 0 && <div style={{ color: 'var(--ew-text-secondary)' }}>库存单据：{result.doc_nos.join('、')}</div>}
            </div>
          )}

          {loaded && (
            <div className="ew-card space-y-3 p-4">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
                  {loaded.source}，{loaded.rows.length} 行{!loaded.headerFound && '（未识别到表头，按模板列顺序读取）'}
                  {previewing && '，检查中…'}
                </div>
                <button type="button" className="ew-btn-primary" onClick={() => void commit()} disabled={!canCommit}>
                  <Upload size={16} />{committing ? '导入中…' : '导入'}
                </button>
              </div>
              {(loaded.missingRequired.length > 0 || loaded.unknownHeaders.length > 0) && (
                <div className="ew-banner ew-banner-warning space-y-0.5">
                  {loaded.missingRequired.length > 0 && <div>缺少必填列：{loaded.missingRequired.join('、')}</div>}
                  {loaded.unknownHeaders.length > 0 && <div>以下列不认识，已忽略：{loaded.unknownHeaders.join('、')}</div>}
                </div>
              )}
              {s && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Pill tone="neutral">共 {s.total} 行</Pill>
                  <Pill tone="success">新增 {s.create}</Pill>
                  <Pill tone="info">更新 {s.update}</Pill>
                  {s.skip > 0 && <Pill tone="neutral">跳过 {s.skip}</Pill>}
                  {s.error_rows > 0 ? <Pill tone="danger">{s.error_rows} 行有错误</Pill> : <Pill tone="success">没有错误</Pill>}
                  {s.warning_rows > 0 && <Pill tone="warning">{s.warning_rows} 行有提示</Pill>}
                  {s.error_rows > 0 && <span className="ew-error-text">请在 Excel 中改正后重新上传或粘贴；有错误时不能导入。</span>}
                </div>
              )}
              {preview && (
                <FilterChips<RowFilter>
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'all', label: '全部', count: loaded.rows.length },
                    { value: 'error', label: '有错误', count: s?.error_rows ?? 0 },
                    { value: 'warning', label: '仅提示', count: s?.warning_rows ?? 0 },
                  ]}
                />
              )}
              <div className="overflow-x-auto" style={{ maxHeight: '60vh' }}>
                <table className="ew-table w-full text-sm">
                  <thead>
                    <tr>
                      <th className="text-right">行号</th>
                      <th>结果</th>
                      <th style={{ minWidth: '16rem' }}>问题 / 说明</th>
                      {def.columns.map((c) => (
                        <th key={c.key}>{columnTitle(c)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.slice(0, MAX_SHOWN).map((row) => {
                      const r = resultsByRow.get(row.row_no);
                      return (
                        <tr key={row.row_no} style={rowStyle(r)}>
                          <td className="text-right font-mono">{row.row_no}</td>
                          <td>{r ? <Pill tone={actionTone(r)}>{r.errors.length ? '错误' : IMPORT_ACTION_LABELS[r.action]}</Pill> : '—'}</td>
                          <td className="text-xs">
                            {r?.errors.map((m, i) => <div key={`e${i}`} style={{ color: 'var(--destructive)' }}>{m}</div>)}
                            {r?.warnings.map((m, i) => <div key={`w${i}`} style={{ color: 'var(--warning)' }}>{m}</div>)}
                            {r?.info && <div style={{ color: 'var(--ew-text-muted)' }}>{r.info}</div>}
                          </td>
                          {def.columns.map((c) => (
                            <td key={c.key} className="whitespace-nowrap">{row.values[c.key] || ''}</td>
                          ))}
                        </tr>
                      );
                    })}
                    {shownRows.length === 0 && (
                      <tr>
                        <td colSpan={def.columns.length + 3} className="ew-table-empty">没有符合条件的行</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {shownRows.length > MAX_SHOWN && <div className="ew-hint">只显示前 {MAX_SHOWN} 行；可筛选“有错误”的行查看。</div>}
            </div>
          )}

          <div className="ew-card space-y-3 p-4">
            <h3 className="ew-section-title flex items-center gap-2"><History size={16} />导入记录</h3>
            <div className="overflow-x-auto">
              <table className="ew-table w-full text-sm">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>类别</th>
                    <th>文件</th>
                    <th className="text-right">行数</th>
                    <th className="text-right">新增 / 更新 / 跳过</th>
                    <th>库存单据</th>
                    <th>操作人</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="ew-table-empty">还没有导入记录</td>
                    </tr>
                  ) : (
                    batches.map((b) => (
                      <tr key={b.id}>
                        <td className="whitespace-nowrap text-xs">{fmtTime(b.created_at)}</td>
                        <td className="whitespace-nowrap">{b.kind_label}</td>
                        <td className="max-w-[14rem] truncate" title={b.file_name ?? ''}>{b.file_name || '粘贴'}</td>
                        <td className="text-right font-mono">{b.row_count}</td>
                        <td className="text-right font-mono">{b.created_count} / {b.updated_count} / {b.skipped_count}</td>
                        <td className="font-mono text-xs">{b.doc_nos.join('、') || '—'}</td>
                        <td className="whitespace-nowrap">{b.operator || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
