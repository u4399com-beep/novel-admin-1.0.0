/**
 * goquery 规则提取器（逐行移植自 extract/extract.ts）：把 ListRule / BookRule / ChapterRule
 * 应用到已解码的 HTML 上。
 *
 * 约定：
 * - 规则缺失时使用内置启发式候选，并在 warnings 中明确标注；
 * - 正文清洗：容器级去 script/style/广告链接/站点水印行（content.go）、行级噪声统一清洗（cleanx.go），
 *   噪声行占比过高时向 warnings 提示 contentSelector 可能命中了导航/广告容器；
 * - 链接按 URL+标题去重（去重忽略锚点）；同 URL 重复时保留后出现者（最新章节跳转链接
 *   先于真实目录出现，保留后位避免目录首行被跳转链接占据——novel#147-158 章序错乱修复语义）。
 */
package main

import (
        "regexp"
        "strconv"
        "strings"

        "github.com/PuerkitoBio/goquery"
)

const maxListItems = 500

// 单次目录提取的章节引用上限（对齐 worker 单本上限 10000；引擎层不得先于 worker 静默丢章）
const maxChapterRefs = 10000

// 目录页噪声按钮/导航文案（trim 后全等才算）：源站书页顶部常有「立即阅读」等按钮指向第一章 URL、
// 「第N章」形式的最新章节跳转链接指向末章 URL。只用精确全等不用子串，避免误伤真实章节标题。
var noiseTocTitles = map[string]bool{
        "立即阅读": true, "开始阅读": true, "点击阅读": true, "进入阅读": true, "继续阅读": true, "全文阅读": true, "免费阅读": true,
        "无弹窗阅读": true, "最新章节": true, "最新章节列表": true, "查看目录": true, "章节目录": true, "全部目录": true, "目录": true,
        "书签": true, "加入书签": true, "上一章": true, "下一章": true, "上一页": true, "下一页": true, "推荐票": true, "投推荐票": true,
}

func isNoiseTocTitle(title string) bool {
        return noiseTocTitles[trimJSSpace(title)]
}

// defaultTocPaginationSelectors R96（分页能力防回退）：规则未配置
// chapterListPaginationSelector 时内置机会性目录分页发现集合。
// 来源：R94 xinjianpan/ggd66 实测修复集（.pagelink a/.pagination a/.pagination-list a/
// a.morechapter/#pages a/.pageLink a）+ huangjinwu 实测（.pagination-list a）+
// biquge 系常见分页容器（.pagelist/#pagelist/.pageNav/.page-nav/.pagebar）+
// 文本锚兜底（a:contains(下一页)，繁体站点下一頁）。
// 安全性：命中锚仅为「候选」——worker walker 的 visited 去重/页数上限/REPLACE 语义
// （walker 结果章节数必须多于书页内嵌才替换）保证误锚与噪声页无实害。
var defaultTocPaginationSelectors = []string{
        "a.morechapter",
        ".pagelink a", ".pageLink a", ".pagination a", ".pagination-list a",
        ".pagelist a", "#pages a", "#pagelist a", "#page_bar a", "#pagebar a",
        ".pageNav a", ".page-nav a", ".pagebar a", ".page_bar a",
        "a:contains(下一页)", "a:contains(下一頁)",
}

// R82（目录分页修复①）：biquge2023 系模板的 JS 混淆锚——目录分页页（list-N.html）
// 章节锚形如 <a href="javascript:;" onclick="location.href='/txt/xx/ab7.html'" title=..>，
// 仅看 href 会整页提 0 章（实测 xinjianpan list-2.html 99 条全混淆）。
// reOnclickHref 匹配 onclick 内 location.href='...' 赋值目标（含 window.location.href）。
var reOnclickHref = regexp.MustCompile(`(?i)location(?:\.href)?\s*=\s*['"]([^'"]+)['"]`)

// effectiveAnchorHref 锚点有效 URL：href 为空/#/javascript: 时回退 onclick 内
// location.href='...' 赋值目标；正常 href 原样返回（不覆盖真实链接）。
func effectiveAnchorHref(a *goquery.Selection) string {
        h := strings.TrimSpace(a.AttrOr("href", ""))
        lh := strings.ToLower(h)
        if h != "" && lh != "#" && !strings.HasPrefix(lh, "javascript:") {
                return h
        }
        if oc := a.AttrOr("onclick", ""); oc != "" {
                if m := reOnclickHref.FindStringSubmatch(oc); m != nil {
                        return strings.TrimSpace(m[1])
                }
        }
        return h
}

const maxDescriptionChars = 2000
const maxTitleChars = 200

// 站标/全站样板文本：出现在标题候选中即视为命中站标而非真实标题
var reBoilerplateTitle = regexp.MustCompile(`站内搜索|快速找到你想要的|TXT电子书|TXT下载|全本TXT|电子书免费下载|电子书下载地址`)

// pickTitle 标题选择器逐个尝试，跳过命中站标样板的候选
func pickTitle(s *goquery.Selection, selectors []string) string {
        for _, raw := range selectors {
                t := pickText(s, []string{raw})
                if t != "" && !reBoilerplateTitle.MatchString(t) {
                        return t
                }
        }
        return ""
}

var (
        reTxtDownload   = regexp.MustCompile(`(?i)txt下载|全本txt|电子书下载`)
        reStripDownload = regexp.MustCompile(`(?i)txt下载|全本txt|电子书下载|最新章节`)
        // 杰奇系 h1 样板后缀（整词后缀且剥后仍非空才生效）
        // R132: +在线阅读（实测 iqxsw 列表项标题「苏信赵凌一剑霸天最新章节在线阅读」入库残留）
        // R132: 「无弹窗」尾缀独立可选（书 635「苏信赵凌免费阅读无弹窗」——旧词表要求后跟「阅读」
        //        致剥不掉）。⚠ RE2 语义坑：`阅读?` 尾缀可选在 (?:...)+$ 迭代下不回跳（实测
        //        「X无弹窗」不命中），必须写显式分组 `(?:阅读)?`（实验锁定，见 audit_r132_test）。
        reSeoSuffix = regexp.MustCompile(`(?i)(?:\s*(?:最新章节(?:列表)?|全文阅读|全本阅读|免费阅读|无弹窗(?:广告)?(?:全文|免费)?(?:阅读)?|无广告阅读|笔趣阁|顶点小说|无错小说|txt下载|全本txt|在线阅读|完整版|无删减版|精校版|完结版|全文|全本|全集|正版))+$`)
        // reSeoMarker 「小说」尾缀保守判定的样板标记（任意位置命中即视标题为 SEO 拼接形态）
        reSeoMarker  = regexp.MustCompile(`(?i)最新章节|免费阅读|全文阅读|在线阅读|无弹窗|笔趣阁|完整版|txt下载`)
        reAuthorTail = regexp.MustCompile(`(?i)作者[:：][^《》]{1,30}$`)
        reBookTitle  = regexp.MustCompile(`^《(.+?)》$`)
)

