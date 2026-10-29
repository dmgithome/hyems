// --------------------------------------------
// 期初数据导入（WP3，纯函数，前后端与测试共用）
// 每类数据：模板列定义（中文表头、必填、类型、说明）→ 表格（Excel / CSV / 粘贴）按表头取行 → 逐行规范化与格式校验。
// 引用（物料、合作伙伴、医院、仓库、库位、用户、合同）与库内冲突由后端预览（backend/import/service.ts）判断。
// --------------------------------------------
import { DEPT_TYPE_LABELS, DEVICE_CATEGORY_LABELS } from './siteOps';
import { TRACK_MODE_LABELS } from './inventory';

export type ImportKind = 'products' | 'partners' | 'stock_serial' | 'stock_qty' | 'contracts' | 'installed';
export type ImportColumnType = 'text' | 'number' | 'date' | 'enum' | 'ref';
export type ImportAction = 'CREATE' | 'UPDATE' | 'SKIP';

export const IMPORT_ACTION_LABELS: Record<ImportAction, string> = { CREATE: '新增', UPDATE: '更新', SKIP: '跳过' };

export interface ImportOption {
  code: string;
  label: string;
  /** 也接受的写法 */
  aliases?: string[];
}

export interface ImportColumn {
  key: string;
  /** 中文表头（模板第一行；导入时按它对列，不要求顺序） */
  header: string;
  required?: boolean;
  type: ImportColumnType;
  /** 模板中设为文本格式：SN、编码、电话（Excel 不会变成科学计数、不会丢前导 0） */
  asText?: boolean;
  options?: ImportOption[];
  /** 数字：必须大于 0 */
  positive?: boolean;
  /** 数字：必须为整数 */
  integer?: boolean;
  /** 也能认出的表头 */
  aliases?: string[];
  /** 合同：表头列（同一合同每行重复，须一致）；其余为明细列 */
  contractHeader?: boolean;
  note: string;
  example?: string;
}

export interface ImportKindDef {
  kind: ImportKind;
  label: string;
  /** 模板工作表名 */
  sheet: string;
  /** 推荐导入顺序 */
  order: number;
  summary: string;
  /** 引用了哪些先导入的数据 */
  depends: string;
  columns: ImportColumn[];
}

const opts = (labels: Record<string, string>, aliases: Record<string, string[]> = {}): ImportOption[] =>
  Object.entries(labels).map(([code, label]) => ({ code, label, aliases: aliases[code] }));

/** 企业类型（后端按 COMPANY_TYPE 字典覆盖为库里的标签） */
export const DEFAULT_COMPANY_TYPE_OPTIONS: ImportOption[] = [
  { code: 'SUPPLIER', label: '供应商' },
  { code: 'CUSTOMER', label: '客户' },
  { code: 'LOGISTICS', label: '物流商' },
  { code: 'TERMINAL_CUSTOMER', label: '终端客户', aliases: ['医院'] },
];

export const MATERIAL_ATTRIBUTE_OPTIONS: ImportOption[] = [
  { code: 'FINISHED', label: '成品', aliases: ['整机'] },
  { code: 'PART', label: '零部件', aliases: ['原材料', '配件', '备件'] },
];

export const INSTALLED_STATUS_OPTIONS: ImportOption[] = [
  { code: 'IN_USE', label: '在用' },
  { code: 'TRIAL', label: '试运行' },
  { code: 'SUSPENDED', label: '停用' },
];

export const CONTRACT_TYPE_OPTIONS: ImportOption[] = [
  { code: 'PURCHASE', label: '采购', aliases: ['采购合同'] },
  { code: 'SALES', label: '销售', aliases: ['销售合同'] },
];

const SN_NOTE = '全系统唯一（不分物料）；已存在的 SN 不能导入（已冲红的可以，沿用原设备档案）';

