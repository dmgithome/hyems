// --------------------------------------------
// 推送渠道适配器（S4）：微信服务号模板消息、短信、邮件
// 未配置的渠道 available() 为 false，消息只进消息中心；以后加企业微信、钉钉只需新增适配器
// --------------------------------------------
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import nodemailer from 'nodemailer';
import type { NotifyCategory, NotifyChannel } from '../../shared/domain/notify';

export interface UserContact {
  user_id: number;
  display_name?: string | null;
  mobile?: string | null;
  email?: string | null;
  wx_openid?: string | null;
}

export interface RenderedMessage {
  title: string;
  content: string;
  link_path: string;
  category: NotifyCategory;
  urgent: boolean;
  /** 微信模板：待办提醒 / 到期提醒 / 报修通知 */
  template: 'TODO' | 'DUE' | 'REPAIR';
  /** 邮件正文（HTML，周报用） */
  html?: string;
}

export interface SendResult {
  ok: boolean;
  provider_msg_id?: string;
  error?: string;
}

export interface ChannelAdapter {
  channel: NotifyChannel;
  available(): boolean;
  canDeliver(user: UserContact): boolean;
  send(user: UserContact, msg: RenderedMessage): Promise<SendResult>;
}

const env = (key: string) => (process.env[key] || '').trim();
export const publicBaseUrl = () => env('EMS_PUBLIC_BASE_URL').replace(/\/+$/, '');
export const mobileUrl = (linkPath: string) => `${publicBaseUrl()}/mobile.html${linkPath.startsWith('#') ? linkPath : `#${linkPath}`}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// --------------------------------------------
// 微信服务号
// --------------------------------------------
export const wechatConfigured = () => Boolean(env('EMS_WX_APPID') && env('EMS_WX_SECRET'));

type CachedToken = { value: string; expires_at: number };
const tokenCache: Record<'access_token' | 'jsapi_ticket', CachedToken | null> = { access_token: null, jsapi_ticket: null };

/** access_token 与 jsapi_ticket：内存 + system_settings 缓存，提前 5 分钟刷新 */
async function cachedCredential(db: Database.Database | null, kind: 'access_token' | 'jsapi_ticket', fetcher: () => Promise<{ value: string; expires_in: number }>) {
  const now = Date.now();
  const fresh = (t: CachedToken | null) => t && t.expires_at - 5 * 60_000 > now;
  if (fresh(tokenCache[kind])) return tokenCache[kind]!.value;
  if (db) {
    const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(`wx_${kind}`) as any;
    try {
      const saved = row?.value ? (JSON.parse(row.value) as CachedToken) : null;
      if (fresh(saved)) {
        tokenCache[kind] = saved;
        return saved!.value;
      }
    } catch {
      // 忽略损坏的缓存
    }
  }
  const got = await fetcher();
  const token = { value: got.value, expires_at: now + got.expires_in * 1000 };
  tokenCache[kind] = token;
  db?.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(`wx_${kind}`, JSON.stringify(token), new Date().toISOString());
  return token.value;
}

async function wxGet(url: string) {
  const res = await fetch(url);
  const data = (await res.json()) as any;
  if (data.errcode) throw new Error(`微信接口错误 ${data.errcode}：${data.errmsg}`);
  return data;
}

export const wechatAccessToken = (db: Database.Database | null) =>
  cachedCredential(db, 'access_token', async () => {
    const d = await wxGet(`https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${env('EMS_WX_APPID')}&secret=${env('EMS_WX_SECRET')}`);
    return { value: d.access_token, expires_in: Number(d.expires_in || 7200) };
  });

const jsapiTicket = (db: Database.Database | null) =>
  cachedCredential(db, 'jsapi_ticket', async () => {
    const token = await wechatAccessToken(db);
    const d = await wxGet(`https://api.weixin.qq.com/cgi-bin/ticket/getticket?access_token=${token}&type=jsapi`);
    return { value: d.ticket, expires_in: Number(d.expires_in || 7200) };
  });

/** 网页授权：code 换 openid（snsapi_base） */
export async function wechatOpenidByCode(code: string): Promise<string> {
  const d = await wxGet(`https://api.weixin.qq.com/sns/oauth2/access_token?appid=${env('EMS_WX_APPID')}&secret=${env('EMS_WX_SECRET')}&code=${encodeURIComponent(code)}&grant_type=authorization_code`);
  if (!d.openid) throw new Error('微信未返回 openid');
  return String(d.openid);
}

export const wechatAuthorizeUrl = (redirectUri: string, state: string) =>
  `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${env('EMS_WX_APPID')}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=snsapi_base&state=${encodeURIComponent(state)}#wechat_redirect`;

/** JS-SDK wx.config 签名 */
export async function wechatJssdkConfig(db: Database.Database | null, url: string) {
  const ticket = await jsapiTicket(db);
  const nonceStr = randomUUID().replace(/-/g, '').slice(0, 16);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHash('sha1').update(`jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${url.split('#')[0]}`).digest('hex');
  return { appId: env('EMS_WX_APPID'), timestamp, nonceStr, signature, jsApiList: ['scanQRCode', 'chooseImage', 'getLocalImgData', 'previewImage'] };
}

/**
 * 模板字段：申请模板后按模板里的关键词配置 EMS_WX_TEMPLATE_KEYS（标题,内容,时间，默认 thing1,thing2,time3）；
 * thing 类字段限 20 字
 */
const templateKeys = () => {
  const [title, content, time] = (env('EMS_WX_TEMPLATE_KEYS') || 'thing1,thing2,time3').split(',').map((s) => s.trim());
  return { title, content, time };
};

