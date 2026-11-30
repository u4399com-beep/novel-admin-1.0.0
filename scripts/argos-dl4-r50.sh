#!/usr/bin/env bash
# R180 范式复用：argos 大模型 4 路 Range 并行分块下载（巡检轮网络劣化窗口用）
# 收齐后 mv 到 install-models.sh 的串行下载路径，python 循环 getsize>=total 即接管安装。
set -u
UA="curl/8.5.0"
URL_BASE="https://argos-net.com/v1"
dl4() {  # dl4 <url> <total> <out>
  local url="$1" total="$2" out="$3"
  local chunk=$(( total / 4 ))
  local pids=()
  for i in 0 1 2 3; do
    local start=$(( chunk * i ))
    local end=$(( i == 3 ? total - 1 : chunk * (i + 1) - 1 ))
    local part="${out}.part$i"
    local psize
    psize=$(stat -c%s "$part" 2>/dev/null || echo 0)
    local want=$(( end - start + 1 ))
    if [ "$psize" -ge "$want" ]; then echo "[p$i] done ($psize)"; continue; fi
    (
      while true; do
        sz=$(stat -c%s "$part" 2>/dev/null || echo 0)
        [ "$sz" -ge "$want" ] && break
        curl -sL --max-time 300 -r $(( start + sz ))-${end} -A "$UA" -o - "$url" >> "$part" 2>/dev/null || sleep 3
      done
    ) &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p" 2>/dev/null; done
  cat "${out}.part0" "${out}.part1" "${out}.part2" "${out}.part3" > "$out"
  local final
  final=$(stat -c%s "$out" 2>/dev/null || echo 0)
  echo "[dl4] $out final=$final total=$total"
  [ "$final" -eq "$total" ] && rm -f "${out}".part*
}

dl4 "$URL_BASE/translate-zh_en-1_9.argosmodel" 74481402 /tmp/argosmodel-zh_en.argosmodel &
P0=$!
dl4 "$URL_BASE/translate-en_zh-1_9.argosmodel" 70743021 /tmp/argosmodel-en_zh.argosmodel &
P1=$!
dl4 "$URL_BASE/translate-en_ja-1_1.argosmodel" 120470284 /tmp/argosmodel-en_ja.argosmodel &
P2=$!
dl4 "$URL_BASE/translate-en_ko-1_1.argosmodel" 120789009 /tmp/argosmodel-en_ko.argosmodel &
P3=$!
wait $P0 $P1 $P2 $P3 2>/dev/null
echo "=== DL4 COMPLETE ==="
