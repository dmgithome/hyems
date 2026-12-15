// --------------------------------------------
// 全局唯一自动编码规则（前后端与测试共用）
// 系统内所有资料编码均按资料类型自动生成并全局唯一，禁止前端要求用户手工输入编码。
// --------------------------------------------

export type AutoCodeKind =
  | 'WAREHOUSE'
  | 'WAREHOUSE_BIN'
  | 'PRODUCT'
  | 'ROLE'
  | 'ENUM_TYPE'
  | 'ENUM_ITEM'
  | 'CUSTOM_FIELD'
  | 'ACCEPTANCE_TEST'
  | 'EXAM_ITEM'
  | 'QUIZ_QUESTION';

export interface AutoCodeSpec {
  /** 编码前缀（用于序列号分组与可读分类） */
  prefix: string;
  /** 前缀与序号之间的分隔符 */
  sep: string;
  /** 序号最小补零宽度 */
  width: number;
  /** 是否输出小写（如自定义字段 Key） */
  lowercase?: boolean;
}

export const AUTO_CODE_PLACEHOLDER = '保存后系统自动生成';

const CUSTOM_FIELD_SUBPREFIX: Record<string, string> = {
  DEVICE: 'cf_dev',
  SALES_CONTRACT: 'cf_sc',
  PURCHASE_CONTRACT: 'cf_pc',
  COMPANY: 'cf_cmp',
  PRODUCT: 'cf_prd',
  REPAIR: 'cf_rep',
  RETURN: 'cf_ret',
  LOAN: 'cf_loan',
  LOAN_CONTRACT: 'cf_lc',
  ONE_TIME_PURCHASE: 'cf_otp',
};

/** 根据资料类型（与可选子类型）返回自动编码格式规范 */
export function autoCodeSpec(kind: AutoCodeKind, subType?: string | null): AutoCodeSpec {
  const sub = String(subType ?? '').trim().toUpperCase();
  switch (kind) {
    case 'WAREHOUSE':
      if (sub === 'SITE_SPARE') return { prefix: 'SP', sep: '-', width: 3 };
      return { prefix: 'WH', sep: '-', width: 3 };
    case 'WAREHOUSE_BIN':
      return { prefix: 'BIN', sep: '-', width: 4 };
    case 'PRODUCT':
      if (sub === 'PART') return { prefix: 'PRT', sep: '-', width: 4 };
      if (sub === 'FINISHED' || !sub) return { prefix: 'PRD', sep: '-', width: 4 };
      return { prefix: 'MAT', sep: '-', width: 4 };
    case 'ROLE':
      return { prefix: 'ROLE', sep: '_', width: 4 };
    case 'ENUM_TYPE':
      return { prefix: 'DICT', sep: '_', width: 4 };
    case 'ENUM_ITEM':
      return { prefix: 'ENUM', sep: '_', width: 4 };
    case 'CUSTOM_FIELD': {
      const prefix = CUSTOM_FIELD_SUBPREFIX[sub] ?? 'cf_fld';
      return { prefix, sep: '_', width: 4, lowercase: true };
    }
    case 'ACCEPTANCE_TEST':
      return { prefix: 'AT', sep: '-', width: 4 };
    case 'EXAM_ITEM':
      return { prefix: 'EX', sep: '-', width: 4 };
    case 'QUIZ_QUESTION':
      return { prefix: 'QZ', sep: '-', width: 4 };
  }
}

/** 根据规范与序号拼装编码 */
export function formatAutoCode(spec: AutoCodeSpec, seq: number): string {
  const num = String(Math.max(1, Math.trunc(seq))).padStart(spec.width, '0');
  const raw = `${spec.prefix}${spec.sep}${num}`;
  return spec.lowercase ? raw.toLowerCase() : raw.toUpperCase();
}
