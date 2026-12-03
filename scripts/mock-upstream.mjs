#!/usr/bin/env node
// A fake OpenAI-compatible API to try Penpal without a broker key:
//   node scripts/mock-upstream.mjs &
//   GONKA_BASE_URL=http://127.0.0.1:8787/v1 GONKA_API_KEY=x GONKA_MODEL=mock node server.mjs
// It doesn't speak any language: it echoes, invents one fake correction of
// your first word and one hallucinated correction the server must drop.

import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 8787);

createServer(async (req, res) => {
  if (!req.url.endsWith("/chat/completions")) {
    res.writeHead(404);
    return res.end();
  }
  let body = "";
  for await (const c of req) body += c;
  const { messages } = JSON.parse(body);
  const last = messages.at(-1).content.split("\n\n(Reply as")[0].replace(/^\[[^\]]+\]\s*/, "");
  const turns = messages.filter((m) => m.role === "user").length;
  const first = last.split(/\s+/)[0];
  const out = {
    reply: `¡Hola otra vez! Ya llevamos ${turns} mensajes. Hoy fui a la playa y el agua estaba fría. ¿Y tú, qué hiciste hoy?`,
    translation: `Hi again! That's ${turns} messages now. Today I went to the beach and the water was cold. And you, what did you do today?`,
    corrections: [
      { wrong: first, right: `${first}…`, note: "Mock correction of your first word." },
      { wrong: "palabra inventada", right: "x", note: "Not in your message: the server must drop this." },
    ],
    new_words: [{ word: "la playa", meaning: "the beach" }],
    remember: /me llamo|my name/i.test(last) ? [`Said: "${last.slice(0, 60)}"`] : [],
  };
  await new Promise((r) => setTimeout(r, 500));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: Math.round(JSON.stringify(messages).length / 3.9), completion_tokens: 120 } }));
}).listen(PORT, "127.0.0.1", () => console.log(`mock penpal on http://127.0.0.1:${PORT}/v1`));
