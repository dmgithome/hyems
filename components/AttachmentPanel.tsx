import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Paperclip, Trash2, Upload } from 'lucide-react';
import { api } from '../services/api';
import { useCan, useStore } from '../store/useStore';
import { ATTACHMENT_ACCEPT, ATTACHMENT_KINDS, ATTACHMENT_MAX_BYTES } from '../shared/domain/attachments';
import type { AttachmentItem } from '../types';

// --------------------------------------------
// 通用附件面板（S3）：合同、维修单、设备等对象的扫描件 / 照片
// 照片长边超过 2000px 时在浏览器压缩后再上传；删除规则由后端判断（本人上传、合同仍为草稿）
// --------------------------------------------

const IMAGE_LONG_EDGE = 2000;

/** 照片压缩：JPG / PNG / WebP 长边超过 2000px 时缩放为 JPEG；其他文件原样返回 */
export async function compressImage(file: File): Promise<{ blob: Blob; name: string }> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return { blob: file, name: file.name };
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return { blob: file, name: file.name };
  const longEdge = Math.max(bitmap.width, bitmap.height);
  if (longEdge <= IMAGE_LONG_EDGE) {
    bitmap.close();
    return { blob: file, name: file.name };
  }
  const scale = IMAGE_LONG_EDGE / longEdge;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) return { blob: file, name: file.name };
  return { blob, name: file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg' };
}

const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

interface AttachmentPanelProps {
  entityType: string;
  entityId: number;
  /** 可选的附件类型；不传为全部 */
  kinds?: string[];
  defaultKind?: string;
  title?: string;
  /** 只读：不显示上传、删除 */
  readOnly?: boolean;
  /** 删除限制说明（如“合同提交审批后附件只能新增”） */
  hint?: string;
  onChanged?: () => void;
}

export const AttachmentPanel: React.FC<AttachmentPanelProps> = ({ entityType, entityId, kinds, defaultKind, title = '附件', readOnly, hint, onChanged }) => {
  const currentUser = useStore((s) => s.currentUser);
  const options = ATTACHMENT_KINDS.filter((k) => !kinds || kinds.includes(k.code));
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const [kind, setKind] = useState(defaultKind ?? options[0]?.code ?? 'OTHER');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setItems(await api.listAttachments(entityType, entityId));
    } catch (err: any) {
      toast.error(err?.message || '加载附件失败');
    }
  }, [entityType, entityId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        const { blob, name } = await compressImage(file);
        if (blob.size > ATTACHMENT_MAX_BYTES) {
          toast.error(`${file.name} 超过 20MB，未上传`);
          continue;
        }
        await api.uploadAttachmentFile({ entity_type: entityType, entity_id: entityId, kind, file: blob, file_name: name });
      }
      toast.success('附件已上传');
      await load();
      onChanged?.();
    } catch (err: any) {
      toast.error(err?.message || '上传失败');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const handleDelete = async (item: AttachmentItem) => {
    if (!window.confirm(`删除附件“${item.file_name}”？`)) return;
    try {
      await api.deleteAttachment(item.id);
      await load();
      onChanged?.();
    } catch (err: any) {
      toast.error(err?.message || '删除失败');
    }
  };

  const canManageAttachment = useCan('system.config.manage') || useCan('flow.intervene');

  return (
    <div className="ew-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
          <Paperclip size={16} />
          {title}
          <span className="text-xs font-normal" style={{ color: 'var(--ew-text-muted)' }}>共 {items.length} 个</span>
        </h4>
        {!readOnly && (
          <div className="flex items-center gap-2">
            <div style={{ width: 160 }}>
              <select className="ew-input" value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy}>
                {options.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
              </select>
            </div>
            <input ref={inputRef} type="file" multiple accept={ATTACHMENT_ACCEPT} className="hidden" onChange={(e) => void handleFiles(e.target.files)} />
            <button type="button" className="ew-btn-primary ew-btn-sm" disabled={busy} onClick={() => inputRef.current?.click()}>
              <Upload size={14} />{busy ? '上传中…' : '上传'}
            </button>
          </div>
        )}
      </div>
      {hint && <p className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{hint}</p>}
      {items.length === 0 ? (
        <div className="rounded-lg px-4 py-6 text-center text-sm" style={{ background: 'var(--ew-surface-low)', color: 'var(--ew-text-muted)' }}>暂无附件</div>
      ) : (
        <div className="space-y-2">
          {items.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
              <div className="min-w-0">
                <a href={api.attachmentUrl(a.id)} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium" style={{ color: 'var(--ew-secondary)' }}>{a.file_name}</a>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                  <span className="ew-pill ew-pill-info mr-2">{a.kind_label}</span>
                  {formatSize(a.size)} · {a.uploaded_by_name || '—'} · {a.uploaded_at.slice(0, 16).replace('T', ' ')}{a.source === 'MOBILE' ? ' · 手机' : ''}
                </div>
              </div>
              {!readOnly && (a.uploaded_by === currentUser?.id || canManageAttachment) && (
                <button type="button" className="ew-btn-outline ew-btn-sm" title="删除" onClick={() => void handleDelete(a)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