// cleanBookTitle 清理书籍标题：剥《》书名号、下载站样板、SEO 后缀、作者尾巴
func cleanBookTitle(t string) string {
        s := trimJSSpace(t)
        if s == "" {
                return ""
        }
        origTitle := s // R133:「小说」保守剥的 marker 判定基准（剥前原貌）
        if reTxtDownload.MatchString(s) {
                // 仅当存在下载站样板词时才按分隔符拆段，避免误伤含「_/-」的正常书名
                seg := strings.SplitN(s, "_", 2)[0]
                if idx := strings.IndexAny(seg, "|｜"); idx >= 0 {
                        seg = seg[:idx]
                }
                seg = trimJSSpace(seg)
                if seg != "" {
                        s = seg
                }
                s = trimJSSpace(reStripDownload.ReplaceAllString(s, ""))
        }
        // 剥杰奇系 h1 常见样板后缀（如「葬神棺全文阅读」「XX最新章节列表」）；剥后仍非空才生效
        stripped := trimJSSpace(reSeoSuffix.ReplaceAllString(s, ""))
        if stripped != "" && runeLen(stripped) >= 2 {
                s = stripped
        }
        // R133: 「小说」尾缀保守剥（实证 iqxsw「苏婳顾北弦小说免费阅读完整版」剥掉
        // 免费阅读/完整版后残留「小说」）。不直接入 reSeoSuffix 词表——《AI写小说》
        // 《写小说》类真书名会被误伤；改为代码级守卫：仅当**原始标题**含其它 SEO 样板词
        // （reSeoMarker 任意位置命中=确认 SEO 拼接形态）时才视「小说」尾为样板。
        // ⚠ marker 必须测原始输入：剥完再测则 SEO 词已被剥掉永远不命中（R133 实测踩坑）。
        if strings.HasSuffix(s, "小说") {
                trimmed := trimJSSpace(strings.TrimSuffix(s, "小说"))
                if trimmed != "" && runeLen(trimmed) >= 2 && reSeoMarker.MatchString(origTitle) {
                        s = trimmed
                }
        }
        // 新模板 h1 内嵌作者行（如 trxsw：h1.f21h 文本 = 「书名作者:某某」）→ 剥「作者:某某」尾巴
        noAuthor := trimJSSpace(reAuthorTail.ReplaceAllString(s, ""))
        if noAuthor != "" && runeLen(noAuthor) >= 2 {
                s = noAuthor
        }
        if m := reBookTitle.FindStringSubmatch(s); m != nil {
                s = m[1]
        }
        return s
}

// cleanDescription 简介清洗：剥模板前缀「关于《书名》：/内容简介：/简介：」与首尾空白
var reDescPrefix = regexp.MustCompile(`^(?:关于[《〈]?.{1,40}?[》〉]?|内容简介|内容提要|作品简介|简介)[:：]\s*`)

// Task 28-a: 尾部 SEO 样板清洗——部分站点（实测 ggd66.com）在简介末尾拼接
// 「《书名》是某某作者精心创作的某某分类，某某站实时更新《书名》最新章节……」固定模板段，
// 长度 60-200 字且总在末尾；命中「《X》是Y精心创作」锚点即截断到末尾（锚点要求书名号+是+人名+精心创作，
// 正常叙事文本几乎不可能命中）。不加 (?s)：pickText 已 collapse 为单行文本，无需跨行匹配。
var reDescBoilerplate = regexp.MustCompile(`《[^》]{1,50}》是.{1,25}精心创作.{0,300}$`)

// Task 41: 简介基础噪声修复（引擎侧第一道；「相关小说：」尾块等**不在引擎侧截断**——
// 编排侧 introx.go 需要完整尾块提取长尾词转 pSEO，引擎先截断则转换无从谈起）：
//   - reDescEntityFix 全角分号实体归一「&#091；」→「&#091;」（源站模板收尾写成全角「；」，
//     decodeResidualEntities 等任何实体解码器都不认，书 67 实证「&#091；轻松军旅&#093；」原样入库）
//   - reDescFFFD 解码残损字符「�」剥除（「【」残臂实证）
//   - reDescBrTag 换行语义标签 <br> → 空格、其余 HTML 标签剥除（书 46 实证「<br />」残留）
var reDescEntityFix = regexp.MustCompile(`&#([xX]?)([0-9a-fA-F]+)[；﹔]`)
var reDescFFFD = regexp.MustCompile(`\x{FFFD}+`)
var reDescBr = regexp.MustCompile(`(?i)<br\s*/?>`)
var reDescTag = regexp.MustCompile(`(?i)</?[a-z][^>]{0,80}>`)

// R132: 转载声明尾注（引擎侧）——同模板站族（blqiuge.cc/biqiuge8.com 等）在简介尾部拼接：
//
//      「 作者：X所写的《Y》无弹窗免费全文阅读为转载作品,章节由网友发布。无弹窗推荐地址：URL」
//
// 全库存量 98 本 Novel.description 实证（同一模板多点命中）。锚点多特征联合：
// 作者标签 + 「所写的《书名》」+ 模板尾特征（转载作品|网友发布），四者缺一不截——
// 叙事简介不可能同时命中全部特征（单提「他所写的《XX》」无作者标签/尾特征则不误伤）。
// 与 backend introReprintRE 同族双侧闭环：引擎挡新数据，backend 回填洗存量。
var reDescReprint = regexp.MustCompile(`\s*作\s*者\s*[:：]\s*.{1,30}所写的《[^》]{1,60}》.{0,100}(?:转载作品|网友发布).{0,80}$`)

// R132b: 尾部「各位书友」推荐语（与 backend introShuyouPromoRE 同族）：
// 「各位书友要是觉得《书名》还不错的话请不要忘记向您QQ群和微博里的朋友推荐哦！」——
// 「QQ群」后跟「和」不带标点，既有 URL/promo 规则均不命中（存量 13 本实证）。
// 锚定「各位书友…推荐」收尾强模板特征。
var reDescShuyou = regexp.MustCompile(`(?s)\s*各位书友.{0,80}推荐[哦！。!~\s]*$`)

// R133: 源站截断容错——「各位书友要是觉得《书名》」样板**起点锚**。源站简介常在样板段
// 中途截断（实证 blqiuge 885《劫天运》简介止于「…《劫天运》还」），旧「…推荐$」尾锚
// 永不命中。样板起点即垃圾起点：命中起点锚则起点到末尾整段截（含截断残段），
// 叙事简介不可能含「各位书友要是觉得《书名》」强模板。可选拉入前置「微博连接：」空占位。
var reDescShuyouTrunc = regexp.MustCompile(`(?s)\s*(?:微博连接[:：]?\s*)?各位书友要是觉得《[^》]{1,60}》.{0,120}$`)

// R133: 「微博连接：/链接：」空占位孤儿尾（杰奇系模板 URL 未拼入，前面样板段被
// 其它规则截断后残留）。
var reDescWeiboOrphan = regexp.MustCompile(`\s*微博(?:连接|链接)[:：]?\s*$`)

// R186: <style> 内联 CSS 文本剥除——goquery .Text() 是 textContent 语义，会连
// <style> 块内的 CSS 文本一起取走。aijjxs/77shuku 模板族书页把 .mdi-* 全套样式
// <style> 内嵌在简介容器里，131+1 本存量简介头部拼入 ~1000 字符 CSS
//（.mdi{line-height:1.85}.mdi-one{…} 实证，含 html.m-night_2 .mdi-fill,html[...]
// 逗号连缀复合选择器形态）。选择器段限 ASCII 词字符/结构符号（空格逗号在内，
// 中文叙事永不出此形态）；块内须含「属性:值」声明签名（半角冒号），任一位置全剥。
// 与 backend introx introCssBlockRE 同族双侧闭环：引擎挡新数据，backend 回填洗存量。
var reDescCssBlock = regexp.MustCompile(`[.#a-zA-Z][\w\-]*(?:[\w\- \t,.:>+~\[\]="'^$|*!()]{0,120})?\{[^{}]{0,300}[a-zA-Z-]{2,20}\s*:\s*[^;{}]{1,100};?[^{}]{0,200}\}`)

