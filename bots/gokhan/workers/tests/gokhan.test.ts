import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basics, createBot, handleMessage, TelegramError, type TaskContext } from '@workers-lab/engine';
import { fakeCore, fakeMessage } from '../../../../workers-engine/tests/fixtures/telegram';
import gokhan, { country, fill, recordHit, sendAlert, sendDigest } from '../module';
import {
  CANARY_API, crossesSpike, HITS_LOGGED_PER_HOUR, imagine, isTokenShape, judge, MOUNT, newToken, RULES, SPIKE_THRESHOLD,
  tokenHash, VISITOR_LIMIT, visitorHash,
} from '../waf';

// ---- a D1 stand-in that understands exactly the statements this module sends --------------------------

function memoryDb() {
  const counters = new Map<string, number>();
  const buckets = new Map<number, number>();
  const hits: unknown[][] = [];
  const tokens = new Map<string, { label: string; usedAt: number | null }>();
  const subscribers: number[] = [];
  const statements: { sql: string; binds: unknown[] }[] = [];
  const run = (sql: string, b: unknown[], mode: 'first' | 'run' | 'all') => {
    statements.push({ sql, binds: b });
    if (/INSERT INTO counters/.test(sql)) {
      const k = `${b[0]}:${b[1]}`;
      counters.set(k, (counters.get(k) ?? 0) + 1);
      return { hits: counters.get(k) };
    }
    if (/INSERT INTO gokhan_buckets/.test(sql)) {
      buckets.set(b[0] as number, (buckets.get(b[0] as number) ?? 0) + 1);
      return { hits: buckets.get(b[0] as number) };
    }
    if (/INSERT INTO gokhan_hits/.test(sql)) { hits.push(b); return null; }
    if (/INSERT INTO gokhan_tokens/.test(sql)) { tokens.set(b[0] as string, { label: b[1] as string, usedAt: null }); return null; }
    if (/UPDATE gokhan_tokens/.test(sql)) {
      const t = tokens.get(b[1] as string);
      if (!t || t.usedAt !== null) return null;
      t.usedAt = b[0] as number;
      return { label: t.label };
    }
    if (/FROM gokhan_subscriptions WHERE chat_id >/.test(sql)) {
      const after = b[0] as number;
      const limit = b[1] as number;
      return { results: subscribers.filter((s) => s > after).sort((x, y) => x - y).slice(0, limit).map((chat_id) => ({ chat_id })) };
    }
    return mode === 'all' ? { results: [] } : null;
  };
  const db = {
    counters, buckets, hits, tokens, subscribers, statements,
    prepare(sql: string) {
      let b: unknown[] = [];
      const bound = {
        bind(...x: unknown[]) { b = x; return bound; },
        async first() { return run(sql, b, 'first'); },
        async run() { run(sql, b, 'run'); return { meta: { changes: 1 } }; },
        async all() { return run(sql, b, 'all'); },
      };
      return bound;
    },
    async batch(stmts: { run: () => Promise<{ meta: { changes: number } }> }[]) { return Promise.all(stmts.map((s) => s.run())); },
  };
  return db;
}

function world() {
  const db = memoryDb();
  const queue: { name: string; input: any }[] = [];
  const env = {
    DB: db as unknown as D1Database,
    TASKS: { async send(m: { name: string; input: unknown }) { queue.push({ name: m.name, input: m.input }); } } as unknown as Queue,
  };
  const route = (method: string, path: string) => {
    const r = gokhan.routes!.find((x) => x.method === method && `${MOUNT}${x.path}` === path);
    assert.ok(r, `no route ${method} ${path}`);
    return (init: RequestInit & { ip?: string } = {}) => {
      const headers = new Headers(init.headers);
      headers.set('cf-connecting-ip', init.ip ?? '203.0.113.9');
      return r!.handler(new Request(`https://bot.example${path}`, { method, headers }), env as never, {} as ExecutionContext, {});
    };
  };
  return { db, env, queue, route };
}

// ---- the wall ----------------------------------------------------------------------------------------

