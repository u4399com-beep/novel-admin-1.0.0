#!/usr/bin/env python3
"""R59: 全量在库规则巡检——「源站最新更新块混入章节目录」风险普查。

背景：biqiuge8《林轩逆剑狂神》(novel 1152/1153) 目录头部混入第12166~12161章最新块
（.listmain 单 dl 双 dt：最新块倒序在前 + 正文卷升序在后）。引擎 maxChapterRefs=10000
截断发生在 URL 去重之前 → 全集尾部未被迭代 → 「后现者胜」去重失效。

本巡检对每条启用规则：
  1. 样本书页 URL：db novels.sourceUrl（域名匹配）；无则从 siteUrl 分类页抽书籍链接
  2. 直连（失败轮询规则 proxy）抓书页 HTML，按规则 charset 解码
  3. 按引擎 splitAlternatives 语义模拟 chapterLinkSelector 选链
  4. 判定头部倒序块（最新块特征）+ 块 URL 在全序列的重复性：
       - 全部重复(SAME_URL)     → 引擎「去重先于截断」根修后自愈
       - 部分/零重复(UNIQUE_URL) → 需规则层 excludeSelector 加固
  5. 佐证：dt 分段标记文本（杰奇变体「最新章节列表」）

结果增量落盘 /tmp/latestblock_r59.json；礼貌约束：串行 + 1.5s 间隔。
"""
import json, re, sqlite3, sys, time, urllib.request

DB = "/home/z/my-project/db/custom.db"
OUT = "/tmp/latestblock_r59.json"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
CN = "零〇一二两三四五六七八九十百千万"
RE_NO = re.compile(r"^第\s*([0-9０-９]{1,7}|[%s]{1,12})\s*[章节回话卷]" % CN)
RE_SAMPLE_BOOK = re.compile(
    r"(?:/book/\d+\.?/?|/xiaoshuo/\d+[^\"']*|/txt/\d+\.html|/\d+_\d+/?|/novel/\d+/?|/read/\d+/?)")


def cn2int(s):
    if re.fullmatch(r"[0-9０-９]+", s):
        return int(s.translate(str.maketrans("０１２３４５６７８９", "0123456789")))
    digits = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
              "六": 6, "七": 7, "八": 8, "九": 9}
    units = {"十": 10, "百": 100, "千": 1000, "万": 10000}
    total, section, num = 0, 0, 0
    for ch in s:
        if ch in digits:
            num = digits[ch]
        elif ch in units:
            u = units[ch]
            if u == 10000:
                section = (section + num) * 10000
                total += section
                section, num = 0, 0
            else:
                section += (num if num else 1) * u
                num = 0
    return total + section + num


def parse_no(title):
    m = RE_NO.match(title or "")
    if not m:
        return None
    try:
        v = cn2int(m.group(1))
        return v if 0 <= v < 99_999_999 else None
    except Exception:
        return None


def split_alternatives(sel):
    """与 scraper-go selectors.go splitAlternatives 同语义：顶层逗号=备选分隔"""
    out, depth, cur = [], 0, []
    for ch in sel:
        if ch in "([":
            depth += 1
        elif ch in ")]":
            if depth > 0:
                depth -= 1
        if ch == "," and depth == 0:
            s = "".join(cur).strip()
            if s:
                out.append(s)
            cur = []
        else:
            cur.append(ch)
    s = "".join(cur).strip()
    if s:
        out.append(s)
    return out


def fetch(url, charset="utf-8", proxies=None, timeout=25):
    """直连优先，失败按 proxy 列表轮询；返回 (html, via) 或 raise"""
    attempts = [("direct", None)] + [("proxy", p) for p in (proxies or [])]
    last_err = None
    for via, proxy in attempts[:4]:
        try:
            handlers = [urllib.request.HTTPCookieProcessor()]
            if proxy:
                handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
            else:
                handlers.append(urllib.request.ProxyHandler({}))  # 屏蔽环境代理
            opener = urllib.request.build_opener(*handlers)
            req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                       "Accept": "text/html,*/*"})
            with opener.open(req, timeout=timeout) as r:
                raw = r.read()
            try:
                return raw.decode(charset), via
            except (UnicodeDecodeError, LookupError):
                return raw.decode("utf-8", "replace"), via
        except Exception as e:
            last_err = e
            time.sleep(1)
    raise last_err or RuntimeError("fetch failed")


def sample_url_for(rule, cur):
    """规则样本书页：db novels.sourceUrl 域名匹配 → 分类页抽书籍链接"""
    site = (rule.get("siteUrl") or "").strip()
    host = re.sub(r"^https?://", "", site).split("/")[0].strip().lower()
    host_core = re.sub(r"^www\.", "", host)
    if host_core:
        rows = cur.execute(
            'SELECT id, sourceUrl FROM Novel WHERE lower(sourceUrl) LIKE ? AND sourceUrl != "" '
            'ORDER BY id DESC LIMIT 5', ("%" + host_core + "%",)).fetchall()
        if rows:
            return rows[0][1], f"db novel{rows[0][0]}"
    # 分类页抽样本
    for path in [site, site.rstrip("/") + "/"]:
        if not path.startswith("http"):
            break
        try:
            html, _ = fetch(path, rule.get("charset") or "utf-8")
            hits = RE_SAMPLE_BOOK.findall(html)
            if hits:
                base = "https://" + host if site.startswith("https") else "http://" + host
                u = hits[0]
                return (base + u if u.startswith("/") else u), "sampled-from-category"
        except Exception:
            pass
        time.sleep(1.5)
    return None, "NO_SAMPLE"


