/**
 * backend-go —— 采集 worker 共享类型。
 *
 * TS 源：src/lib/scrape/types.ts（TaskRecord/BookData/ListItem/ChapterData/LoadedRule/ChapterRef）
 *
 * 移植差异（诚实标注）：
 * - TS 可空字段（url/cover/nextUrl/catalogUrl: string|null）→ Go 零值 ""（normalizeRefs/
 *   cover 正则/分页判断均以空串为「无」判据，语义等价）
 * - BookData.chapterCount 引擎可能缺省 → *int（shapeBook 时回填 len(chapters)，对齐
 *   TS typeof !== 'number' 分支）
 * - ChapterRef.url 在 TS 侧为 string|null，引擎 JSON null → Go ""
 * - 引擎 JSON 字段名与 TS 完全一致：title/author/description/cover/status/category/
 *   chapterCount/chapters[].title/.url/catalogUrl/nextUrl/paragraphs/wordCount
 */
package main

// RuleMap 规则映射（与 TS Record<string, string> 同义）
type RuleMap = map[string]string

// LoadedRule 运行时清洗后的规则对象
type LoadedRule struct {
	Name        string // 规则名（仅日志展示）
	Charset     string // 目标站字符集（""=auto）
	Proxy       string // 站点级出口代理（""=直连）
	InsecureTLS bool   // 跳过目标站 TLS 证书校验（自签/裸 IP 站点）
	MinTier     int    // R119: 规则级策略分层下限（0=全链；3=仅重渲染层，JS 渲染站）
	Cookies     string // Task 53: 规则级静态 cookie 底座（"k=v; k2=v2"，人工过验会话；""=无）
	// P3-2: 规则级镜像入口（parseMirrorHosts 规范化后；空=无镜像走主域）。
	// 仅 Phase2 章节填充消费（mirrorRotator 换域）；列表/书页阶段恒走主域
	//（canonical URL 语义：FillRows/骨架行存主域，断点续采与目录 diff 不受影响）
	Mirrors     []mirrorHost
	ListRule    RuleMap
	BookRule    RuleMap
	ChapterRule RuleMap

	// R199（关关 9.3.8B5 REA 移植）：规则级错误页特征——每规则显式声明「错误页长
	// 什么样」的策展正则，三阶段各自独立（对齐关关 NovelErr/PubIndexErr/PubContentErr：
	// info=书页不存在/list=目录错误/chapter=正文无效）。engineRuleBody 并入 rule 映射
	// 透传引擎，引擎 fetch 后先验特征再抽取，命中即该阶段失败（200+ok:false，
	// error=「规则错误页命中」——isErrPageErrText 分类契约词根）。空配置=无检测。
	ErrPage ErrPageRules
}

// ErrPageRules R199: 规则级错误页特征契约（JSON 形态 {"list"/"info"/"chapter":[正则...]}）。
type ErrPageRules struct {
	List    []string `json:"list,omitempty"`    // 列表/目录页错误特征（PubIndexErr 同类）
	Info    []string `json:"info,omitempty"`    // 书页不存在特征（NovelErr 同类）
	Chapter []string `json:"chapter,omitempty"` // 正文页无效特征（PubContentErr 同类）
}

// Empty 空配置判定（engineRuleBody 快路径：空时不改写 rule 映射，行为与旧版逐字节一致）
func (e ErrPageRules) Empty() bool {
	return len(e.List) == 0 && len(e.Info) == 0 && len(e.Chapter) == 0
}

// toMap 装配端/API 出参形态（空阶段省略，空配置返回空对象）
func (e ErrPageRules) toMap() map[string]any {
	m := map[string]any{}
	if len(e.List) > 0 {
		m["list"] = e.List
	}
	if len(e.Info) > 0 {
		m["info"] = e.Info
	}
	if len(e.Chapter) > 0 {
		m["chapter"] = e.Chapter
	}
	return m
}

// ChapterRef 书页/目录页提取出的章节链接
type ChapterRef struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}

// BookData 引擎 /api/test（bookRule）返回的书籍数据
type BookData struct {
	Title        string       `json:"title"`
	Author       string       `json:"author"`
	Description  string       `json:"description"`
	Cover        string       `json:"cover"`
	Status       string       `json:"status"`
	Category     string       `json:"category"`
	ChapterCount *int         `json:"chapterCount"`
	Chapters     []ChapterRef `json:"chapters"`
	CatalogURL   string       `json:"catalogUrl"`
	// R82：目录分页页 URL（规则键 chapterListPaginationSelector 命中锚，引擎已去重保序
	// 并转绝对 URL）。分页目录站（biquge2023 系实测 xinjianpan）书页只内嵌第一页章节，
	// 全量目录按 list-1.html…list-N.html 分页承载——walker 逐页跟随补全
	TocPages []string `json:"tocPages"`
}

// ListItem 列表页条目
type ListItem struct {
	Title    string `json:"title"`
	URL      string `json:"url"`
	Author   string `json:"author"`
	Category string `json:"category"`
}

// ChapterData 引擎 /api/chapter 返回的章节数据
type ChapterData struct {
	Title      string   `json:"title"`
	Content    string   `json:"content"`
	Paragraphs []string `json:"paragraphs"`
	WordCount  int      `json:"wordCount"`
	NextURL    string   `json:"nextUrl"`
}

// TaskRecord 任务记录的业务字段子集（ScrapeTask 行）
type TaskRecord struct {
	ID        int
	Mode      string // single | list | idrange
	TargetURL string
	Pages     int
	RuleID    *int // null = 未使用规则
	// R104: 范围采集起止页（0=未设置）。TargetURL 含 {page} 占位符时每页 URL =
	// 占位符替换为页码；未含时仍走规则 paginationTemplate/猜测变体。
	PageFrom int
	PageTo   int
	// R200（关关 GetIds 同类）：ID 遍历模式区间（mode=idrange 专用）。TargetURL 含
	// {id} 占位符时每本书页 URL = 占位符替换为 ID，区间 [idFrom,idTo] 逐个探活；
	// 0=未设置（非 idrange 模式恒 0）。断点续采/增量语义：resume/重发重扫全区间，
	// 骨架 upsert 幂等 + tocFastSkip 窗口快进已采书，成本可控（关关 GetSinceId
	// 「自断点后遍历」的等价实现，且不漏 ID 空洞后补的书）。
	IdFrom int
	IdTo   int
}

// TaskFlushFields Run.Flush 可写回的任务进度字段（全部为 ScrapeTask 标量列；
// 指针 nil = 不写该列，对齐 TS TaskFlushFields 可选字段语义）
type TaskFlushFields struct {
	Done          *int
	Total         *int
	ChaptersDone  *int
	ChaptersTotal *int
	Created       *int
	Updated       *int
	Chapters      *int
}

// refPair 归一化后的章节行（title→URL；Phase 1/2 间传递）
type refPair struct {
	Title string
	URL   string
}

// fillPlan Phase 2 单书填充计划：书页 referer + 待填充行
type fillPlan struct {
	Referer string
	Rows    []refPair
}
