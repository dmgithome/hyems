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

/** 本机 JSON（键名带用户 ID）：离线扫码队列、上次加载的内容 */
export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(draftKey(key));
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(draftKey(key), JSON.stringify(value));
  } catch {
    // 存储已满时忽略
  }
}
export const removeJson = (key: string) => localStorage.removeItem(draftKey(key));

/** 本机生成的唯一号（离线扫码的 client_scan_id） */
export const newId = newRequestId;

/** 读接口并存在本机；断网时返回上次的内容（stale = true） */
export async function getCached<T>(path: string, key: string): Promise<{ data: T; stale: boolean }> {
  try {
    const data = await http<T>(path);
    saveJson(`cache:${key}`, data);
    return { data, stale: false };
  } catch (e: any) {
    const cached = e?.status === 0 ? loadJson<T | null>(`cache:${key}`, null) : null;
    if (cached != null) return { data: cached, stale: true };
    throw e;
  }
}

/** 写请求失败后是否换新的请求号：业务校验失败（4xx）的结果会被服务端按请求号记住，改了内容要换号；断网、5xx 用原号重试 */
export const shouldRenewRequestId = (e: any) => Number(e?.status) >= 400 && Number(e?.status) < 500;

// --------------------------------------------
// 产品（物料）清单：扫物料码、选型号用；断网时用本机缓存
// --------------------------------------------
export interface ProductLite {
  id: number;
  model_name: string;
  model_code: string | null;
  track_mode: 'SERIAL' | 'QUANTITY';
  material_attribute: string | null;
  unit: string | null;
}
let productsReady: Promise<ProductLite[]> | null = null;
export function loadProducts(): Promise<ProductLite[]> {
  productsReady ??= http<any[]>('/products')
    .then((rows) => {
      const list: ProductLite[] = rows.map((p) => ({
        id: Number(p.id), model_name: String(p.model_name ?? ''), model_code: p.model_code ?? null,
        track_mode: p.track_mode === 'QUANTITY' ? 'QUANTITY' : 'SERIAL', material_attribute: p.material_attribute ?? null, unit: p.unit ?? null,
      }));
      saveJson('cache:products', list);
      return list;
    })
    .catch((e) => {
      productsReady = null;
      const cached = loadJson<ProductLite[] | null>('cache:products', null);
      if (cached) return cached;
      throw e;
    });
  return productsReady;
}
// --------------------------------------------
// 仓库与库位（WP4）：入库选真实仓库（按 id，不按名称），断网时用本机缓存；库位只在启用库位管理时出现
// --------------------------------------------
export interface WarehouseLite {
  id: number;
  code: string;
  name: string;
  type: string;
  counts_available: boolean;
  status: string;
}
export interface BinLite {
  id: number;
  code: string;
  remark: string | null;
}
/** 可直接入库的仓库：启用的总仓、现场备件仓（计入可用） */
export async function loadInboundWarehouses(): Promise<WarehouseLite[]> {
  const { data } = await getCached<WarehouseLite[]>('/warehouses', 'warehouses');
  return (data ?? []).filter((w) => w.status === 'ACTIVE' && w.counts_available && w.type !== 'IN_TRANSIT');
}
/**
 * 库位管理开关（默认不启用：库存只分仓库）：本次打开只请求一次，断网时用本机缓存；读不到按不启用。
 * 不启用时各页面不显示库位选择，盘点只选仓库。
 */
let binManagementReady: Promise<boolean> | null = null;
export function loadBinManagement(): Promise<boolean> {
  binManagementReady ??= getCached<{ enabled: boolean }>('/system-settings/bin-management', 'bin-management')
    .then((r) => Boolean(r.data?.enabled))
    .catch(() => {
      binManagementReady = null;
      return false;
    });
  return binManagementReady;
}
/** 是否启用库位管理；null 表示还在读取（按不启用显示） */
export function useBinManagement(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void loadBinManagement().then((v) => alive && setOn(v));
    return () => {
      alive = false;
    };
  }, []);
  return on;
}

/** 某仓库启用的库位（未启用库位管理时为空） */
export async function loadBins(warehouseId: number): Promise<BinLite[]> {
  if (!(await loadBinManagement())) return [];
  const { data } = await getCached<{ bins: Array<BinLite & { status: string }> }>(`/warehouses/${warehouseId}`, `warehouse:${warehouseId}`);
  return (data?.bins ?? []).filter((b) => b.status === 'ACTIVE').map((b) => ({ id: b.id, code: b.code, remark: b.remark ?? null }));
}

/** 按物料编码（型号编码）找产品，不区分大小写 */
export const productByCode = (products: ProductLite[], code: string) => {
  const k = code.trim().toUpperCase();
  return k ? products.find((p) => (p.model_code ?? '').trim().toUpperCase() === k) ?? null : null;
};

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

/** 上传已生成的文件（如院方手写签名 PNG），不压缩 */
export async function uploadBlob(entityType: string, entityId: number, kind: string, blob: Blob, name: string) {
  const form = new FormData();
  form.append('entity_type', entityType);
  form.append('entity_id', String(entityId));
  form.append('kind', kind);
  form.append('source', 'MOBILE');
  form.append('file', blob, name);
  return http<{ id: number; file_name: string; kind_label: string }>('/attachments', { form });
}

/** 附件在线查看地址（图片可直接作缩略图） */
export const attachmentUrl = (id: number) => `/api/attachments/${id}/download`;

/** 当前定位（用户允许时）：“纬度,经度”；拒绝、不支持或超时返回 null */
export function currentGeo(timeout = 4000): Promise<string | null> {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeout + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        window.clearTimeout(timer);
        resolve(`${p.coords.latitude.toFixed(6)},${p.coords.longitude.toFixed(6)}`);
      },
      () => {
        window.clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: false, timeout, maximumAge: 60_000 },
    );
  });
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
/** 时长（分钟）：“45 分钟”“1 小时 20 分”“2 天 3 小时” */
export const minutesText = (m: number) => {
  const n = Math.max(0, Math.round(m));
  if (n < 60) return `${n} 分钟`;
  if (n < 24 * 60) return `${Math.floor(n / 60)} 小时${n % 60 ? ` ${n % 60} 分` : ''}`;
  const h = Math.floor((n % (24 * 60)) / 60);
  return `${Math.floor(n / (24 * 60))} 天${h ? ` ${h} 小时` : ''}`;
};
/** 两个日期（YYYY-MM-DD）相差的天数：to − from */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
/** 手机号中间四位打码 */
export const maskPhone = (p?: string | null) => (p && /^\d{11}$/.test(p) ? `${p.slice(0, 3)}****${p.slice(7)}` : p ?? '');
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
