#!/usr/bin/env python3
"""R60 反爬升级普查：直连逐站实测（浏览器头 + gzip），检测状态码/挑战壳/体积/列表选择器命中。
用法：python3 scripts/probe-anticrawl-r60.py [ruleId...]
"""
import json, re, subprocess, sys, sqlite3

DB = "/home/z/my-project/db/custom.db"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")

CHALLENGE_MARKS = ["Just a moment", "cf_chl_", "challenge-platform", "验证码", "访问验证",
                   "人机验证", "btwaf", "GOEDGE", "滑动验证", "安全验证", "请开启JavaScript",
                   "enable javascript", "Cookies must be enabled", "访问太频繁", "请求过于频繁"]


def probe(rule_id, name, url, item_sel):
    cmd = ["curl", "-s", "-m", "20", "--compressed", "-L", "--max-redirs", "5",
           "-A", UA,
           "-H", "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
           "-H", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8",
           "-w", "\n@@META@@%{http_code}|%{size_download}|%{url_effective}|%{content_type}",
           url]
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=30)
        out = p.stdout
    except subprocess.TimeoutExpired:
        return dict(ruleId=rule_id, name=name, url=url, status="TIMEOUT")
    if b"@@META@@" not in out:
        return dict(ruleId=rule_id, name=name, url=url, status="NORESP", raw=out[:200].decode("utf8", "ignore"))
    body, meta = out.rsplit(b"@@META@@", 1)
    parts = meta.decode("utf8", "ignore").strip().split("|")
    status, size, eff, ctype = (parts + [""] * 4)[:4]
    for enc in ("utf-8", "gb18030"):
        try:
            text = body.decode(enc)
            break
        except Exception:
            text = body.decode("utf8", "ignore")
    marks = [m for m in CHALLENGE_MARKS if m.lower() in text.lower()]
    title_m = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
    title = re.sub(r"\s+", " ", title_m.group(1)).strip()[:60] if title_m else ""
    # rough selector check: support ".cls tag" / "tag#id" simple forms only
    sel_hit = None
    if item_sel:
        m = re.match(r"^\.([\w-]+)\s+([\w]+)$", item_sel.strip())
        if m:
            sel_hit = text.count(f'class="{m.group(1)}') and text.count(f"<{m.group(2)}") > 0
        else:
            m2 = re.match(r"^([\w]+)\.([\w-]+)$", item_sel.strip())
            if m2:
                sel_hit = f'class="{m2.group(2)}' in text
    return dict(ruleId=rule_id, name=name, url=url, status=status, size=size,
                effective=eff, ctype=ctype, marks=marks, title=title,
                selHit=sel_hit, itemSel=item_sel)


def main():
    ids = [int(x) for x in sys.argv[1:]] if len(sys.argv) > 1 else None
    c = sqlite3.connect(DB)
    q = 'SELECT id,name,siteUrl,listRule FROM ScrapeRule WHERE enabled=1'
    rows = list(c.execute(q))
    for rid, name, url, lr in rows:
        if ids and rid not in ids:
            continue
        try:
            item_sel = json.loads(lr or "{}").get("itemSelector", "")
        except Exception:
            item_sel = ""
        r = probe(rid, name, url, item_sel)
        print(f"#{r['ruleId']:<3} {r['name'][:18]:<18} status={r.get('status'):<8} size={r.get('size','')!s:<8} "
              f"marks={r.get('marks')} selHit={r.get('selHit')} eff={r.get('effective','')[:40]} title={r.get('title','')[:30]}")


if __name__ == "__main__":
    main()
