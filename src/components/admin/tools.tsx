"use client";

import * as React from "react";
import { api, LEGACY_ADMIN_URL } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

/**
 * 工具 tab：内容体检与修复组（smart-fill 预检+执行 / 乱序重排 / 孤儿骨架清理）
 * + 代理池连通性测试 + 旧版完整面板入口（书籍/章节/分类/PSEO/设置编辑器在旧面板，
 * 经 XTransformPort 透传直达 backend-go :3100——过渡期全能力闭环）。
 */
export function ToolsTab() {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [proxyPool, setProxyPool] = React.useState("");
  const [proxyOut, setProxyOut] = React.useState<string>("");

  async function smartFill() {
    setBusy("smart-fill");
    try {
      const rep = await api<{ report?: string; ok?: boolean }>("GET", "/api/novels/smart-fill");
      toast(rep?.report ? rep.report.slice(0, 120) : "预检完成", "info");
      const res = await api<{ message?: string; filled?: number }>("POST", "/api/novels/smart-fill", { limit: 50 });
      toast(res?.message || `智能填充完成（${res?.filled ?? 0} 章）`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "智能填充失败", "err");
    } finally {
      setBusy(null);
    }
  }

  async function resortChapters() {
    setBusy("resort");
    try {
      const rep = await api<{ report?: string }>("GET", "/api/novels/resort-chapters");
      toast(rep?.report ? rep.report.slice(0, 120) : "预检完成", "info");
      const res = await api<{ message?: string }>("POST", "/api/novels/resort-chapters", {});
      toast(res?.message || "乱序重排完成", "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "重排失败", "err");
    } finally {
      setBusy(null);
    }
  }

  async function orphanSkeletons() {
    setBusy("orphan");
    try {
      const rep = await api<{ candidates?: Array<{ id: number }>; report?: string }>(
        "GET",
        "/api/novels/orphan-skeletons",
      );
      const cands = rep?.candidates || [];
      if (!cands.length) {
        toast(rep?.report || "未发现孤儿骨架", "ok");
        return;
      }
      if (!window.confirm(`发现 ${cands.length} 个孤儿骨架书，确认清理？`)) return;
      await api("POST", "/api/novels/orphan-skeletons", { ids: cands.map((c) => c.id) });
      toast(`已清理 ${cands.length} 个孤儿骨架`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "清理失败", "err");
    } finally {
      setBusy(null);
    }
  }

  async function testProxy() {
    setBusy("proxy");
    setProxyOut("");
    try {
      const pool = proxyPool.trim();
      const res = await api<{ results?: Array<{ proxy: string; ms: number | string; ok: boolean; err?: string }>; message?: string }>(
        "POST",
        "/api/scrape/proxy-pool/test",
        pool ? { pool } : {},
      );
      const items = res.results || [];
      if (!items.length) {
        toast(res.message || "代理池为空", "err");
        return;
      }
      setProxyOut(
        items
          .map((r) => (r.ok ? `✓ ${r.proxy}（${r.ms}ms）` : `✗ ${r.proxy}（${r.err || "失败"}）`))
          .join("\n"),
      );
      toast(`探测完成：${items.filter((r) => r.ok).length}/${items.length} 可用`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "探测失败", "err");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">内容体检与修复</CardTitle>
            <CardDescription>预检报告先行（GET），执行在后（POST）——与旧面板同语义</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <div>
                <p className="text-xs font-medium">智能填充（smart-fill）</p>
                <p className="text-[11px] text-muted-foreground">优先近源、预算闸保护，单批 limit=50</p>
              </div>
              <Button size="sm" variant="outline" onClick={smartFill} disabled={busy !== null}>
                {busy === "smart-fill" ? "执行中…" : "执行"}
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <div>
                <p className="text-xs font-medium">章节乱序重排（resort-chapters）</p>
                <p className="text-[11px] text-muted-foreground">按章名序号全库重排目录序</p>
              </div>
              <Button size="sm" variant="outline" onClick={resortChapters} disabled={busy !== null}>
                {busy === "resort" ? "执行中…" : "执行"}
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <div>
                <p className="text-xs font-medium">孤儿骨架清理（orphan-skeletons）</p>
                <p className="text-[11px] text-muted-foreground">无正文且无来源的空壳书清理（需确认）</p>
              </div>
              <Button size="sm" variant="outline" onClick={orphanSkeletons} disabled={busy !== null}>
                {busy === "orphan" ? "执行中…" : "扫描+清理"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">代理池连通性测试</CardTitle>
            <CardDescription>单口探测最长 8 秒；pool 留空测全池</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                <Label htmlFor="tp-pool">指定代理（可空 = 全池抽样）</Label>
                <Input id="tp-pool" placeholder="http://user:pass@host:port" value={proxyPool}
                  onChange={(e) => setProxyPool(e.target.value)} />
              </div>
              <Button size="sm" variant="outline" onClick={testProxy} disabled={busy !== null}>
                {busy === "proxy" ? "探测中…" : "探测"}
              </Button>
            </div>
            {proxyOut ? (
              <pre className="thin-scroll max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-secondary p-2 font-mono text-[11px]">
                {proxyOut}
              </pre>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">旧版完整面板（过渡期全能力入口）</CardTitle>
          <CardDescription>
            书籍编辑、章节编辑、分类管理/智能归并、PSEO、站点设置、翻译缓存等高频编辑器暂在旧面板；
            经 Next rewrites 代理直达 backend-go（:3100），数据同源零割裂。后续迭代逐域迁入本面板。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <a href={LEGACY_ADMIN_URL}
            className="inline-flex h-9 items-center rounded-md border border-border bg-card px-4 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground">
            打开旧版管理面板 ↗
          </a>
        </CardContent>
      </Card>
    </div>
  );
}
