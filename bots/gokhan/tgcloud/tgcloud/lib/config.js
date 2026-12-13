import { db } from 'sdk';
import { eq } from 'sdk/db';
import { hits, subscribers } from '../schema.js';
import { requireAdmin } from './engine/admin.js';
import { createBot, parseCommand } from './engine/bot.js';
import { escapeHtml } from './engine/format.js';
import { UserError } from './engine/validate.js';
import { countByCommand, HONEY, lastDay, trap } from './honey.js';
import { imagine, judge, RULES } from './waf.js';

const now = () => Math.floor(Date.now() / 1000);

const unsubscribe = (chatId) => db.delete(subscribers).where(eq(subscribers.chatId, chatId)).run();
const forgetHits = (userId) => db.delete(hits).where(eq(hits.userId, userId)).run();

export const commands = {
  test: {
    description: 'Try the WAF verdict: /test GET /.env',
    run: async ({ args, reply }) => {
      const [method, path, ...ua] = args.split(/\s+/).filter(Boolean);
      if (!method) return reply('Usage: /test GET /.env [user-agent]');
      const f = path ? imagine(method, path, ua.join(' ')) : null;
      if (!f) throw new UserError('That request could not be read. Give a method and a path that starts with /. (Fail closed: refused.)');
      const v = judge(f);
      const extra = v.logged.length ? `\nAlso tagged: ${escapeHtml(v.logged.join(', '))}` : '';
      await reply(`<code>${escapeHtml(f.method)} ${escapeHtml(f.path)}</code> → <b>${v.action}</b> (rule: <code>${v.rule}</code>)${extra}`);
    },
  },
  rules: {
    description: 'List the WAF rules',
    run: ({ reply }) =>
      reply(['<b>WAF rules</b> (top to bottom, the first match wins)',
        ...RULES.map((r, i) => `${i + 1}. <code>${r.id}</code> — ${r.action}: ${escapeHtml(r.description)}`)].join('\n')),
  },
  status: {
    description: 'Trap commands of the last 24 hours (admin)',
    run: async ({ userId, reply }) => {
      await requireAdmin(userId);
      const rows = await lastDay();
      const by = countByCommand(rows);
      await reply(`<b>Last 24 hours</b>: ${rows.length} trap commands from ${new Set(rows.map((r) => r.userId)).size} users\n` +
        (by.length ? by.slice(0, 5).map(([c, n]) => `/${escapeHtml(c)}: ${n}`).join('\n') : 'Nothing yet.'));
    },
  },
  subscribe: {
    description: 'Send trap alerts and the daily digest here (admin)',
    run: async ({ userId, chatId, reply }) => {
      await requireAdmin(userId);
      await db.insert(subscribers).values({ chatId, createdAt: now() }).onConflictDoUpdate({ target: subscribers.chatId, set: { createdAt: now() } }).run();
      await reply('This chat now gets trap alerts and the daily digest.');
    },
  },
  unsubscribe: {
    description: 'Stop alerts in this chat (admin)',
    run: async ({ userId, chatId, reply }) => {
      await requireAdmin(userId);
      await unsubscribe(chatId);
      await reply('This chat no longer gets alerts.');
    },
  },
};

export const bot = createBot({
  title: 'Gökhan',
  commands,
  privacyLines: [
    'Subscribed chat ids.',
    'When you send a hidden trap command (a command that is in no menu): your Telegram user id, the chat id, the command and the time, at most 3 rows a day per command, deleted after 14 days.',
  ],
  forgetHooks: [unsubscribe, forgetHits],
  onMessage: async (msg) => {
    const cmd = parseCommand(msg.text);
    if (!cmd || !HONEY.has(cmd.name)) return;
    try {
      await trap(msg, cmd.name);
    } catch (e) {
      console.warn('trap failed', e?.message); // the sender still gets the ordinary "Unknown command" reply
    }
  },
});
