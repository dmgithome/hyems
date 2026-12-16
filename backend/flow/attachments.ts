// --------------------------------------------
// 附件（S3 通用附件表）：上传（multipart，兼容 JSON + base64）、列表、下载、删除
// 文件按 sha256 存盘，同内容只存一份；写盘在事务外，成功后短事务写 attachments。
// --------------------------------------------
import type { Express, NextFunction, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import multer from 'multer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTACHMENT_KINDS, ATTACHMENT_MAX_BYTES, attachmentKindLabel, sniffMime } from '../../shared/domain/attachments';
import type { ScopedEntity } from '../../shared/domain/org';
import { actorId, currentUser, scopeCanSee } from '../auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = process.env.EMS_UPLOAD_DIR ? path.resolve(process.env.EMS_UPLOAD_DIR) : path.join(__dirname, '..', 'uploads');

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export const ATTACHMENT_ENTITY_TYPES = [
  'PURCHASE_CONTRACT', 'SALES_CONTRACT', 'CHANGE_REQUEST', 'FLOW_TASK',
  'PAYMENT_RECORD', 'RECEIPT_RECORD', 'INVOICE_RECORD', 'STOCK_DOCUMENT', 'REPAIR', 'DEVICE',
  // S5：验收照片、报废照片、盘点（未知序列号）照片
  'INSPECTION', 'SCRAP_ORDER', 'STOCKTAKE',
  // S6：运维档案（责任确认书、自查表）、系统设置（应急制度、SOP）、安装验收、巡查计划、巡查养护记录、异常、培训、SPD 核查
  'SITE_PROFILE', 'SITE_SETTING', 'ACCEPTANCE', 'MAINTENANCE_PLAN', 'SITE_RECORD', 'SITE_ISSUE', 'TRAINING', 'SPD_CHECK',
] as const;

/** S6 附件所属表（SITE_PROFILE 以医院 id 关联，医院是 companies 中的终端客户；SITE_SETTING 固定 id 1） */
const SITE_ENTITY_TABLES: Record<string, string | null> = {
  SITE_PROFILE: `(SELECT id FROM companies WHERE type_code = 'TERMINAL_CUSTOMER')`, SITE_SETTING: null, ACCEPTANCE: 'acceptances',
  MAINTENANCE_PLAN: 'maintenance_plans', SITE_RECORD: 'inspection_records',
  SITE_ISSUE: 'site_issues', TRAINING: 'trainings', SPD_CHECK: 'spd_checks',
};
const SITE_PERMISSIONS = ['site.view', 'site.manage', 'site.inspect', 'site.acceptance', 'site.training', 'report.view'];

type ContractRef = { type: 'PURCHASE' | 'SALES'; id: number };
const contractTable = (type: 'PURCHASE' | 'SALES') => (type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts');
const contractEntity = (type: 'PURCHASE' | 'SALES'): ScopedEntity => (type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT');

/** 附件所属对象背后的合同（合同、变更单、流程任务、收付款、发票、合同单据） */
export function owningContract(db: Database.Database, entityType: string, entityId: number): ContractRef | null | undefined {
  switch (entityType) {
    case 'PURCHASE_CONTRACT':
    case 'SALES_CONTRACT':
      return { type: entityType === 'PURCHASE_CONTRACT' ? 'PURCHASE' : 'SALES', id: entityId };
    case 'FLOW_TASK': {
      const t = db.prepare('SELECT contract_type, contract_id FROM contract_flow_tasks WHERE id = ?').get(entityId) as any;
      return t ? { type: t.contract_type, id: t.contract_id } : undefined;
    }
    case 'CHANGE_REQUEST': {
      const c = db.prepare('SELECT contract_type, contract_id FROM contract_change_requests WHERE id = ?').get(entityId) as any;
      return c ? { type: c.contract_type, id: c.contract_id } : undefined;
    }
    case 'PAYMENT_RECORD': {
      const r = db.prepare('SELECT contract_id FROM payment_records WHERE id = ?').get(entityId) as any;
      return r ? { type: 'PURCHASE', id: r.contract_id } : undefined;
    }
    case 'RECEIPT_RECORD': {
      const r = db.prepare('SELECT contract_id FROM receipt_records WHERE id = ?').get(entityId) as any;
      return r ? { type: 'SALES', id: r.contract_id } : undefined;
    }
    case 'INVOICE_RECORD': {
      const r = db.prepare('SELECT contract_id, contract_type FROM invoice_records WHERE id = ?').get(entityId) as any;
      return r ? { type: r.contract_type, id: r.contract_id } : undefined;
    }
    default:
      return null;
  }
}

/** 附件所属对象对当前用户是否可见；返回 null 表示对象不存在 */
export function canAccessAttachmentEntity(db: Database.Database, entityType: string, entityId: number): boolean | null {
  const user = currentUser();
  if (!user) return false;
  if (entityType === 'FLOW_TASK') {
    const task = db.prepare('SELECT handler_id, principal_id FROM contract_flow_tasks WHERE id = ?').get(entityId) as any;
    if (!task) return null;
    if (task.handler_id === user.id || task.principal_id === user.id) return true;
  }
  const contract = owningContract(db, entityType, entityId);
  if (contract === undefined) return null;
  if (contract) {
    const row = db.prepare(`SELECT * FROM ${contractTable(contract.type)} WHERE id = ?`).get(contract.id);
    return row ? scopeCanSee(contractEntity(contract.type), row) : null;
  }
  if (entityType === 'STOCK_DOCUMENT') {
    const row = db.prepare('SELECT * FROM stock_documents WHERE id = ?').get(entityId);
    return row ? scopeCanSee('STOCK_DOCUMENT', row) : null;
  }
  if (entityType === 'REPAIR') {
    const row = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(entityId);
    return row ? scopeCanSee('REPAIR', row) : null;
  }
  if (entityType === 'DEVICE') {
    const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(entityId);
    return row ? scopeCanSee('DEVICE', row) : null;
  }
  // S6 现场运维：不按合同范围划分，有现场运维相关权限即可（记录级细分在业务接口内判断）
  if (entityType in SITE_ENTITY_TABLES) {
    const table = SITE_ENTITY_TABLES[entityType];
    if (table ? !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(entityId) : entityId !== 1) return null;
    return user.id === 0 || SITE_PERMISSIONS.some((p) => user.permissions.has(p));
  }
  // S5 仓储单据：库存数据不按合同范围划分，有仓储相关权限即可
  const table = entityType === 'INSPECTION' ? 'inspection_lines' : entityType === 'SCRAP_ORDER' ? 'scrap_orders' : entityType === 'STOCKTAKE' ? 'stocktakes' : null;
  if (table) {
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(entityId);
    if (!row) return null;
    const user = currentUser();
    if (!user) return false;
    if (user.id === 0 || ['stock.view', 'stock.inbound', 'stock.scrap', 'stock.stocktake.manage', 'stock.issue'].some((p) => user.permissions.has(p))) return true;
    // 盘点人、复核人（可能没有库存权限，如被临时安排盘点的工程师）
    if (entityType === 'STOCKTAKE') {
      return Boolean(
        db.prepare('SELECT 1 FROM stocktake_assignments WHERE stocktake_id = ? AND user_id = ?').get(entityId, user.id) ||
        db.prepare('SELECT 1 FROM stocktakes WHERE id = ? AND reviewer_id = ?').get(entityId, user.id)
      );
    }
    if (entityType === 'SCRAP_ORDER') {
      return Boolean(
        db.prepare('SELECT 1 FROM scrap_orders WHERE id = ? AND created_by = ?').get(entityId, user.id) ||
        db.prepare("SELECT 1 FROM confirm_tasks ct JOIN confirm_flows cf ON cf.id = ct.flow_id WHERE cf.biz_type = 'SCRAP' AND cf.biz_id = ? AND (ct.handler_id = ? OR ct.principal_id = ?) LIMIT 1").get(entityId, user.id, user.id)
      );
    }
    return false;
  }
  return null;
}

export const listAttachments = (db: Database.Database, entityType: string, entityId: number) =>
  (db.prepare(`
    SELECT a.id, a.entity_type, a.entity_id, a.kind, a.file_name, a.mime, a.size, a.remark, a.uploaded_by, a.uploaded_at, a.source,
           u.display_name AS uploaded_by_name
    FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
    WHERE a.entity_type = ? AND a.entity_id = ? AND a.deleted_at IS NULL
    ORDER BY a.id
  `).all(entityType, entityId) as any[]).map((a) => ({ ...a, kind_label: attachmentKindLabel(a.kind) }));

// 浏览器按 UTF-8 发送中文文件名；multer 默认按 latin1 解码
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACHMENT_MAX_BYTES }, defParamCharset: 'utf8' });

