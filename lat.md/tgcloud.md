# Telegram Serverless (tgcloud)

The Telegram Serverless half of a bot: a separate runtime from [[engine]], with a shared library and its own checks.

## Runtime

Modules import only `sdk` and files inside `tgcloud/`; there are no npm packages, secrets or environment variables.

Handlers receive the update payload, endpoints receive init data the platform already verified, and tasks run at
most once. `tgcloud.jsonc` holds only `static` and `schedules`. See [[limits#Free Plan Limits#Telegram Serverless]].

## Shared library

`workers-engine-tgcloud/tgcloud/lib/` is copied into every project's `tgcloud/lib/engine/`, because nothing outside `tgcloud/` is deployed.

`createBot` adds `/help`, `/privacy`, `/forget`, a rate limit on the atomic `cache.incr` and HTML-escaped error
replies. `requireAdmin` reads ids from `kv`, closed until the owner runs the `setup` task with the CLI.

## Projects

`bots/_template/tgcloud/` shows a table, a scheduled cleanup, an endpoint and a Mini App.

`rce-watch` polls the CISA KEV feed every 12 hours and alerts subscribed chats in batches of 25, queueing itself
for the next batch and after a flood wait. The hub twin is described in [[lab-hub]].

## Checks and tests

`npm run validate` rejects unknown config keys, imports that would not deploy and stale library copies.

Tests run the real modules against in-memory fakes of `sdk` and `sdk/db`; they cover only the calls used here, so
`npx tgcloud run` against a bot is still the real test. Nothing is deployed from CI.

## Credentials

`npx tgcloud login` stores the CLI access token in `.tgcloud/`, which is git-ignored.

Telegram allows one webhook per bot, so this half needs a second bot, separate from the Workers one.

## Serverless-first & quota rules

Prefer `tgcloud` (`cache.incr`, `schema.js`, `db`, scheduled tasks) for static catalogs, non-secret metadata, and per-user rate limits instead of bridging to Cloudflare Workers or writing to Cloudflare KV. Never store secrets in `tgcloud`. See [[limits#Free Plan Limits#Quota & Serverless-first rules (mandatory)]] and [[limits#Free Plan Limits#Where code should run]].

## Private local runner

`npm run dev:tgcloud -- <slug>` loads the unchanged handlers through Node module hooks in
`scripts/local-tgcloud/main.mjs`. The local SDK uses owner-only private polling, a SQLite subset,
persisted tasks and UTC Cron jobs. The runner requires trusted local code and a dedicated test bot.
It runs the project's `tasks/setup` at start; nobody is admin unless `LOCAL_ADMIN=1`.
Unit tests still use separate in-memory fakes. See [local setup](../knowledge/06-tgcloud.md).