// R186: CSS 截断残臂剥除——maxDescriptionChars 截断把 CSS 块拦腰斩断时尾部残留
// 「ze:12px;opacity:1}」形态（缺配对 {，书 955 实证）。要求 ≥2 组「ASCII词:ASCII值」
// 连缀声明（真实 CSS 声明从来成串；中文叙事无半角冒号+ASCII 值连缀形态）。
var reDescCssStub = regexp.MustCompile(`(?:[A-Za-z][\w\-]{0,20}\s*:\s*[\w#%().,\- ]{1,40}[\s;]){2,}\}?`)

// R186: 零宽字符剥除——源站反爬指纹 U+200B/200C/200D/U+FEFF/软连字符 SHY 不可见
// 字符混入简介（全库 7 本 U+200C 实证：仙人状/女帝这条路等），渲染断行/复制/翻译
// 分词全受扰。字符级噪声，任何文本位置无保留价值，全剥。
var reDescZeroWidth = regexp.MustCompile(`[\x{200B}-\x{200D}\x{FEFF}\x{00AD}]`)

// R148: 尾部章节清单块截断（引擎侧，与 backend introx introChapterListRE 同族双侧闭环：
// 引擎挡新数据，backend getDB once 回填洗存量）。源站书页「章节列表」h2 + 章节清单被
// 拼进简介（实证 dzrjk 系 2 本，collapse 后「…鳞毛倮羽介。 章节列表 第1章 黎国巡警
// 第2章 命数五分 …」）。双锚点（UI 标签 + 紧随章节条目，数字集合同 reChapterText）
// 联合才截，叙事简介不含此强模板形态；清单无 pSEO 转换价值，引擎直接截断
// （「相关小说」尾块仍不在引擎侧截——长尾词提取归编排侧，Task 41 分工不变）。
var reDescChapterList = regexp.MustCompile(`(?s)\s*(?:章节列表|章节目录)\s*第[0-9〇零一二两三四五六七八九十百千万]+\s*[章节回卷].*$`)

func cleanDescription(t string) string {
        // R186: 零宽字符最先剥（字符级噪声，防不可见字符干扰后续全部锚点正则匹配）。
        t = reDescZeroWidth.ReplaceAllString(t, "")
        // Task 31-c: 简介残留实体再解码——与正文 cleanContainer 同源缺口（实测 ixdzs8 系
        // 简介以双重转义的 &amp;amp;&amp;amp; 作分隔符，全库 3 本 Novel.description 命中）。
        t = reDescEntityFix.ReplaceAllString(t, `&#${1}${2};`)
        t = decodeResidualEntities(t)
        t = reDescFFFD.ReplaceAllString(t, "")
        t = reDescBr.ReplaceAllString(t, " ")
        t = reDescTag.ReplaceAllString(t, "")
        // R186: <style> 标签壳已被 reDescTag 剥掉，裸 CSS 文本成串——块刀 + 残臂刀
        // （DOM 级剥除在 extractBookBudgeted 已先行，此处兜底非 DOM 提取路径）。
        t = reDescCssBlock.ReplaceAllString(t, "")
        t = reDescCssStub.ReplaceAllString(t, "")
        t = trimJSSpace(reDescPrefix.ReplaceAllString(t, ""))
        // R132: 转载声明尾注截断（先于 boilerplate——两模板可叠加出现，先截长尾）
        t = trimJSSpace(reDescReprint.ReplaceAllString(t, ""))
        // R132b: 「各位书友」推荐语截断（同族下层模板）
        t = trimJSSpace(reDescShuyou.ReplaceAllString(t, ""))
        // R133: 截断容错起点锚（先截长尾，再收孤儿）
        t = trimJSSpace(reDescShuyouTrunc.ReplaceAllString(t, ""))
        t = trimJSSpace(reDescWeiboOrphan.ReplaceAllString(t, ""))
        // R148: 尾部章节清单块截断
        t = trimJSSpace(reDescChapterList.ReplaceAllString(t, ""))
        return trimJSSpace(reDescBoilerplate.ReplaceAllString(t, ""))
}

// stripFieldLabel 分类/状态字段清洗：剥「小说分类：/书籍分类：/分类：/类型：/频道：」等标签前缀
// Task 28-a: 补「书籍」前缀（实测 aijjxs.com 书页输出「书籍分类：穿越小说」，旧正则剥不掉）
var reFieldLabel = regexp.MustCompile(`^(?:(?:小说|书籍))?(?:分类|类型|频道|状态)[:：]\s*`)

func stripFieldLabel(t string) string { return trimJSSpace(reFieldLabel.ReplaceAllString(t, "")) }

// stripAuthorLabel 作者字段清洗：剥「作者：/作 者：/书籍作者：」等标签前缀
var reAuthorLabel = regexp.MustCompile(`(?i)^(?:(?:书籍)?作\s*者\s*[:：]?\s*|(?:author|writer)\s*[:：]?\s*)`)

// R183: TXT 下载站信息块多行塌缩截断——div.s 形态「作者：X<br/>大小：Y<br/>等级：…」
// pickText collapse 后合成单行，前缀剥离后尾部仍挂「大小：/等级：/更新：」等字段词。
// 这些词是 TXT 站信息块标准字段（真实作者名命中概率极低），首个命中即截断；
// idx≥1 守卫防「作者：大小王」类作者名剥成空串（0 位命中=作者名以字段词开头，保留原值）。
var reAuthorNoise = regexp.MustCompile(`(?:大小|等级|更新|点击|字数|状态|类别|下载|推荐|热度)[:：]`)

func stripAuthorLabel(t string) string {
        t = trimJSSpace(reAuthorLabel.ReplaceAllString(t, ""))
        if idx := reAuthorNoise.FindStringIndex(t); idx != nil && idx[0] >= 1 {
                t = trimJSSpace(t[:idx[0]])
        }
        return t
}

// Task 28-a: 占位封面 URL 特征（URL 任意段含这些 token 即视为占位图，不做网络探测）。
// Task 68: 追加 logo——部分站点 og:image 恒指向全站 logo（每本书同一张图，属另类
// 封面-书籍不对应：全库同图），与 nocover 同理拒绝，由渐变 token 兜底
var rePlaceholderCover = regexp.MustCompile(`(?i)(?:nocover|no_cover|nopic|no-img|noimage|no_image|placeholder|zanwu|wufengmian|/logo[._-]|^logo[._-]|[._-]logo[._-])`)

// reGarbageCoverSrc 垃圾封面 URL（R84）：源站模板 bug 实证（ixdzs8 系无封面书返回
// https://img22.ixdzs.com/None——图床域名拼接 Python 风格 None 字面量），恒 404；
// 与 backend sanitizeGarbageCoverSrc（存量清洗）双层闭环，提取层挡新数据。
// 末段精确匹配 none/null/undefined（避免误杀路径中间含这些子串的正常图）。
var reGarbageCoverSrc = regexp.MustCompile(`(?i)/(?:none|null|undefined)(?:[?#].*)?$`)

