#!/usr/bin/env bash
# 灾难恢复总控（R52-R56 十一轮重置恢复知识压缩为单入口）。
# 场景：沙箱重置全灭——git 回退+scripts 清+LT/stealth 文件层灭+服务灭。
# 流程：①git-sync（脚本自举：先本文件，后远程找回全部脚本群）→ ②ensure v2 深度层
#       （文件层灭自动异步触发 lt-restore/stealth-restore 双重建）→ ③收敛等待
#       （监控异步重建，最长 30min）→ ④五端口终验报告。
# 用法：bash scripts/disaster-recover.sh
# 注意：restore 后台进程被沙箱中段杀死时（R53 坑），重跑本脚本续传收敛（幂等）。
set -u
ROOT=/home/z/my-project
cd "$ROOT"

echo "=== [1/4] git 同步恢复 ==="
bash scripts/git-sync.sh || echo "[dr] git-sync 失败（继续服务面恢复，脚本群可能缺失）"

echo "=== [2/4] ensure v2 深度自愈层 ==="
bash scripts/ensure-services.sh

echo "=== [3/4] 收敛等待（异步重建监控，最长 30min） ==="
FINAL=""
for i in $(seq 1 60); do
  sleep 30
  lt=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1:5000/languages 2>/dev/null)
  st=$(curl -s --max-time 6 http://127.0.0.1:3031/health 2>/dev/null | grep -c '"cloakBinary": true' || true)
  st=${st:-0}
  nr=$(pgrep -fc 'restore-r' 2>/dev/null || echo 0)
  echo "[dr] t+$((i * 30))s LT=$lt stealth3green=$st restore_running=${nr:-0}"
  if [ "${nr:-0}" = "0" ] && [ "$lt" = "200" ] && [ "$st" -ge 1 ]; then
    FINAL="converged"; break
  fi
done
if [ "$FINAL" != "converged" ]; then
  echo "[dr] 30min 未收敛（restore 进程或被杀——重跑本脚本续传）"
fi

echo "=== [4/4] 五端口终验 ==="
ALLOK=1
for p in "3000/api/health" "3030/api/health" "3031/health" "3032/api/health" "5000/languages"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$p")
  echo "  $p -> $code"
  [ "$code" != "200" ] && ALLOK=0
done
# LT 四语对终检（R56 LOAD_ONLY 时序坑终防线；缺码时 ensure v2 的 L4 短闸已在前面处置过）
PAIRS=$(curl -s --max-time 6 http://127.0.0.1:5000/languages 2>/dev/null | tr -d ' ' | grep -oE '"code":"[^"]*"' | sort | tr '\n' ' ')
echo "  LT 语对: $PAIRS"
DISK=$(df -h / | tail -1 | awk '{print $5}')
echo "  磁盘: $DISK"
[ "$ALLOK" = "1" ] && echo "=== DISASTER RECOVERY COMPLETE ===" || echo "=== 部分未绿（检查上方明细） ==="
