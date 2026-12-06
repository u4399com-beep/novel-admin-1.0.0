/** 共享类型（对齐 backend-go API 契约：api_scrape_rules.go / api_scrape_tasks.go 等） */

export interface ErrPageRule {
  list?: string[];
  info?: string[];
  chapter?: string[];
}

export interface ScrapeRule {
  id: number;
  name: string;
  siteUrl: string;
  enabled: boolean;
  charset?: string;
  proxy?: string;
  insecureTLS?: boolean;
  cookies?: string;
  listRule?: Record<string, unknown>;
  bookRule?: Record<string, unknown>;
  chapterRule?: Record<string, unknown>;
  notes?: string;
  mirrorHosts?: string;
  errPage?: ErrPageRule | string | null;
  minTier?: number;
}

export type TaskStatus =
  | "pending"
  | "running"
  | "paused"
  | "failed"
  | "partial"
  | "canceled"
  | "success";

export interface ScrapeTask {
  id: number;
  ruleId: number | null;
  mode: "list" | "single" | "idrange" | string;
  storageMode?: "db" | "txt" | "both" | string;
  targetUrl: string;
  pages?: number;
  pageFrom?: number;
  pageTo?: number;
  idFrom?: number;
  idTo?: number;
  status: TaskStatus;
  total: number;
  done: number;
  chapters?: number;
  chaptersDone?: number;
  chaptersTotal?: number;
  created?: number;
  createdAt?: number;
  updatedAt?: number;
  message?: string;
}

export interface HealthData {
  ok?: boolean;
  dbOk?: boolean;
  service?: string;
  runtime?: string;
  version?: string;
  time?: string;
  engine?: { ok?: boolean; totalOK?: number; totalFail?: number };
  ruleHealth?: { checked?: number; healthy?: number };
}

export interface ProxyPoolState {
  total?: number;
  alive?: number;
  dead?: number;
  rulesWaiting?: number;
  lastHarvestAt?: number;
  top?: Array<{ ms: number | string; okN: number | string; proxy: string }>;
}

export interface MirrorCheckResult {
  probeKind?: string;
  probe?: string;
  summary?: string;
  results?: Array<{ mirror: string; verdict: "ok" | "diff" | "dead" | string; detail?: string }>;
}

/** 任务状态机（对齐旧 admin 常量） */
export const EDITABLE: TaskStatus[] = ["pending", "paused", "failed", "partial", "canceled", "success"];
export const CANCELABLE: TaskStatus[] = ["pending", "running", "paused"];
export const RESTARTABLE: TaskStatus[] = ["failed", "partial", "canceled", "success"];

export function statusBadgeVariant(s: TaskStatus) {
  switch (s) {
    case "running":
      return "success" as const;
    case "success":
      return "default" as const;
    case "paused":
      return "warn" as const;
    case "failed":
    case "partial":
      return "danger" as const;
    default:
      return "muted" as const;
  }
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  pending: "排队",
  running: "执行中",
  paused: "已暂停",
  failed: "失败",
  partial: "部分完成",
  canceled: "已停止",
  success: "已完成",
};

export function errPageToObj(ep: ScrapeRule["errPage"]): ErrPageRule {
  if (ep && typeof ep === "object" && !Array.isArray(ep)) return ep as ErrPageRule;
  return {};
}