export const OPENING_IMPORT_KINDS: ImportKindDef[] = [
  {
    kind: 'products', label: '物料', sheet: '物料', order: 1,
    summary: '物料字典：成品、零部件。型号编码已存在的按编码更新（只更新填写了的列）。',
    depends: '无',
    columns: [
      { key: 'model_name', header: '物料名称', required: true, type: 'text', note: '物料（型号）名称', example: '高值耗材智能柜' },
      { key: 'model_code', header: '型号编码', required: true, type: 'text', asText: true, aliases: ['物料编码', '编码'], note: '唯一；已存在的按编码更新', example: 'GZ-2000' },
      { key: 'material_attribute', header: '属性', type: 'enum', options: MATERIAL_ATTRIBUTE_OPTIONS, aliases: ['物料属性'], note: '成品 / 零部件，默认成品', example: '成品' },
      { key: 'track_mode', header: '管理方式', type: 'enum', options: opts(TRACK_MODE_LABELS), note: '序列号 / 数量，默认序列号；成品只能按序列号管理', example: '序列号' },
      { key: 'unit', header: '单位', type: 'text', note: '如：台、个、盒', example: '台' },
      { key: 'device_category', header: '设备类别', type: 'enum', options: opts(DEVICE_CATEGORY_LABELS), note: '现场运维按类别取检查项与计划规则', example: '高值智能柜' },
      { key: 'manufacturer', header: '生产厂家', type: 'text', note: '', example: '某某医疗科技' },
      { key: 'standard_price', header: '标准单价', type: 'number', note: '元，不能为负', example: '120000' },
      { key: 'specs', header: '规格', type: 'text', note: '', example: '2000×800×600mm' },
      { key: 'description', header: '备注', type: 'text', note: '', example: '' },
    ],
  },
  {
    kind: 'partners', label: '合作伙伴与医院', sheet: '合作伙伴', order: 2,
    summary: '供应商、客户、医院（终端客户）。名称 + 类型已存在的更新填写了的列；同一文件里先处理客户，再处理医院。',
    depends: '医院的“所属客户”可以是库里已有的客户，也可以是本文件里的客户；默认工程师须为系统用户',
    columns: [
      { key: 'name', header: '名称', required: true, type: 'text', aliases: ['公司名称', '单位名称'], note: '与类型一起判断是否已存在', example: '某某市第一人民医院' },
      { key: 'type_code', header: '类型', required: true, type: 'enum', options: DEFAULT_COMPANY_TYPE_OPTIONS, aliases: ['企业类型'], note: '供应商 / 客户 / 物流商 / 终端客户（医院）', example: '终端客户' },
      { key: 'unified_social_credit_code', header: '统一社会信用代码', type: 'text', asText: true, note: '', example: '91310000XXXXXXXXXX' },
      { key: 'contact_name', header: '联系人', type: 'text', note: '', example: '张三' },
      { key: 'contact_phone', header: '电话', type: 'text', asText: true, aliases: ['联系电话'], note: '', example: '13800000000' },
      { key: 'address', header: '地址', type: 'text', note: '', example: '' },
      { key: 'invoice_info', header: '开票信息', type: 'text', note: '', example: '' },
      { key: 'payment_info', header: '收款信息', type: 'text', note: '', example: '' },
      { key: 'notes', header: '备注', type: 'text', note: '', example: '' },
      { key: 'customers', header: '所属客户', type: 'ref', aliases: ['关联客户'], note: '仅医院：新建医院必填；多个用“、”或逗号分隔，第一个为主客户；更新时只追加不删除', example: '某某医疗器械有限公司' },
      { key: 'hospital_owner_name', header: '院内设备责任人', type: 'text', note: '仅医院：写入运维档案', example: '李四' },
      { key: 'hospital_owner_phone', header: '责任人手机', type: 'text', asText: true, note: '仅医院：11 位手机号', example: '13900000000' },
      { key: 'engineer', header: '默认工程师', type: 'ref', aliases: ['默认运维工程师'], note: '仅医院：系统用户的手机号或姓名', example: '13700000000' },
    ],
  },
  {
    kind: 'stock_serial', label: '在库设备（序列号）', sheet: '在库设备', order: 3,
    summary: '按序列号管理的在库设备：经库存账生成“期初”入库单，设备为在库。',
    depends: '物料、仓库与库位（仓库在“仓库与库位”中先建好）',
    columns: [
      { key: 'serial_number', header: 'SN', required: true, type: 'text', asText: true, aliases: ['序列号', '设备SN', 'SN码'], note: SN_NOTE, example: 'SN202400001' },
      { key: 'model_code', header: '型号编码', required: true, type: 'ref', asText: true, aliases: ['物料编码'], note: '物料须按序列号管理', example: 'GZ-2000' },
      { key: 'warehouse', header: '仓库', required: true, type: 'ref', note: '仓库名称或编码', example: '主仓' },
      { key: 'bin', header: '库位', type: 'ref', asText: true, note: '该仓库下的库位编码，可不填', example: 'A-01-01' },
      { key: 'inbound_date', header: '入库日期', type: 'date', note: '用于库龄，默认导入当天', example: '2024-03-15' },
      { key: 'remarks', header: '备注', type: 'text', note: '记入设备操作日志', example: '' },
    ],
  },
  {
    kind: 'stock_qty', label: '数量库存', sheet: '数量库存', order: 4,
    summary: '按数量管理的物料余额：经库存账生成“期初”入库单。',
    depends: '物料、仓库与库位',
    columns: [
      { key: 'model_code', header: '型号编码', required: true, type: 'ref', asText: true, aliases: ['物料编码'], note: '物料须按数量管理', example: 'HC-001' },
      { key: 'warehouse', header: '仓库', required: true, type: 'ref', note: '仓库名称或编码', example: '主仓' },
      { key: 'bin', header: '库位', type: 'ref', asText: true, note: '该仓库下的库位编码，可不填', example: '' },
      { key: 'quantity', header: '数量', required: true, type: 'number', positive: true, note: '大于 0', example: '200' },
    ],
  },
  {
    kind: 'contracts', label: '未执行完的合同', sheet: '合同', order: 5,
    summary: '执行中的采购 / 销售合同：每行一条明细，合同信息按合同编号分组（同一合同各行须一致）。导入后直接为已审核，带已执行数量与已收付金额。',
    depends: '物料、合作伙伴与医院；合同负责人须为系统用户（合同发起人或部门负责人角色）',
    columns: [
      { key: 'contract_no', header: '合同编号', required: true, type: 'text', asText: true, contractHeader: true, note: '同一合同的多行明细填相同编号', example: 'XS-2024-001' },
      { key: 'contract_type', header: '类型', required: true, type: 'enum', options: CONTRACT_TYPE_OPTIONS, contractHeader: true, aliases: ['合同类型'], note: '采购 / 销售', example: '销售' },
      { key: 'partner', header: '签约对象', required: true, type: 'ref', contractHeader: true, aliases: ['供应商/客户'], note: '采购填供应商名称，销售填客户名称', example: '某某医疗器械有限公司' },
      { key: 'hospital', header: '医院', type: 'ref', contractHeader: true, aliases: ['终端客户'], note: '销售必填：须为该客户所属的医院', example: '某某市第一人民医院' },
      { key: 'project_name', header: '项目名称', type: 'text', contractHeader: true, note: '销售必填', example: '智能柜项目' },
      { key: 'signed_date', header: '签订日期', required: true, type: 'date', contractHeader: true, note: '', example: '2024-01-10' },
      { key: 'delivery_deadline', header: '交货期', type: 'date', contractHeader: true, note: '', example: '2024-06-30' },
      { key: 'warranty_start_date', header: '质保开始', type: 'date', contractHeader: true, note: '销售必填', example: '2024-07-01' },
      { key: 'warranty_end_date', header: '质保截止', type: 'date', contractHeader: true, note: '销售必填', example: '2027-06-30' },
      { key: 'owner', header: '合同负责人', type: 'ref', contractHeader: true, note: '系统用户的手机号或姓名，默认导入人', example: '' },
      { key: 'model_code', header: '物料型号编码', required: true, type: 'ref', asText: true, aliases: ['型号编码', '物料编码'], note: '', example: 'GZ-2000' },
      { key: 'quantity', header: '数量', required: true, type: 'number', positive: true, note: '大于 0', example: '5' },
      { key: 'unit_price', header: '单价', required: true, type: 'number', note: '元，不能为负；合同总额 = 各行数量 × 单价', example: '120000' },
      { key: 'executed_quantity', header: '已执行数量', type: 'number', aliases: ['已入库/已出库', '已入库', '已出库'], note: '采购为已入库、销售为已出库；不超过数量。只计入合同执行，库存请另行导入', example: '3' },
      { key: 'paid_amount', header: '已付款/已收款', type: 'number', contractHeader: true, aliases: ['已付款', '已收款'], note: '合同合计，写成一条期初收付款记录', example: '200000' },
      { key: 'invoiced_amount', header: '已到票/已开票', type: 'number', contractHeader: true, aliases: ['已到票', '已开票'], note: '合同合计，写成一条期初发票记录', example: '200000' },
      { key: 'as_of_date', header: '截至日期', type: 'date', contractHeader: true, aliases: ['截止日期'], note: '已收付款、已开票累计到哪天：作为期初收付款、发票记录的日期；不晚于今天、不早于签订日期，默认导入当天', example: '2024-12-31' },
      { key: 'remarks', header: '备注', type: 'text', contractHeader: true, note: '', example: '' },
    ],
  },
  {
    kind: 'installed', label: '医院在用设备', sheet: '在用设备', order: 6,
    summary: '已装在医院的设备：直接为在用（或试运行、停用），自动建安装位置，进入巡查养护计划。填了所属销售合同号的计入合同已出库；在用、停用的设备记为安装验收已通过（期初导入）。',
    depends: '物料、医院；所属销售合同号须为已导入或已有的已审核销售合同，且有该物料未出库的数量',
    columns: [
      { key: 'serial_number', header: 'SN', required: true, type: 'text', asText: true, aliases: ['序列号', '设备SN', 'SN码'], note: SN_NOTE, example: 'SN202300001' },
      { key: 'model_code', header: '型号编码', required: true, type: 'ref', asText: true, aliases: ['物料编码'], note: '物料须按序列号管理', example: 'GZ-2000' },
      { key: 'hospital', header: '医院', required: true, type: 'ref', aliases: ['终端客户'], note: '医院名称（合作伙伴中类型为终端客户）', example: '某某市第一人民医院' },
      { key: 'dept_name', header: '科室/安装位置', required: true, type: 'text', aliases: ['科室', '安装位置'], note: '按科室名称找该医院的安装位置，没有则新建', example: '手术室' },
      { key: 'dept_type', header: '科室类型', type: 'enum', options: opts(DEPT_TYPE_LABELS), note: '新建安装位置时使用，默认其他', example: '手术室' },
      { key: 'commissioned_at', header: '启用日期', required: true, type: 'date', aliases: ['投用日期'], note: '巡查计划从启用后的下一周期开始', example: '2023-05-20' },
      { key: 'warranty_end_date', header: '保修截止', type: 'date', aliases: ['质保截止'], note: '不填时按所属销售合同的质保期推算', example: '2026-05-19' },
      { key: 'operation_status', header: '运行状态', type: 'enum', options: INSTALLED_STATUS_OPTIONS, note: '在用（默认）/ 试运行 / 停用', example: '在用' },
      { key: 'sales_contract_no', header: '所属销售合同号', type: 'ref', asText: true, aliases: ['销售合同号'], note: '可不填；填写时须为已审核的销售合同、医院一致、有该物料的明细且未出库数量够（本文件各行合计）；导入后计入合同已出库', example: 'XS-2024-001' },
      { key: 'remarks', header: '备注', type: 'text', note: '记入设备操作日志', example: '' },
    ],
  },
];

