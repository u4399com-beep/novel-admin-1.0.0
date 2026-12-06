"use client";

import * as React from "react";
import { api } from "@/lib/api";
import { Activity, BookMarked, ListChecks, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tabs } from "@/components/ui/tabs";
import { ToastProvider } from "@/components/ui/toast";
import { OverviewTab } from "@/components/admin/overview";
import { RulesTab } from "@/components/admin/rules";
import { TasksTab } from "@/components/admin/tasks";
import { ToolsTab } from "@/components/admin/tools";
import type { ScrapeRule } from "@/components/admin/types";

/**
 * 管理系统 SPA 主页（R201 前后端分离）：
 * - 单路由 /（沙箱预览契约），tab 内部状态切换
 * - 数据全部来自既有 backend-go JSON API（/api/* 经 rewrites 代理到 :3100，零后端改动）
 * - 规则数据在顶层装载一次（任务/规则两 tab 共用 ruleId→name 映射）
 */
const TAB_ITEMS = [
  { value: "overview", label: "总览", icon: <Activity className="h-4 w-4" aria-hidden /> },
  { value: "rules", label: "采集规则", icon: <BookMarked className="h-4 w-4" aria-hidden /> },
  { value: "tasks", label: "采集任务", icon: <ListChecks className="h-4 w-4" aria-hidden /> },
  { value: "tools", label: "内容工具", icon: <Wrench className="h-4 w-4" aria-hidden /> },
];

function AdminApp() {
  const [tab, setTab] = React.useState("overview");
  const [rules, setRules] = React.useState<ScrapeRule[]>([]);
  const [rulesLoading, setRulesLoading] = React.useState(true);
  const [bootErr, setBootErr] = React.useState("");

  const refreshRules = React.useCallback(async () => {
    try {
      const list = await api<ScrapeRule[]>("GET", "/api/scrape-rules");
      setRules(list || []);
      setBootErr("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "加载失败";
      setBootErr(msg);
    } finally {
      setRulesLoading(false);
    }
  }, []);

  React.useEffect(() => {
    refreshRules();
  }, [refreshRules]);

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-4 px-3 py-4 sm:px-6">
      {/* 顶栏 */}
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <BookMarked className="h-5 w-5" aria-hidden />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">青阅文学 · 管理系统</h1>
            <p className="text-xs text-muted-foreground">
              前后端分离形态（R201）——Next.js 前端 · backend-go API（:3100）· scraper-go 引擎（:3030）
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {bootErr ? (
            <Badge variant="danger" title={bootErr}>后端连接异常</Badge>
          ) : (
            <Badge variant="success">API 就绪</Badge>
          )}
          <Badge variant="outline">{rules.length} 规则</Badge>
        </div>
      </header>

      <Tabs items={TAB_ITEMS} value={tab} onChange={setTab} />

      <main className="flex-1">
        {tab === "overview" ? <OverviewTab rulesCount={rules.length} /> : null}
        {tab === "rules" ? <RulesTab rules={rules} loading={rulesLoading} onRefresh={refreshRules} /> : null}
        {tab === "tasks" ? <TasksTab key={rules.length} rules={rules} /> : null}
        {tab === "tools" ? <ToolsTab /> : null}
      </main>

      <footer className="mt-auto border-t border-border pt-3 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>青阅文学管理系统 · 旧版完整面板经「内容工具」tab 入口直达</span>
          <span>数据源：backend-go（:3100）SQLite · 引擎：scraper-go（:3030）</span>
        </div>
      </footer>
    </div>
  );
}

export default function Page() {
  return (
    <ToastProvider>
      <AdminApp />
    </ToastProvider>
  );
}
