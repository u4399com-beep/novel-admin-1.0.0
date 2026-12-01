#!/usr/bin/env bash
# git 远程同步恢复（R52-R56 配方固化，十度重置实战验证）。
# 场景：沙箱重置后 git HEAD 回退 R150、工作树物理删除、origin/main 陈旧引用。
# 流程：ls-remote 轻量探活 → fetch --depth=1 浅抓（R50 破局配方）→ soft 对齐 →
#       整树 checkout（R52 新刀：工作树 1380 文件物理删除恢复）。
# 用法：bash scripts/git-sync.sh
# 幂等：已同步秒退；fetch 三连败退出码 1（通道劣化窗口，稍后重试）。
set -u
cd /home/z/my-project || exit 1
LOCAL=$(git rev-parse HEAD 2>/dev/null | cut -c1-7)
echo "[git-sync] local HEAD=${LOCAL:-无}"
REMOTE=$(timeout 30 git ls-remote origin main 2>/dev/null | awk '{print $1}')
if [ -z "$REMOTE" ]; then
  echo "[git-sync] ls-remote 失败（通道劣化，稍后重试）"; exit 1
fi
echo "[git-sync] remote main=${REMOTE:0:7}"
if [ "$LOCAL" = "${REMOTE:0:7}" ]; then
  echo "[git-sync] 已与远程同步，无需恢复"
  exit 0
fi
ok=0
for i in 1 2 3; do
  timeout 110 git fetch --depth=1 origin "$REMOTE" >/dev/null 2>&1 && ok=1 && break
  echo "[git-sync] fetch 重试 $i"
  sleep 5
done
if [ "$ok" = 0 ]; then echo "[git-sync] fetch 三连败（退出，不落陈旧引用）"; exit 1; fi
git cat-file -t "$REMOTE" >/dev/null 2>&1 || { echo "[git-sync] 对象未落库（fetch 假成功）"; exit 1; }
git reset --soft "$REMOTE" || exit 1
git checkout "$REMOTE" -- .
DIRTY=$(git status --short | grep -cv '^??' || true)
echo "[git-sync] aligned to ${REMOTE:0:7}（非??残留 $DIRTY）"
