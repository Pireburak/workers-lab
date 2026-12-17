# Deploy and Setup

## 1. Local Development (Cloudflare Workers)

```sh
cd bots/<slug>/workers
cp .dev.vars.example .dev.vars
# Fill TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, ADMIN_TOKEN in .dev.vars (never commit!)
npx wrangler d1 migrations apply DB --local
npx wrangler dev
```

## 2. Create Cloudflare Resources & Deploy

```sh
cd bots/<slug>/workers
npx wrangler d1 create <slug>-db
npx wrangler kv namespace create CACHE
npx wrangler queues create <slug>-tasks
# Put the returned resource IDs into your local deployment config or dashboard
# (keep REPLACE_WITH_... placeholders in PRs if you use student-only placeholders, or deploy from your own branch/account)
```

> **Note:** Never commit real 32-hex Cloudflare resource IDs into `bots/<slug>/workers/wrangler.jsonc` in your PR — `npm run validate` checks for `REPLACE_WITH_...` placeholders.

Set production secrets and deploy:

```sh
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```

Register the webhook and command menus:

```sh
ADMIN_TOKEN=<your-admin-token> WORKER_URL=https://<your-worker>.workers.dev npm run setup
```

## 3. Deploy Telegram Serverless (`tgcloud`)

Use a **second bot** for `tgcloud`, turn on **Serverless** for it in `@BotFather`, and take its CLI access token
(Serverless → CLI Access). Run `npm install` at the repository root first.

```sh
cd bots/<slug>/tgcloud
npx tgcloud login
npx tgcloud push
npx tgcloud migrate
npx tgcloud run tasks/setup '{ adminIds: [YOUR_TELEGRAM_ID], appUrl: "https://app<app_id>.tgcloud.ai/" }'
npx tgcloud status
```

`push` prints the Mini App address and manages the webhook. Details: [06](06-tgcloud.md).

## 4. Proof Video Checklist (3–5 minutes, unlisted YouTube or Drive)

1. Both bots answering commands live in Telegram.
2. One refused/abuse case on each bot (e.g. non-admin blocked, private URL rejected, rate limit triggered).
3. Cloudflare dashboard logs or analytics + `tgcloud status`.
4. **Zero tokens or secrets visible anywhere on screen.**

## Local Telegram test before deployment

If Serverless access is pending, follow the [private bot walkthrough](06-tgcloud.md#bekleme-listesindeyken-yerel-telegram-testi).
Run `npm run dev:tgcloud -- <slug>` and label the demo as a local run. Stop it with Ctrl+C.
See the [waitlist evidence rules](../CONTRIBUTING.md#telegram-serverless-bekleme-listesi). Run `npm run check` before submitting.


## Two-bot staging pilot

Use two dedicated instructor bots with verified Serverless access and synthetic
data. Record the slot, reviewed PR commit and result. Reserve one slot per
project. Keep credentials with the instructor and use a private test chat.

Before assigning students, run two instructor-owned examples with different
schemas on each bot. Verify the deployed revision, migration, access controls,
and whether old rows, KV, cache, schedules and queued tasks survive. Verify
cleanup before assigning the slot again. Keep the slot closed if cleanup cannot
be verified. Record platform issues on the PR without including credentials or
chat data. Student sessions use the same checks on an explicitly reviewed commit.
