import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basics, createBot, handleCallbackQuery, handleMessage, hex, hmacSha256 } from '@workers-lab/engine';
import { fakeCallback, fakeCore, fakeMessage, fakeUser } from '../../../../workers-engine/tests/fixtures/telegram';
import vault, { appendAudit, auditRows, getEvidence, ingest, review, store, verify, VaultError, type VaultEnv } from '../module';
import { ingestMessage, inScope, linkSig, MOUNT, parseScope, parseTarget, sha256Bytes, verifyChain } from '../vault';
import { memoryR2, sqliteD1 } from './d1';

// tests run from the repository root
const MIGRATIONS = 'bots/delil-kasasi/workers/migrations';

const KEY = 'test-vault-key-not-real';
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

function world(opts: { r2?: boolean; scope?: string[] } = {}) {
  const db = sqliteD1(MIGRATIONS);
  const r2 = memoryR2();
  for (const s of opts.scope ?? []) {
    const e = parseScope(s)!;
    db.raw.prepare('INSERT INTO dk_scope (entry, kind, created_at) VALUES (?, ?, 0)').run(e.entry, e.kind);
  }
  const env = {
    DB: db as unknown as D1Database, ADMIN_CHAT_IDS: '42,77', PUBLIC_URL: 'https://vault.example', BOT_USERNAME: 'b',
    VAULT_HMAC_KEY: KEY, ...(opts.r2 ? { EVIDENCE: r2 as unknown as R2Bucket } : {}),
  } as unknown as VaultEnv;
  return { db, r2, env };
}

const put = (env: VaultEnv, target: string, body = 'nmap -sV lab output', uploader: number | null = 42) =>
  store(env, { target, name: 'scan result.txt', bytes: bytes(body), uploader, actor: 'A1', via: 'test' });

// ---- scope (rule 1: scope first, fail closed) ----------------------------------------------------------

test('scope: entries are validated and too-wide ranges are refused', () => {
  assert.deepEqual(parseScope('Example.COM'), { entry: 'example.com', kind: 'domain' });
  assert.deepEqual(parseScope('10.10.0.0/24'), { entry: '10.10.0.0/24', kind: 'cidr' });
  assert.deepEqual(parseScope('192.168.56.10'), { entry: '192.168.56.10/32', kind: 'cidr' });
  assert.equal(parseScope('0.0.0.0/0'), null);
  assert.equal(parseScope('10.0.0.0/8'), null);
  assert.equal(parseScope('*.example.com'), null);
  assert.equal(parseScope('http://example.com'), null);
  assert.equal(parseTarget('example.com:443'), null);
});

test('scope: an empty scope refuses everything; subdomains and CIDR members are in', () => {
  assert.equal(inScope('example.com', []), false);
  const scope = [parseScope('example.com')!, parseScope('10.10.0.0/24')!];
  assert.equal(inScope('app.example.com', scope), true);
  assert.equal(inScope('badexample.com', scope), false);
  assert.equal(inScope('10.10.0.7', scope), true);
  assert.equal(inScope('10.10.1.7', scope), false);
  assert.equal(inScope('not a target', scope), false);
});

test('store: empty scope and out-of-scope targets are refused before anything is written', async () => {
  const empty = world();
  await assert.rejects(put(empty.env, 'example.com'), (e) => e instanceof VaultError && /Kapsam boş/.test(e.message));
  const w = world({ scope: ['example.com'] });
  await assert.rejects(put(w.env, 'other.org'), /kapsam dışında/);
  assert.equal(w.db.raw.prepare('SELECT COUNT(*) n FROM dk_evidence').get()!.n, 0);
});

// ---- storage and integrity ---------------------------------------------------------------------------

test('store: bytes go to R2 when bound, the hash is recorded and the same file is not stored twice', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev, duplicate } = await put(w.env, 'app.example.com');
  assert.equal(duplicate, false);
  assert.equal(ev.storage, 'r2');
  assert.equal(ev.name, 'scan_result.txt');
  assert.equal(ev.sha256, await sha256Bytes(bytes('nmap -sV lab output')));
  assert.equal(w.r2.objects.has(`ev/${ev.id}`), true);
  assert.equal((await put(w.env, 'app.example.com')).duplicate, true);
});

