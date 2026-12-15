# 生产环境与发布指南（HYEMS）

本文档记录 `hyems` 项目的本地容器化验证方式与生产服务器部署结构，供跨机器开发与 AI Agent 直接查阅执行。**严禁在任何文档或代码中记录密钥、密码或 `/opt/hyems/env` 原文。**

---

## 1. 生产环境拓扑

| 项目 | 配置值 |
| --- | --- |
| 线上访问域名 | `https://hyems.synv.fun`（电脑端 `/`；手机端 `/mobile` → `/mobile.html`；接口 `/api/`） |
| 服务器 SSH 别名 | `racknerd-107-175-76-239`（对应 RackNerd 主机，登录用户 `bald`，具备免密 `sudo systemctl`） |
| 应用代码目录 | `/opt/hyems/app`（非 Git 仓库，由本地通过 `rsync` 同步源码并在远端执行 `pnpm build`） |
| 前端静态目录 | `/opt/hyems/app/dist`（由 Nginx 直接托管 `index.html`、`mobile.html` 与 `assets/`） |
| 持久化数据目录 | `/opt/hyems/data`（SQLite 主库 `/opt/hyems/data/ems.db` 启用 WAL 模式；附件目录 `/opt/hyems/data/uploads/`） |
| 自动备份目录 | `/opt/hyems/backups`（每次执行发布脚本自动通过 `sqlite3 .backup` 在线热备，保留最近 10 份） |
| 环境变量文件 | `/opt/hyems/env`（权限 `0600`，含端口、数据库路径及管理员/密钥配置，**严禁读取打印或覆盖**） |
| 后端 Systemd 服务 | `hyems.service`（`User=bald`，运行 `tsx backend/server.ts`，本机监听 `127.0.0.1:18994`） |
| Nginx 站点配置 | `/etc/nginx/sites-available/hyems.synv.fun.conf`（HTTPS + Let's Encrypt，`/api/` 反代至 `http://127.0.0.1:18994`，上传上限 `35m`） |

---

## 2. 本地验证（macOS + Docker / OrbStack）

如果当前开发机未在宿主机全局安装 Node.js / pnpm，可直接使用本机 Docker 容器与命名依赖卷 `hyems_node_modules` 运行构建与测试（避免 macOS 与 Linux 原生模块 `better-sqlite3` 二进制冲突）：

```bash
# 运行生产前端构建 + 全量 Vitest 自动化测试
docker run --rm -w /app \
  -v "$PWD":/app \
  -v hyems_node_modules:/app/node_modules \
  node:22-bookworm-slim \
  sh -c './node_modules/.bin/vite build && ./node_modules/.bin/vitest run'
```

宿主机已安装 pnpm 的机器可直接运行 `pnpm build && pnpm test`。

---

## 3. 标准上线流程

确认测试与构建全部通过、并将代码提交推送到 `origin/main`（`https://github.com/dmgithome/hyems.git`）后，执行仓库内置的一键发布脚本：

```bash
bash scripts/deploy-prod.sh
# 或（宿主机有 pnpm 时）：
pnpm deploy:prod
```

`scripts/deploy-prod.sh` 会自动按顺序执行以下 5 步：
1. **连通性与目录检查**：确认 `racknerd-107-175-76-239` 上的 `/opt/hyems/app` 与 `/opt/hyems/data/ems.db` 正常。
2. **SQLite 在线热备**：使用 `sqlite3 /opt/hyems/data/ems.db ".backup '/opt/hyems/backups/ems-<timestamp>.db'"` 安全备份（WAL 模式下无需先停服即可获得一致性快照），并自动清理超过 10 份的旧备份。
3. **增量同步源码**：`rsync -az --delete` 同步源码到 `/opt/hyems/app/`，严格排除 `.git/`、`node_modules/`、`dist/`、`*.db*`、`.env*`、`*.local`、`backend/uploads/`。
4. **远端构建与平滑重启**：在 `/opt/hyems/app` 执行 `pnpm install --frozen-lockfile && pnpm build`，随后 `sudo -n systemctl restart hyems.service`。
5. **双路健康核验**：检查 `hyems.service` 为 `active`，并校验 `http://127.0.0.1:18994/api/health` 与 `https://hyems.synv.fun/api/health` 返回 `{"ok":true}`。

---

## 4. 线上排查与回滚常用命令

```bash
# 查看后端服务状态与最近日志（严禁打印 /opt/hyems/env）
ssh racknerd-107-175-76-239 "sudo -n systemctl status hyems.service --no-pager && sudo -n journalctl -u hyems.service -n 50 --no-pager"

# 只读检查线上数据库核心表计数
ssh racknerd-107-175-76-239 "sqlite3 -readonly /opt/hyems/data/ems.db 'SELECT COUNT(*) FROM users;'"

# 紧急回滚（切回指定 Git 版本并重新发布；如需回滚数据库，先停 hyems.service，再用 /opt/hyems/backups/ 下的快照替换 ems.db 并移走旧 -wal/-shm）
git checkout <commit>
bash scripts/deploy-prod.sh
```
