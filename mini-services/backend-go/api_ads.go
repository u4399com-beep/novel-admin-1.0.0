/**
 * api_ads.go —— 广告控制系统 API（R203）。
 *
 *   GET    /api/ads/overview              位档案汇总（注册表序 + DB 元数据 + 条目计数）
 *   GET    /api/ads/slots/{key}/items     位下条目全量（含停用，weight DESC, id DESC）
 *   POST   /api/ads/items                 新建条目（slotKey/type/content/linkUrl/title/device/weight/时间窗/enabled）
 *   PATCH  /api/ads/items/{id}            部分更新（键缺失=不动，handleSettingsPatch 先例）
 *   DELETE /api/ads/items/{id}
 *   PATCH  /api/ads/slots/{key}           位元数据部分更新（name/description/enabled）
 *
 * 安全面：写方法由 dispatch adminWriteBlocked deny-by-default 统一守卫（X-Admin-Token，
 * R135 语义，无需本文件逐handler重复）；linkUrl 白名单 http(s)/相对路径——防 javascript:
 * 等危险 scheme 经 attr 注入（content 为 html 型时是管理员有意注入的 template.HTML，
 * 属信任面；attr 面（href/src）仍一律白名单+转义双闸）。校验风格对齐 R199（400+error/detail）。
 * 变更即失效渲染快照（invalidateAdSnapshot），下一请求重建，管理所见即所得。
 */
package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"strings"
)

func init() {
	register("GET", "/api/ads/overview", handleAdsOverview)
	register("GET", "/api/ads/slots/{key}/items", handleAdItemsList)
	register("POST", "/api/ads/items", handleAdItemCreate)
	register("PATCH", "/api/ads/items/{id}", handleAdItemPatch)
	register("DELETE", "/api/ads/items/{id}", handleAdItemDelete)
	register("PATCH", "/api/ads/slots/{key}", handleAdSlotPatch)
}

// ---------- 行装载 ----------

