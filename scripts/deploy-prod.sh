#!/usr/bin/env bash
set -euo pipefail

# HYEMS 生产环境一键发布脚本
# 默认目标：SSH 别名 racknerd-107-175-76-239（登录用户 bald，域名 https://hyems.synv.fun）
# 可通过环境变量覆盖：HYEMS_SSH_HOST=racknerd-107-175-76-239 bash scripts/deploy-prod.sh

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSH_HOST="${HYEMS_SSH_HOST:-racknerd-107-175-76-239}"
REMOTE_BASE="/opt/hyems"
REMOTE_APP="${REMOTE_BASE}/app"
REMOTE_DATA="${REMOTE_BASE}/data"
REMOTE_BACKUP="${REMOTE_BASE}/backups"
HEALTH_URL_LOCAL="http://127.0.0.1:18994/api/health"
HEALTH_URL_PUBLIC="https://hyems.synv.fun/api/health"
TS="$(date +%Y%m%d-%H%M%S)"

echo "==> [1/5] 检查生产服务器连接 (${SSH_HOST})..."
ssh -o BatchMode=yes -o ConnectTimeout=10 "${SSH_HOST}" "test -d '${REMOTE_APP}' && test -f '${REMOTE_DATA}/ems.db'"

echo "==> [2/5] 在线热备生产 SQLite 数据库 (${REMOTE_BACKUP}/ems-${TS}.db)..."
ssh -o BatchMode=yes "${SSH_HOST}" "
  set -euo pipefail
  mkdir -p '${REMOTE_BACKUP}'
  sqlite3 '${REMOTE_DATA}/ems.db' \".backup '${REMOTE_BACKUP}/ems-${TS}.db'\"
  ls -1t '${REMOTE_BACKUP}'/ems-*.db 2>/dev/null | tail -n +11 | xargs -r rm -f
"

echo "==> [3/5] 同步代码至 ${SSH_HOST}:${REMOTE_APP} (严格排除数据、环境密钥与构建目录)..."
rsync -az --delete \
  --exclude '.git/' \
  --exclude '.DS_Store' \
  --exclude 'node_modules/' \
  --exclude 'dist/' \
  --exclude 'dist-ssr/' \
  --exclude '*.db' \
  --exclude '*.db-wal' \
  --exclude '*.db-shm' \
  --exclude '.env*' \
  --exclude '*.local' \
  --exclude 'backend/uploads/' \
  "${ROOT_DIR}/" "${SSH_HOST}:${REMOTE_APP}/"

echo "==> [4/5] 远端校准依赖、构建前端产物 (index.html + mobile.html) 并重启 hyems.service..."
ssh -o BatchMode=yes "${SSH_HOST}" "
  set -euo pipefail
  cd '${REMOTE_APP}'
  pnpm install --frozen-lockfile
  pnpm build
  sudo -n systemctl restart hyems.service
"

echo "==> [5/5] 健康检查与服务状态核验..."
ssh -o BatchMode=yes "${SSH_HOST}" "
  set -euo pipefail
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS '${HEALTH_URL_LOCAL}' >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  sudo -n systemctl is-active hyems.service
  curl -fsS '${HEALTH_URL_LOCAL}'
  echo ''
"

if command -v curl >/dev/null 2>&1; then
  echo "==> 公网入口核验 (${HEALTH_URL_PUBLIC}):"
  curl -fsS --max-time 15 "${HEALTH_URL_PUBLIC}" && echo ""
fi

echo "==> 发布完成: https://hyems.synv.fun (备份文件: ${REMOTE_BACKUP}/ems-${TS}.db)"
