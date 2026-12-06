"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export type TabItem = { value: string; label: string; icon?: React.ReactNode };

/** 零依赖 Tabs（受控） */
export function Tabs({
  items,
  value,
  onChange,
  className,
}: {
  items: TabItem[];
  value: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label="管理面板导航"
      className={cn(
        "flex gap-1 overflow-x-auto rounded-lg border border-border bg-card p-1 thin-scroll",
        className,
      )}
    >
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          type="button"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cn(
            "inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors",
            value === it.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}
        >
          {it.icon}
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-stone-200/70", className)} />;
}
