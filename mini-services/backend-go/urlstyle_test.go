/**
 * urlstyle_test.go —— R162 伪静态方案单测。
 *
 * 覆盖面：18 方案定义完整性（id 连续/四模板占位符合法）、越界兜底、生成器 golden
 * （各形态书/章节[嵌套含无书上下文回退]/分类/目录）、入站段尾剥离、admin 下拉数据源
 * 同型、请求体清洗，以及 **Clone+Funcs 覆盖语义**（renderPage 伪静态注入的机制前提——
 * html/template Clone 后同名 Funcs 覆盖必须在 Execute 生效，用最小模板实锤防 Go 版本
 * 行为漂移）。
 */
package main

import (
	"bytes"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"text/template"
)

// TestURLStylesDefinition 18 方案完整性：数量/id 连续/四模板非空/占位符白名单。
func TestURLStylesDefinition(t *testing.T) {
	if len(urlStyles) != 18 {
		t.Fatalf("方案数量应为 18（用户指令），实际 %d", len(urlStyles))
	}
	for i, d := range urlStyles {
		if d.id != i+1 {
			t.Fatalf("方案 id 应连续 1-18，第 %d 项 id=%d", i, d.id)
		}
		if d.name == "" {
			t.Fatalf("方案 %d 名称缺失", d.id)
		}
		for kind, tpl := range map[string]string{"book": d.book, "chapter": d.chapter, "toc": d.toc, "category": d.category} {
			if tpl == "" {
				t.Fatalf("方案 %d 的 %s 模板为空", d.id, kind)
			}
			if !strings.HasPrefix(tpl, "/") {
				t.Fatalf("方案 %d 的 %s 模板未以 / 开头: %s", d.id, kind, tpl)
			}
			// 占位符白名单校验（防手滑写出未知占位符导致生成泄漏 {xxx} 原文）
			clean := tpl
			for _, ph := range []string{"{id}", "{cid}", "{cat}", "{book}"} {
				clean = strings.ReplaceAll(clean, ph, "")
			}
			if strings.Contains(clean, "{") || strings.Contains(clean, "}") {
				t.Fatalf("方案 %d 的 %s 模板含非法占位符: %s", d.id, kind, tpl)
			}
		}
		// 嵌套式章节模板必须含 {book}+{cid}；独立式禁止 {book}（生成器分支依据）
		if strings.Contains(d.chapter, "{book}") && !strings.Contains(d.chapter, "{cid}") {
			t.Fatalf("方案 %d 嵌套章节模板缺 {cid}: %s", d.id, d.chapter)
		}
	}
}

// TestURLStyleByIDFallback 越界/零值回落方案 1（零回归兜底语义）。
func TestURLStyleByIDFallback(t *testing.T) {
	for _, bad := range []int64{0, -1, 19, 999} {
		if got := urlStyleByID(bad); got.id != defaultURLStyle {
			t.Fatalf("越界方案 %d 应回落方案 %d，实际 %d", bad, defaultURLStyle, got.id)
		}
	}
	if got := urlStyleByID(4); got.book != "/book/{id}.html" {
		t.Fatalf("方案 4 书模板不符: %s", got.book)
	}
}

// TestNormalizeURLStyle admin 回显归一。
func TestNormalizeURLStyle(t *testing.T) {
	if normalizeURLStyle(0) != 1 || normalizeURLStyle(-5) != 1 || normalizeURLStyle(99) != 1 {
		t.Fatalf("越界应归一 1")
	}
	if normalizeURLStyle(7) != 7 {
		t.Fatalf("合法值应透传")
	}
}