export const importKindDef = (kind: string): ImportKindDef | undefined => OPENING_IMPORT_KINDS.find((k) => k.kind === kind);

/**
 * 库位管理关闭（系统设置 bin_management 不为 '1'，默认关闭）时：模板、预览不出现“库位”列，文件里的库位列按不认识的列忽略，只按仓库放。
 */
export function importDefForBins(def: ImportKindDef, binsEnabled: boolean): ImportKindDef {
  if (binsEnabled || !def.columns.some((c) => c.key === 'bin')) return def;
  return { ...def, columns: def.columns.filter((c) => c.key !== 'bin'), depends: def.depends.replace('仓库与库位', '仓库') };
}

/** 模板与列表显示的表头：必填列带 * */
export const columnTitle = (c: ImportColumn) => (c.required ? `${c.header}*` : c.header);

// --------------------------------------------
// 表格 → 行
// --------------------------------------------
export type RawRow = Record<string, string>;
export interface SourceRow {
  /** 原表格中的行号（从 1 起，含表头行） */
  row_no: number;
  values: RawRow;
}

const normHeader = (s: string) =>
  String(s ?? '')
    .replace(/[\s*＊]/g, '')
    .replace(/[（(][^）)]*[）)]$/, '')
    .toLowerCase();

/** 表头文字 → 列 key（认表头、别名与 key 本身；忽略空格、* 与结尾括号说明） */
export function matchHeader(def: ImportKindDef, text: string): string | null {
  const t = normHeader(text);
  if (!t) return null;
  for (const c of def.columns) {
    if ([c.header, c.key, columnTitle(c), ...(c.aliases ?? [])].some((h) => normHeader(h) === t)) return c.key;
  }
  return null;
}

