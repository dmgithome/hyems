// --------------------------------------------
// 响应金额脱敏：无 contract.amount.view 时整份响应递归处理
// 除金额字段本身外，还处理日志与版本中携带的金额：
//   - 字段变更记录（field / field_name 为金额字段）的前后值
//   - 版本快照 JSON 字符串
//   - 描述文字中的“¥123.45”
// --------------------------------------------
import { AMOUNT_FIELD_KEYS } from '../../shared/domain/permissions';

const MONEY_TEXT = /¥\s?-?[\d,]+(?:\.\d+)?/g;
const CHANGE_VALUE_KEYS = new Set(['before', 'after', 'old_value', 'new_value']);
const JSON_STRING_KEYS = new Set(['snapshot_json', 'diff_json']);
const TEXT_KEYS = new Set(['description', 'summary']);

export function maskResponseAmounts<T>(value: T, extraKeys: ReadonlySet<string> = new Set()): T {
  const isAmountKey = (key: string) => AMOUNT_FIELD_KEYS.has(key) || extraKeys.has(key);

  const visit = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(visit);
    if (!v || typeof v !== 'object' || v instanceof Date) return v;

    const obj = v as Record<string, unknown>;
    const changedField = typeof obj.field === 'string' ? obj.field : typeof obj.field_name === 'string' ? obj.field_name : null;
    const isAmountChange = changedField !== null && isAmountKey(changedField);
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(obj)) {
      if (child === undefined) {
        out[key] = undefined;
      } else if (isAmountKey(key) || (isAmountChange && CHANGE_VALUE_KEYS.has(key))) {
        out[key] = null;
      } else if (JSON_STRING_KEYS.has(key) && typeof child === 'string') {
        try {
          out[key] = JSON.stringify(visit(JSON.parse(child)));
        } catch {
          out[key] = null;
        }
      } else if (TEXT_KEYS.has(key) && typeof child === 'string') {
        out[key] = child.replace(MONEY_TEXT, '¥***');
      } else {
        out[key] = visit(child);
      }
    }
    return out;
  };
  return visit(value) as T;
}
