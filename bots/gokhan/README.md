# Gökhan (`WRK-08`)

- **Course:** BGT207 Güvenlik Duvarı Çözümleri
- **Author:** Burak Özdemir ([@Pireburak](https://github.com/Pireburak))
- **Platforms:** Cloudflare Workers (`workers/`) + Telegram Serverless (`tgcloud/`)

## Problem

Scanners reach every public host within hours, and a log of 404s does not say who looked at what or whether a
stolen secret was ever used. Gökhan plays a careless sysadmin: it leaves fake files lying around, hands each
visitor a **unique honeytoken** and tells you in Telegram when one of them is used, so a leak can be traced.

The firewall part is **WAF-as-code**: one ordered rule list, fail closed, that you can read, test with `/test` and
review in a pull request.

## What each half does

| | Workers (`workers/`) | tgcloud (`tgcloud/`) |
|---|---|---|
| Decoys | `/m/gokhan/.env`, `/wp-login.php`, `/backup/config.json` serve fake content with a fresh honeytoken | hidden commands `/admin`, `/debug`, `/export`, `/password`, `/secrets`, `/backup` that are in no menu |
| Trace | `/m/gokhan/api/v1/ping`: a stolen token shows up here and alerts once | first use per user and command each day alerts the subscribed chats |
| WAF | `waf.ts` rules on the engine's firewall evaluator | `lib/waf.js`, same rules |
| Spikes | one D1 upsert per hit, one alert when an hour crosses 60 hits | (not needed: Telegram is the front door) |
| Digest | cron `0 6 * * *`, queue task, batches of 25 | schedule `digest` at 06:00 UTC |
| Commands | `/status /rules /test /subscribe /unsubscribe /token` | `/status /rules /test /subscribe /unsubscribe` |

Both halves are separate bots (BotFather gives one update receiver per bot), as the lab requires.

## Architecture

```mermaid
flowchart LR
  Scanner[Scanner / attacker] -->|GET /.env| W[Worker: decoy route]
  W --> R{WAF rules<br/>fail closed}
  R -- block --> F[403, nothing written]
  R -- allow --> L{rate limit<br/>30 per min}
  L -- over --> T[429]
  L -- ok --> D[(D1: hit, token hash,<br/>hour bucket)]
  W -->|fake .env with hk_ token| Scanner
  Scanner -. later uses the token .-> C[/api/v1/ping/]
  C -->|first use| Q[[Queue: alert]]
  D -->|60th hit in an hour| Q
  Q --> TG[Telegram: subscribed chats]
  Cron[cron 06:00 UTC] --> Q
  Member[Chat member] -->|/admin hidden command| S[tgcloud bot]
  S --> DB[(db: honey_hits)]
  S --> TG
```

## Data stored

Declared in `bot.json`. In short: subscribed chat ids; the **sha256** of honeytokens (never the token); hits with
a **daily rotating 16-hex visitor hash instead of an IP**; on tgcloud, the user id, chat id, command and time of
a hidden-command sender (3 rows a day at most). Hits go after 14 days. `/forget` removes the user's rows on both
platforms and `/privacy` says what is kept.

## Threat model

| Risk | What Gökhan does |
|---|---|
| The decoy becomes an attack surface | Rule list ends with `default-deny`; only listed method + path pairs are served; `..`, `%00` and backslashes are blocked first; responses are static text, no input is reflected |
| Someone floods the decoys to fill D1 | 30 requests per visitor per minute (D1 `counters`, not KV), only 200 rows are logged per hour, past that only the counter moves |
| Visitor tracking | No IP stored; the visitor hash changes every day; user agent is cut to 60 printable characters |
| Token guessing | Tokens are 128 random bits; `/api/v1/ping` always answers `401 invalid_token`, so a guess learns nothing; only the hash is stored; an alert fires once per token |
| HTML injection in alerts | Every value in an alert is escaped (`fill`, `escapeHtml`); country is checked against `^[A-Z]{2}$`; labels against `^[A-Za-z0-9_-]{1,30}$` |
| Abuse of admin commands | `/token` is owner-only (`ADMIN_CHAT_IDS`); `/subscribe` needs a chat admin; on tgcloud admins come from `kv` set by the owner, and an empty list means nobody (fail closed) |
| Alert floods | One alert per spike, one per token, one per user and command per day (tgcloud); sends are batched by 25 and honour Telegram's `retry_after` |
| Queue or KV refusals | Writes are caught and logged; the decoy still answers. No KV is written per request |
| Secrets | None in the tree. The decoy "credentials" are made up and every API key in them is a honeytoken |

The decoys serve nothing real and make no outbound requests, so there is no URL to validate with `isPublicTarget`.
Use Gökhan only on infrastructure you own.

## Free-plan quotas

- No KV writes at all; rate limits and counters are D1 `counters` / `gokhan_buckets` (Workers) and `cache.incr` (tgcloud).
- One cron added (`0 6 * * *`) next to the engine's `0 3 * * *`; the daily digest is one queue message plus batches.
- A decoy request costs two or three D1 writes; the 200-rows-an-hour cap keeps a flood far below 100,000 rows a day.
- No polling anywhere.

## Run & deploy

```bash
# Workers
cd bots/gokhan/workers
cp .dev.vars.example .dev.vars        # fill in your own BotFather token; never commit it
npm run dev
# real deploy: create D1, KV and a queue, put their names in wrangler.jsonc, then
npm run db:migrate:remote && npm run deploy
# webhook and secrets: see knowledge/07-deploy.md

# tgcloud (a second bot)
cd ../tgcloud
npx tgcloud login && npx tgcloud push && npx tgcloud migrate
npx tgcloud run tasks/setup '{ adminIds: [YOUR_TELEGRAM_ID] }'
```

Try it once it runs:

```bash
curl -s https://<your-worker>/m/gokhan/.env          # a fake .env with an hk_ token
curl -s -H "Authorization: Bearer hk_<that token>" https://<your-worker>/m/gokhan/api/v1/ping   # 401, and Telegram alerts you
```

## Tests

`npm test` runs `workers/tests/gokhan.test.ts` (WAF verdicts, fail-closed paths, decoys, honeytoken use, spike
and cap, rate limit, alerts batching, forget, cleanup) and `tgcloud/tests/bot.test.mjs` (hidden commands,
once-a-day alerts, row cap, cache failure, forget, digest batching, cleanup).

## Proof video

Added to `bot.json` (`videoUrl`) and the pull request after deployment.
