// 登录（手机号 + 密码，MOBILE 会话 30 天）；微信内首次登录后绑定当前微信；首次登录须改密码
import React, { useState } from 'react';
import { go, http } from '../lib';
import { Field, showToast, type MeUser } from '../ui';

export function LoginPage({ me, query, onDone }: { me: MeUser | null; query: URLSearchParams; onDone: () => Promise<void> }) {
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState({ old: '', next: '', again: '' });
  const next = query.get('next') || '#/';
  const bind = query.get('bind') === '1';

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await http('/auth/login', { method: 'POST', body: { mobile: mobile.trim(), password, client: 'MOBILE' } });
      if (bind) {
        await http('/wechat/bind', { method: 'POST', body: {} })
          .then(() => showToast('已绑定微信，下次在微信内打开自动登录'))
          .catch((err) => showToast(err.message));
      }
      await onDone();
      go(next);
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.next !== pw.again) return showToast('两次输入的新密码不一致');
    setBusy(true);
    try {
      await http('/auth/change-password', { method: 'POST', body: { old_password: pw.old, new_password: pw.next } });
      showToast('密码已修改');
      await onDone();
      go(next);
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (me?.must_change_password) {
    return (
      <main className="m-body" style={{ paddingTop: 48 }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>首次登录请修改密码</h1>
        <p className="m-muted">新密码至少 8 位，包含字母和数字。</p>
        <form className="m-stack" onSubmit={changePassword}>
          <Field label="原密码"><input className="m-input" type="password" value={pw.old} onChange={(e) => setPw({ ...pw, old: e.target.value })} /></Field>
          <Field label="新密码"><input className="m-input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
          <Field label="再输一次"><input className="m-input" type="password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></Field>
          <button className="m-btn primary block" disabled={busy}>{busy ? '提交中…' : '确认修改'}</button>
        </form>
      </main>
    );
  }

  return (
    <main className="m-body" style={{ paddingTop: 56 }}>
      <h1 style={{ margin: 0, fontSize: 22 }}>华燕设备与合同</h1>
      <p className="m-muted">{bind ? '首次在微信内使用，请登录一次，登录后自动绑定当前微信。' : '使用电脑端的手机号和密码登录。'}</p>
      {query.get('wx_error') && <div className="m-banner bad">微信授权失败，请用手机号登录。</div>}
      <form className="m-stack" onSubmit={login}>
        <Field label="手机号"><input className="m-input" inputMode="numeric" autoComplete="username" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="11 位手机号" /></Field>
        <Field label="密码"><input className="m-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <button className="m-btn primary block" disabled={busy || !mobile || !password}>{busy ? '登录中…' : bind ? '登录并绑定微信' : '登录'}</button>
      </form>
    </main>
  );
}