// coverNoiseContainers 封面候选排除容器（Task 68 封面错位根修）：书页 DOM 常见
// 「推荐书籍/排行/相关书」侧栏与底部推荐块，其内 img 与封面回退选择器（.cover img 等
// 通用类）同形，且可能先于主封面出现在 DOM 序——pickHref 逐选择器取首个命中时会把
// 推荐位书籍的封面误配给本书（用户实测：「封面图和书籍不对应」）。候选命中若祖先链
// 落在这些容器内则跳过，同选择器内取首个干净命中；全部候选被排除 → 返回空串
// （渐变 token 兜底 + coverSrc 补抓通道可重试），绝不回退到被污染候选——错图比无图更糟。
var coverNoiseContainers = []string{
        ".recommend", "#recommend", ".recomm", ".tuijian", "#tuijian",
        ".rank", ".ranking", "#rank", "#ranking", ".ranklist", ".rank_list", ".rank-list",
        ".toplist", ".top-list", ".weeks-hot", ".hot-book", ".hotbook", ".hotbooks",
        ".related", "#related", ".relate", ".xgss", ".xgbooks", ".xg_book",
        ".rec-book", ".reco-book", ".recbox", ".rec_box",
        ".sidebar .bookbox", ".aside .bookbox", "#sidebar .bookbox",
}

// inCoverNoiseContainer 候选节点是否位于封面排除容器（推荐位/排行位）内
func inCoverNoiseContainer(el *goquery.Selection) bool {
        for _, sel := range coverNoiseContainers {
                if el.Closest(sel).Length() > 0 {
                        return true
                }
        }
        return false
}

// pickCoverHref 推荐位排除版 pickHref（Task 68 封面错位根修）：与 pickHref 同签名同
// @attr 语义，但遍历每个选择器的**全部**命中，跳过 coverNoiseContainers 祖先链内的
// 候选，取首个干净命中；自身即命中节点（s.IsMatcher）时同样过排除检查。全部候选被
// 排除或无命中返回空串。
func pickCoverHref(s *goquery.Selection, rawSelectors []string, base string) string {
        for _, raw := range rawSelectors {
                selector, attr := parseSel(raw)
                if selector == "" {
                        continue
                }
                m := compileSel(selector)
                if m == nil {
                        continue
                }
                var node *goquery.Selection
                s.FindMatcher(m).EachWithBreak(func(_ int, el *goquery.Selection) bool {
                        if inCoverNoiseContainer(el) {
                                return true // 推荐位候选，继续找下一个
                        }
                        node = el
                        return false
                })
                if node == nil && s.Length() > 0 && s.IsMatcher(m) && !inCoverNoiseContainer(s) {
                        node = s
                }
                if node == nil {
                        continue
                }
                href := node.AttrOr("href", "")
                if attr != "" {
                        href = node.AttrOr(attr, "")
                }
                if abs := toAbs(href, base); abs != "" {
                        return abs
                }
        }
        return ""
}

// removeExcluded 规则级排除：提取前从 DOM 移除命中节点（站标/搜索框等全站样板容器），
// 多备用逗号分隔。extractBook 与 extractChapter 各自的入口只调一次。
func removeExcluded(root *goquery.Selection, excludeSel string, warnings *[]string) {
        if excludeSel == "" {
                return
        }
        removed := 0
        for _, sel := range splitAlternatives(excludeSel) {
                if m := compileSel(sel); m != nil {
                        hit := root.FindMatcher(m)
                        if hit.Length() > 0 {
                                removed += hit.Length()
                                hit.Remove()
                        }
                } else {
                        *warnings = append(*warnings, "excludeSelector 含非法选择器已跳过: \""+sel+"\"")
                }
        }
        if removed == 0 {
                *warnings = append(*warnings, "excludeSelector 无命中: \""+excludeSel+"\"")
        }
}

// ==================== List 提取 ====================

var defaultItemSelectors = []string{
        ".novel-item", ".book-item", ".bookbox", ".item", ".lirow",
        "ul.list li", ".book-list li", ".grid li", "table tr", "li",
}

func extractList(doc *goquery.Document, rule map[string]string, baseURL string, warnings *[]string) ListData {
        root := doc.Selection
        itemSel := ""
        var itemEls *goquery.Selection

        if sel, ok := rule["itemSelector"]; ok && sel != "" {
                for _, s := range splitAlternatives(sel) {
                        if found := findSafe(root, s); found != nil && found.Length() > 0 {
                                itemSel = s
                                itemEls = found
                                break
                        }
                }
                if itemSel == "" {
                        *warnings = append(*warnings, "itemSelector 在页面中无命中: \""+sel+"\"")
                }
        } else {
                for _, s := range defaultItemSelectors {
                        if found := findSafe(root, s); found != nil && found.Length() >= 3 {
                                itemSel = s
                                itemEls = found
                                break
                        }
                }
                if itemSel != "" {
                        *warnings = append(*warnings, "未提供 itemSelector，使用内置候选 \""+itemSel+"\"（建议在规则中显式配置）")
                }
        }

        items := []ListItem{}
        seen := map[string]bool{}

        if itemEls != nil {
                sliceSel(itemEls, maxListItems).Each(func(_ int, it *goquery.Selection) {
                        linkSels := []string{"a[href]"}
                        if ls, ok := rule["linkSelector"]; ok && ls != "" {
                                linkSels = splitAlternatives(ls)
                        }
                        linkEl := firstMatch(it, linkSels)
                        title := ""
                        if ts, ok := rule["titleSelector"]; ok && ts != "" {
                                title = pickText(it, splitAlternatives(ts))
                        }
                        if title == "" && linkEl != nil {
                                title = collapse(linkEl.Text())
                        }
                        if title == "" {
                                if _, has := rule["titleSelector"]; !has {
                                        anyA := it.Find("a").First()
                                        if anyA.Length() > 0 {
                                                title = collapse(anyA.Text())
                                        }
                                }
                        }
                        // 链接统一走 pickHref：支持 linkSelector 的 @attr 后缀与备选语义
                        url := pickHref(it, linkSels, baseURL)
                        author := ""
                        if as, ok := rule["authorSelector"]; ok && as != "" {
                                author = pickText(it, splitAlternatives(as))
                        }
                        category := ""
                        if cs, ok := rule["categorySelector"]; ok && cs != "" {
                                category = pickText(it, splitAlternatives(cs))
                        }
                        if title == "" && url == "" {
                                return
                        }
                        key := title + "|" + url
                        if seen[key] {
                                return
                        }
                        seen[key] = true
                        // R132: 列表项字段清洗——书名过 cleanBookTitle（剥《》/SEO 后缀/作者尾巴）、
                        // 作者过 stripAuthorLabel（剥「作者：」前缀）、分类过 stripFieldLabel（剥「分类：」前缀）。
                        // list 模式用这些字段直接建 Novel，此前未清洗导致「书名最新章节在线阅读」形态
                        // 入库（实测 iqxsw 书 614/635）。清洗在去重 key 之后（key 用原始文本，清洗不改去重语义）。
                        items = append(items, ListItem{
                                Title:    cleanBookTitle(title),
                                Url:      strPtr(url),
                                Author:   stripAuthorLabel(author),
                                Category: stripFieldLabel(category),
                        })
                })
        }

        return ListData{Type: "list", Count: len(items), ItemSelector: itemSel, Items: items}
}

// ==================== Book 提取 ====================

// 杰奇 CMS 等老牌小说站普遍输出 og:novel:* meta，是高价值的默认回退
// Task 28-a: og:description 插到 meta[name=description] 之前——小说站 meta[name=description]
// 多为 SEO 样板（实测 x2552.com 目录页 name=description=「书名最新章节及全本内容…」而
// og:description 是真实简介）；og:description 走开放图谱协议、内容向，作为回退质量更稳。
var bookFieldFallbacks = map[string][]string{
        "title": {"meta[property=\"og:novel:book_name\"]@content", "h1", "#title", ".book-title", ".bookTitle", "title"},
        "author": {
                "meta[property=\"og:novel:author\"]@content", "#author", ".author", ".book-author",
                "#info p:nth-of-type(1)", "span:contains(作者：)", "p:contains(作者：)",
        },
        "description": {
                "meta[property=\"og:novel:description\"]@content", "meta[property=\"og:description\"]@content",
                "meta[name=\"description\"]@content", "#intro", ".intro", ".book-desc", ".description", "#content dd", ".bookintro",
        },
        "cover": {
                "meta[property=\"og:image\"]@content", "#fmimg img@src", ".book-img img@src",
                ".cover img@src", ".book-cover img@src", "img.cover@src",
        },
        "status":   {"meta[property=\"og:novel:status\"]@content", "#status", ".book-status", ".status", ".book-state"},
        "category": {"meta[property=\"og:novel:category\"]@content", "#category", ".book-category", ".category", ".book-cat"},
}

