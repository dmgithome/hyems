// --------------------------------------------
// 微信网页授权、绑定 / 解绑、JS-SDK 签名（S4）
// 未绑定的 openid 暂存在签名 Cookie 里，登录成功后绑定到账号；一个账号只绑一个微信
// --------------------------------------------
import type { Express, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { currentUser } from '../auth';
import { setSessionCookie } from '../auth/middleware';
import { createSession } from '../auth/service';
import { FlowError, nowIso } from '../flow/common';
import { publicBaseUrl, wechatAuthorizeUrl, wechatConfigured, wechatJssdkConfig, wechatOpenidByCode } from '../notify/channels';

const OPENID_COOKIE = 'ems_wx_openid';
const OPENID_TTL_MS = 10 * 60_000;

const cookieOf = (req: Request, name: string) => {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
};

/** 只允许跳回手机端内的 hash 路由 */
const safeNext = (v: unknown) => (typeof v === 'string' && /^#\/[\w\-/%?=&.]*$/.test(v) ? v : '#/');

export function registerWechatRoutes(app: Express, db: Database.Database, secret: () => string) {
  const sign = (value: string) => createHmac('sha256', secret()).update(`wx-openid:${value}`).digest('base64url');
  const packOpenid = (openid: string) => {
    const payload = `${openid}|${Date.now() + OPENID_TTL_MS}`;
    return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
  };
  const unpackOpenid = (req: Request): string | null => {
    const raw = cookieOf(req, OPENID_COOKIE);
    if (!raw) return null;
    const [body, sig] = raw.split('.');
    if (!body || !sig) return null;
    const payload = Buffer.from(body, 'base64url').toString();
    const expected = Buffer.from(sign(payload));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    const [openid, exp] = payload.split('|');
    return Number(exp) > Date.now() ? openid : null;
  };
  const clearOpenidCookie = (res: Response) => res.setHeader('Set-Cookie', `${OPENID_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);

  const handle = (res: Response, fn: () => unknown) => {
    try {
      res.json(fn() ?? { success: true });
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
      console.error('微信接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };

  /** 手机端判断是否走微信授权 */
  app.get('/api/wechat/status', (_req, res) => res.json({ enabled: wechatConfigured() && Boolean(publicBaseUrl()) }));

  app.get('/api/wechat/oauth/start', (req, res) => {
    if (!wechatConfigured() || !publicBaseUrl()) return res.status(404).json({ error: '未配置微信服务号' });
    res.redirect(wechatAuthorizeUrl(`${publicBaseUrl()}/api/wechat/oauth/callback`, safeNext(req.query.next)));
  });

  app.get('/api/wechat/oauth/callback', async (req, res) => {
    const next = safeNext(req.query.state);
    try {
      const openid = await wechatOpenidByCode(String(req.query.code || ''));
      const user = db.prepare(`SELECT id, status FROM users WHERE wx_openid = ?`).get(openid) as any;
      if (user && user.status === 'ACTIVE') {
        const session = createSession(db, user.id, 'MOBILE', { ip: req.ip, userAgent: req.get('user-agent') });
        setSessionCookie(res, session.token, session.expiresAt);
        return res.redirect(`/mobile.html${next}`);
      }
      // 未绑定：暂存 openid，登录后绑定
      res.setHeader('Set-Cookie', `${OPENID_COOKIE}=${encodeURIComponent(packOpenid(openid))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${OPENID_TTL_MS / 1000}`);
      res.redirect(`/mobile.html#/login?bind=1&next=${encodeURIComponent(next)}`);
    } catch (e: any) {
      console.error('微信授权失败', e);
      res.redirect(`/mobile.html#/login?wx_error=1`);
    }
  });

  /** 登录后绑定当前微信 */
  app.post('/api/wechat/bind', (req, res) => handle(res, () => {
    const me = currentUser()!;
    if (me.id <= 0) throw new FlowError(400, '测试模式下没有登录用户');
    const openid = unpackOpenid(req);
    if (!openid) throw new FlowError(400, '请在微信内打开后再绑定');
    const other = db.prepare('SELECT id, display_name FROM users WHERE wx_openid = ?').get(openid) as any;
    if (other && other.id !== me.id) throw new FlowError(409, `该微信已绑定 ${other.display_name}，请先在电脑端解绑`);
    const mine = db.prepare('SELECT wx_openid FROM users WHERE id = ?').get(me.id) as any;
    if (mine?.wx_openid && mine.wx_openid !== openid) throw new FlowError(409, '你的账号已绑定其他微信，请先解绑');
    db.prepare('UPDATE users SET wx_openid = ?, wx_bound_at = ? WHERE id = ?').run(openid, nowIso(), me.id);
    clearOpenidCookie(res);
    return { success: true };
  }));

  /** 解绑：本人或用户管理员；解绑后该用户的手机端会话立即失效 */
  app.post('/api/wechat/unbind', (req, res) => handle(res, () => {
    const me = currentUser()!;
    const target = req.body?.user_id ? Number(req.body.user_id) : me.id;
    if (target !== me.id && !me.permissions.has('system.user.manage')) throw new FlowError(403, '只能解绑自己的微信');
    const row = db.prepare('SELECT id, wx_openid FROM users WHERE id = ?').get(target) as any;
    if (!row) throw new FlowError(404, '用户不存在');
    db.transaction(() => {
      db.prepare('UPDATE users SET wx_openid = NULL, wx_bound_at = NULL WHERE id = ?').run(target);
      db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND client = 'MOBILE' AND revoked_at IS NULL`).run(nowIso(), target);
    })();
    return { success: true };
  }));

  app.get('/api/wechat/jssdk-config', async (req, res) => {
    if (!wechatConfigured()) return res.json({ enabled: false });
    try {
      res.json({ enabled: true, ...(await wechatJssdkConfig(db, String(req.query.url || ''))) });
    } catch (e: any) {
      res.status(502).json({ error: `微信签名失败：${e?.message || e}` });
    }
  });
}

