"use client";

import * as React from "react";
import { api } from "@/lib/api";
import { fmtTs } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import type { HealthData, ProxyPoolState, ScrapeTask } from "./types";
import { STATUS_LABEL, statusBadgeVariant } from "./types";

/**
 * 总览 tab：健康快照（dbOk/engine/ruleHealth）+ 代理池观测（R103）+ 最近任务速览。
 * 10s 可见轮询（对齐旧 admin 轮询语义：document.hidden 时跳过）。
 */
export function OverviewTab({ rulesCount }: { rulesCount: number }) {
  const { toast } = useToast();
  const [health, setHealth] = React.useState<HealthData | null>(null);
  const [pool, setPool] = React.useState<ProxyPoolState | null>(null);
  const [recent, setRecent] = React.useState<ScrapeTask[]>([]);
  const [harvesting, setHarvesting] = React.useState(false);

  const refresh = React.useCallback(async (silent = true) => {
    try {
      const [h, p, t] = await Promise.all([
        api<HealthData>("GET", "/api/health"),
        api<ProxyPoolState>("GET", "/api/proxypool").catch(() => null),
        api<{ list?: ScrapeTask[] }>("GET", "/api/scrape-tasks?page=1&pageSize=10").catch(() => null),
      ]);
      setHealth(h);
      if (p) setPool(p);
      if (t && t.list) setRecent(t.list);
    } catch (e) {
      if (!silent) toast(e instanceof Error ? e.message : "加载失败", "err");
    }
  }, [toast]);

  React.useEffect(() => {
    refresh(false);
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refresh(true);
    }, 10000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function harvest() {
    setHarvesting(true);
    try {
      await api("POST", "/api/proxypool/harvest");
      toast("收割已启动：拉候选→连通性测试→筛选补种约需 1-3 分钟，稍后自动刷新", "ok");
      setTimeout(() => refresh(true), 120000);
    } catch (e) {
      toast(e instanceof Error ? e.message : "收割失败", "err");
    } finally {
      setHarvesting(false);
    }
  }

  const eng = health?.engine;
  const rh = health?.ruleHealth;

  return (
    <div className="space-y-4">
      {/* 健康快照 */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription>服务状态</CardDescription>
            <CardTitle className="flex items-center gap-2">
              {!health ? (
                <Skeleton className="h-6 w-20" />
              ) : health.ok ? (
                <>
                  <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" aria-hidden />
                  运行中
                </>
              ) : (
                <>
                  <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden />
                  异常
                </>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            db {health ? (health.dbOk ? "OK" : "异常") : "…"} · engine{" "}
            {eng ? (eng.ok ? "OK" : "异常") : "…"} · runtime {health?.runtime || "—"}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>引擎累计请求</CardDescription>
            <CardTitle className="tabular-nums">
              {!eng ? <Skeleton className="h-6 w-24" /> : <>
                <span className="text-emerald-600">{eng.totalOK?.toLocaleString?.() ?? eng.totalOK}</span>
                <span className="text-sm font-normal text-muted-foreground"> 成功</span>
                <span className="text-sm font-normal text-red-500"> / {eng.totalFail?.toLocaleString?.() ?? eng.totalFail} 失败</span>
              </>}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {eng && eng.totalOK ? (
              <>成功率 {((eng.totalOK / (eng.totalOK + (eng.totalFail || 0))) * 100).toFixed(1)}%</>
            ) : "…"}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>规则体检（RuleHealth）</CardDescription>
            <CardTitle className="tabular-nums">
              {!rh ? <Skeleton className="h-6 w-16" /> : <>
                <span className={rh.healthy === rh.checked ? "text-emerald-600" : "text-amber-600"}>
                  {rh.healthy}/{rh.checked}
                </span>
                <span className="text-sm font-normal text-muted-foreground"> 健康</span>
              </>}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            采集规则 {rulesCount} 条 · 详见「规则」tab
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>代理池（R103）</CardDescription>
            <CardTitle className="tabular-nums">
              {!pool ? <Skeleton className="h-6 w-16" /> : <>
                <span className="text-emerald-600">{pool.alive ?? 0}</span>
                <span className="text-sm font-normal text-muted-foreground"> 存活 / {pool.total ?? 0} 总量</span>
              </>}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
            <span>最近收割 {pool?.lastHarvestAt ? fmtTs(pool.lastHarvestAt) : "尚未收割"}</span>
            <Button size="xs" variant="outline" onClick={harvest} disabled={harvesting}>
              {harvesting ? "收割中…" : "手动收割"}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* 代理池 top 快口 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">可用快口 top</CardTitle>
          <CardDescription>等待收割轮询时可点上方「手动收割一轮」（约 1-3 分钟）</CardDescription>
        </CardHeader>
        <CardContent className="thin-scroll max-h-28 overflow-y-auto text-xs text-muted-foreground">
          {pool?.top?.length ? (
            pool.top.map((t, i) => (
              <span key={i} className="mr-4 inline-block">
                [{t.ms}ms·✓{t.okN}] {t.proxy}
              </span>
            ))
          ) : (
            <span className="text-stone-400">暂无可用快口</span>
          )}
        </CardContent>
      </Card>

      {/* 最近任务 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">最近任务（10 条）</CardTitle>
          <CardDescription>详情与操作见「任务」tab</CardDescription>
        </CardHeader>
        <CardContent className="thin-scroll max-h-80 overflow-y-auto p-0">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-secondary/80 text-left text-muted-foreground backdrop-blur">
              <tr>
                <th className="px-3 py-2 font-medium">ID</th>
                <th className="px-3 py-2 font-medium">模式</th>
                <th className="px-3 py-2 font-medium">目标</th>
                <th className="px-3 py-2 font-medium">状态</th>
                <th className="px-3 py-2 font-medium">进度</th>
                <th className="px-3 py-2 font-medium">章节</th>
                <th className="px-3 py-2 font-medium">更新</th>
              </tr>
            </thead>
            <tbody>
              {recent.length ? (
                recent.map((t) => (
                  <tr key={t.id} className="border-t border-border">
                    <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{t.id}</td>
                    <td className="px-3 py-1.5">{t.mode}</td>
                    <td className="max-w-[280px] truncate px-3 py-1.5" title={t.targetUrl}>
                      {t.targetUrl}
                    </td>
                    <td className="px-3 py-1.5">
                      <Badge variant={statusBadgeVariant(t.status)}>{STATUS_LABEL[t.status] || t.status}</Badge>
                    </td>
                    <td className="px-3 py-1.5 tabular-nums">{t.done}/{t.total}</td>
                    <td className="px-3 py-1.5 tabular-nums">{t.chapters ?? 0}</td>
                    <td className="px-3 py-1.5 text-muted-foreground">{fmtTs(t.updatedAt)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">暂无任务</td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