def select_links(html, cls_sel):
    """模拟引擎：备选依次命中即用；返回 (selector, [(title, href)])"""
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, "html.parser")
    for sel in split_alternatives(cls_sel or ""):
        try:
            els = soup.select(sel)
        except Exception:
            continue
        if els:
            return sel, [(a.get_text(strip=True), a.get("href") or "") for a in els]
    return None, []


def detect_latest_block(links):
    """头部严格倒序编号块 + 块 URL 全序列重复性 → 最新块判定"""
    nums = [parse_no(t) for t, _ in links]
    k, prev = 0, None
    for x in nums:
        if x is None:
            break
        if prev is not None and x >= prev:
            break
        prev = x
        k += 1
        if k > 60:
            break
    if k < 2:
        return None
    rest = nums[k:]
    nxt = next((x for x in rest if x is not None), None)
    if nxt is None or nxt >= nums[0]:
        return None  # 全序列倒序（倒序目录站形态），非「头部最新块」
    block_urls = [u for _, u in links[:k]]
    rest_urls = set(u for _, u in links[k:])
    dup = [u for u in block_urls if u and u in rest_urls]
    return {"len": k, "block": [(t[:24], u) for t, u in links[:k]],
            "dupWithFull": len(dup), "dupAll": len(dup) == len([u for u in block_urls if u])}


def dt_markers(html):
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, "html.parser")
    return [d.get_text(strip=True)[:30] for d in soup.find_all("dt")[:6]]


def probe():
    con = sqlite3.connect(DB)
    cur = con.cursor()
    rows = cur.execute(
        "SELECT id,name,siteUrl,charset,proxy,bookRule FROM ScrapeRule WHERE enabled=1 ORDER BY id"
    ).fetchall()
    try:
        results = json.load(open(OUT))
    except Exception:
        results = {}
    only = None
    if len(sys.argv) > 1:
        only = set(int(x) for x in sys.argv[1].split(","))
    for rid, name, site, charset, proxy, book_rule in rows:
        if only and rid not in only:
            continue
        if rid in results and results[rid].get("status") not in ("UNREACHABLE", "NO_SAMPLE"):
            continue  # 增量：失败站点可重跑
        proxies = [p.strip() for p in (proxy or "").split(",") if p.strip()]
        entry = {"id": rid, "name": name}
        try:
            br = json.loads(book_rule or "{}")
        except Exception:
            br = {}
        cls = br.get("chapterLinkSelector", "")
        entry["chapterLinkSelector"] = cls
        try:
            sample, via = sample_url_for({"siteUrl": site, "charset": charset}, cur)
        except Exception:
            sample, via = None, "NO_SAMPLE"
        if not sample:
            entry.update(status="NO_SAMPLE", site=site)
            results[str(rid)] = entry
            _save(results)
            print(f"rule{rid} {name}: NO_SAMPLE"); continue
        entry.update(sample=sample, sampleVia=via)
        try:
            html, fvia = fetch(sample, charset or "utf-8", proxies)
        except Exception as e:
            entry.update(status="UNREACHABLE", err=str(e)[:120], site=site)
            results[str(rid)] = entry
            _save(results)
            print(f"rule{rid} {name}: UNREACHABLE {str(e)[:60]}"); continue
        sel, links = select_links(html, cls)
        entry.update(status="OK", fetchedVia=fvia, usedSelector=sel,
                     linkCount=len(links), dtMarkers=dt_markers(html))
        if not links:
            entry["verdict"] = "NO_LINKS_SELECTED"
        else:
            blk = detect_latest_block(links)
            entry["latestBlock"] = blk
            if blk is None:
                entry["verdict"] = "OK_NO_HEAD_BLOCK"
            elif blk["dupAll"]:
                entry["verdict"] = f"LATEST_BLOCK_{blk['len']}_SAME_URL(engine-fixable)"
            elif blk["dupWithFull"]:
                entry["verdict"] = f"LATEST_BLOCK_{blk['len']}_PARTIAL_DUP"
            else:
                entry["verdict"] = f"LATEST_BLOCK_{blk['len']}_UNIQUE_URL(needs-hardening)"
        results[str(rid)] = entry
        _save(results)
        print(f"rule{rid} {name}: {entry.get('verdict')} links={len(links)} sel={sel}")
        time.sleep(1.5)
    _save(results)
    print("\nsaved ->", OUT)


def _save(d):
    json.dump(d, open(OUT, "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    probe()
