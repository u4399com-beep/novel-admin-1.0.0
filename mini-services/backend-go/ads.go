/**
 * ads.go —— 广告控制系统（R203）：广告位注册表 + 广告条目渲染快照 + SSR 注入。
 *
 * 数据面：AdSlot（位档案：key/name/description/enabled）+ AdItem（条目：html|image|text，
 * 设备定向/权重/上下线时间窗）双表，Go 侧运行时幂等建表 + 注册表幂等播种
 * （SiteSite/ChapterContent 先例：schema.go 不感知，本文件 DDL 为准）。
 *
 * 位注册表是 Go 侧权威（模板接线位置即注册表语义，admin 改名/启停不改 key）：
 *   home_top / home_mid / home_bottom / book_top / book_bottom /
 *   chapter_top / chapter_mid / chapter_bottom / list_top
 * chapter_mid 不占模板位——renderWebChapter 段落切片注入（[]any 元素 template.HTML 原样
 * 渲染、string 元素照旧转义，{{range .Paragraphs}} 15/15 主题同形零改动）。
 * 其余 8 位由 renderPage 漏斗注入 data["Ads"]（slotKey→template.HTML），模板接线行
 * {{with index (index $ "Ads") "KEY"}}{{.}}{{end}}（$=根数据，任意嵌套深度安全）。
 *
 * 渲染规则：位启用 ∧ 条目启用 ∧ 设备定向命中（isMobileUA）∧ 时间窗命中（0=不设限）
 * → weight DESC, id DESC → 每位 cap adSlotMaxItems 条。空位零字节输出（无布局残渣）。
 * 快照缓存：atomic.Pointer + TTL 60s + 变更即失效（api_ads.go 变更端调 invalidate）。
 *
 * 合规面：条目内容为管理员有意注入（X-Admin-Token 写保护由 dispatch adminWriteBlocked
 * deny-by-default 覆盖；公开读接口全 GET 不受影响）。obf 管线对 script/style 逐字节
 * 透传（obfProtectedContent 保护表），i18n sweep 仅翻译含汉字文本节点且 zh-CN 跳过。
 * Legado 书源 API（api_novels/api_chapters）与 TXT 导出不经本文件——广告只入 SSR 页面。
 */
package main

