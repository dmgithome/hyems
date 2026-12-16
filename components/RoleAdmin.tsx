import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Lock, Plus, Shield, Trash2 } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { Modal } from './Modal';
import { AUTO_CODE_PLACEHOLDER } from '../shared/domain/codeRules';
import { ConfirmDialog } from './ConfirmDialog';
import { DATA_SCOPE_LABELS } from '../types';
import type { DataScopeType, Role } from '../types';
import type { PermissionDef } from '../shared/domain/permissions';

const ROLE_DEFAULT_SCOPES: DataScopeType[] = ['ALL', 'DEPT_TREE', 'DEPT', 'SELF', 'CUSTOMER', 'TERMINAL_CUSTOMER'];

export const RoleAdmin: React.FC = () => {
  const usersVersion = useStore((s) => s.refreshVersions.users);
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<PermissionDef[]>([]);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; description: string; default_scope: DataScopeType; permissions: Set<string> } | null>(null);
  const [createForm, setCreateForm] = useState<{ name: string; description: string; default_scope: DataScopeType; copy_from: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Role | null>(null);

  useEffect(() => {
    api.getRoles().then((list) => {
      setRoles(list);
      setSelectedCode((current) => current ?? list[0]?.code ?? null);
    }).catch((e) => toast.error(e.message));
    api.getPermissions().then(setPermissions).catch((e) => toast.error(e.message));
  }, [usersVersion]);

  const selected = roles.find((r) => r.code === selectedCode) ?? null;
  useEffect(() => {
    if (selected) {
      setDraft({
        name: selected.name,
        description: selected.description ?? '',
        default_scope: (selected.default_scope as DataScopeType) || 'SELF',
        permissions: new Set(selected.permissions),
      });
    }
  }, [selected]);

  const groups = useMemo(() => {
    const map = new Map<string, PermissionDef[]>();
    for (const p of permissions) map.set(p.group, [...(map.get(p.group) ?? []), p]);
    return Array.from(map.entries());
  }, [permissions]);

  const readOnly = selected?.code === 'ADMIN';
  const dirty = Boolean(
    selected && draft && (
      draft.name !== selected.name ||
      draft.description !== (selected.description ?? '') ||
      draft.default_scope !== ((selected.default_scope as DataScopeType) || 'SELF') ||
      draft.permissions.size !== selected.permissions.length ||
      selected.permissions.some((p) => !draft.permissions.has(p))
    )
  );

  const toggle = (codes: string[], on: boolean) => {
    if (!draft || readOnly) return;
    const next = new Set(draft.permissions);
    for (const c of codes) if (on) next.add(c); else next.delete(c);
    setDraft({ ...draft, permissions: next });
  };

  const save = async () => {
    if (!selected || !draft) return;
    if (draft.permissions.size === 0) return toast.error('至少勾选一个权限点');
    try {
      await api.updateRole(selected.code, {
        name: draft.name,
        description: draft.description,
        default_scope: draft.default_scope,
        permissions: Array.from(draft.permissions),
      });
      toast.success('角色已保存，相关用户下次操作即生效');
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm) return;
    try {
      const source = roles.find((r) => r.code === createForm.copy_from);
      const role = await api.createRole({
        name: createForm.name,
        description: createForm.description,
        default_scope: createForm.default_scope,
        permissions: source?.permissions ?? [],
      });
      setCreateForm(null);
      setSelectedCode(role.code);
      toast.success('角色已创建，可继续调整权限点');
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="flex h-[calc(100vh-8rem)] gap-6">
      <div className="ew-card flex w-72 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b p-4" style={{ background: 'var(--ew-surface-low)', borderColor: 'var(--ew-outline-soft)' }}>
          <div className="flex items-center gap-2 font-semibold" style={{ color: 'var(--ew-text-secondary)' }}>
            <Shield size={16} /> 角色
          </div>
          <button onClick={() => {
            const first = roles.find((r) => r.code !== 'ADMIN');
            setCreateForm({ name: '', description: '', default_scope: (first?.default_scope as DataScopeType) || 'SELF', copy_from: first?.code ?? '' });
          }} className="ew-btn-primary ew-btn-icon" title="新建角色"><Plus size={18} /></button>
        </div>
        <div className="custom-scrollbar flex-1 overflow-y-auto">
          {roles.map((r) => (
            <div
              key={r.code}
              onClick={() => setSelectedCode(r.code)}
              className={`cursor-pointer border-b border-[var(--ew-outline-soft)] px-4 py-3 text-sm ${selectedCode === r.code ? 'bg-[var(--ew-secondary-tint)] font-medium text-[var(--ew-secondary)]' : 'text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)]'}`}
            >
              <div className="flex items-center justify-between">
                <span>{r.name}</span>
                <span className="text-xs text-[var(--ew-text-muted)]">{r.user_count} 人</span>
              </div>
              <div className="mt-0.5 font-mono text-xs text-[var(--ew-text-muted)]">{r.code}{r.builtin ? ' · 内置' : ''}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="ew-card flex flex-1 flex-col overflow-hidden">
        {selected && draft ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3 border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
              <div className="grid flex-1 grid-cols-1 gap-3 md:grid-cols-3">
                <label className="block">
                  <span className="ew-label">角色名称</span>
                  <input className="ew-input" disabled={readOnly} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </label>
                <label className="block">
                  <span className="ew-label">说明</span>
                  <input className="ew-input" disabled={readOnly} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                </label>
                <label className="block">
                  <span className="ew-label">默认数据范围</span>
                  <select className="ew-input" disabled={readOnly} value={draft.default_scope} onChange={(e) => setDraft({ ...draft, default_scope: e.target.value as DataScopeType })}>
                    {ROLE_DEFAULT_SCOPES.map((s) => <option key={s} value={s}>{DATA_SCOPE_LABELS[s]}</option>)}
                  </select>
                </label>
              </div>
              <div className="flex gap-2">
                {!selected.builtin && (
                  <button className="ew-btn-outline" onClick={() => setConfirmDelete(selected)}><Trash2 size={14} /> 删除</button>
                )}
                {!readOnly && <button className="ew-btn-primary" disabled={!dirty} onClick={save}>保存</button>}
              </div>
            </div>
            <div className="custom-scrollbar flex-1 overflow-y-auto p-4">
              {readOnly && (
                <p className="ew-hint mb-3 flex items-center gap-1"><Lock size={12} /> 系统管理员始终拥有全部权限，不可修改。</p>
              )}
              <p className="ew-hint mb-3">角色仅作为“菜单与操作权限开关包”，不参与审批流转；给用户分配或切换该角色时，默认数据范围为“{DATA_SCOPE_LABELS[draft.default_scope]}”。</p>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {groups.map(([group, perms]) => {
                  const codes = perms.map((p) => p.code);
                  const checkedCount = codes.filter((c) => draft.permissions.has(c)).length;
                  return (
                    <div key={group} className="rounded-xl border p-3" style={{ borderColor: 'var(--ew-outline-soft)' }}>
                      <label className="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--ew-text-primary)]">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={checkedCount === codes.length}
                          ref={(el) => { if (el) el.indeterminate = checkedCount > 0 && checkedCount < codes.length; }}
                          onChange={(e) => toggle(codes, e.target.checked)}
                        />
                        {group}
                        <span className="text-xs font-normal text-[var(--ew-text-muted)]">{checkedCount}/{codes.length}</span>
                      </label>
                      <div className="space-y-1 pl-6">
                        {perms.map((p) => (
                          <label key={p.code} className="flex items-center gap-2 text-sm text-[var(--ew-text-secondary)]">
                            <input type="checkbox" disabled={readOnly} checked={draft.permissions.has(p.code)} onChange={(e) => toggle([p.code], e.target.checked)} />
                            {p.label}
                            <span className="font-mono text-xs text-[var(--ew-text-muted)]">{p.code}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="ew-empty p-10">请选择角色</div>
        )}
      </div>

      <Modal isOpen={createForm !== null} onClose={() => setCreateForm(null)} title="新建角色">
        {createForm && (
          <form id="roleForm" onSubmit={create} className="space-y-4">
            <label className="block">
              <span className="ew-label">角色编码</span>
              <input className="ew-input ew-input-readonly font-mono" readOnly disabled value="" placeholder={`${AUTO_CODE_PLACEHOLDER}（如 ROLE_0001）`} />
              <span className="ew-hint">系统按资料类型自动生成全局唯一编码，创建后不可修改</span>
            </label>
            <label className="block">
              <span className="ew-label">角色名称</span>
              <input className="ew-input" required value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">说明</span>
              <input className="ew-input" value={createForm.description} onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">初始权限复制自</span>
              <select className="ew-input" required value={createForm.copy_from} onChange={(e) => {
                const src = roles.find((r) => r.code === e.target.value);
                setCreateForm({ ...createForm, copy_from: e.target.value, default_scope: (src?.default_scope as DataScopeType) || createForm.default_scope });
              }}>
                {roles.filter((r) => r.code !== 'ADMIN').map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
              </select>
              <span className="ew-hint">创建后可再增减权限点</span>
            </label>
            <label className="block">
              <span className="ew-label">默认数据范围</span>
              <select className="ew-input" value={createForm.default_scope} onChange={(e) => setCreateForm({ ...createForm, default_scope: e.target.value as DataScopeType })}>
                {ROLE_DEFAULT_SCOPES.map((s) => <option key={s} value={s}>{DATA_SCOPE_LABELS[s]}</option>)}
              </select>
            </label>
          </form>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button className="ew-btn-outline" onClick={() => setCreateForm(null)}>取消</button>
          <button type="submit" form="roleForm" className="ew-btn-primary">创建</button>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        onConfirm={async () => {
          try {
            await api.deleteRole(confirmDelete!.code);
            setSelectedCode(null);
          } catch (err: any) {
            toast.error(err.message);
          }
        }}
        title="删除角色"
        message={`确定删除角色「${confirmDelete?.name ?? ''}」吗？仍有用户使用时不能删除。`}
        confirmText="删除"
        isDestructive
      />
    </div>
  );
};