// TestURLStyleFuncsGolden 生成器 golden：各形态出站 URL。
func TestURLStyleFuncsGolden(t *testing.T) {
	cases := []struct {
		style   int64
		book    string
		chapter string // 独立式断言（无书上下文场景）
		cat     string
		toc     string
	}{
		{1, "/book/12", "/chapter/345", "/category/7", "/book/12/toc"},
		{2, "/book/12.html", "/chapter/345.html", "/category/7.html", "/book/12/toc.html"},
		{3, "/book/12/", "/chapter/345/", "/category/7/", "/book/12/toc/"},
		{10, "/b/12", "/c/345", "/fenlei/7", "/b/12/toc"},
		{15, "/book/12.htm", "/chapter/345.htm", "/category/7.htm", "/book/12/toc.htm"},
		{18, "/m/12.html", "/chapter/345", "/category/7.html", "/m/12/"}, // 嵌套式无书上下文 → 章节回退 /chapter/{cid}
	}
	for _, c := range cases {
		f := urlStyleFuncs(c.style, 0)
		bookURL := f["bookURL"].(func(any) string)
		chapterURL := f["chapterURL"].(func(any) string)
		catURL := f["catURL"].(func(any) string)
		tocURL := f["tocURL"].(func(any) string)
		if got := bookURL(int64(12)); got != c.book {
			t.Fatalf("方案 %d bookURL: 期望 %s 实际 %s", c.style, c.book, got)
		}
		if got := chapterURL(int64(345)); got != c.chapter {
			t.Fatalf("方案 %d chapterURL(无书): 期望 %s 实际 %s", c.style, c.chapter, got)
		}
		if got := catURL(int64(7)); got != c.cat {
			t.Fatalf("方案 %d catURL: 期望 %s 实际 %s", c.style, c.cat, got)
		}
		if got := tocURL(int64(12)); got != c.toc {
			t.Fatalf("方案 %d tocURL: 期望 %s 实际 %s", c.style, c.toc, got)
		}
	}
}

// TestURLStyleFuncsNestedChapter 嵌套式章节：有书上下文出嵌套形态，无上下文回退原形态。
func TestURLStyleFuncsNestedChapter(t *testing.T) {
	f := urlStyleFuncs(4, 12) // 方案 4 书内章节 + 当前书 12
	chapterURL := f["chapterURL"].(func(any) string)
	if got := chapterURL(int64(345)); got != "/book/12/345.html" {
		t.Fatalf("方案 4 嵌套章节（书 12）: 期望 /book/12/345.html 实际 %s", got)
	}
	f0 := urlStyleFuncs(4, 0) // pseo 等跨书页面：无书上下文
	chapterURL0 := f0["chapterURL"].(func(any) string)
	if got := chapterURL0(int64(345)); got != "/chapter/345" {
		t.Fatalf("方案 4 无书上下文: 期望 /chapter/345 实际 %s", got)
	}
	// 方案 17 双层目录形态
	f17 := urlStyleFuncs(17, 99)
	chURL17 := f17["chapterURL"].(func(any) string)
	if got := chURL17(int64(345)); got != "/book/99/read/345.html" {
		t.Fatalf("方案 17 嵌套章节（书 99）: 期望 /book/99/read/345.html 实际 %s", got)
	}
}

// TestURLStyleFuncsTemplateExec 生成函数族在模板管道中可用（int64/字符串占位混合场景）。
func TestURLStyleFuncsTemplateExec(t *testing.T) {
	tpl := template.Must(template.New("t").Funcs(urlStyleFuncs(2, 0)).Parse(
		`{{bookURL .id}}|{{chapterURL .cid}}|{{catURL .cat}}`))
	var buf bytes.Buffer
	if err := tpl.Execute(&buf, map[string]any{"id": int64(5), "cid": int64(6), "cat": int64(7)}); err != nil {
		t.Fatalf("模板执行失败: %v", err)
	}
	if got := buf.String(); got != "/book/5.html|/chapter/6.html|/category/7.html" {
		t.Fatalf("模板管道输出不符: %s", got)
	}
}

// TestStripStaticExt 入站段尾剥离。
func TestStripStaticExt(t *testing.T) {
	cases := []struct{ in, want string }{
		{"123.html", "123"},
		{"123.htm", "123"},
		{"123.HTML", "123"},
		{"search.html", "search"},
		{"foo.bar.html", "foo.bar"},
		{"toc.html", "toc"},
		{"book", "book"},
		{"123", "123"},
		{"123.htmlx", "123.htmlx"}, // 非后缀尾不剥
		{"", ""},
	}
	for _, c := range cases {
		if got := stripStaticExt(c.in); got != c.want {
			t.Fatalf("stripStaticExt(%q): 期望 %q 实际 %q", c.in, c.want, got)
		}
	}
}

