<!--
workers-lab PR template.
- Task reservation PR: title `reserve: WRK-xx` or `reserve: WPT-xx`, touches only `reservations/<ID>.json` (`WRK-30` / `WPT-20`: `<ID>-<github>.json`).
- Student submission PR: touches only `bots/<slug>/` and `reservations/<ID>.json`.
- Engine / docs PR: separate PR, reviewed by CODEOWNERS.
-->

## Summary

- **Task ID:** <!-- WRK-xx or WPT-xx (or N/A for engine/docs PR) -->
- **Course:** <!-- BGT207 / MYO062 / Engine -->
- **PR kind:** <!-- Reservation / Bot submission / Engine or docs fix -->

## Vision & why it is useful

<!-- First priority for grading: explain your product vision, who it helps, and what multi-feature workflow it delivers (trivial 10–100 LOC single-command wrappers are not accepted). -->

## How it works

<!-- Required for grading: explain your architecture, Workers module, tgcloud twin, and security controls in your own words. -->

## Proof video (required for bot submissions)

<!-- Unlisted YouTube or Drive link (3–5 min): both bots working, one refused/abuse case on each, Cloudflare dashboard logs/analytics, and `tgcloud status`. No tokens on screen.
On the Telegram Serverless waitlist? Show `npm run dev:tgcloud -- <slug>` and the waitlist screenshot instead of `tgcloud status`; see CONTRIBUTING.md. -->

- **tgcloud evidence:** <!-- deployed on Serverless / local runner (waitlist) -->

## Checklist

- [ ] Both `bots/<slug>/workers/` and `bots/<slug>/tgcloud/` are implemented (or this is a reservation / engine PR).
- [ ] Security rules are respected (`isPublicTarget` / allow-lists, `/privacy`, `/forget`, no secrets, no student numbers).
- [ ] Free quotas are respected: no KV write per request or update, refused writes are caught, no short-interval polling.
- [ ] `npm run check` passes locally.
- [ ] Only `bots/<slug>/` and `reservations/<ID>.json` are modified (for student PRs).
- [ ] Commits follow [Conventional Commits](https://www.conventionalcommits.org/).
