/**
 * 通用工具：JSON 响应（CORS/无 HTML 转义）/ 请求体限量解析 / 目标 URL 校验 / 规则白名单清洗 /
 * referer/proxy 参数解析 / 超时钳制。（移植自 handlers.ts 通用工具段 + strategies/index.ts clampTimeout）
 */
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// ==================== JSON 响应 ====================

func corsHeader(k string) string {
	switch k {
	case "methods":
		return "GET,POST,OPTIONS"
	case "headers":
		return "content-type"
	}
	return ""
}

// corsOriginFor E24（61-R18）安全收口：CORS 允许源从通配 `*` 收敛为 loopback 白名单。
// 威胁面：引擎仅绑 127.0.0.1:3030，但任意网页中的 JS 可对受害者本机 localhost:3030
// 发起跨域 fetch 并凭 `*` 读取响应——引擎虽已内置 SSRF 防护（私网/链路本地目标全拦），
// 仍可被当「匿名公共代理」消耗带宽/IP 信誉。收敛后：仅 localhost/127.0.0.1/[::1] 源
// （本机页面调试场景）回显允许，其余源不回 ACAO（浏览器拦截读取；backend 为服务间
// 直连不发 Origin，CORS 头本就无意义，集成零影响）。
func corsOriginFor(origin string) string {
	if origin == "" {
		return ""
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return ""
	}
	switch strings.ToLower(u.Hostname()) {
	case "localhost", "127.0.0.1", "::1":
		return origin
	}
	return ""
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	// E24: ACAO 不再无条件通配——由 route() 入口按请求 Origin 判定（见 corsOriginFor）
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false) // 对齐 JSON.stringify：不转义 <>&（正文/html 调试字段可读）
	_ = enc.Encode(data)
}

func failJSON(w http.ResponseWriter, errMsg string, detail any, status int) {
	writeJSON(w, status, map[string]any{"error": errMsg, "detail": detail})
}

// ==================== 请求体解析（上限 1MB，对齐 parseBody 语义） ====================

const maxBodyBytes = 1_048_576

// parseBody 读取并解析 JSON 对象请求体；声明长度超限直接拒绝，无声明长度时流式限量。
// 失败一律返回 nil（调用方回「请求体错误」），与 TS 版返回 null 语义一致。
func parseBody(w http.ResponseWriter, r *http.Request) map[string]any {
	declared := r.Header.Get("Content-Length")
	if declared != "" {
		if n, err := strconv.Atoi(declared); err == nil && n > maxBodyBytes {
			return nil
		}
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	dec := json.NewDecoder(r.Body)
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil
	}
	if obj, ok := v.(map[string]any); ok {
		return obj
	}
	return nil
}

// ==================== 目标 URL 校验（parseTarget） ====================

type targetResult struct {
	ok  bool
	url *url.URL
	msg string
}

func parseTarget(raw any) targetResult {
	s, ok := raw.(string)
	if !ok || strings.TrimSpace(s) == "" {
		return targetResult{msg: "缺少 url 参数"}
	}
	s = strings.TrimSpace(s)
	u, err := url.Parse(s)
	if err != nil {
		return targetResult{msg: "URL 无法解析: " + truncateStr(s, 200)}
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return targetResult{msg: "仅支持 http/https 协议（收到 " + u.Scheme + "）"}
	}
	if u.Host == "" {
		return targetResult{msg: "URL 缺少主机名: " + truncateStr(s, 200)}
	}
	if !privateHostAllowed() && isPrivateHost(u.Hostname()) {
		return targetResult{msg: "拒绝访问内网/本机地址（SSRF 防护）。如确有需要请设置环境变量 SCRAPER_ALLOW_PRIVATE=1"}
	}
	return targetResult{ok: true, url: u}
}

// ==================== 规则白名单清洗（sanitizeRule） ====================