test('store: without R2 small files go to D1 and large ones are refused', async () => {
  const w = world({ scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  assert.equal(ev.storage, 'd1');
  assert.deepEqual(await verify(w.env, ev), { bytes: true, chain: true, brokenAt: undefined });
  await assert.rejects(put(w.env, 'example.com', 'x'.repeat(600 * 1024)), /çok büyük/);
});

test('integrity: changed bytes are caught on verify', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  w.r2.objects.set(`ev/${ev.id}`, new TextEncoder().encode('edited later'));
  const res = await verify(w.env, ev);
  assert.equal(res.bytes, false);
  assert.equal(res.chain, true);
});

// ---- the custody chain (rule 5: audit log) -------------------------------------------------------------

test('chain: every row links to the one before, edits are refused by the database and caught by the walk', async () => {
  const w = world({ scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  await appendAudit(w.env.DB, ev, 'A1', 'verify', 'ok');
  await appendAudit(w.env.DB, ev, 'A2', 'link-issued', 'minutes=15');
  const rows = await auditRows(w.env.DB, ev.id);
  assert.deepEqual(rows.map((r) => r.action), ['intake', 'verify', 'link-issued']);
  assert.equal(rows[0]!.prev_hash, ev.sha256);
  assert.deepEqual(await verifyChain(rows, ev.sha256), { ok: true });

  assert.throws(() => w.db.raw.prepare("UPDATE dk_audit SET actor = 'mallory' WHERE seq = 2").run(), /append-only/);

  const forged = rows.map((r) => (r.seq === 2 ? { ...r, actor: 'mallory' } : r));
  assert.deepEqual(await verifyChain(forged, ev.sha256), { ok: false, brokenAt: 2 });
  assert.equal((await verifyChain(rows.slice(1), ev.sha256)).ok, false, 'a removed first row breaks the chain');
});

// ---- the signed lab ingest -----------------------------------------------------------------------------

async function ingestReq(body: string, target: string, o: { ts?: number; key?: string } = {}) {
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const sha = await sha256Bytes(bytes(body));
  const sig = hex(await hmacSha256(o.key ?? KEY, ingestMessage(ts, target, 'out.txt', sha)));
  return new Request(`https://vault.example${MOUNT}/ingest`, {
    method: 'POST', body, headers: { 'x-dk-ts': ts, 'x-dk-target': target, 'x-dk-name': 'out.txt', 'x-dk-sig': sig },
  });
}

test('ingest: unsigned, wrongly signed and stale requests get 401; a signed in-scope one is stored', async () => {
  const w = world({ scope: ['10.10.0.0/24'] });
  const call = (req: Request) => ingest(req, w.env, {} as ExecutionContext, {});
  assert.equal((await call(new Request(`https://v${MOUNT}/ingest`, { method: 'POST', body: 'x' }))).status, 401);
  assert.equal((await call(await ingestReq('data', '10.10.0.5', { key: 'wrong' }))).status, 401);
  assert.equal((await call(await ingestReq('data', '10.10.0.5', { ts: Math.floor(Date.now() / 1000) - 3600 }))).status, 401);
  assert.equal((await call(await ingestReq('data', '8.8.8.8'))).status, 422, 'signed but out of scope');
  const ok = await call(await ingestReq('data', '10.10.0.5'));
  assert.equal(ok.status, 201);
  const body = await ok.json() as { id: string };
  const rows = await auditRows(w.env.DB, body.id);
  assert.equal(rows[0]!.actor, 'lab-hmac');
});

test('ingest: closed when no key is configured', async () => {
  const w = world({ scope: ['example.com'] });
  delete (w.env as { VAULT_HMAC_KEY?: string }).VAULT_HMAC_KEY;
  assert.equal((await ingest(await ingestReq('d', 'example.com'), w.env, {} as ExecutionContext, {})).status, 503);
});

// ---- time-limited reviewer links -----------------------------------------------------------------------

test('review link: valid serves the file and is logged; expired, forged and tampered ones are refused', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  const open = (exp: number, sig: string) =>
    review(new Request('https://v/x'), w.env, {} as ExecutionContext, { id: ev.id, exp: String(exp), sig });
  const now = Math.floor(Date.now() / 1000);

  const good = await open(now + 600, await linkSig(KEY, ev.id, now + 600));
  assert.equal(good.status, 200);
  assert.equal(await good.text(), 'nmap -sV lab output');
  assert.equal(good.headers.get('x-content-sha256'), ev.sha256);
  assert.equal(good.headers.get('cache-control'), 'no-store');

  assert.equal((await open(now + 600, 'f'.repeat(32))).status, 404);
  assert.equal((await open(now + 999, await linkSig(KEY, ev.id, now + 600))).status, 404, 'a changed expiry breaks the signature');
  assert.equal((await open(now - 10, await linkSig(KEY, ev.id, now - 10))).status, 410);

  w.r2.objects.set(`ev/${ev.id}`, new TextEncoder().encode('tampered'));
  assert.equal((await open(now + 600, await linkSig(KEY, ev.id, now + 600))).status, 409);

  const actions = (await auditRows(w.env.DB, ev.id)).map((r) => r.action);
  assert.deepEqual(actions, ['intake', 'review-access', 'link-refused', 'integrity-failed']);
});

// ---- the bot ---------------------------------------------------------------------------------------------

function bot(w: ReturnType<typeof world>) {
  const b = createBot([basics, vault]);
  const { core, api } = fakeCore(w.env);
  return { b, api, core: { ...core, bot: b }, texts: () => api.sent().map((p) => String(p.text)) };
}

test('bot: someone who is not in ADMIN_CHAT_IDS is refused (rule 4)', async () => {
  const w = world({ scope: ['example.com'] });
  const t = bot(w);
  const stranger = { from: fakeUser({ id: 5 }), chat: { id: 5, type: 'private' as const } };
  await handleMessage(t.b.registry, fakeMessage('/list', stranger), t.core);
  await handleMessage(t.b.registry, fakeMessage('/scope add evil.com', stranger), t.core);
  assert.match(t.texts()[0]!, /yalnızca yetkili/);
  assert.match(t.texts()[1]!, /yalnızca yetkili/);
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) n FROM dk_scope WHERE entry = 'evil.com'").get()!.n, 0);
});

test('bot: /scope add, list and bad entries', async () => {
  const w = world();
  const t = bot(w);
  await handleMessage(t.b.registry, fakeMessage('/scope list'), t.core);
  await handleMessage(t.b.registry, fakeMessage('/scope add 10.10.0.0/24 lab'), t.core);
  await handleMessage(t.b.registry, fakeMessage('/scope add 0.0.0.0/0'), t.core);
  await handleMessage(t.b.registry, fakeMessage('/scope list'), t.core);
  const x = t.texts();
  assert.match(x[0]!, /Kapsam boş/);
  assert.match(x[1]!, /eklendi/);
  assert.match(x[2]!, /Geçersiz/);
  assert.match(x[3]!, /10\.10\.0\.0\/24/);
});

test('bot: /add downloads a replied document only for an in-scope target', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const t = bot(w);
  let downloads = 0;
  t.api.getFile = async () => ({ file_id: 'f', file_path: 'documents/f.txt' });
  t.api.downloadFile = async () => { downloads += 1; return bytes('burp export'); };
  const reply = { reply_to_message: { message_id: 9, date: 0, chat: { id: 42, type: 'private' }, document: { file_id: 'f', file_name: 'burp.xml', file_size: 11 } } };
  await handleMessage(t.b.registry, fakeMessage('/add other.org', reply as never), t.core);
  assert.equal(downloads, 0, 'out of scope: not even downloaded');
  await handleMessage(t.b.registry, fakeMessage('/add app.example.com', reply as never), t.core);
  assert.equal(downloads, 1);
  assert.match(t.texts()[0]!, /kapsamda değil/);
  assert.match(t.texts()[1]!, /Kasaya alındı/);
  const id = /<code>(E[0-9a-f]{10})<\/code>/.exec(t.texts()[1]!)![1]!;
  const rows = await auditRows(w.env.DB, id);
  assert.match(rows[0]!.actor, /^A[0-9a-f]{8}$/, 'the log keeps a pseudonym, not the Telegram id');
});

