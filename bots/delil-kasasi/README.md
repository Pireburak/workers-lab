# Delil Kasası (`WPT-08`)

- **Course:** MYO062 İleri Sızma Testi
- **Author:** Burak Özdemir ([@Pireburak](https://github.com/Pireburak))
- **Platforms:** Cloudflare Workers (`workers/`) + Telegram Serverless (`tgcloud/`)

## Problem

A pentest produces evidence: scan output, screenshots, Burp exports, packet captures. In a report or a dispute
somebody will ask *is this the file you captured, who has held it since, and who has seen it?* Files passed around
in chats and shared drives cannot answer that. Delil Kasası keeps each item with its SHA-256, re-checks the hash
whenever it is used, hands custody over only when the receiver accepts, gives reviewers links that expire, and
writes every step into a log where each row hashes the one before it.

## Features

| | Workers (`workers/`) | tgcloud (`tgcloud/`) |
|---|---|---|
| Storage | R2 (`ev/<id>`), or D1 up to 512 KB without a bucket | Telegram's own file storage (`file_id`) |
| Intake | `/add <target>` as a reply to a document; signed `POST /m/delil-kasasi/ingest` from lab VMs | `/add <target> <sha256>` as a reply to a document |
| Integrity | `/verify <id>` re-downloads and re-hashes the bytes | `/verify <id> <sha256>`: the reviewer's own hash of their copy |
| Custody | `/transfer <id> <user>` → recipient presses **Kabul** or **Reddet** (24 h) | same, with callbacks |
| Review | `/share <id> [minutes]`: HMAC-signed link, 5–60 min, re-hashes before serving | `/grant <id> <user> [minutes]` + `/view <id>` (sent with `protect_content`) |
| Log | `/audit <id>`: hash chain walked on every read | same |
| Scope | `/scope add\|remove\|list` (domains, CIDRs no wider than /16) | same (IPv4) |
| Retention | nightly cleanup at 03:00 UTC: 90 days, `/forget` tombstones | schedule `cleanup` at 03:15 UTC |

## Architecture

```mermaid
flowchart LR
  VM[Lab VM<br/>nmap / Burp / MobSF] -->|HMAC-signed POST /ingest| W[Worker]
  Admin[Admin in Telegram] -->|/add reply to document| W
  W --> S{Scope allow-list<br/>empty = refuse}
  S -- out of scope --> X[refused, nothing stored]
  S -- in scope --> H[SHA-256]
  H --> R2[(R2 ev/id)]
  H --> D1[(D1: dk_evidence)]
  H --> A[(D1: dk_audit<br/>row n hashes row n-1)]
  Admin -->|/transfer| T[[Recipient: Kabul / Reddet]]
  T --> A
  Admin -->|/share| L[Signed link, 5-60 min]
  Rev[Reviewer] --> L
  L -->|re-hash, then serve| R2
  L --> A
  Cron[03:00 UTC cleanup] --> R2
  Cron --> D1
```

## Rules of engagement

- **In scope:** only the domains and CIDRs an admin adds with `/scope add`: hosts you own or are authorised in
  writing to test, and your own lab VMs (for example `10.10.0.0/24`). Ranges wider than /16 (IPv4) or /48 (IPv6)
  are refused. With an empty scope every intake is refused.
- **Never touched:** the bot sends no request to any target. It does not scan, brute-force, exploit or fetch
  anything from a target. Active testing runs only on your own lab VMs; their output reaches the bot through the
  signed ingest endpoint or a Telegram upload.
- **How findings are stored, protected and reported:** bytes in R2 (or D1), hash in D1, only `ADMIN_CHAT_IDS`
  (Workers) or the `kv` admin list (tgcloud) can use any command. Custody changes need the receiver's consent. A
  reviewer gets a link that expires and is logged on every open; the file is re-hashed before it is served and a
  mismatch is refused with 409 and logged as `integrity-failed`. For a report, quote the item id, its SHA-256 and
  the `/audit` output.

## Threat model

| Risk | What the vault does |
|---|---|
| Evidence changed after capture | SHA-256 recorded at intake; `/verify` and every link open re-hash the bytes |
| Log rows edited or removed | Each row hashes the one before, the first hangs on the evidence hash; `/audit` and `/verify` walk the chain. On Workers a trigger refuses `UPDATE` on `dk_audit` |
| Someone takes custody silently | Two steps: only the named recipient, who must be an admin, can accept, once, within 24 h; the update only applies if the custodian has not changed meanwhile |
| A leaked review link | 5–60 minutes, HMAC over id and expiry (changing either breaks it), every open is logged with a hashed IP, `no-store` |
| Forged lab uploads | HMAC over timestamp, target, name and body hash; 5-minute window; closed (503) when no key is set |
| Out-of-scope data collection | Scope is checked before a Telegram file is even downloaded; empty scope refuses |
| Non-admins reading evidence | Every command checks `ADMIN_CHAT_IDS` / `kv` admins; tgcloud sends files only in private chats with `protect_content` |
| Flooding | 20 actions a minute per user and per IP hash (D1 `counters`; tgcloud `cache`), 5 MB per item |
| Personal data | Log keeps pseudonyms; `/forget` deletes the mapping, hides the user's uploads at once, cleanup deletes the bytes; 90-day retention |
| Secrets | None in the tree: `VAULT_HMAC_KEY` and the bot token are `wrangler secret`s |

## Free-plan quotas

No KV writes; counters live in D1 (`counters`) and tgcloud `cache`. One R2 write per item, no polling, the only
cron is the engine's nightly cleanup.

## Run & deploy

```bash
# Workers
cd bots/delil-kasasi/workers
cp .dev.vars.example .dev.vars      # your own token and an HMAC key; never commit it
npx wrangler r2 bucket create delil-kasasi
npm run dev
npm run db:migrate:remote && npm run deploy
npx wrangler secret put VAULT_HMAC_KEY

# tgcloud (second bot)
cd ../tgcloud
npx tgcloud login && npx tgcloud push && npx tgcloud migrate
npx tgcloud run tasks/setup '{ adminIds: [YOUR_TELEGRAM_ID] }'
# waitlist: npm run dev:tgcloud -- delil-kasasi (from the repository root)
```

Signed ingest from a lab VM:

```bash
TS=$(date +%s); T=10.10.0.5; N=nmap.txt; SHA=$(sha256sum $N | cut -d' ' -f1)
SIG=$(printf 'ingest\n%s\n%s\n%s\n%s' "$TS" "$T" "$N" "$SHA" | openssl dgst -sha256 -hmac "$VAULT_HMAC_KEY" -hex | cut -d' ' -f2)
curl -X POST --data-binary @$N -H "x-dk-ts: $TS" -H "x-dk-target: $T" -H "x-dk-name: $N" -H "x-dk-sig: $SIG" \
  https://<your-worker>/m/delil-kasasi/ingest
```

## Tests

`workers/tests/delil-kasasi.test.ts` runs the module against a real SQLite database (`node:sqlite`) with the
migrations applied: scope parsing and fail-closed checks, R2 and D1 storage, tamper detection, the append-only
trigger, chain walks, signed ingest (unsigned, wrong key, stale, out of scope), review links (valid, forged,
expired, tampered), admin refusal, custody transfer, `/forget` and retention. `tgcloud/tests/bot.test.mjs` covers
the same on Serverless, plus the plain-JavaScript SHA-256 checked against Node's.

## Proof video

Added to the pull request after deployment.
