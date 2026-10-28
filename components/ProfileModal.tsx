import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { Modal } from './Modal';
import { UserPicker } from './UserPicker';
import { ChangePasswordForm } from './LoginPage';
import type { Delegation } from '../types';

const toLocalInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const formatTime = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

/** 个人设置：修改密码、设置代理人（休假时待办转给代理人） */
export const ProfileModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const { currentUser, setCurrentUser } = useStore();
  const usersVersion = useStore((s) => s.refreshVersions.users);
  const [tab, setTab] = useState<'delegation' | 'password'>('delegation');
  const [delegations, setDelegations] = useState<Delegation[]>([]);
  const [form, setForm] = useState(() => ({
    delegate_user_id: null as number | null,
    start_at: toLocalInput(new Date()),
    end_at: toLocalInput(new Date(Date.now() + 3 * 86400_000)),
    reason: '',
  }));

  useEffect(() => {
    if (isOpen) api.getDelegations().then(setDelegations).catch(() => setDelegations([]));
  }, [isOpen, usersVersion]);

  const refreshMe = async () => setCurrentUser(await api.getMe());

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.delegate_user_id) return toast.error('请选择代理人');
    try {
      await api.createDelegation({
        delegate_user_id: form.delegate_user_id,
        start_at: new Date(form.start_at).toISOString(),
        end_at: new Date(form.end_at).toISOString(),
        reason: form.reason || undefined,
      });
      toast.success('代理已设置');
      await refreshMe();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const cancel = async (id: number) => {
    try {
      await api.cancelDelegation(id);
      toast.success('代理已取消');
      await refreshMe();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const now = new Date().toISOString();
  const mine = delegations.filter((d) => d.status === 'ACTIVE' && d.end_at > now);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="个人设置">
      <div className="mb-4 flex gap-2">
        <button className={tab === 'delegation' ? 'ew-chip ew-chip-active' : 'ew-chip'} onClick={() => setTab('delegation')}>代理人</button>
        <button className={tab === 'password' ? 'ew-chip ew-chip-active' : 'ew-chip'} onClick={() => setTab('password')}>修改密码</button>
      </div>

      {tab === 'password' && (
        <div className="max-w-sm">
          <ChangePasswordForm onDone={() => { toast.success('密码已修改，其他设备需重新登录'); onClose(); }} />
        </div>
      )}

      {tab === 'delegation' && (
        <div className="space-y-5">
          <div>
            <div className="ew-label">进行中 / 待生效的代理</div>
            {mine.length === 0 ? (
              <p className="ew-hint">暂无</p>
            ) : (
              <div className="space-y-2">
                {mine.map((d) => (
                  <div key={d.id} className="ew-read-panel flex items-center justify-between text-sm">
                    <span>
                      {d.user_id === currentUser?.id ? `我 → ${d.delegate_name}` : `${d.user_name} → 我`}
                      <span className="ml-2 text-xs text-[var(--ew-text-muted)]">{formatTime(d.start_at)} 至 {formatTime(d.end_at)}{d.reason ? ` · ${d.reason}` : ''}</span>
                    </span>
                    {d.user_id === currentUser?.id && <button className="ew-btn-outline ew-btn-sm" onClick={() => cancel(d.id)}>取消</button>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={create} className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="md:col-span-2 ew-label">新建代理：代理期内新到达的待办交给代理人处理</div>
            <label className="block md:col-span-2">
              <span className="ew-label">代理人</span>
              <UserPicker value={form.delegate_user_id} onChange={(id) => setForm({ ...form, delegate_user_id: id })} excludeIds={currentUser ? [currentUser.id] : []} required />
            </label>
            <label className="block">
              <span className="ew-label">开始时间</span>
              <input type="datetime-local" className="ew-input" required value={form.start_at} onChange={(e) => setForm({ ...form, start_at: e.target.value })} />
            </label>
            <label className="block">
              <span className="ew-label">结束时间</span>
              <input type="datetime-local" className="ew-input" required value={form.end_at} onChange={(e) => setForm({ ...form, end_at: e.target.value })} />
            </label>
            <label className="block md:col-span-2">
              <span className="ew-label">事由</span>
              <input className="ew-input" placeholder="如：年假" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </label>
            <div className="md:col-span-2 flex justify-end">
              <button type="submit" className="ew-btn-primary">设置代理</button>
            </div>
          </form>
        </div>
      )}
    </Modal>
  );
};