var (
        reChapterText = regexp.MustCompile(`^第\s*[0-9〇零一二两三四五六七八九十百千万]+\s*[章节卷回（(]`)
        reChapterURL  = regexp.MustCompile(`(?i)/\d+[_\d]*\.html?$`)
        // R186: 书籍推荐位链接排除——黄金屋等站在目录容器/目录分页页内嵌「《书名》作者：X」
        // 推荐位（36 本/书，全库 2161 行零内容串书章节实证）。书名号开头+作者标签双特征联合，
        // 正常章节标题（第185章《科利奥兰纳斯》——书名号居中且无作者标签）永不命中；
        // 与 backend normalizeRefs/存量回填删除同族双侧闭环。
        reBookAuthorLink = regexp.MustCompile(`^《[^》]{1,40}》\s*作者[:：]`)
)

// chapterLike 判断一个链接是否"章节样式"（标题正则或 /123.html 型 URL）
func chapterLike(a *goquery.Selection) bool {
        t := collapse(a.Text())
        if t == "" || runeLen(t) > 60 {
                return false
        }
        return reChapterText.MatchString(t) || reChapterURL.MatchString(a.AttrOr("href", ""))
}

func extractChapterRefs(doc *goquery.Document, rule map[string]string, baseURL string, warnings *[]string) []BookChapterRef {
        // chapterLinkSelector=none：显式跳过章节列表提取（元数据站/下载站，避免误判串书）
        if cls, ok := rule["chapterLinkSelector"]; ok && strings.ToLower(strings.TrimSpace(cls)) == "none" {
                *warnings = append(*warnings, "chapterLinkSelector=none：按配置跳过章节列表提取（元数据/下载站）")
                return []BookChapterRef{}
        }
        root := doc.Selection
        var linkEls *goquery.Selection
        usedRule := false

        if cls, ok := rule["chapterLinkSelector"]; ok && cls != "" {
                for _, sel := range splitAlternatives(cls) {
                        if found := findSafe(root, sel); found != nil && found.Length() > 0 {
                                linkEls = found
                                usedRule = true
                                break
                        }
                }
                if linkEls == nil {
                        *warnings = append(*warnings, "chapterLinkSelector 在页面中无命中: \""+cls+"\"")
                }
        }

        if linkEls == nil {
                // 启发式：在常见目录容器中挑选"章节样式链接"最多者；全局兜底按标题正则筛
                containerSelectors := []string{"#list", ".listmain", "#chapterList", ".chapter-list", "#chapters", ".catalog", ".book-list", "dl"}
                var best *goquery.Selection
                bestCount := 0
                bestSel := ""
                for _, sel := range containerSelectors {
                        container := findSafe(root, sel)
                        if container == nil || container.Length() == 0 {
                                continue
                        }
                        container = container.First() // 与 TS 一致：只统计首个命中容器
                        n := container.FindMatcher(compileSel("a[href]")).FilterFunction(func(_ int, a *goquery.Selection) bool {
                                return chapterLike(a)
                        }).Length()
                        if n > bestCount {
                                bestCount = n
                                best = container
                                bestSel = sel
                        }
                }
                if best != nil && bestCount > 0 {
                        // 启发式路径只保留"章节样式"链接，避免容器内导航/推荐链接混入
                        linkEls = best.Find("a[href]").FilterFunction(func(_ int, a *goquery.Selection) bool {
                                return chapterLike(a)
                        })
                        *warnings = append(*warnings, "章节链接由内置启发式获得（容器 \""+bestSel+"\"，命中 "+strconv.Itoa(bestCount)+" 条章节样式链接），建议在规则中显式配置 chapterLinkSelector")
                } else {
                        global := root.Find("a[href]").FilterFunction(func(_ int, a *goquery.Selection) bool {
                                t := collapse(a.Text())
                                return t != "" && runeLen(t) <= 60 && reChapterText.MatchString(t)
                        })
                        if global.Length() > 0 {
                                linkEls = global
                                *warnings = append(*warnings, "章节链接由全局\"第N章\"标题正则启发式获得")
                        }
                }
        }

        refs := []BookChapterRef{}
        // URL → refs 数组下标；同 URL 重复时保留后出现者（删除前位再追加）
        seen := map[string]int{}
        selfURL := toAbs(baseURL, baseURL)
        stripHash := func(u string) string {
                if idx := strings.Index(u, "#"); idx >= 0 {
                        return u[:idx]
                }
                return u
        }
        selfURLNoHash := ""
        if selfURL != "" {
                selfURLNoHash = stripHash(selfURL)
        }
        if linkEls != nil {
                // R59（去重先于截断）：源站「最新更新块(新→旧) + 全集(旧→新)」同页双段形态
                // （biqiuge8 .listmain 单 dl 双 dt 实测《林轩逆剑狂神》12166 章：最新块 6 条在前，
                // 全集尾部含同 URL 章节）。旧逻辑 sliceSel(maxChapterRefs) 在去重前按 DOM 序截断，
                // 全集尾部 ≥10000 条未被迭代 → 「后现者胜」去重永不触发 → 最新块残留在目录头部
                // （用户报告：目录以第12166~12161章开头，尾部 2560+ 章被截丢）。
                // 新语义：全量迭代——
                //   同 URL 重复照常顶替（后现者胜，含超限后）；
                //   新条目达上限后不再追加（refs 总量仍 ≤maxChapterRefs，与 worker
                //   MAX_CHAPTERS_PER_BOOK 同口径）；超限后丢弃的仅是「从未见过的 URL」，
                //   与旧版丢弃行为等价，唯一差别是去重完整生效。
                // 成本：goquery Each 纯内存遍历 O(n)，12597 锚实测毫秒级。
                linkEls.Each(func(_ int, a *goquery.Selection) {
                        title := ""
                        if usedRule {
                                if cts, ok := rule["chapterTitleSelector"]; ok && cts != "" {
                                        if strings.TrimSpace(cts) == "ownText" {
                                                // legado 书源 chapterName=ownText 语义（selectors.go ownTextOf）：
                                                // 仅锚点直接文本，剥离内嵌站方标记（书海阁 <i class="red"> [免费]</i> 实测）
                                                title = collapse(ownTextOf(a))
                                        } else {
                                                title = pickText(a, splitAlternatives(cts))
                                        }
                                }
                        }
                        if title == "" {
                                title = collapse(a.Text())
                        }
                        // R82：effectiveAnchorHref——href=javascript:; 的混淆锚回退 onclick 提取
                        url := toAbs(effectiveAnchorHref(a), baseURL)
                        // 无 URL 的引用无法被采集（下游 worker 也会过滤），直接跳过
                        if url == "" {
                                return
                        }
                        if isNoiseTocTitle(title) {
                                return // 目录页按钮/导航文案（立即阅读/最新章节跳转等）
                        }
                        if reBookAuthorLink.MatchString(title) {
                                return // R186: 书籍推荐位链接（《书名》作者：X 形态——黄金屋目录页推荐位）
                        }
                        if title != "" && runeLen(title) > 80 {
                                return // 明显不是章节链接
                        }
                        if stripHash(url) == selfURLNoHash {
                                return // 跳过指向当前页的自链接（含锚点变体）
                        }
                        key := stripHash(url) // 去重忽略锚点，避免同章多锚点重复
                        prevIdx, dup := seen[key]
                        // R59 超限守卫：已达上限且非重复 → 丢弃；同 URL 顶替不受影响（先删后加，总量不变）
                        if !dup && len(refs) >= maxChapterRefs {
                                return
                        }
                        if dup {
                                // 同 URL 重复：后出现者胜（更可能来自真实目录列表），原位删除后按当前 DOM 顺序追加
                                refs = append(refs[:prevIdx], refs[prevIdx+1:]...)
                                for k, idx := range seen {
                                        if idx > prevIdx {
                                                seen[k] = idx - 1
                                        }
                                }
                        }
                        seen[key] = len(refs)
                        refs = append(refs, BookChapterRef{Title: title, Url: strPtr(url)})
                })
        }

        // 最后兜底：杰奇 meta 最新章（噪声文案过滤后才启用）
        if len(refs) == 0 {
                url := pickHref(root, []string{"meta[property=\"og:novel:latest_chapter_url\"]@content"}, baseURL)
                latestTitle := pickText(root, []string{"meta[property=\"og:novel:latest_chapter_name\"]@content"})
                if url != "" && latestTitle != "" && !isNoiseTocTitle(latestTitle) {
                        refs = append(refs, BookChapterRef{Title: latestTitle, Url: strPtr(url)})
                        *warnings = append(*warnings, "未找到章节列表，回退 og:novel:latest_chapter_* meta（仅最新一章）")
                }
        }
        return refs
}