import (
	"database/sql"
	"fmt"
	"html"
	"html/template"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

// ---------- 位注册表（Go 侧权威，顺序即 admin 展示顺序） ----------

type adSlotDef struct {
	Key         string
	Name        string
	Description string
}

var adSlotRegistry = []adSlotDef{
	{"home_top", "首页顶部", "首页第一内容块上方"},
	{"home_mid", "首页中部", "首页内容块之间（统计卡/首块之后）"},
	{"home_bottom", "首页底部", "首页末块与页脚之间"},
	{"book_top", "书籍页顶部", "书籍页面包屑/信息区上方"},
	{"book_bottom", "书籍页底部", "书籍页末块下方"},
	{"chapter_top", "章节页顶部", "阅读页书名/工具条下方"},
	{"chapter_mid", "章节正文中部", "正文第 3 段后自动注入（无需模板位；短章节与 jiuxiaozw 分页阅读器跳过）"},
	{"chapter_bottom", "章节页底部", "正文容器下方、章尾导航上方"},
	{"list_top", "列表页顶部", "分类/列表页筛选条下方"},
}

var adSlotRegistryKeys = func() map[string]bool {
	m := make(map[string]bool, len(adSlotRegistry))
	for _, d := range adSlotRegistry {
		m[d.Key] = true
	}
	return m
}()

// ---------- DDL（Go 侧运行时幂等建表，SiteSite 先例） ----------

const adSlotDDL = `CREATE TABLE IF NOT EXISTS "AdSlot" (
        "key" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL DEFAULT '',
        "description" TEXT NOT NULL DEFAULT '',
        "enabled" INTEGER NOT NULL DEFAULT 1,
        "updatedAt" INTEGER NOT NULL DEFAULT 0
)`

const adItemDDL = `CREATE TABLE IF NOT EXISTS "AdItem" (
        "id" INTEGER PRIMARY KEY AUTOINCREMENT,
        "slotKey" TEXT NOT NULL DEFAULT '',
        "type" TEXT NOT NULL DEFAULT 'html',
        "content" TEXT NOT NULL DEFAULT '',
        "linkUrl" TEXT NOT NULL DEFAULT '',
        "title" TEXT NOT NULL DEFAULT '',
        "device" TEXT NOT NULL DEFAULT 'all',
        "weight" INTEGER NOT NULL DEFAULT 0,
        "startAt" INTEGER NOT NULL DEFAULT 0,
        "endAt" INTEGER NOT NULL DEFAULT 0,
        "enabled" INTEGER NOT NULL DEFAULT 1,
        "createdAt" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" INTEGER NOT NULL DEFAULT 0
)`

// ensureAdSchema 幂等建表 + 注册表位播种（INSERT OR IGNORE：admin 改名/启停不被重启覆盖）。
// 建表/播种失败仅告警不阻断启动（siteSite fail-open 语义：广告面故障绝不拖垮站点）。
func ensureAdSchema(db *sql.DB) {
	for _, ddl := range []string{adSlotDDL, adItemDDL} {
		if _, err := db.Exec(ddl); err != nil {
			log.Printf("[ads] 建表失败（告警不阻断）: %v", err)
			return
		}
	}
	for _, d := range adSlotRegistry {
		if _, err := db.Exec(
			`INSERT OR IGNORE INTO "AdSlot" ("key","name","description","enabled","updatedAt") VALUES (?,?,?,1,?)`,
			d.Key, d.Name, d.Description, nowMillis()); err != nil {
			log.Printf("[ads] 位播种失败（告警不阻断）key=%s: %v", d.Key, err)
		}
	}
}

// ---------- 渲染快照（atomic + TTL + 变更即失效） ----------

type adRenderItem struct {
	ID      int64
	SlotKey string
	Type    string
	Content string
	LinkURL string
	Title   string
	Device  string
	Weight  int64
	StartAt int64
	EndAt   int64
}

type adSnapshot struct {
	builtAt int64                     // ms
	slots   map[string]bool           // key→位启用态（DB 态；registry 外的 key 不渲染）
	items   map[string][]adRenderItem // slotKey→启用条目（device/时间窗按请求过滤）
}

var (
	adSnapPtr         atomic.Value // *adSnapshot
	adSnapInvalidated atomic.Bool
	adSnapMu          sync.Mutex
)

const adSnapshotTTLms = 60000 // 60s 兜底刷新（admin 变更走 invalidate 即时生效）

// currentAdSnapshot 取当前渲染快照（过期/失效/首取时重建，mutex 防惊群）。
func currentAdSnapshot() *adSnapshot {
	if s := loadAdSnap(); s != nil && !adSnapInvalidated.Load() && nowMillis()-s.builtAt < adSnapshotTTLms {
		return s
	}
	adSnapMu.Lock()
	defer adSnapMu.Unlock()
	if s := loadAdSnap(); s != nil && !adSnapInvalidated.Load() && nowMillis()-s.builtAt < adSnapshotTTLms {
		return s
	}
	s := buildAdSnapshot()
	adSnapPtr.Store(s)
	adSnapInvalidated.Store(false)
	return s
}

func loadAdSnap() *adSnapshot {
	if v := adSnapPtr.Load(); v != nil {
		if s, ok := v.(*adSnapshot); ok {
			return s
		}
	}
	return nil
}

// invalidateAdSnapshot admin 变更端调用：下一请求重建（延迟失效，不做读穿透）。
func invalidateAdSnapshot() { adSnapInvalidated.Store(true) }

func buildAdSnapshot() *adSnapshot {
	s := &adSnapshot{
		builtAt: nowMillis(),
		slots:   map[string]bool{},
		items:   map[string][]adRenderItem{},
	}
	db, err := getDB()
	if err != nil {
		log.Printf("[ads] 快照构建 getDB 失败（空快照兜底）: %v", err)
		return s
	}
	rows, err := db.Query(`SELECT "key","enabled" FROM "AdSlot"`)
	if err == nil {
		for rows.Next() {
			var key string
			var enabled int64
			if err := rows.Scan(&key, &enabled); err == nil {
				s.slots[key] = enabled == 1
			}
		}
		rows.Close()
	} else {
		log.Printf("[ads] 位快照查询失败（空位兜底）: %v", err)
	}
	irows, err := db.Query(
		`SELECT "id","slotKey","type","content","linkUrl","title","device","weight","startAt","endAt" FROM "AdItem" WHERE "enabled" = 1`)
	if err == nil {
		for irows.Next() {
			var it adRenderItem
			if err := irows.Scan(&it.ID, &it.SlotKey, &it.Type, &it.Content, &it.LinkURL, &it.Title, &it.Device, &it.Weight, &it.StartAt, &it.EndAt); err == nil {
				s.items[it.SlotKey] = append(s.items[it.SlotKey], it)
			}
		}
		irows.Close()
	} else {
		log.Printf("[ads] 条目快照查询失败（空条目兜底）: %v", err)
	}
	return s
}

// ---------- 设备定向 ----------

var adMobileUARe = regexp.MustCompile(`(?i)Android|iPhone|iPad|iPod|IEMobile|Windows Phone|BlackBerry|Opera Mini|Opera Mobi|webOS`)

// isMobileUA 移动端 UA 判定（粗粒度定向：iPadOS 桌面 UA 形态按 PC 处理，属定向取舍非缺陷）。
func isMobileUA(ua string) bool { return ua != "" && adMobileUARe.MatchString(ua) }

// ---------- 渲染组装 ----------

const adSlotMaxItems = 3 // 每槽位渲染上限（防刷屏；weight DESC 取前 N）

// adActiveItems 过滤+排序：位启用 ∧ registry 内 ∧ 条目启用（快照已滤）∧ 设备命中 ∧ 时间窗命中
// → weight DESC, id DESC → cap N。
func adActiveItems(snap *adSnapshot, key string, mobile bool, now int64) []adRenderItem {
	if !adSlotRegistryKeys[key] || snap == nil || !snap.slots[key] {
		return nil
	}
	list := make([]adRenderItem, 0, len(snap.items[key]))
	for _, it := range snap.items[key] {
		if it.Device == "pc" && mobile {
			continue
		}
		if it.Device == "mobile" && !mobile {
			continue
		}
		if it.StartAt > 0 && now < it.StartAt {
			continue
		}
		if it.EndAt > 0 && now > it.EndAt {
			continue
		}
		list = append(list, it)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Weight != list[j].Weight {
			return list[i].Weight > list[j].Weight
		}
		return list[i].ID > list[j].ID
	})
	if len(list) > adSlotMaxItems {
		list = list[:adSlotMaxItems]
	}
	return list
}

