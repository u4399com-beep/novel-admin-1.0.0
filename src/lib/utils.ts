import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** 毫秒时间戳 → 'YYYY-MM-DD HH:mm'（0/负值回退 '—'，对齐旧 admin fmtTs） */
export function fmtTs(ms: number | string | null | undefined): string {
  const n = Number(ms);
  if (!n || n <= 0) return "—";
  const d = new Date(n);
  const p = (x: number) => (x < 10 ? "0" : "") + x;
  return (
    d.getFullYear() +
    "-" +
    p(d.getMonth() + 1) +
    "-" +
    p(d.getDate()) +
    " " +
    p(d.getHours()) +
    ":" +
    p(d.getMinutes())
  );
}

/** 字数格式化：万字口径（对齐旧 admin fmtWords） */
export function fmtWords(n: number | string | null | undefined): string {
  const v = Number(n) || 0;
  if (v >= 10000) {
    const w = (v / 10000).toFixed(1).replace(/\.0$/, "");
    return w + "万字";
  }
  return v + "字";
}

/** 时长格式化：秒 → '1h23m' / '45m' / '30s' */
export function fmtDur(sec: number | null | undefined): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s >= 3600) return Math.floor(s / 3600) + "h" + Math.floor((s % 3600) / 60) + "m";
  if (s >= 60) return Math.floor(s / 60) + "m" + (s % 60) + "s";
  return s + "s";
}
