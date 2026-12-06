#!/usr/bin/env bash
# run-guarded.sh —— backend-go mini-service 守卫启动（防双实例）。
#
# R201 前后端分离拓扑：3100 = backend-go（API+SSR 兜底+runner）；3000 = Next.js 前端。
# 3100 实例可能由
#   a) 根 `bun run dev`（scripts/dev-go.sh，沙箱 dev.sh 链路）或
#   b) 本守卫（mini-services-start 链路）拉起，二者只能活一个。
# 本脚本探测 3100 健康端点：已是 backend-go → 退出 0（防双 runner 双写任务）；
# 3100 无人监听或非本服务 → 以默认 3100 启动。生产部署（systemd）直接用 run.sh。
set -u
cd "$(dirname "$0")"

health=$(curl -s --max-time 2 http://127.0.0.1:3100/api/health 2>/dev/null || true)
if printf '%s' "$health" | grep -q '"service":"backend-go"'; then
  echo "[backend-go] :3100 已有实例（dev 链路），守卫退出防双实例"
  exit 0
fi

export BACKEND_PORT="${BACKEND_PORT:-3100}"
# R185（移交① run-guarded 防御）：db/ 目录缺失=SQLite error14 启动崩——守卫层先补
# （R104 教训：沙箱重置后 db/ 随 gitignore 丢失；run.sh 亦有 mkdir，此处双保险）
mkdir -p "$(cd ../.. && pwd)/db" 2>/dev/null || mkdir -p ./db
exec bash run.sh
