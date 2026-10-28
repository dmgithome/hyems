// --------------------------------------------
// 手机端通用组件：页头、卡片、按钮、底部弹层、提示、照片选择、人员选择、状态标签
// --------------------------------------------
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Camera, X, Mic } from 'lucide-react';
import { back, http, type ProductLite } from './lib';

export interface MeUser {
  id: number;
  display_name: string;
  mobile: string;
  department_name: string | null;
  roles: string[];
  permissions: string[];
  must_change_password: boolean;
  acting_delegation?: { delegate_user_id: number; delegate_name: string; end_at: string } | null;
}

interface AppCtx {
  me: MeUser;
  can: (p: string | string[]) => boolean;
  toast: (msg: string) => void;
  refreshMe: () => Promise<void>;
  unread: number;
  setUnread: (n: number) => void;
}

export const AppContext = createContext<AppCtx | null>(null);
export const useApp = () => useContext(AppContext)!;

// ---------------- 提示 ----------------
let toastHandler: ((m: string) => void) | null = null;
export const showToast = (m: string) => toastHandler?.(m);

export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    toastHandler = (m) => {
      setMsg(m);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setMsg(null), 2400);
    };
    return () => {
      toastHandler = null;
    };
  }, []);
  return msg ? <div className="m-toast" role="status">{msg}</div> : null;
}

// ---------------- 页面框架 ----------------
export function Page({ title, backable = true, right, children, actions }: { title: string; backable?: boolean; right?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <>
      <header className="m-header">
        {backable && (
          <button className="m-icon-btn" aria-label="返回" onClick={back}>
            <ChevronLeft size={22} />
          </button>
        )}
        <h1>{title}</h1>
        {right}
      </header>
      <main className="m-body">{children}</main>
      {actions && <div className="m-sticky-actions">{actions}</div>}
    </>
  );
}

export const Card: React.FC<{ title?: React.ReactNode; count?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ title, count, children, className = '' }) => (
  <section className={`m-card ${className}`}>
    {title && (
      <h2>
        {title}
        {count != null && <span className="m-count">{count}</span>}
      </h2>
    )}
    {children}
  </section>
);

export const Empty = ({ children }: { children: React.ReactNode }) => <div className="m-empty">{children}</div>;