// TestCloneFuncsOverride 机制前提实锤：html/template Clone 后同名 Funcs 覆盖必须在
// Execute 生效（renderPage 伪静态注入依赖此语义；Go 版本行为漂移时本测试最先报警）。
func TestCloneFuncsOverride(t *testing.T) {
	base := template.Must(template.New("t").Funcs(template.FuncMap{
		"bookURL": func(v any) string { return "/book/" + v.(string) },
	}).Parse(`[{{bookURL .}}]`))
	// 缓存原版执行 = 默认形态
	var buf bytes.Buffer
	if err := base.Execute(&buf, "12"); err != nil || buf.String() != "[/book/12]" {
		t.Fatalf("缓存原版执行不符: %s err=%v", buf.String(), err)
	}
	// Clone + 覆盖 = 新形态
	t2, err := base.Clone()
	if err != nil {
		t.Fatalf("Clone 失败: %v", err)
	}
	t2.Funcs(template.FuncMap{"bookURL": func(v any) string { return "/xiaoshuo/" + v.(string) + ".html" }})
	buf.Reset()
	if err := t2.Execute(&buf, "12"); err != nil || buf.String() != "[/xiaoshuo/12.html]" {
		t.Fatalf("Clone 覆盖未生效: %s err=%v", buf.String(), err)
	}
	// 原版不受影响（tplCache 本体不动语义）
	buf.Reset()
	if err := base.Execute(&buf, "34"); err != nil || buf.String() != "[/book/34]" {
		t.Fatalf("Clone 后原版被污染: %s", buf.String())
	}
}

// TestURLStyleOptionList admin 下拉数据源：18 项 + id 与回显同型（int64）。
func TestURLStyleOptionList(t *testing.T) {
	list := urlStyleOptionList()
	if len(list) != 18 {
		t.Fatalf("下拉数据源应 18 项，实际 %d", len(list))
	}
	for i, m := range list {
		id, ok := m["id"].(int64)
		if !ok || id != int64(i+1) {
			t.Fatalf("下拉第 %d 项 id 类型/值不符: %v", i, m["id"])
		}
		if m["name"].(string) == "" || m["desc"].(string) == "" {
			t.Fatalf("下拉第 %d 项 name/desc 缺失", i)
		}
	}
}

// TestURLStyleFromBody 请求体清洗：JSON 数字/字符串/非法值三路。
func TestURLStyleFromBody(t *testing.T) {
	if n, ok := urlStyleFromBody(map[string]any{"urlStyle": float64(7)}); !ok || n != 7 {
		t.Fatalf("float64 7 应通过: %d %v", n, ok)
	}
	if n, ok := urlStyleFromBody(map[string]any{"urlStyle": "4"}); !ok || n != 4 {
		t.Fatalf("字符串 4 应通过: %d %v", n, ok)
	}
	for _, bad := range []any{float64(0), float64(19), float64(-1), "abc", true, nil} {
		if _, ok := urlStyleFromBody(map[string]any{"urlStyle": bad}); ok {
			t.Fatalf("非法值 %v 不应通过", bad)
		}
	}
	if _, ok := urlStyleFromBody(map[string]any{}); ok {
		t.Fatalf("键缺失不应通过")
	}
}

