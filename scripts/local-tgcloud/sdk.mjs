import { sql } from './db.mjs';
export { db } from './db.mjs';
export const fetch = globalThis.fetch;
export class BotApiError extends Error {}
export class EndpointError extends Error {}
export let api;

function store(bucket) {
  function read(k) {
    if (bucket === 'cache') sql.prepare("DELETE FROM _local WHERE bucket='cache' AND expires<=?").run(Date.now());
    const row = sql.prepare('SELECT * FROM _local WHERE bucket=? AND k=?').get(bucket, k);
    if (!row || (row.expires !== null && row.expires <= Date.now())) return;
    return row;
  }
  function write(k, v, expires) {
    sql.prepare('INSERT OR REPLACE INTO _local VALUES(?,?,?,?)').run(bucket, k, JSON.stringify(v), expires);
    return true;
  }
  const expiry = (options) => (options?.ttl ? Date.now() + options.ttl * 1000 : null);
  return {
    async get(k) {
      const r = read(k);
      return r ? JSON.parse(r.value) : null;
    },
    async set(k, v, o) {
      return write(k, v, expiry(o));
    },
    async add(k, v, o) {
      return !read(k) && write(k, v, expiry(o));
    },
    async incr(k, delta = 1, o) {
      const r = read(k);
      const v = (r ? JSON.parse(r.value) : 0) + delta;
      write(k, v, r ? r.expires : expiry(o));
      return v;
    },
    async delete(k) {
      return sql.prepare('DELETE FROM _local WHERE bucket=? AND k=?').run(bucket, k).changes > 0;
    },
  };
}
export const kv = store('kv'),
  cache = store('cache');
export const tasks = {
  async enqueue(name, input = {}, options = {}) {
    if (!/^[\w-]+$/.test(name)) throw Error('Invalid task');
    sql
      .prepare("INSERT INTO _local VALUES('task',?,?,?)")
      .run(crypto.randomUUID(), JSON.stringify({ name, input }), Date.now() + (options.delay ?? 0) * 1000);
  },
};
export async function drain(run) {
  const due = sql
    .prepare("SELECT * FROM _local WHERE bucket='task' AND expires<=? ORDER BY expires LIMIT 10")
    .all(Date.now());
  for (const row of due) {
    sql.prepare("DELETE FROM _local WHERE bucket='task' AND k=?").run(row.k);
    const { name, input } = JSON.parse(row.value);
    try {
      await run(name, input);
    } catch (e) {
      console.error('Task failed:', name, '-', e?.message);
    }
  }
}

export function connect(owner, call) {
  api = new Proxy(
    {},
    {
      get: (_, method) => async (params) => {
        if (
          method === 'answerCallbackQuery' ||
          method === 'setMyCommands' ||
          (['sendMessage', 'editMessageText', 'editMessageReplyMarkup', 'deleteMessage'].includes(method) &&
            params.chat_id === owner)
        )
          return call(method, params);
        throw Error('Unsupported Bot API method or destination: ' + String(method));
      },
    },
  );
  return async (update, handlers) => {
    const callback = update.callback_query;
    const msg = callback ? callback.message : update.message;
    if (msg?.chat?.type !== 'private' || msg.chat.id !== owner || (callback ?? msg).from?.id !== owner) return;
    if (callback) await handlers.callback_query(callback);
    else await handlers.message(msg);
  };
}

export function telegram(token, request = globalThis.fetch) {
  return async (method, params = {}) => {
    try {
      const response = await request('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30000),
      });
      const body = await response.json();
      if (body.ok) return body.result;
      const error = new BotApiError(method + ' failed (' + response.status + ')');
      error.parameters = body.parameters;
      throw error;
    } catch (e) {
      if (e instanceof BotApiError) throw e;
      throw new Error('Telegram connection failed');
    }
  };
}
export async function checkWebhook(call) {
  if ((await call('getWebhookInfo')).url !== '') throw Error('Webhook active. Use a separate test bot.');
}