test('waf: the decoys are allowed, with the right methods only', () => {
  const at = (method: string, path: string) => judge(imagine(method, path)!);
  assert.deepEqual([at('GET', '/.env').action, at('GET', '/.env').rule], ['allow', 'decoy-env']);
  assert.equal(at('POST', '/.env').action, 'block');
  assert.equal(at('POST', '/wp-login.php').action, 'allow');
  assert.equal(at('GET', '/backup/config.json').action, 'allow');
  assert.equal(at('GET', `${MOUNT}/.env`).rule, 'decoy-env', 'a mounted path is judged below MOUNT');
  assert.equal(at('GET', `${MOUNT}/${MOUNT}/.env`).rule, 'default-deny');
});

test('waf: fail closed. Unknown paths, malformed paths and an empty rule list all end in block', () => {
  assert.equal(judge(imagine('GET', '/anything-else')!).rule, 'default-deny');
  assert.equal(judge(imagine('GET', '/a/../.env')!).rule, 'malformed-path');
  assert.equal(judge(imagine('GET', '/.env%00.png')!).rule, 'malformed-path');
  assert.equal(RULES.at(-1)!.id, 'default-deny');
  assert.equal(RULES.at(-1)!.action, 'block');
});

test('waf: a scanner agent is tagged and still judged by the path', () => {
  const v = judge(imagine('GET', '/.env', 'sqlmap/1.7')!);
  assert.equal(v.action, 'allow');
  assert.deepEqual(v.logged, ['scanner-agent']);
});

test('waf: /test input that cannot be read is refused', () => {
  assert.equal(imagine('FETCH', '/x'), null);
  assert.equal(imagine('GET', 'no-slash'), null);
  assert.equal(imagine('GET', '/' + 'a'.repeat(300)), null);
  assert.equal(imagine('GET', '/has space'), null);
});

test('honeytokens: shape, uniqueness and hashing', async () => {
  const a = newToken();
  assert.equal(isTokenShape(a), true);
  assert.notEqual(a, newToken());
  assert.equal(isTokenShape('hk_zz'), false);
  assert.equal(isTokenShape(`${a}x`), false);
  assert.notEqual(await tokenHash(a), a);
  assert.equal(await tokenHash(a), await tokenHash(a));
});

test('visitor hash: stable within a day, different the next day, never the raw IP', async () => {
  const d1 = await visitorHash('203.0.113.9', 1_000_000);
  assert.equal(d1, await visitorHash('203.0.113.9', 1_000_100));
  assert.notEqual(d1, await visitorHash('203.0.113.9', 1_000_000 + 86_400));
  assert.equal(d1.length, 16);
  assert.equal(d1.includes('203'), false);
});

test('helpers: fill escapes values and country is whitelisted', () => {
  assert.equal(fill('hi {x}', { x: '<b>' }), 'hi &lt;b&gt;');
  assert.equal(country('TR'), 'TR');
  assert.equal(country('<script>'), 'XX');
});

// ---- the decoys --------------------------------------------------------------------------------------

test('decoy .env: serves a fresh honeytoken, stores only its hash and never the IP', async () => {
  const w = world();
  const res = await w.route('GET', `${MOUNT}/.env`)({ headers: { 'user-agent': 'curl/8' } });
  assert.equal(res.status, 200);
  const body = await res.text();
  const token = /API_KEY=(hk_[0-9a-f]{32})/.exec(body)?.[1];
  assert.ok(token, 'the page carries a token');
  assert.equal(w.db.tokens.has(await tokenHash(token!)), true);
  assert.equal(w.db.tokens.has(token!), false, 'the raw token is not stored');
  assert.equal(w.db.hits.length, 1);
  const stored = JSON.stringify(w.db.hits[0]);
  assert.equal(stored.includes('203.0.113.9'), false);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  // two visitors never get the same token
  const body2 = await (await w.route('GET', `${MOUNT}/.env`)({ ip: '198.51.100.1' })).text();
  assert.notEqual(/API_KEY=(\S+)/.exec(body2)?.[1], token);
});

test('decoy login accepts GET and POST but keeps no password', async () => {
  const w = world();
  assert.equal((await w.route('GET', `${MOUNT}/wp-login.php`)()).status, 200);
  assert.equal((await w.route('POST', `${MOUNT}/wp-login.php`)()).status, 200);
  assert.equal(w.db.tokens.size, 0);
  assert.equal(w.db.hits.length, 2);
});

