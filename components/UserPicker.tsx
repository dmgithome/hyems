import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import type { UserSummary } from '../types';

interface UserPickerProps {
  value: number | null | undefined;
  onChange: (userId: number | null) => void;
  /** 只列出具有这些角色之一的在职用户 */
  roles?: string[];
  /** 只列出具有这些权限点之一的在职用户 */
  permissions?: string[];
  excludeIds?: number[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

/** 选人组件：只列在职用户，按部门分组（合同负责人、交接、代理、后续流程配置共用） */
export const UserPicker: React.FC<UserPickerProps> = ({
  value, onChange, roles, permissions, excludeIds = [], placeholder = '请选择人员', required, disabled, className = 'ew-input',
}) => {
  const [users, setUsers] = useState<UserSummary[]>([]);
  const usersVersion = useStore((s) => s.refreshVersions.users);
  const roleKey = roles?.join(',') ?? '';
  const permKey = permissions?.join(',') ?? '';

  useEffect(() => {
    let cancelled = false;
    api.getUserOptions({ role: roles, permission: permissions })
      .then((list) => { if (!cancelled) setUsers(list); })
      .catch(() => { if (!cancelled) setUsers([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleKey, permKey, usersVersion]);

  const groups = useMemo(() => {
    const map = new Map<string, UserSummary[]>();
    for (const u of users) {
      if (excludeIds.includes(u.id)) continue;
      const key = u.department_name || '未分配部门';
      map.set(key, [...(map.get(key) ?? []), u]);
    }
    return Array.from(map.entries());
  }, [users, excludeIds]);

  return (
    <select
      className={className}
      value={value ?? ''}
      required={required}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">{placeholder}</option>
      {groups.map(([dept, list]) => (
        <optgroup key={dept} label={dept}>
          {list.map((u) => (
            <option key={u.id} value={u.id}>
              {u.display_name}{u.title ? ` · ${u.title}` : ''}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
};