type adItemRow struct {
	ID        int64  `json:"id"`
	SlotKey   string `json:"slotKey"`
	Type      string `json:"type"`
	Content   string `json:"content"`
	LinkURL   string `json:"linkUrl"`
	Title     string `json:"title"`
	Device    string `json:"device"`
	Weight    int64  `json:"weight"`
	StartAt   int64  `json:"startAt"`
	EndAt     int64  `json:"endAt"`
	Enabled   bool   `json:"enabled"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
}

func adItemRowScan(it *adItemRow) []any {
	return []any{&it.ID, &it.SlotKey, &it.Type, &it.Content, &it.LinkURL, &it.Title,
		&it.Device, &it.Weight, &it.StartAt, &it.EndAt, &it.Enabled, &it.CreatedAt, &it.UpdatedAt}
}

const adItemCols = `"id","slotKey","type","content","linkUrl","title","device","weight","startAt","endAt","enabled","createdAt","updatedAt"`

func adItemToMap(it *adItemRow) map[string]any {
	return map[string]any{
		"id": it.ID, "slotKey": it.SlotKey, "type": it.Type, "content": it.Content,
		"linkUrl": it.LinkURL, "title": it.Title, "device": it.Device, "weight": it.Weight,
		"startAt": it.StartAt, "endAt": it.EndAt, "enabled": it.Enabled,
		"createdAt": it.CreatedAt, "updatedAt": it.UpdatedAt,
	}
}

// ---------- GET /api/ads/overview ----------

func handleAdsOverview(w http.ResponseWriter, r *http.Request, _ map[string]string) {
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	// DB 位元数据（key→行）——注册表外的历史 key 追加在尾部展示，不渲染（ads.go 渲染面已挡）
	type slotMeta struct {
		Key, Name, Description string
		Enabled                bool
	}
	metas := map[string]*slotMeta{}
	rows, err := db.Query(`SELECT "key","name","description","enabled" FROM "AdSlot"`)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "位查询失败", "detail": err.Error()})
		return
	}
	for rows.Next() {
		var key, name, desc string
		var enabled int64
		if err := rows.Scan(&key, &name, &desc, &enabled); err == nil {
			metas[key] = &slotMeta{Key: key, Name: name, Description: desc, Enabled: enabled == 1}
		}
	}
	rows.Close()

	// 条目计数（总数/启用数，按位分组）
	type cnt struct{ total, enabled int64 }
	counts := map[string]*cnt{}
	crows, err := db.Query(`SELECT "slotKey", COUNT(*), SUM(CASE WHEN "enabled"=1 THEN 1 ELSE 0 END) FROM "AdItem" GROUP BY "slotKey"`)
	if err == nil {
		for crows.Next() {
			var key string
			var total, en int64
			if err := crows.Scan(&key, &total, &en); err == nil {
				counts[key] = &cnt{total: total, enabled: en}
			}
		}
		crows.Close()
	}

	out := make([]map[string]any, 0, len(adSlotRegistry)+len(metas))
	appendSlot := func(key string) {
		m := metas[key]
		c := counts[key]
		row := map[string]any{"key": key, "wired": adSlotRegistryKeys[key]}
		if m != nil {
			row["name"] = m.Name
			row["description"] = m.Description
			row["enabled"] = m.Enabled
		} else {
			row["name"] = key
			row["description"] = ""
			row["enabled"] = false
		}
		if c != nil {
			row["itemCount"] = c.total
			row["enabledItemCount"] = c.enabled
		} else {
			row["itemCount"] = 0
			row["enabledItemCount"] = 0
		}
		out = append(out, row)
	}
	for _, d := range adSlotRegistry {
		appendSlot(d.Key)
	}
	for k := range metas {
		if !adSlotRegistryKeys[k] {
			appendSlot(k)
		}
	}
	writeJSON(w, 200, map[string]any{"slots": out, "maxItemsPerSlot": adSlotMaxItems})
}

// ---------- GET /api/ads/slots/{key}/items ----------

func handleAdItemsList(w http.ResponseWriter, r *http.Request, ps map[string]string) {
	key := strings.TrimSpace(ps["key"])
	if key == "" {
		writeJSON(w, 400, map[string]string{"error": "缺少槽位 key"})
		return
	}
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	rows, err := db.Query(
		`SELECT `+adItemCols+` FROM "AdItem" WHERE "slotKey" = ? ORDER BY "weight" DESC, "id" DESC`, key)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "条目查询失败", "detail": err.Error()})
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var it adItemRow
		if err := rows.Scan(adItemRowScan(&it)...); err == nil {
			list = append(list, adItemToMap(&it))
		}
	}
	writeJSON(w, 200, map[string]any{"slotKey": key, "items": list})
}

// ---------- 校验（R199 风格：400 + error/detail） ----------

var adTypeWhitelist = map[string]bool{"html": true, "image": true, "text": true}
var adDeviceWhitelist = map[string]bool{"all": true, "pc": true, "mobile": true}

func adBoolToInt64(b bool) int64 {
	if b {
		return 1
	}
	return 0
}

// adValidURLScheme 广告链接 scheme 白名单：http(s) 绝对链或站内相对链（/ 或 # 开头），
// 显式拒绝 javascript:/data:/vbscript: 等 attr 注入面。
func adValidURLScheme(u string) bool {
	if u == "" {
		return true
	}
	lu := strings.ToLower(u)
	if strings.HasPrefix(lu, "http://") || strings.HasPrefix(lu, "https://") ||
		strings.HasPrefix(u, "/") || strings.HasPrefix(u, "#") {
		return true
	}
	return false
}

// adValidateItemInput 校验条目字段（create 全量 / patch 部分共用；返回 map 键=待写入值）。
// exists 语义由调用方控制：传入的指针 nil=键未提供（patch 跳过）。
func adValidateItemInput(body map[string]any, patch bool) (map[string]any, int, string, string) {
	out := map[string]any{}
	if v, ok := body["slotKey"]; ok {
		s, _ := v.(string)
		s = trimSpaceStr(s)
		if s == "" {
			return nil, 400, "slotKey 不能为空", ""
		}
		if len([]rune(s)) > adSlotKeyMax {
			return nil, 400, "slotKey 超长", fmt.Sprintf("上限 %d 字符", adSlotKeyMax)
		}
		db, err := getDB()
		if err != nil {
			return nil, 500, "DB 不可达", err.Error()
		}
		var n int64
		if err := db.QueryRow(`SELECT COUNT(*) FROM "AdSlot" WHERE "key" = ?`, s).Scan(&n); err != nil || n == 0 {
			return nil, 400, "未知槽位 key", "仅注册表播种位可用（GET /api/ads/overview 查看清单）"
		}
		out["slotKey"] = s
	} else if !patch {
		return nil, 400, "缺少 slotKey", ""
	}
	if v, ok := body["type"]; ok {
		s, _ := v.(string)
		s = trimSpaceStr(s)
		if !adTypeWhitelist[s] {
			return nil, 400, "type 非法", "仅 html|image|text"
		}
		out["type"] = s
	} else if !patch {
		out["type"] = "html"
	}
	if v, ok := body["device"]; ok {
		s, _ := v.(string)
		s = trimSpaceStr(s)
		if !adDeviceWhitelist[s] {
			return nil, 400, "device 非法", "仅 all|pc|mobile"
		}
		out["device"] = s
	} else if !patch {
		out["device"] = "all"
	}
	if v, ok := body["content"]; ok {
		s, _ := v.(string)
		if len([]rune(s)) > adContentMaxRunes {
			return nil, 400, "content 超长", fmt.Sprintf("上限 %d 字符（html/js 片段形态）", adContentMaxRunes)
		}
		out["content"] = s
	} else if !patch {
		out["content"] = ""
	}
	if v, ok := body["title"]; ok {
		s, _ := v.(string)
		if len([]rune(s)) > adTitleMax {
			return nil, 400, "title 超长", fmt.Sprintf("上限 %d 字符", adTitleMax)
		}
		out["title"] = s
	} else if !patch {
		out["title"] = ""
	}
	if v, ok := body["linkUrl"]; ok {
		s, _ := v.(string)
		s = trimSpaceStr(s)
		if len([]rune(s)) > adLinkURLMax {
			return nil, 400, "linkUrl 超长", fmt.Sprintf("上限 %d 字符", adLinkURLMax)
		}
		if !adValidURLScheme(s) {
			return nil, 400, "linkUrl scheme 非法", "仅 http(s) 绝对链或 / 相对链（拒绝 javascript: 等注入面）"
		}
		out["linkUrl"] = s
	} else if !patch {
		out["linkUrl"] = ""
	}
	if v, ok := body["weight"]; ok {
		n := toInt64(v)
		if n < 0 || n > adWeightMax {
			return nil, 400, "weight 越界", fmt.Sprintf("0-%d", adWeightMax)
		}
		out["weight"] = n
	} else if !patch {
		out["weight"] = 0
	}
	var startAt, endAt int64
	haveStart, haveEnd := false, false
	if v, ok := body["startAt"]; ok {
		startAt = toInt64(v)
		if startAt < 0 {
			return nil, 400, "startAt 非法", "毫秒时间戳 ≥0（0=不设限）"
		}
		out["startAt"] = startAt
		haveStart = true
	} else if !patch {
		out["startAt"] = 0
	}
	if v, ok := body["endAt"]; ok {
		endAt = toInt64(v)
		if endAt < 0 {
			return nil, 400, "endAt 非法", "毫秒时间戳 ≥0（0=不设限）"
		}
		out["endAt"] = endAt
		haveEnd = true
	} else if !patch {
		out["endAt"] = 0
	}
	if haveStart && haveEnd && startAt > 0 && endAt > 0 && endAt <= startAt {
		return nil, 400, "时间窗非法", "endAt 必须大于 startAt"
	}
	if v, ok := body["enabled"]; ok {
		b, _ := v.(bool)
		out["enabled"] = b
	} else if !patch {
		out["enabled"] = true
	}
	return out, 0, "", ""
}

// adCheckContentByType 类型化内容校验（create/patch 后终态校验：image 必须有 URL、
// text 必须有 title/content 其一、html 必须非空）。
func adCheckContentByType(typ, content, title string) (int, string, string) {
	switch typ {
	case "image":
		if trimSpaceStr(content) == "" {
			return 400, "image 型 content 必填", "图片 URL（http(s) 或 / 相对路径）"
		}
		if !adValidURLScheme(trimSpaceStr(content)) {
			return 400, "图片 URL scheme 非法", "仅 http(s) 或 / 相对路径"
		}
	case "text":
		if trimSpaceStr(title) == "" && trimSpaceStr(content) == "" {
			return 400, "text 型需要 title 或 content", "展示文案二者其一必填"
		}
	default: // html
		if trimSpaceStr(content) == "" {
			return 400, "html 型 content 必填", "广告片段/脚本源码"
		}
	}
	return 0, "", ""
}

// ---------- POST /api/ads/items ----------

func handleAdItemCreate(w http.ResponseWriter, r *http.Request, _ map[string]string) {
	v, ok := readBodyValue(r)
	if !ok {
		writeJSON(w, 400, map[string]string{"error": "请求体不是合法 JSON"})
		return
	}
	fields, code, errMsg, detail := adValidateItemInput(bodyMap(v), false)
	if code != 0 {
		writeJSON(w, code, map[string]string{"error": errMsg, "detail": detail})
		return
	}
	typ := fields["type"].(string)
	content := fields["content"].(string)
	title := fields["title"].(string)
	if c, m, d := adCheckContentByType(typ, content, title); c != 0 {
		writeJSON(w, c, map[string]string{"error": m, "detail": d})
		return
	}
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	now := nowMillis()
	res, err := db.Exec(
		`INSERT INTO "AdItem" ("slotKey","type","content","linkUrl","title","device","weight","startAt","endAt","enabled","createdAt","updatedAt")
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		fields["slotKey"], typ, content, fields["linkUrl"], title, fields["device"],
		fields["weight"], fields["startAt"], fields["endAt"], adBoolToInt64(fields["enabled"].(bool)), now, now)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "写入失败", "detail": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	invalidateAdSnapshot()
	writeJSON(w, 200, map[string]any{"ok": true, "id": id})
}

