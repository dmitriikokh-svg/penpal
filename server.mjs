#!/usr/bin/env node
// Penpal: a language partner who remembers you. Zero dependencies, Node 22+.
// The browser keeps the whole conversation and sends it back every turn, so a
// long-context model on Gonka can remember everything without a database.

import { createServer } from "node:http";
import { readFileSync, existsSync, statSync, createReadStream } from "node:fs";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PERSONAS, LEVELS, systemPrompt } from "./personas.mjs";

const here = dirname(fileURLToPath(import.meta.url));
loadDotEnv(join(here, ".env"));

const cfg = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
  baseUrl: (process.env.GONKA_BASE_URL ?? "").replace(/\/+$/, ""),
  apiKey: process.env.GONKA_API_KEY ?? "",
  model: process.env.GONKA_MODEL ?? "",
  fallbackModels: (process.env.GONKA_FALLBACK_MODEL ?? "").split(",").map((m) => m.trim()).filter(Boolean),
  // ~3.9 characters per token: 480K characters ≈ 125K tokens of history.
  maxHistoryChars: Number(process.env.MAX_HISTORY_CHARS ?? 480_000),
  ratePerHour: Number(process.env.RATE_LIMIT_PER_HOUR ?? 80),
  trustProxy: process.env.TRUST_PROXY === "1",
  timeoutMs: Number(process.env.UPSTREAM_TIMEOUT_MS ?? 120_000),
  busyRetries: Number(process.env.BUSY_RETRIES ?? 3),
  maxTokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 1500),
};
for (const [k, env] of [["baseUrl", "GONKA_BASE_URL"], ["apiKey", "GONKA_API_KEY"], ["model", "GONKA_MODEL"]]) {
  if (!cfg[k]) {
    console.error(`Missing ${env}. Copy .env.example to .env.`);
    process.exit(1);
  }
}
let useExtras = process.env.MODEL_EXTRAS !== "0";

// --- rate limit ----------------------------------------------------------------
const hits = new Map();
function allow(ip) {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.start > 3_600_000) {
    hits.set(ip, { start: now, n: 1 });
    return true;
  }
  return ++h.n <= cfg.ratePerHour;
}
setInterval(() => {
  const cutoff = Date.now() - 3_600_000;
  for (const [ip, h] of hits) if (h.start < cutoff) hits.delete(ip);
}, 600_000).unref();

// --- HTTP ----------------------------------------------------------------------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/api/config") {
      return json(res, 200, {
        personas: Object.fromEntries(Object.entries(PERSONAS).map(([id, p]) => [id, { lang: p.lang, name: p.name, city: p.city, color: p.color }])),
        levels: Object.keys(LEVELS),
        model: cfg.model,
        maxHistoryChars: cfg.maxHistoryChars,
      });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") return await chat(req, res);
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(url.pathname, res);
    json(res, 405, { error: "Method not allowed" });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: "Internal error" });
  }
}).listen(cfg.port, cfg.host, () => {
  console.log(`Penpal on http://${cfg.host}:${cfg.port} — model ${cfg.model}${cfg.fallbackModels.length ? ` (fallback ${cfg.fallbackModels.join(", ")})` : ""} via ${cfg.baseUrl}`);
});

// --- one message -----------------------------------------------------------------
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function readRequest(b) {
  if (!b || !PERSONAS[b.persona] || !LEVELS[b.level]) return null;
  const message = str(b.message, 1000);
  const opening = b.opening === true && !message;
  if (!message && !opening) return null;
  const native = str(b.native, 30).replace(/[^\p{L} ()-]/gu, "") || "English";
  const history = [];
  for (const m of Array.isArray(b.history) ? b.history.slice(-3000) : []) {
    if (!m || !["me", "pal"].includes(m.who) || typeof m.text !== "string") return null;
    history.push({ who: m.who, text: m.text.slice(0, 2000), at: typeof m.at === "string" ? m.at : null });
  }
  const facts = (Array.isArray(b.facts) ? b.facts : []).map((f) => str(f, 200)).filter(Boolean).slice(-40);
  const mistakes = (Array.isArray(b.mistakes) ? b.mistakes : [])
    .filter((m) => m && typeof m.wrong === "string" && typeof m.right === "string")
    .slice(0, 12)
    .map((m) => ({ wrong: str(m.wrong, 80), right: str(m.right, 80), note: str(m.note, 120), count: Math.max(1, Math.min(99, Number(m.count) || 1)) }));
  if (opening && history.length) return null; // the first letter only opens a new friendship
  return { persona: b.persona, level: b.level, native, learner: str(b.learner, 40), message, opening, history, facts, mistakes, now: str(b.now, 40) };
}

const dayOf = (iso) => (iso ? iso.slice(0, 10) : null);
function dated(text, at, prevAt) {
  // Mark a learner message with its date when a day or more has passed.
  if (!at || dayOf(at) === dayOf(prevAt)) return text;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return text;
  return `[${d.toUTCString().slice(0, 16)}] ${text}`;
}

