/**
 * audit_r59_test.go —— R59 最新块过滤双修复锁定：
 *
 *   - 修复①（extract.go extractChapterRefs）：maxChapterRefs 截断先于 URL 去重——
 *     源站「最新更新块(新→旧)在前 + 全集(旧→新)在后」同页双段形态（biqiuge8 实测
 *     《林轩逆剑狂神》12166 章），旧逻辑按 DOM 序截断 10000 条后全集尾部从未被迭代，
 *     「后现者胜」去重永不触发 → 最新块残留在目录头部 + 尾部丢章。
 *     锁定：超限后同 URL 顶替仍生效（头部最新块被全集尾部同 URL 条目顶掉）、
 *     refs 总量恒 ≤maxChapterRefs、头部从第 1 章开始。
 *   - 修复②（extract.go extractBookBudgeted）：chapterListApi JSON 目录旧逻辑直接
 *     采用不做编号排序——ixdzs8 clist 响应实测最新章在前（库内 novel 1006/1096 各
 *     20 章倒序入库）。锁定：API 倒序目录经 sortChapterRefsByNo 同语义排序后升序采用。
 */
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/PuerkitoBio/goquery"
)

// 双段 dl 页面构造：最新块 tailDup 条倒序在前（URL 与全集尾部 tailDup 条相同），
// 全集 1..fullNo 升序在后（fullNo > maxChapterRefs 保证截断路径被走到）。
func buildDualBlockDoc(t *testing.T, fullNo, tailDup int) *goquery.Document {
	var b strings.Builder
	b.WriteString(`<html><body><div class="listmain"><dl><dt>最新章节列表</dt>`)
	for i := 0; i < tailDup; i++ {
		no := fullNo - i
		fmt.Fprintf(&b, `<dd><a href="/book/1/%d.html">第%d章 尾部新章</a></dd>`, no, no)
	}
	b.WriteString(`<dt>正文卷</dt>`)
	for no := 1; no <= fullNo; no++ {
		fmt.Fprintf(&b, `<dd><a href="/book/1/%d.html">第%d章 正文</a></dd>`, no, no)
	}
	b.WriteString(`</dl></div></body></html>`)
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(b.String()))
	if err != nil {
		t.Fatalf("构造文档失败: %v", err)
	}
	return doc
}

func TestExtractChapterRefsDedupBeforeCap(t *testing.T) {
	const fullNo = 10008 // 全集 10008 条 > maxChapterRefs=10000：旧逻辑必截断
	const tailDup = 3    // 最新块 3 条（URL 与全集第 10006~10008 章相同）
	doc := buildDualBlockDoc(t, fullNo, tailDup)
	rule := map[string]string{"chapterLinkSelector": ".listmain dl dd a"}
	warnings := []string{}
	refs := extractChapterRefs(doc, rule, "https://t.example/book/1/", &warnings)

	if len(refs) != maxChapterRefs {
		t.Fatalf("refs 应恰好达到上限 %d（超限新条目丢弃、顶替总量守恒），got %d", maxChapterRefs, len(refs))
	}
	if got := refs[0].Title; !strings.HasPrefix(got, "第1章") {
		t.Fatalf("头部应为第1章（旧逻辑此处是最新块的「第%d章 尾部新章」），got %q", fullNo, got)
	}
	// 最新块 3 条应被全集尾部同 URL 条目全部顶掉：全表 URL 唯一
	seen := map[string]bool{}
	for i, r := range refs {
		u := *r.Url
		if seen[u] {
			t.Fatalf("refs[%d] URL 重复（最新块残留）: %s %s", i, r.Title, u)
		}
		seen[u] = true
	}
	// 头部不残留任何「尾部新章」最新块条目
	for i, r := range refs[:tailDup] {
		if strings.Contains(r.Title, "尾部新章") {
			t.Fatalf("refs[%d] 残留最新块条目: %s", i, r.Title)
		}
	}
	// 尾部应正好是顶替后的全集末 3 条（升序 10006..10008）
	for k, want := range []string{"第10006章", "第10007章", "第10008章"} {
		idx := maxChapterRefs - tailDup + k
		if !strings.HasPrefix(refs[idx].Title, want) {
			t.Fatalf("refs[%d] 应为 %s（顶替条目按 DOM 序追加尾部），got %s", idx, want, refs[idx].Title)
		}
	}
}

// 中等目录（<上限）行为不变：全集升序原样、最新块被去重消除、总量=去重后全集数。
func TestExtractChapterRefsDedupBelowCapUnchanged(t *testing.T) {
	doc := buildDualBlockDoc(t, 500, 2)
	rule := map[string]string{"chapterLinkSelector": ".listmain dl dd a"}
	warnings := []string{}
	refs := extractChapterRefs(doc, rule, "https://t.example/book/1/", &warnings)
	if len(refs) != 500 {
		t.Fatalf("去重后应恰为全集 500 条，got %d", len(refs))
	}
	if !strings.HasPrefix(refs[0].Title, "第1章") {
		t.Fatalf("头部应为第1章，got %s", refs[0].Title)
	}
	if !strings.HasPrefix(refs[499].Title, "第500章") {
		t.Fatalf("尾部应为第500章，got %s", refs[499].Title)
	}
}

