import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { calls, db, kv, reset, sent } from '../../../../workers-engine-tgcloud/testing/register.mjs';

const { bot } = await import('../tgcloud/lib/config.js');
const { audit, evidence, scope } = await import('../tgcloud/schema.js');
const { ADMIN_KEY } = await import('../tgcloud/lib/engine/admin.js');
const { sha256Hex } = await import('../tgcloud/lib/sha256.js');
const { inScope, parseScope, verifyChain } = await import('../tgcloud/lib/vault.js');
const { chainOf } = await import('../tgcloud/lib/store.js');
const { default: cleanup } = await import('../tgcloud/tasks/cleanup.js');

beforeEach(reset);

const SHA = 'a'.repeat(64);
const doc = { file_id: 'FILE1', file_unique_id: 'U1', file_name: 'burp export.xml', file_size: 1200 };
const msg = (text, o = {}) => ({ text, from: { id: 7, first_name: 'Ada' }, chat: { id: 7, type: 'private' }, ...o });
const as = (id, text, o = {}) => msg(text, { from: { id, first_name: 'x' }, chat: { id, type: 'private' }, ...o });
const texts = () => sent().map((p) => String(p.text));
const admins = (...ids) => kv.set(ADMIN_KEY, ids);

async function intake(target = 'app.example.com') {
  await admins(7, 8);
  await bot.message(msg('/scope add example.com'));
  await bot.message(msg(`/add ${target} ${SHA}`, { reply_to_message: { document: doc } }));
  return (await db.select().from(evidence).all())[0];
}

test('sha256: matches Node for ASCII, Turkish and long input', () => {
  for (const s of ['', 'abc', 'Gözetim zinciri ğüşıöç', 'x'.repeat(1000), '😀 emoji']) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s, 'utf8').digest('hex'));
  }
});

test('scope: fail closed, too-wide ranges refused, subdomains and CIDR members in', () => {
  assert.equal(inScope('example.com', []), false);
  assert.equal(parseScope('10.0.0.0/8'), null);
  assert.equal(parseScope('0.0.0.0/0'), null);
  const s = [parseScope('example.com'), parseScope('10.10.0.0/24')];
  assert.equal(inScope('a.example.com', s), true);
  assert.equal(inScope('badexample.com', s), false);
  assert.equal(inScope('10.10.0.9', s), true);
  assert.equal(inScope('10.10.1.9', s), false);
});

test('everyone is refused until /setup lists an admin', async () => {
  await bot.message(msg('/scope add example.com'));
  await bot.message(msg('/list'));
  assert.deepEqual(texts(), ['Admins only.', 'Admins only.']);
  assert.equal(await db.$count(scope), 0);
});

test('/add: empty scope and out-of-scope targets are refused; bad hash is refused', async () => {
  await admins(7);
  await bot.message(msg(`/add example.com ${SHA}`, { reply_to_message: { document: doc } }));
  await bot.message(msg('/scope add example.com'));
  await bot.message(msg(`/add other.org ${SHA}`, { reply_to_message: { document: doc } }));
  await bot.message(msg('/add example.com nothex', { reply_to_message: { document: doc } }));
  const t = texts();
  assert.match(t[0], /Kapsam boş/);
  assert.match(t[2], /kapsam dışında/);
  assert.match(t[3], /Kullanım/);
  assert.equal(await db.$count(evidence), 0);
});

test('/add stores the file reference, hash and a chain that starts on the hash', async () => {
  const ev = await intake();
  assert.equal(ev.fileId, 'FILE1');
  assert.equal(ev.sha256, SHA);
  const rows = await chainOf(ev.id);
  assert.equal(rows[0].action, 'intake');
  assert.equal(rows[0].prevHash, SHA);
  assert.match(rows[0].actor, /^A[0-9a-f]{8}$/);
  assert.deepEqual(verifyChain(rows, SHA), { ok: true });
});

test('/verify: same hash passes, a different one fails, and both are logged', async () => {
  const ev = await intake();
  await bot.message(msg(`/verify ${ev.id} ${SHA}`));
  await bot.message(msg(`/verify ${ev.id} ${'b'.repeat(64)}`));
  assert.match(texts().at(-2), /✅ aynı/);
  assert.match(texts().at(-1), /❌ FARKLI/);
  assert.equal((await chainOf(ev.id)).filter((r) => r.action === 'verify').length, 2);
});

test('chain: an edited row is caught', async () => {
  const ev = await intake();
  await bot.message(msg(`/verify ${ev.id} ${SHA}`));
  const rows = await chainOf(ev.id);
  rows[1].actor = 'mallory';
  assert.deepEqual(verifyChain(rows, SHA), { ok: false, brokenAt: 2 });
});

test('/view: only the custodian, or a reviewer within the grant window, in a private chat', async () => {
  const ev = await intake();
  await bot.message(as(8, `/view ${ev.id}`));
  assert.match(texts().at(-1), /izniniz yok/);
  await bot.message(msg(`/grant ${ev.id} 8 999`));
  assert.match(texts().at(-1), /^60 dakikalık/);
  await bot.message(as(8, `/view ${ev.id}`));
  const doc = calls.find(([m]) => m === 'sendDocument');
  assert.equal(doc[1].document, 'FILE1');
  assert.equal(doc[1].protect_content, true);
  const actions = (await chainOf(ev.id)).map((r) => r.action);
  assert.deepEqual(actions, ['intake', 'view-refused', 'grant-issued', 'view']);
});

test('custody transfer: only the named admin can accept, once', async () => {
  const ev = await intake();
  await bot.message(msg(`/transfer ${ev.id} 99`));
  assert.match(texts().at(-1), /başka bir yetkili admin/);
  await bot.message(msg(`/transfer ${ev.id} 8`));
  const notice = sent().find((p) => p.chat_id === 8);
  const accept = notice.reply_markup.inline_keyboard[0][0].callback_data;

  await bot.callbackQuery({ id: 'q1', data: accept, from: { id: 7 }, message: { chat: { id: 7 } } });
  assert.equal((await db.select().from(evidence).all())[0].custodian, 7);
  await bot.callbackQuery({ id: 'q2', data: accept, from: { id: 8 }, message: { chat: { id: 8 } } });
  assert.equal((await db.select().from(evidence).all())[0].custodian, 8);
  await bot.callbackQuery({ id: 'q3', data: accept, from: { id: 8 }, message: { chat: { id: 8 } } });
  const actions = (await chainOf(ev.id)).map((r) => r.action);
  assert.deepEqual(actions, ['intake', 'transfer-requested', 'transfer-accepted']);

  await bot.message(msg(`/grant ${ev.id} 8`));
  assert.match(texts().at(-1), /yalnızca gözetimci/);
});

test('/forget hides the uploader\'s evidence; cleanup removes it with its log', async () => {
  const ev = await intake();
  await bot.callbackQuery({ id: 'q', data: 'forget:confirm', from: { id: 7 } });
  await bot.message(as(8, `/audit ${ev.id}`));
  assert.match(texts().at(-1), /Böyle bir delil yok/);
  await cleanup();
  assert.equal(await db.$count(evidence), 0);
  assert.equal(await db.$count(audit), 0);
});

test('retention: evidence older than 90 days is removed', async () => {
  const ev = await intake();
  await db.insert(evidence).values({ ...ev, createdAt: ev.createdAt - 91 * 86_400 }).onConflictDoUpdate({
    target: evidence.id, set: { createdAt: ev.createdAt - 91 * 86_400 },
  }).run();
  await cleanup();
  assert.equal(await db.$count(evidence), 0);
});
