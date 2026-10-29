// --------------------------------------------
// 期初数据导入接口（WP3）：权限 system.data.import（routePermissions.ts 登记）
// --------------------------------------------
import type { Express, NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { IMPORT_MAX_BYTES } from '../../shared/domain/openingImport';
import { FlowError } from '../flow/common';
import type { ImportService } from './service';

// 浏览器按 UTF-8 发送中文文件名；multer 默认按 latin1 解码
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMPORT_MAX_BYTES }, defParamCharset: 'utf8' });

const parseUpload = (req: Request, res: Response, next: NextFunction) => {
  upload.single('file')(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `文件不能超过 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB` });
    if (err) return res.status(400).json({ error: '文件上传失败' });
    next();
  });
};

export function registerImportRoutes(app: Express, svc: ImportService) {
  const fail = (res: Response, e: any) => {
    if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
    console.error('期初导入接口异常', e);
    return res.status(500).json({ error: '服务异常，请稍后重试' });
  };
  const handle = (fn: (req: Request) => unknown) => async (req: Request, res: Response) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      fail(res, e);
    }
  };

  app.get('/api/import/kinds', handle(() => svc.kinds()));
  app.get('/api/import/batches', handle((req) => svc.batches(typeof req.query.kind === 'string' ? req.query.kind : null)));
  // 撤销本批导入：先检查（列出会做什么、为什么不能撤销），再撤销（原因必填；有依赖时 409）
  app.get('/api/import/batches/:id/undo-check', handle((req) => svc.undoCheck(Number(req.params.id))));
  app.post('/api/import/batches/:id/undo', handle((req) => svc.undo(Number(req.params.id), req.body)));
  app.get('/api/import/:kind/template', async (req, res) => {
    try {
      const t = await svc.template(String(req.params.kind));
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="template.xlsx"; filename*=UTF-8''${encodeURIComponent(t.fileName)}`);
      res.send(t.buffer);
    } catch (e) {
      fail(res, e);
    }
  });
  app.post('/api/import/:kind/parse', parseUpload, handle((req) => svc.parseFile(String(req.params.kind), (req as any).file)));
  app.post('/api/import/:kind/preview', handle((req) => svc.preview(String(req.params.kind), req.body)));
  app.post('/api/import/:kind/commit', handle((req) => svc.commit(String(req.params.kind), req.body)));
}