/** multipart 走 multer；JSON（data_base64）直接放行 */
const parseUpload = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) return next();
  upload.single('file')(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '文件不能超过 20MB' });
    if (err) return res.status(400).json({ error: '文件上传失败' });
    next();
  });
};

export function registerAttachmentRoutes(app: Express, db: Database.Database) {
  app.post('/api/attachments', parseUpload, (req, res) => {
    const { entity_type, entity_id, kind, remark } = req.body || {};
    const entityId = Number(entity_id);
    if (!ATTACHMENT_ENTITY_TYPES.includes(entity_type)) return res.status(400).json({ error: '附件所属对象类型不合法' });
    if (!ATTACHMENT_KINDS.some((k) => k.code === kind)) return res.status(400).json({ error: '请选择附件类型' });

    const access = canAccessAttachmentEntity(db, entity_type, entityId);
    if (!access) return res.status(404).json({ error: '记录不存在' });

    const file = (req as any).file as { originalname: string; buffer: Buffer } | undefined;
    const fileName = String(file?.originalname ?? req.body?.file_name ?? '').trim();
    const buffer = file ? file.buffer : typeof req.body?.data_base64 === 'string'
      ? Buffer.from(String(req.body.data_base64).replace(/^data:[^;]+;base64,/, ''), 'base64')
      : null;
    const stored = storeAttachment(db, {
      entity_type, entity_id: entityId, kind, file_name: fileName, buffer, remark: typeof remark === 'string' && remark ? remark : null,
      uploaded_by: actorId() ?? 0, source: req.body?.source === 'MOBILE' || currentUser()?.client === 'MOBILE' ? 'MOBILE' : 'PC',
    });
    if ('error' in stored) return res.status(stored.status).json({ error: stored.error });
    res.json(listAttachments(db, entity_type, entityId).find((r: any) => r.id === stored.id));
  });

  app.get('/api/attachments', (req, res) => {
    const entityType = String(req.query.entity_type || '');
    const entityId = Number(req.query.entity_id);
    if (!canAccessAttachmentEntity(db, entityType, entityId)) return res.status(404).json({ error: '记录不存在' });
    res.json(listAttachments(db, entityType, entityId));
  });

  app.get('/api/attachments/:id/download', (req, res) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id)) as any;
    if (!row || !canAccessAttachmentEntity(db, row.entity_type, row.entity_id)) return res.status(404).json({ error: '记录不存在' });
    const absolute = path.join(UPLOAD_DIR, row.storage_path);
    if (!fs.existsSync(absolute)) return res.status(410).json({ error: '文件已丢失' });
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);
    fs.createReadStream(absolute).pipe(res);
  });

  /** 删除（软删除）：只能删自己上传的；所属合同进入审批后附件只能新增 */
  app.delete('/api/attachments/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id)) as any;
    if (!row || !canAccessAttachmentEntity(db, row.entity_type, row.entity_id)) return res.status(404).json({ error: '记录不存在' });
    const me = currentUser()!;
    if (row.uploaded_by !== (actorId() ?? 0) && !me.permissions.has('system.config.manage') && !me.permissions.has('flow.intervene')) return res.status(403).json({ error: '只能删除自己上传的附件' });
    const contract = owningContract(db, row.entity_type, row.entity_id);
    if (contract) {
      const c = db.prepare(`SELECT audit_status FROM ${contractTable(contract.type)} WHERE id = ?`).get(contract.id) as any;
      if (c && (c.audit_status || 'DRAFT') !== 'DRAFT') return res.status(409).json({ error: '合同已提交审批，附件只能新增' });
    }
    db.prepare('UPDATE attachments SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(new Date().toISOString(), actorId(), row.id);
    res.json({ success: true });
  });
}

