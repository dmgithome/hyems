import React, { useState } from 'react';
import { KeyRound, LogIn, Moon, Smartphone, Sun } from 'lucide-react';
import { api } from '../services/api';
import { useStore } from '../store/useStore';
import { validatePasswordStrength } from '../shared/domain/org';

const isMobileDevice = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;

interface ThemeProps {
  theme?: 'light' | 'dark';
  onThemeToggle?: () => void;
}

/** 登录外壳：portunex 风格（彩色渐变背景、半透明卡片、右上角主题切换） */
const Shell: React.FC<{ title: string; subtitle: string; children: React.ReactNode } & ThemeProps> = ({ title, subtitle, children, theme, onThemeToggle }) => (
  <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-4">
    <div
      className="pointer-events-none absolute inset-0 opacity-60 dark:opacity-40"
      style={{
        background:
          'radial-gradient(40% 50% at 15% 20%, rgb(99 102 241 / 0.35), transparent 70%), radial-gradient(35% 45% at 85% 25%, rgb(168 85 247 / 0.3), transparent 70%), radial-gradient(45% 50% at 70% 85%, rgb(217 70 239 / 0.25), transparent 70%), radial-gradient(40% 40% at 20% 85%, rgb(139 92 246 / 0.25), transparent 70%)',
        filter: 'blur(20px)',
      }}
    />
    {onThemeToggle && (
      <button
        type="button"
        onClick={onThemeToggle}
        className="ew-btn-outline ew-btn-icon absolute top-4 right-4 z-20"
        aria-label={theme === 'dark' ? '切换浅色' : '切换深色'}
      >
        {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
      </button>
    )}
    <div className="animate-in fade-in-0 slide-in-from-bottom-4 relative z-10 w-full max-w-md duration-300">
      <div className="relative overflow-hidden rounded-xl border border-border bg-white/90 p-6 shadow-sm backdrop-blur-sm dark:bg-neutral-900/90">
        <div className="pointer-events-none absolute top-4 right-5 select-none text-7xl leading-none font-black text-foreground/[0.06]">E</div>
        <div className="mb-6 space-y-1.5">
          <div className="text-2xl font-bold italic tracking-tight">{title}</div>
          <div className="text-sm text-muted-foreground">{subtitle}</div>
        </div>
        {children}
      </div>
      <div className="mt-4 text-center text-xs text-muted-foreground">EquipFlow 智能设备管理</div>
    </div>
  </div>
);

const ErrorText: React.FC<{ message: string | null }> = ({ message }) =>
  message ? <p className="text-sm text-destructive">{message}</p> : null;

export const LoginPage: React.FC<ThemeProps> = ({ theme, onThemeToggle }) => {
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
    <Shell title="登录" subtitle="请输入手机号和密码登录" theme={theme} onThemeToggle={onThemeToggle}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <label className="block">
          <span className="ew-label">手机号</span>
          <div className="relative">
            <Smartphone size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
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
            <KeyRound size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="ew-input"
              style={{ paddingLeft: '2.25rem' }}
              placeholder="密码"
              required
            />
          </div>
        </label>
        <ErrorText message={error} />
        <button type="submit" disabled={submitting} className="ew-btn-primary w-full justify-center">
          <LogIn size={16} />
          {submitting ? '登录中…' : '登录'}
        </button>
        <p className="text-center text-xs text-muted-foreground">忘记密码请联系系统管理员重置。</p>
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

export const ForceChangePasswordPage: React.FC<ThemeProps> = ({ theme, onThemeToggle }) => {
  const { currentUser, setCurrentUser } = useStore();
  const logout = async () => {
    await api.logout().catch(() => undefined);
    setCurrentUser(null);
  };
  return (
    <Shell title="首次登录" subtitle={`${currentUser?.display_name ?? ''}，请先修改初始密码`} theme={theme} onThemeToggle={onThemeToggle}>
      <ChangePasswordForm
        submitText="修改并进入系统"
        onDone={async () => setCurrentUser(await api.getMe())}
      />
      <button type="button" onClick={logout} className="ew-btn-outline mt-3 w-full justify-center">退出登录</button>
    </Shell>
  );
};