export function createWechatAdapter(db: Database.Database | null): ChannelAdapter {
  const templateId = (t: RenderedMessage['template']) => env(t === 'TODO' ? 'EMS_WX_TEMPLATE_TODO' : t === 'DUE' ? 'EMS_WX_TEMPLATE_DUE' : 'EMS_WX_TEMPLATE_REPAIR');
  return {
    channel: 'WECHAT',
    available: () => wechatConfigured() && Boolean(env('EMS_WX_TEMPLATE_TODO')) && Boolean(publicBaseUrl()),
    canDeliver: (u) => Boolean(u.wx_openid),
    async send(user, msg) {
      try {
        const token = await wechatAccessToken(db);
        const keys = templateKeys();
        const time = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
        const res = await fetch(`https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=${token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            touser: user.wx_openid,
            template_id: templateId(msg.template) || env('EMS_WX_TEMPLATE_TODO'),
            url: mobileUrl(msg.link_path),
            data: {
              [keys.title]: { value: clip(msg.title, 20) },
              [keys.content]: { value: clip(msg.content || msg.title, 20) },
              [keys.time]: { value: time.slice(0, 16) },
            },
          }),
        });
        const data = (await res.json()) as any;
        if (data.errcode) {
          // token 失效时清掉缓存，下次重新获取
          if ([40001, 40014, 42001].includes(Number(data.errcode))) tokenCache.access_token = null;
          return { ok: false, error: `${data.errcode} ${data.errmsg}` };
        }
        return { ok: true, provider_msg_id: String(data.msgid ?? '') };
      } catch (e: any) {
        return { ok: false, error: e?.message || String(e) };
      }
    },
  };
}

// --------------------------------------------
// 短信：阿里云（EMS_SMS_PROVIDER=aliyun）；console 仅打印（联调用）
// 内容只含事项摘要与链接，不含金额
// --------------------------------------------
const percentEncode = (s: string) => encodeURIComponent(s).replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~');

export function aliyunSmsQuery(params: Record<string, string>, secret: string): string {
  const sorted = Object.keys(params).sort().map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`).join('&');
  const stringToSign = `GET&${percentEncode('/')}&${percentEncode(sorted)}`;
  const signature = createHmac('sha1', `${secret}&`).update(stringToSign).digest('base64');
  return `Signature=${percentEncode(signature)}&${sorted}`;
}

export function createSmsAdapter(): ChannelAdapter {
  const provider = env('EMS_SMS_PROVIDER').toLowerCase();
  return {
    channel: 'SMS',
    available: () => provider === 'console' || (provider === 'aliyun' && Boolean(env('EMS_SMS_KEY') && env('EMS_SMS_SECRET') && env('EMS_SMS_SIGN'))),
    canDeliver: (u) => /^1\d{10}$/.test(String(u.mobile || '')),
    async send(user, msg) {
      const text = clip(`${msg.title}${msg.content ? `：${msg.content}` : ''}`, 60);
      if (provider === 'console') {
        console.log(`[短信] ${user.mobile} ${text} ${mobileUrl(msg.link_path)}`);
        return { ok: true, provider_msg_id: `console-${Date.now()}` };
      }
      try {
        const template = msg.template === 'REPAIR' && env('EMS_SMS_TEMPLATE_RECEIPT') ? env('EMS_SMS_TEMPLATE_RECEIPT') : env('EMS_SMS_TEMPLATE_TODO');
        const query = aliyunSmsQuery({
          AccessKeyId: env('EMS_SMS_KEY'), Action: 'SendSms', Format: 'JSON', PhoneNumbers: String(user.mobile), RegionId: 'cn-hangzhou',
          SignName: env('EMS_SMS_SIGN'), SignatureMethod: 'HMAC-SHA1', SignatureNonce: randomUUID(), SignatureVersion: '1.0',
          TemplateCode: template, TemplateParam: JSON.stringify({ content: clip(text, 35) }),
          Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), Version: '2017-05-25',
        }, env('EMS_SMS_SECRET'));
        const res = await fetch(`https://dysmsapi.aliyuncs.com/?${query}`);
        const data = (await res.json()) as any;
        if (data.Code !== 'OK') return { ok: false, error: `${data.Code} ${data.Message}` };
        return { ok: true, provider_msg_id: String(data.BizId ?? '') };
      } catch (e: any) {
        return { ok: false, error: e?.message || String(e) };
      }
    },
  };
}

// --------------------------------------------
// 邮件（周报）
// --------------------------------------------
export function createEmailAdapter(): ChannelAdapter {
  let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
  return {
    channel: 'EMAIL',
    available: () => Boolean(env('EMS_SMTP_URL')),
    canDeliver: (u) => Boolean(u.email && /@/.test(u.email)),
    async send(user, msg) {
      try {
        transport ??= nodemailer.createTransport(env('EMS_SMTP_URL'));
        const info = await transport.sendMail({
          from: env('EMS_SMTP_FROM') || undefined,
          to: String(user.email),
          subject: msg.title,
          text: msg.content,
          html: msg.html,
        });
        return { ok: true, provider_msg_id: String(info.messageId ?? '') };
      } catch (e: any) {
        return { ok: false, error: e?.message || String(e) };
      }
    },
  };
}

// --------------------------------------------
// 渠道注册（测试可替换为替身）
// --------------------------------------------
let override: ChannelAdapter[] | null = null;
let defaults: ChannelAdapter[] | null = null;

export function setChannelAdapters(adapters: ChannelAdapter[] | null) {
  override = adapters;
}

export function channelAdapters(db: Database.Database | null): ChannelAdapter[] {
  if (override) return override;
  defaults ??= [createWechatAdapter(db), createSmsAdapter(), createEmailAdapter()];
  return defaults;
}

export const channelOf = (db: Database.Database | null, channel: NotifyChannel) => channelAdapters(db).find((a) => a.channel === channel) ?? null;
