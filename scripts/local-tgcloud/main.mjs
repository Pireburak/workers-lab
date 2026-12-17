import { readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { parse } from 'jsonc-parser';
import { Cron } from 'croner';
import { open, sql } from './db.mjs';
import { connect, telegram, checkWebhook, tasks, drain } from './sdk.mjs';

export function register() {
  const urls = new Map(
    ['sdk', 'sdk/db'].map((key, i) => [key, new URL(i ? './db.mjs' : './sdk.mjs', import.meta.url).href]),
  );
  registerHooks({
    resolve(key, ctx, next) {
      return urls.has(key) ? { url: urls.get(key), shortCircuit: true } : next(key, ctx);
    },
  });
}

export async function handlers(root) {
  const load = async (name) => (await import(new URL('tgcloud/handlers/' + name + '.js', root))).default;
  return { message: await load('message'), callback_query: await load('callback_query') };
}

/** Runs the bot's own tasks/setup, like `tgcloud run tasks/setup`. Without LOCAL_ADMIN=1 nobody is admin. */
export async function setup(root, owner, localAdmin) {
  const task = await import(new URL('tgcloud/tasks/setup.js', root));
  await task.default({ adminIds: localAdmin === '1' ? [owner] : [] });
}

export async function poll(call, dispatch, offset) {
  const updates = await call('getUpdates', { offset, timeout: 3, allowed_updates: ['message', 'callback_query'] });
  for (const update of updates) {
    try {
      await dispatch(update);
    } catch (e) {
      console.error('Handler failed:', e?.message);
    }
    offset = update.update_id + 1;
  }
  return offset;
}

async function main(slug) {
  if (!/^(_template|[a-z0-9][a-z0-9-]*)$/.test(slug ?? '')) throw Error('Usage: npm run dev:tgcloud -- <slug>');
  const root = new URL('../../bots/' + slug + '/tgcloud/', import.meta.url);
  const read = (file) => readFileSync(new URL(file, root), 'utf8');
  const { BOT_TOKEN, TEST_USER_ID, LOCAL_ADMIN } = parseEnv(read('.dev.vars.local'));
  const owner = Number(TEST_USER_ID);
  if (!Number.isSafeInteger(owner) || owner <= 0 || !/^\d+:[\w-]+$/.test(BOT_TOKEN ?? ''))
    throw Error('Invalid BOT_TOKEN or TEST_USER_ID');
  const call = telegram(BOT_TOKEN);
  await checkWebhook(call);
  const errors = [];
  const config = parse(read('tgcloud.jsonc'), errors, { allowTrailingComma: true });
  if (errors.length) throw Error('Invalid tgcloud.jsonc');
  process.umask(0o077);
  mkdirSync(new URL('.tgcloud/', root), { recursive: true });
  open(new URL('.tgcloud/local-' + BOT_TOKEN.split(':')[0] + '-' + owner + '.sqlite', root));
  sql.exec("DELETE FROM _local WHERE bucket='cache' AND expires<=unixepoch()*1000");
  register();
  const dispatch = connect(owner, call);
  const bot = await handlers(root);
  await setup(root, owner, LOCAL_ADMIN);
  console.log('Admin: ' + (LOCAL_ADMIN === '1' ? 'your test account' : 'nobody (set LOCAL_ADMIN=1 to test admin commands)'));
  for (const { task, cron } of Object.values(config.schedules ?? {})) {
    new Cron(cron, { timezone: 'UTC' }, () => tasks.enqueue(task).catch(() => console.error('Schedule failed')));
  }
  console.log('Local Telegram runner ready. Send /start in your private test chat. Ctrl+C to stop.');
  let offset;
  while (true) {
    offset = await poll(call, (u) => dispatch(u, bot), offset);
    await drain(async (name, input) => {
      const task = await import(new URL('tgcloud/tasks/' + name + '.js', root));
      await task.default(input);
    });
  }
}

// import.meta.main needs Node 24; the lab accepts 22.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv[2]).catch((e) => {
    const known = ['Usage:', 'Webhook active.', 'Invalid BOT_TOKEN', 'Invalid tgcloud', 'Telegram connection failed'];
    console.error(
      known.some((prefix) => e.message?.startsWith(prefix))
        ? e.message
        : 'Runner stopped. Check slug, .dev.vars.local, Telegram connection, bot permissions and module imports.',
    );
    process.exit(1);
  });