// TestURLStyleAliasesRegistered 别名路由注册完整性（R200b 全缺口补齐后清单）：
// 书前缀 ×[书页+嵌套章节+toc(非 book)+index/list 尾段+四段 read+前缀分类] + 独立章节
// + 顶级分类；并锁死 {cat} 键名错位回归（R162 原注册 /sort/{cat} 与 handleWebCategory
// 读 ps["id"] 错位 → 方案 9/10 分类恒 404，已修为 {id} 对齐）。
func TestURLStyleAliasesRegistered(t *testing.T) {
	want := map[string]bool{}
	for _, p := range urlStyleBookPrefixes {
		if p != "book" {
			want["GET "+p+"/{id}"] = true
			want["GET "+p+"/{id}/toc"] = true
		}
		want["GET "+p+"/{id}/{cid}"] = true
		want["GET "+p+"/{id}/index"] = true
		want["GET "+p+"/{id}/list"] = true
		want["GET "+p+"/{id}/read/{cid}"] = true
		for _, ca := range urlStyleCatAliases {
			want["GET "+p+"/"+ca+"/{id}"] = true
		}
	}
	want["GET c/{id}"] = true
	for _, p := range urlStyleCatAliases {
		want["GET "+p+"/{id}"] = true
	}
	got := map[string]bool{}
	handlerOf := map[string]func(http.ResponseWriter, *http.Request, map[string]string){}
	for _, r := range routes {
		k := r.method + " " + strings.Join(r.segs, "/")
		got[k] = true
		handlerOf[k] = r.handler
	}
	for k := range want {
		if !got[k] {
			t.Fatalf("别名路由缺失: %s", k)
		}
	}
	// 键名错位回归锁：路由表中不得存在 {cat} 段名（必须 {id} 与 handler 读取对齐）
	for k := range got {
		if strings.Contains(k, "{cat}") {
			t.Fatalf("路由 %s 仍用 {cat} 键名（handleWebCategory 读 ps[\"id\"]，错位即 404）", k)
		}
	}
	// 关键路由 handler 对齐抽查：静态尾段→目录页 / 前缀分类与顶部分类→分类页
	checks := map[string]func(http.ResponseWriter, *http.Request, map[string]string){
		"GET book/{id}/toc":        handleWebToc,
		"GET read/{id}/toc":        handleWebToc,
		"GET b/{id}/toc":           handleWebToc,
		"GET book/{id}/index":      handleWebToc,
		"GET book/{id}/list":       handleWebToc,
		"GET book/{id}/read/{cid}": handleWebChapterNested,
		"GET shuku/sort/{id}":      handleWebCategory,
		"GET novel/sort/{id}":      handleWebCategory,
		"GET sort/{id}":            handleWebCategory,
		"GET fenlei/{id}":          handleWebCategory,
		"GET c/{id}":               handleWebChapter,
		"GET shuku/{id}/{cid}":     handleWebChapterNested,
	}
	for k, wantH := range checks {
		if gotH, ok := handlerOf[k]; !ok || gotH == nil || !sameHandler(gotH, wantH) {
			t.Fatalf("路由 %s handler 不符（缺失或语义错位）", k)
		}
	}
}

// handlerPtr handler 函数 → 代码指针（Go 语法：函数值仅可与 nil 比较/不可作 map 键，
// 等值判定走 reflect Pointer——顶层普通函数每函数指针唯一，判定可靠）。
func handlerPtr(h func(http.ResponseWriter, *http.Request, map[string]string)) uintptr {
	if h == nil {
		return 0
	}
	return reflect.ValueOf(h).Pointer()
}

// sameHandler handler 等值判定（指针口径）。
func sameHandler(a, b func(http.ResponseWriter, *http.Request, map[string]string)) bool {
	return a != nil && b != nil && handlerPtr(a) == handlerPtr(b)
}

// webHandlerName handler → 语义名（往返审计断言用；键=代码指针）。
var webHandlerName = map[uintptr]string{
	handlerPtr(handleWebBook):          "book",
	handlerPtr(handleWebChapter):       "chapter",
	handlerPtr(handleWebChapterNested): "nested",
	handlerPtr(handleWebToc):           "toc",
	handlerPtr(handleWebCategory):      "category",
}

// urlStyleRouteHit 复刻 dispatch 入站骨架（TrimRight 尾斜杠 → 每段剥 .html/.htm 尾 →
// 静态路由直中 + 参数路由静态段特异性决胜，R166 同款比较器）→ 返回命中 handler 语义名。
// 与 dispatch 的差异仅省略前缀路由/admin 写保护/OPTIONS 分支——页面 URL 均不涉足。
func urlStyleRouteHit(path string) (string, bool) {
	segs := splitPath(strings.TrimRight(path, "/"))
	for i := range segs {
		segs[i] = stripStaticExt(segs[i])
	}
	var paramHit *routeEntry
	for i := range routes {
		rt := &routes[i]
		ps, ok := matchRoute(segs, rt.segs)
		if !ok {
			continue
		}
		if !routeHasParam(rt.segs) {
			if rt.method == "GET" {
				return webHandlerName[handlerPtr(rt.handler)], true
			}
			continue
		}
		if rt.method == "GET" {
			if paramHit == nil || routeStaticCount(rt.segs) > routeStaticCount(paramHit.segs) {
				paramHit = rt
				_ = ps
			}
		}
	}
	if paramHit != nil {
		return webHandlerName[handlerPtr(paramHit.handler)], true
	}
	return "", false
}