// ---------- PATCH /api/ads/items/{id} ----------

func handleAdItemPatch(w http.ResponseWriter, r *http.Request, ps map[string]string) {
	id, ok := routePosIntID(w, ps["id"], "无效 ID")
	if !ok {
		return
	}
	v, ok2 := readBodyValue(r)
	if !ok2 {
		writeJSON(w, 400, map[string]string{"error": "请求体不是合法 JSON"})
		return
	}
	body := bodyMap(v)
	fields, code, errMsg, detail := adValidateItemInput(body, true)
	if code != 0 {
		writeJSON(w, code, map[string]string{"error": errMsg, "detail": detail})
		return
	}
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	// 终态类型化校验：patch 后合并现值
	var cur adItemRow
	if err := db.QueryRow(`SELECT `+adItemCols+` FROM "AdItem" WHERE "id" = ?`, id).Scan(adItemRowScan(&cur)...); err != nil {
		if err == sql.ErrNoRows {
			writeJSON(w, 404, map[string]string{"error": "条目不存在"})
		} else {
			writeJSON(w, 500, map[string]string{"error": "条目读取失败", "detail": err.Error()})
		}
		return
	}
	if iv, ok := body["id"]; ok && toInt64(iv) != int64(id) {
		writeJSON(w, 400, map[string]string{"error": "id 不可变更"})
		return
	}
	typ := cur.Type
	content := cur.Content
	title := cur.Title
	if s, ok := fields["type"].(string); ok {
		typ = s
	}
	if s, ok := fields["content"].(string); ok {
		content = s
	}
	if s, ok := fields["title"].(string); ok {
		title = s
	}
	_, hasType := body["type"]
	_, hasContent := body["content"]
	_, hasTitle := body["title"]
	if hasType || hasContent || hasTitle {
		if c, m, d := adCheckContentByType(typ, content, title); c != 0 {
			writeJSON(w, c, map[string]string{"error": m, "detail": d})
			return
		}
	}
	sets := []string{`"updatedAt" = ?`}
	args := []any{nowMillis()}
	for col, val := range fields {
		sets = append(sets, `"`+col+`" = ?`)
		args = append(args, val)
	}
	args = append(args, id)
	if _, err := db.Exec(`UPDATE "AdItem" SET `+strings.Join(sets, ", ")+` WHERE "id" = ?`, args...); err != nil {
		writeJSON(w, 500, map[string]string{"error": "更新失败", "detail": err.Error()})
		return
	}
	invalidateAdSnapshot()
	writeJSON(w, 200, map[string]any{"ok": true})
}

