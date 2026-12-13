import { db, tasks } from 'sdk';
import { asc, gt } from 'sdk/db';
import { subscribers } from '../schema.js';
import { send } from '../lib/engine/bot.js';
import { BATCH, digestText, lastDay } from '../lib/honey.js';

/**
 * Cron: one batch of subscribed chats per run, then the task queues itself for the next (a run may queue 10 tasks,
 * and the platform never retries one). The text is built again each run, so it is never stored in a task.
 */
export default async function (input = {}) {
  const cursor = typeof input.cursor === 'number' ? input.cursor : undefined;
  let query = db.select().from(subscribers);
  if (cursor !== undefined) query = query.where(gt(subscribers.chatId, cursor));
  const chats = await query.orderBy(asc(subscribers.chatId)).limit(BATCH).all();
  if (!chats.length) return;
  const text = digestText(await lastDay());

  let done = cursor;
  for (const chat of chats) {
    try {
      await send(chat.chatId, text);
    } catch (e) {
      const wait = e.parameters?.retry_after;
      if (wait) return tasks.enqueue('digest', { ...(done === undefined ? {} : { cursor: done }) }, { delay: wait });
      console.warn('digest failed', e.code);
    }
    done = chat.chatId;
  }
  if (chats.length === BATCH) await tasks.enqueue('digest', { cursor: done });
}