// urlStyleRouteHitEx 复刻 dispatch 入站骨架并带回命中参数表（键名错位断言用）。
func urlStyleRouteHitEx(path string) (uintptr, map[string]string, bool) {
	segs := splitPath(strings.TrimRight(path, "/"))
	for i := range segs {
		segs[i] = stripStaticExt(segs[i])
	}
	var paramHit *routeEntry
	var paramPS map[string]string
	for i := range routes {
		rt := &routes[i]
		ps, ok := matchRoute(segs, rt.segs)
		if !ok {
			continue
		}
		if !routeHasParam(rt.segs) {
			if rt.method == "GET" {
				return handlerPtr(rt.handler), ps, true
			}
			continue
		}
		if rt.method == "GET" {
			if paramHit == nil || routeStaticCount(rt.segs) > routeStaticCount(paramHit.segs) {
				paramHit = rt
				paramPS = ps
			}
		}
	}
	if paramHit != nil {
		return handlerPtr(paramHit.handler), paramPS, true
	}
	return 0, nil, false
}

// TestURLStyleAliasParamKeys R162 键名错位专项锁：分类别名（顶级/前缀下）必须把
// 分类 id 装进 ps["id"]（handleWebCategory 读 ps["id"]；R162 原注册 {cat} 键名
// 错位 → ParseInt("") 恒 404「分类不存在」，方案 9/10 分类链接首次真正可用）。
// 路由匹配层无法感知 handler 内部读键，须显式断言参数表。
func TestURLStyleAliasParamKeys(t *testing.T) {
	catPtr := handlerPtr(handleWebCategory)
	for _, p := range []string{"/sort/7", "/fenlei/7", "/shuku/sort/7.html", "/novel/sort/7.html",
		"/geguan/sort/7.html", "/jingpin/sort/7.html", "/wenxue/sort/7.html", "/book/sort/7.html"} {
		h, ps, ok := urlStyleRouteHitEx(p)
		if !ok || h != catPtr {
			t.Fatalf("%s 应命中分类页 handler，实际 ok=%v", p, ok)
		}
		if ps["id"] != "7" {
			t.Fatalf("%s 参数键错位：ps=%v（期望 ps[\"id\"]=7）", p, ps)
		}
	}
	// 静态尾段目录路由：值必须装进 ps["id"]（handleWebToc 读 ps["id"]）
	tocPtr := handlerPtr(handleWebToc)
	for _, p := range []string{"/read/12/toc", "/b/12/toc.html", "/book/12/index.html",
		"/book/12/list.html", "/xiaoshuo/12/toc.htm", "/m/12/index.htm"} {
		h, ps, ok := urlStyleRouteHitEx(p)
		if !ok || h != tocPtr {
			t.Fatalf("%s 应命中目录页 handler，实际 ok=%v", p, ok)
		}
		if ps["id"] != "12" {
			t.Fatalf("%s 参数键错位：ps=%v（期望 ps[\"id\"]=12）", p, ps)
		}
	}
	// 独立章节别名：值必须装进 ps["id"]（handleWebChapter 读 ps["id"]；R162 原注册
	// {cid} 键名错位 → 方案 10 独立章节别名恒 404，R200b 键名对齐修复）
	chapPtr := handlerPtr(handleWebChapter)
	for _, p := range []string{"/c/5101", "/c/5101.html"} {
		h, ps, ok := urlStyleRouteHitEx(p)
		if !ok || h != chapPtr {
			t.Fatalf("%s 应命中独立章节 handler，实际 ok=%v", p, ok)
		}
		if ps["id"] != "5101" {
			t.Fatalf("%s 参数键错位：ps=%v（期望 ps[\"id\"]=5101）", p, ps)
		}
	}
	// 四段嵌套章节：ps["id"]=书 / ps["cid"]=章 双键对齐（handleWebChapterNested 双读）
	nstPtr := handlerPtr(handleWebChapterNested)
	for _, p := range []string{"/book/42/read/345.html", "/read/42/read/345"} {
		h, ps, ok := urlStyleRouteHitEx(p)
		if !ok || h != nstPtr {
			t.Fatalf("%s 应命中嵌套章节 handler，实际 ok=%v", p, ok)
		}
		if ps["id"] != "42" || ps["cid"] != "345" {
			t.Fatalf("%s 嵌套双键错位：ps=%v（期望 id=42 cid=345）", p, ps)
		}
	}
	// 数字 cid 不被静态尾段劫持：/book/12/345 仍落嵌套章节参数路由（字面不匹配）
	h, ps, _ := urlStyleRouteHitEx("/book/12/345")
	if h != nstPtr || ps["cid"] != "345" || ps["id"] != "12" {
		t.Fatalf("真数字 cid 应落嵌套章节路由：ps=%v", ps)
	}
}

