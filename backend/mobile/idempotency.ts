// --------------------------------------------
// 幂等（S4 需求 18.3）：写请求带 X-Request-Id 时，同一用户同一请求号只执行一次，重复提交返回首次结果
// 挂在认证中间件之后、业务路由之前；记录保留 24 小时
// --------------------------------------------
import type { NextFunction, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import { currentUser } from '../auth';

const WRITE = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

export function createIdempotencyMiddleware(db: Database.Database) {
  // 表在 initNotifySchema 中创建（晚于中间件挂载），语句延迟准备
  let stmts: { find: Database.Statement; save: Database.Statement } | null = null;
  const prepared = () =>
    (stmts ??= {
      find: db.prepare('SELECT status_code, response_json FROM idempotency_keys WHERE request_id = ?'),
      save: db.prepare(`INSERT OR IGNORE INTO idempotency_keys (request_id, user_id, route, status_code, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`),
    });
  return (req: Request, res: Response, next: NextFunction) => {
    if (!WRITE.has(req.method) || !req.path.startsWith('/api/')) return next();
    const requestId = String(req.get('X-Request-Id') || '').trim();
    if (!requestId || requestId.length > 100) return next();
    const userId = currentUser()?.id ?? null;
    const key = `${userId ?? 'public'}:${requestId}`;
    const { find, save } = prepared();
    const hit = find.get(key) as { status_code: number; response_json: string } | undefined;
    if (hit) {
      res.setHeader('X-Idempotent-Replay', '1');
      // 经过 res.json 返回，金额脱敏等仍然生效
      return res.status(hit.status_code).json(JSON.parse(hit.response_json));
    }
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      // 只记录成功或业务校验失败（4xx 中的 409 / 400 也记录，避免重复提交产生两条）；5xx 允许重试
      if (res.statusCode < 500 && res.statusCode !== 401 && res.statusCode !== 403 && res.statusCode !== 429) {
        try {
          save.run(key, userId, `${req.method} ${req.path}`, res.statusCode, JSON.stringify(body ?? null), new Date().toISOString());
        } catch {
          // 记录失败不影响业务返回
        }
      }
      return json(body);
    };
    next();
  };
}