func extractBook(doc *goquery.Document, rule map[string]string, baseURL string, warnings *[]string) BookData {
        return extractBookBudgeted(doc, rule, baseURL, warnings, 0)
}

// extractBookBudgeted 带剩余消费预算版 extractBook（R86）：
// tocRemainingMs = 消费方超时预算剩余毫秒（<=0 = 未知，走旧 5s 固定档）。
// 唯一消费方是 bookRule.chapterListApi 的取槽排队预算（见 jsontoc.go tocSlotBudget）——
// 该请求在链预算之外排队，必须计入消费方 60s 超时的剩余量才既能放大队列容忍度
// （多书并发下旧 5s 档必 shed → 目录截断），又不至突破总超时。
func extractBookBudgeted(doc *goquery.Document, rule map[string]string, baseURL string, warnings *[]string, tocRemainingMs int64) BookData {
        root := doc.Selection
        removeExcluded(root, rule["excludeSelector"], warnings)
        // R186: 书页字段提取前剥 script/style/noscript 节点（根治层）——goquery .Text()
        // 是 textContent 语义，连 <style> 内联 CSS 文本一并取走（aijjxs 模板族 132 本
        // 简介头部拼入 .mdi-* 全套 CSS 实证）。title/author/cover/章节锚提取均不依赖
        // 这些节点（章节页翻页兜底 nextUrlFromScripts 是 extractChapter 独立 doc，不受影响）。
        root.Find("script,style,noscript").Remove()

        field := func(ruleKey string, fallbacks []string) string {
                sels := []string{}
                if v, ok := rule[ruleKey]; ok && v != "" {
                        sels = append(sels, splitAlternatives(v)...)
                }
                sels = append(sels, fallbacks...)
                return pickText(root, sels)
        }

        titleSels := []string{}
        if ts, ok := rule["titleSelector"]; ok && ts != "" {
                titleSels = append(titleSels, splitAlternatives(ts)...)
        }
        titleSels = append(titleSels, bookFieldFallbacks["title"]...)
        title := cleanBookTitle(truncateStr(pickTitle(root, titleSels), maxTitleChars))
        author := stripAuthorLabel(truncateStr(field("authorSelector", bookFieldFallbacks["author"]), maxTitleChars))
        description := cleanDescription(truncateStr(field("descriptionSelector", bookFieldFallbacks["description"]), maxDescriptionChars))
        status := stripFieldLabel(truncateStr(field("statusSelector", bookFieldFallbacks["status"]), 50))
        category := stripFieldLabel(truncateStr(field("categorySelector", bookFieldFallbacks["category"]), 50))

        coverSels := []string{}
        if cs, ok := rule["coverSelector"]; ok && cs != "" {
                coverSels = append(coverSels, splitAlternatives(cs)...)
        }
        coverSels = append(coverSels, bookFieldFallbacks["cover"]...)
        // Task 28-a: 占位封面过滤——部分站点给所有无封面的书统一返回 nocover.svg 类占位图
        // （实测 huangjinwu.org /public/nocover.svg）。照单全收会把占位图当真封面入库；
        // 逐候选跳过占位 URL，全部占位时返回空串，由主站落「确定性渐变封面」兜底。
        cover := ""
        for _, sel := range coverSels {
                // Task 68: pickCoverHref——推荐位容器内候选先排除（封面-书籍错位根修）
                // R84: 垃圾 URL 双重拒绝——占位特征 + None/null 字面量末段
                if u := pickCoverHref(root, []string{sel}, baseURL); u != "" && !rePlaceholderCover.MatchString(u) && !reGarbageCoverSrc.MatchString(u) {
                        cover = u
                        break
                }
        }

        chapters := extractChapterRefs(doc, rule, baseURL, warnings)
        // R103 页面乱序源站根治：部分源站目录页章节随机序展示（实测 5165.org《没钱修什么仙》
        // 第381章在首、第225章在尾；后端入库 idx 按页面 DOM 顺序 → 全书乱序，事后 resort
        // 受「卷章撞名重复编号/畸形中文数字」前置限制修复率低）。在抓取源头按标题「第N章」
        // 阿拉伯编号稳定排序：解析率 ≥80% 且无重复编号才启用（有重复=分卷各自编号或站源
        // 卷章撞名，语义复杂，交给后端 reorderChapterRefsVols 分卷重排；解析率低=倒序/中文
        // 数字形态，同样不动）。未编号行（序章/番外/公告）锚定前一编号行之后（sortKeys 同
        // 款 +0.5 语义）。正常升序站排序后保持原相对顺序（SliceStable），零实害。
        chapters = sortChapterRefsByNo(chapters)

        // JSON 目录接口（bookRule.chapterListApi）：书页无完整 HTML 目录、完整目录由同源 AJAX
        // 端点提供的现代 CMS（实测 ixdzs8.com POST /novel/clist/）。
        // 仅当解析出的条目多于书页 HTML 内嵌章节时才采用（避免接口异常时反而丢失已有目录）。
        if api, ok := rule["chapterListApi"]; ok && api != "" {
                cfg, cfgErr := parseChapterListApi(api)
                if cfgErr != "" {
                        *warnings = append(*warnings, "chapterListApi 配置无效："+cfgErr)
                } else {
                        apiRefs := extractJsonTocBudgeted(root, cfg, baseURL, warnings, tocRemainingMs)
                        // R59：API 目录同走编号排序——ixdzs8 clist POST 响应实测「最新章在前」倒序返回
                        // （库内 novel 1006/1096 各 20 章倒序入库实证：第1012章→…→第993章）。
                        // 旧逻辑 apiRefs 直接采用（orderField 只服务 {order} URL 模板不参与排序），
                        // 目录以最新章开头。与 HTML 通道同语义：解析率 ≥80% 且无重复编号才启用，
                        // 不满足守卫时原样返回（正常升序 API 零实害）。
                        apiRefs = sortChapterRefsByNo(apiRefs)
                        if len(apiRefs) > len(chapters) {
                                *warnings = append(*warnings, "chapterListApi：JSON 目录 "+strconv.Itoa(len(apiRefs))+" 条优于书页内嵌 "+strconv.Itoa(len(chapters))+" 条，已采用")
                                chapters = apiRefs
                        }
                }
        }

        // 目录页链接（可选）：书页仅含最新几章时指向完整目录页，供 worker 二次抓取
        var catalogURL *string
        if cls, ok := rule["catalogLinkSelector"]; ok && cls != "" {
                if u := pickHref(root, splitAlternatives(cls), baseURL); u != "" {
                        catalogURL = &u
                }
        }

        // R82（目录分页修复②）：目录分页链接（可选规则键 chapterListPaginationSelector）。
        // 分页目录站（biquge2023 系实测 xinjianpan：书页 .all 块服务端只渲染前 100 章）
        // 在目录块尾部放「更多章节列表」锚组（a.morechapter → list-1.html…list-N.html，
        // 每页 100 章且导航全列出）。命中锚的 href（含 onclick 混淆）转绝对 URL 作 tocPages
        // 返回，供 worker 目录 walker 逐页跟随。去重保序；自页剔除；上限 200 防异常页。
        //
        // R96（分页能力防回退）：R82-R95 的分页规则修复只落了运行时 DB（API PUT），
        // seed.json/存量库规则全部缺失该键 → TocPages 恒空 → walker 从不运行 → 目录恒为
        // 书页内嵌前 100 章 + 最新章节块（用户实证《诸天领主》1-100 后直跳 796）。
        // 现规则键未配置时启用内置机会性选择器组（R94 xinjianpan/ggd66 实测集合的超集）：
        // 存量库/老部署零配置即恢复分页能力；REPLACE 语义（walker 结果仅在内嵌更多时替换）
        // + visited 去重 + 页数上限保证误锚无实害。
        tocPages := []string{}
        ps := strings.TrimSpace(rule["chapterListPaginationSelector"])
        paginationFallback := ps == ""
        if paginationFallback {
                ps = strings.Join(defaultTocPaginationSelectors, ",")
        }

        // HTML 片段目录接口模板（bookRule.chapterListHtmlApiTemplate，R103）：
        // 部分 CMS 的完整目录由同源 AJAX 端点返回 HTML 片段（li[data-num]>a 形态，非 JSON），
        // 页面只有 LoadMore 按钮点击后注入，且端点 URL 不出现在任何锚里（jsontoc.go 的
        // chapterListApi 只吃 JSON 响应，不适用；实测 101kks.com /ajax_novels/chapterlist/{id}.html，
        // 目录页 #allchapter 首屏仅渲染 36 条，端点一次返回全量 839 条）。规则配置模板
        // （相对/绝对 URL），{bookId} 占位符取书页 URL path 最后一段数字替换；展开结果
        // 并入 TocPages 交目录 walker 逐页跟随——walker 的 visited 去重/页数上限/REPLACE
        // 合并语义原样生效；展开 URL 强制与书页同源（复用 jsonTocSameOrigin，SSRF 防护）。
        if tpl := strings.TrimSpace(rule["chapterListHtmlApiTemplate"]); tpl != "" {
                if u, ok := expandTocHtmlApi(tpl, baseURL); ok {
                        tocPages = append(tocPages, u)
                        *warnings = append(*warnings, "chapterListHtmlApiTemplate：全量目录接口已展开并入目录跟随")
                } else {
                        *warnings = append(*warnings, "chapterListHtmlApiTemplate：书页 URL 无数字 id 或模板展开后非同源，已跳过")
                }
        }
        {
                seenPage := map[string]bool{}
                selfPage := ""
                if u := toAbs(baseURL, baseURL); u != "" {
                        if idx := strings.Index(u, "#"); idx >= 0 {
                                u = u[:idx]
                        }
                        selfPage = u
                }
                for _, sel := range splitAlternatives(ps) {
                        els := findSafe(root, sel)
                        if els == nil || els.Length() == 0 {
                                continue
                        }
                        sliceSel(els, 200).Each(func(_ int, a *goquery.Selection) {
                                u := toAbs(effectiveAnchorHref(a), baseURL)
                                if u == "" {
                                        return
                                }
                                if idx := strings.Index(u, "#"); idx >= 0 {
                                        u = u[:idx]
                                }
                                if u == selfPage || seenPage[u] {
                                        return
                                }
                                seenPage[u] = true
                                tocPages = append(tocPages, u)
                        })
                }
                if len(tocPages) > 0 {
                        // 警告文案必须同时含「chapterListPaginationSelector」「发现目录分页」
                        // 两个子串——后端 pageWarnedTocPagination 重试护栏按子串匹配（勿改）
                        msg := "chapterListPaginationSelector"
                        if paginationFallback {
                                msg += "（内置机会性回退）"
                        }
                        *warnings = append(*warnings, msg+"：发现目录分页 "+strconv.Itoa(len(tocPages))+" 页，由 worker 逐页跟随")
                }
        }

        if title == "" {
                *warnings = append(*warnings, "书籍标题未提取到（规则与内置回退均未命中）")
        }

        return BookData{
                Type: "book", Title: title, Author: author, Description: description,
                Cover: strPtr(cover), Status: status, Category: category,
                ChapterCount: len(chapters), Chapters: chapters, CatalogUrl: catalogURL,
                TocPages: tocPages,
        }
}