test('bot: /verify reports bytes and chain, and is itself logged', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  const t = bot(w);
  await handleMessage(t.b.registry, fakeMessage(`/verify ${ev.id}`), t.core);
  assert.match(t.texts()[0]!, /✅ aynı/);
  assert.match(t.texts()[0]!, /✅ sağlam/);
  assert.equal((await auditRows(w.env.DB, ev.id)).at(-1)!.action, 'verify');
});

test('custody transfer: two steps, only the named admin recipient can accept, once', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  const t = bot(w);
  await handleMessage(t.b.registry, fakeMessage(`/transfer ${ev.id} 5`), t.core);
  assert.match(t.texts().at(-1)!, /başka bir yetkili admin/);
  await handleMessage(t.b.registry, fakeMessage(`/transfer ${ev.id} 77`), t.core);
  const notice = t.api.sent().find((p) => p.chat_id === 77)!;
  const kb = (notice.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!;
  const accept = kb[0]!.callback_data;

  // the sender (42) presses the recipient's button: refused, custody unchanged
  await handleCallbackQuery(t.b.registry, fakeCallback(accept), t.core);
  assert.equal((await getEvidence(w.env.DB, ev.id))!.custodian, 42);

  const as77 = { from: fakeUser({ id: 77 }) };
  await handleCallbackQuery(t.b.registry, fakeCallback(accept, as77), t.core);
  assert.equal((await getEvidence(w.env.DB, ev.id))!.custodian, 77);
  await handleCallbackQuery(t.b.registry, fakeCallback(accept, as77), t.core);
  const actions = (await auditRows(w.env.DB, ev.id)).map((r) => r.action);
  assert.deepEqual(actions, ['intake', 'transfer-requested', 'transfer-accepted'], 'a second press changes nothing');

  // 42 is no longer custodian and cannot issue links
  await handleMessage(t.b.registry, fakeMessage(`/share ${ev.id}`), t.core);
  assert.match(t.texts().at(-1)!, /yalnızca gözetimci/);
});

