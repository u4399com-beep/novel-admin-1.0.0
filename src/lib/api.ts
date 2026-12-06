/**
 * api.ts —— 统一 fetch 封装（对齐旧 admin.js api() 契约）。
 *
 * - 相对路径 /api/*，经 Next rewrites 代理到 backend-go（:3100），浏览器零感知
 * - R135 P0 管理令牌：URL ?token=xxx 首访写入 localStorage，之后统一携带
 *   X-Admin-Token 头（后端 ADMIN_TOKEN 启用态必需；未启用态忽略，零副作用）
 * - 502 → 后端不可达明确报错；非 2xx → 读 JSON error/detail/message 抛出
 */

const TOKEN_KEY = "adminToken";

try {
  const qs = new URLSearchParams(window.location.search);
  const qtok = qs.get("token");
  if (qtok) {
    localStorage.setItem(TOKEN_KEY, qtok);
    qs.delete("token");
    const clean =
      window.location.pathname +
      (qs.toString() ? "?" + qs.toString() : "") +
      window.location.hash;
    window.history.replaceState(null, "", clean); // URL 去痕（token 不进历史/分享链接）
  }
} catch {
  /* localStorage 不可用环境降级为无令牌 */
}

export function adminToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export async function api<T = unknown>(
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  const opt: RequestInit = { method, headers: {} as Record<string, string> };
  const tk = adminToken();
  if (tk) (opt.headers as Record<string, string>)["X-Admin-Token"] = tk;
  if (body !== undefined && body !== null) {
    (opt.headers as Record<string, string>)["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(url, opt);
  } catch (e) {
    throw new Error("网络请求失败（" + (e instanceof Error ? e.message : "未知错误") + "）");
  }
  if (res.status === 502)
    throw new Error("后端服务不可达（502），请确认 backend-go（:3100）是否在运行");
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* 非 JSON 响应体 */
    }
  }
  if (!res.ok) {
    const d = data as Record<string, unknown> | null;
    const msg = d && (d.error || d.detail || d.message);
    throw new Error(
      typeof msg === "string" ? msg : "请求失败（HTTP " + res.status + "）",
    );
  }
  return data as T;
}

/** 旧版完整管理面板入口（Next rewrites 代理直达 backend-go :3100） */
export const LEGACY_ADMIN_URL = "/admin";