var listKeys = []string{"itemSelector", "titleSelector", "linkSelector", "authorSelector", "categorySelector"}
var bookKeys = []string{
	"titleSelector", "authorSelector", "descriptionSelector", "coverSelector",
	"statusSelector", "categorySelector", "chapterLinkSelector", "chapterTitleSelector",
	"catalogLinkSelector", "excludeSelector", "chapterListApi",
	// R82：目录分页链接选择器（a.morechapter 等），命中锚的 URL 作 BookData.TocPages 透出
	"chapterListPaginationSelector",
	// R103：HTML 片段全量目录接口模板（/ajax_novels/chapterlist/{bookId}.html 形态），
	// 展开后并入 TocPages 交目录 walker 跟随（extract.go expandTocHtmlApi）
	"chapterListHtmlApiTemplate",
	// chapterTitleSelector 特殊关键字 "ownText"：锚点直接文本（legado 书源 chapterName=ownText
	// 语义，剥离内嵌站方标记如 <i class="red"> [免费]</i>；selectors.go ownTextOf 实现）
}
var chapterKeys = []string{"titleSelector", "contentSelector", "nextSelector", "excludeSelector",
	// R141：章节正文 JSON API（书海阁 washai 形态——正文由同源 AJAX 端点下发 contentHtml，
	// HTML 章节页无正文；配置为 JSON 字符串，1200 上限理由同 chapterListApi）
	"chapterContentApi"}

func sanitizeRule(keys []string, raw any) map[string]string {
	out := map[string]string{}
	if raw == nil {
		return out
	}
	m, ok := raw.(map[string]any)
	if !ok {
		return out
	}
	for _, k := range keys {
		if v, ok := m[k].(string); ok {
			t := strings.TrimSpace(v)
			if t == "" {
				continue
			}
			// chapterListApi / chapterContentApi 为 JSON 配置字符串（url/字段名/模板等十几字段），
			// 普通选择器 300 字符不够用
			capLen := 300
			if k == "chapterListApi" || k == "chapterContentApi" {
				capLen = 1200
			}
			out[k] = truncateStr(t, capLen)
		}
	}
	return out
}

// ruleMapKeys 已删除（Task 46-a 清理：无调用点的死代码）

// ==================== 规则级错误页特征（R199，关关 9.3.8B5 REA 移植） ====================
//
// 关关契约（Rules/*.xml RuleConfigInfo）：每规则显式声明三类错误页特征——NovelErr（书页
// 不存在）/ PubIndexErr（目录/列表错误）/ PubContentErr（正文页无效），fetch 后先验特征
// 再抽取，命中即判该阶段失败。我方对应映射：errPage.info / errPage.list / errPage.chapter。
//
// 定位边界（与既有三层通用检测互斥不重叠）：challenge.go 四层检测管「通用挑战/WAF 壳」；
// softBlock 档案管「200 空壳」（提取全空的统计形态）；本层只装「站点特有人工策展」的
// 确定性错误页（软 404/内容已删/防采集提示页——页面结构完整、通用检测全过、但内容层
// 是错误页）。空配置=无检测，全部存量规则行为不变。
//
// 请求形态：errPage 键挂 rule 映射——/api/test 在 rule 包装层（{listRule:…, errPage:…}），
// /api/chapter 在扁平 chapterRule 层（backend engineRuleBody 统一挂载，sanitizeRule 只取
// 已知键不冲突，故须在 sanitize 前从原始 map 读取）。

// errPageMaxPerStage 单阶段特征上限（backend 保存端/装载端同口径）
const errPageMaxPerStage = 16

// errPageMaxPatternRunes 单条特征长度上限（策展正则无需长；RE2 线性复杂度无回溯风险）
const errPageMaxPatternRunes = 256

// errPageRules 编译后的三阶段特征集（nil 切片=该阶段无检测）
type errPageRules struct {
	list    []*regexp.Regexp // 列表/目录页（PubIndexErr 同类）
	info    []*regexp.Regexp // 书页（NovelErr 同类）
	chapter []*regexp.Regexp // 正文页（PubContentErr 同类）
}

