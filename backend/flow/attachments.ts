// --------------------------------------------
// 附件上传、列表、下载（S3 规格的通用附件表；上传用 JSON + base64，S3 可再换 multipart）
// --------------------------------------------
import type { Express, Response } from 'express';
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTACHMENT_KINDS, ATTACHMENT_MAX_BYTES, sniffMime } from '../../shared/domain/attachments';
import { actorId, currentUser, scopeCanSee } from '../auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = process.env.EMS_UPLOAD_DIR ? path.resolve(process.env.EMS_UPLOAD_DIR) : path.join(__dirname, '..', 'uploads');

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const ATTACHMENT_ENTITY_TYPES = ['PURCHASE_CONTRACT', 'SALES_CONTRACT', 'FLOW_TASK', 'CHANGE_REQUEST'] as const;

const contractTable = (entityType: string) => (entityType === 'PURCHASE_CONTRACT' ? 'purchase_contracts' : 'sales_contracts');

/** 附件所属对象对当前用户是否可见；返回 null 表示对象不存在 */
export function canAccessAttachmentEntity(db: Database.Database, entityType: string, entityId: number): boolean | null {
  const user = currentUser();
  if (!user) return false;
  if (entityType === 'PURCHASE_CONTRACT' || entityType === 'SALES_CONTRACT') {
    const row = db.prepare(`SELECT * FROM ${contractTable(entityType)} WHERE id = ?`).get(entityId);
    if (!row) return null;
    return scopeCanSee(entityType, row);
  }
  if (entityType === 'FLOW_TASK') {
    const task = db.prepare('SELECT * FROM contract_flow_tasks WHERE id = ?').get(entityId) as any;
    if (!task) return null;
    if (task.handler_id === user.id || task.principal_id === user.id) return true;
    const row = db.prepare(`SELECT * FROM ${task.contract_type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(task.contract_id);
    return row ? scopeCanSee(task.contract_type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', row) : null;
  }
  if (entityType === 'CHANGE_REQUEST') {
    const cr = db.prepare('SELECT * FROM contract_change_requests WHERE id = ?').get(entityId) as any;
    if (!cr) return null;
    const row = db.prepare(`SELECT * FROM ${cr.contract_type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(cr.contract_id);
    return row ? scopeCanSee(cr.contract_type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', row) : null;
  }
  return null;
}

const listRows = (db: Database.Database, entityType: string, entityId: number) =>
  db.prepare(`
    SELECT a.id, a.entity_type, a.entity_id, a.kind, a.file_name, a.mime, a.size, a.remark, a.uploaded_by, a.uploaded_at, a.source,
           u.display_name AS uploaded_by_name
    FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
    WHERE a.entity_type = ? AND a.entity_id = ? AND a.deleted_at IS NULL
    ORDER BY a.id
  `).all(entityType, entityId);

export function registerAttachmentRoutes(app: Express, db: Database.Database) {
  app.post('/api/attachments', (req, res) => {
    const { entity_type, entity_id, kind, file_name, data_base64, remark } = req.body || {};
    const entityId = Number(entity_id);
    if (!ATTACHMENT_ENTITY_TYPES.includes(entity_type)) return res.status(400).json({ error: '附件所属对象类型不合法' });
    if (!ATTACHMENT_KINDS.some((k) => k.code === kind)) return res.status(400).json({ error: '请选择附件种类' });
    if (typeof file_name !== 'string' || !file_name.trim()) return res.status(400).json({ error: '缺少文件名' });
    if (typeof data_base64 !== 'string' || !data_base64) return res.status(400).json({ error: '缺少文件内容' });

    const access = canAccessAttachmentEntity(db, entity_type, entityId);
    if (access === null) return res.status(404).json({ error: '记录不存在' });
    if (!access) return res.status(404).json({ error: '记录不存在' });

    const buffer = Buffer.from(data_base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length === 0) return res.status(400).json({ error: '文件为空' });
    if (buffer.length > ATTACHMENT_MAX_BYTES) return res.status(400).json({ error: '文件不能超过 20MB' });
    const mime = sniffMime(buffer.subarray(0, 16));
    if (!mime) return res.status(400).json({ error: '只支持 JPG、PNG、WEBP 图片和 PDF 文件' });

    // 写盘在事务外：同内容只存一份
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const now = new Date();
    const relative = path.join(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${sha256}.${EXT[mime]}`);
    const absolute = path.join(UPLOAD_DIR, relative);
    if (!fs.existsSync(absolute)) {
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, buffer);
    }
    const id = Number(db.prepare(`
      INSERT INTO attachments (entity_type, entity_id, kind, file_name, mime, size, sha256, storage_path, remark, uploaded_by, uploaded_at, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entity_type, entityId, kind, file_name.trim().slice(0, 200), mime, buffer.length, sha256, relative,
      typeof remark === 'string' ? remark : null, actorId() ?? 0, now.toISOString(),
      req.body?.source === 'MOBILE' ? 'MOBILE' : 'PC'
    ).lastInsertRowid);
    res.json(listRows(db, entity_type, entityId).find((r: any) => r.id === id));
  });

  app.get('/api/attachments', (req, res) => {
    const entityType = String(req.query.entity_type || '');
    const entityId = Number(req.query.entity_id);
    const access = canAccessAttachmentEntity(db, entityType, entityId);
    if (!access) return res.status(404).json({ error: '记录不存在' });
    res.json(listRows(db, entityType, entityId));
  });

  app.get('/api/attachments/:id/download', (req, res: Response) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id)) as any;
    if (!row || !canAccessAttachmentEntity(db, row.entity_type, row.entity_id)) return res.status(404).json({ error: '记录不存在' });
    const absolute = path.join(UPLOAD_DIR, row.storage_path);
    if (!fs.existsSync(absolute)) return res.status(410).json({ error: '文件已丢失' });
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);
    fs.createReadStream(absolute).pipe(res);
  });
}

/** 某对象上是否已有某种附件（环节必传附件、线下签字页） */
export function hasAttachment(db: Database.Database, refs: Array<{ entity_type: string; entity_id: number }>, kind: string): boolean {
  return refs.some((r) =>
    Boolean(db.prepare('SELECT 1 FROM attachments WHERE entity_type = ? AND entity_id = ? AND kind = ? AND deleted_at IS NULL').get(r.entity_type, r.entity_id, kind))
  );
}
