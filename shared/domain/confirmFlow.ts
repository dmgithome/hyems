// --------------------------------------------
// 确认环节（S5，纯函数）：报废、让步接收、盘点差异的确认，规则与合同流程一样简单——
// 每个环节只配：名称、谁确认、时限、超时怎么办；另可设“金额达到多少才需要本环节”。
// 处理人解析、自动通过、截止时间复用 contractFlow.ts 与 workCalendar.ts。
// --------------------------------------------
import type { RuleViolation } from './org';
import type { ForwardToType, OverdueAction } from './contractFlow';
import type { TimeUnit } from './workCalendar';

export type ConfirmBizType = 'SCRAP' | 'CONCESSION' | 'STOCKTAKE';
/** 指定人员 / 发起人上级 / 单据所在仓库负责人 / 运维负责人（提醒设置中的运维负责人） */
export type ConfirmHandlerType = 'USERS' | 'SUBMITTER_MANAGER' | 'WAREHOUSE_MANAGER' | 'OPS_LEAD';

export const CONFIRM_BIZ_LABELS: Record<ConfirmBizType, string> = {
  SCRAP: '报废',
  CONCESSION: '让步接收',
  STOCKTAKE: '盘点差异',
};

export const CONFIRM_HANDLER_LABELS: Record<ConfirmHandlerType, string> = {
  USERS: '指定人员',
  SUBMITTER_MANAGER: '发起人的直属上级',
  WAREHOUSE_MANAGER: '仓库负责人',
  OPS_LEAD: '运维负责人',
};

export interface ConfirmStepConfig {
  seq: number;
  name: string;
  handler_type: ConfirmHandlerType;
  handler_user_ids: number[];
  time_limit?: number | null;
  time_unit?: Exclude<TimeUnit, 'CONTRACT_DATE'> | null;
  overdue_action: OverdueAction;
  forward_to_type?: ForwardToType | null;
  forward_to_user_id?: number | null;
  forward_after_work_hours?: number | null;
  /** 业务金额低于该值时本环节自动跳过（如“差异金额达到 1 万元才需要财务”） */
  min_amount?: number | null;
  enabled: boolean;
}

export type ConfirmStatus = 'RUNNING' | 'APPROVED' | 'RETURNED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED';

export const CONFIRM_STATUS_LABELS: Record<ConfirmStatus, string> = {
  RUNNING: '确认中',
  APPROVED: '已通过',
  RETURNED: '已退回',
  REJECTED: '不同意',
  WITHDRAWN: '已撤回',
  CANCELLED: '已取消',
};

/** 默认配置（示例，可在“仓储设置”中修改环节名称、处理人、时限、超时转交） */
export const DEFAULT_CONFIRM_STEPS: Record<ConfirmBizType, ConfirmStepConfig[]> = {
  SCRAP: [
    { seq: 1, name: '鉴定', handler_type: 'OPS_LEAD', handler_user_ids: [], time_limit: 2, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true },
    { seq: 2, name: '审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], time_limit: 2, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true },
  ],
  CONCESSION: [
    { seq: 1, name: '让步接收审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], time_limit: 1, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true },
  ],
  STOCKTAKE: [
    { seq: 1, name: '差异审批', handler_type: 'SUBMITTER_MANAGER', handler_user_ids: [], time_limit: 2, time_unit: 'WORK_DAY', overdue_action: 'REMIND', enabled: true },
    // 选好财务人员后启用：差异金额达到 1 万元时需要财务确认
    { seq: 2, name: '财务确认', handler_type: 'USERS', handler_user_ids: [], time_limit: 2, time_unit: 'WORK_DAY', overdue_action: 'REMIND', min_amount: 10000, enabled: false },
  ],
};

/** 没有启用的环节：允许（小公司可全部关闭），单据提交后直接生效，日志记这句话 */
export const DIRECT_EFFECT_TEXT = '未配置确认环节，直接生效';

/** 是否全部关闭（提交即生效） */
export const confirmStepsOff = (steps: Pick<ConfirmStepConfig, 'enabled'>[]) => !steps.some((s) => s.enabled);

/** 环节配置校验；允许零个启用环节（直接生效） */
export function validateConfirmSteps(steps: ConfirmStepConfig[], ctx: { activeUserIds: ReadonlySet<number> }): RuleViolation[] {
  const v: RuleViolation[] = [];
  steps.forEach((s, i) => {
    const at = (msg: string) => v.push({ field: `steps[${i}]`, message: `第 ${i + 1} 个环节${s.name ? `「${s.name}」` : ''}：${msg}` });
    if (!s.name || !s.name.trim()) at('请填写环节名称');
    if (!Object.keys(CONFIRM_HANDLER_LABELS).includes(s.handler_type)) at('处理人类型不合法');
    if (s.handler_type === 'USERS') {
      if (s.enabled && (!s.handler_user_ids || s.handler_user_ids.length === 0)) at('请选择处理人');
      if ((s.handler_user_ids || []).some((id) => !ctx.activeUserIds.has(id))) at('指定人员中有已停用或不存在的用户');
    }
    if (s.time_unit || s.time_limit != null) {
      if (!s.time_unit || !['WORK_HOUR', 'WORK_DAY', 'NATURAL_DAY'].includes(s.time_unit) || !(Number(s.time_limit) > 0)) at('时限必须为正数并选择单位');
    }
    if (s.overdue_action === 'FORWARD') {
      if (!s.time_unit) at('设置了超时转交时必须设置时限');
      if (s.forward_to_type === 'USER') {
        if (!s.forward_to_user_id || !ctx.activeUserIds.has(s.forward_to_user_id)) at('超时转交的接手人需为在职用户');
      } else if (s.forward_to_type !== 'HANDLER_MANAGER') at('请选择超时转交给谁');
    } else if (s.overdue_action !== 'REMIND') at('超时处理只能是提醒或转交');
    if (s.min_amount != null && !(Number(s.min_amount) >= 0)) at('金额门槛不能为负');
  });
  return v;
}

/** 本次需要走的环节：启用、且业务金额达到门槛 */
export function activeConfirmSteps(steps: ConfirmStepConfig[], amount: number | null | undefined): { steps: ConfirmStepConfig[]; skipped: ConfirmStepConfig[] } {
  const enabled = steps.filter((s) => s.enabled).sort((a, b) => a.seq - b.seq);
  const skipped = enabled.filter((s) => s.min_amount != null && Number(s.min_amount) > 0 && Number(amount || 0) < Number(s.min_amount));
  return { steps: enabled.filter((s) => !skipped.includes(s)), skipped };
}

/** 原始处理人（解析代理、停用前） */
export function rawConfirmHandlers(
  step: Pick<ConfirmStepConfig, 'handler_type' | 'handler_user_ids'>,
  ctx: { submitterId: number; managerOf: ReadonlyMap<number, number | null | undefined>; warehouseManagerIds: number[]; opsLeadId: number | null }
): number[] {
  switch (step.handler_type) {
    case 'USERS':
      return step.handler_user_ids || [];
    case 'SUBMITTER_MANAGER': {
      const m = ctx.managerOf.get(ctx.submitterId);
      return m ? [m] : [];
    }
    case 'WAREHOUSE_MANAGER':
      return ctx.warehouseManagerIds;
    case 'OPS_LEAD':
      return ctx.opsLeadId ? [ctx.opsLeadId] : [];
    default:
      return [];
  }
}