/**
 * 存文件并登记附件（文件按 sha256 存盘，同内容只存一份；写盘在事务外）。
 * imagesOnly / maxBytes 供免登录报修照片使用。
 */
export function storeAttachment(db: Database.Database, input: {
  entity_type: string; entity_id: number; kind: string; file_name: string; buffer: Buffer | null; remark?: string | null;
  uploaded_by: number; source: 'PC' | 'MOBILE' | 'PUBLIC'; imagesOnly?: boolean; maxBytes?: number;
}): { id: number } | { error: string; status: number } {
  const maxBytes = input.maxBytes ?? ATTACHMENT_MAX_BYTES;
  if (!input.buffer || input.buffer.length === 0) return { error: '请选择文件', status: 400 };
  if (!input.file_name) return { error: '缺少文件名', status: 400 };
  if (input.buffer.length > maxBytes) return { error: `文件不能超过 ${Math.round(maxBytes / 1024 / 1024)}MB`, status: 413 };
  const mime = sniffMime(input.buffer.subarray(0, 16), input.file_name);
  if (!mime || (input.imagesOnly && !mime.startsWith('image/'))) {
    return { error: input.imagesOnly ? '只能上传照片（JPG、PNG、HEIC）' : '不支持的文件类型（支持 PDF、JPG、PNG、HEIC、DOCX、XLSX）', status: 415 };
  }
  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const now = new Date();
  const relative = path.join(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${sha256}.${EXT[mime]}`);
  const absolute = path.join(UPLOAD_DIR, relative);
  if (!fs.existsSync(absolute)) {
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, input.buffer);
  }
  const id = Number(db.prepare(`
    INSERT INTO attachments (entity_type, entity_id, kind, file_name, mime, size, sha256, storage_path, remark, uploaded_by, uploaded_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.entity_type, input.entity_id, input.kind, input.file_name.slice(0, 200), mime, input.buffer.length, sha256, relative,
    input.remark ?? null, input.uploaded_by, now.toISOString(), input.source
  ).lastInsertRowid);
  return { id };
}

