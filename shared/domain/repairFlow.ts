// --------------------------------------------
// 维修工单状态与公开简卡（S4，纯函数）
// 状态只在 待处理 → 维修中 → 已完成、已完成 → 维修中（重新打开）之间变化
// --------------------------------------------
import type { RuleViolation } from './org';

export type RepairStatusId = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED';
export type RepairSource = 'PC' | 'MOBILE' | 'PUBLIC_SCAN' | 'PROXY';
export type RepairAction = 'ACCEPT' | 'COMPLETE' | 'REOPEN';

export const REPAIR_STATUS_LABEL: Record<RepairStatusId, string> = { PENDING: '待处理', PROCESSING: '维修中', COMPLETED: '已完成', CANCELLED: '已取消' };
export const REPAIR_SOURCE_LABEL: Record<RepairSource, string> = { PC: '电脑端', MOBILE: '手机', PUBLIC_SCAN: '扫码报修', PROXY: '代录' };
export const REPAIR_CATEGORIES = ['HARDWARE', 'SOFTWARE', 'HUMAN_DAMAGE', 'OTHER'] as const;
export const REPAIR_CATEGORY_LABEL: Record<(typeof REPAIR_CATEGORIES)[number], string> = {
  HARDWARE: '硬件故障', SOFTWARE: '软件故障', HUMAN_DAMAGE: '人为损坏', OTHER: '其他',
};

/** 扫码报修可选的故障现象 */
export const PUBLIC_SYMPTOMS = ['无法开机', '屏幕无显示', '无法识别 / 扫码失败', '柜门打不开', '网络断开', '温度报警', '异响 / 异味', '冒烟 / 进水', '其他'] as const;

const isCategory = (v: unknown) => REPAIR_CATEGORIES.includes(v as any);

/** 创建：电脑端须选问题分类；手机、扫码、代录可暂不填，完成前补齐 */
export function validateRepairCreate(input: { source: RepairSource; problem_category?: string | null }): RuleViolation[] {
  const category = input.problem_category;
  if (category && !isCategory(category)) return [{ field: 'problem_category', message: '无效的问题分类值' }];
  if (!category && input.source === 'PC') return [{ field: 'problem_category', message: '问题分类(problem_category)为必填字段' }];
  return [];
}

export interface RepairState {
  status_id: RepairStatusId;
  problem_category?: string | null;
  result_notes?: string | null;
}

/** 状态流转（Property 8）：返回下一状态或违反的规则 */
export function nextRepairStatus(
  current: RepairState,
  action: RepairAction,
  input: { problem_category?: string | null; result_notes?: string | null; reason?: string | null } = {}
): { status: RepairStatusId } | { error: string; conflict?: boolean } {
  switch (action) {
    case 'ACCEPT':
      if (current.status_id !== 'PENDING') return { error: current.status_id === 'PROCESSING' ? '工单已有人接单' : '工单已完成', conflict: true };
      return { status: 'PROCESSING' };
    case 'COMPLETE': {
      if (current.status_id !== 'PROCESSING') return { error: current.status_id === 'PENDING' ? '请先接单' : '工单已完成', conflict: true };
      const category = input.problem_category ?? current.problem_category;
      if (!category) return { error: '请先选择问题分类' };
      if (!isCategory(category)) return { error: '无效的问题分类值' };
      const result = input.result_notes ?? current.result_notes;
      if (!result || !String(result).trim()) return { error: '请填写结果说明' };
      return { status: 'COMPLETED' };
    }
    case 'REOPEN':
      if (current.status_id !== 'COMPLETED') return { error: '只有已完成的工单可以重新打开', conflict: true };
      if (!input.reason || !String(input.reason).trim()) return { error: '请填写重新打开的原因' };
      return { status: 'PROCESSING' };
    default:
      return { error: '操作无效' };
  }
}

// --------------------------------------------
// 公开简卡（Property 6）：未登录扫码只返回这些字段
// --------------------------------------------
export const PUBLIC_DEVICE_FIELDS = ['serial_number', 'model_name', 'model_code', 'unit_name', 'after_sales_phone', 'open_report_no'] as const;

export type PublicDeviceCard = Record<(typeof PUBLIC_DEVICE_FIELDS)[number], string | null>;

export function toPublicDeviceCard(
  device: { serial_number: string; model_name?: string | null; model_code?: string | null },
  extra: { unit_name?: string | null; after_sales_phone?: string | null; open_report_no?: string | null }
): PublicDeviceCard {
  return {
    serial_number: device.serial_number,
    model_name: device.model_name ?? null,
    model_code: device.model_code ?? null,
    unit_name: extra.unit_name ?? null,
    after_sales_phone: extra.after_sales_phone ?? null,
    open_report_no: extra.open_report_no ?? null,
  };
}

export const isMobilePhone = (v: unknown) => typeof v === 'string' && /^1\d{10}$/.test(v.trim());