func adEscapeAttr(s string) string { return html.EscapeString(s) }

// adItemHTML 单条目 HTML（html=源码原样；image=图链；text=文字链）。
func adItemHTML(it adRenderItem) string {
	var b strings.Builder
	fmt.Fprintf(&b, `<div class="ad-item" data-ad-item="%d">`, it.ID)
	switch it.Type {
	case "image":
		img := fmt.Sprintf(`<img src="%s" alt="%s" loading="lazy" style="max-width:100%%;height:auto;display:inline-block;border:0" />`,
			adEscapeAttr(it.Content), adEscapeAttr(it.Title))
		// 渲染层 scheme 复查（纵深：API 白名单为主闸，直改 DB/历史残留不可得逞）
		if it.LinkURL != "" && adValidURLScheme(it.LinkURL) {
			fmt.Fprintf(&b, `<a href="%s" target="_blank" rel="nofollow sponsored noopener">%s</a>`, adEscapeAttr(it.LinkURL), img)
		} else {
			b.WriteString(img)
		}
	case "text":
		title := it.Title
		if title == "" {
			title = it.Content
		}
		if it.LinkURL != "" && adValidURLScheme(it.LinkURL) {
			fmt.Fprintf(&b, `<a href="%s" target="_blank" rel="nofollow sponsored noopener" style="text-decoration:underline">%s</a>`,
				adEscapeAttr(it.LinkURL), html.EscapeString(title))
		} else {
			b.WriteString(html.EscapeString(title))
		}
	default: // html/js 片段：管理员有意注入原样输出
		b.WriteString(it.Content)
	}
	b.WriteString(`</div>`)
	return b.String()
}

