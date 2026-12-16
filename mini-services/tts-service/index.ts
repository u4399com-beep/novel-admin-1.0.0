/**
 * tts-service —— novel-admin AI 朗读侧车（R203）
 *
 * 定位：章节页「AI 朗读」的上游合成引擎，与 translate-service 同层的独立 bun 进程。
 * 能力：z-ai-web-dev-sdk TTS，7 音色（tongtong/xiaochen/chuichui/kazi/douji/luodo/jam），
 *       mp3 输出 24kHz；段落级合成——单次 ≤1024 字（SDK 上限），切段由前端完成，
 *       本服务兜底校验。
 *
 * 缓存：磁盘 cache/{sha1(voice|speed|text)}.mp3——同一章节重复朗读/同段重播零成本；
 *       总量超 400MB 按 mtime 淘汰最旧 20%（异步触发不阻塞请求）。
 *
 * 防滥用：IP 滑窗限速 60 次/分；全局合成并发闸 2（排队超 30s 返回 429 明确报错）；
 *         请求体 ≤ 2KB；text 按码点计数校验。
 *
 * 端口：3033 固定（前端经网关 POST /tts?XTransformPort=3033 直连，backend-go 不代理）。
 *
 * API：
 *   GET  /health  → {"ok":true,"service":"tts-service","sdk":bool}
 *   GET  /voices  → {"voices":[{"id":"tongtong","label":"童童（温暖亲切）"},...]}
 *   POST /tts     {"text":"...","voice":"tongtong","speed":1.0}
 *                 → 200 audio/mpeg 二进制（缓存命中零合成）
 *                 → {"error":"..."} 400/429/500
 */

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

const PORT = 3033;
const MAX_CHARS = 1024; // SDK 单次合成上限（字符，按码点计）
const CACHE_DIR = path.join(import.meta.dir, 'cache');
const CACHE_MAX_BYTES = 400 * 1024 * 1024;
const CONCURRENCY = 2;          // 合成并发闸（SDK 限流保护）
const QUEUE_TIMEOUT_MS = 30_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60;

const VOICES: Record<string, string> = {
  tongtong: '童童（温暖亲切）',
  xiaochen: '小陈（沉稳专业）',
  chuichui: '吹吹（活泼可爱）',
  kazi: '卡兹（清晰标准）',
  douji: '豆几（自然流畅）',
  luodo: '洛多（富有感染力）',
  jam: 'Jam（英音绅士）',
};

// ==================== SDK 懒加载单例（失败可重试：置空后下次重建） ====================
type ZAI = Awaited<ReturnType<(typeof import('z-ai-web-dev-sdk'))['default']['create']>>;
let zaiP: Promise<ZAI> | null = null;
let sdkOk = false;

async function getZAI(): Promise<ZAI> {
  if (!zaiP) {
    zaiP = (async () => {
      const mod = await import('z-ai-web-dev-sdk');
      return await mod.default.create();
    })();
  }
  return zaiP;
}

try {
  await getZAI();
  sdkOk = true;
  console.log('[tts] sdk ready');
} catch (e) {
  zaiP = null;
  console.log('[tts] sdk init FAIL（服务仍起，合成请求将报错）:', e);
}

// ==================== 合成（失败重试一次，SDK 实例疑失效则重建；429 快速失败透传，
// 客户端按段退避重试——全局配额风暴期服务端死等只会堆积并发闸） ====================
async function synth(text: string, voice: string, speed: number): Promise<Buffer> {
  let lastErr: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      const zai = await getZAI();
      const resp = await zai.audio.tts.create({
        input: text,
        voice: voice,
        speed: speed,
        response_format: 'mp3',
        stream: false,
      });
      const ab = await resp.arrayBuffer();
      return Buffer.from(new Uint8Array(ab));
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      // 上游 429（配额限流）：不再空转重试，快速抛出让客户端退避重试
      if (msg.includes('status 429')) throw new RateLimitedError();
      zaiP = null;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** 上游限流专用错误：路由层映射为 HTTP 429 + 可读信息 */
class RateLimitedError extends Error {
  constructor() {
    super('语音服务繁忙，请稍后重试');
    this.name = 'RateLimitedError';
  }
}

// ==================== 并发闸（信号量队列，超时拒绝） ====================
interface Waiter {
  res: () => void;
  timer: ReturnType<typeof setTimeout>;
}
let active = 0;
const waiters: Waiter[] = [];

async function acquire(): Promise<void> {
  if (active < CONCURRENCY) {
    active++;
    return;
  }
  await new Promise<void>((res, rej) => {
    const w: Waiter = {
      res: () => { active++; res(); },
      timer: setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        rej(new Error('合成排队超时，请稍后再试'));
      }, QUEUE_TIMEOUT_MS),
    };
    waiters.push(w);
  });
}

