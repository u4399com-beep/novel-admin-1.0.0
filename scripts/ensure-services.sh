#!/usr/bin/env bash
# 确保双服务在跑（沙箱周期清理后台进程的对策：每个工作调用开头先跑本脚本）
# 用法：bash scripts/ensure-services.sh && <你的命令>
# R185（移交① 根治）：
#   --restart       二段式重启模式——先 pkill 全部 run.sh 循环+服务进程（陈旧/僵死实例
#                   不再「只拉起不重启」卡死），再走标准拉起链；flock 防重叠仍生效。
#   ENSURE_RESTART=1  允许对「循环存活>60s 但探活持续失败」的陈旧实例自动判死重启
#                   （libre 分支已实装；backend/scraper/stealth/translate 的 run.sh
#                   自带 2s 崩溃重启环，进程死由本脚本拉起，僵死由 watchdog 处置）。
case "${1:-}" in
  --restart)
    export ENSURE_RESTART=1
    echo "[ensure] --restart：清杀既有实例后重建"
    pkill -f 'backend-go/run.sh' 2>/dev/null; pkill -f 'scraper-go/run.sh' 2>/dev/null
    pkill -f 'stealth-service/run.sh' 2>/dev/null; pkill -f 'translate-service/run.sh' 2>/dev/null
    pkill -f 'tts-service/run.sh' 2>/dev/null
    pkill -f 'libretranslate/run.sh' 2>/dev/null; sleep 1
    pkill -x backend-go 2>/dev/null; pkill -x scraper-go 2>/dev/null
    pkill -f 'bun dist/translate-service.js' 2>/dev/null; pkill -f 'bun run index.ts' 2>/dev/null
    pkill -f 'bun dist/tts-service.js' 2>/dev/null
    pkill -f 'venv/bin/python3 server.py' 2>/dev/null
    pkill -f 'libretranslate' 2>/dev/null; sleep 1
    ;;
esac
ROOT=/home/z/my-project
OK=1
mkdir -p "$ROOT/db"  # R104: SQLite 打开失败 error14 的根因（沙箱重置后 db/ 目录随 gitignore 丢失）
curl -s --max-time 2 http://127.0.0.1:3000/api/health | rg -q '"ok":true' || OK=0
curl -s --max-time 2 http://127.0.0.1:3030/api/health | rg -q '"ok":true' || OK=0
# stealth（R109：三层架构侧车 :3031，iv8 + CloakBrowser；不可用时引擎自动跳过，不阻塞主链路）
# 注意：stealth 是可选组件，不计入 OK 早退条件，但每次都尽力拉起
# R110：健康探测失败≠没在跑（负载下 /health 会超时）——先看进程存活性，真没了才拉起，
# 防止高负载期每次调用都叠加一个 run.sh 实例（会互相抢 3031 端口崩溃循环）
if ! curl -s --max-time 2 http://127.0.0.1:3031/health | rg -q '"ok":true'; then
  if ! pgrep -f 'stealth-service/run.sh' >/dev/null 2>&1; then
    (cd "$ROOT/mini-services/stealth-service" && nohup ./run.sh >>/tmp/stealth.log 2>&1 &)
  fi
fi
# translate（R137：阅读页翻译侧车 :3032，OpenCC 繁体 + LLM 英文；可选组件不进 OK 早退，
# 拉起模式与 stealth 同构：进程存活判断防 flock 竞争，缺失依赖时 run.sh 日志明示）
if [ -f "$ROOT/mini-services/translate-service/index.ts" ] \
   && [ -f "$ROOT/mini-services/translate-service/node_modules/opencc-js/package.json" ]; then
  if ! curl -s --max-time 2 http://127.0.0.1:3032/api/health | rg -q '"ok":true'; then
    if ! pgrep -f 'translate-service/run.sh' >/dev/null 2>&1; then
      (cd "$ROOT/mini-services/translate-service" && nohup ./run.sh >>/tmp/translate-service.log 2>&1 &)
    fi
  fi
fi
# tts（R203：AI 朗读侧车 :3033，7 音色 TTS + 磁盘缓存；可选组件不进 OK 早退，
# 拉起模式与 translate 同构：bundle 在场才拉，探活 /health，进程存活判断防 flock 竞争）
if [ -f "$ROOT/mini-services/tts-service/dist/tts-service.js" ]; then
  if ! curl -s --max-time 2 http://127.0.0.1:3033/health | rg -q '"ok":true'; then
    if ! pgrep -f 'tts-service/run.sh' >/dev/null 2>&1; then
      (cd "$ROOT/mini-services/tts-service" && nohup ./run.sh >>/tmp/tts-service.log 2>&1 &)
    fi
  fi
