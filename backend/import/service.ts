// --------------------------------------------
// 期初数据导入（WP3）服务：模板、读取上传文件、预览（逐行标错）、整批导入（一个事务，全部成功或全部不写）、导入记录
// 规则（列定义、格式校验、合同分组）在 shared/domain/openingImport.ts；这里查库判断引用与冲突，并经各业务入口写库：
// 库存只经库存账 postStockDocument；合同经合同创建与流程引擎（importApproved）；收付款、发票写记录后由聚合重算。
// --------------------------------------------
import type Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { roundCurrencyAmount, validateProductPayload } from '../../shared/domain/business';
import { validateTrackModeChange, WAREHOUSE_TYPE_LABELS, type WarehouseType } from '../../shared/domain/inventory';
import {
  columnTitle,
  contractGroupErrors,
  DEFAULT_COMPANY_TYPE_OPTIONS,
  groupContractRows,
  IMPORT_MAX_ROWS,
  importKindDef,
  INSTALLED_STATUS_OPTIONS,
  normalizeImportRow,
  OPENING_IMPORT_KINDS,
  parseDelimited,
  rowsFromMatrix,
  splitNames,
  summarizeImport,
  type ImportData,
  type ImportKind,
  type ImportKindDef,
  type ImportOption,
  type ImportRowResult,
  type NormalizedRow,
  type SourceRow,
} from '../../shared/domain/openingImport';
import { DEPT_TYPE_LABELS, deviceWarrantyEnd } from '../../shared/domain/siteOps';
import { localDate } from '../../shared/domain/workCalendar';
import { purchaseContractCreateSchema, salesContractCreateSchema } from '../../shared/schemas/contract';
import { actorId, actorName, validateContractOwner } from '../auth';
import { FlowError, nowIso } from '../flow/common';
import type { FlowEngine } from '../flow/engine';
import type { MaintenanceService } from '../site/maintenance';
import type { ProfileService } from '../site/profiles';
import type { Ledger, LedgerLine } from '../warehouse/ledger';

type ContractKind = 'PURCHASE' | 'SALES';

export interface ImportDeps {
  ledger: Ledger;
  profiles: ProfileService;
  maintenance: MaintenanceService;
  flow: FlowEngine;
  /** 新建合同（草稿），与 POST /api/{purchase|sales}-contracts 同一套校验与写入 */
  createContract(type: ContractKind, body: Record<string, unknown>): number;
  /** 由收付款、发票记录重算合同聚合值 */
  syncAggregates(type: ContractKind, id: number): void;
  log(entity: 'PURCHASE_CONTRACT' | 'SALES_CONTRACT' | 'DEVICE', id: number, description: string): void;
}

interface Item {
  row: SourceRow;
  n: NormalizedRow;
  res: ImportRowResult;
}

interface Analysis {
  def: ImportKindDef;
  items: Item[];
  /** 各类数据写库所需的已解析内容 */
  plan: any[];
}

interface WriteResult {
  doc_nos: string[];
  /** 事务提交后执行（合同流程重新判断、生成巡查计划） */
  after?: () => void;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v));

const PRODUCT_FIELDS = ['model_name', 'material_attribute', 'track_mode', 'unit', 'device_category', 'manufacturer', 'standard_price', 'specs', 'description'] as const;
const COMPANY_FIELDS = ['contact_name', 'contact_phone', 'unified_social_credit_code', 'address', 'invoice_info', 'payment_info', 'notes'] as const;

