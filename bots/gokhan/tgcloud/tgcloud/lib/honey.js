import { cache, db } from 'sdk';
import { asc, gt } from 'sdk/db';
import { hits, subscribers } from '../schema.js';
import { send } from './engine/bot.js';
import { escapeHtml } from './engine/format.js';

export const DAY = 86_400;
export const KEEP_SEC = 14 * DAY;
export const BATCH = 25;
/** Commands that are in no menu and no /help. Only someone who is poking around sends them. */
export const HONEY = new Set(['admin', 'debug', 'export', 'password', 'secrets', 'backup']);
/** Rows written per user and command in a day: a flood cannot fill the database. */
const ROWS_PER_DAY = 3;
const ALERT_CHATS = 10;

const now = () => Math.floor(Date.now() / 1000);

/**
 * A honey command was sent. The first time per user and command each day, the subscribed chats are told.
 * The caller's normal flow goes on, so the sender sees the same "Unknown command" as for any typo.
 */
export async function trap(msg, name) {
  const from = msg.from;
  const n = await cache.incr(`honey:${from.id}:${name}`, 1, { ttl: DAY });
  if (n <= ROWS_PER_DAY) {
    await db.insert(hits).values({ id: `${now()}:${from.id}:${name}:${n}`, userId: from.id, chatId: msg.chat.id, command: name, ts: now() }).run();
  }
  if (n !== 1) return;
  const chats = await db.select().from(subscribers).orderBy(asc(subscribers.chatId)).limit(ALERT_CHATS).all();
  const text =
    `<b>Tuzak komut</b>: /${escapeHtml(name)}\n` +
    `Gönderen: ${escapeHtml(from.first_name ?? '?')} (<code>${from.id}</code>)\n` +
    `Sohbet: <code>${msg.chat.id}</code>`;
  for (const c of chats) {
    try {
      await send(c.chatId, text);
    } catch (e) {
      console.warn('trap alert failed', e.code); // the bot was removed from that chat
    }
  }
}

export async function lastDay() {
  return db.select().from(hits).where(gt(hits.ts, now() - DAY)).limit(1000).all();
}

/** `[['admin', 3], ...]`, most sent first. */
export function countByCommand(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.command, (m.get(r.command) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

export function digestText(rows) {
  const by = countByCommand(rows);
  const users = new Set(rows.map((r) => r.userId)).size;
  return [
    '<b>Gökhan günlük özet</b>',
    `Tuzak komut: <b>${rows.length}</b>, farklı kullanıcı: <b>${users}</b>`,
    `En çok gönderilen: ${by.length ? by.slice(0, 3).map(([c, n]) => `/${escapeHtml(c)} (${n})`).join(', ') : 'yok'}`,
  ].join('\n');
}