// parseErrPageRules 从 rule 映射读 errPage 键并编译。防御口径：坏特征绝不拖垮请求——
// 非对象/类型错静默跳过；单条非字符串/超长截断/非法正则跳过并收集警告透传 warnings
// （策展错误在调用方可观测）；每阶段超限截断。
func parseErrPageRules(ruleMap any) (errPageRules, []string) {
	var out errPageRules
	warns := []string{}
	m, ok := ruleMap.(map[string]any)
	if !ok {
		return out, warns
	}
	raw, ok := m["errPage"].(map[string]any)
	if !ok {
		return out, warns
	}
	compileStage := func(stage string, dst *[]*regexp.Regexp) {
		arr, ok := raw[stage].([]any)
		if !ok {
			return
		}
		for i, p := range arr {
			if len(*dst) >= errPageMaxPerStage {
				warns = append(warns, fmt.Sprintf("errPage.%s 特征超过 %d 条上限，其余忽略", stage, errPageMaxPerStage))
				break
			}
			s, ok := p.(string)
			if !ok {
				warns = append(warns, fmt.Sprintf("errPage.%s 第 %d 条非字符串，跳过", stage, i+1))
				continue
			}
			s = strings.TrimSpace(s)
			if s == "" {
				continue
			}
			if len([]rune(s)) > errPageMaxPatternRunes {
				s = string([]rune(s)[:errPageMaxPatternRunes])
				warns = append(warns, fmt.Sprintf("errPage.%s 第 %d 条超长截断至 %d rune", stage, i+1, errPageMaxPatternRunes))
			}
			re, err := regexp.Compile("(?i)" + s)
			if err != nil {
				warns = append(warns, fmt.Sprintf("errPage.%s 第 %d 条正则非法（%s），跳过", stage, i+1, truncateStr(err.Error(), 80)))
				continue
			}
			*dst = append(*dst, re)
		}
	}
	compileStage("list", &out.list)
	compileStage("info", &out.info)
	compileStage("chapter", &out.chapter)
	return out, warns
}

// matchErrPage 对页面 HTML 逐条匹配（(?i) 编译时注入），返回首个命中的特征原文；
// 无命中返回 ""。调用方按「命中即该阶段失败」消费（关关先验错误页再抽取语义——
// 杜绝错误页上的垃圾链接/标题被选择器误吸入库）。
func matchErrPage(pats []*regexp.Regexp, html string) string {
	if len(pats) == 0 || html == "" {
		return ""
	}
	for _, re := range pats {
		if re.MatchString(html) {
			return strings.TrimPrefix(re.String(), "(?i)")
		}
	}
	return ""
}

// ==================== 字段解析工具 ====================

func strField(v any, maxLen int) string {
	s, ok := v.(string)
	if !ok || strings.TrimSpace(s) == "" {
		return ""
	}
	return truncateStr(strings.TrimSpace(s), maxLen)
}

func truncateStr(s string, n int) string {
	if len(s) <= n {
		return s
	}
	// 按字符截断（近似 TS 的 String.slice 语义，避免切出半个 UTF-8 序列）
	runes := []rune(s)
	if len(runes) <= n {
		return s
	}
	return string(runes[:n])
}

// parseReferer 仅接受合法 http(s) URL（≤2048 字符），非法/缺失返回空串（= TS null）
func parseReferer(raw any) string {
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 2048 {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return u.String()
}

// parseProxy 站点级出口代理解析：逗号分隔多个代理（故障轮换），
// 仅接受 http/https/socks5/socks5h/socks4 形态 URL（合计 ≤1024 字符）。
// 注意：socks4 在 Go 传输层不支持（见文件头差异说明），校验放行但使用时按普通失败降级直连。
func parseProxy(raw any) string {
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 1024 {
		return ""
	}
	parts := strings.Split(s, ",")
	var okParts []string
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		u, err := url.Parse(p)
		if err != nil || u.Host == "" {
			return ""
		}
		switch u.Scheme {
		case "http", "https", "socks5", "socks5h", "socks4":
			okParts = append(okParts, p)
		default:
			return ""
		}
	}
	return strings.Join(okParts, ",")
}

// ==================== waitSelector 安全过滤（R120） ====================