export const Item: React.FC<{ title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; onClick?: () => void; href?: string; unread?: boolean; icon?: React.ReactNode }> = ({ title, sub, right, onClick, href, unread, icon }) => {
  const body = (
    <>
      {unread && <span className="m-dot" />}
      {icon}
      <div className="m-grow">
        <div className="m-item-title m-ellipsis">{title}</div>
        {sub && <div className="m-muted m-ellipsis">{sub}</div>}
      </div>
      {right}
      {(href || onClick) && <ChevronRight size={18} className="m-chev" />}
    </>
  );
  if (href) return <a className={`m-item ${unread ? 'unread' : ''}`} href={href}>{body}</a>;
  return <div className={`m-item ${unread ? 'unread' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined}>{body}</div>;
};

export const SlaPill = ({ sla }: { sla?: string }) =>
  sla === 'OVERDUE' ? <span className="m-pill bad">已超时</span> : sla === 'WARN' ? <span className="m-pill warn">快到期</span> : null;

export function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div className="m-sheet-mask" onClick={onClose}>
      <div className="m-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="m-row between">
          <h3>{title}</h3>
          <button className="m-icon-btn" aria-label="关闭" onClick={onClose}><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const Field = ({ label, children }: { label: React.ReactNode; children: React.ReactNode }) => (
  <label className="m-field">
    <span>{label}</span>
    {children}
  </label>
);

/** 文本输入：浏览器支持语音识别时显示话筒（微信内可用输入法自带的语音输入） */
export function VoiceTextarea({ value, onChange, placeholder, rows = 3 }: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }) {
  const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const recRef = useRef<any>(null);
  const start = () => {
    if (!Recognition) return;
    const rec = new Recognition();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.onresult = (e: any) => onChange(value + Array.from(e.results).map((r: any) => r[0].transcript).join(''));
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };
  return (
    <div className="m-stack">
      <textarea className="m-input" rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {Recognition && (
        <button type="button" className="m-btn sm" onClick={() => (listening ? recRef.current?.stop() : start())}>
          <Mic size={16} />{listening ? '正在听…点此结束' : '语音输入'}
        </button>
      )}
    </div>
  );
}

/** 拍照 / 选照片（最多 max 张），返回 File 列表 */
export function PhotoPicker({ files, onChange, max = 3 }: { files: File[]; onChange: (f: File[]) => void; max?: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const u = files.map((f) => URL.createObjectURL(f));
    setUrls(u);
    return () => u.forEach((x) => URL.revokeObjectURL(x));
  }, [files]);
  return (
    <div className="m-photos">
      {urls.map((u, i) => (
        <div key={u} style={{ position: 'relative' }}>
          <img className="m-photo" src={u} alt={`照片${i + 1}`} />
          <button type="button" className="m-icon-btn" style={{ position: 'absolute', top: -10, right: -10, width: 28, height: 28, background: 'var(--ew-surface)', borderRadius: 14 }} aria-label="删除照片" onClick={() => onChange(files.filter((_, j) => j !== i))}>
            <X size={14} />
          </button>
        </div>
      ))}
      {files.length < max && (
        <button type="button" className="m-photo-add" onClick={() => ref.current?.click()} aria-label="拍照">
          <Camera size={22} />
        </button>
      )}
      <input ref={ref} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => {
        const picked = Array.from(e.target.files ?? []) as File[];
        onChange([...files, ...picked].slice(0, max));
        e.target.value = '';
      }} />
    </div>
  );
}

/** 人员选择（搜索在职用户） */
export function UserSelect({ value, onChange, placeholder = '搜索姓名' }: { value: { id: number; name: string } | null; onChange: (u: { id: number; name: string } | null) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Array<{ id: number; display_name: string; department_name: string }>>([]);
  useEffect(() => {
    if (!q.trim()) return setList([]);
    const t = window.setTimeout(() => {
      http<any[]>(`/users?q=${encodeURIComponent(q.trim())}`).then((rows) => setList(rows.filter((u) => u.status !== 'DISABLED').slice(0, 8))).catch(() => setList([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [q]);
  if (value) {
    return (
      <div className="m-row between m-input">
        <span>{value.name}</span>
        <button type="button" className="m-btn sm" onClick={() => onChange(null)}>更换</button>
      </div>
    );
  }
  return (
    <div className="m-stack">
      <input className="m-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {list.map((u) => (
        <button type="button" key={u.id} className="m-btn" onClick={() => { onChange({ id: u.id, name: u.display_name }); setQ(''); }}>
          {u.display_name} <span className="m-muted">{u.department_name}</span>
        </button>
      ))}
    </div>
  );
}

/** 选产品型号 / 物料（按名称或编码搜索） */
export function ProductSelect({ products, value, onChange, placeholder = '搜索型号名称或编码' }: { products: ProductLite[]; value: ProductLite | null; onChange: (p: ProductLite | null) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (k ? products.filter((p) => `${p.model_name} ${p.model_code ?? ''}`.toLowerCase().includes(k)) : products).slice(0, 8);
  }, [q, products]);
  if (value) {
    return (
      <div className="m-row between m-input">
        <span className="m-ellipsis">{value.model_name} <span className="m-muted">{value.model_code}</span></span>
        <button type="button" className="m-btn sm" onClick={() => onChange(null)}>更换</button>
      </div>
    );
  }
  return (
    <div className="m-stack">
      <input className="m-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {list.map((p) => (
        <button type="button" key={p.id} className="m-btn" style={{ justifyContent: 'flex-start' }} onClick={() => { onChange(p); setQ(''); }}>
          <span className="m-ellipsis">{p.model_name} <span className="m-muted">{p.model_code}</span></span>
        </button>
      ))}
      {products.length === 0 && <div className="m-muted">没有可选的物料</div>}
    </div>
  );
}

/** 附件列表（图片与 PDF 在线预览） */
export function AttachmentList({ items }: { items: Array<{ id: number; file_name: string; kind_label?: string; mime?: string }> }) {
  if (!items.length) return <div className="m-muted">暂无附件</div>;
  return (
    <div className="m-list">
      {items.map((a) => (
        <Item key={a.id} href={`/api/attachments/${a.id}/download`} title={a.file_name} sub={a.kind_label} />
      ))}
    </div>
  );
}