// 修复②：chapterListApi 倒序 JSON 目录（ixdzs8 clist 实测形态）经 extractBookBudgeted
// 全链路应按编号升序采用。
func TestExtractBookApiTocSorted(t *testing.T) {
	disableImpersonateForTest(t)
	entries := make([]string, 0, 20)
	for no := 20; no >= 1; no-- { // 最新章在前（倒序）
		entries = append(entries, fmt.Sprintf(`{"title":"第%d章 接口章","ordernum":%d}`, no, no))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":[` + strings.Join(entries, ",") + `]}`))
	}))
	defer srv.Close()
	savedPrivate, savedClient := allowPrivate, tocHTTPClient
	allowPrivate = true
	tocHTTPClient = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}}
	defer func() { allowPrivate, tocHTTPClient = savedPrivate, savedClient }()

	bookHTML := `<html><body><input id="bid" value="42">` +
		`<ul class="u-chapter"><li><a href="/read/42/p0.html">占位</a></li></ul></body></html>`
	doc, _ := goquery.NewDocumentFromReader(strings.NewReader(bookHTML))
	apiCfg := `{"url":"/clist/","method":"POST","body":"bid={bookId}","bookIdSelector":"#bid@value",` +
		`"titleField":"title","orderField":"ordernum","listPath":"data","urlTemplate":"/read/{bookId}/p{order}.html"}`
	rule := map[string]string{
		"chapterLinkSelector": ".u-chapter li a",
		"chapterListApi":      apiCfg,
	}
	warnings := []string{}
	bd := extractBookBudgeted(doc, rule, srv.URL+"/read/42/", &warnings, 0)
	if len(bd.Chapters) != 20 {
		t.Fatalf("API 目录 20 条应优于书页内嵌 1 条被采用，got %d，warnings=%v", len(bd.Chapters), warnings)
	}
	if !strings.HasPrefix(bd.Chapters[0].Title, "第1章") {
		t.Fatalf("API 倒序目录应被编号排序为升序（旧逻辑此处是「第20章」），got %s", bd.Chapters[0].Title)
	}
	if !strings.HasPrefix(bd.Chapters[19].Title, "第20章") {
		t.Fatalf("尾部应为第20章，got %s", bd.Chapters[19].Title)
	}
}

// 规则加固锁定（rule13 huangjinwu）：bookRule.excludeSelector 剔除「最新章节」区块——
// 该站书页 3 个同名 .chapter-list 容器（最新块倒序 / 正文目录升序 / 推荐位书链接），
// 且两个目录 ul 的 id 同为 chapterList（站方模板 bug），区分特征只有前置 h2 文本。
// 锁定：excludeSelector 命中且仅命中最新块容器，正文目录完整保留。
func TestHuangjinwuExcludeLatestSectionShape(t *testing.T) {
	html := `<html><body>
	<div class="main-content"><div class="container"><div class="detail-content">
	<div class="detail-section"><h2 class="detail-section-title">作品简介</h2></div>
	<div class="detail-section"><h2 class="detail-section-title">最新章节</h2>
	  <ul id="chapterList" class="chapter-list">
	    <li><a href="/novel/1/9003">第9003章 最新一</a></li>
	    <li><a href="/novel/1/9002">第9002章 最新二</a></li>
	  </ul></div>
	<div class="detail-section"><h2 class="detail-section-title">章节目录共9003章</h2>
	  <ul id="chapterList" class="chapter-list">
	    <li><a href="/novel/1/1">第1章 序</a></li>
	    <li><a href="/novel/1/2">第2章 报到</a></li>
	  </ul></div>
	</div></div></div>
	<div class="detail-section ebook-more-ebooks">
	  <ul class="chapter-list chapter-list--all">
	    <li><a href="/novel/57958">《急婚慢爱》作者：沉思良久</a></li>
	  </ul></div>
	</body></html>`
	doc, _ := goquery.NewDocumentFromReader(strings.NewReader(html))
	rule := map[string]string{
		"chapterLinkSelector": ".chapter-list li a",
		"excludeSelector":     "div.detail-section:has(h2:contains(最新章节)) ul.chapter-list",
	}
	warnings := []string{}
	// 生产路径：excludeSelector 的节点移除在 extractBookBudgeted（removeExcluded）内，
	// extractChapterRefs 只消费删减后的文档树
	bd := extractBookBudgeted(doc, rule, "https://t.example/novel/1", &warnings, 0)
	titles := make([]string, 0, len(bd.Chapters))
	for _, r := range bd.Chapters {
		titles = append(titles, r.Title)
	}
	for _, want := range []string{"第1章 序", "第2章 报到"} {
		found := false
		for _, g := range titles {
			if strings.HasPrefix(g, want) {
				found = true
			}
		}
		if !found {
			t.Fatalf("正文目录应完整保留（%s 缺失）, refs=%v, warnings=%v", want, titles, warnings)
		}
	}
	for _, g := range titles {
		if strings.Contains(g, "最新一") || strings.Contains(g, "最新二") {
			t.Fatalf("最新块条目应被 excludeSelector 剔除，got %s（warnings=%v）", g, warnings)
		}
	}
	for _, g := range titles {
		if strings.Contains(g, "作者：沉思良久") {
			t.Fatalf("推荐位条目不应混入（R186 正则兜底）: %s", g)
		}
	}
}