// cssSafeWaitSelector waitSelector 透传安全性过滤：引擎 pickText 规则 DSL 的专有语法
// （:contains() 文本锚 / aref 属性 DSL / ownText 关键字等）对 Playwright
// wait_for_selector 非法——此类选择器不透传（返回 ""= cloak 不等待，行为与旧版一致）；
// 纯 CSS（pilishuwu li.rank-item / div.read-content 等）原样放行。长度钳 256。
func cssSafeWaitSelector(s string) string {
	sel := strings.TrimSpace(s)
	if sel == "" || len(sel) > 256 {
		return ""
	}
	low := strings.ToLower(sel)
	for _, tok := range []string{":contains(", "aref", "owntext", "text(", "@style", "attr("} {
		if strings.Contains(low, tok) {
			return ""
		}
	}
	return sel
}

// ==================== 超时钳制（clampTimeout） ====================

// clampIntField R119: JSON 数值字段的安全钳取（缺省/非法/越界 → [lo,hi] 内收敛，
// 缺省 = lo）。与 clampTimeout 同思路但语义为「可选配置项」：缺失/类型不符返回 lo
// （minTier 语义=0 全链默认，无行为变化），字符串数字容忍（与 clampTimeout 口径一致）。
func clampIntField(v any, lo, hi int) int {
	// R131（staticcheck SA4006）：零值改 var——switch 两非 default 分支均先赋值后读
	var n float64
	switch x := v.(type) {
	case float64:
		n = x
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		if err != nil {
			return lo
		}
		n = f
	default:
		return lo
	}
	if n != n { // NaN
		return lo
	}
	if n < float64(lo) {
		return lo
	}
	if n > float64(hi) {
		return hi
	}
	return int(n)
}

func clampTimeout(ms any) int {
	var n float64
	switch v := ms.(type) {
	case float64:
		n = v
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64) // Task 34 (P3-10): 带空白的 " 3000" 不再静默落 20s 默认
		if err != nil {
			return 20_000
		}
		n = f
	default:
		return 20_000
	}
	if n != n { // NaN
		return 20_000
	}
	// Task 33-a: ±Inf（字符串 "inf"/"1e999" 可被 ParseFloat 接受）时 int(n) 是实现定义
	// 转换（amd64 得 MinInt64），行为悬在未定义边缘；显式按量级守卫拒绝走默认值。
	if n > 1e15 || n < -1e15 {
		return 20_000
	}
	iv := int(n)
	if iv < 2_000 {
		return 2_000
	}
	if iv > 60_000 {
		return 60_000
	}
	return iv
}

// ==================== 软 404 判定（handleChapter 质量哨兵用） ====================

var (
	soft404TitleRe   = regexp.MustCompile(`(?i)404|not\s*found|不存在|找不到|已删除|无法访问|访问出错|页面出错|加载失败`)
	chapterNumPrefix = regexp.MustCompile(`^第\s*[0-9〇零一二两三四五六七八九十百千万]`)
)

// ==================== URL 工具 ====================

// urlJoin 等价 new URL(ref, base)：相对引用解析；失败返回 nil
func urlJoin(ref, base string) *url.URL {
	b, err := url.Parse(base)
	if err != nil || b.Host == "" && b.Scheme == "" {
		// base 本身无法解析时，尝试直接解析 ref
		u, err2 := url.Parse(ref)
		if err2 != nil {
			return nil
		}
		return u
	}
	u, err := b.Parse(ref)
	if err != nil {
		return nil
	}
	return u
}

// urlParse 包装 net/url.Parse（供各模块统一入口）
func urlParse(raw string) (*url.URL, error) { return url.Parse(raw) }

// hostOf 取 URL 的 host（含端口；解析失败时原样返回，供限速 key 使用）。
// Task 34 (P3-9): 统一小写——host 键同时用作限速槽/cookie 桶/健康度/亲和缓存的 key，
// 大小写变体（http://Example.COM）会分裂出独立条目，1.2s 合规限速被稀释。
func hostOf(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return strings.ToLower(rawURL)
	}
	return strings.ToLower(u.Host)
}
