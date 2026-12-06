"use client";

import * as React from "react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Switch, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import type { MirrorCheckResult, ScrapeRule } from "./types";
import { errPageToObj } from "./types";

/**
 * 规则 tab：CRUD（PUT 完整对象含 id / POST 新建）+ errPage 三态编辑（R199 契约：
 * 每行一条正则，前端条数/长度确定性校验，RE2 语法由后端把关）+ mirror-check
 * 一致性检测（引擎参战 10-60s）+ health-check 巡检触发。
 */

const EMPTY_RULE_JSON = "{}";

interface RuleFormState {
  id: number | null;
  name: string;
  siteUrl: string;
  charset: string;
  proxy: string;
  cookies: string;
  mirrorHosts: string;
  enabled: boolean;
  insecureTLS: boolean;
  notes: string;
  listRule: string;
  bookRule: string;
  chapterRule: string;
  errList: string;
  errInfo: string;
  errChapter: string;
}

function formFromRule(r: ScrapeRule | null): RuleFormState {
  const ep = r ? errPageToObj(r.errPage) : {};
  const arr2txt = (a?: string[]) => (Array.isArray(a) ? a.join("\n") : "");
  return {
    id: r ? r.id : null,
    name: r?.name || "",
    siteUrl: r?.siteUrl || "",
    charset: r?.charset || "utf-8",
    proxy: r?.proxy || "",
    cookies: r?.cookies || "",
    mirrorHosts: r?.mirrorHosts || "",
    enabled: r ? r.enabled !== false : true,
    insecureTLS: r ? r.insecureTLS === true : false,
    notes: r?.notes || "",
    listRule: r ? JSON.stringify(r.listRule || {}, null, 2) : EMPTY_RULE_JSON,
    bookRule: r ? JSON.stringify(r.bookRule || {}, null, 2) : EMPTY_RULE_JSON,
    chapterRule: r ? JSON.stringify(r.chapterRule || {}, null, 2) : EMPTY_RULE_JSON,
    errList: arr2txt(ep.list),
    errInfo: arr2txt(ep.info),
    errChapter: arr2txt(ep.chapter),
  };
}

/** R199 契约：每行一条，trim+去空行；至多 16 条、单条 ≤256 字符 */
function parseErrPageField(raw: string, label: string): string[] {
  const lines = raw
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (lines.length > 16) throw new Error(`${label} 至多 16 条（当前 ${lines.length} 条）`);
  lines.forEach((l, i) => {
    if (l.length > 256) throw new Error(`${label} 第 ${i + 1} 条超过 256 字符`);
  });
  return lines;
}

function parseRuleJson(raw: string, label: string): Record<string, unknown> {
  const s = raw.trim();
  if (!s) return {};
  let v: unknown;
  try {
    v = JSON.parse(s);
  } catch {
    throw new Error(`${label} 不是合法 JSON`);
  }
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw new Error(`${label} 的内容必须是 JSON 对象`);
  return v as Record<string, unknown>;
}

