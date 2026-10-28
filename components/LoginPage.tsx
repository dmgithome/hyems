import React, { useState } from 'react';
import { KeyRound, LogIn, Smartphone } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { validatePasswordStrength } from '../shared/domain/org';

const isMobileDevice = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;

const Shell: React.FC<{ title: string; subtitle: string; children: React.ReactNode }> = ({ title, subtitle, children }) => (
  <div className="flex min-h-screen items-center justify-center px-4" style={{ background: 'var(--ew-surface-low)' }}>
    <div className="ew-card w-full max-w-sm p-8">
      <div className="mb-6 flex items-center gap-3">
        <div
          className="flex h-11 w-11 items-center justify-center rounded-[1rem] font-bold"
          style={{ background: 'linear-gradient(135deg, var(--ew-primary) 0%, var(--ew-primary-container) 100%)', color: 'var(--ew-on-primary)' }}
        >
          E
        </div>
        <div>
          <div className="text-lg font-semibold" style={{ color: 'var(--ew-text-primary)' }}>{title}</div>
          <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{subtitle}</div>
        </div>
      </div>
      {children}
    </div>
  </div>
);

const ErrorText: React.FC<{ message: string | null }> = ({ message }) =>
  message ? <p className="text-sm" style={{ color: 'var(--ew-error)' }}>{message}</p> : null;

export const LoginPage: React.FC = () => {
  const setCurrentUser = useStore((s) => s.setCurrentUser);
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user } = await api.login(mobile.trim(), password, isMobileDevice() ? 'MOBILE' : 'PC');
      setCurrentUser(user);
    } catch (err: any) {
      setError(err?.message || '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Shell title="EquipFlow 设备管理" subtitle="请使用手机号登录">
      <form onSubmit={handleSubmit} className="space-y-4">
        <label className="block">
          <span className="ew-label">手机号</span>
          <div className="relative">
            <Smartphone size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input
              autoFocus
              inputMode="numeric"
              autoComplete="username"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              className="ew-input"
              style={{ paddingLeft: '2.25rem' }}
              placeholder="11 位手机号"
              required
            />
          </div>
        </label>
        <label className="block">
          <span className="ew-label">密码</span>
          <div className="relative">
            <KeyRound size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="ew-input"
              style={{ paddingLeft: '2.25rem' }}
              required
            />
          </div>
        </label>
        <ErrorText message={error} />
        <button type="submit" disabled={submitting} className="ew-btn-primary w-full justify-center">
          <LogIn size={16} />
          {submitting ? '登录中…' : '登录'}
        </button>
        <p className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>忘记密码请联系系统管理员重置。</p>
      </form>
    </Shell>
  );
};

/** 修改密码表单：首次登录强制改密与个人设置共用 */
export const ChangePasswordForm: React.FC<{ onDone: () => void; submitText?: string }> = ({ onDone, submitText = '修改密码' }) => {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const violations = validatePasswordStrength(newPassword);
    if (violations.length) return setError(violations[0].message);
    if (newPassword !== confirm) return setError('两次输入的新密码不一致');
    setError(null);
    setSubmitting(true);
    try {
      await api.changePassword(oldPassword, newPassword);
      onDone();
    } catch (err: any) {
      setError(err?.message || '修改失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <label className="block">
        <span className="ew-label">原密码</span>
        <input type="password" autoComplete="current-password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} className="ew-input" required />
      </label>
      <label className="block">
        <span className="ew-label">新密码</span>
        <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="ew-input" required />
        <span className="ew-hint">至少 8 位，同时包含字母和数字</span>
      </label>
      <label className="block">
        <span className="ew-label">确认新密码</span>
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className="ew-input" required />
      </label>
      <ErrorText message={error} />
      <button type="submit" disabled={submitting} className="ew-btn-primary w-full justify-center">
        {submitting ? '提交中…' : submitText}
      </button>
    </form>
  );
};

export const ForceChangePasswordPage: React.FC = () => {
  const { currentUser, setCurrentUser } = useStore();
  const logout = async () => {
    await api.logout().catch(() => undefined);
    setCurrentUser(null);
  };
  return (
    <Shell title="首次登录" subtitle={`${currentUser?.display_name ?? ''}，请先修改初始密码`}>
      <ChangePasswordForm
        submitText="修改并进入系统"
        onDone={async () => setCurrentUser(await api.getMe())}
      />
      <button type="button" onClick={logout} className="ew-btn-outline mt-3 w-full justify-center">退出登录</button>
    </Shell>
  );
};
