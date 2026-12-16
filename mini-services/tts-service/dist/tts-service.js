// @bun
var __defProp = Object.defineProperty;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};
var __esm = (fn, res) => () => (fn && (res = fn(fn = 0)), res);

// node_modules/z-ai-web-dev-sdk/dist/index.js
var exports_dist = {};
__export(exports_dist, {
  default: () => dist_default
});
import fs from "fs/promises";
import path from "path";
import os from "os";

class ZAI {
  constructor(config) {
    this.config = config;
    this.chat = {
      completions: {
        create: this.createChatCompletion.bind(this),
        createVision: this.createChatCompletionVision.bind(this)
      }
    };
    this.audio = {
      tts: {
        create: this.createAudioTTS.bind(this)
      },
      asr: {
        create: this.createAudioASR.bind(this)
      }
    };
    this.images = {
      generations: {
        create: this.createImageGeneration.bind(this),
        edit: this.createImageEdit.bind(this)
      },
      search: {
        create: this.createImageSearch.bind(this)
      }
    };
    this.video = {
      generations: {
        create: this.createVideoGeneration.bind(this)
      }
    };
    this.async = {
      result: {
        query: this.queryAsyncResult.bind(this)
      }
    };
    this.functions = {
      invoke: this.invokeFunction.bind(this)
    };
  }
  static async create() {
    const config = await loadConfig();
    return new ZAI(config);
  }
  async createChatCompletion(body) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/chat/completions`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = {
      ...body,
      thinking: body.thinking || { type: "disabled" }
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (requestBody.stream && (contentType.includes("text/event-stream") || contentType.includes("text/plain"))) {
        return response.body;
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make API request:", error);
      throw error;
    }
  }
  async createChatCompletionVision(body) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/chat/completions/vision`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = {
      ...body,
      thinking: body.thinking || { type: "disabled" }
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (requestBody.stream && (contentType.includes("text/event-stream") || contentType.includes("text/plain"))) {
        return response.body;
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make vision API request:", error);
      throw error;
    }
  }
  async createAudioTTS(body) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/audio/tts`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return response;
    } catch (error) {
      console.error("Failed to make TTS API request:", error);
      throw error;
    }
  }
  async createAudioASR(body) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/audio/asr`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make ASR API request:", error);
      throw error;
    }
  }
  async createImageGeneration(body) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/generations`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = { ...body };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      const processedData = await Promise.all(result.data.map(async (item) => {
        if (item.url) {
          const base64 = await this.downloadImageAsBase64(item.url);
          return { base64, format: "png" };
        }
        return item;
      }));
      return {
        ...result,
        data: processedData
      };
    } catch (error) {
      console.error("Failed to make image generation request:", error);
      throw error;
    }
  }
  async createImageEdit(body) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/generations/edit`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = { ...body };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      const processedData = await Promise.all(result.data.map(async (item) => {
        if (item.url) {
          const base64 = await this.downloadImageAsBase64(item.url);
          return { base64, format: "png" };
        }
        return item;
      }));
      return {
        ...result,
        data: processedData
      };
    } catch (error) {
      console.error("Failed to make image edit request:", error);
      throw error;
    }
  }
  async createImageSearch(body) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/search`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    if (!body.query || !body.query.trim()) {
      throw new Error("image search requires a non-empty `query`");
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make image search request:", error);
      throw error;
    }
  }
  async downloadImageAsBase64(imageUrl) {
    try {
      const response = await fetch(imageUrl);
      if (!response.ok) {
        throw new Error(`Failed to download image: ${response.status}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const base64 = buffer.toString("base64");
      return `${base64}`;
    } catch (error) {
      console.error("Failed to download and convert image to base64:", error);
      throw error;
    }
  }
  async createVideoGeneration(body) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/video/generation`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make video generation request:", error);
      throw error;
    }
  }
  async queryAsyncResult(taskId) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/async-result?id=${encodeURIComponent(taskId)}`;
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "GET",
        headers
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to query async result:", error);
      throw error;
    }
  }
  async invokeFunction(function_name, args) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/functions/invoke`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const body = {
      function_name,
      arguments: args
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Function invoke failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      return result.result;
    } catch (error) {
      console.error("Failed to invoke remote function:", error);
      throw error;
    }
  }
}
var loadConfig = async () => {
  const homeDir = os.homedir();
  const configPaths = [
    path.join(process.cwd(), ".z-ai-config"),
    path.join(homeDir, ".z-ai-config"),
    "/etc/.z-ai-config"
  ];
  for (const filePath of configPaths) {
    try {
      const configStr = await fs.readFile(filePath, "utf-8");
      const config = JSON.parse(configStr);
      if (config.baseUrl && config.apiKey) {
        return config;
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error(`Error reading or parsing config file at ${filePath}:`, error);
      }
    }
  }
  throw new Error("Configuration file not found or invalid. Please create .z-ai-config in your project, home directory, or /etc.");
}, dist_default;
var init_dist = __esm(() => {
  dist_default = ZAI;
});

// index.ts
import { createHash } from "crypto";
import fs2 from "fs";
import path2 from "path";
var PORT = 3033;
var MAX_CHARS = 1024;
var CACHE_DIR = path2.join(import.meta.dir, "cache");
var CACHE_MAX_BYTES = 400 * 1024 * 1024;
var CONCURRENCY = 2;
var QUEUE_TIMEOUT_MS = 30000;
var RATE_WINDOW_MS = 60000;
var RATE_MAX = 60;
var VOICES = {
  tongtong: "\u7AE5\u7AE5\uFF08\u6E29\u6696\u4EB2\u5207\uFF09",
  xiaochen: "\u5C0F\u9648\uFF08\u6C89\u7A33\u4E13\u4E1A\uFF09",
  chuichui: "\u5439\u5439\uFF08\u6D3B\u6CFC\u53EF\u7231\uFF09",
  kazi: "\u5361\u5179\uFF08\u6E05\u6670\u6807\u51C6\uFF09",
  douji: "\u8C46\u51E0\uFF08\u81EA\u7136\u6D41\u7545\uFF09",
  luodo: "\u6D1B\u591A\uFF08\u5BCC\u6709\u611F\u67D3\u529B\uFF09",
  jam: "Jam\uFF08\u82F1\u97F3\u7EC5\u58EB\uFF09"
};
var zaiP = null;
var sdkOk = false;
async function getZAI() {
  if (!zaiP) {
    zaiP = (async () => {
      const mod = await Promise.resolve().then(() => (init_dist(), exports_dist));
      return await mod.default.create();
    })();
  }
  return zaiP;
}
try {
  await getZAI();
  sdkOk = true;
  console.log("[tts] sdk ready");
} catch (e) {
  zaiP = null;
  console.log("[tts] sdk init FAIL\uFF08\u670D\u52A1\u4ECD\u8D77\uFF0C\u5408\u6210\u8BF7\u6C42\u5C06\u62A5\u9519\uFF09:", e);
}
async function synth(text, voice, speed) {
  let lastErr;
  for (let i = 0;i < 2; i++) {
    try {
      const zai = await getZAI();
      const resp = await zai.audio.tts.create({
        input: text,
        voice,
        speed,
        response_format: "mp3",
        stream: false
      });
      const ab = await resp.arrayBuffer();
      return Buffer.from(new Uint8Array(ab));
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("status 429"))
        throw new RateLimitedError;
      zaiP = null;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

class RateLimitedError extends Error {
  constructor() {
    super("\u8BED\u97F3\u670D\u52A1\u7E41\u5FD9\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    this.name = "RateLimitedError";
  }
}
var active = 0;
var waiters = [];
async function acquire() {
  if (active < CONCURRENCY) {
    active++;
    return;
  }
  await new Promise((res, rej) => {
    const w = {
      res: () => {
        active++;
        res();
      },
      timer: setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0)
          waiters.splice(i, 1);
        rej(new Error("\u5408\u6210\u6392\u961F\u8D85\u65F6\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5"));
      }, QUEUE_TIMEOUT_MS)
    };
    waiters.push(w);
  });
}
function release() {
  const w = waiters.shift();
  if (w) {
    clearTimeout(w.timer);
    w.res();
    return;
  }
  active--;
}
var rateMap = new Map;
function rateLimited(ip) {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) {
    rateMap.set(ip, arr);
    return true;
  }
  arr.push(now);
  rateMap.set(ip, arr);
  if (rateMap.size > 8000)
    rateMap.clear();
  return false;
}
function cachePath(key) {
  return path2.join(CACHE_DIR, key + ".mp3");
}
function cacheKey(text, voice, speed) {
  return createHash("sha1").update(`${voice}|${speed}|${text}`).digest("hex");
}
function readCache(key) {
  try {
    const st = fs2.statSync(cachePath(key));
    if (st.isFile() && st.size > 100)
      return fs2.readFileSync(cachePath(key));
  } catch {}
  return null;
}
function writeCache(key, buf) {
  try {
    fs2.mkdirSync(CACHE_DIR, { recursive: true });
    fs2.writeFileSync(cachePath(key), buf);
    setImmediate(cacheTrim);
  } catch (e) {
    console.log("[tts] cache write FAIL:", e);
  }
}
function cacheTrim() {
  try {
    const files = fs2.readdirSync(CACHE_DIR).map((f) => {
      const st = fs2.statSync(path2.join(CACHE_DIR, f));
      return { f, m: st.mtimeMs, s: st.size };
    }).filter((x) => x.s > 0).sort((a, b) => a.m - b.m);
    let total = files.reduce((s, x) => s + x.s, 0);
    if (total <= CACHE_MAX_BYTES)
      return;
    const target = total * 0.8;
    for (const x of files) {
      if (total <= target)
        break;
      fs2.unlinkSync(path2.join(CACHE_DIR, x.f));
      total -= x.s;
    }
    console.log("[tts] cache trimmed to", total, "bytes");
  } catch {}
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}
function audio(buf) {
  return new Response(buf, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=86400" }
  });
}
var server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const ip = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local";
    if (p === "/health") {
      return json({ ok: true, service: "tts-service", sdk: sdkOk });
    }
    if (p === "/voices") {
      const voices = Object.entries(VOICES).map(([id, label]) => ({ id, label }));
      return json({ voices });
    }
    if (p === "/tts" && req.method === "POST") {
      if (rateLimited(ip))
        return json({ error: "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5" }, 429);
      const clen = Number(req.headers.get("content-length") || 0);
      if (clen > 2048)
        return json({ error: "\u8BF7\u6C42\u4F53\u8FC7\u5927" }, 400);
      let body;
      try {
        body = await req.json();
      } catch {
        return json({ error: "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F JSON" }, 400);
      }
      const text = String(body?.text ?? "").trim();
      const voice = String(body?.voice ?? "tongtong");
      const speed = Number(body?.speed ?? 1);
      if (!text)
        return json({ error: "text \u4E0D\u80FD\u4E3A\u7A7A" }, 400);
      if ([...text].length > MAX_CHARS)
        return json({ error: `\u5355\u6B21\u5408\u6210\u4E0A\u9650 ${MAX_CHARS} \u5B57\uFF0C\u8BF7\u5207\u5206\u6BB5\u843D` }, 400);
      if (!VOICES[voice])
        return json({ error: "\u672A\u77E5\u97F3\u8272\uFF1A" + voice }, 400);
      if (!(speed >= 0.5 && speed <= 2))
        return json({ error: "speed \u987B\u5728 0.5-2.0 \u4E4B\u95F4" }, 400);
      const key = cacheKey(text, voice, speed);
      const cached = readCache(key);
      if (cached)
        return audio(cached);
      try {
        await acquire();
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : "\u6392\u961F\u8D85\u65F6" }, 429);
      }
      try {
        const again = readCache(key);
        if (again)
          return audio(again);
        const t0 = Date.now();
        const buf = await synth(text, voice, speed);
        if (!buf || buf.length < 100)
          throw new Error("\u5408\u6210\u7ED3\u679C\u4E3A\u7A7A");
        writeCache(key, buf);
        console.log(`[tts] ok ${voice}@${speed} ${[...text].length}\u5B57 ${buf.length}B ${Date.now() - t0}ms ip=${ip}`);
        return audio(buf);
      } catch (e) {
        if (e instanceof RateLimitedError) {
          console.log("[tts] upstream 429, fail-fast ip=" + ip);
          return json({ error: e.message, rateLimited: true }, 429);
        }
        const msg = e instanceof Error ? e.message : String(e);
        console.log("[tts] synth FAIL:", msg, "ip=" + ip);
        return json({ error: "\u8BED\u97F3\u5408\u6210\u5931\u8D25\uFF1A" + msg }, 500);
      } finally {
        release();
      }
    }
    return json({ error: "not found" }, 404);
  }
});
console.log(`[tts] tts-service listening on :${PORT} (voices=${Object.keys(VOICES).length}, cache=${CACHE_DIR})`);
export {
  server
};
