/**
 * backend-go —— 字段限长常量（逐字对齐 src/lib/limits.ts）。
 *
 * 管理端 API（POST/PUT novels）与采集入库（store.upsertBook）必须同口径截断：
 * Novel 上有 @@unique([title, author])，两侧上限不一致时，同一本超长书名的书会因
 * 截断结果不同生成两套唯一键 → 重复入库。
 */
package main

const (
	novelTitleMax       = 200  // 书名上限（Novel.title）
	novelAuthorMax      = 100  // 作者上限（Novel.author）
	novelDescriptionMax = 2000 // 简介上限（Novel.description）
	chapterTitleMax     = 200  // 章节标题上限（Chapter.title）

	// R197（关关 9.3.8B5 REA 移植）入库防护阈值：
	minChapterTextWarn = 100 // 正文低于此字数记警留痕（关关 EmptyChapter/MinChapterTextLength 同类）
	dupFillMinRunes    = 300 // 占位填充检测的正文下限（短章不判，规避真短章与上一章尾段撞车误伤）

	// R199（关关 REA 移植）规则级错误页特征上限：保存端校验/装载端解析/引擎端解析
	// 三处同口径（scraper-go util.go 同名常量逐字对齐，两服务独立构建无共享包）
	errPageMaxPerStage     = 16  // 单阶段特征条数上限
	errPageMaxPatternRunes = 256 // 单条特征长度上限（策展正则无需长）

	// R200（关关 GetIds 同类）ID 遍历探活护栏：
	idRangeMaxSpan      = 20000    // idTo-idFrom+1 区间长度上限（API 保存端同口径；杰奇 ID 空洞率高，全区间探活≈数小时）
	idRangeMaxID        = 99999999 // 单个 ID 上界（8 位，防御性）
	deadProbeAbortLimit = 60       // 连续确定性死链中止阈值（有效书页命中即清零）——对应关关 GetOrderMinId/MaxId 边界探测的防御语义：区间内连续大量死链=URL 模板或 ID 区间错配，继续遍历只会全区间空烧

	// R203 广告控制系统上限：保存端校验与渲染端同口径（ads.go/api_ads.go）
	adSlotKeyMax      = 40   // 槽位 key 长度上限
	adNameMax         = 60   // 位名称上限
	adDescriptionMax  = 200  // 位描述上限
	adContentMaxRunes = 8000 // 条目 content 上限（html/js 片段形态）
	adTitleMax        = 100  // 条目标题上限
	adLinkURLMax      = 500  // 条目跳转链接上限
	adWeightMax       = 99   // 权重上限（weight DESC 取前 N）
)