/** Excel 单元格值 → 文本（日期按 YYYY-MM-DD，公式取结果，富文本拼接） */
function cellToString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`;
  }
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    const o = v as any;
    if (Array.isArray(o.richText)) return o.richText.map((r: any) => r.text ?? '').join('');
    if ('result' in o) return cellToString(o.result);
    if ('formula' in o || 'sharedFormula' in o) return '';
    if ('text' in o) return cellToString(o.text);
    if ('error' in o) return '';
  }
  return String(v);
}

/** CSV 文本：UTF-8（含 BOM）；有乱码时按 GB18030（Excel 中文版默认另存的 CSV） */
function decodeCsv(buf: Buffer): string {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gb18030').decode(buf);
  } catch {
    return utf8;
  }
}

export class ImportRowsError extends FlowError {}

export class ImportService {
  constructor(private db: Database.Database, private deps: ImportDeps) {}

  // ==========================================================
  // 类别与模板
  // ==========================================================
  def(kind: string): ImportKindDef {
    const def = importKindDef(kind);
    if (!def) throw new FlowError(404, '导入类别不存在');
    return def;
  }

  /** 企业类型取 COMPANY_TYPE 字典（标签可能被改过）；默认标签与“医院”也认 */
  private companyTypeOptions(): ImportOption[] {
    const rows = this.db.prepare(`SELECT id, label FROM enum_items WHERE type_code = 'COMPANY_TYPE' ORDER BY rowid`).all() as Array<{ id: string; label: string }>;
    if (rows.length === 0) return DEFAULT_COMPANY_TYPE_OPTIONS;
    return rows.map((r) => {
      const fallback = DEFAULT_COMPANY_TYPE_OPTIONS.find((o) => o.code === r.id);
      const aliases = [...(fallback && fallback.label !== r.label ? [fallback.label] : []), ...(fallback?.aliases ?? [])];
      return { code: r.id, label: r.label, aliases: aliases.length ? aliases : undefined };
    });
  }

  private optionOverrides(def: ImportKindDef): Record<string, ImportOption[]> {
    return def.kind === 'partners' ? { type_code: this.companyTypeOptions() } : {};
  }

  /** 列定义（枚举选项按字典覆盖）与最近一次导入 */
  kinds() {
    return OPENING_IMPORT_KINDS.map((def) => {
      const overrides = this.optionOverrides(def);
      const last = this.db.prepare('SELECT id, file_name, row_count, created_at, operator FROM import_batches WHERE kind = ? ORDER BY id DESC LIMIT 1').get(def.kind) ?? null;
      return { ...def, columns: def.columns.map((c) => ({ ...c, options: overrides[c.key] ?? c.options })), last_batch: last };
    });
  }

  /** 模板：表头一行（编码类列为文本格式、枚举列下拉）；第二个工作表“说明”列出各列说明与示例 */
  async template(kind: string): Promise<{ buffer: Buffer; fileName: string }> {
    const def = this.def(kind);
    const overrides = this.optionOverrides(def);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'hyems';
    wb.created = new Date();
    const ws = wb.addWorksheet(def.sheet, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = def.columns.map((c) => ({
      header: columnTitle(c),
      key: c.key,
      width: Math.min(40, Math.max(12, columnTitle(c).length * 2 + 6)),
      style: c.asText ? { numFmt: '@' } : c.type === 'date' ? { numFmt: 'yyyy-mm-dd' } : {},
    }));
    const header = ws.getRow(1);
    header.font = { bold: true };
    header.alignment = { vertical: 'middle' };
    def.columns.forEach((c, i) => {
      const cell = header.getCell(i + 1);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.required ? 'FFFDE2E1' : 'FFEFEFEF' } };
      cell.note = c.note || columnTitle(c);
    });
    const lastRow = IMPORT_MAX_ROWS + 1;
    def.columns.forEach((c, i) => {
      if (c.type !== 'enum') return;
      const labels = (overrides[c.key] ?? c.options ?? []).map((o) => o.label);
      const col = ws.getColumn(i + 1).letter;
      (ws as any).dataValidations.add(`${col}2:${col}${lastRow}`, {
        type: 'list', allowBlank: true, formulae: [`"${labels.join(',')}"`],
        showErrorMessage: true, errorStyle: 'warning', errorTitle: '不在可选值内', error: `可选：${labels.join(' / ')}`,
      });
    });

    const notes = wb.addWorksheet('说明');
    notes.columns = [{ width: 18 }, { width: 8 }, { width: 14 }, { width: 60 }, { width: 28 }];
    const order = OPENING_IMPORT_KINDS.map((k) => `${k.order}. ${k.label}`).join('  ');
    const intro = [
      [`期初数据导入：${def.label}`],
      [def.summary],
      [`依赖：${def.depends}`],
      [`推荐顺序（后面的数据引用前面的）：${order}`],
      ['填写说明：在“' + def.sheet + '”工作表第二行起逐行填写；表头不要改动（列顺序可以调整）；带 * 的列必填；空行自动忽略。也可以在导入页面直接粘贴从 Excel 复制的单元格（含表头行）。'],
      [],
    ];
    intro.forEach((r) => notes.addRow(r));
    notes.getRow(1).font = { bold: true, size: 13 };
    const head = notes.addRow(['列名', '必填', '格式', '说明', '示例']);
    head.font = { bold: true };
    const typeText = (c: (typeof def.columns)[number]) =>
      c.type === 'date' ? '日期' : c.type === 'number' ? '数字' : c.type === 'enum' ? `可选：${(overrides[c.key] ?? c.options ?? []).map((o) => o.label).join(' / ')}` : c.type === 'ref' ? '名称 / 编码' : c.asText ? '文本' : '文本';
    for (const c of def.columns) {
      const r = notes.addRow([c.header, c.required ? '是' : '', typeText(c), c.note, c.example ?? '']);
      r.alignment = { wrapText: true, vertical: 'top' };
    }
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return { buffer, fileName: `期初导入模板-${def.label}.xlsx` };
  }

  // ==========================================================
  // 读取上传文件（不写库）
  // ==========================================================
  async parseFile(kind: string, file: { originalname?: string; buffer: Buffer } | undefined) {
    const def = this.def(kind);
    if (!file?.buffer?.length) throw new FlowError(400, '请选择文件');
    const name = String(file.originalname || '').toLowerCase();
    let matrix: unknown[][];
    if (name.endsWith('.csv')) {
      matrix = parseDelimited(decodeCsv(file.buffer), ',');
    } else if (name.endsWith('.xlsx')) {
      const wb = new ExcelJS.Workbook();
      try {
        await wb.xlsx.load(file.buffer as any);
      } catch {
        throw new FlowError(400, '文件无法读取，请确认是 .xlsx 格式（旧版 .xls 请另存为 .xlsx 或 .csv）');
      }
      const sheets = wb.worksheets.filter((s) => s.name !== '说明');
      const ws = sheets.find((s) => s.name === def.sheet) ?? sheets[0];
      if (!ws) throw new FlowError(400, '文件中没有工作表');
      matrix = Array.from({ length: ws.rowCount }, () => [] as unknown[]);
      ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        const values = row.values as unknown[];
        matrix[rowNumber - 1] = (Array.isArray(values) ? values.slice(1) : []).map(cellToString);
      });
    } else {
      throw new FlowError(400, '只支持 .xlsx 或 .csv 文件');
    }
    const parsed = rowsFromMatrix(def, matrix);
    if (parsed.rows.length > IMPORT_MAX_ROWS) throw new FlowError(400, `一次最多导入 ${IMPORT_MAX_ROWS} 行，请分批`);
    return { kind: def.kind, file_name: file.originalname ?? null, ...parsed };
  }

  // ==========================================================
  // 预览与导入
  // ==========================================================
  private inputRows(def: ImportKindDef, body: any): SourceRow[] {
    const raw = body?.rows;
    if (!Array.isArray(raw)) throw new FlowError(400, '请提供要导入的行');
    if (raw.length > IMPORT_MAX_ROWS) throw new FlowError(400, `一次最多导入 ${IMPORT_MAX_ROWS} 行，请分批`);
    const keys = def.columns.map((c) => c.key);
    return raw.map((r: any, i: number) => {
      const src = r && typeof r === 'object' && r.values && typeof r.values === 'object' ? r.values : r ?? {};
      const values: Record<string, string> = {};
      for (const k of keys) values[k] = str(src[k]);
      const rowNo = Number(r?.row_no);
      return { row_no: Number.isInteger(rowNo) && rowNo > 0 ? rowNo : i + 2, values };
    });
  }

  preview(kind: string, body: any) {
    const def = this.def(kind);
    const a = this.analyze(def, this.inputRows(def, body));
    const results = a.items.map((it) => it.res);
    return { kind: def.kind, results, summary: summarizeImport(results) };
  }

  commit(kind: string, body: any) {
    const def = this.def(kind);
    const rows = this.inputRows(def, body);
    const fileName = str(body?.file_name).slice(0, 200) || null;
    let out: any = null;
    let after: (() => void) | undefined;
    this.db.transaction(() => {
      const a = this.analyze(def, rows);
      const results = a.items.map((it) => it.res);
      const summary = summarizeImport(results);
      if (summary.total === 0) throw new FlowError(400, '没有可导入的行');
      if (summary.error_rows > 0) throw new ImportRowsError(400, `有 ${summary.error_rows} 行有错误，未导入任何数据`, { results, summary });
      const batchId = Number(this.db.prepare(`
        INSERT INTO import_batches (kind, file_name, row_count, created_count, updated_count, skipped_count, warning_count, operator, operator_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(def.kind, fileName, summary.total, summary.create, summary.update, summary.skip, summary.warning_rows, actorName(), actorId(), nowIso()).lastInsertRowid);
      const w = this.write(def.kind, a, batchId, fileName);
      this.db.prepare('UPDATE import_batches SET doc_nos = ? WHERE id = ?').run(w.doc_nos.length ? w.doc_nos.join(',') : null, batchId);
      after = w.after;
      out = { batch_id: batchId, kind: def.kind, summary, results, doc_nos: w.doc_nos };
    })();
    // 已提交：后续判断失败不影响导入结果（调度会再次处理）
    try {
      after?.();
    } catch (e) {
      console.error('期初导入后续处理失败', e);
    }
    return out;
  }

  batches(kind?: string | null) {
    const rows = kind
      ? this.db.prepare('SELECT * FROM import_batches WHERE kind = ? ORDER BY id DESC LIMIT 100').all(kind)
      : this.db.prepare('SELECT * FROM import_batches ORDER BY id DESC LIMIT 100').all();
    return (rows as any[]).map((r) => ({ ...r, kind_label: importKindDef(r.kind)?.label ?? r.kind, doc_nos: r.doc_nos ? String(r.doc_nos).split(',') : [] }));
  }

  // ==========================================================
  // 逐行分析（预览与导入共用；导入时在同一事务内重新分析）
  // ==========================================================
  private analyze(def: ImportKindDef, rows: SourceRow[]): Analysis {
    const overrides = this.optionOverrides(def);
    const items: Item[] = rows.map((row) => {
      const n = normalizeImportRow(def, row.values, overrides);
      return { row, n, res: { row_no: row.row_no, action: 'CREATE', key: '', errors: [...n.errors], warnings: [...n.warnings] } };
    });
    const a: Analysis = { def, items, plan: [] };
    switch (def.kind) {
      case 'products': this.analyzeProducts(a); break;
      case 'partners': this.analyzePartners(a); break;
      case 'stock_serial': this.analyzeStockSerial(a); break;
      case 'stock_qty': this.analyzeStockQty(a); break;
      case 'contracts': this.analyzeContracts(a); break;
      case 'installed': this.analyzeInstalled(a); break;
    }
    return a;
  }

  private write(kind: ImportKind, a: Analysis, batchId: number, fileName: string | null): WriteResult {
    switch (kind) {
      case 'products': return this.writeProducts(a);
      case 'partners': return this.writePartners(a);
      case 'stock_serial': return this.writeStockSerial(a, batchId, fileName);
      case 'stock_qty': return this.writeStockQty(a, batchId, fileName);
      case 'contracts': return this.writeContracts(a, batchId);
      case 'installed': return this.writeInstalled(a, batchId, fileName);
    }
  }

  // ---------------- 查找 ----------------
  private productsByCode(): Map<string, any> {
    const rows = this.db.prepare('SELECT * FROM products').all() as any[];
    return new Map(rows.filter((p) => p.model_code).map((p) => [String(p.model_code).trim(), p]));
  }

  private productHasStock(productId: number): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM devices WHERE product_model_id = ? LIMIT 1').get(productId) ||
      this.db.prepare('SELECT 1 FROM stock_balances WHERE product_id = ? AND quantity <> 0 LIMIT 1').get(productId) ||
      this.db.prepare('SELECT 1 FROM stock_document_lines WHERE product_model_id = ? LIMIT 1').get(productId)
    );
  }

  private companiesNamed(name: string, type: string): any[] {
    return this.db.prepare('SELECT * FROM companies WHERE name = ? AND type_code = ? ORDER BY id').all(name, type) as any[];
  }

  private typeLabel(code: string) {
    return this.companyTypeOptions().find((o) => o.code === code)?.label ?? code;
  }

  /** 用户：手机号或姓名（姓名重名时须填手机号），须在职 */
  private findUser(text: string): { id?: number; name?: string; error?: string } {
    const t = str(text);
    let rows = this.db.prepare('SELECT id, display_name, status FROM users WHERE mobile = ?').all(t) as any[];
    if (rows.length === 0) rows = this.db.prepare('SELECT id, display_name, status FROM users WHERE display_name = ?').all(t) as any[];
    if (rows.length === 0) return { error: `用户“${t}”不存在（填手机号或姓名）` };
    if (rows.length > 1) return { error: `用户“${t}”有重名，请填手机号` };
    if (rows[0].status !== 'ACTIVE') return { error: `用户“${t}”已停用` };
    return { id: rows[0].id, name: rows[0].display_name };
  }

  private findWarehouse(text: string): any {
    return this.db.prepare('SELECT * FROM warehouses WHERE code = ? OR name = ? ORDER BY (code = ?) DESC, id LIMIT 1').get(text, text, text);
  }

  /** 期初库存放入的仓库、库位（在途、待检不能直接放；不计入可用的仓库提示） */
  private resolvePlace(whText: string, binText: string, res: ImportRowResult): { warehouse_id: number; bin_id: number; name: string } | null {
    const w = this.findWarehouse(whText);
    if (!w) {
      res.errors.push(`仓库“${whText}”不存在（填仓库名称或编码）`);
      return null;
    }
    let ok = true;
    if (w.status !== 'ACTIVE') {
      res.errors.push(`仓库“${w.name}”已停用`);
      ok = false;
    } else if (w.type === 'IN_TRANSIT' || w.type === 'INSPECTION') {
      res.errors.push(`${w.name}（${WAREHOUSE_TYPE_LABELS[w.type as WarehouseType]}）不能直接放期初库存`);
      ok = false;
    } else if (!w.counts_available) {
      res.warnings.push(`${w.name}（${WAREHOUSE_TYPE_LABELS[w.type as WarehouseType]}）不计入可用库存`);
    }
    let binId = 0;
    if (binText) {
      const b = this.db.prepare('SELECT * FROM warehouse_bins WHERE warehouse_id = ? AND code = ?').get(w.id, binText) as any;
      if (!b) {
        res.errors.push(`库位“${binText}”不在${w.name}`);
        ok = false;
      } else if (b.status !== 'ACTIVE') {
        res.errors.push(`库位“${binText}”已停用`);
        ok = false;
      } else binId = b.id;
    }
    return ok ? { warehouse_id: w.id, bin_id: binId, name: w.name } : null;
  }

  private snConflict(sn: string): string | null {
    const d = this.db.prepare('SELECT model_name, status_id, status_name FROM devices WHERE serial_number = ?').get(sn) as any;
    return d ? `SN 已存在（${d.model_name || '未知物料'}，${d.status_name || d.status_id}）` : null;
  }

  /** 文件内重复：返回第一次出现的行号 */
  private dupTracker() {
    const seen = new Map<string, number>();
    return (key: string, rowNo: number): number | null => {
      if (!key) return null;
      const first = seen.get(key);
      if (first !== undefined) return first;
      seen.set(key, rowNo);
      return null;
    };
  }

  // ==========================================================
  // 1. 物料
  // ==========================================================
  private analyzeProducts(a: Analysis) {
    const products = this.productsByCode();
    const dup = this.dupTracker();
    const labels = Object.fromEntries(a.def.columns.map((c) => [c.key, c.header]));
    for (const it of a.items) {
      const d = it.n.data;
      const code = str(d.model_code);
      it.res.key = code;
      if (!code) continue;
      const first = dup(code, it.row.row_no);
      if (first) it.res.errors.push(`型号编码与第 ${first} 行重复`);
      const ex = products.get(code);
      if (ex) {
        it.res.action = 'UPDATE';
        const attr = d.material_attribute ?? ex.material_attribute ?? 'FINISHED';
        const track = d.track_mode ?? ex.track_mode ?? 'SERIAL';
        if (d.track_mode && d.track_mode !== (ex.track_mode || 'SERIAL')) {
          for (const v of validateTrackModeChange({ material_attribute: attr as string, track_mode: ex.track_mode }, d.track_mode, this.productHasStock(ex.id))) it.res.errors.push(v.message);
        } else if (attr === 'FINISHED' && track === 'QUANTITY') {
          it.res.errors.push('按数量管理的物料不能设为成品');
        }
        const changes = PRODUCT_FIELDS.filter((k) => d[k] !== null && d[k] !== undefined && String(d[k]) !== str(ex[k]));
        if (changes.length === 0) {
          it.res.action = 'SKIP';
          it.res.info = '与现有物料一致';
        } else it.res.info = `更新：${changes.map((k) => labels[k]).join('、')}`;
        a.plan.push({ it, existing: ex, changes });
      } else {
        for (const v of validateProductPayload({ model_name: d.model_name, model_code: code, standard_price: d.standard_price ?? 0, material_attribute: d.material_attribute ?? 'FINISHED', bom: [] } as any)) {
          if (!it.res.errors.includes(v.message)) it.res.errors.push(v.message);
        }
        a.plan.push({ it, existing: null, changes: [] });
      }
    }
  }

  private writeProducts(a: Analysis): WriteResult {
    const ins = this.db.prepare(`
      INSERT INTO products (model_name, model_code, version, manufacturer, specs, description, material_attribute, standard_price, bom, track_mode, unit, device_category)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
    `);
    for (const p of a.plan) {
      const d: ImportData = p.it.n.data;
      if (p.it.res.action === 'SKIP') continue;
      if (!p.existing) {
        ins.run(str(d.model_name), str(d.model_code), d.manufacturer ?? null, d.specs ?? null, d.description ?? null, d.material_attribute ?? 'FINISHED',
          Number(d.standard_price ?? 0), d.track_mode ?? 'SERIAL', d.unit ?? null, d.device_category ?? null);
        continue;
      }
      const sets = (p.changes as string[]).map((k) => `${k} = ?`).join(', ');
      this.db.prepare(`UPDATE products SET ${sets} WHERE id = ?`).run(...(p.changes as string[]).map((k) => d[k]), p.existing.id);
      if ((p.changes as string[]).includes('model_name')) this.db.prepare('UPDATE devices SET model_name = ? WHERE product_model_id = ?').run(str(d.model_name), p.existing.id);
    }
    return { doc_nos: [] };
  }

  // ==========================================================
  // 2. 合作伙伴与医院
  // ==========================================================
  private analyzePartners(a: Analysis) {
    const dup = this.dupTracker();
    const labels = Object.fromEntries(a.def.columns.map((c) => [c.key, c.header]));
    // 本文件中的客户（医院的“所属客户”可以引用）
    const fileCustomers = new Set(a.items.filter((it) => it.n.data.type_code === 'CUSTOMER' && str(it.n.data.name)).map((it) => str(it.n.data.name)));
    for (const it of a.items) {
      const d = it.n.data;
      const name = str(d.name);
      const type = str(d.type_code);
      it.res.key = name;
      if (!name || !type) continue;
      const first = dup(`${name}\u0000${type}`, it.row.row_no);
      if (first) it.res.errors.push(`名称与类型和第 ${first} 行重复`);
      const existing = this.companiesNamed(name, type);
      if (existing.length > 1) it.res.errors.push(`已有 ${existing.length} 条同名的“${this.typeLabel(type)}”，请先在合作伙伴中合并`);
      const ex = existing[0] ?? null;
      it.res.action = ex ? 'UPDATE' : 'CREATE';
      if (!ex) {
        const other = this.db.prepare('SELECT type_code FROM companies WHERE name = ? AND type_code <> ? LIMIT 1').get(name, type) as any;
        if (other) it.res.warnings.push(`已有同名的“${this.typeLabel(other.type_code)}”，将另建一条“${this.typeLabel(type)}”`);
      }
      const plan: any = { it, existing: ex, type, name, customerNames: [] as string[], engineer_id: null as number | null };
      if (type === 'TERMINAL_CUSTOMER') {
        const names = splitNames(str(d.customers));
        plan.customerNames = names;
        if (!ex && names.length === 0) it.res.errors.push('新建医院须填写所属客户');
        for (const n of names) {
          const list = this.companiesNamed(n, 'CUSTOMER');
          if (list.length > 1) it.res.errors.push(`所属客户“${n}”有重名`);
          else if (list.length === 0 && !fileCustomers.has(n)) it.res.errors.push(`所属客户“${n}”不存在（须为“客户”类型，可在本文件中一并导入）`);
        }
        if (d.engineer) {
          const u = this.findUser(str(d.engineer));
          if (u.error) it.res.errors.push(`默认工程师：${u.error}`);
          else plan.engineer_id = u.id;
        }
      }
      if (ex) {
        const changes = COMPANY_FIELDS.filter((k) => d[k] !== null && d[k] !== undefined && String(d[k]) !== str(ex[k]));
        const extra = type === 'TERMINAL_CUSTOMER'
          ? [plan.customerNames.length ? '所属客户' : null, d.hospital_owner_name || d.hospital_owner_phone || d.engineer ? '运维档案' : null].filter(Boolean)
          : [];
        const all = [...changes.map((k) => labels[k]), ...extra];
        plan.changes = changes;
        if (all.length === 0) {
          it.res.action = 'SKIP';
          it.res.info = '与现有记录一致';
        } else it.res.info = `更新：${all.join('、')}`;
      }
      a.plan.push(plan);
    }
  }

  private writePartners(a: Analysis): WriteResult {
    const today = localDate(Date.now());
    const rank = (t: string) => (t === 'CUSTOMER' ? 0 : t === 'TERMINAL_CUSTOMER' ? 2 : 1);
    const ordered = [...a.plan].sort((x, y) => rank(x.type) - rank(y.type));
    const customerIds = new Map<string, number>();
    const customerId = (name: string) => customerIds.get(name) ?? (this.companiesNamed(name, 'CUSTOMER')[0]?.id as number | undefined);
    for (const p of ordered) {
      const d: ImportData = p.it.n.data;
      let id: number;
      if (!p.existing) {
        id = Number(this.db.prepare(`
          INSERT INTO companies (name, company_type_name, type_code, contact_name, contact_phone, unified_social_credit_code, invoice_info, payment_info, custom_fields, address, notes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)
        `).run(p.name, this.typeLabel(p.type), p.type, d.contact_name ?? null, d.contact_phone ?? null, d.unified_social_credit_code ?? null,
          d.invoice_info ?? null, d.payment_info ?? null, d.address ?? null, d.notes ?? null, today).lastInsertRowid);
      } else {
        id = p.existing.id;
        const changes: string[] = p.changes ?? [];
        if (changes.length) this.db.prepare(`UPDATE companies SET ${changes.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...changes.map((k) => d[k]), id);
      }
      if (p.type === 'CUSTOMER') customerIds.set(p.name, id);
      if (p.type !== 'TERMINAL_CUSTOMER') continue;
      const ids = (p.customerNames as string[]).map((n) => customerId(n)).filter((x): x is number => Boolean(x));
      if (ids.length) {
        const linked = new Set((this.db.prepare('SELECT customer_id FROM terminal_customer_links WHERE terminal_customer_id = ?').all(id) as any[]).map((r) => r.customer_id as number));
        const insLink = this.db.prepare('INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at) VALUES (?, ?, 0, ?)');
        for (const cid of ids) if (!linked.has(cid)) insLink.run(id, cid, today);
        // 第一个为主客户
        this.db.prepare('UPDATE terminal_customer_links SET is_primary = CASE WHEN customer_id = ? THEN 1 ELSE 0 END WHERE terminal_customer_id = ?').run(ids[0], id);
      }
      const profile: Record<string, unknown> = {};
      if (d.hospital_owner_name) profile.hospital_owner_name = d.hospital_owner_name;
      if (d.hospital_owner_phone) profile.hospital_owner_phone = d.hospital_owner_phone;
      if (p.engineer_id) profile.engineer_id = p.engineer_id;
      if (Object.keys(profile).length) this.deps.profiles.saveProfile(id, profile);
    }
    return { doc_nos: [] };
  }

  // ==========================================================
  // 3. 在库设备（序列号）
  // ==========================================================
  private analyzeStockSerial(a: Analysis) {
    const products = this.productsByCode();
    const dup = this.dupTracker();
    for (const it of a.items) {
      const d = it.n.data;
      const sn = str(d.serial_number);
      it.res.key = sn;
      if (sn) {
        const first = dup(sn, it.row.row_no);
        if (first) it.res.errors.push(`SN 与第 ${first} 行重复`);
        const conflict = this.snConflict(sn);
        if (conflict) it.res.errors.push(conflict);
      }
      const product = d.model_code ? products.get(str(d.model_code)) : null;
      if (d.model_code && !product) it.res.errors.push(`物料“${d.model_code}”不存在`);
      else if (product && (product.track_mode || 'SERIAL') !== 'SERIAL') it.res.errors.push(`${product.model_name}按数量管理，请用“数量库存”导入`);
      const place = d.warehouse ? this.resolvePlace(str(d.warehouse), str(d.bin), it.res) : null;
      if (d.inbound_date && String(d.inbound_date) > localDate(Date.now())) it.res.errors.push('入库日期不能晚于今天');
      a.plan.push({ it, product, place });
    }
  }

  private writeStockSerial(a: Analysis, batchId: number, fileName: string | null): WriteResult {
    const groups = new Map<string, LedgerLine>();
    for (const p of a.plan) {
      const key = `${p.product.id}:${p.place.warehouse_id}:${p.place.bin_id}`;
      const line = groups.get(key) ?? {
        product_id: p.product.id, serial_numbers: [], from: null, to: { warehouse_id: p.place.warehouse_id, bin_id: p.place.bin_id },
        create_devices: { model_name: p.product.model_name, model_code: p.product.model_code ?? null, purchase_contract_id: null, source: 'OPENING' },
      };
      line.serial_numbers!.push(str(p.it.n.data.serial_number));
      groups.set(key, line);
    }
    const posted = this.deps.ledger.postStockDocument({
      prefix: 'QC', business_type: 'OPENING', direction: 'IN', remarks: this.docRemark(batchId, fileName),
      ref_type: 'IMPORT_BATCH', ref_id: batchId, lines: Array.from(groups.values()),
    });
    for (const p of a.plan) {
      const d: ImportData = p.it.n.data;
      const sn = str(d.serial_number);
      if (d.inbound_date) this.db.prepare('UPDATE devices SET inbound_at = ?, install_date = ? WHERE serial_number = ?').run(d.inbound_date, d.inbound_date, sn);
      if (d.remarks) {
        const dev = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any;
        if (dev) this.deps.log('DEVICE', dev.id, `期初导入：${d.remarks}`);
      }
    }
    return { doc_nos: [posted.doc_no] };
  }

  private docRemark(batchId: number, fileName: string | null, extra = '') {
    return `期初导入${extra}（批次 #${batchId}${fileName ? `，${fileName}` : ''}）`;
  }

  // ==========================================================
  // 4. 数量库存
  // ==========================================================
  private analyzeStockQty(a: Analysis) {
    const products = this.productsByCode();
    const dup = this.dupTracker();
    for (const it of a.items) {
      const d = it.n.data;
      it.res.key = [str(d.model_code), str(d.warehouse), str(d.bin)].filter(Boolean).join(' / ');
      const product = d.model_code ? products.get(str(d.model_code)) : null;
      if (d.model_code && !product) it.res.errors.push(`物料“${d.model_code}”不存在`);
      else if (product && (product.track_mode || 'SERIAL') !== 'QUANTITY') it.res.errors.push(`${product.model_name}按序列号管理，请用“在库设备”导入`);
      const place = d.warehouse ? this.resolvePlace(str(d.warehouse), str(d.bin), it.res) : null;
      if (product && place) {
        const first = dup(`${product.id}:${place.warehouse_id}:${place.bin_id}`, it.row.row_no);
        if (first) it.res.errors.push(`与第 ${first} 行是同一物料、同一位置`);
        const have = this.deps.ledger.balance(product.id, place.warehouse_id, place.bin_id);
        if (have > 0) it.res.warnings.push(`该位置已有余额 ${have}，导入后为 ${have + num(d.quantity)}`);
      }
      a.plan.push({ it, product, place });
    }
  }

  private writeStockQty(a: Analysis, batchId: number, fileName: string | null): WriteResult {
    const posted = this.deps.ledger.postStockDocument({
      prefix: 'QC', business_type: 'OPENING', direction: 'IN', remarks: this.docRemark(batchId, fileName),
      ref_type: 'IMPORT_BATCH', ref_id: batchId,
      lines: a.plan.map((p) => ({ product_id: p.product.id, quantity: num(p.it.n.data.quantity), from: null, to: { warehouse_id: p.place.warehouse_id, bin_id: p.place.bin_id } })),
    });
    return { doc_nos: [posted.doc_no] };
  }

  // ==========================================================
  // 5. 未执行完的合同
  // ==========================================================
  private analyzeContracts(a: Analysis) {
    const products = this.productsByCode();
    const { groups, rowErrors } = groupContractRows(a.def, a.items.map((it) => it.n.data));
    rowErrors.forEach((errs, i) => a.items[i].res.errors.push(...errs));
    for (const g of groups) {
      const rows = g.indexes.map((i) => a.items[i]);
      rows.forEach((it) => (it.res.key = g.contract_no));
      const first = rows[0];
      const h = g.header;
      const errs = first.res.errors;
      for (const e of contractGroupErrors(a.def, h)) if (!errs.includes(e)) errs.push(e);
      const type = h.contract_type as ContractKind | null;
      if (!type) continue;
      const isPurchase = type === 'PURCHASE';
      const typeText = isPurchase ? '采购' : '销售';
      const table = isPurchase ? 'purchase_contracts' : 'sales_contracts';
      if (this.db.prepare(`SELECT 1 FROM ${table} WHERE contract_no = ?`).get(g.contract_no)) errs.push(`${typeText}合同编号“${g.contract_no}”已存在`);
      // 签约对象
      const partnerType = isPurchase ? 'SUPPLIER' : 'CUSTOMER';
      const partners = h.partner ? this.companiesNamed(str(h.partner), partnerType) : [];
      if (h.partner && partners.length === 0) errs.push(`${isPurchase ? '供应商' : '客户'}“${h.partner}”不存在`);
      if (partners.length > 1) errs.push(`${isPurchase ? '供应商' : '客户'}“${h.partner}”有重名`);
      const partner = partners.length === 1 ? partners[0] : null;
      // 医院
      let hospital: any = null;
      if (!isPurchase && h.hospital) {
        const hs = this.companiesNamed(str(h.hospital), 'TERMINAL_CUSTOMER');
        if (hs.length === 0) errs.push(`医院“${h.hospital}”不存在`);
        else if (hs.length > 1) errs.push(`医院“${h.hospital}”有重名`);
        else {
          hospital = hs[0];
          if (partner && !this.db.prepare('SELECT 1 FROM terminal_customer_links WHERE terminal_customer_id = ? AND customer_id = ?').get(hospital.id, partner.id)) {
            errs.push(`医院“${h.hospital}”不属于客户“${h.partner}”`);
          }
        }
      } else if (isPurchase && (h.hospital || h.project_name)) first.res.warnings.push('采购合同不需要医院、项目名称，将忽略');
      // 合同负责人
      let ownerId: number | null = null;
      if (h.owner) {
        const u = this.findUser(str(h.owner));
        if (u.error) errs.push(`合同负责人：${u.error}`);
        else {
          const ownerError = validateContractOwner(this.db, u.id!);
          if (ownerError) errs.push(ownerError);
          else ownerId = u.id!;
        }
      }
      // 明细
      const lines: Array<{ product_model_id: number; quantity: number; unit_price: number; executed: number }> = [];
      let total = 0;
      for (const it of rows) {
        const d = it.n.data;
        const product = d.model_code ? products.get(str(d.model_code)) : null;
        if (d.model_code && !product) it.res.errors.push(`物料“${d.model_code}”不存在`);
        if (product && (product.track_mode || 'SERIAL') === 'SERIAL') {
          if (d.quantity !== null && !Number.isInteger(Number(d.quantity))) it.res.errors.push(`${product.model_name}按序列号管理，数量须为整数`);
          if (d.executed_quantity !== null && !Number.isInteger(Number(d.executed_quantity))) it.res.errors.push(`${product.model_name}按序列号管理，已执行数量须为整数`);
        }
        if (product && typeof d.quantity === 'number' && typeof d.unit_price === 'number') {
          lines.push({ product_model_id: product.id, quantity: d.quantity, unit_price: d.unit_price, executed: num(d.executed_quantity) });
          total += roundCurrencyAmount(d.quantity * d.unit_price);
        }
      }
      total = roundCurrencyAmount(total);
      const groupOk = rows.every((it) => it.res.errors.length === 0) && lines.length === rows.length;
      if (groupOk && !(total > 0)) errs.push('合同金额须大于 0');
      const paid = num(h.paid_amount);
      const invoiced = num(h.invoiced_amount);
      if (paid > total + 1e-9) errs.push(`${isPurchase ? '已付款' : '已收款'} ${paid} 超过合同金额 ${total}`);
      if (invoiced > total + 1e-9) errs.push(`${isPurchase ? '已到票' : '已开票'} ${invoiced} 超过合同金额 ${total}`);
      const invoiceNo = `期初-${g.contract_no}`;
      if (invoiced > 0 && this.db.prepare('SELECT 1 FROM invoice_records WHERE invoice_no = ?').get(invoiceNo)) errs.push(`发票号“${invoiceNo}”已存在`);
      if (lines.some((l) => l.executed > 0)) first.res.warnings.push('已执行数量只计入合同执行；对应的在库设备、医院在用设备请另行导入');
      if (!h.owner) first.res.info = '合同负责人：导入人';

      const payload: Record<string, unknown> = isPurchase
        ? {
            contract_no: g.contract_no, supplier_id: partner?.id, total_amount: total, created_at: h.signed_date,
            warranty_start_date: h.warranty_start_date ?? undefined, warranty_end_date: h.warranty_end_date ?? undefined,
            delivery_deadline: h.delivery_deadline ?? undefined, notes: h.remarks ?? undefined, owner_id: ownerId ?? undefined,
            lines: lines.map((l) => ({ product_model_id: l.product_model_id, quantity: l.quantity, unit_price: l.unit_price })),
          }
        : {
            contract_no: g.contract_no, customer_id: partner?.id, terminal_customer_id: hospital?.id, project_name: h.project_name, total_amount: total,
            signed_date: h.signed_date, warranty_start_date: h.warranty_start_date, warranty_end_date: h.warranty_end_date,
            delivery_deadline: h.delivery_deadline ?? undefined, remarks: h.remarks ?? undefined, owner_id: ownerId ?? undefined,
            lines: lines.map((l) => ({ product_model_id: l.product_model_id, quantity: l.quantity, unit_price: l.unit_price })),
          };
      // 与新建合同接口同一套入参校验（shared/schemas/contract）
      if (rows.every((it) => it.res.errors.length === 0)) {
        const parsed = (isPurchase ? purchaseContractCreateSchema : salesContractCreateSchema).safeParse(payload);
        if (!parsed.success) {
          const flat = parsed.error.flatten();
          const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()].filter(Boolean) as string[];
          errs.push(...new Set(messages));
        }
      }
      a.plan.push({ type, contract_no: g.contract_no, payload, lines, paid, invoiced, invoiceNo, rows: g.indexes });
    }
  }

  private writeContracts(a: Analysis, batchId: number): WriteResult {
    const today = localDate(Date.now());
    const done: Array<{ type: ContractKind; id: number }> = [];
    for (const p of a.plan) {
      const type = p.type as ContractKind;
      const isPurchase = type === 'PURCHASE';
      let id: number;
      try {
        id = this.deps.createContract(type, p.payload);
      } catch (e: any) {
        throw new FlowError(e?.status || 400, `合同 ${p.contract_no}：${e?.message || '创建失败'}`, e?.details);
      }
      // 已执行数量：合同明细的执行计数，并记下期初值（冲红不会冲到期初值以下）
      const lineTable = isPurchase ? 'purchase_contract_lines' : 'sales_contract_lines';
      const column = isPurchase ? 'delivered_quantity' : 'shipped_quantity';
      const lineIds = (this.db.prepare(`SELECT id FROM ${lineTable} WHERE contract_id = ? ORDER BY id`).all(id) as any[]).map((r) => r.id as number);
      (p.lines as Array<{ executed: number }>).forEach((l, i) => {
        if (l.executed > 0 && lineIds[i]) this.db.prepare(`UPDATE ${lineTable} SET ${column} = ?, opening_${column} = ? WHERE id = ?`).run(l.executed, l.executed, lineIds[i]);
      });
      // 已收付款、发票：写成期初记录，合计由记录累加
      const remark = `期初导入（批次 #${batchId}）：截至导入日累计`;
      if (p.paid > 0) {
        if (isPurchase) {
          this.db.prepare(`
            INSERT INTO payment_records (contract_id, amount, payment_date, payment_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind)
            VALUES (?, ?, ?, '期初', NULL, ?, ?, ?, datetime('now'), NULL, 'OPENING')
          `).run(id, p.paid, today, remark, actorName(), actorId());
        } else {
          this.db.prepare(`
            INSERT INTO receipt_records (contract_id, amount, receipt_date, receipt_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, confirm_status, confirmed_by, confirmed_at)
            VALUES (?, ?, ?, '期初', NULL, ?, ?, ?, datetime('now'), NULL, 'OPENING', 'CONFIRMED', ?, ?)
          `).run(id, p.paid, today, remark, actorName(), actorId(), actorId(), nowIso());
        }
      }
      if (p.invoiced > 0) {
        this.db.prepare(`
          INSERT INTO invoice_records (contract_id, contract_type, invoice_no, amount, invoice_date, invoice_type, remarks, operator, operator_id, created_at, term_id, record_kind)
          VALUES (?, ?, ?, ?, ?, '期初', ?, ?, ?, datetime('now'), NULL, 'OPENING')
        `).run(id, type, p.invoiceNo, p.invoiced, today, remark, actorName(), actorId());
      }
      this.deps.syncAggregates(type, id);
      // 经合同流程变为已审核（审批环节记为“期初导入”通过）
      this.deps.flow.importApproved(type, id, '期初导入');
      this.deps.log(isPurchase ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', id, `期初导入（批次 #${batchId}）`);
      done.push({ type, id });
    }
    return {
      doc_nos: [],
      after: () => {
        for (const c of done) this.deps.flow.recheckAuto(c.type, c.id);
        this.deps.flow.flushRechecks();
      },
    };
  }

  // ==========================================================
  // 6. 医院在用设备
  // ==========================================================
  private analyzeInstalled(a: Analysis) {
    const products = this.productsByCode();
    const dup = this.dupTracker();
    const today = localDate(Date.now());
    for (const it of a.items) {
      const d = it.n.data;
      const sn = str(d.serial_number);
      it.res.key = sn;
      if (sn) {
        const first = dup(sn, it.row.row_no);
        if (first) it.res.errors.push(`SN 与第 ${first} 行重复`);
        const conflict = this.snConflict(sn);
        if (conflict) it.res.errors.push(conflict);
      }
      const product = d.model_code ? products.get(str(d.model_code)) : null;
      if (d.model_code && !product) it.res.errors.push(`物料“${d.model_code}”不存在`);
      else if (product && (product.track_mode || 'SERIAL') !== 'SERIAL') it.res.errors.push(`${product.model_name}按数量管理，不能作为在用设备导入`);
      let hospital: any = null;
      if (d.hospital) {
        const hs = this.companiesNamed(str(d.hospital), 'TERMINAL_CUSTOMER');
        if (hs.length === 0) it.res.errors.push(`医院“${d.hospital}”不存在（请先导入合作伙伴与医院）`);
        else if (hs.length > 1) it.res.errors.push(`医院“${d.hospital}”有重名`);
        else hospital = hs[0];
      }
      let location: any = null;
      if (hospital && d.dept_name) {
        location = this.db.prepare(`SELECT id FROM site_locations WHERE terminal_customer_id = ? AND dept_name = ? AND status = 'ACTIVE' ORDER BY id LIMIT 1`).get(hospital.id, str(d.dept_name)) ?? null;
        if (!location) it.res.info = `将新建安装位置“${d.dept_name}”（${DEPT_TYPE_LABELS[(d.dept_type ?? 'OTHER') as keyof typeof DEPT_TYPE_LABELS]}）`;
      }
      let contract: any = null;
      if (d.sales_contract_no) {
        contract = this.db.prepare('SELECT * FROM sales_contracts WHERE contract_no = ?').get(str(d.sales_contract_no)) ?? null;
        if (!contract) it.res.errors.push(`销售合同“${d.sales_contract_no}”不存在`);
        else if (String(contract.audit_status || 'DRAFT') === 'VOID') it.res.errors.push(`销售合同“${d.sales_contract_no}”已作废`);
        else if (hospital && Number(contract.terminal_customer_id) !== Number(hospital.id)) {
          it.res.errors.push(`销售合同“${d.sales_contract_no}”的医院是“${contract.terminal_customer_name || '其他医院'}”`);
        } else if (product && !this.db.prepare('SELECT 1 FROM sales_contract_lines WHERE contract_id = ? AND product_model_id = ?').get(contract.id, product.id)) {
          it.res.warnings.push(`销售合同“${d.sales_contract_no}”没有该物料的明细`);
        }
      }
      if (d.commissioned_at && String(d.commissioned_at) > today) it.res.errors.push('启用日期不能晚于今天');
      const warranty = (d.warranty_end_date as string | null) ?? (contract && d.commissioned_at ? deviceWarrantyEnd(String(d.commissioned_at), contract) : null);
      if (!warranty && !it.res.errors.length) it.res.warnings.push('没有保修截止日期（未填写，也没有可推算的销售合同）');
      a.plan.push({ it, product, hospital, location_id: location?.id ?? null, contract, warranty, status: (d.operation_status ?? 'IN_USE') as string });
    }
  }

  private writeInstalled(a: Analysis, batchId: number, fileName: string | null): WriteResult {
    const ledger = this.deps.ledger;
    const profiles = this.deps.profiles;
    const wh = ledger.defaultWarehouse();
    const place = { warehouse_id: wh.id, bin_id: 0 };
    // 1. 期初入库（默认总仓），随即按医院、合同出库：与销售出库一样设为已售出
    const byProduct = new Map<number, LedgerLine>();
    for (const p of a.plan) {
      const line = byProduct.get(p.product.id) ?? {
        product_id: p.product.id, serial_numbers: [], from: null, to: place,
        create_devices: { model_name: p.product.model_name, model_code: p.product.model_code ?? null, purchase_contract_id: null, source: 'OPENING' },
      };
      line.serial_numbers!.push(str(p.it.n.data.serial_number));
      byProduct.set(p.product.id, line);
    }
    const docNos: string[] = [];
    docNos.push(ledger.postStockDocument({
      prefix: 'QC', business_type: 'OPENING', direction: 'IN', remarks: this.docRemark(batchId, fileName, '（医院在用设备）'),
      ref_type: 'IMPORT_BATCH', ref_id: batchId, lines: Array.from(byProduct.values()),
    }).doc_no);

    const customerOf = (hospitalId: number) =>
      (this.db.prepare(`SELECT c.id, c.name FROM terminal_customer_links l JOIN companies c ON c.id = l.customer_id WHERE l.terminal_customer_id = ? ORDER BY l.is_primary DESC, l.id LIMIT 1`).get(hospitalId) as any) ?? null;
    const outGroups = new Map<string, { hospital: any; contract: any; lines: Map<number, string[]> }>();
    for (const p of a.plan) {
      const key = `${p.hospital.id}:${p.contract?.id ?? 0}`;
      const g = outGroups.get(key) ?? { hospital: p.hospital, contract: p.contract, lines: new Map<number, string[]>() };
      const list = g.lines.get(p.product.id) ?? [];
      list.push(str(p.it.n.data.serial_number));
      g.lines.set(p.product.id, list);
      outGroups.set(key, g);
    }
    for (const g of outGroups.values()) {
      const customer = g.contract ? { id: g.contract.customer_id, name: g.contract.sign_company_name } : customerOf(g.hospital.id);
      docNos.push(ledger.postStockDocument({
        prefix: 'QC', business_type: 'OPENING_OUT', direction: 'OUT',
        contract_id: g.contract?.id ?? null, contract_type: g.contract ? 'SALES' : null,
        company_id: customer?.id ?? null, company_name: customer?.name ?? null,
        terminal_customer_id: g.hospital.id, terminal_customer_name: g.hospital.name,
        remarks: this.docRemark(batchId, fileName, `：${g.hospital.name}在用`), ref_type: 'IMPORT_BATCH', ref_id: batchId,
        lines: Array.from(g.lines.entries()).map(([productId, sns]) => ({ product_id: productId, serial_numbers: sns, from: place, to: null, out_status: 'SOLD' })),
      }).doc_no);
    }

    // 2. 安装位置、运行状态、投用与保修：与安装验收通过后一致（待安装 → 试运行 → 在用；停用再停用）
    const locations = new Map<string, number>();
    for (const p of a.plan) {
      const d: ImportData = p.it.n.data;
      const sn = str(d.serial_number);
      const dev = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any;
      const locKey = `${p.hospital.id}\u0000${str(d.dept_name)}`;
      let locationId = p.location_id ?? locations.get(locKey) ?? null;
      if (!locationId) {
        locationId = Number((profiles.saveLocation(null, { terminal_customer_id: p.hospital.id, dept_name: str(d.dept_name), dept_type: d.dept_type ?? 'OTHER' }) as any).id);
      }
      locations.set(locKey, locationId!);
      const customer = p.contract ? { name: p.contract.sign_company_name } : customerOf(p.hospital.id);
      const commissioned = String(d.commissioned_at);
      this.db.prepare(`UPDATE devices SET sales_contract_id = ?, current_company_name = ?, install_date = ?, inbound_at = ?, warranty_end_date = ? WHERE id = ?`)
        .run(p.contract?.id ?? null, customer?.name ?? p.hospital.name, commissioned, commissioned, p.warranty ?? null, dev.id);
      profiles.applyOperation(dev.id, 'SHIPPED');
      profiles.applyOperation(dev.id, 'TRIAL', {
        trial_started_at: new Date(`${commissioned}T12:00:00+08:00`).toISOString(),
        site_location_id: locationId, location: profiles.locationText(locationId),
      });
      if (p.status === 'IN_USE' || p.status === 'SUSPENDED') profiles.applyOperation(dev.id, 'ACCEPTED', { commissioned_at: commissioned });
      if (p.status === 'SUSPENDED') profiles.applyOperation(dev.id, 'SUSPEND', { suspended_at: nowIso(), suspend_reason: '期初导入：停用' });
      const statusLabel = INSTALLED_STATUS_OPTIONS.find((o) => o.code === p.status)?.label ?? p.status;
      this.deps.log('DEVICE', dev.id, `期初导入：${p.hospital.name} ${str(d.dept_name)}，${statusLabel}，启用 ${commissioned}${d.remarks ? `；${d.remarks}` : ''}`);
    }
    return {
      doc_nos: docNos,
      // 进入巡查养护计划（按计划规则生成本周期计划；之后由每日调度继续）
      after: () => {
        this.deps.maintenance.generatePlans();
      },
    };
  }
}

