import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { cache, calls, db, kv, queued, reset, sent } from '../../../../workers-engine-tgcloud/testing/register.mjs';

const { bot } = await import('../tgcloud/lib/config.js');
const { hits, subscribers } = await import('../tgcloud/schema.js');
const { ADMIN_KEY } = await import('../tgcloud/lib/engine/admin.js');
const { imagine, judge, RULES } = await import('../tgcloud/lib/waf.js');
const { default: digest } = await import('../tgcloud/tasks/digest.js');
const { default: cleanup } = await import('../tgcloud/tasks/cleanup.js');

beforeEach(reset);

const msg = (text, o = {}) => ({ text, from: { id: 7, first_name: '<Ada>' }, chat: { id: 7, type: 'private' }, ...o });
const asAdmin = () => kv.set(ADMIN_KEY, [7]);
const texts = () => sent().map((p) => String(p.text));

test('waf: the decoys are allowed, everything else is blocked, and it fails closed', () => {
  const at = (m, p, ua) => judge(imagine(m, p, ua));
  assert.equal(at('GET', '/.env').rule, 'decoy-env');
  assert.equal(at('POST', '/.env').action, 'block');
  assert.equal(at('POST', '/wp-login.php').action, 'allow');
  assert.equal(at('GET', '/nothing').rule, 'default-deny');
  assert.equal(at('GET', '/a/../.env').rule, 'malformed-path');
  assert.deepEqual(at('GET', '/.env', 'sqlmap/1.7').logged, ['scanner-agent']);
  assert.equal(RULES.at(-1).action, 'block');
  assert.equal(imagine('FETCH', '/x'), null);
  assert.equal(imagine('GET', 'x'), null);
  assert.equal(imagine('GET', '/has space'), null);
});

test('/test and /rules answer, and unreadable input is refused', async () => {
  await bot.message(msg('/test GET /.env'));
  await bot.message(msg('/test GET /nope'));
  await bot.message(msg('/test BREW /.env'));
  await bot.message(msg('/rules'));
  const t = texts();
  assert.match(t[0], /allow/);
  assert.match(t[1], /block/);
  assert.match(t[2], /could not be read/);
  for (const r of RULES) assert.ok(t[3].includes(r.id));
});

test('admin commands refuse everyone until /setup lists an admin', async () => {
  await bot.message(msg('/subscribe'));
  await bot.message(msg('/status'));
  assert.deepEqual(texts(), ['Admins only.', 'Admins only.']);
  assert.equal(await db.$count(subscribers), 0);
});

test('a honey command is recorded once per day for the alert, the sender gets the ordinary reply', async () => {
  await asAdmin();
  await bot.message(msg('/subscribe', { chat: { id: 99, type: 'group' } }));
  assert.equal(await db.$count(subscribers), 1);

  const sender = { id: 5, first_name: '<script>' };
  const trap = (text) => bot.message(msg(text, { from: sender, chat: { id: 5, type: 'private' } }));
  await trap('/admin');
  await trap('/admin');
  await trap('/debug');

  const alerts = sent().filter((p) => p.chat_id === 99 && /Tuzak komut/.test(String(p.text)));
  assert.equal(alerts.length, 2, 'one alert per user and command, not per message');
  assert.match(String(alerts[0].text), /&lt;script&gt;/);
  assert.equal(String(alerts[0].text).includes('<script>'), false);
  assert.equal(await db.$count(hits), 3);
  const replies = sent().filter((p) => p.chat_id === 5).map((p) => p.text);
  assert.deepEqual(replies, Array(3).fill('Unknown command. Send /help.'), 'the sender cannot tell a trap from a typo');
});

test('a flood of one honey command writes at most 3 rows a day', async () => {
  for (let i = 0; i < 20; i++) await bot.message(msg('/export', { from: { id: 5, first_name: 'x' } }));
  assert.equal(await db.$count(hits), 3);
});

test('a refused cache write does not break the bot', async () => {
  const real = cache.incr;
  let failed = false;
  cache.incr = async (k, ...rest) => {
    if (k.startsWith('honey:')) { failed = true; throw new Error('cache full'); }
    return real(k, ...rest);
  };
  try {
    await bot.message(msg('/admin'));
  } finally {
    cache.incr = real;
  }
  assert.equal(failed, true);
  assert.equal(texts().at(-1), 'Unknown command. Send /help.');
});

test('a normal command is never a trap', async () => {
  await bot.message(msg('/rules'));
  await bot.message(msg('/typo'));
  assert.equal(await db.$count(hits), 0);
});

test('/status counts the last 24 hours for an admin', async () => {
  await asAdmin();
  await bot.message(msg('/password', { from: { id: 5, first_name: 'x' } }));
  await bot.message(msg('/status'));
  assert.match(texts().at(-1), /1 trap commands from 1 users/);
});

test('/forget deletes the user hits and the chat subscription', async () => {
  await asAdmin();
  await bot.message(msg('/subscribe'));
  await bot.message(msg('/secrets'));
  await bot.message(msg('/secrets', { from: { id: 8, first_name: 'other' } }));
  assert.equal(await db.$count(hits), 2);
  await bot.callbackQuery({ id: 'q', data: 'forget:confirm', from: { id: 7 } });
  assert.equal(await db.$count(hits), 1, 'only the other user is left');
  assert.equal(await db.$count(subscribers), 0);
});

test('digest: sends to subscribed chats, queues itself on a full batch and waits on flood control', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ chatId: i + 1, createdAt: 1 }));
  await db.insert(subscribers).values(rows).run();
  await db.insert(hits).values({ id: 'a', userId: 1, chatId: 1, command: 'admin', ts: Math.floor(Date.now() / 1000) }).run();
  await digest({});
  assert.equal(sent().length, 25);
  assert.match(String(sent()[0].text), /Tuzak komut: <b>1<\/b>/);
  assert.deepEqual(queued, [{ name: 'digest', input: { cursor: 25 }, options: undefined }]);

  reset();
  await db.insert(subscribers).values([{ chatId: 1, createdAt: 1 }]).run();
  await digest({});
  assert.equal(queued.length, 0);
  await digest({ cursor: 999 });
  assert.equal(sent().length, 1, 'nothing after the cursor');
});

test('digest with nobody subscribed sends nothing', async () => {
  await digest({});
  assert.equal(calls.length, 0);
});

test('cleanup removes hits older than 14 days', async () => {
  const t = Math.floor(Date.now() / 1000);
  await db.insert(hits).values([
    { id: 'old', userId: 1, chatId: 1, command: 'admin', ts: t - 15 * 86_400 },
    { id: 'new', userId: 1, chatId: 1, command: 'admin', ts: t },
  ]).run();
  await cleanup();
  assert.equal(await db.$count(hits), 1);
});
