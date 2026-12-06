"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/* ============ 轻量 toast（context + 全局容器，对齐旧 admin toast 语义） ============ */

type ToastKind = "ok" | "err" | "info";
type ToastItem = { id: number; msg: string; kind: ToastKind };

const ToastCtx = React.createContext<{
  toast: (msg: string, kind?: ToastKind) => void;
}>({ toast: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const seq = React.useRef(1);

  const toast = React.useCallback((msg: string, kind: ToastKind = "info") => {
    const id = seq.current++;
    setItems((arr) => [...arr, { id, msg, kind }]);
    setTimeout(() => {
      setItems((arr) => arr.filter((t) => t.id !== id));
    }, kind === "err" ? 4200 : 3000);
  }, []);

  return (
    <ToastCtx.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div
            key={t.id}
            className={cn(
              "pointer-events-auto max-w-sm rounded-md border px-3 py-2 text-xs shadow-md",
              t.kind === "ok" && "border-emerald-200 bg-emerald-50 text-emerald-800",
              t.kind === "err" && "border-red-200 bg-red-50 text-red-700",
              t.kind === "info" && "border-stone-200 bg-white text-stone-700",
            )}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return React.useContext(ToastCtx);
}