test('bot: /share signs a URL that the review route accepts', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const { ev } = await put(w.env, 'example.com');
  const t = bot(w);
  await handleMessage(t.b.registry, fakeMessage(`/share ${ev.id} 999`), t.core);
  const url = /(https:\/\/\S+)/.exec(t.texts()[0]!)![1]!;
  assert.match(t.texts()[0]!, /^60 dakika/, 'minutes are clamped to 60');
  const [, id, exp, sig] = /\/r\/([^/]+)\/(\d+)\/([0-9a-f]+)$/.exec(url)!;
  const res = await review(new Request(url), w.env, {} as ExecutionContext, { id: id!, exp: exp!, sig: sig! });
  assert.equal(res.status, 200);
});

// ---- privacy and retention (rule 4) ----------------------------------------------------------------------

test('forget hides the user evidence at once; cleanup deletes bytes, log and rows', async () => {
  const w = world({ r2: true, scope: ['example.com'] });
  const mine = (await put(w.env, 'example.com', 'mine', 42)).ev;
  const theirs = (await put(w.env, 'example.com', 'theirs', 77)).ev;
  await vault.forget!(w.env.DB, 42);
  assert.equal(await getEvidence(w.env.DB, mine.id), null);
  assert.ok(await getEvidence(w.env.DB, theirs.id));

  const { core } = fakeCore(w.env);
  const out = await vault.cleanup!(core);
  assert.equal((out as { purged: number }).purged, 1);
  assert.equal(w.r2.objects.has(`ev/${mine.id}`), false);
  assert.equal(w.r2.objects.has(`ev/${theirs.id}`), true);
  assert.equal((await auditRows(w.env.DB, mine.id)).length, 0);
});

test('retention: items older than 90 days are purged', async () => {
  const w = world({ scope: ['example.com'] });
  const old = (await store(w.env, { target: 'example.com', name: 'a', bytes: bytes('old'), uploader: 42, actor: 'A', via: 't' },
    Math.floor(Date.now() / 1000) - 91 * 86_400)).ev;
  const fresh = (await put(w.env, 'example.com', 'fresh')).ev;
  const { core } = fakeCore(w.env);
  await vault.cleanup!(core);
  assert.equal(w.db.raw.prepare('SELECT COUNT(*) n FROM dk_evidence WHERE id = ?').get(old.id)!.n, 0);
  assert.ok(await getEvidence(w.env.DB, fresh.id));
});
