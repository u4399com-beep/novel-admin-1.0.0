#!/usr/bin/env python3
"""R61 101kks 出口普查：用户实证「本机浏览器可访问 https://101kks.com/」→ 521 为
我方出口→CF POP→源站路径性故障，非源站宕机。本脚本多路免费代理源拉候选，
并发实测对 101kks 的 HTTP 状态（200 且含真实内容=通道成立），按区域/时延沉淀可用出口。
用法：python3 scripts/probe-101kks-r61.py
"""
import concurrent.futures
import json
import re
import subprocess
import sys

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
TARGET = "https://101kks.com/novels/class/0_1.html"
GEN204 = "http://www.gstatic.com/generate_204"

SOURCES = [
    "https://api.proxyscrape.com/v2/?request=getproxies&protocol=http&timeout=8000&country=all&ssl=yes",
    "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
    "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
    "https://api.openproxylist.xyz/http.txt",
    "https://proxylist.geonode.com/api/proxy-list?protocols=http%2Chttps&limit=100&page=1&sort_by=responseTime&sort_type=asc",
]


def fetch_candidates():
    out = set()
    for src in SOURCES:
        try:
            p = subprocess.run(["curl", "-s", "-m", "15", src], capture_output=True, timeout=20)
            text = p.stdout.decode("utf8", "ignore")
            if "geonode" in src:
                d = json.loads(text).get("data", [])
                for it in d:
                    ip, port = it.get("ip"), it.get("port")
                    protos = it.get("protocols", [])
                    if ip and port and ("http" in protos or "https" in protos):
                        out.add(f"http://{ip}:{port}")
            else:
                for line in text.splitlines():
                    line = line.strip()
                    if re.match(r"^\d+\.\d+\.\d+\.\d+:\d+$", line):
                        out.add(f"http://{line}")
        except Exception:
            pass
    return sorted(out)


def probe(px):
    """返回 (proxy, phase, code, note)：phase1=204 连通性，phase2=对目标站实抓。"""
    # phase 1: 204 连通
    try:
        p = subprocess.run(["curl", "-s", "-m", "8", "-x", px, "-o", "/dev/null",
                            "-w", "%{http_code}", GEN204], capture_output=True, timeout=12)
        if p.stdout.decode().strip() != "204":
            return (px, "p1", 0, "no-204")
    except Exception:
        return (px, "p1", 0, "conn-fail")
    # phase 2: 目标站
    try:
        p = subprocess.run(
            ["curl", "-s", "-m", "15", "-x", px, "--compressed",
             "-A", UA, "-o", "/dev/null",
             "-w", "%{http_code}|%{size_download}", TARGET],
            capture_output=True, timeout=20)
        code, _, size = p.stdout.decode().strip().partition("|")
        return (px, "p2", int(code or 0), int(size or 0))
    except Exception:
        return (px, "p2", 0, "conn-fail")


def main():
    cands = fetch_candidates()
    print(f"[r61] 候选代理 {len(cands)} 个（5 源合并去重）", flush=True)
    # 预筛：并发 24，先 phase1 后 phase2（本脚本简化为直接 probe，内部串行两阶段）
    results = []
    with concurrent.futures.ThreadPoolExecutor(24) as ex:
        for r in ex.map(probe, cands[:600]):
            results.append(r)
    ok200 = [r for r in results if r[1] == "p2" and r[2] == 200 and r[3] > 10000]
    waf = [r for r in results if r[1] == "p2" and r[2] in (403, 503, 521, 520, 522, 530)]
    print(f"[r61] p2 实测 200（>10KB 真实内容）: {len(ok200)}")
    for r in ok200[:10]:
        print("   ", r)
    print(f"[r61] p2 WAF 状态码（403/52x=出口可达但被 CF 拦）: {len(waf)}")
    if ok200:
        with open("/tmp/r61_kks_good_exits.json", "w") as f:
            json.dump([r[0] for r in ok200], f)
        print("[r61] 可用出口已存 /tmp/r61_kks_good_exits.json")


if __name__ == "__main__":
    main()