fi
# libretranslate（R168：LibreTranslate 引擎 :5000，en/ja/ko 主引擎；可选组件不进 OK
# 早退，拉起模式与 stealth/translate 同构。libretranslate 未安装时 run.sh 日志明示，
# translate-service 探针熔断自动跳过 libre——不阻塞主链路）
# R185：检测面扩容——mini-services/libretranslate/venv（R173 在库 venv 布局）优先，
# $HOME/.venv 与系统 PATH 兜底；--restart 模式见文末。
LT_BIN="$ROOT/mini-services/libretranslate/venv/bin/libretranslate"
if [ ! -x "$LT_BIN" ] && [ -x "$HOME/.venv/bin/libretranslate" ]; then LT_BIN="$HOME/.venv/bin/libretranslate"; fi
if [ -x "$LT_BIN" ] || command -v libretranslate >/dev/null 2>&1; then
  if ! curl -s --max-time 4 http://127.0.0.1:5000/languages >/dev/null 2>&1; then
    if ! pgrep -f 'libretranslate/run.sh' >/dev/null 2>&1; then
      (cd "$ROOT/mini-services/libretranslate" && nohup ./run.sh >>/tmp/libretranslate.log 2>&1 &)
    else
      # R185 陈旧根治（移交①）：run.sh 循环在但 :5000 探活持续失败=陈旧/僵死实例
      # （四模型装载窗口 ≤25s 除外：仅在循环存活 >60s 仍探活失败时才判死重启）。
      lt_loop_start=$(ps -o lstart= -p "$(pgrep -f 'libretranslate/run.sh' | head -1)" 2>/dev/null)
      if [ -n "$lt_loop_start" ]; then
        lt_age=$(( $(date +%s) - $(date -d "$lt_loop_start" +%s 2>/dev/null || echo $(date +%s)) ))
        if [ "$lt_age" -gt 60 ] && [ "${ENSURE_RESTART:-0}" = "1" ]; then
          pkill -f 'libretranslate/run.sh' 2>/dev/null; sleep 1
          pkill -f 'libretranslate' 2>/dev/null; sleep 1
          (cd "$ROOT/mini-services/libretranslate" && nohup ./run.sh >>/tmp/libretranslate.log 2>&1 &)
        fi
      fi
    fi
  fi
fi
# ============ R55 深度自愈层（三层健康模型，R53/R54 三轮人肉踩坑固化） ============
# L1 服务层=上方 curl 探活；L2 文件层=venv/binary/模型存在性（幽灵幸存态：服务 200 但
# 文件被清，重启即死）；L3 进程层=PY 固化检测（R128 三度复演：环壳固化系统 python，
# venv 重建后不自动切换，health 三 false 即固化信号）；L4 语对层=/languages 四语对形态
# （LOAD_ONLY 固化：进程启动时装载何语对即固化，不崩不重算）。
# 健康态零开销（文件测试+1 curl 毫秒级）；重活（venv/模型/下载重建）异步触发 restore
# 脚本+防重入闸（30min），不阻塞本脚本；被杀风险由巡检 8h 节奏兜底收敛。
LT_ST_FLAG=/tmp/deep-restore-lt.flag
ST_ST_FLAG=/tmp/deep-restore-st.flag
restorable() { # restorable <flagfile> [gate_s=1800]：防重入闸（R56：L4 传 300 短闸）
  local gate="${2:-1800}"
  [ -f "$1" ] && [ $(( $(date +%s) - $(stat -c %Y "$1" 2>/dev/null || echo 0) )) -lt "$gate" ] && return 1
  touch "$1" 2>/dev/null; return 0
}

# --- L2a: LT 文件层（venv bin + argos 四模型）灭 → 异步 lt-restore ---
LT_BIN="$ROOT/mini-services/libretranslate/venv/bin/libretranslate"
LT_MODELS="$HOME/.local/share/argos-translate/packages"
lt_missing=0
[ -x "$LT_BIN" ] || lt_missing=1
lt_pair_missing() { # R57：pair 级 glob 检测，版本号漂移免疫（R55 坑：1_9 版装后目录=全名形态
  # translate-xx_yy-1_9，1_1 版=短码形态 xx_yy——硬编码版本号会随模型升级误报）
  local p="$1"
  [ -d "$LT_MODELS/$p" ] && return 1
  ls -d "$LT_MODELS/translate-$p"-* >/dev/null 2>&1 && return 1
  return 0
}
for p in zh_en en_zh en_ja en_ko; do
  lt_pair_missing "$p" && lt_missing=1
done
if [ "$lt_missing" = "1" ] && restorable "$LT_ST_FLAG"; then
  echo "[ensure-deep] LT 文件层缺失（venv/模型）→ 异步 lt-restore-r48"
  (setsid nohup bash "$ROOT/scripts/lt-restore-r48.sh" >/tmp/lt-restore-auto.log 2>&1 &)
fi

