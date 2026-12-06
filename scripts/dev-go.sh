#!/bin/bash
# dev-go.sh —— backend-go 自愈守护循环（R201 前后端分离拓扑）。
#
# R201 前后端分离：Next.js（:3000，管理系统 SPA + rewrites 代理 /api/*）成为
# 对外前端层；backend-go 迁至 :3100（BACKEND_PORT 原生支持，main.go 迁移期兼容
# 语义），职责不变（业务 API + 访客站 SSR 兜底 + 采集 runner，BACKEND_MODE=all）。
# 采集引擎 scraper-go（:3030）由 ensure-services.sh 兜底 + backend-go 内置互监护。
#
# 本脚本仅守护 backend-go；Next dev 由 dev-fe.sh 主循环守护。经 `bun run dev`
# 链路（dev-fe.sh 后台子进程）进入 → 长寿稳定（交互会话直派生进程会被沙箱
# 收割器清理，见 devwatch 时代实证）。
set -u
cd "$(dirname "$0")/../mini-services/backend-go"

export BACKEND_PORT="${BACKEND_PORT:-3100}"
export BACKEND_MODE="${BACKEND_MODE:-all}"

# 已有健康实例则退出（防双实例双 runner：mini-services-start 与本脚本只能活一个）
health=$(curl -s --max-time 2 "http://127.0.0.1:${BACKEND_PORT}/api/health" 2>/dev/null || true)
if printf '%s' "$health" | grep -q '"service":"backend-go"'; then
  echo "[dev-go] :${BACKEND_PORT} 已有 backend-go 实例，退出防双实例"
  exit 0
fi

touch /tmp/scrape-runner-heartbeat 2>/dev/null
while true; do
  bash run.sh
  code=$?
  echo "[$(date '+%H:%M:%S')] backend-go exited (code=$code), restarting in 2s" >> /tmp/dev-supervisor.log
  sleep 2
done