/** multipart 单文件解析（公开报修照片用，限 5MB） */
export const parsePublicPhoto = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) return next();
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 }, defParamCharset: 'utf8' }).single('file')(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '照片不能超过 5MB' });
    if (err) return res.status(400).json({ error: '照片上传失败' });
    next();
  });
};

/** 某对象上是否已有某种附件（环节必传附件、线下签字页） */
export function hasAttachment(db: Database.Database, refs: Array<{ entity_type: string; entity_id: number }>, kind: string): boolean {
  return refs.some((r) =>
    Boolean(db.prepare('SELECT 1 FROM attachments WHERE entity_type = ? AND entity_id = ? AND kind = ? AND deleted_at IS NULL').get(r.entity_type, r.entity_id, kind))
  );
}

/** 合同（含其流程任务）上某种附件最早的上传日期（款项触发、自动条件） */
export function firstAttachmentDate(db: Database.Database, type: 'PURCHASE' | 'SALES', contractId: number, kind: string): string | null {
  const row = db.prepare(`
    SELECT MIN(a.uploaded_at) AS t FROM attachments a
    WHERE a.kind = ? AND a.deleted_at IS NULL AND (
      (a.entity_type = ? AND a.entity_id = ?)
      OR (a.entity_type = 'FLOW_TASK' AND a.entity_id IN (SELECT id FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ?))
    )
  `).get(kind, type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', contractId, type, contractId) as any;
  return row?.t ?? null;
}