const cellText = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/\u00a0/g, ' ').trim();

/**
 * 二维表 → 行：第一行非空行能认出表头时按表头对列（不要求顺序、未知列忽略）；
 * 认不出任何表头时按模板列顺序。空行忽略。
 */
export function rowsFromMatrix(def: ImportKindDef, matrix: unknown[][]): {
  rows: SourceRow[];
  header_found: boolean;
  unknown_headers: string[];
  missing_required: string[];
} {
  const first = matrix.findIndex((r) => Array.isArray(r) && r.some((c) => cellText(c) !== ''));
  if (first < 0) return { rows: [], header_found: false, unknown_headers: [], missing_required: [] };
  const headerCells = matrix[first].map(cellText);
  const mapped = headerCells.map((h) => matchHeader(def, h));
  const headerFound = mapped.some(Boolean);
  let keys: Array<string | null>;
  let start: number;
  const unknown: string[] = [];
  if (headerFound) {
    const seen = new Set<string>();
    keys = mapped.map((k, i) => {
      if (!k) {
        if (headerCells[i]) unknown.push(headerCells[i]);
        return null;
      }
      if (seen.has(k)) return null; // 重复列取第一列
      seen.add(k);
      return k;
    });
    start = first + 1;
  } else {
    keys = def.columns.map((c) => c.key);
    start = first;
  }
  const present = new Set(keys.filter(Boolean) as string[]);
  const missing = headerFound ? def.columns.filter((c) => c.required && !present.has(c.key)).map((c) => c.header) : [];
  const rows: SourceRow[] = [];
  for (let i = start; i < matrix.length; i++) {
    const r = matrix[i];
    if (!Array.isArray(r) || !r.some((c) => cellText(c) !== '')) continue;
    const values: RawRow = {};
    keys.forEach((k, j) => {
      if (k) values[k] = cellText(r[j]);
    });
    rows.push({ row_no: i + 1, values });
  }
  return { rows, header_found: headerFound, unknown_headers: unknown, missing_required: missing };
}

