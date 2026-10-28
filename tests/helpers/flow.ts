// 测试辅助：合同按合同流程审核（S2 起审核状态只能经由流程变化）
import { randomUUID } from 'node:crypto';

type ApiFetch = <T = any>(path: string, init?: RequestInit) => Promise<T>;

/** 把某类合同流程配置为单个审批环节（处理人为合同负责人；测试模式下解析为内置 Admin，发起即自动通过） */
export async function useSingleApprovalFlow(apiFetch: ApiFetch, type: 'PURCHASE' | 'SALES') {
  await apiFetch(`/contract-flows/config/${type}`, {
    method: 'PUT',
    body: JSON.stringify({
      steps: [{ name: '审批', kind: 'APPROVE', handler_type: 'OWNER', handler_user_ids: [], pass_mode: 'ANY', overdue_action: 'REMIND', enabled: true }],
      settings: { change_step_seqs: 'ALL' },
    }),
  });
}

/** 提交审批并逐个同意待我处理的审批环节，直到合同已审核 */
export async function approveContractViaFlow(apiFetch: ApiFetch, type: 'purchase' | 'sales', id: number, opts: { configure?: boolean } = {}) {
  if (opts.configure !== false) await useSingleApprovalFlow(apiFetch, type === 'purchase' ? 'PURCHASE' : 'SALES');
  let axis = await apiFetch<any>(`/contracts/${type}/${id}/flow/submit`, { method: 'POST', body: JSON.stringify({}) });
  for (let i = 0; i < 10 && axis.contract.audit_status !== 'APPROVED'; i++) {
    const task = (axis.my_tasks as any[]).find((t) => t.ops.includes('approve'));
    if (!task) break;
    axis = await apiFetch<any>(`/flow-tasks/${task.id}/approve`, { method: 'POST', body: JSON.stringify({}) });
  }
  if (axis.contract.audit_status !== 'APPROVED') throw new Error(`approveContractViaFlow: ${type} #${id} 未审核通过`);
  return axis;
}

/** 无明细的合同：补一条与总额相等的明细后审核通过 */
export async function addLineAndApprove(apiFetch: ApiFetch, type: 'purchase' | 'sales', id: number, amount: number) {
  const product = await apiFetch<{ id: number }>('/products', {
    method: 'POST',
    body: JSON.stringify({ model_code: `FLOW-${randomUUID().slice(0, 8)}`, model_name: '流程测试型号', standard_price: amount }),
  });
  const line = await apiFetch<{ id: number }>(`/${type}-contracts/${id}/lines`, {
    method: 'POST',
    body: JSON.stringify({ product_model_id: product.id, quantity: 1, unit_price: amount }),
  });
  await approveContractViaFlow(apiFetch, type, id);
  return { product, line };
}