# --- L2b: stealth 文件层（venv + cloak chrome）灭 → 异步 stealth-restore ---
ST_BIN="$ROOT/mini-services/stealth-service/venv/bin/python3"
ST_CHROME="$HOME/.cloakbrowser/chromium-146.0.7680.177.5/chrome"
if [ ! -x "$ST_BIN" ] || [ ! -x "$ST_CHROME" ]; then
  if restorable "$ST_ST_FLAG"; then
    echo "[ensure-deep] stealth 文件层缺失（venv/binary）→ 异步 stealth-restore-r54"
    (setsid nohup bash "$ROOT/scripts/stealth-restore-r54.sh" >/tmp/stealth-restore-auto.log 2>&1 &)
  fi
fi

# --- L3: stealth PY 固化检测（仅 venv/binary 幸存时；幽灵固化态换血） ---
if [ -x "$ST_BIN" ] && [ -x "$ST_CHROME" ]; then
  sp=$(pgrep -f 'server\.py' | head -1)
  if [ -n "$sp" ]; then
    scline=$(tr '\0' ' ' < "/proc/$sp/cmdline" 2>/dev/null || echo "")
    case "$scline" in
      *venv/bin/python3*) : ;;  # 正规实例，不动
      *)
        if restorable "$ST_ST_FLAG"; then
          echo "[ensure-deep] stealth PY 固化（pid $sp cmdline=[$scline]）→ 整组杀+正规拉起"
          pkill -f "stealth-service/run\.sh" 2>/dev/null
          # R128：cmdline 相对路径匹配不可靠（"./run.sh" 无前缀），cwd 精确锁定环壳
          for pid in $(pgrep -f 'run\.sh' 2>/dev/null); do
            [ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" = "$ROOT/mini-services/stealth-service" ] && kill "$pid" 2>/dev/null
          done
          pkill -f 'server\.py' 2>/dev/null; sleep 2
          (cd "$ROOT/mini-services/stealth-service" && nohup bash run.sh >>/tmp/stealth.log 2>&1 &)
        fi ;;
    esac
  fi
fi

# --- L4: LT 语对验证（venv 幸存且 :5000 已响应时检查四语对形态） ---
# 仅对「已在响应但语对缺」处置（=LOAD_ONLY 固化，pkill 触发重算）；无响应交给拉起逻辑
# 与模型装载窗口（15-25s），防止冷启动误杀成无限循环。
if [ -x "$LT_BIN" ]; then
  llangs=$(curl -s --max-time 6 http://127.0.0.1:5000/languages 2>/dev/null | tr -d ' ' || echo "")
  if [ -n "$llangs" ]; then
    for code in '"code":"en"' '"code":"zh-Hans"' '"code":"ja"' '"code":"ko"'; do
      case "$llangs" in
        *"$code"*) : ;;
        *)
          # R56/R57：独立 5min 短闸（不复用 LT 30min 闸——lt-restore 触发过的 30min 内会压制
          # 语对修复，R55 实战首验暴露；pkill 重算是秒级无损动作重启环自愈，5min 足够防高频）
          if restorable "${LT_ST_FLAG}.l4" 300; then
            echo "[ensure-deep] LT 语对固化缺失（$code）→ pkill 触发重启环重算"
            pkill -f 'venv/bin/libretranslate' 2>/dev/null; sleep 1
            pkill -f 'libretranslate' 2>/dev/null
          fi
          break ;;
      esac
    done
  fi
fi

[ "$OK" = "1" ] && exit 0
# backend
if ! curl -s --max-time 2 http://127.0.0.1:3000/api/health | rg -q '"ok":true'; then
  # R151: run.sh 循环重启包装拉起（与 stealth 同架构）——沙箱会话清理会周期性杀死
  # 后台单进程（实证 60-90s），父循环立即重生；flock 单实例闸防重叠
  (cd "$ROOT/mini-services/backend-go" && nohup ./run.sh >>/tmp/backend-go.log 2>&1 &)
fi
# scraper
if ! curl -s --max-time 2 http://127.0.0.1:3030/api/health | rg -q '"ok":true'; then
  # R151: 同 backend，走 run.sh（内含 engine.env source + flock + 循环重启）
  (cd "$ROOT/mini-services/scraper-go" && nohup ./run.sh >>/tmp/scraper-go.log 2>&1 &)
fi
# 等待就绪（最多 15s）
for i in $(seq 1 15); do
  B=0; S=0
  curl -s --max-time 2 http://127.0.0.1:3000/api/health | rg -q '"ok":true' && B=1
  curl -s --max-time 2 http://127.0.0.1:3030/api/health | rg -q '"ok":true' && S=1
  [ "$B" = "1" ] && [ "$S" = "1" ] && { echo "services ready"; exit 0; }
  sleep 1
done
echo "services NOT ready"; exit 1
