import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Building2, ChevronDown, ChevronRight, Edit2, KeyRound, Plus, Trash2, UserPlus, UserX, UserCheck, X } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { Modal } from './Modal';
import { ConfirmDialog } from './ConfirmDialog';
import { UserPicker } from './UserPicker';
import { DATA_SCOPE_LABELS } from '../types';
import type { Company, DataScope, DataScopeType, Department, HandoverPreview, Role, UserDetail, UserInput } from '../types';

const SCOPE_TYPES = Object.keys(DATA_SCOPE_LABELS) as DataScopeType[];

const emptyUser = (departmentId: number | null): UserInput => ({
  display_name: '',
  mobile: '',
  email: '',
  department_id: departmentId ?? 0,
  title: '',
  manager_id: null,
  roles: [],
  data_scopes: [],
});

const formatTime = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '—');

/** 按所选角色的 default_scope 推导默认数据范围（指定客户 / 医院需单独选，或由运维档案自动放行） */
function deriveScopesFromRoles(roleCodes: string[], roles: Role[]): DataScope[] {
  const byCode = new Map(roles.map((r) => [r.code, r.default_scope]));
  const types = new Set<DataScopeType>();
  for (const code of roleCodes) {
    const s = byCode.get(code);
    if (s && s !== 'CUSTOMER' && s !== 'TERMINAL_CUSTOMER') types.add(s);
  }
  if (types.size === 0 && roleCodes.length > 0) types.add('SELF');
  return Array.from(types).map((scope_type) => ({ scope_type, ref_id: null }));
}

function scopesMatchDerived(current: DataScope[] | undefined, derived: DataScope[]): boolean {
  if (!current || current.length === 0) return true;
  if (current.some((s) => s.scope_type === 'CUSTOMER' || s.scope_type === 'TERMINAL_CUSTOMER')) return false;
  const a = Array.from(new Set(current.map((s) => s.scope_type))).sort().join(',');
  const b = Array.from(new Set(derived.map((s) => s.scope_type))).sort().join(',');
  return a === b;
}

// --------------------------------------------
// 部门树
// --------------------------------------------
const DepartmentTree: React.FC<{
  departments: Department[];
  selectedId: number | null;
  onSelect: (id: number | null) => void;
}> = ({ departments, selectedId, onSelect }) => {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const childrenOf = useMemo(() => {
    const map = new Map<number | null, Department[]>();
    for (const d of departments) map.set(d.parent_id, [...(map.get(d.parent_id) ?? []), d]);
    return map;
  }, [departments]);

  const renderNode = (dept: Department, depth: number): React.ReactNode => {
    const children = childrenOf.get(dept.id) ?? [];
    const open = !collapsed.has(dept.id);
    const active = selectedId === dept.id;
    return (
      <div key={dept.id}>
        <div
          onClick={() => onSelect(dept.id)}
          className={`flex cursor-pointer items-center gap-1 rounded-lg py-2 pr-2 text-sm ${active ? 'bg-[var(--ew-secondary-tint)] font-medium text-[var(--ew-secondary)]' : 'text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)]'}`}
          style={{ paddingLeft: 8 + depth * 16 }}
        >
          <button
            type="button"
            className="p-0.5"
            style={{ visibility: children.length ? 'visible' : 'hidden' }}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(dept.id)) next.delete(dept.id); else next.add(dept.id);
                return next;
              });
            }}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <span className="flex-1 truncate">{dept.name}</span>
          <span className="text-xs text-[var(--ew-text-muted)]">{dept.user_count}</span>
        </div>
        {open && children.map((c) => renderNode(c, depth + 1))}
      </div>
    );
  };

  return (
    <div className="space-y-0.5">
      <div
        onClick={() => onSelect(null)}
        className={`cursor-pointer rounded-lg px-3 py-2 text-sm ${selectedId === null ? 'bg-[var(--ew-secondary-tint)] font-medium text-[var(--ew-secondary)]' : 'text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)]'}`}
      >
        全部人员
      </div>
      {(childrenOf.get(null) ?? []).map((root) => renderNode(root, 0))}
    </div>
  );
};