/** 解析 CSV / TSV（Excel 复制粘贴为 TSV）：支持引号包裹的单元格（含换行、分隔符、"" 转义） */
export function parseDelimited(text: string, delimiter: ',' | '\t'): string[][] {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = '';
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += ch === '\r' && src[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    cell += ch;
    i++;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// --------------------------------------------
// 单元格规范化
// --------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');

function validYmd(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 日期：2024-03-15、2024/3/15、2024.3.15、2024年3月15日、20240315、Excel 序列号（如 45366）→ YYYY-MM-DD；不合法返回 null */
export function normalizeDate(input: string): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T].*)?$/.exec(s);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    // Excel 日期序列号（1900 日期系统，25569 = 1970-01-01）
    const serial = Math.floor(Number(s));
    if (serial < 20000 || serial > 80000) return null;
    const dt = new Date((serial - 25569) * 86_400_000);
    return validYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  return null;
}

/** 数字：去掉千分位、货币符号与空格；不合法返回 null */
export function normalizeNumber(input: string): number | null {
  const s = String(input ?? '').replace(/[,，\s¥￥元]/g, '');
  if (!s) return null;
  if (!/^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 枚举：按标签、编码（不区分大小写）、别名找编码 */
export function matchOption(options: ImportOption[], input: string): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  const hit = options.find((o) => o.label === s || o.code.toLowerCase() === lower || (o.aliases ?? []).includes(s));
  return hit ? hit.code : null;
}

/** 多个名称：用“、”逗号、分号或换行分隔 */
export const splitNames = (text: string | null | undefined) =>
  String(text ?? '')
    .split(/[、,，;；\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

export type ImportValue = string | number | null;
export type ImportData = Record<string, ImportValue>;

export interface NormalizedRow {
  data: ImportData;
  errors: string[];
  warnings: string[];
}

/**
 * 一行的格式校验与规范化（不查库）：必填、数字、日期、枚举；再做本类数据的行内规则。
 * optionOverrides：后端按字典覆盖的枚举选项（如企业类型）。
 */
export function normalizeImportRow(def: ImportKindDef, values: RawRow, optionOverrides: Record<string, ImportOption[]> = {}): NormalizedRow {
  const data: ImportData = {};
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const c of def.columns) {
    const raw = String(values[c.key] ?? '').trim();
    if (!raw) {
      data[c.key] = null;
      // 合同表头列可以只在该合同的第一行填写，必填在分组后检查（contractGroupErrors）
      if (c.required && !isGroupedHeader(def, c)) errors.push(`${c.header}必填`);
      continue;
    }
    if (c.type === 'number') {
      const n = normalizeNumber(raw);
      if (n === null) errors.push(`${c.header}“${raw}”不是数字`);
      else if (c.positive && !(n > 0)) errors.push(`${c.header}须大于 0`);
      else if (!c.positive && n < 0) errors.push(`${c.header}不能为负`);
      else if (c.integer && !Number.isInteger(n)) errors.push(`${c.header}须为整数`);
      data[c.key] = n;
    } else if (c.type === 'date') {
      const d = normalizeDate(raw);
      if (!d) errors.push(`${c.header}“${raw}”不是有效日期（如 2024-03-15）`);
      data[c.key] = d;
    } else if (c.type === 'enum') {
      const options = optionOverrides[c.key] ?? c.options ?? [];
      const code = matchOption(options, raw);
      if (!code) errors.push(`${c.header}“${raw}”不在可选值内（${options.map((o) => o.label).join(' / ')}）`);
      data[c.key] = code;
    } else {
      data[c.key] = raw;
    }
  }
  kindRules(def.kind, data, errors, warnings);
  return { data, errors, warnings };
}

const MOBILE_RE = /^1\d{10}$/;

/** 合同的表头列（合同编号除外）：同一合同只需在一行填写 */
const isGroupedHeader = (def: ImportKindDef, c: ImportColumn) => def.kind === 'contracts' && Boolean(c.contractHeader) && c.key !== 'contract_no';

/** 各类数据的行内规则（不查库） */
function kindRules(kind: ImportKind, d: ImportData, errors: string[], warnings: string[]) {
  switch (kind) {
    case 'products': {
      const attr = d.material_attribute ?? 'FINISHED';
      if (attr === 'FINISHED' && d.track_mode === 'QUANTITY') errors.push('成品只能按序列号管理');
      break;
    }
    case 'partners': {
      const hospital = d.type_code === 'TERMINAL_CUSTOMER';
      if (d.hospital_owner_phone && !MOBILE_RE.test(String(d.hospital_owner_phone))) errors.push('责任人手机须为 11 位手机号');
      if (!hospital && d.type_code && (d.customers || d.hospital_owner_name || d.hospital_owner_phone || d.engineer)) {
        warnings.push('所属客户、院内设备责任人、责任人手机、默认工程师只对医院（终端客户）有效，本行将忽略');
      }
      break;
    }
    case 'stock_serial':
      if (d.serial_number && /\s/.test(String(d.serial_number))) errors.push('SN 不能含空格');
      break;
    case 'contracts': {
      if (typeof d.executed_quantity === 'number' && typeof d.quantity === 'number' && d.executed_quantity > d.quantity) {
        errors.push(`已执行数量 ${d.executed_quantity} 超过数量 ${d.quantity}`);
      }
      break;
    }
    case 'installed':
      if (d.serial_number && /\s/.test(String(d.serial_number))) errors.push('SN 不能含空格');
      if (d.warranty_end_date && d.commissioned_at && String(d.warranty_end_date) < String(d.commissioned_at)) warnings.push('保修截止早于启用日期（已过保）');
      break;
    default:
      break;
  }
}

// --------------------------------------------
// 合同：按合同编号分组，表头列须一致
// --------------------------------------------
export interface ContractGroup {
  contract_no: string;
  /** 合同信息（各行第一个非空值） */
  header: ImportData;
  /** 组内各行（原索引） */
  indexes: number[];
}

/**
 * 按合同编号分组；同一合同各行的表头列有不同的非空值时，在后出现的行上报错。
 * 返回分组与每行的错误（下标对应 rows）。
 */
export function groupContractRows(def: ImportKindDef, rows: ImportData[]): { groups: ContractGroup[]; rowErrors: string[][] } {
  const headerCols = def.columns.filter((c) => c.contractHeader && c.key !== 'contract_no');
  const rowErrors = rows.map(() => [] as string[]);
  const byNo = new Map<string, ContractGroup>();
  rows.forEach((r, i) => {
    const no = String(r.contract_no ?? '').trim();
    if (!no) return;
    let g = byNo.get(no);
    if (!g) {
      g = { contract_no: no, header: { contract_no: no }, indexes: [] };
      byNo.set(no, g);
    }
    g.indexes.push(i);
    for (const c of headerCols) {
      const v = r[c.key];
      if (v === null || v === undefined || v === '') continue;
      const cur = g.header[c.key];
      if (cur === null || cur === undefined || cur === '') {
        g.header[c.key] = v;
      } else if (String(cur) !== String(v)) {
        rowErrors[i].push(`${c.header}“${v}”与本合同其他行（“${cur}”）不一致`);
      }
    }
  });
  return { groups: Array.from(byNo.values()), rowErrors };
}

/** 合同信息（分组合并后）的必填与规则：表头必填列、销售合同的医院 / 项目 / 质保期、质保起止顺序 */
export function contractGroupErrors(def: ImportKindDef, header: ImportData): string[] {
  const errors: string[] = [];
  const empty = (v: ImportValue | undefined) => v === null || v === undefined || v === '';
  for (const c of def.columns) {
    if (c.contractHeader && c.required && c.key !== 'contract_no' && empty(header[c.key])) errors.push(`${c.header}必填`);
  }
  if (header.contract_type === 'SALES') {
    for (const [k, label] of [['hospital', '医院'], ['project_name', '项目名称'], ['warranty_start_date', '质保开始'], ['warranty_end_date', '质保截止']] as const) {
      if (empty(header[k])) errors.push(`销售合同${label}必填`);
    }
  }
  if (header.warranty_start_date && header.warranty_end_date && String(header.warranty_end_date) < String(header.warranty_start_date)) errors.push('质保截止不能早于质保开始');
  return errors;
}

// --------------------------------------------
// 预览结果
// --------------------------------------------
export interface ImportRowResult {
  row_no: number;
  action: ImportAction;
  /** 本行对应的对象（SN、型号编码、合同编号、名称），便于对照 */
  key: string;
  errors: string[];
  warnings: string[];
  /** 说明（更新哪些列、将新建安装位置等），不影响导入 */
  info?: string;
}

export interface ImportSummary {
  total: number;
  create: number;
  update: number;
  skip: number;
  error_rows: number;
  warning_rows: number;
}

/** 新增 / 更新 / 跳过只数没有错误的行 */
export function summarizeImport(results: ImportRowResult[]): ImportSummary {
  const ok = results.filter((r) => r.errors.length === 0);
  return {
    total: results.length,
    create: ok.filter((r) => r.action === 'CREATE').length,
    update: ok.filter((r) => r.action === 'UPDATE').length,
    skip: ok.filter((r) => r.action === 'SKIP').length,
    error_rows: results.filter((r) => r.errors.length > 0).length,
    warning_rows: results.filter((r) => r.errors.length === 0 && r.warnings.length > 0).length,
  };
}

/** 一次最多导入的行数 */
export const IMPORT_MAX_ROWS = 5000;
/** 上传文件大小上限 */
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;

// --------------------------------------------
// 接口返回（前端用）
// --------------------------------------------
export interface ImportBatch {
  id: number;
  kind: ImportKind;
  kind_label: string;
  file_name: string | null;
  row_count: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  warning_count: number;
  doc_nos: string[];
  operator: string | null;
  operator_id: number | null;
  created_at: string;
  /** 撤销本批导入（撤销后不能再撤销） */
  undone_at: string | null;
  undone_by: string | null;
  undo_reason: string | null;
  /** 撤销生成的冲红单据 */
  undo_doc_nos: string[];
}

/** 撤销本批导入前的检查：blockers 为空才能撤销；effects 为撤销会做什么；notes 为不会还原的内容 */
export interface ImportUndoCheck {
  batch_id: number;
  kind: ImportKind;
  can_undo: boolean;
  blockers: string[];
  effects: string[];
  notes: string[];
}

export interface ImportUndoResult extends ImportUndoCheck {
  doc_nos: string[];
}

export interface ImportKindView extends ImportKindDef {
  last_batch: Pick<ImportBatch, 'id' | 'file_name' | 'row_count' | 'created_at' | 'operator'> | null;
}

export interface ImportParseResult {
  kind: ImportKind;
  file_name: string | null;
  rows: SourceRow[];
  header_found: boolean;
  unknown_headers: string[];
  missing_required: string[];
}

export interface ImportPreviewResult {
  kind: ImportKind;
  results: ImportRowResult[];
  summary: ImportSummary;
}

export interface ImportCommitResult extends ImportPreviewResult {
  batch_id: number;
  doc_nos: string[];
}
