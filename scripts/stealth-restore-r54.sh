#!/usr/bin/env bash
# stealth-service 三件套全量恢复（R54 固化，与 lt-restore-r48.sh 对称）。
# 覆盖 R53/R54 两轮人肉踩坑的自动化：
#   ①venv 三包重建（cloakbrowser<0.7 / iv8 / playwright 1.53 pin）
#   ②cloak chromium-146 216MB 下载——前台短周期循环（R53 坑：后台长跑进程会被中段
#     杀死两次实证，改为脚本内自续传循环，即使本脚本被杀，part 进度落盘下轮续传）
#   ③tar 平铺坑归位重排（解压物必须位于 chromium-146.0.7680.177.5/ 子目录）
#   ④R128 PY 固化检测：整组杀（run.sh 壳+server.py）后正规拉起——环壳在 venv 缺失期
#     启动会固化系统 python，venv 重建后不会自动切换（三度复演，health 三 false 即固化信号）
# 幂等：venv 幸存跳过装包；tar.gz 幸存跳过下载（快速恢复缓存）；binary 在位跳过解压。
set -u
ROOT=/home/z/my-project
SV="$ROOT/mini-services/stealth-service"
CLOAK_DIR="$HOME/.cloakbrowser"
CHROME_SUB="chromium-146.0.7680.177.5"
TARBALL="$CLOAK_DIR/cloakbrowser-linux-x64.tar.gz"
URL="https://ghfast.top/https://github.com/CloakHQ/cloakbrowser/releases/download/chromium-v146.0.7680.177.5/cloakbrowser-linux-x64.tar.gz"
MIN_SIZE=216000000

echo "=== [1/5] stealth venv 三包 ==="
cd "$SV"
if ./venv/bin/python3 -c "import cloakbrowser, iv8, playwright" 2>/dev/null; then
  echo "[stealth-restore] venv 幸存，跳过装包"
else
  rm -rf venv
  python3 -m venv venv || { echo "venv 创建失败"; exit 1; }
  ./venv/bin/pip install -q -i https://mirrors.aliyun.com/pypi/simple/ --timeout 30 -r requirements.txt \
    || { echo "pip 装包失败"; exit 1; }
  ./venv/bin/python3 -c "import cloakbrowser, iv8, playwright" || { echo "三包导入失败"; exit 1; }
  echo "[stealth-restore] venv 三包 OK"
fi

echo "=== [2/5] cloak chromium 下载（断点续传自循环） ==="
mkdir -p "$CLOAK_DIR"
sz=$(stat -c%s "$TARBALL" 2>/dev/null || echo 0)
if [ "$sz" -ge "$MIN_SIZE" ]; then
  echo "[stealth-restore] tar.gz 幸存（$sz B），跳过下载"
else
  i=0
  while [ "$(stat -c%s "$TARBALL" 2>/dev/null || echo 0)" -lt "$MIN_SIZE" ]; do
    i=$((i + 1))
    [ "$i" -gt 60 ] && { echo "下载 60 轮未达，放弃（下轮巡检续传）"; exit 2; }
    echo "[stealth-restore] round$i from $(stat -c%s "$TARBALL" 2>/dev/null || echo 0)"
    curl -fsSL -C - -o "$TARBALL" "$URL" --max-time 140 || sleep 2
  done
fi

echo "=== [3/5] 解压+归位重排 ==="
if [ -x "$CLOAK_DIR/$CHROME_SUB/chrome" ]; then
  echo "[stealth-restore] chrome binary 在位，跳过解压"
else
  (cd "$CLOAK_DIR" && tar -xzf cloakbrowser-linux-x64.tar.gz) || { echo "解压失败"; exit 1; }
  # tar 平铺坑：解压物落在 $CLOAK_DIR 根 → 归位到 $CHROME_SUB/
  mkdir -p "$CLOAK_DIR/$CHROME_SUB"
  for f in chrome chrome_100_percent.pak chrome_200_percent.pak chrome_crashpad_handler \
           chromedriver headless_command_resources.pak icudtl.dat libEGL.so libGLESv2.so \
           libvk_swiftshader.so libvulkan.so.1 locales resources.pak snapshot_blob.bin \
           v8_context_snapshot.bin vk_swiftshader_icd.json; do
    [ -e "$CLOAK_DIR/$f" ] && mv "$CLOAK_DIR/$f" "$CLOAK_DIR/$CHROME_SUB/"
  done
  [ -x "$CLOAK_DIR/$CHROME_SUB/chrome" ] || { echo "归位后 chrome 缺失"; exit 1; }
fi

echo "=== [4/5] cloakbrowser 识别验证 ==="
if ./venv/bin/python3 -c "
import cloakbrowser as cb, sys
bi = cb.binary_info()
sys.exit(0 if bi.get('installed') else 1)" 2>/dev/null; then
  echo "[stealth-restore] binary_info installed=True"
else
  echo "[stealth-restore] binary_info 未识别（文件层与探测层不一致，人工排查）"; exit 1
fi

echo "=== [5/5] PY 固化检测+整组换血 ==="
# 固化信号：server.py 进程存在但 cmdline 不含 venv/bin（R128 形态），或 health 三 false
CUR_PID=$(pgrep -f 'server\.py' | head -1)
CURLINE=$(tr '\0' ' ' < "/proc/$CUR_PID/cmdline" 2>/dev/null || echo "")
if [ -n "$CUR_PID" ] && echo "$CURLINE" | grep -q 'venv/bin/python3'; then
  echo "[stealth-restore] 正规实例已跑（pid $CUR_PID），无需换血"
else
  echo "[stealth-restore] 固化/裸启实例（pid ${CUR_PID:-无} cmdline=[$CURLINE]）→ 整组杀"
  # 整组：run.sh 壳 + server.py 全杀（环壳固化 PY，不杀壳则重启环继续拉裸启）
  pkill -f "stealth-service/run\.sh" 2>/dev/null
  for pid in $(pgrep -f 'run\.sh' 2>/dev/null); do
    cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null)
    [ "$cwd" = "$SV" ] && kill "$pid" 2>/dev/null  # R128：cmdline 相对路径匹配不可靠，cwd 精确锁定
  done
  pkill -f 'server\.py' 2>/dev/null; sleep 2
  (cd "$SV" && nohup bash run.sh >>/tmp/stealth-restore.log 2>&1 &)
fi

for i in $(seq 1 15); do
  sleep 2
  h=$(curl -s --max-time 5 http://127.0.0.1:3031/health 2>/dev/null || echo "")
  case "$h" in
    *'"cloakBinary": true'*) echo "=== STEALTH RESTORE COMPLETE（三绿） ==="; exit 0 ;;
  esac
done
echo "=== 拉起后 30s 仍未三绿（检查 /tmp/stealth-restore.log） ==="; exit 1
