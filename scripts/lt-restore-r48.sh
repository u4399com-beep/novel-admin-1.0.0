#!/usr/bin/env bash
# 第 48 次重置 LibreTranslate 全量恢复（R192 SOP 配方）
set -x
cd /home/z/my-project/mini-services/libretranslate

# 1) venv 重建（空壳覆盖）
rm -rf venv
python3 -m venv venv || exit 1

# 2) 四件套安装（阿里镜像 + R192 pin 集）
PIP="venv/bin/pip"
$PIP install -i https://mirrors.aliyun.com/pypi/simple/ libretranslate==1.9.6 || exit 1
$PIP install -i https://mirrors.aliyun.com/pypi/simple/ \
  flask==2.2.5 werkzeug==2.3.8 itsdangerous==2.1.2 flask-babel==3.1.0 || exit 1

echo "=== VENV DONE ==="

# 3) 四模型幂等安装（install-models.sh 自带 UA 头/append 断点/索引收缩/minisbd 自愈）
bash install-models.sh
echo "=== MODELS DONE rc=$? ==="

# 4) 模型就位后拉起 :5000（后台模型先于服务装载规避 LOAD_ONLY 锁死坑）
if [ ! -f /tmp/libretranslate.pid ] || ! kill -0 $(cat /tmp/libretranslate.pid) 2>/dev/null; then
  (nohup bash run.sh >>/tmp/libretranslate.log 2>&1 &)
fi
echo "=== LT RESTORE COMPLETE ==="
