#!/usr/bin/env bash
# VPS 上以 root 跑 (botark-upgrade.path 触发): 把 BotArk 升到 hxoad 那边 (loli, 无 sudo / docker) 请求的发布 tag
# 请求: 一行 vX.Y.Z 写进 ~<用户>/.botark-upgrade/request (路径由 install.sh 写进服务的 BOTARK_UPGRADE_REQ); 结果与日志: /var/log/botark-upgrade.log (所有人可读)
set -euo pipefail
REQ=${BOTARK_UPGRADE_REQ:-/home/loli/.botark-upgrade/request}
APP=${BOTARK_DIR:-/opt/botark}
REPO=${BOTARK_REPO:-https://github.com/HengXin666/botark.git}
HEALTH=${BOTARK_HEALTH:-http://127.0.0.1:29178/api/v1/health}
BACKUP=${BOTARK_BACKUP_DIR:-/var/backups/botark}
LOG=${BOTARK_UPGRADE_LOG:-/var/log/botark-upgrade.log}
COMPOSE=(docker compose --env-file deploy/.env -f deploy/docker-compose.yml)

log() { echo "$(date -Is) $*" >>"$LOG"; }
trap 'log "失败: 第 $LINENO 行出错, 看上面的输出; 备份在 $BACKUP"' ERR
version() { curl -fsS -m 5 "$HEALTH" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }

# 请求文件在 loli 可写的目录里: 不跟符号链接, 内容只在完全匹配 tag 格式时才用和记
[ -f "$REQ" ] && [ ! -L "$REQ" ] || { rm -f "$REQ"; exit 0; }
tag=$(timeout 5 head -c 32 "$REQ" | tr -d '[:space:]' || true)
rm -f "$REQ"
touch "$LOG" && chmod 644 "$LOG"
if [[ ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then log "拒绝: 请求不是 vX.Y.Z"; exit 1; fi
if ! git ls-remote --exit-code "$REPO" "refs/tags/$tag" >/dev/null; then log "拒绝: $REPO 没有 $tag"; exit 1; fi

cd "$APP"
before=$(version || true)
if [ "$before" = "${tag#v}" ]; then log "跳过: 已经是 $before"; exit 0; fi
log "开始: 当前 ${before:-未知}, 目标 $tag"
ts=$(date +%Y%m%d%H%M%S)
mkdir -p "$BACKUP" && chmod 700 "$BACKUP"
cp -a deploy/.env "$BACKUP/env-$ts"
vol=$(docker inspect botark-web --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')
img=$(docker inspect botark-web --format '{{.Config.Image}}')
docker run --rm -u 0 --entrypoint tar -v "$vol":/data:ro -v "$BACKUP":/b "$img" --warning=no-file-changed -czf "/b/data-$ts.tgz" -C /data . || [ $? -eq 1 ]
docker tag "$img" "botark-web:before-$ts"
log "已备份: $BACKUP/env-$ts, $BACKUP/data-$ts.tgz (卷 $vol), 镜像 botark-web:before-$ts"

[ -d .git ] || git init -q
git remote get-url origin >/dev/null 2>&1 || git remote add origin "$REPO"
prev=$(git rev-parse -q --verify HEAD || true)
git fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag"
git checkout -q -f --detach "$tag"
"${COMPOSE[@]}" up -d --build >>"$LOG" 2>&1

for _ in $(seq 1 60); do
  now=$(version || true)
  if [ "$now" = "${tag#v}" ]; then log "完成: ${before:-未知} -> $now"; exit 0; fi
  sleep 5
done
log "失败: 5 分钟内健康检查不是 ${tag#v}, 换回旧镜像 botark-web:before-$ts"
[ -n "$prev" ] && git checkout -q -f "$prev"
docker tag "botark-web:before-$ts" "$img"
"${COMPOSE[@]}" up -d --no-build >>"$LOG" 2>&1
log "已回退, 现在 $(version || echo 未知)"
exit 1
