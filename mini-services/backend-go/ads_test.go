/**
 * ads_test.go —— 广告控制系统（R203）回归锁定。
 *
 * 覆盖面：
 *   ① schema 播种幂等（ensureAdSchema 重复执行零重复、注册表 9 位全在）
 *   ② 渲染过滤契约（设备定向/时间窗/weight DESC 排序/每槽 cap/停用位与未注册 key 不渲染）
 *   ③ HTML 组装安全（attr 转义、text 型 <script> 文案转义、html 型原样）
 *   ④ chapter_mid 注入规则（短正文豁免/位置规则/jiuxiaozw 分页阅读器豁免）
 *   ⑤ API 契约（白名单 400/linkUrl scheme 双闸/部分更新/删除/overview 注册表序）
 * 临时库由 recover_test.go TestMain 提供（getDB once 已含 ensureAdSchema）。
 */
package main

import (
	"bytes"
	"encoding/json"
	"html/template"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func adTestStoreSnap(s *adSnapshot) {
	if s != nil && s.builtAt == 0 {
		s.builtAt = nowMillis()
	}
	adSnapInvalidated.Store(false)
	adSnapPtr.Store(s)
}

func adTestSnapWithItems(items []adRenderItem) *adSnapshot {
	s := &adSnapshot{
		builtAt: nowMillis(),
		slots:   map[string]bool{},
		items:   map[string][]adRenderItem{},
	}
	for _, d := range adSlotRegistry {
		s.slots[d.Key] = true
	}
	for _, it := range items {
		s.items[it.SlotKey] = append(s.items[it.SlotKey], it)
	}
	return s
}

// ---------- ① schema 播种幂等 ----------

func TestAdSchemaSeeded(t *testing.T) {
	db, err := getDB()
	if err != nil {
		t.Fatalf("getDB: %v", err)
	}
	ensureAdSchema(db) // 重复执行幂等
	ensureAdSchema(db)
	var n int64
	if err := db.QueryRow(`SELECT COUNT(*) FROM "AdSlot"`).Scan(&n); err != nil {
		t.Fatalf("count AdSlot: %v", err)
	}
	if n != int64(len(adSlotRegistry)) {
		t.Fatalf("AdSlot 行数 = %d, want %d（重复播种会翻倍）", n, len(adSlotRegistry))
	}
	for _, d := range adSlotRegistry {
		var name string
		if err := db.QueryRow(`SELECT "name" FROM "AdSlot" WHERE "key" = ?`, d.Key).Scan(&name); err != nil {
			t.Fatalf("位 %s 缺失: %v", d.Key, err)
		}
		if name != d.Name {
			t.Fatalf("位 %s name = %q, want %q（播种不应覆盖 admin 改名）", d.Key, name, d.Name)
		}
	}
}

// ---------- ② 渲染过滤契约 ----------

func adTestItem(id int64, slot, typ, device string, weight, startAt, endAt int64) adRenderItem {
	return adRenderItem{ID: id, SlotKey: slot, Type: typ, Content: "x", Device: device,
		Weight: weight, StartAt: startAt, EndAt: endAt}
}

func TestAdActiveItemsFiltering(t *testing.T) {
	const now = int64(1_700_000_000_000)
	snap := adTestSnapWithItems([]adRenderItem{
		adTestItem(1, "home_top", "html", "all", 5, 0, 0),
		adTestItem(2, "home_top", "html", "pc", 9, 0, 0),
		adTestItem(3, "home_top", "html", "mobile", 9, 0, 0),
		adTestItem(4, "home_top", "html", "all", 7, now+1000, 0),        // 未来开始 → 过滤
		adTestItem(5, "home_top", "html", "all", 7, 0, now-1000),        // 已结束 → 过滤
		adTestItem(6, "home_top", "html", "all", 9, now-1000, now+1000), // 窗口内
		adTestItem(7, "home_top", "html", "all", 3, 0, 0),
	})
	// PC 请求：pc/all 权重并列 9 → id DESC 6 在前；期望 [6,2,1]
	got := adActiveItems(snap, "home_top", false, now)
	if len(got) != 3 || got[0].ID != 6 || got[1].ID != 2 || got[2].ID != 1 {
		t.Fatalf("PC 过滤/排序错: %+v", got)
	}
	// 移动请求：mobile/all 权重并列 9 → [6,3,1]
	gotM := adActiveItems(snap, "home_top", true, now)
	if len(gotM) != 3 || gotM[0].ID != 6 || gotM[1].ID != 3 || gotM[2].ID != 1 {
		t.Fatalf("移动过滤/排序错: %+v", gotM)
	}
	// 停用位不渲染
	snap.slots["home_top"] = false
	if got := adActiveItems(snap, "home_top", false, now); len(got) != 0 {
		t.Fatalf("停用位应空: %+v", got)
	}
	// 注册表外 key 不渲染（防御未来撤线位残留条目）
	snap.slots["legacy_x"] = true
	snap.items["legacy_x"] = []adRenderItem{adTestItem(9, "legacy_x", "html", "all", 1, 0, 0)}
	if got := adActiveItems(snap, "legacy_x", false, now); len(got) != 0 {
		t.Fatalf("未注册 key 应空: %+v", got)
	}
	// cap 3：weight DESC 取前 N
	snap2 := adTestSnapWithItems([]adRenderItem{
		adTestItem(11, "list_top", "html", "all", 1, 0, 0),
		adTestItem(12, "list_top", "html", "all", 2, 0, 0),
		adTestItem(13, "list_top", "html", "all", 3, 0, 0),
		adTestItem(14, "list_top", "html", "all", 4, 0, 0),
	})
	gotC := adActiveItems(snap2, "list_top", false, now)
	if len(gotC) != adSlotMaxItems || gotC[0].ID != 14 || gotC[2].ID != 12 {
		t.Fatalf("cap 排序错: %+v", gotC)
	}
	// 同权重 id DESC（新者优先）
	snap3 := adTestSnapWithItems([]adRenderItem{
		adTestItem(21, "book_top", "html", "all", 5, 0, 0),
		adTestItem(22, "book_top", "html", "all", 5, 0, 0),
	})
	gotT := adActiveItems(snap3, "book_top", false, now)
	if len(gotT) != 2 || gotT[0].ID != 22 {
		t.Fatalf("同权重应 id DESC: %+v", gotT)
	}
}

// ---------- ③ HTML 组装安全 ----------

func TestAdItemHTMLEscaping(t *testing.T) {
	it := adRenderItem{ID: 31, SlotKey: "home_top", Type: "image",
		Content: `https://a.b/x.jpg?a="1&b=2"`, LinkURL: `javascript:alert(1)`, Title: `图"题<x>`}
	h := adItemHTML(it)
	if strings.Contains(h, `href="javascript:`) {
		t.Fatalf("href 未转义危险 scheme 渲染面残留（API 白名单为主闸，渲染层转义为纵深）: %s", h)
	}
	if !strings.Contains(h, `&amp;`) || !strings.Contains(h, `&#34;`) {
		t.Fatalf("attr 转义缺失: %s", h)
	}
	text := adRenderItem{ID: 32, SlotKey: "home_top", Type: "text", Title: `<script>alert(1)</script>`, LinkURL: "/x"}
	ht := adItemHTML(text)
	if strings.Contains(ht, "<script>") {
		t.Fatalf("text 型 title 未转义: %s", ht)
	}
	htmlIt := adRenderItem{ID: 33, SlotKey: "home_top", Type: "html", Content: `<b>raw</b><script>var a=1;</script>`}
	hh := adItemHTML(htmlIt)
	if !strings.Contains(hh, `<b>raw</b>`) || !strings.Contains(hh, `var a=1;`) {
		t.Fatalf("html 型应原样输出: %s", hh)
	}
	// wrapper：空条目零字节
	if w := adSlotWrapperHTML("home_top", nil); w != "" {
		t.Fatalf("空槽位应零字节: %q", w)
	}
}

// ---------- ④ chapter_mid 注入规则 ----------

func TestChapterMidInjectionRules(t *testing.T) {
	cases := []struct {
		n, want int
	}{{0, -1}, {1, -1}, {2, -1}, {3, 1}, {4, 2}, {5, 2}, {6, 2}, {10, 2}}
	for _, c := range cases {
		if got := chapterMidInsertIndex(c.n); got != c.want {
			t.Fatalf("chapterMidInsertIndex(%d) = %d, want %d", c.n, got, c.want)
		}
	}
	// 快照：chapter_mid 一条启用条目
	adTestStoreSnap(adTestSnapWithItems([]adRenderItem{
		adTestItem(41, "chapter_mid", "html", "all", 1, 0, 0),
	}))
	t.Cleanup(func() { adTestStoreSnap(&adSnapshot{}) })

	r := httptest.NewRequest("GET", "/chapter/1", nil)
	paras := []string{"p1", "p2", "p3", "p4", "p5", "p6"}
	out := adChapterParas(r, paras)
	if len(out) != 7 {
		t.Fatalf("6 段应注入 1 块得 7 元素, got %d", len(out))
	}
	if _, ok := out[3].(template.HTML); !ok {
		t.Fatalf("注入元素应为 template.HTML, got %T", out[3])
	}
	// 短正文豁免
	if out2 := adChapterParas(r, []string{"p1", "p2"}); len(out2) != 2 {
		t.Fatalf("2 段不应注入, got %d", len(out2))
	}
	// 无条目快照不注入
	adTestStoreSnap(&adSnapshot{builtAt: nowMillis(), slots: map[string]bool{"chapter_mid": true}, items: map[string][]adRenderItem{}})
	if out3 := adChapterParas(r, paras); len(out3) != 6 {
		t.Fatalf("无条目不应注入, got %d", len(out3))
	}
}

// templateHTMLType 已改用 template.HTML 直断言（无本地别名）

func TestChapterMidJiuxiaozwSkip(t *testing.T) {
	db, err := getDB()
	if err != nil {
		t.Fatalf("getDB: %v", err)
	}
	_, _ = db.Exec(`INSERT OR IGNORE INTO "SiteSite" ("host","siteName","activeTheme","enabled","createdAt","updatedAt") VALUES ('ads-jxzw.test','测试站','jiuxiaozw',1,0,0)`)
	t.Cleanup(func() { _, _ = db.Exec(`DELETE FROM "SiteSite" WHERE "host" = 'ads-jxzw.test'`) })
	invalidateAdSnapshot()
	adTestStoreSnap(adTestSnapWithItems([]adRenderItem{
		adTestItem(51, "chapter_mid", "html", "all", 1, 0, 0),
	}))
	t.Cleanup(func() { adTestStoreSnap(&adSnapshot{}) })
	r := httptest.NewRequest("GET", "/chapter/1", nil)
	r.Host = "ads-jxzw.test"
	out := adChapterParas(r, []string{"p1", "p2", "p3", "p4", "p5", "p6"})
	if len(out) != 6 {
		t.Fatalf("jiuxiaozw 分页阅读器应跳过注入, got %d 元素", len(out))
	}
	for _, v := range out {
		if _, ok := v.(template.HTML); ok {
			t.Fatalf("不应出现 template.HTML 注入元素: %T", v)
		}
	}
}

// ---------- ⑤ API 契约 ----------

func adAPICall(t *testing.T, method, path string, body any, ps map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body != nil {
		b, _ := json.Marshal(body)
		req = httptest.NewRequest(method, path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, path, nil)
	}
	w := httptest.NewRecorder()
	switch {
	case strings.HasSuffix(path, "/api/ads/overview"):
		handleAdsOverview(w, req, ps)
	case strings.Contains(path, "/items") && method == "GET":
		handleAdItemsList(w, req, ps)
	case strings.Contains(path, "/items") && method == "POST":
		handleAdItemCreate(w, req, ps)
	case strings.Contains(path, "/items") && method == "PATCH":
		handleAdItemPatch(w, req, ps)
	case strings.Contains(path, "/items") && method == "DELETE":
		handleAdItemDelete(w, req, ps)
	case strings.Contains(path, "/slots") && method == "PATCH":
		handleAdSlotPatch(w, req, ps)
	default:
		t.Fatalf("未映射的测试路径: %s %s", method, path)
	}
	return w
}

func TestAdAPIValidationContract(t *testing.T) {
	t.Cleanup(func() { invalidateAdSnapshot() })
	// 白名单 400 族
	bad := []struct {
		name string
		body map[string]any
	}{
		{"未知槽位", map[string]any{"slotKey": "nope", "type": "html", "content": "<b/>"}},
		{"type 非法", map[string]any{"slotKey": "home_top", "type": "iframe", "content": "x"}},
		{"device 非法", map[string]any{"slotKey": "home_top", "type": "html", "content": "x", "device": "tv"}},
		{"weight 越界", map[string]any{"slotKey": "home_top", "type": "html", "content": "x", "weight": 100}},
		{"javascript 链", map[string]any{"slotKey": "home_top", "type": "text", "title": "x", "linkUrl": "javascript:alert(1)"}},
		{"data 链", map[string]any{"slotKey": "home_top", "type": "image", "content": "data:text/html;base64,xxx"}},
		{"时间窗倒置", map[string]any{"slotKey": "home_top", "type": "html", "content": "x", "startAt": 2000, "endAt": 1000}},
		{"html 空内容", map[string]any{"slotKey": "home_top", "type": "html", "content": "  "}},
		{"image 空 URL", map[string]any{"slotKey": "home_top", "type": "image"}},
		{"缺 slotKey", map[string]any{"type": "html", "content": "x"}},
	}
	for _, tc := range bad {
		w := adAPICall(t, "POST", "/api/ads/items", tc.body, nil)
		if w.Code != 400 {
			t.Fatalf("%s: 期望 400, got %d (%s)", tc.name, w.Code, w.Body.String())
		}
	}
	// 合法创建（image 型相对路径 URL）
	w := adAPICall(t, "POST", "/api/ads/items", map[string]any{
		"slotKey": "home_top", "type": "image", "content": "/covers/1.jpg", "linkUrl": "/book/1", "title": "站内推广", "weight": 9}, nil)
	if w.Code != 200 {
		t.Fatalf("合法创建失败: %d %s", w.Code, w.Body.String())
	}
	var created struct {
		ID int64 `json:"id"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &created)
	if created.ID <= 0 {
		t.Fatalf("应返回 id: %s", w.Body.String())
	}
	// 部分更新：仅改权重
	w2 := adAPICall(t, "PATCH", "/api/ads/items/1", map[string]any{"weight": 77}, map[string]string{"id": "1"})
	if w2.Code != 200 {
		t.Fatalf("patch 失败: %d %s", w2.Code, w2.Body.String())
	}
	// patch 时间窗倒置 → 400
	w3 := adAPICall(t, "PATCH", "/api/ads/items/1", map[string]any{"startAt": 3000, "endAt": 2000}, map[string]string{"id": "1"})
	if w3.Code != 400 {
		t.Fatalf("patch 时间窗校验失败: %d", w3.Code)
	}
	// 不存在的条目 patch/delete → 404
	w4 := adAPICall(t, "PATCH", "/api/ads/items/999999", map[string]any{"weight": 1}, map[string]string{"id": "999999"})
	if w4.Code != 404 {
		t.Fatalf("404 期望: %d", w4.Code)
	}
	w5 := adAPICall(t, "DELETE", "/api/ads/items/999999", nil, map[string]string{"id": "999999"})
	if w5.Code != 404 {
		t.Fatalf("delete 404 期望: %d", w5.Code)
	}
	// 槽位 patch：停用 list_top 再启用
	w6 := adAPICall(t, "PATCH", "/api/ads/slots/list_top", map[string]any{"enabled": false}, map[string]string{"key": "list_top"})
	if w6.Code != 200 {
		t.Fatalf("slot patch 失败: %d %s", w6.Code, w6.Body.String())
	}
	w7 := adAPICall(t, "PATCH", "/api/ads/slots/list_top", map[string]any{"enabled": true}, map[string]string{"key": "list_top"})
	if w7.Code != 200 {
		t.Fatalf("slot 恢复失败: %d", w7.Code)
	}
	// 未知槽位 patch → 404
	w8 := adAPICall(t, "PATCH", "/api/ads/slots/nope", map[string]any{"enabled": false}, map[string]string{"key": "nope"})
	if w8.Code != 404 {
		t.Fatalf("未知槽位 404 期望: %d", w8.Code)
	}
}

func TestAdOverviewContract(t *testing.T) {
	w := adAPICall(t, "GET", "/api/ads/overview", nil, nil)
	if w.Code != 200 {
		t.Fatalf("overview: %d", w.Code)
	}
	var raw map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &raw); err != nil {
		t.Fatalf("overview JSON 解析: %v", err)
	}
	list, _ := raw["slots"].([]any)
	if len(list) < len(adSlotRegistry) {
		t.Fatalf("overview 槽位数 %d < 注册表 %d", len(list), len(adSlotRegistry))
	}
	first, _ := list[0].(map[string]any)
	if first["key"] != adSlotRegistry[0].Key || first["wired"] != true {
		t.Fatalf("注册表序首位错: %+v", first)
	}
	// wired 标记面：9 注册位 wired=true
	wiredCount := 0
	for _, s := range list {
		m, _ := s.(map[string]any)
		if m["wired"] == true {
			wiredCount++
		}
	}
	if wiredCount != len(adSlotRegistry) {
		t.Fatalf("wired 计数 %d != %d", wiredCount, len(adSlotRegistry))
	}
}