// ---------- DELETE /api/ads/items/{id} ----------

func handleAdItemDelete(w http.ResponseWriter, r *http.Request, ps map[string]string) {
	id, ok := routePosIntID(w, ps["id"], "无效 ID")
	if !ok {
		return
	}
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	res, err := db.Exec(`DELETE FROM "AdItem" WHERE "id" = ?`, id)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "删除失败", "detail": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeJSON(w, 404, map[string]string{"error": "条目不存在"})
		return
	}
	invalidateAdSnapshot()
	writeJSON(w, 200, map[string]any{"ok": true})
}

// ---------- PATCH /api/ads/slots/{key} ----------

func handleAdSlotPatch(w http.ResponseWriter, r *http.Request, ps map[string]string) {
	key := strings.TrimSpace(ps["key"])
	if key == "" {
		writeJSON(w, 400, map[string]string{"error": "缺少槽位 key"})
		return
	}
	v, ok := readBodyValue(r)
	if !ok {
		writeJSON(w, 400, map[string]string{"error": "请求体不是合法 JSON"})
		return
	}
	body := bodyMap(v)
	sets := []string{`"updatedAt" = ?`}
	args := []any{nowMillis()}
	if s, exists := body["name"].(string); exists {
		if len([]rune(s)) > adNameMax {
			writeJSON(w, 400, map[string]string{"error": "name 超长", "detail": fmt.Sprintf("上限 %d 字符", adNameMax)})
			return
		}
		sets = append(sets, `"name" = ?`)
		args = append(args, s)
	}
	if s, exists := body["description"].(string); exists {
		if len([]rune(s)) > adDescriptionMax {
			writeJSON(w, 400, map[string]string{"error": "description 超长", "detail": fmt.Sprintf("上限 %d 字符", adDescriptionMax)})
			return
		}
		sets = append(sets, `"description" = ?`)
		args = append(args, s)
	}
	if b, exists := body["enabled"].(bool); exists {
		sets = append(sets, `"enabled" = ?`)
		args = append(args, adBoolToInt64(b))
	}
	db, err := getDB()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "DB 不可达", "detail": err.Error()})
		return
	}
	res, err := db.Exec(`UPDATE "AdSlot" SET `+strings.Join(sets, ", ")+` WHERE "key" = ?`, append(args, key)...)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": "更新失败", "detail": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeJSON(w, 404, map[string]string{"error": "槽位不存在", "detail": "仅注册表播种位可改（GET /api/ads/overview）"})
		return
	}
	invalidateAdSnapshot()
	writeJSON(w, 200, map[string]any{"ok": true})
}
