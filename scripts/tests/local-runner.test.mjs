import test from 'node:test';
import assert from 'node:assert/strict';
import { register, handlers, poll, setup } from '../local-tgcloud/main.mjs';
import { open, db, sql } from '../local-tgcloud/db.mjs';
import { connect, checkWebhook, telegram, cache, tasks, drain } from '../local-tgcloud/sdk.mjs';

test('private test chat, commands, callback deletion and admin refusal', async () => {
  open(':memory:');
  register();
  const output = [];
  const dispatch = connect(42, async (_, p) => output.push(p));
  const root = (slug) => new URL('../../bots/' + slug + '/tgcloud/', import.meta.url);
  const template = await handlers(root('_template'));
  const msg = { chat: { type: 'private', id: 42 }, from: { id: 42, first_name: 'Test' }, text: '/ping' };
  const updates = [
    { update_id: 1, message: { ...msg, from: { id: 43 } } },
    { update_id: 2, message: msg },
  ];
  assert.equal(
    await poll(
      async () => updates,
      (u) => dispatch(u, template),
    ),
    3,
  );
  assert.equal(output.length, 1);
  assert.match(output[0].text, /Alive/);
  const { users } = await import(new URL('tgcloud/schema.js', root('_template')));
  assert.equal(await db.$count(users), 1);
  await dispatch({ message: { ...msg, text: '/forget' } }, template);
  await dispatch({ callback_query: { id: 'test', message: msg, from: msg.from, data: 'forget:confirm' } }, template);
  assert.equal(await db.$count(users), 0);
  const watch = await handlers(root('rce-watch'));
  await dispatch({ message: { ...msg, text: '/subscribe' } }, watch);
  assert.match(output.at(-1).text, /Admins only/);
  await dispatch({ message: { ...msg, text: '/cves' } }, watch);
  assert.match(output.at(-1).text, /No advisories/);
  await setup(root('rce-watch'), 42, '1');
  await dispatch({ message: { ...msg, text: '/subscribe' } }, watch);
  assert.doesNotMatch(output.at(-1).text, /Admins only/);
  await setup(root('rce-watch'), 42, undefined);
  await dispatch({ message: { ...msg, text: '/subscribe' } }, watch);
  assert.match(output.at(-1).text, /Admins only/);
  assert.equal(await cache.get('missing'), null);
  assert.equal(await cache.incr('key'), 1);
  assert.equal(await cache.incr('key'), 2);
  await tasks.enqueue('cleanup', { n: 1 });
  const seen = [];
  for (let i = 0; i < 2; i++) await drain((name, input) => seen.push([name, input]));
  assert.deepEqual(seen, [['cleanup', { n: 1 }]]);
  sql.close();
});

test('refuse active webhook, never expose request URL on failure', async () => {
  await assert.rejects(
    checkWebhook(async () => ({ url: 'active' })),
    /Webhook active/,
  );
  const call = telegram('secret', async (url) => {
    throw Error(url);
  });
  await assert.rejects(call('getUpdates'), /^Error: Telegram connection failed$/);
});
