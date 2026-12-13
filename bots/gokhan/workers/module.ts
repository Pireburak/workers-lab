import {
  adminOnly, defineModule, escapeHtml, facts, guarded, json, log, nowSec, ownerOnly, problem, rateLimit, TelegramError,
  UserError, type BotContext, type Env, type Handler, type TaskContext,
} from '@workers-lab/engine';
import { en, tr } from './locales';
import {
  CANARY_API, cleanAgent, crossesSpike, DECOY_CONFIG, DECOY_ENV, DECOY_LOGIN, FAKE_LOGIN_PAGE, fakeConfig, fakeEnv,
  HITS_LOGGED_PER_HOUR, imagine, isTokenShape, judge, MOUNT, newToken, RULES, SPIKE_THRESHOLD, tokenHash, VISITOR_LIMIT,
  visitorHash,
} from './waf';

const DAY = 86_400;
/** The free plan allows 50 subrequests per invocation, so one run alerts one batch of chats. */
const ALERT_BATCH = 25;
const LABEL_RE = /^[A-Za-z0-9_-]{1,30}$/;

/** Fills `{name}` in a dictionary text. Every value is escaped: nothing here is trusted HTML. */
export function fill(text: string, params: Record<string, string | number> = {}): string {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? escapeHtml(String(params[k])) : ''));
}

export const country = (raw: string) => (/^[A-Z]{2}$/.test(raw) ? raw : 'XX');

// ---- telemetry ---------------------------------------------------------------------------------------

interface HitInput {
  path: string;
  rule: string;
  ipHash: string;
  country: string;
  ua: string;
  label?: string;
}

type Alert = { kind: 'spike'; hits: number } | { kind: 'token'; label: string; country: string };

async function enqueueAlert(env: Env, alert: Alert): Promise<void> {
  try {
    await env.TASKS.send({ name: 'alert', input: alert, enqueuedAt: nowSec() });
  } catch (e) {
    // the hit is already counted; a refused queue write must not turn a decoy into an error page
    log('warn', 'gokhan alert not queued', { error: String(e) });
  }
}

/**
 * One atomic upsert counts the hit in its hour. Past HITS_LOGGED_PER_HOUR only the counter moves, so a flood
 * cannot use up the day's D1 row writes. The hit that reaches SPIKE_THRESHOLD sends one alert.
 */