function release(): void {
  const w = waiters.shift();
  if (w) {
    clearTimeout(w.timer);
    w.res(); // 直接转交名额（active 一减一增抵消）
    return;
  }
  active--;
}

// ==================== IP 滑窗限速 ====================
const rateMap = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) {
    rateMap.set(ip, arr);
    return true;
  }
  arr.push(now);
  rateMap.set(ip, arr);
  if (rateMap.size > 8000) rateMap.clear(); // 防膨胀（宽松清理，误伤仅多一次窗口）
  return false;
}

// ==================== 磁盘缓存 ====================
function cachePath(key: string): string {
  return path.join(CACHE_DIR, key + '.mp3');
}

function cacheKey(text: string, voice: string, speed: number): string {
  return createHash('sha1').update(`${voice}|${speed}|${text}`).digest('hex');
}

function readCache(key: string): Buffer | null {
  try {
    const st = fs.statSync(cachePath(key));
    if (st.isFile() && st.size > 100) return fs.readFileSync(cachePath(key));
  } catch {
    /* miss */
  }
  return null;
}

function writeCache(key: string, buf: Buffer): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(cachePath(key), buf);
    setImmediate(cacheTrim);
  } catch (e) {
    console.log('[tts] cache write FAIL:', e);
  }
}

function cacheTrim(): void {
  try {
    const files = fs
      .readdirSync(CACHE_DIR)
      .map((f) => {
        const st = fs.statSync(path.join(CACHE_DIR, f));
        return { f, m: st.mtimeMs, s: st.size };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => a.m - b.m);
    let total = files.reduce((s, x) => s + x.s, 0);
    if (total <= CACHE_MAX_BYTES) return;
    const target = total * 0.8;
    for (const x of files) {
      if (total <= target) break;
      fs.unlinkSync(path.join(CACHE_DIR, x.f));
      total -= x.s;
    }
    console.log('[tts] cache trimmed to', total, 'bytes');
  } catch {
    /* ignore */
  }
}

// ==================== 响应助手 ====================
function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function audio(buf: Buffer): Response {
  return new Response(buf, {
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=86400' },
  });
}

// ==================== 路由 ====================
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const ip =
      req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'local';

    if (p === '/health') {
      return json({ ok: true, service: 'tts-service', sdk: sdkOk });
    }

    if (p === '/voices') {
      const voices = Object.entries(VOICES).map(([id, label]) => ({ id, label }));
      return json({ voices });
    }

    if (p === '/tts' && req.method === 'POST') {
      if (rateLimited(ip)) return json({ error: '请求过于频繁，请稍后再试' }, 429);

      const clen = Number(req.headers.get('content-length') || 0);
      if (clen > 2048) return json({ error: '请求体过大' }, 400);

      let body: { text?: unknown; voice?: unknown; speed?: unknown };
      try {
        body = await req.json();
      } catch {
        return json({ error: '请求体必须是 JSON' }, 400);
      }

      const text = String(body?.text ?? '').trim();
      const voice = String(body?.voice ?? 'tongtong');
      const speed = Number(body?.speed ?? 1);

      if (!text) return json({ error: 'text 不能为空' }, 400);
      if ([...text].length > MAX_CHARS)
        return json({ error: `单次合成上限 ${MAX_CHARS} 字，请切分段落` }, 400);
      if (!VOICES[voice]) return json({ error: '未知音色：' + voice }, 400);
      if (!(speed >= 0.5 && speed <= 2))
        return json({ error: 'speed 须在 0.5-2.0 之间' }, 400);

      const key = cacheKey(text, voice, speed);
      const cached = readCache(key);
      if (cached) return audio(cached);

      try {
        await acquire();
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : '排队超时' }, 429);
      }
      try {
        // 双检：排队期间可能已被并发同 key 请求写入
        const again = readCache(key);
        if (again) return audio(again);

        const t0 = Date.now();
        const buf = await synth(text, voice, speed);
        if (!buf || buf.length < 100) throw new Error('合成结果为空');
        writeCache(key, buf);
        console.log(
          `[tts] ok ${voice}@${speed} ${[...text].length}字 ${buf.length}B ${Date.now() - t0}ms ip=${ip}`
        );
        return audio(buf);
      } catch (e) {
        if (e instanceof RateLimitedError) {
          console.log('[tts] upstream 429, fail-fast ip=' + ip);
          return json({ error: e.message, rateLimited: true }, 429);
        }
        const msg = e instanceof Error ? e.message : String(e);
        console.log('[tts] synth FAIL:', msg, 'ip=' + ip);
        return json({ error: '语音合成失败：' + msg }, 500);
      } finally {
        release();
      }
    }

    return json({ error: 'not found' }, 404);
  },
});

console.log(`[tts] tts-service listening on :${PORT} (voices=${Object.keys(VOICES).length}, cache=${CACHE_DIR})`);

export { server };