// ==================== Chapter 提取 ====================

var defaultContentSelectors = []string{
        "#contenttxt", "#content", "#booktxt", "#htmlContent", "#chaptercontent",
        "#txtContent", "#txtcontent", "#nr1", "#nr", "#conts", "#contents",
        ".showtxt", ".read-content", ".readcontent", "#BookText", "#book_text",
        ".txtnav", "article", ".article-content", ".content", "#txt", "#text",
}

var defaultChapterTitleSelectors = []string{"h1", ".bookname h1", "#nr_title", ".read-title", ".title", "h2"}

var heuristicNextSelectors = []string{
        "a[rel=\"next\"]", "a:contains(下一页)", "a:contains(下一章)", "a:contains(下一頁)", "a:contains(下页)",
}

// 上一页/上一章链接文本：部分站点把上一章锚点误标 rel="next"（实测 huangjinwu.org），
// 启发式若不校验文本会把 prev 当 next 返回，导致分页/下一章判定倒退
var rePrevLinkText = regexp.MustCompile(`(?i)上一[页章頁]|前一[页章頁]|^prev$`)

// 内联脚本翻页变量兜底：部分站点把翻页地址藏进脚本变量、可见锚点是 javascript:;。
// 从 <script> 文本中按「next_page/next_url 类变量名 = '字面量'」提取第一个可解析为绝对 URL 的值。
var reNextPageVar = regexp.MustCompile(`(?i)(?:var|const|let)\s+(?:next_?page|next_?url|nextChapterUrl|nextChapter)\s*=\s*["']([^"']+)["']|["']?(?:next_?page|next_?url)["']?\s*:\s*["']([^"']+)["']`)

func nextUrlFromScripts(doc *goquery.Document, baseURL string) string {
        var texts []string
        doc.Find("script").Each(func(_ int, el *goquery.Selection) {
                t := el.Text()
                if t != "" && runeLen(t) < 20_000 {
                        texts = append(texts, t)
                }
        })
        for _, text := range texts {
                for _, m := range reNextPageVar.FindAllStringSubmatch(text, -1) {
                        v := m[1]
                        if v == "" {
                                v = m[2]
                        }
                        if abs := toAbs(v, baseURL); abs != "" {
                                return abs
                        }
                }
        }
        return ""
}

