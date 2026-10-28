// --------------------------------------------
// 手机端基础：接口请求（写请求带 X-Request-Id 防重复）、hash 路由、本机草稿、照片压缩、格式化
// --------------------------------------------
import { useEffect, useState } from 'react';

export class HttpError extends Error {
  constructor(message: string, public status: number, public data?: any) {
    super(message);
  }
}

const newRequestId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

/** 接口请求；写请求自动带请求号，失败重试时传入同一个 requestId 即可避免重复提交 */
export async function http<T = any>(path: string, init: { method?: string; body?: unknown; requestId?: string; form?: FormData } = {}): Promise<T> {
  const method = init.method || (init.body !== undefined || init.form ? 'POST' : 'GET');
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-Request-Id'] = init.requestId || newRequestId();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'include',
      body: init.form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    });
  } catch {
    throw new HttpError('网络连接失败，请检查网络后重试', 0);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/public/')) window.dispatchEvent(new Event('ems:unauthorized'));
    throw new HttpError(data?.error || `请求失败（${res.status}）`, res.status, data);
  }
  return data as T;
}

/** 提交表单：同一次填写的多次重试复用请求号 */
export function useRequestId() {
  const [id, setId] = useState(newRequestId);
  return { requestId: id, reset: () => setId(newRequestId()) };
}

// --------------------------------------------
// hash 路由：#/path?query
// --------------------------------------------
export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
}

const parseHash = (): Route => {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  return { path, parts: path.split('/').filter(Boolean).map((p) => decodeURIComponent(p)), query: new URLSearchParams(qs) };
};

export function useRoute(): Route {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const on = () => {
      setRoute(parseHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = (hash: string) => {
  window.location.hash = hash.startsWith('#') ? hash : `#${hash}`;
};
export const back = () => (window.history.length > 1 ? window.history.back() : go('#/'));

// --------------------------------------------
// 本机草稿（键名带用户 ID；提交成功后清除）
// --------------------------------------------
let draftUser = 0;
export const setDraftUser = (id: number) => {
  draftUser = id;
};
const draftKey = (key: string) => `ems-m:${draftUser}:${key}`;

export function useDraft<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void, () => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(draftKey(key));
      return raw ? { ...initial, ...JSON.parse(raw) } : initial;
    } catch {
      return initial;
    }
  });
  const set = (v: T | ((p: T) => T)) =>
    setValue((prev) => {
      const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
      try {
        localStorage.setItem(draftKey(key), JSON.stringify(next));
      } catch {
        // 存储已满时忽略
      }
      return next;
    });
  const clear = () => {
    localStorage.removeItem(draftKey(key));
    setValue(initial);
  };
  return [value, set, clear];
}

/** 扫码暂存列表（出入库），断网也不丢 */
export const loadList = (key: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(draftKey(key)) || '[]');
  } catch {
    return [];
  }
};
export const saveList = (key: string, list: string[]) => localStorage.setItem(draftKey(key), JSON.stringify(list));
export const clearList = (key: string) => localStorage.removeItem(draftKey(key));

// --------------------------------------------
// 照片：长边压到 2000px、JPEG 0.85；返回拍摄时间（文件修改时间）
// --------------------------------------------
export async function compressPhoto(file: File): Promise<{ blob: Blob; name: string; takenAt: string }> {
  const takenAt = new Date(file.lastModified || Date.now());
  const stamp = `${takenAt.getFullYear()}${String(takenAt.getMonth() + 1).padStart(2, '0')}${String(takenAt.getDate()).padStart(2, '0')}-${String(takenAt.getHours()).padStart(2, '0')}${String(takenAt.getMinutes()).padStart(2, '0')}`;
  const label = takenAt.toLocaleString('zh-CN', { hour12: false });
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return { blob: file, name: file.name, takenAt: label };
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return { blob: file, name: file.name, takenAt: label };
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  return { blob: blob ?? file, name: `照片-${stamp}.jpg`, takenAt: label };
}

/** 上传附件（登录用户） */
export async function uploadAttachment(entityType: string, entityId: number, kind: string, file: File) {
  const photo = await compressPhoto(file);
  const form = new FormData();
  form.append('entity_type', entityType);
  form.append('entity_id', String(entityId));
  form.append('kind', kind);
  form.append('source', 'MOBILE');
  form.append('remark', `拍摄于 ${photo.takenAt}`);
  form.append('file', photo.blob, photo.name);
  return http<{ id: number; file_name: string; kind_label: string }>('/attachments', { form });
}

// --------------------------------------------
// 格式化
// --------------------------------------------
export const yuan = (n: unknown) => (n == null || n === '' ? '—' : `¥${Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`);
export const shortTime = (iso?: string | null) => {
  if (!iso) return '';
  // 只有日期的值直接取年月日，避免按时区换算后差一天
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (dateOnly) return `${Number(dateOnly[2])}月${Number(dateOnly[3])}日`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
};
export const hours = (h?: number | null) => (h == null ? '' : h >= 7.5 ? `${Math.round((h / 7.5) * 10) / 10} 个工作日` : `${Math.round(h * 10) / 10} 小时`);
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const inWechat = () => /MicroMessenger/i.test(navigator.userAgent);

/** 微信 JS-SDK：仅在微信内且后端已配置时加载 */
let wxReady: Promise<any> | null = null;
export function loadWx(): Promise<any | null> {
  if (!inWechat()) return Promise.resolve(null);
  wxReady ??= (async () => {
    const cfg = await http<any>(`/wechat/jssdk-config?url=${encodeURIComponent(window.location.href.split('#')[0])}`).catch(() => null);
    if (!cfg?.enabled) return null;
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('微信 JS-SDK 加载失败'));
      document.head.appendChild(s);
    });
    const wx = (window as any).wx;
    await new Promise<void>((resolve, reject) => {
      wx.config({ debug: false, appId: cfg.appId, timestamp: cfg.timestamp, nonceStr: cfg.nonceStr, signature: cfg.signature, jsApiList: cfg.jsApiList });
      wx.ready(() => resolve());
      wx.error((e: any) => reject(new Error(e?.errMsg || '微信签名失败')));
    });
    return wx;
  })().catch(() => null);
  return wxReady;
}