export function RulesTab({ rules, loading, onRefresh }: {
  rules: ScrapeRule[];
  loading: boolean;
  onRefresh: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [editing, setEditing] = React.useState<RuleFormState | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [checkingId, setCheckingId] = React.useState<number | null>(null);
  const [mirrorOpen, setMirrorOpen] = React.useState(false);
  const [mirrorRes, setMirrorRes] = React.useState<MirrorCheckResult | null>(null);
  const [healthChecking, setHealthChecking] = React.useState(false);

  function openEdit(r: ScrapeRule | null) {
    setEditing(formFromRule(r));
  }

  async function save() {
    if (!editing) return;
    const name = editing.name.trim();
    const siteUrl = editing.siteUrl.trim();
    if (!name) return toast("规则名称必填", "err");
    if (!siteUrl) return toast("站点 URL 必填", "err");
    try {
      const u = new URL(siteUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("proto");
    } catch {
      return toast("站点 URL 格式不正确（仅支持 http/https）", "err");
    }
    let listRule: Record<string, unknown>;
    let bookRule: Record<string, unknown>;
    let chapterRule: Record<string, unknown>;
    try {
      listRule = parseRuleJson(editing.listRule, "listRule");
      bookRule = parseRuleJson(editing.bookRule, "bookRule");
      chapterRule = parseRuleJson(editing.chapterRule, "chapterRule");
    } catch (e) {
      return toast(e instanceof Error ? e.message : "规则 JSON 无效", "err");
    }
    const errPage: { list?: string[]; info?: string[]; chapter?: string[] } = {};
    try {
      const l = parseErrPageField(editing.errList, "错误页特征·列表页");
      const i = parseErrPageField(editing.errInfo, "错误页特征·书籍页");
      const c = parseErrPageField(editing.errChapter, "错误页特征·正文页");
      if (l.length) errPage.list = l;
      if (i.length) errPage.info = i;
      if (c.length) errPage.chapter = c;
    } catch (e) {
      return toast(e instanceof Error ? e.message : "错误页特征填写无效", "err");
    }
    const body: Record<string, unknown> = {
      name,
      siteUrl,
      enabled: editing.enabled,
      charset: editing.charset,
      proxy: editing.proxy.trim(),
      cookies: editing.cookies.trim(),
      mirrorHosts: editing.mirrorHosts.trim(),
      insecureTLS: editing.insecureTLS,
      notes: editing.notes,
      listRule,
      bookRule,
      chapterRule,
      errPage, // 总是提供（空对象=清空全部特征，所见即所得）
    };
    if (editing.id) body.id = editing.id;
    setSaving(true);
    try {
      await api(editing.id ? "PUT" : "POST", "/api/scrape-rules", body);
      toast(editing.id ? "规则已保存" : "规则已创建", "ok");
      setEditing(null);
      await onRefresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "保存失败", "err");
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(r: ScrapeRule) {
    try {
      await api("PUT", "/api/scrape-rules", { ...r, enabled: !r.enabled });
      toast(r.enabled ? "规则已停用" : "规则已启用", "ok");
      await onRefresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败", "err");
    }
  }

  async function remove(r: ScrapeRule) {
    if (!window.confirm(`确认删除采集规则「${r.name}」？该操作不可恢复。`)) return;
    try {
      await api("DELETE", "/api/scrape-rules?id=" + encodeURIComponent(r.id));
      toast("规则已删除", "ok");
      await onRefresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "删除失败", "err");
    }
  }

  async function mirrorCheck(r: ScrapeRule) {
    setCheckingId(r.id);
    toast("镜像检测已启动：主域与各镜像并发探测（约 10-60 秒）", "info");
    try {
      const res = await api<MirrorCheckResult>("POST", "/api/scrape-rules/mirror-check", { id: r.id });
      setMirrorRes(res);
      setMirrorOpen(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "镜像检测失败", "err");
    } finally {
      setCheckingId(null);
    }
  }

  async function healthCheck() {
    setHealthChecking(true);
    try {
      const res = await api<{ message?: string }>("POST", "/api/scrape-rules/health-check", {});
      toast(res?.message || "巡检已启动", "ok");
      setTimeout(onRefresh, 5000);
      setTimeout(onRefresh, 20000);
    } catch (e) {
      toast(e instanceof Error ? e.message : "巡检失败", "err");
    } finally {
      setHealthChecking(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => openEdit(null)}>新建规则</Button>
        <Button size="sm" variant="outline" onClick={healthCheck} disabled={healthChecking}>
          {healthChecking ? "巡检中…" : "规则健康巡检"}
        </Button>
        <span className="text-xs text-muted-foreground">{rules.length} 条规则</span>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="thin-scroll max-h-[65vh] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-secondary/90 text-left text-muted-foreground backdrop-blur">
                <tr>
                  <th className="px-3 py-2 font-medium">ID</th>
                  <th className="px-3 py-2 font-medium">名称</th>
                  <th className="px-3 py-2 font-medium">站点</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 font-medium">镜像/错误页</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={6} className="px-3 py-6"><Skeleton className="h-6 w-full" /></td></tr>
                ) : rules.length ? (
                  rules.map((r) => {
                    const ep = errPageToObj(r.errPage);
                    const epCount = (ep.list?.length || 0) + (ep.info?.length || 0) + (ep.chapter?.length || 0);
                    const mirrors = (r.mirrorHosts || "").split(/[,\s]+/).filter(Boolean).length;
                    return (
                      <tr key={r.id} className="border-t border-border hover:bg-accent/40">
                        <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{r.id}</td>
                        <td className="px-3 py-1.5">
                          <span className="font-medium">{r.name}</span>
                          {r.notes ? (
                            <span className="block max-w-[220px] truncate text-[11px] text-muted-foreground" title={r.notes}>
                              {r.notes}
                            </span>
                          ) : null}
                        </td>
                        <td className="max-w-[220px] truncate px-3 py-1.5 text-muted-foreground" title={r.siteUrl}>
                          {r.siteUrl}
                        </td>
                        <td className="px-3 py-1.5">
                          <Badge variant={r.enabled ? "success" : "muted"}>{r.enabled ? "启用" : "停用"}</Badge>
                        </td>
                        <td className="px-3 py-1.5 text-muted-foreground">
                          {mirrors > 0 ? <Badge variant="outline" className="mr-1">镜像×{mirrors}</Badge> : null}
                          {epCount > 0 ? <Badge variant="warn">错误页×{epCount}</Badge> : <span className="text-stone-400">—</span>}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right">
                          <Button size="xs" variant="outline" className="mr-1" onClick={() => mirrorCheck(r)}
                            disabled={checkingId === r.id} title="镜像域名内容一致性检测（P3-2）">
                            {checkingId === r.id ? "检测中" : "镜像"}
                          </Button>
                          <Button size="xs" variant="outline" className="mr-1" onClick={() => openEdit(r)}>编辑</Button>
                          <Button size="xs" variant="ghost" className="mr-1" onClick={() => toggleEnabled(r)}>
                            {r.enabled ? "停用" : "启用"}
                          </Button>
                          <Button size="xs" variant="ghost" className="text-red-600 hover:text-red-700" onClick={() => remove(r)}>
                            删除
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr><td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">暂无规则</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* 编辑对话框 */}
      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        wide
        title={editing?.id ? `编辑采集规则 #${editing.id}` : "新建采集规则"}
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setEditing(null)}>取消</Button>
            <Button size="sm" onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
          </>
        }
      >
        {editing ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="rf-name">规则名称 *</Label>
                <Input id="rf-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rf-url">站点 URL *</Label>
                <Input id="rf-url" placeholder="https://example.com" value={editing.siteUrl}
                  onChange={(e) => setEditing({ ...editing, siteUrl: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rf-charset">字符集</Label>
                <Select id="rf-charset" value={editing.charset} onChange={(e) => setEditing({ ...editing, charset: e.target.value })}>
                  <option value="utf-8">utf-8</option>
                  <option value="gbk">gbk</option>
                  <option value="gb2312">gb2312</option>
                  <option value="big5">big5</option>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="rf-proxy">代理（可空）</Label>
                <Input id="rf-proxy" placeholder="http://user:pass@host:port" value={editing.proxy}
                  onChange={(e) => setEditing({ ...editing, proxy: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rf-mirror">镜像域名（逗号分隔，可空）</Label>
                <Input id="rf-mirror" placeholder="m1.example.com, m2.example.com" value={editing.mirrorHosts}
                  onChange={(e) => setEditing({ ...editing, mirrorHosts: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rf-cookies">Cookies（可空）</Label>
                <Input id="rf-cookies" value={editing.cookies} onChange={(e) => setEditing({ ...editing, cookies: e.target.value })} />
              </div>
            </div>
            <div className="flex flex-wrap gap-6 pt-1">
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={editing.enabled} onCheckedChange={(v) => setEditing({ ...editing, enabled: v })} id="rf-enabled" />
                启用规则
              </label>
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={editing.insecureTLS} onCheckedChange={(v) => setEditing({ ...editing, insecureTLS: v })} id="rf-tls" />
                忽略 TLS 证书错误
              </label>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-err-list">错误页特征 · 列表页（每行一条正则，至多 16 条 × 256 字符）</Label>
              <Textarea id="rf-err-list" className="font-mono text-xs" rows={3} value={editing.errList}
                onChange={(e) => setEditing({ ...editing, errList: e.target.value })}
                placeholder="正在 reviews…|验证码|Please complete the security check" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-err-info">错误页特征 · 书籍页（NovelErr）</Label>
              <Textarea id="rf-err-info" className="font-mono text-xs" rows={3} value={editing.errInfo}
                onChange={(e) => setEditing({ ...editing, errInfo: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-err-chapter">错误页特征 · 正文页（PubContentErr）</Label>
              <Textarea id="rf-err-chapter" className="font-mono text-xs" rows={3} value={editing.errChapter}
                onChange={(e) => setEditing({ ...editing, errChapter: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-list">listRule（JSON 对象）</Label>
              <Textarea id="rf-list" className="thin-scroll font-mono text-xs" rows={6} value={editing.listRule}
                onChange={(e) => setEditing({ ...editing, listRule: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-book">bookRule（JSON 对象）</Label>
              <Textarea id="rf-book" className="thin-scroll font-mono text-xs" rows={6} value={editing.bookRule}
                onChange={(e) => setEditing({ ...editing, bookRule: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-chapter">chapterRule（JSON 对象）</Label>
              <Textarea id="rf-chapter" className="thin-scroll font-mono text-xs" rows={6} value={editing.chapterRule}
                onChange={(e) => setEditing({ ...editing, chapterRule: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rf-notes">备注</Label>
              <Textarea id="rf-notes" rows={2} value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
            </div>
          </div>
        ) : null}
      </Dialog>

      {/* mirror-check 结果对话框 */}
      <Dialog open={mirrorOpen} onClose={() => setMirrorOpen(false)} title="镜像一致性检测结果">
        {mirrorRes ? (
          <div className="space-y-3 text-xs">
            <p className="text-muted-foreground">
              探针（{mirrorRes.probeKind === "list" ? "列表页" : "首页"}）：{mirrorRes.probe} — {mirrorRes.summary}
            </p>
            <table className="w-full">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">镜像</th>
                  <th className="py-1 font-medium">判定</th>
                  <th className="py-1 font-medium">详情</th>
                </tr>
              </thead>
              <tbody>
                {(mirrorRes.results || []).map((m, i) => (
                  <tr key={i} className="border-t border-border">
                    <td className="py-1.5 pr-2 break-all">{m.mirror}</td>
                    <td className="py-1.5 pr-2">
                      {m.verdict === "ok" ? (
                        <Badge variant="success">✓ ok</Badge>
                      ) : m.verdict === "diff" ? (
                        <Badge variant="warn">△ diff</Badge>
                      ) : (
                        <Badge variant="danger">✗ dead</Badge>
                      )}
                    </td>
                    <td className="py-1.5 text-muted-foreground">{m.detail || ""}</td>
                  </tr>
                ))}
                {!(mirrorRes.results || []).length ? (
                  <tr><td colSpan={3} className="py-3 text-center text-muted-foreground">无结果</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