// 剥 CMS 分页样式后缀（如「第1章 合欢宗(第1/2页)」「（3/5）」）
var reDePage = regexp.MustCompile(`\s*[（(]\s*第?\s*\d+\s*/\s*\d+\s*[页頁]?\s*[)）]\s*$`)

func extractChapter(doc *goquery.Document, rule map[string]string, baseURL string, warnings *[]string) ChapterData {
        root := doc.Selection
        removeExcluded(root, rule["excludeSelector"], warnings)

        // ---- 标题 ----
        titleSels := []string{}
        if ts, ok := rule["titleSelector"]; ok && ts != "" {
                titleSels = append(titleSels, splitAlternatives(ts)...)
        }
        titleSels = append(titleSels, defaultChapterTitleSelectors...)
        title := truncateStr(pickTitle(root, titleSels), maxTitleChars)
        if title != "" {
                // 剥分页样式后缀：分页信息属元数据，翻页由 nextSelector/worker 负责
                dePaged := trimJSSpace(reDePage.ReplaceAllString(title, ""))
                if dePaged != "" && runeLen(dePaged) >= 2 {
                        title = dePaged
                }
        }
        if title == "" {
                t := truncateStr(collapse(doc.Find("title").First().Text()), maxTitleChars)
                // <title> 兜底同样要过站标样板过滤
                if t != "" && !reBoilerplateTitle.MatchString(t) {
                        title = t
                        *warnings = append(*warnings, "章节标题未命中规则选择器，回退 <title> 标签（可能含站名后缀，建议显式配置 titleSelector）")
                }
        }

        // ---- 正文 ----
        contentSels := defaultContentSelectors
        if cs, ok := rule["contentSelector"]; ok && cs != "" {
                contentSels = splitAlternatives(cs)
        } else {
                *warnings = append(*warnings, "未提供 contentSelector，使用内置候选选择器匹配正文（结果仅供参考）")
        }

        var best cleanedContent
        bestLen := -1
        for _, raw := range contentSels {
                selector, _ := parseSel(raw)
                if selector == "" {
                        continue
                }
                m := compileSel(selector)
                if m == nil {
                        continue
                }
                el := root.FindMatcher(m).First()
                if el.Length() == 0 {
                        continue
                }
                cleaned := cleanContainer(el)
                if len(cleaned.text) > bestLen {
                        bestLen = len(cleaned.text)
                        best = cleaned
                }
                // 规则选择器按备选顺序取第一个"足够长"的命中（>=80 字），避免被小预览框截胡
                if _, hasRule := rule["contentSelector"]; hasRule && runeLen(cleaned.text) >= 80 { // Task 34 (P3-20): rune 计（字节计对 CJK 宽 3 倍，首个备选易截胡）
                        break
                }
        }

        if bestLen <= 0 {
                // 词锚「正文提取为空」为 backend isSoftBlockErrText 消费契约（不得改动）；
                // 61-R3-b 澄清：配置 contentSelector 时仅尝试规则候选（573-578 替换语义），
                // 内置候选并未参与，旧文案「含内置候选均未命中」在规则路径下与事实不符误导排障。
                *warnings = append(*warnings, "正文提取为空：所有选择器均未命中或内容为空（配置 contentSelector 时仅尝试规则候选，不回退内置候选）")
                best = cleanedContent{paragraphs: []string{}, text: ""}
        }

        // ---- 行级噪声统一清洗（cleanx.go 与主应用 src/lib/content-clean.ts 同源）----
        if best.text != "" {
                stats := cleanChapterText(best.text)
                if stats.Removed > 0 && stats.Total >= 10 && float64(stats.Removed)/float64(stats.Total) > 0.5 {
                        *warnings = append(*warnings, "清洗移除了 "+strconv.Itoa(stats.Removed)+"/"+strconv.Itoa(stats.Total)+" 行，请检查 contentSelector 是否命中了导航/广告容器")
                }
                if stats.Text != "" {
                        best = cleanedContent{paragraphs: splitLines(stats.Text), text: stats.Text}
                } else {
                        best = cleanedContent{paragraphs: []string{}, text: ""}
                }
        }

        // Task 28-a: 首段=章题去重——部分 CMS（实测 ggd66.com / 101kks.com）把章节标题
        // 作为正文第一段重复输出（#rtext 内首行 <p>第N章 标题</p>）。与标题去空白后全等、
        // 且段落多于 1 段（防止单段章节被清空）时丢弃首段。
        if title != "" && len(best.paragraphs) > 1 {
                compactTitle := reJSWhitespace.ReplaceAllString(title, "")
                first := reJSWhitespace.ReplaceAllString(best.paragraphs[0], "")
                if first != "" && first == compactTitle {
                        best.paragraphs = best.paragraphs[1:]
                        best.text = joinLines(best.paragraphs)
                }
        }

        // ---- 下一页 ----
        nextURL := ""
        if ns, ok := rule["nextSelector"]; ok && ns != "" {
                nextURL = pickHref(root, splitAlternatives(ns), baseURL)
                if nextURL == "" {
                        *warnings = append(*warnings, "nextSelector 无命中: \""+ns+"\"")
                }
        }
        if nextURL == "" {
                // 启发式逐个候选尝试：跳过文本呈「上一页/上一章」的锚点（站点误标 rel="next" 场景）
                for _, raw := range heuristicNextSelectors {
                        selector, _ := parseSel(raw)
                        if selector == "" {
                                continue
                        }
                        m := compileSel(selector)
                        if m == nil {
                                continue
                        }
                        el := root.FindMatcher(m).First()
                        if el.Length() == 0 {
                                continue
                        }
                        if rePrevLinkText.MatchString(collapse(el.Text())) {
                                continue
                        }
                        if abs := toAbs(el.AttrOr("href", ""), baseURL); abs != "" {
                                nextURL = abs
                                break
                        }
                }
                if nextURL != "" && nextURL == toAbs(baseURL, baseURL) {
                        nextURL = "" // 启发式命中自链接视为无下一页
                }
                if nextURL != "" {
                        *warnings = append(*warnings, "nextUrl 由启发式匹配（\"下一页/下一章\"链接）获得")
                }
        }
        if nextURL == "" {
                // 锚点启发式全部落空：尝试内联脚本翻页变量（锚点为 javascript:; 的站点）
                nextURL = nextUrlFromScripts(doc, baseURL)
                if nextURL != "" && nextURL == toAbs(baseURL, baseURL) {
                        nextURL = ""
                }
                if nextURL != "" {
                        *warnings = append(*warnings, "nextUrl 由内联脚本翻页变量兜底获得（可见锚点为 JS 跳转）")
                }
        }

        // wordCount：去空白后字符数（对齐 TS text.replace(/\s/g,'').length）
        compact := reJSWhitespace.ReplaceAllString(best.text, "")
        // TS 的 \s 不含全角空格？实际 JS \s 含 \u3000；reJSWhitespace 已覆盖
        wordCount := runeLen(compact)
        var nextPtr *string
        if nextURL != "" {
                nextPtr = &nextURL
        }
        if best.paragraphs == nil {
                best.paragraphs = []string{}
        }
        return ChapterData{
                Type: "chapter", Title: title, Content: best.text,
                Paragraphs: best.paragraphs, WordCount: wordCount, NextUrl: nextPtr,
        }
}