// TestURLStyleOutboundInboundRoundTrip R200b 全量往返审计：18 方案 × 5 族出站 URL
// （bookURL / chapterURL 无书上下文 / chapterURL 嵌套 curBook=42 / tocURL / catURL）
// 逐一生成 → 入站骨架匹配 → 断言命中期望 handler。锁死本轮修复面（方案 4/9/10/11/17
// toc、方案 9/10 分类键名、方案 7/8/13/14/16 前缀分类、方案 17 四段章节）并防未来
// 方案/路由改动引入新的出站→入站断链。
func TestURLStyleOutboundInboundRoundTrip(t *testing.T) {
	// 期望语义名：book=书页 chapter=独立章节页 nested=嵌套章节页(归属校验)
	// toc=目录页 category=分类页；toc=book 表示该方案目录与书页同形态（设计取舍，
	// 入站落书页非 404）；book=toc 表示书页 index 尾段收敛到目录页（方案 11，
	// index.html 索引语义 + 含返回书页导航，优于 404）。
	cases := []struct {
		style                         int
		book, chSolo, chNst, toc, cat string
	}{
		{1, "book", "chapter", "chapter", "toc", "category"},
		{2, "book", "chapter", "chapter", "toc", "category"},
		{3, "book", "chapter", "chapter", "toc", "category"},
		{4, "book", "chapter", "nested", "toc", "category"},
		{5, "book", "chapter", "nested", "book", "category"},
		{6, "book", "chapter", "nested", "book", "category"},
		{7, "book", "chapter", "nested", "book", "category"},
		{8, "book", "chapter", "nested", "book", "category"},
		{9, "book", "chapter", "chapter", "toc", "category"},
		{10, "book", "chapter", "chapter", "toc", "category"},
		{11, "toc", "chapter", "chapter", "book", "category"},
		{12, "book", "chapter", "nested", "book", "category"},
		{13, "book", "chapter", "nested", "book", "category"},
		{14, "book", "chapter", "nested", "book", "category"},
		{15, "book", "chapter", "chapter", "toc", "category"},
		{16, "book", "chapter", "nested", "book", "category"},
		{17, "book", "chapter", "nested", "toc", "category"},
		{18, "book", "chapter", "nested", "book", "category"},
	}
	for _, c := range cases {
		solo := urlStyleFuncs(int64(c.style), 0)
		nst := urlStyleFuncs(int64(c.style), 42) // 嵌套章节书上下文：书 id=42
		fBook := solo["bookURL"].(func(any) string)
		fCh := solo["chapterURL"].(func(any) string)
		fChN := nst["chapterURL"].(func(any) string)
		fToc := solo["tocURL"].(func(any) string)
		fCat := solo["catURL"].(func(any) string)
		type fam struct {
			name, url string
			want      string
		}
		fams := []fam{
			{"book", fBook(int64(12)), c.book},
			{"chapter 无书上下文", fCh(int64(345)), c.chSolo},
			{"chapter 嵌套(书42)", fChN(int64(345)), c.chNst},
			{"toc", fToc(int64(12)), c.toc},
			{"cat", fCat(int64(7)), c.cat},
		}
		for _, f := range fams {
			if f.url == "" {
				t.Fatalf("方案 %d %s 出站 URL 为空", c.style, f.name)
			}
			got, ok := urlStyleRouteHit(f.url)
			if !ok {
				t.Fatalf("方案 %d %s 出站 URL 入站 404: %s", c.style, f.name, f.url)
			}
			if got != f.want {
				t.Fatalf("方案 %d %s 往返语义不符: %s → %s（期望 %s）",
					c.style, f.name, f.url, got, f.want)
			}
		}
	}
	// 越界方案回落方案 1 形态：生成与入站亦须往返成立（零回归兜底语义）
	fb := urlStyleFuncs(999, 0)
	u := fb["bookURL"].(func(any) string)(int64(12))
	if got, _ := urlStyleRouteHit(u); got != "book" {
		t.Fatalf("越界方案 999 bookURL 往返不符: %s → %s", u, got)
	}
}
