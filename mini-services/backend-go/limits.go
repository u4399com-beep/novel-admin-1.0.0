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
)
