import { table, integer, text } from 'sdk/db';

// Someone sent a hidden "honey" command. user_id and chat_id are personal data: /forget deletes the user's rows,
// and the daily cleanup deletes every row after 14 days.
export const hits = table('honey_hits', {
  id: text('id').primaryKey(),
  userId: integer('user_id').notNull(),
  chatId: integer('chat_id').notNull(),
  command: text('command').notNull(),
  ts: integer('ts').notNull(),
});

// Chats that get trap alerts and the daily digest.
export const subscribers = table('gokhan_subscribers', {
  chatId: integer('chat_id').primaryKey(),
  createdAt: integer('created_at').notNull(),
});