async function chat(req, res) {
  if (!allow(clientIp(req))) return json(res, 429, { error: "That's a lot of letters for one hour. Take a break and come back later." });
  let r;
  try {
    r = readRequest(JSON.parse(await readBody(req, 3_000_000)));
  } catch {}
  if (!r) return json(res, 400, { error: "Bad request" });

  // Keep the newest history that fits the budget; the facts cover the rest.
  let used = 0;
  let start = r.history.length;
  while (start > 0 && used + r.history[start - 1].text.length + 40 <= cfg.maxHistoryChars) used += r.history[--start].text.length + 40;
  const kept = r.history.slice(start);
  const trimmed = start > 0;

  const now = r.now && !Number.isNaN(new Date(r.now).getTime()) ? r.now : new Date().toISOString();
  const messages = [{ role: "system", content: systemPrompt({ ...r, today: new Date(now).toUTCString().slice(0, 16), trimmed }) }];
  let prevAt = null;
  for (const m of kept) {
    messages.push(m.who === "me" ? { role: "user", content: dated(m.text, m.at, prevAt) } : { role: "assistant", content: m.text });
    if (m.who === "me") prevAt = m.at;
  }
  messages.push({
    role: "user",
    content: r.opening
      ? `(${r.learner || "The learner"} just signed up to practise with you. Write your first letter: introduce yourself in a few lines and ask one easy question. Reply as ${PERSONAS[r.persona].name} with the JSON object; corrections must be [].)`
      : `${dated(r.message, now, prevAt)}\n\n(Reply as ${PERSONAS[r.persona].name} with the JSON object.)`,
  });

  const started = Date.now();
  let out;
  try {
    out = await callModel(messages);
  } catch (e) {
    console.error("model error:", e.message);
    return json(res, 502, { error: e.userMessage ?? "No answer this time. Try again." });
  }
  const raw = parseJson(out.content);
  if (!raw || typeof raw.reply !== "string" || !raw.reply.trim()) {
    console.error("unparseable reply:", String(out.content).slice(0, 300));
    return json(res, 502, { error: "The letter got smudged on the way. Try sending again." });
  }

  const lower = r.message.toLowerCase();
  const list = (v) => (Array.isArray(v) ? v : []);
  json(res, 200, {
    reply: str(raw.reply, 2000),
    translation: str(raw.translation, 2000),
    // Only corrections of things the learner actually wrote.
    corrections: list(raw.corrections)
      .filter((c) => c && typeof c.wrong === "string" && typeof c.right === "string" && c.wrong.trim() && c.wrong.trim() !== c.right.trim() && lower.includes(c.wrong.trim().toLowerCase()))
      .slice(0, 4)
      .map((c) => ({ wrong: str(c.wrong, 80), right: str(c.right, 80), note: str(c.note, 160) })),
    newWords: list(raw.new_words).filter((w) => w && typeof w.word === "string" && w.word.trim()).slice(0, 3).map((w) => ({ word: str(w.word, 60), meaning: str(w.meaning, 120) })),
    remember: list(raw.remember).map((f) => str(f, 200)).filter(Boolean).slice(0, 2),
    usage: out.usage,
    model: out.model,
    ms: Date.now() - started,
    trimmed,
  });
}

function parseJson(text) {
  if (typeof text !== "string") return null;
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const s = clean.indexOf("{");
  const e = clean.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(clean.slice(s, e + 1));
  } catch {
    return null;
  }
}

async function callModel(messages) {
  const models = [cfg.model, ...cfg.fallbackModels];
  let idx = 0;
  let rounds = 1;
  for (let attempt = 1; ; attempt++) {
    const model = models[idx];
    const body = { model, messages, temperature: 0.7, max_tokens: cfg.maxTokens };
    if (useExtras) {
      body.response_format = { type: "json_object" };
      body.chat_template_kwargs = { enable_thinking: false, thinking: false };
    }
    let res;
    try {
      res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(cfg.timeoutMs),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw Object.assign(new Error(e.message), { userMessage: e.name === "TimeoutError" ? "No answer in time. Try again." : "Can't reach the model API." });
    }
    if (res.ok) {
      const data = await res.json();
      return { content: data.choices?.[0]?.message?.content ?? "", usage: data.usage ?? null, model };
    }
    const detail = (await res.text().catch(() => "")).slice(0, 500);
    console.error(`upstream ${res.status} (attempt ${attempt}, ${model}): ${detail}`);
    let code = "";
    let reason = "";
    try {
      ({ code = "", message: reason = "" } = JSON.parse(detail)?.error ?? {});
    } catch {}
    if ((res.status === 400 || res.status === 422) && useExtras) {
      console.error("broker rejected JSON mode / thinking switch; continuing without them");
      useExtras = false;
      continue;
    }
    const busy = (res.status === 429 && code === "model_concurrency") || [502, 503, 504].includes(res.status);
    if (busy && idx < models.length - 1) {
      idx++;
      console.error(`${model} is busy; asking ${models[idx]} instead`);
      continue;
    }
    if (busy && rounds < cfg.busyRetries) {
      rounds++;
      idx = 0;
      await new Promise((r) => setTimeout(r, Math.min(Math.max(Number(res.headers.get("retry-after")) || 3, 2), 10) * 1000));
      continue;
    }
    reason = String(reason).split(/(?<=\.)\s/)[0];
    const userMessage =
      busy ? "Every model is busy right now. Try again in a minute."
      : res.status === 429 ? "Too many requests to the model. Try again in a minute."
      : res.status === 402 ? "The token purse is empty."
      : `The model API returned ${res.status}${reason ? `: ${reason}` : ""}.`;
    throw Object.assign(new Error(`upstream ${res.status}`), { userMessage });
  }
}

function clientIp(req) {
  if (cfg.trustProxy) {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return String(fwd).split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "?";
}

async function readBody(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error("too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS });
  res.end(JSON.stringify(obj));
}

function serveStatic(pathname, res) {
  const rel = normalize(decodeURIComponent(pathname === "/" ? "/index.html" : pathname)).replace(/^(\.\.[/\\])+/, "");
  const root = join(here, "public");
  const file = join(root, rel);
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return json(res, 404, { error: "Not found" });
  res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache", ...SECURITY_HEADERS });
  createReadStream(file).pipe(res);
}

function loadDotEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