export async function recordHit(env: Env, h: HitInput, now = nowSec()): Promise<{ hits: number; logged: boolean }> {
  const row = await env.DB
    .prepare('INSERT INTO gokhan_buckets (hour, hits) VALUES (?, 1) ON CONFLICT (hour) DO UPDATE SET hits = hits + 1 RETURNING hits')
    .bind(Math.floor(now / 3600))
    .first<{ hits: number }>();
  const hits = row?.hits ?? 1;
  const logged = hits <= HITS_LOGGED_PER_HOUR;
  if (logged) {
    await env.DB
      .prepare('INSERT INTO gokhan_hits (ts, path, rule, ip_hash, country, ua, label) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(now, h.path, h.rule, h.ipHash, h.country, h.ua, h.label ?? null)
      .run();
  }
  if (crossesSpike(hits)) await enqueueAlert(env, { kind: 'spike', hits });
  return { hits, logged };
}

export interface Stats {
  hits: number;
  visitors: number;
  tokenUses: number;
  top: { path: string; n: number }[];
}

export async function readStats(db: D1Database, sinceSec: number): Promise<Stats> {
  const total = await db
    .prepare('SELECT COUNT(*) AS hits, COUNT(DISTINCT ip_hash) AS visitors, COALESCE(SUM(rule = ?), 0) AS tokens FROM gokhan_hits WHERE ts >= ?')
    .bind('token-used', sinceSec)
    .first<{ hits: number; visitors: number; tokens: number }>();
  const { results } = await db
    .prepare('SELECT path, COUNT(*) AS n FROM gokhan_hits WHERE ts >= ? GROUP BY path ORDER BY n DESC, path LIMIT 3')
    .bind(sinceSec)
    .all<{ path: string; n: number }>();
  return { hits: total?.hits ?? 0, visitors: total?.visitors ?? 0, tokenUses: total?.tokens ?? 0, top: results ?? [] };
}

/** Plain text: `fill` escapes it, and a command escapes it itself before `c.t`. */
const topPlain = (s: Stats, none: string) =>
  s.top.length ? s.top.map((t) => `${t.path} (${t.n})`).join(', ') : none;

export const statusBody = (dict: Record<string, string>, s: Stats) =>
  fill(dict.status_body!, { hits: s.hits, visitors: s.visitors, tokens: s.tokenUses, top: topPlain(s, dict.status_none!) });

// ---- the decoys (HTTP routes) ------------------------------------------------------------------------

type Render = { token: boolean; label: string; body: (token: string, origin: string) => { text: string; type: string } };

/**
 * A decoy is judged by the WAF rules first (anything but `allow` is a 403 and costs no D1 write), then limited
 * per visitor, then counted. The page it serves carries a fresh honeytoken whose hash is stored.
 */
function decoy(render: Render): Handler<Env> {
  return async (req, env) => {
    const f = facts(req);
    const verdict = judge(f);
    if (verdict.action !== 'allow') return problem(403, 'Forbidden');
    const now = nowSec();
    const ipHash = await visitorHash(f.ip || 'unknown', now);
    if (!(await rateLimit(env.DB, `gokhan:${ipHash}`, VISITOR_LIMIT, 60))) {
      return problem(429, 'Too many requests', undefined, { 'retry-after': '60' });
    }
    const token = render.token ? newToken() : '';
    const { logged } = await recordHit(env, {
      path: new URL(req.url).pathname.slice(MOUNT.length),
      rule: verdict.rule,
      ipHash,
      country: country(f.country),
      ua: cleanAgent(f.userAgent),
      label: render.token ? render.label : undefined,
    }, now);
    if (token && logged) {
      await env.DB
        .prepare('INSERT INTO gokhan_tokens (token_hash, label, issued_by, created_at) VALUES (?, ?, NULL, ?)')
        .bind(await tokenHash(token), render.label, now)
        .run();
    }
    const out = render.body(token, new URL(req.url).origin);
    return new Response(out.text, {
      headers: { 'content-type': out.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  };
}

/** Where a stolen honeytoken shows up. It always answers 401, so a guess teaches the caller nothing. */
const canary: Handler<Env> = async (req, env) => {
  const f = facts(req);
  if (judge(f).action !== 'allow') return problem(403, 'Forbidden');
  const now = nowSec();
  const ipHash = await visitorHash(f.ip || 'unknown', now);
  if (!(await rateLimit(env.DB, `gokhan:${ipHash}`, VISITOR_LIMIT, 60))) {
    return problem(429, 'Too many requests', undefined, { 'retry-after': '60' });
  }
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (isTokenShape(token)) {
    // used_at is set once: the update that finds it empty is the first use, so each token alerts once
    const row = await env.DB
      .prepare('UPDATE gokhan_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL RETURNING label')
      .bind(now, await tokenHash(token))
      .first<{ label: string }>();
    if (row) {
      await recordHit(env, {
        path: CANARY_API, rule: 'token-used', ipHash, country: country(f.country), ua: cleanAgent(f.userAgent), label: row.label,
      }, now);
      await enqueueAlert(env, { kind: 'token', label: row.label, country: country(f.country) });
    }
  }
  return json({ error: 'invalid_token' }, { status: 401, headers: { 'www-authenticate': 'Bearer', 'cache-control': 'no-store' } });
};

// ---- alerts and the digest ---------------------------------------------------------------------------

function alertText(a: Alert): string {
  return a.kind === 'spike'
    ? fill(tr.alert_spike!, { hits: a.hits, threshold: SPIKE_THRESHOLD })
    : fill(tr.alert_token!, { label: a.label, country: a.country });
}

/** Sends `text` to one batch of subscribed chats, then queues itself with a cursor until all have it. */
async function sendBatch(c: TaskContext, text: string, cursor: number | undefined, requeue: (cur: number, delay: number) => Promise<void>) {
  const { results } = await c.env.DB
    .prepare('SELECT chat_id FROM gokhan_subscriptions WHERE chat_id > ? ORDER BY chat_id LIMIT ?')
    .bind(cursor ?? Number.MIN_SAFE_INTEGER, ALERT_BATCH)
    .all<{ chat_id: number }>();
  let last = cursor ?? Number.MIN_SAFE_INTEGER;
  for (const row of results) {
    try {
      await c.api.sendMessage({ chat_id: row.chat_id, text, parse_mode: 'HTML' });
    } catch (err) {
      if (err instanceof TelegramError && err.retryAfter) {
        await requeue(last, err.retryAfter); // flood control: go on from this same chat, later
        return;
      }
      log('warn', 'gokhan alert failed', { chatId: row.chat_id, error: String(err) });
    }
    last = row.chat_id;
  }
  if (results.length === ALERT_BATCH) await requeue(last, 1);
}

export async function sendAlert(input: unknown, c: TaskContext): Promise<void> {
  const { cursor, ...rest } = (input ?? {}) as (Alert & { cursor?: number }) | { kind?: undefined; cursor?: number };
  const a = rest as Alert;
  if (a.kind !== 'spike' && a.kind !== 'token') return; // unknown input: refused
  await sendBatch(c, alertText(a), cursor, (cur, delay) => c.enqueue('alert', { ...a, cursor: cur }, { delay }));
}

export async function sendDigest(input: unknown, c: TaskContext): Promise<void> {
  const { text, cursor } = (input ?? {}) as { text?: string; cursor?: number };
  if (!text) return;
  await sendBatch(c, text, cursor, (cur, delay) => c.enqueue('digest', { text, cursor: cur }, { delay }));
}

/** Cron: builds the digest once and queues it. Nothing is built when nobody is subscribed. */
export async function scheduleDigest(c: BotContext): Promise<void> {
  const any = await c.env.DB.prepare('SELECT 1 AS one FROM gokhan_subscriptions LIMIT 1').first();
  if (!any) return;
  const s = await readStats(c.env.DB, nowSec() - DAY);
  await c.enqueue('digest', { text: `${tr.digest_title}\n${statusBody(tr, s)}` });
}

// ---- the module --------------------------------------------------------------------------------------

const labelOf = (arg: string) => {
  const label = arg.trim();
  if (!LABEL_RE.test(label)) throw new UserError('label');
  return label;
};

export default defineModule({
  name: 'gokhan',
  commands: [
    { command: 'status', description: { tr: 'Son 24 saatin tuzak özeti', en: 'Decoy summary of the last 24 hours' } },
    { command: 'rules', description: { tr: 'WAF kurallarını listele', en: 'List the WAF rules' } },
    { command: 'test', description: { tr: 'Bir isteğin kural sonucunu dene', en: 'Try the verdict for a request' } },
    { command: 'subscribe', description: { tr: 'Bu sohbeti uyarılara ekle', en: 'Subscribe this chat to alerts' }, admin: true },
    { command: 'unsubscribe', description: { tr: 'Bu sohbeti uyarılardan çıkar', en: 'Unsubscribe this chat' }, admin: true },
    { command: 'token', description: { tr: 'Yeni sahte anahtar üret', en: 'Issue a new honeytoken' }, admin: true },
  ],
  locales: { tr, en },
  register(r) {
    r.onCommand('status', async (c) => {
      const s = await readStats(c.env.DB, nowSec() - DAY);
      const top = escapeHtml(topPlain(s, c.t('status_none')));
      return c.reply(`${c.t('status_title')}\n${c.t('status_body', { hits: s.hits, visitors: s.visitors, tokens: s.tokenUses, top })}`);
    });

    r.onCommand('rules', (c) => {
      const lines = RULES.map((rule, i) => `${i + 1}. <code>${escapeHtml(rule.id)}</code> — ${escapeHtml(rule.action)}: ${escapeHtml(rule.description)}`);
      return c.reply(`${c.t('rules_title')}\n${lines.join('\n')}`);
    });

    r.onCommand('test', (c, cmd) => {
      const [method, path, ...ua] = cmd.args.split(/\s+/).filter(Boolean);
      if (!method) return c.reply(c.t('test_usage'));
      const f = path ? imagine(method, path, ua.join(' ')) : null;
      if (!f) return c.reply(c.t('test_bad'));
      const v = judge(f);
      const extra = v.logged.length ? `\n${c.t('test_logged', { rules: v.logged.join(', ') })}` : '';
      return c.reply(c.t('test_result', { method: f.method, path: f.path, action: v.action, rule: v.rule }) + extra);
    });

    r.onCommand('subscribe', guarded(adminOnly(), async (c) => {
      if (c.chatId == null) throw new UserError('Chat required.');
      await c.env.DB
        .prepare('INSERT INTO gokhan_subscriptions (chat_id, created_at) VALUES (?, ?) ON CONFLICT (chat_id) DO NOTHING')
        .bind(c.chatId, nowSec())
        .run();
      return c.reply(c.t('sub_ok'));
    }));

    r.onCommand('unsubscribe', guarded(adminOnly(), async (c) => {
      if (c.chatId == null) throw new UserError('Chat required.');
      await c.env.DB.prepare('DELETE FROM gokhan_subscriptions WHERE chat_id = ?').bind(c.chatId).run();
      return c.reply(c.t('unsub_ok'));
    }));

    // bot-wide action, so owner-only: the token is shown once in this chat and only its hash is kept
    r.onCommand('token', guarded(ownerOnly(), async (c, cmd) => {
      let label: string;
      try {
        label = labelOf(cmd.args);
      } catch {
        return c.reply(c.t('token_usage'));
      }
      const token = newToken();
      await c.env.DB
        .prepare('INSERT INTO gokhan_tokens (token_hash, label, issued_by, created_at) VALUES (?, ?, ?, ?)')
        .bind(await tokenHash(token), label, c.userId ?? null, nowSec())
        .run();
      return c.reply(c.t('token_ok', { token, label }));
    }));
  },
  routes: [
    {
      method: 'GET', path: DECOY_ENV,
      handler: decoy({ token: true, label: 'decoy-env', body: (t, o) => ({ text: fakeEnv(t, o), type: 'text/plain; charset=utf-8' }) }),
    },
    {
      method: 'GET', path: DECOY_CONFIG,
      handler: decoy({ token: true, label: 'decoy-config', body: (t, o) => ({ text: fakeConfig(t, o), type: 'application/json' }) }),
    },
    {
      method: 'GET', path: DECOY_LOGIN,
      handler: decoy({ token: false, label: 'decoy-login', body: () => ({ text: FAKE_LOGIN_PAGE, type: 'text/html; charset=utf-8' }) }),
    },
    {
      method: 'POST', path: DECOY_LOGIN,
      handler: decoy({ token: false, label: 'decoy-login', body: () => ({ text: FAKE_LOGIN_PAGE, type: 'text/html; charset=utf-8' }) }),
    },
    { method: 'GET', path: CANARY_API, handler: canary },
  ],
  schedules: {
    '0 6 * * *': scheduleDigest,
  },
  tasks: {
    alert: sendAlert,
    digest: sendDigest,
  },
  privacy: {
    tr: 'Gökhan, uyarı alan sohbet kimliklerini, kendi ürettiğin sahte anahtarların özetini ve tuzak isabetlerini saklar. IP adresi saklanmaz: yalnızca günlük değişen kısa bir özeti tutulur. İsabetler 14 gün sonra silinir.',
    en: 'Gökhan stores subscribed chat IDs, the hashes of the honeytokens you issue, and decoy hits. No IP address is stored, only a short hash that changes every day. Hits are deleted after 14 days.',
  },
  async forget(db, userId) {
    await db.prepare('DELETE FROM gokhan_subscriptions WHERE chat_id = ?').bind(userId).run();
    await db.prepare('DELETE FROM gokhan_tokens WHERE issued_by = ?').bind(userId).run();
  },
  async cleanup(c) {
    const now = nowSec();
    const [h, b, t] = await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM gokhan_hits WHERE ts < ?').bind(now - 14 * DAY),
      c.env.DB.prepare('DELETE FROM gokhan_buckets WHERE hour < ?').bind(Math.floor((now - 3 * DAY) / 3600)),
      c.env.DB.prepare('DELETE FROM gokhan_tokens WHERE created_at < ?').bind(now - 90 * DAY),
    ]);
    return { hits: h!.meta.changes, buckets: b!.meta.changes, tokens: t!.meta.changes };
  },
});
