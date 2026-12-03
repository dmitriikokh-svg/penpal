# Penpal

Practise a language by writing to a penpal who remembers you: everything you've told them, and every mistake you've made. Built on long-context open models on [Gonka](https://gonka.ai) inference.

Built for Quest #4 of [Gonka Showcase](https://gonkashowcase.com), *Characters that remember*, with free tokens from a Gonka inference broker.

## What it's like

Pick a language and a penpal: Sam in Manchester (English), Lucía in Valencia (Spanish), Camille in Lyon (French), Jonas in Hamburg (German), Giulia in Bologna (Italian) or Tiago in Porto (Portuguese). Set your level, A1 to C1. They write first.

- **Corrections under every message you send:** the wrong fragment struck through, the fix, a one-line reason in your own language. Corrections of things you didn't actually write are dropped by the server.
- **They remember.** The whole correspondence goes to the model on every turn, no summaries: ask about the interview you mentioned last week, notice you disappeared for five days.
- **They recycle your mistakes.** Your most frequent mistakes go back into the prompt, and the penpal creates natural chances to use those words and structures again.
- **A notebook** with your mistakes (and how often you repeat them), new words, what they know about you, letters sent, share without mistakes and your day streak.
- Translation of their letters on click.

## How memory works

```
browser (localStorage)                         server.mjs                         Gonka broker
whole correspondence + facts + mistakes ──▶ system prompt (persona, level,  ──▶ long-context model
                                            facts, frequent mistakes)            (400K window)
                                            + every letter, newest first
                                              until ~125K tokens
        ◀── reply, translation, corrections, new words, new facts ◀───────────────────┘
```

- No database and no accounts: your letters stay in your browser. **Export** saves them as JSON, **Import** brings them back (another browser, another computer), **Forget everything** wipes that penpal.
- The server is stateless. It sends the newest letters that fit `MAX_HISTORY_CHARS` (about 125K tokens by default). If a correspondence outgrows that, the oldest letters fall out and the saved facts cover them.

## Cost

A turn costs roughly the size of the correspondence so far: a few thousand tokens in the first weeks, up to ~125K for a very long one. The page shows the exact count after every reply. 100M free tokens are thousands of letters for a normal learner.

## Run it

```bash
cp .env.example .env     # broker URL, key, model
npm start                # http://localhost:3000
```

Without a key, against a fake model that only echoes:

```bash
npm run mock &
GONKA_BASE_URL=http://127.0.0.1:8787/v1 GONKA_API_KEY=x GONKA_MODEL=mock npm start
```

Use a long-context model: `zai-org/GLM-5.3-Flash` or `deepseek-ai/DeepSeek-V4-Flash-0731` (400K on Dahl). `MiniMaxAI/MiniMax-M2.7` (~200K) works as a fallback with the default history budget.

## Deploy

```bash
docker build -t penpal .
docker run -p 3000:3000 --env-file .env penpal
```

Behind a proxy (Render, Caddy, Nginx) set `TRUST_PROXY=1`.

## Settings

| Variable | Default | |
|---|---|---|
| `GONKA_BASE_URL` | — | Broker's OpenAI-compatible base URL, ending in `/v1` |
| `GONKA_API_KEY` | — | Broker API key |
| `GONKA_MODEL` | — | Model ID as the broker lists it |
| `GONKA_FALLBACK_MODEL` | — | Comma-separated models tried in order when the main one is busy |
| `MAX_HISTORY_CHARS` | `480000` | History sent per turn (~125K tokens) |
| `RATE_LIMIT_PER_HOUR` | `80` | Messages per client per hour |
| `MAX_OUTPUT_TOKENS` | `1500` | |
| `MODEL_EXTRAS` | `1` | Ask for JSON mode and no reasoning; `0` to never send them |
| `BUSY_RETRIES` | `3` | Rounds through all models when every one is busy |
| `TRUST_PROXY` | `0` | Use `X-Forwarded-For` for the client IP |

## Privacy

Letters are stored only in your browser and sent to the configured inference broker to write each reply. The server keeps nothing.

## License

MIT. The penpals are fictional.
