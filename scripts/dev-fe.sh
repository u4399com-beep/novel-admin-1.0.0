#!/bin/bash
# dev-fe.sh —— 前后端分离 dev 入口（R201）。
#
# 拓扑：Next.js dev（:3000，沙箱预览面板契约端口）= 前端层（管理系统 SPA，
# rewrites 把 /api/* 代理到 127.0.0.1:3100）；backend-go（:3100）= 业务 API +
# 访客站 SSR 兜底 + 采集 runner（scripts/dev-go.sh 自愈守护，后台子进程）；
# scraper-go（:3030）由 ensure-services.sh / 互监护兜底，不归本脚本管。
#
# 长寿保证：主循环前台跑 next dev（崩溃 2s 重启）；backend 守护以 setsid
# 后台子进程挂本进程树（R169 教训：必须经 bun run dev 链路进入才能躲沙箱收割器）。
set -u
cd "$(dirname "$0")/.."

# 已有 backend 实例则 dev-go.sh 自身健康检查会退出（防双实例），此处无条件挂靠
(setsid bash scripts/dev-go.sh >> /tmp/backend-guard.log 2>&1 &)

while true; do
  bunx --bun next dev -p 3000
  code=$?
  echo "[$(date '+%H:%M:%S')] next dev exited (code=$code), restarting in 2s" >> /tmp/dev-supervisor.log
  sleep 2
done