test('rate limit: a visitor over the limit gets 429 and nothing more is written', async () => {
  const w = world();
  const get = w.route('GET', `${MOUNT}/.env`);
  for (let i = 0; i < VISITOR_LIMIT; i++) assert.equal((await get()).status, 200);
  const before = w.db.hits.length;
  const res = await get();
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.equal(w.db.hits.length, before);
});

// ---- spikes and honeytoken use -----------------------------------------------------------------------

test('spike: only the hit that crosses the threshold alerts, and past the cap only the counter moves', async () => {
  const w = world();
  const hit = () => recordHit(w.env as never, { path: '/.env', rule: 'decoy-env', ipHash: 'abc', country: 'TR', ua: 'x' }, 7200);
  for (let i = 1; i <= HITS_LOGGED_PER_HOUR + 5; i++) await hit();
  assert.equal(w.queue.filter((q) => q.name === 'alert' && q.input.kind === 'spike').length, 1);
  assert.equal(w.queue[0]!.input.hits, SPIKE_THRESHOLD);
  assert.equal(w.db.hits.length, HITS_LOGGED_PER_HOUR);
  assert.equal(crossesSpike(SPIKE_THRESHOLD), true);
  assert.equal(crossesSpike(SPIKE_THRESHOLD + 1), false);
});

test('canary: an unknown token answers 401 silently; a real one alerts once and still answers 401', async () => {
  const w = world();
  const env = await (await w.route('GET', `${MOUNT}/.env`)()).text();
  const token = /API_KEY=(hk_[0-9a-f]{32})/.exec(env)![1]!;
  const ping = w.route('GET', `${MOUNT}${CANARY_API}`);
  const auth = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });

  assert.equal((await ping(auth(newToken()))).status, 401);
  assert.equal((await ping()).status, 401);
  assert.equal((await ping(auth('not-a-token'))).status, 401);
  assert.equal(w.queue.length, 0);

  const first = await ping(auth(token));
  assert.equal(first.status, 401);
  assert.deepEqual(await first.json(), { error: 'invalid_token' });
  assert.equal(w.queue.length, 1);
  assert.deepEqual(w.queue[0]!.input, { kind: 'token', label: 'decoy-env', country: 'XX' });

  await ping(auth(token));
  assert.equal(w.queue.length, 1, 'the second use of the same token does not alert again');
});

test('a refused queue write does not turn a decoy into an error', async () => {
  const w = world();
  (w.env.TASKS as { send: unknown }).send = async () => { throw new Error('Queue send failed'); };
  for (let i = 0; i < SPIKE_THRESHOLD; i++) await recordHit(w.env as never, { path: '/', rule: 'r', ipHash: 'h', country: 'XX', ua: '' }, 100);
  assert.equal(w.db.hits.length, SPIKE_THRESHOLD, 'every hit was still recorded');
});

// ---- the bot -----------------------------------------------------------------------------------------

test('commands: /test shows the verdict, /rules lists every rule, bad input is refused', async () => {
  const bot = createBot([basics, gokhan]);
  const { core, api } = fakeCore();
  const botCore = { ...core, bot };
  await handleMessage(bot.registry, fakeMessage('/test GET /.env'), botCore);
  await handleMessage(bot.registry, fakeMessage('/test GET /nope'), botCore);
  await handleMessage(bot.registry, fakeMessage('/test BREW /.env'), botCore);
  await handleMessage(bot.registry, fakeMessage('/rules'), botCore);
  const texts = api.sent().map((p) => String(p.text));
  assert.match(texts[0]!, /allow/);
  assert.match(texts[1]!, /block/);
  assert.match(texts[1]!, /default-deny/);
  assert.match(texts[2]!, /refused|reddedildi/i);
  for (const r of RULES) assert.ok(texts[3]!.includes(r.id));
});

