import { z } from 'zod';
import { DATA_SCOPE_TYPES } from '../../domain/permissions';

// --------------------------------------------
// 组织与认证 Shared Contracts（前端表单与后端入参共用）
// --------------------------------------------

const optionalId = z.preprocess(
  (v) => (v === '' || v === undefined ? null : v),
  z.coerce.number().int().positive().nullable()
);
const optionalText = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().nullable().optional());

export const loginSchema = z.object({
  mobile: z.string().trim().min(1, '请填写手机号'),
  password: z.string().min(1, '请填写密码'),
  client: z.enum(['PC', 'MOBILE']).default('PC'),
});

export const changePasswordSchema = z.object({
  old_password: z.string().min(1, '请填写原密码'),
  new_password: z.string().min(1, '请填写新密码'),
});

export const departmentSchema = z.object({
  name: z.string().trim().min(1, '请填写部门名称'),
  /** 根部门为空，其余部门必填（后端校验） */
  parent_id: optionalId.optional(),
  sort_order: z.coerce.number().int().default(0),
});

export const dataScopeSchema = z.object({
  scope_type: z.enum(DATA_SCOPE_TYPES as [string, ...string[]]),
  ref_id: optionalId.optional(),
});

const userBaseSchema = z.object({
  display_name: z.string().trim().min(1, '请填写姓名'),
  mobile: z.string().trim().min(1, '请填写手机号'),
  email: optionalText,
  department_id: z.coerce.number().int().positive('请选择所属部门'),
  title: optionalText,
  manager_id: optionalId.optional(),
  roles: z.array(z.string().trim().min(1)).min(1, '至少选择一个角色'),
  /** 不传时按所选角色的默认数据范围生成 */
  data_scopes: z.array(dataScopeSchema).optional(),
});

export const userCreateSchema = userBaseSchema;
export const userUpdateSchema = userBaseSchema;

export const userDisableSchema = z.object({
  task_receiver_id: optionalId.optional(),
  contract_receiver_id: optionalId.optional(),
  new_manager_id: optionalId.optional(),
  assignment_receiver_id: optionalId.optional(),
});

export const roleCreateSchema = z.object({
  code: z.string().trim().optional(),
  name: z.string().trim().min(1, '请填写角色名称'),
  description: optionalText,
  default_scope: z.enum(DATA_SCOPE_TYPES as [string, ...string[]]).optional(),
  permissions: z.array(z.string()).min(1, '至少勾选一个权限点'),
});

export const roleUpdateSchema = roleCreateSchema.omit({ code: true });

export const delegationCreateSchema = z.object({
  user_id: optionalId.optional(),
  delegate_user_id: z.coerce.number().int().positive('请选择代理人'),
  start_at: z.string().min(1, '请填写开始时间'),
  end_at: z.string().min(1, '请填写结束时间'),
  reason: optionalText,
});

export const ownerTransferSchema = z.object({
  owner_id: z.coerce.number().int().positive('请选择合同负责人'),
  reason: optionalText,
});

export type UserCreatePayload = z.infer<typeof userCreateSchema>;
export type DelegationCreatePayload = z.infer<typeof delegationCreateSchema>;