// --------------------------------------------
// 数据范围编辑
// --------------------------------------------
const DataScopeEditor: React.FC<{ value: DataScope[]; onChange: (v: DataScope[]) => void; companies: Company[] }> = ({ value, onChange, companies }) => {
  const customers = companies.filter((c) => (c.type_code || '').toUpperCase() === 'CUSTOMER');
  const terminals = companies.filter((c) => (c.type_code || '').toUpperCase() === 'TERMINAL_CUSTOMER');
  const update = (index: number, patch: Partial<DataScope>) => onChange(value.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-2">
      {value.map((scope, index) => {
        const refs = scope.scope_type === 'CUSTOMER' ? customers : scope.scope_type === 'TERMINAL_CUSTOMER' ? terminals : null;
        return (
          <div key={index} className="flex gap-2">
            <div style={{ width: 160, flexShrink: 0 }}>
              <select className="ew-input" value={scope.scope_type} onChange={(e) => update(index, { scope_type: e.target.value as DataScopeType, ref_id: null })}>
                {SCOPE_TYPES.map((t) => <option key={t} value={t}>{DATA_SCOPE_LABELS[t]}</option>)}
              </select>
            </div>
            <div className="min-w-0 flex-1">
              {refs && (
                <select className="ew-input" value={scope.ref_id ?? ''} onChange={(e) => update(index, { ref_id: e.target.value ? Number(e.target.value) : null })} required>
                  <option value="">{scope.scope_type === 'CUSTOMER' ? '选择客户' : '选择终端客户（医院）'}</option>
                  {refs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </div>
            <button type="button" className="ew-btn-outline ew-btn-icon-sm" onClick={() => onChange(value.filter((_, i) => i !== index))} aria-label="删除范围">
              <X size={14} />
            </button>
          </div>
        );
      })}
      <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => onChange([...value, { scope_type: 'SELF', ref_id: null }])}>
        <Plus size={14} /> 添加数据范围
      </button>
      <p className="ew-hint">多条范围取并集；不设置时按所选角色的默认范围。</p>
    </div>
  );
};

// --------------------------------------------
// 页面
// --------------------------------------------
export const UserAdmin: React.FC = () => {
  const me = useStore((s) => s.currentUser);
  const usersVersion = useStore((s) => s.refreshVersions.users);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [users, setUsers] = useState<UserDetail[]>([]);
  const [selectedDept, setSelectedDept] = useState<number | null>(null);
  const [filters, setFilters] = useState({ q: '', role: '', status: 'ACTIVE' });

  const [deptModal, setDeptModal] = useState<{ id: number | null; name: string; parent_id: number | null; sort_order: number } | null>(null);
  const [confirmDeleteDept, setConfirmDeleteDept] = useState<Department | null>(null);
  const [userModal, setUserModal] = useState<{ id: number | null; form: UserInput } | null>(null);
  const [passwordNotice, setPasswordNotice] = useState<{ name: string; mobile: string; password: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState<UserDetail | null>(null);
  const [disableTarget, setDisableTarget] = useState<{ user: UserDetail; preview: HandoverPreview } | null>(null);
  const [handover, setHandover] = useState<{ task_receiver_id: number | null; contract_receiver_id: number | null; new_manager_id: number | null }>({
    task_receiver_id: null, contract_receiver_id: null, new_manager_id: null,
  });

  const roleName = useMemo(() => new Map(roles.map((r) => [r.code, r.name])), [roles]);
  const deptById = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);

  const loadUsers = async () => {
    setUsers(await api.getUsers({
      q: filters.q || undefined,
      role: filters.role || undefined,
      status: filters.status,
      department_id: selectedDept ?? undefined,
    }));
  };

  useEffect(() => {
    api.getDepartments().then(setDepartments).catch((e) => toast.error(e.message));
    api.getRoles().then(setRoles).catch(() => setRoles([]));
    api.getCompanies().then(setCompanies).catch(() => setCompanies([]));
  }, [usersVersion]);

  useEffect(() => {
    loadUsers().catch((e) => toast.error(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDept, filters, usersVersion]);

  // ---------- 部门 ----------
  const rootId = departments.find((d) => d.parent_id === null)?.id ?? null;
  const openDeptModal = (dept: Department | null) => {
    if (dept) setDeptModal({ id: dept.id, name: dept.name, parent_id: dept.parent_id, sort_order: dept.sort_order });
    else setDeptModal({ id: null, name: '', parent_id: selectedDept ?? rootId, sort_order: 0 });
  };
  const saveDept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptModal) return;
    try {
      if (deptModal.id) await api.updateDepartment(deptModal.id, { name: deptModal.name, parent_id: deptModal.parent_id, sort_order: deptModal.sort_order });
      else await api.createDepartment({ name: deptModal.name, parent_id: deptModal.parent_id ?? rootId!, sort_order: deptModal.sort_order });
      setDeptModal(null);
      toast.success('部门已保存');
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  // ---------- 用户 ----------
  const openUserModal = (user: UserDetail | null) => {
    if (!user) return setUserModal({ id: null, form: emptyUser(selectedDept ?? rootId) });
    setUserModal({
      id: user.id,
      form: {
        display_name: user.display_name, mobile: user.mobile, email: user.email ?? '', department_id: user.department_id,
        title: user.title ?? '', manager_id: user.manager_id ?? null, roles: user.roles,
        data_scopes: user.data_scopes.map((s) => ({ scope_type: s.scope_type, ref_id: s.ref_id ?? null })),
      },
    });
  };
  const saveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userModal) return;
    const form = userModal.form;
    if (form.roles.length === 0) return toast.error('至少选择一个角色');
    try {
      if (userModal.id) {
        await api.updateUser(userModal.id, form);
        toast.success('用户已保存');
      } else {
        const { initial_password } = await api.createUser(form);
        setPasswordNotice({ name: form.display_name, mobile: form.mobile, password: initial_password });
      }
      setUserModal(null);
    } catch (err: any) {
      toast.error(err.message);
    }
  };
  const updateForm = (patch: Partial<UserInput>) => setUserModal((m) => (m ? { ...m, form: { ...m.form, ...patch } } : m));

  const resetPassword = async () => {
    if (!confirmReset) return;
    try {
      const { initial_password } = await api.resetUserPassword(confirmReset.id);
      setPasswordNotice({ name: confirmReset.display_name, mobile: confirmReset.mobile, password: initial_password });
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const startDisable = async (user: UserDetail) => {
    try {
      const preview = await api.getHandoverPreview(user.id);
      setHandover({ task_receiver_id: null, contract_receiver_id: null, new_manager_id: null, assignment_receiver_id: null });
      setDisableTarget({ user, preview });
    } catch (err: any) {
      toast.error(err.message);
    }
  };
  const confirmDisable = async () => {
    if (!disableTarget) return;
    try {
      await api.disableUser(disableTarget.user.id, handover);
      toast.success(`已停用 ${disableTarget.user.display_name}`);
      setDisableTarget(null);
    } catch (err: any) {
      toast.error(err.message);
    }
  };
  const enable = async (user: UserDetail) => {
    try {
      await api.enableUser(user.id);
      toast.success(`已启用 ${user.display_name}`);
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const selectedDeptObj = selectedDept ? deptById.get(selectedDept) : null;

  return (
    <div className="flex h-[calc(100vh-8rem)] gap-6">
      {/* 左：部门 */}
      <div className="ew-card flex w-72 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b p-4" style={{ background: 'var(--ew-surface-low)', borderColor: 'var(--ew-outline-soft)' }}>
          <div className="flex items-center gap-2 font-semibold" style={{ color: 'var(--ew-text-secondary)' }}>
            <Building2 size={16} /> 部门
          </div>
          <button onClick={() => openDeptModal(null)} className="ew-btn-primary ew-btn-icon" title="新建部门"><Plus size={18} /></button>
        </div>
        <div className="custom-scrollbar flex-1 overflow-y-auto p-2">
          <DepartmentTree departments={departments} selectedId={selectedDept} onSelect={setSelectedDept} />
        </div>
        {selectedDeptObj && (
          <div className="flex gap-2 border-t p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            <button className="ew-btn-outline ew-btn-sm flex-1" onClick={() => openDeptModal(selectedDeptObj)}><Edit2 size={14} /> 编辑</button>
            {selectedDeptObj.parent_id !== null && (
              <button className="ew-btn-outline ew-btn-sm flex-1" onClick={() => setConfirmDeleteDept(selectedDeptObj)}><Trash2 size={14} /> 删除</button>
            )}
          </div>
        )}
      </div>

      {/* 右：用户 */}
      <div className="ew-card flex flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
          <div>
            <h2 className="text-lg font-bold text-[var(--ew-text-primary)]">{selectedDeptObj?.name ?? '全部人员'}</h2>
            <p className="text-xs text-[var(--ew-text-muted)]">共 {users.length} 人</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* .ew-input 自带 100% 宽度，用外层容器控制宽度 */}
            <div style={{ width: 176 }}>
              <input className="ew-input" placeholder="姓名 / 手机号" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
            </div>
            <div style={{ width: 144 }}>
              <select className="ew-input" value={filters.role} onChange={(e) => setFilters({ ...filters, role: e.target.value })}>
                <option value="">全部角色</option>
                {roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
              </select>
            </div>
            <div style={{ width: 112 }}>
              <select className="ew-input" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                <option value="ACTIVE">在职</option>
                <option value="DISABLED">已停用</option>
                <option value="ALL">全部</option>
              </select>
            </div>
            <button className="ew-btn-primary" onClick={() => openUserModal(null)}><UserPlus size={16} /> 新建用户</button>
          </div>
        </div>
        <div className="flex-1 overflow-auto">
          <table className="ew-table w-full text-left text-sm" style={{ minWidth: 1040 }}>
            <thead>
              <tr>
                <th className="px-4 py-3">姓名</th>
                <th className="px-4 py-3">手机号</th>
                <th className="px-4 py-3">部门 / 岗位</th>
                <th className="px-4 py-3">角色</th>
                <th className="px-4 py-3">数据范围</th>
                <th className="px-4 py-3">直属上级</th>
                <th className="px-4 py-3">最近登录</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 && (
                <tr><td colSpan={8} className="py-10 text-center text-[var(--ew-text-muted)]">没有符合条件的用户</td></tr>
              )}
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-3 font-medium text-[var(--ew-text-primary)]" style={{ whiteSpace: 'nowrap' }}>
                    {u.display_name}
                    {u.status === 'DISABLED' && <span className="ew-pill ew-pill-neutral ml-2">已停用</span>}
                    {u.must_change_password && u.status === 'ACTIVE' && <span className="ew-pill ew-pill-warning ml-2">待改密</span>}
                    {u.locked_until && new Date(u.locked_until) > new Date() && <span className="ew-pill ew-pill-danger ml-2">已锁定</span>}
                    {u.wx_bound && <span className="ew-pill ew-pill-success ml-2" title="已绑定微信，可在手机端自动登录、接收推送">微信</span>}
                  </td>
                  <td className="px-4 py-3 font-mono text-[var(--ew-text-secondary)]" style={{ whiteSpace: 'nowrap' }}>{u.mobile}</td>
                  <td className="px-4 py-3 text-[var(--ew-text-secondary)]" style={{ minWidth: 180 }}>{u.department_name}{u.title ? ` / ${u.title}` : ''}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">{u.roles.map((r) => <span key={r} className="ew-pill ew-pill-info" style={{ whiteSpace: 'nowrap' }}>{roleName.get(r) ?? r}</span>)}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-[var(--ew-text-secondary)]" style={{ minWidth: 100 }}>
                    {u.data_scopes.map((s) => (s.ref_name ? `${DATA_SCOPE_LABELS[s.scope_type]}：${s.ref_name}` : DATA_SCOPE_LABELS[s.scope_type])).join('、')}
                  </td>
                  <td className="px-4 py-3 text-[var(--ew-text-secondary)]" style={{ whiteSpace: 'nowrap' }}>{u.manager_name ?? '—'}</td>
                  <td className="px-4 py-3 text-xs text-[var(--ew-text-muted)]" style={{ whiteSpace: 'nowrap' }}>{formatTime(u.last_login_at)}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <button className="ew-btn-outline ew-btn-sm" onClick={() => openUserModal(u)} title="编辑"><Edit2 size={14} /></button>
                      <button className="ew-btn-outline ew-btn-sm" onClick={() => setConfirmReset(u)} title="重置密码"><KeyRound size={14} /></button>
                      {u.wx_bound && (
                        <button
                          className="ew-btn-outline ew-btn-sm"
                          title="解绑微信（换手机或换微信时使用，手机端会话立即失效）"
                          onClick={async () => {
                            if (!window.confirm(`解绑 ${u.display_name} 的微信？其手机端需重新登录。`)) return;
                            try {
                              await api.unbindUserWechat(u.id);
                              toast.success('已解绑微信');
                              await loadUsers();
                            } catch (e: any) {
                              toast.error(e.message);
                            }
                          }}
                        >
                          解绑微信
                        </button>
                      )}
                      {u.status === 'ACTIVE'
                        ? u.id !== me?.id && <button className="ew-btn-outline ew-btn-sm" onClick={() => startDisable(u)} title="停用"><UserX size={14} /></button>
                        : <button className="ew-btn-outline ew-btn-sm" onClick={() => enable(u)} title="启用"><UserCheck size={14} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 部门弹窗 */}
      <Modal isOpen={deptModal !== null} onClose={() => setDeptModal(null)} title={deptModal?.id ? '编辑部门' : '新建部门'}>
        {deptModal && (
          <form id="deptForm" onSubmit={saveDept} className="space-y-4">
            <label className="block">
              <span className="ew-label">部门名称</span>
              <input className="ew-input" required value={deptModal.name} onChange={(e) => setDeptModal({ ...deptModal, name: e.target.value })} />
            </label>
            {deptModal.parent_id !== null && (
              <label className="block">
                <span className="ew-label">上级部门</span>
                <select className="ew-input" value={deptModal.parent_id ?? ''} onChange={(e) => setDeptModal({ ...deptModal, parent_id: Number(e.target.value) })}>
                  {departments.filter((d) => d.id !== deptModal.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>
            )}
            <label className="block">
              <span className="ew-label">排序</span>
              <input type="number" className="ew-input" value={deptModal.sort_order} onChange={(e) => setDeptModal({ ...deptModal, sort_order: Number(e.target.value) })} />
            </label>
          </form>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className="ew-btn-outline" onClick={() => setDeptModal(null)}>取消</button>
          <button type="submit" form="deptForm" className="ew-btn-primary">保存</button>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmDeleteDept !== null}
        onClose={() => setConfirmDeleteDept(null)}
        onConfirm={async () => {
          try {
            await api.deleteDepartment(confirmDeleteDept!.id);
            setSelectedDept(null);
          } catch (err: any) {
            toast.error(err.message);
          }
        }}
        title="删除部门"
        message={`确定删除「${confirmDeleteDept?.name ?? ''}」吗？部门下有在职人员或子部门时不能删除。`}
        confirmText="删除"
        isDestructive
      />

      {/* 用户弹窗 */}
      <Modal isOpen={userModal !== null} onClose={() => setUserModal(null)} title={userModal?.id ? '编辑用户' : '新建用户'}>
        {userModal && (
          <form id="userForm" onSubmit={saveUser} className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block">
              <span className="ew-label">姓名</span>
              <input className="ew-input" required value={userModal.form.display_name} onChange={(e) => updateForm({ display_name: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">手机号（登录名）</span>
              <input className="ew-input" required inputMode="numeric" value={userModal.form.mobile} onChange={(e) => updateForm({ mobile: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">所属部门</span>
              <select className="ew-input" required value={userModal.form.department_id || ''} onChange={(e) => updateForm({ department_id: Number(e.target.value) })}>
                <option value="">请选择</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="ew-label">岗位</span>
              <input className="ew-input" value={userModal.form.title ?? ''} onChange={(e) => updateForm({ title: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">直属上级</span>
              <UserPicker
                value={userModal.form.manager_id}
                onChange={(id) => updateForm({ manager_id: id })}
                excludeIds={userModal.id ? [userModal.id] : []}
                placeholder="无"
              />
              <span className="ew-hint">审批“发起人上级”、超时升级按此查找</span>
            </label>
            <label className="block">
              <span className="ew-label">邮箱</span>
              <input className="ew-input" type="email" value={userModal.form.email ?? ''} onChange={(e) => updateForm({ email: e.target.value })} />
            </label>
            <div className="md:col-span-2">
              <span className="ew-label">角色（可多选，权限取并集）</span>
              <div className="mt-1 grid grid-cols-2 gap-2 md:grid-cols-3">
                {roles.map((r) => (
                  <label key={r.code} className="flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                    <input
                      type="checkbox"
                      checked={userModal.form.roles.includes(r.code)}
                      onChange={(e) => {
                        const prevRoles = userModal.form.roles;
                        const nextRoles = e.target.checked ? [...prevRoles, r.code] : prevRoles.filter((c) => c !== r.code);
                        const prevDerived = deriveScopesFromRoles(prevRoles, roles);
                        const shouldSyncScopes = scopesMatchDerived(userModal.form.data_scopes, prevDerived);
                        updateForm({
                          roles: nextRoles,
                          ...(shouldSyncScopes ? { data_scopes: nextRoles.length ? deriveScopesFromRoles(nextRoles, roles) : [] } : {}),
                        });
                      }}
                    />
                    <span>
                      <span className="font-medium text-[var(--ew-text-primary)]">{r.name}</span>
                      {r.description && <span className="block text-xs text-[var(--ew-text-muted)]">{r.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="md:col-span-2">
              <span className="ew-label">数据范围</span>
              <DataScopeEditor value={userModal.form.data_scopes ?? []} onChange={(v) => updateForm({ data_scopes: v })} companies={companies} />
            </div>
          </form>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className="ew-btn-outline" onClick={() => setUserModal(null)}>取消</button>
          <button type="submit" form="userForm" className="ew-btn-primary">保存</button>
        </div>
      </Modal>

      {/* 初始密码 */}
      <Modal isOpen={passwordNotice !== null} onClose={() => setPasswordNotice(null)} title="初始密码（只显示一次）">
        {passwordNotice && (
          <div className="space-y-3 text-sm">
            <p className="text-[var(--ew-text-secondary)]">请把以下信息告知 {passwordNotice.name}，首次登录需修改密码。</p>
            <div className="ew-read-panel space-y-1 font-mono">
              <div>登录手机号：{passwordNotice.mobile}</div>
              <div>初始密码：<span className="text-base font-bold">{passwordNotice.password}</span></div>
            </div>
          </div>
        )}
        <div className="mt-6 flex justify-end">
          <button className="ew-btn-primary" onClick={() => setPasswordNotice(null)}>我已记下</button>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmReset !== null}
        onClose={() => setConfirmReset(null)}
        onConfirm={resetPassword}
        title="重置密码"
        message={`将为 ${confirmReset?.display_name ?? ''} 生成新的初始密码，并使其所有设备退出登录。`}
        confirmText="重置"
      />

      {/* 停用交接 */}
      <Modal isOpen={disableTarget !== null} onClose={() => setDisableTarget(null)} title={`停用 ${disableTarget?.user.display_name ?? ''}`}>
        {disableTarget && (
          <div className="space-y-4 text-sm">
            <p className="text-[var(--ew-text-secondary)]">停用后该用户立即退出所有设备、不能再登录，历史记录保留。以下事项需先交接：</p>
            {disableTarget.preview.pending_task_count > 0 && (
              <label className="block">
                <span className="ew-label">待办与未结工单 {disableTarget.preview.pending_task_count} 条，转交给</span>
                <UserPicker value={handover.task_receiver_id} onChange={(id) => setHandover({ ...handover, task_receiver_id: id })} excludeIds={[disableTarget.user.id]} required />
              </label>
            )}
            {disableTarget.preview.contracts.length > 0 && (
              <div>
                <span className="ew-label">负责中的合同 {disableTarget.preview.contracts.length} 份，移交给</span>
                <UserPicker
                  value={handover.contract_receiver_id}
                  onChange={(id) => setHandover({ ...handover, contract_receiver_id: id })}
                  excludeIds={[disableTarget.user.id]}
                  required
                />
                <div className="ew-hint mt-1">{disableTarget.preview.contracts.map((c) => c.contract_no).join('、')}</div>
              </div>
            )}
            {(disableTarget.preview.assignment_count ?? 0) > 0 && (
              <div>
                <span className="ew-label">流程配置与长期分工 {disableTarget.preview.assignment_count} 项，接手人为</span>
                <UserPicker
                  value={handover.assignment_receiver_id}
                  onChange={(id) => setHandover({ ...handover, assignment_receiver_id: id })}
                  excludeIds={[disableTarget.user.id]}
                  required
                />
                <div className="ew-hint mt-1">{(disableTarget.preview.assignments ?? []).join('、')}</div>
              </div>
            )}
            {disableTarget.preview.subordinates.length > 0 && (
              <div>
                <span className="ew-label">下属 {disableTarget.preview.subordinates.length} 人，新的直属上级</span>
                <UserPicker value={handover.new_manager_id} onChange={(id) => setHandover({ ...handover, new_manager_id: id })} excludeIds={[disableTarget.user.id]} required />
                <div className="ew-hint mt-1">{disableTarget.preview.subordinates.map((s) => s.display_name).join('、')}</div>
              </div>
            )}
            {disableTarget.preview.delegations.length > 0 && (
              <p className="ew-hint">相关的 {disableTarget.preview.delegations.length} 条代理设置将自动取消。</p>
            )}
            {disableTarget.preview.pending_task_count === 0 && disableTarget.preview.contracts.length === 0 && (disableTarget.preview.assignment_count ?? 0) === 0 && disableTarget.preview.subordinates.length === 0 && (
              <p className="ew-hint">没有需要交接的事项。</p>
            )}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setDisableTarget(null)}>取消</button>
          <button className="ew-btn-danger" onClick={confirmDisable}>交接并停用</button>
        </div>
      </Modal>
    </div>
  );
};