test('commands: /subscribe and /token refuse a user who is not an admin', async () => {
  const bot = createBot([basics, gokhan]);
  const { core, db } = fakeCore();
  await handleMessage(bot.registry, fakeMessage('/subscribe'), { ...core, bot });
  await handleMessage(bot.registry, fakeMessage('/token demo'), { ...core, bot });
  assert.equal(db.statements.some((s) => /INSERT INTO gokhan_/.test(s.sql)), false);
});

test('commands: the owner issues a token once, with a validated label, and only its hash is stored', async () => {
  const bot = createBot([basics, gokhan]);
  const mem = memoryDb();
  const { core, api } = fakeCore({ ADMIN_CHAT_IDS: '42', DB: mem as unknown as D1Database });
  const botCore = { ...core, bot };
  await handleMessage(bot.registry, fakeMessage('/token ../bad label'), botCore);
  await handleMessage(bot.registry, fakeMessage('/token repo-readme'), botCore);
  const texts = api.sent().map((p) => String(p.text));
  assert.match(texts[0]!, /label|etiket/i);
  const token = /(hk_[0-9a-f]{32})/.exec(texts[1]!)?.[1];
  assert.ok(token);
  assert.equal(mem.tokens.has(token!), false);
  assert.equal(mem.tokens.get(await tokenHash(token!))?.label, 'repo-readme');
});

// ---- alerts, digest, privacy -------------------------------------------------------------------------

function taskCore(subscribers: number[]) {
  const db = memoryDb();
  db.subscribers.push(...subscribers);
  const { core, api } = fakeCore({ DB: db as unknown as D1Database });
  const queued: { name: string; input: any; delay?: number }[] = [];
  const c = {
    ...core,
    task: { name: 'alert', enqueuedAt: 0, attempts: 1 },
    enqueue: async (name: string, input: unknown, opts?: { delay?: number }) => { queued.push({ name, input, delay: opts?.delay }); },
  } as unknown as TaskContext;
  return { c, api, queued };
}

test('alert task: refuses unknown input, escapes the label and sends to every subscriber', async () => {
  const { c, api, queued } = taskCore([5, 9]);
  await sendAlert({ kind: 'boom' }, c);
  await sendAlert(null, c);
  assert.equal(api.sent().length, 0);
  await sendAlert({ kind: 'token', label: '<i>x</i>', country: 'TR' }, c);
  assert.deepEqual(api.sent().map((p) => p.chat_id), [5, 9]);
  assert.match(String(api.sent()[0]!.text), /&lt;i&gt;x&lt;\/i&gt;/);
  assert.equal(queued.length, 0);
});

test('alert task: a full batch queues itself with a cursor, and flood control waits instead of dropping', async () => {
  const many = Array.from({ length: 25 }, (_, i) => i + 1);
  const full = taskCore(many);
  await sendAlert({ kind: 'spike', hits: 60 }, full.c);
  assert.equal(full.queued.length, 1);
  assert.equal(full.queued[0]!.input.cursor, 25);

  const flood = taskCore([1, 2]);
  const real = flood.api.call.bind(flood.api);
  let n = 0;
  flood.api.call = (async (m: string, p: object) => {
    if (m === 'sendMessage' && ++n === 2) throw new TelegramError(m, 429, 'Too Many Requests', 7);
    return real(m, p);
  }) as typeof flood.api.call;
  await sendDigest({ text: 'digest' }, flood.c);
  assert.equal(flood.queued[0]?.name, 'digest');
  assert.equal(flood.queued[0]?.input.cursor, 1);
});

test('forget deletes the chat and its tokens; cleanup trims old rows', async () => {
  const mem = memoryDb();
  await gokhan.forget?.(mem as unknown as D1Database, 42);
  assert.ok(mem.statements.some((s) => /DELETE FROM gokhan_subscriptions/.test(s.sql) && s.binds[0] === 42));
  assert.ok(mem.statements.some((s) => /DELETE FROM gokhan_tokens WHERE issued_by/.test(s.sql) && s.binds[0] === 42));

  const { core } = fakeCore({ DB: mem as unknown as D1Database });
  const out = await gokhan.cleanup?.(core);
  assert.deepEqual(Object.keys(out ?? {}), ['hits', 'buckets', 'tokens']);
});
