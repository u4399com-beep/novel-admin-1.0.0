"use client";

import * as React from "react";
import { api } from "@/lib/api";
import { fmtTs, fmtDur } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import type { ScrapeRule, ScrapeTask, TaskStatus } from "./types";
import { CANCELABLE, EDITABLE, RESTARTABLE, STATUS_LABEL, statusBadgeVariant } from "./types";

/**
 * 任务 tab：三态创建（list 范围页/R104 起止页 + single 单本 + idrange ID 遍历/R200
 * 区间护栏）+ 分页列表（20/页）+ 状态机操作（暂停/恢复/停止/重启/删除）+ 日志查看
 * （执行中自动跟随）+ 终态编辑（PUT）+ 批量恢复暂停（resume-paused）+ 10s 可见轮询。
 */
const PAGE_SIZE = 20;

export function TasksTab({ rules }: { rules: ScrapeRule[] }) {
  const { toast } = useToast();

  // 列表状态
  const [tasks, setTasks] = React.useState<ScrapeTask[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const [loading, setLoading] = React.useState(false);
  const [busyId, setBusyId] = React.useState<number | null>(null);

  // 创建表单
  const [mode, setMode] = React.useState<"list" | "single" | "idrange">("list");
  const [targetUrl, setTargetUrl] = React.useState("");
  const [pages, setPages] = React.useState("1");
  const [pageFrom, setPageFrom] = React.useState("");
  const [pageTo, setPageTo] = React.useState("");
  const [idFrom, setIdFrom] = React.useState("");
  const [idTo, setIdTo] = React.useState("");
  const [ruleId, setRuleId] = React.useState("");
  const [storage, setStorage] = React.useState("db");
  const [creating, setCreating] = React.useState(false);

  // 日志
  const [logOpen, setLogOpen] = React.useState(false);
  const [logTask, setLogTask] = React.useState<ScrapeTask | null>(null);
  const [logText, setLogText] = React.useState("");
  const logTimer = React.useRef<ReturnType<typeof setInterval> | null>(null);

  // 编辑
  const [editTask, setEditTask] = React.useState<ScrapeTask | null>(null);
  const [editForm, setEditForm] = React.useState({ mode: "list", targetUrl: "", pages: "1", pageFrom: "", pageTo: "", ruleId: "" });
  const [saving, setSaving] = React.useState(false);

  const refresh = React.useCallback(
    async (silent = true, p = page) => {
      if (!silent) setLoading(true);
      try {
        const res = await api<{ list?: ScrapeTask[]; total?: number; page?: number }>(
          "GET",
          `/api/scrape-tasks?page=${p}&pageSize=${PAGE_SIZE}`,
        );
        setTasks(res.list || []);
        setTotal(res.total || 0);
        if (res.page) setPage(res.page);
      } catch (e) {
        if (!silent) toast(e instanceof Error ? e.message : "加载失败", "err");
      } finally {
        setLoading(false);
      }
    },
    [page, toast],
  );

  React.useEffect(() => {
    refresh(false, 1);
    setPage(1);
  }, [refresh]);

  React.useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refresh(true);
    }, 10000);
    return () => clearInterval(timer);
  }, [refresh]);

  // 日志自动跟随（执行中任务）
  React.useEffect(() => {
    if (logTimer.current) {
      clearInterval(logTimer.current);
      logTimer.current = null;
    }
    if (!logOpen || !logTask) return;
    const id = logTask.id;
    const load = async () => {
      try {
        const d = await api<{ task?: ScrapeTask & { log?: string } }>("GET", "/api/scrape-tasks/" + id);
        const t = d?.task || {};
        setLogText(t.log || "暂无日志");
        setLogTask((prev) => (prev ? { ...prev, status: t.status || prev.status } : prev));
      } catch {
        /* 静默 */
      }
    };
    load();
    const st = logTask.status;
    if (st === "pending" || st === "running") {
      logTimer.current = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        load();
      }, 5000);
    }
    return () => {
      if (logTimer.current) clearInterval(logTimer.current);
      logTimer.current = null;
    };
  }, [logOpen, logTask?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function createTask() {
    const url = targetUrl.trim();
    if (!url) return toast("请输入目标 URL", "err");
    const body: Record<string, unknown> = { mode, targetUrl: url, pages: 1 };
    if (mode === "list") {
      const p = Math.floor(Number(pages) || 0);
      if (p < 1 || p > 999) return toast("列表页数需为 1-999 的整数", "err");
      body.pages = p;
      const pf = Math.floor(Number(pageFrom) || 0);
      const pt = Math.floor(Number(pageTo) || 0);
      if (pf > 9999 || pt > 9999) return toast("起止页需为 1-9999 的整数", "err");
      if (pf > 0 && pt > 0 && pf > pt) return toast("起始页不能大于结束页", "err");
      if (pf > 0) body.pageFrom = pf;
      if (pt > 0) body.pageTo = pt;
    }
    if (mode === "idrange") {
      if (!url.includes("{id}"))
        return toast("ID 遍历模式的目标 URL 必须含 {id} 占位符（如 /book/{id}.html）", "err");
      const idf = Math.floor(Number(idFrom) || 0);
      const idt = Math.floor(Number(idTo) || 0);
      if (idf < 1 || idt < 1) return toast("ID 遍历模式必须填写起始 ID 与结束 ID", "err");
      if (idf > idt) return toast("起始 ID 不能大于结束 ID", "err");
      if (idt - idf + 1 > 20000)
        return toast("ID 区间过大（上限 20000 个）：杰奇系站点 ID 空洞率高，请分批建任务", "err");
      body.idFrom = idf;
      body.idTo = idt;
    }
    if (ruleId) body.ruleId = Number(ruleId);
    if (storage && storage !== "db") body.storageMode = storage;
    setCreating(true);
    try {
      await api("POST", "/api/scrape-tasks", body);
      toast("采集任务已创建，等待 runner 领取执行", "ok");
      setTargetUrl("");
      setPage(1);
      await refresh(true, 1);
    } catch (e) {
      toast(e instanceof Error ? e.message : "创建失败", "err");
    } finally {
      setCreating(false);
    }
  }

  async function taskAction(act: string, id: number, okMsg: string) {
    if (act === "del" && !window.confirm(`确认删除任务 #${id}？进度与任务记录将一并删除。`)) return;
    setBusyId(id);
    try {
      if (act === "del") await api("DELETE", "/api/scrape-tasks/" + id);
      else await api("PATCH", "/api/scrape-tasks/" + id, { action: act });
      if (okMsg) toast(okMsg, "ok");
      await refresh(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败", "err");
    } finally {
      setBusyId(null);
    }
  }

  function openEdit(t: ScrapeTask) {
    setEditTask(t);
    setEditForm({
      mode: t.mode,
      targetUrl: t.targetUrl,
      pages: String(t.pages || 1),
      pageFrom: t.pageFrom && t.pageFrom > 0 ? String(t.pageFrom) : "",
      pageTo: t.pageTo && t.pageTo > 0 ? String(t.pageTo) : "",
      ruleId: t.ruleId ? String(t.ruleId) : "",
    });
  }

  async function saveEdit() {
    if (!editTask) return;
    const url = editForm.targetUrl.trim();
    if (!url) return toast("请输入目标 URL", "err");
    const body: Record<string, unknown> = { mode: editForm.mode, targetUrl: url };
    body.ruleId = editForm.ruleId ? Number(editForm.ruleId) : null; // null = 不使用规则（后端清空）
    if (editForm.mode === "list") {
      const p = Math.floor(Number(editForm.pages) || 0);
      if (p < 1 || p > 999) return toast("列表页数需为 1-999 的整数", "err");
      body.pages = p;
      const pf = Math.floor(Number(editForm.pageFrom) || 0);
      const pt = Math.floor(Number(editForm.pageTo) || 0);
      if (pf > 0) body.pageFrom = pf;
      if (pt > 0) body.pageTo = pt;
      if (pf > 0 && pt > 0 && pf > pt) return toast("起始页不能大于结束页", "err");
    }
    setSaving(true);
    try {
      await api("PUT", "/api/scrape-tasks/" + editTask.id, body);
      toast(`任务 #${editTask.id} 已更新`, "ok");
      setEditTask(null);
      await refresh(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "保存失败", "err");
    } finally {
      setSaving(false);
    }
  }

  async function resumeAll() {
    try {
      const res = await api<{ message?: string }>("POST", "/api/scrape-tasks/resume-paused", {});
      toast(res?.message || "已批量恢复暂停任务", "ok");
      await refresh(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "批量恢复失败", "err");
    }
  }

  function ruleName(rid: number | null): string {
    if (!rid) return "无规则";
    const r = rules.find((x) => x.id === rid);
    return r ? r.name : `#${rid}`;
  }

  function openLog(t: ScrapeTask) {
    setLogTask(t);
    setLogText("日志加载中…");
    setLogOpen(true);
  }

  return (
    <div className="space-y-3">
      {/* 创建 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">新建采集任务</CardTitle>
          <CardDescription>
            范围=列表页翻页采全站 · 单本=单书页起采 · ID遍={"{id}"} 占位符区间直取（关关 GetIds 同类，R200）
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="nt-mode">模式</Label>
              <Select id="nt-mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="list">范围（列表页翻页）</option>
                <option value="single">单本</option>
                <option value="idrange">ID 遍历（{"{id}"} 区间）</option>
              </Select>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="nt-url">目标 URL</Label>
              <Input id="nt-url" placeholder={mode === "idrange" ? "https://example.com/book/{id}.html" : "https://example.com/sort/1/1"}
                value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="nt-rule">规则</Label>
              <Select id="nt-rule" value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
                <option value="">不使用规则</option>
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </Select>
            </div>
            {mode === "list" ? (
              <>
                <div className="space-y-1">
                  <Label htmlFor="nt-pages">列表页数（1-999）</Label>
                  <Input id="nt-pages" type="number" min={1} max={999} value={pages} onChange={(e) => setPages(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="nt-pf">起始页（可选）</Label>
                  <Input id="nt-pf" type="number" min={1} placeholder="留空=从第 1 页" value={pageFrom} onChange={(e) => setPageFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="nt-pt">结束页（可选）</Label>
                  <Input id="nt-pt" type="number" min={1} placeholder="留空=采到页数上限" value={pageTo} onChange={(e) => setPageTo(e.target.value)} />
                </div>
              </>
            ) : null}
            {mode === "idrange" ? (
              <>
                <div className="space-y-1">
                  <Label htmlFor="nt-idf">起始 ID</Label>
                  <Input id="nt-idf" type="number" min={1} value={idFrom} onChange={(e) => setIdFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="nt-idt">结束 ID（区间 ≤ 20000）</Label>
                  <Input id="nt-idt" type="number" min={1} value={idTo} onChange={(e) => setIdTo(e.target.value)} />
                </div>
              </>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="nt-storage">存储模式</Label>
              <Select id="nt-storage" value={storage} onChange={(e) => setStorage(e.target.value)}>
                <option value="db">数据库</option>
                <option value="txt">TXT 文件（一章一文件）</option>
                <option value="both">双写（库+TXT）</option>
              </Select>
            </div>
            <div className="flex items-end">
              <Button onClick={createTask} disabled={creating} className="w-full">
                {creating ? "创建中…" : "创建任务"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 列表 */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-sm">任务列表（共 {total}）</CardTitle>
            <CardDescription>10 秒自动轮询（页面可见时）</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" onClick={resumeAll}>批量恢复暂停</Button>
            <Button size="xs" variant="outline" onClick={() => refresh(false)}>刷新</Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="thin-scroll max-h-[60vh] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-secondary/90 text-left text-muted-foreground backdrop-blur">
                <tr>
                  <th className="px-3 py-2 font-medium">ID</th>
                  <th className="px-3 py-2 font-medium">模式</th>
                  <th className="px-3 py-2 font-medium">规则</th>
                  <th className="px-3 py-2 font-medium">目标</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 font-medium">页进度</th>
                  <th className="px-3 py-2 font-medium">章节</th>
                  <th className="px-3 py-2 font-medium">更新</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={9} className="px-3 py-6"><Skeleton className="h-6 w-full" /></td></tr>
                ) : tasks.length ? (
                  tasks.map((t) => {
                    const busy = busyId === t.id;
                    const dur = t.createdAt && t.updatedAt ? (t.updatedAt - t.createdAt) / 1000 : null;
                    return (
                      <tr key={t.id} className="border-t border-border hover:bg-accent/40">
                        <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{t.id}</td>
                        <td className="whitespace-nowrap px-3 py-1.5">
                          <Badge variant="muted">{t.mode === "list" ? "范围" : t.mode === "idrange" ? "ID遍" : "单本"}</Badge>
                          {t.mode === "idrange" && (t.idFrom || t.idTo) ? (
                            <Badge variant="outline" className="ml-1" title="ID 遍历区间（R200）">
                              {(t.idFrom || "?")}-{(t.idTo || "?")}
                            </Badge>
                          ) : null}
                          {t.mode === "list" && ((t.pageFrom && t.pageFrom > 0) || (t.pageTo && t.pageTo > 0)) ? (
                            <Badge variant="outline" className="ml-1" title="范围采集起止页（R104）">
                              第{t.pageFrom || 1}-{t.pageTo || t.pages || "?"}页
                            </Badge>
                          ) : null}
                          {t.storageMode === "txt" ? <Badge variant="outline" className="ml-1">TXT</Badge> : null}
                          {t.storageMode === "both" ? <Badge variant="muted" className="ml-1">双写</Badge> : null}
                        </td>
                        <td className="max-w-[120px] truncate px-3 py-1.5" title={ruleName(t.ruleId)}>{ruleName(t.ruleId)}</td>
                        <td className="max-w-[200px] px-3 py-1.5">
                          <span className="block truncate" title={t.targetUrl}>{t.targetUrl}</span>
                          {t.message ? (
                            <span className="block truncate text-[11px] text-muted-foreground" title={t.message}>{t.message}</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-1.5">
                          <Badge variant={statusBadgeVariant(t.status)}>{STATUS_LABEL[t.status] || t.status}</Badge>
                          {dur && t.status === "running" ? (
                            <span className="ml-1 text-[11px] text-muted-foreground">{fmtDur(dur)}</span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{t.done}/{t.total}</td>
                        <td className="px-3 py-1.5 tabular-nums">{t.chapters ?? 0}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted-foreground">{fmtTs(t.updatedAt)}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right">
                          <Button size="xs" variant="outline" className="mr-1" onClick={() => openLog(t)}>日志</Button>
                          {t.status === "running" ? (
                            <Button size="xs" variant="outline" className="mr-1" disabled title="执行中不可编辑，请先暂停">编辑</Button>
                          ) : EDITABLE.includes(t.status as TaskStatus) ? (
                            <Button size="xs" variant="outline" className="mr-1" onClick={() => openEdit(t)}>编辑</Button>
                          ) : null}
                          {t.status === "paused" ? (
                            <Button size="xs" variant="outline" className="mr-1" disabled={busy}
                              onClick={() => taskAction("resume", t.id, `任务 #${t.id} 已恢复`)}>恢复</Button>
                          ) : null}
                          {CANCELABLE.includes(t.status as TaskStatus) ? (
                            <Button size="xs" variant="outline" className="mr-1 text-amber-700" disabled={busy}
                              onClick={() => taskAction("cancel", t.id, `任务 #${t.id} 停止指令已下发`)}>停止</Button>
                          ) : null}
                          {RESTARTABLE.includes(t.status as TaskStatus) ? (
                            <Button size="xs" variant="outline" className="mr-1 text-emerald-700" disabled={busy}
                              onClick={() => taskAction("restart", t.id, `任务 #${t.id} 重启（进度清零）`)}>重启</Button>
                          ) : null}
                          <Button size="xs" variant="ghost" className="text-red-600 hover:text-red-700" disabled={busy}
                            onClick={() => taskAction("del", t.id, "")}>删除</Button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr><td colSpan={9} className="px-3 py-6 text-center text-muted-foreground">暂无任务，请在上方创建</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground">
            <span>第 {page} / {totalPages} 页</span>
            <div className="flex gap-2">
              <Button size="xs" variant="outline" disabled={page <= 1} onClick={() => { const p = page - 1; setPage(p); refresh(true, p); }}>上一页</Button>
              <Button size="xs" variant="outline" disabled={page >= totalPages} onClick={() => { const p = page + 1; setPage(p); refresh(true, p); }}>下一页</Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 日志 */}
      <Dialog open={logOpen} onClose={() => setLogOpen(false)} wide
        title={`任务 #${logTask?.id ?? ""} 日志（${logTask ? STATUS_LABEL[logTask.status] || logTask.status : ""}）`}>
        <pre className="thin-scroll max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-stone-950 p-3 font-mono text-[11px] leading-5 text-stone-100">
          {logText}
        </pre>
      </Dialog>

      {/* 编辑 */}
      <Dialog open={editTask !== null} onClose={() => setEditTask(null)} title={`编辑任务 #${editTask?.id ?? ""}`}
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setEditTask(null)}>取消</Button>
            <Button size="sm" onClick={saveEdit} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
          </>
        }>
        {editTask ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="et-mode">模式</Label>
              <Select id="et-mode" value={editForm.mode}
                onChange={(e) => setEditForm({ ...editForm, mode: e.target.value })}>
                <option value="list">范围</option>
                <option value="single">单本</option>
              </Select>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="et-url">目标 URL</Label>
              <Input id="et-url" value={editForm.targetUrl}
                onChange={(e) => setEditForm({ ...editForm, targetUrl: e.target.value })} />
            </div>
            {editForm.mode === "list" ? (
              <>
                <div className="space-y-1">
                  <Label htmlFor="et-pages">列表页数</Label>
                  <Input id="et-pages" type="number" min={1} max={999} value={editForm.pages}
                    onChange={(e) => setEditForm({ ...editForm, pages: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="et-rule">规则</Label>
                  <Select id="et-rule" value={editForm.ruleId}
                    onChange={(e) => setEditForm({ ...editForm, ruleId: e.target.value })}>
                    <option value="">不使用规则</option>
                    {rules.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="et-pf">起始页（可选）</Label>
                  <Input id="et-pf" type="number" min={1} value={editForm.pageFrom}
                    onChange={(e) => setEditForm({ ...editForm, pageFrom: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="et-pt">结束页（可选）</Label>
                  <Input id="et-pt" type="number" min={1} value={editForm.pageTo}
                    onChange={(e) => setEditForm({ ...editForm, pageTo: e.target.value })} />
                </div>
              </>
            ) : (
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="et-rule">规则</Label>
                <Select id="et-rule" value={editForm.ruleId}
                  onChange={(e) => setEditForm({ ...editForm, ruleId: e.target.value })}>
                  <option value="">不使用规则</option>
                  {rules.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </Select>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground sm:col-span-2">
              终态任务保存后可点「重启」以新参数重新入队（进度清零）。
            </p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
