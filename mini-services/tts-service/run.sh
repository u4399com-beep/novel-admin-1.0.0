#!/usr/bin/env bash
# tts-service 启动（R203）：AI 朗读侧车，端口 3033 固定。
# bundle 优先——dist/tts-service.js 单文件自包含（bun build --target=bun 产物，
# z-ai-web-dev-sdk 全部内联），免疫沙箱磁盘高压清杀 node_modules（translate-service
# R169 同款对策）。bundle 缺失时回退源码模式（自动补装依赖）。
# 崩溃自动重启（2s 间隔）。flock 单实例闸（仿 stealth R110 / translate R137）。
# 重建 bundle：cd mini-services/tts-service && bun install && \
#   bun build index.ts --target=bun --outfile dist/tts-service.js && rm -rf node_modules
set -u
cd "$(dirname "$0")"

exec 9>/tmp/tts-service.lock
if ! flock -w 20 9; then
  echo "[tts-service] 已有实例在运行（flock 持有），退出" >&2
  exit 0
fi

# bun 运行时定位（PATH 无 bun 时尝试常见位置）
if command -v bun >/dev/null 2>&1; then
  BUN=bun
elif [ -x "$HOME/.bun/bin/bun" ]; then
  BUN="$HOME/.bun/bin/bun"
else
  echo "[tts-service] bun 不可用，无法启动" >&2
  exit 1
fi

# bundle 优先，源码回退（回退前自动补装依赖）
if [ -f "dist/tts-service.js" ]; then
  RUNNER=("$BUN" "dist/tts-service.js")
else
  [ -d node_modules ] || "$BUN" install >/dev/null 2>&1 || true
  RUNNER=("$BUN" "run" "index.ts")
fi

while true; do
  "${RUNNER[@]}"
  code=$?
  echo "[tts-service] exited code=$code, restart in 2s" >&2
  sleep 2
done