func adSlotWrapperHTML(key string, items []adRenderItem) string {
	if len(items) == 0 {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, `<div class="ad-slot" data-ad-slot="%s" style="margin:10px 0;text-align:center">`, adEscapeAttr(key))
	for _, it := range items {
		b.WriteString(adItemHTML(it))
	}
	b.WriteString(`</div>`)
	return b.String()
}

// adsDataFor 全槽位渲染（renderPage 漏斗调用）：空位不产出 key（模板 with 恒跳过）。
func adsDataFor(r *http.Request) map[string]template.HTML {
	snap := currentAdSnapshot()
	if snap == nil || (len(snap.slots) == 0 && len(snap.items) == 0) {
		return nil
	}
	mobile := isMobileUA(r.UserAgent())
	now := nowMillis()
	m := map[string]template.HTML{}
	for _, d := range adSlotRegistry {
		if d.Key == "chapter_mid" {
			continue // 段落注入面，非模板位
		}
		if h := adSlotWrapperHTML(d.Key, adActiveItems(snap, d.Key, mobile, now)); h != "" {
			m[d.Key] = template.HTML(h)
		}
	}
	if len(m) == 0 {
		return nil
	}
	return m
}

// injectAdsData renderPage 漏斗注入（admin 页跳过，与 obfMaybe 同口径）。
func injectAdsData(r *http.Request, page string, data map[string]any) {
	if page == "admin" {
		return
	}
	if ads := adsDataFor(r); ads != nil {
		data["Ads"] = ads
	}
}

// ---------- 章节正文中部注入（chapter_mid） ----------

// chapterMidInsertIndex 段落注入位置：len≥6 → 第 3 段后；3≤len<6 → 中段后；len<3 不注入。
func chapterMidInsertIndex(n int) int {
	switch {
	case n >= 6:
		return 2
	case n >= 3:
		return n / 2
	default:
		return -1
	}
}

// adChapterMidHTML 本请求 chapter_mid 渲染结果（空=不注入）。
func adChapterMidHTML(r *http.Request) template.HTML {
	snap := currentAdSnapshot()
	if snap == nil || !snap.slots["chapter_mid"] {
		return ""
	}
	items := adActiveItems(snap, "chapter_mid", isMobileUA(r.UserAgent()), nowMillis())
	if len(items) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(`<div class="ad-slot ad-slot-mid" data-ad-slot="chapter_mid" style="margin:18px 0;text-align:center">`)
	for _, it := range items {
		b.WriteString(adItemHTML(it))
	}
	b.WriteString(`</div>`)
	return template.HTML(b.String())
}

// adChapterParas 段落切片注入：string 元素照旧转义、template.HTML 元素原样渲染，
// {{range .Paragraphs}} 15/15 主题同形零改动。jiuxiaozw 分页阅读器跳过（jiuxiaozw.js
// 对 .reader-columns 做分页测量，外来块可能扰动翻页边界）；空正文/短正文不注入。
func adChapterParas(r *http.Request, paras []string) []any {
	// 分页阅读器主题豁免（resolveSite 失败/未知主题不豁免——保守渲染）
	if s := resolveSite(r); s != nil && s.ActiveTheme == "jiuxiaozw" {
		return parasToAny(paras)
	}
	mid := adChapterMidHTML(r)
	if mid == "" {
		return parasToAny(paras)
	}
	pos := chapterMidInsertIndex(len(paras))
	if pos < 0 {
		return parasToAny(paras)
	}
	out := make([]any, 0, len(paras)+1)
	for i, p := range paras {
		out = append(out, p)
		if i == pos {
			out = append(out, mid)
		}
	}
	return out
}

// parasToAny []string→[]any（无注入时的等价形态，双挂载兼容）
func parasToAny(paras []string) []any {
	out := make([]any, len(paras))
	for i, p := range paras {
		out[i] = p
	}
	return out
}
