import { api } from 'sdk';
import { escapeHtml } from './format.js';
import { inlineKeyboard } from './keyboard.js';
import { forgetUserData, privacyText } from './privacy.js';
import { rateLimit } from './ratelimit.js';
import { UserError } from './validate.js';

export function parseCommand(text) {
  const s = String(text ?? '').trim();
  if (!s.startsWith('/')) return null;
  const [head, ...rest] = s.split(/\s+/);
  const name = head.slice(1).split('@')[0].toLowerCase();
  return name ? { name, args: rest.join(' ') } : null;
}

/** sendMessage with HTML parse mode: escape every value that did not come from the code. */
export function send(chatId, text, extra = {}) {
  return api.sendMessage({
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  });
}

/**
 * The two update handlers of a bot.
 *
 * - `commands`: `{ name: { description, run(ctx) } }`; `ctx` is `{ message, userId, chatId, args, reply }`.
 * - `callbacks`: `{ 'prefix:': (ctx) => … }`; `ctx` is `{ query, userId, chatId, rest, reply }`.
 * - `onMessage(message)`: runs for every command, e.g. to record the user.
 * - `forgetHooks`: `async (userId) => …`, run when the user confirms /forget.
 *
 * In `handlers/message.js`: `export default bot.message;`
 */
export function createBot({ title = 'bot', commands = {}, callbacks = {}, privacyLines = [], forgetHooks = [], onMessage } = {}) {
  const help = () =>
    [
      `<b>${escapeHtml(title)}</b>`,
      ...Object.entries(commands).map(([name, c]) => `/${name} — ${escapeHtml(c.description)}`),
      '/privacy — stored data',
      '/forget — delete your data',
    ].join('\n');

  async function message(msg) {
    const cmd = parseCommand(msg?.text);
    if (!cmd || !msg.from) return;
    const chatId = msg.chat.id;
    const topic = msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {};
    const reply = (text, extra) => send(chatId, text, { ...topic, ...extra });

    if (!(await rateLimit(`msg:${msg.from.id}`))) return reply('Too many requests. Please wait a minute.');
    if (onMessage) await onMessage(msg);

    if (cmd.name === 'start' || cmd.name === 'help') return reply(help());
    if (cmd.name === 'privacy') return reply(privacyText(privacyLines));
    if (cmd.name === 'forget') {
      return reply('Delete all stored data for your account?', {
        reply_markup: inlineKeyboard([[{ text: 'Confirm delete', data: 'forget:confirm' }]]),
      });
    }

    const command = Object.hasOwn(commands, cmd.name) ? commands[cmd.name] : null;
    if (!command) return msg.chat.type === 'private' ? reply('Unknown command. Send /help.') : undefined;
    try {
      await command.run({ message: msg, userId: msg.from.id, chatId, args: cmd.args, reply });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      await reply(escapeHtml(e.message));
    }
  }

  async function callbackQuery(query) {
    const answer = (extra) => api.answerCallbackQuery({ callback_query_id: query.id, ...extra });
    const data = query.data ?? '';
    const userId = query.from.id;
    const chatId = query.message?.chat.id ?? userId;

    if (!(await rateLimit(`cb:${userId}`))) return answer({ text: 'Too many requests.' });
    if (data === 'forget:confirm') {
      await forgetUserData(userId, forgetHooks);
      return answer({ text: 'Your stored data has been deleted.', show_alert: true });
    }

    await answer();
    const prefix = Object.keys(callbacks).find((p) => data.startsWith(p));
    if (prefix) {
      await callbacks[prefix]({ query, userId, chatId, rest: data.slice(prefix.length), reply: (t, e) => send(chatId, t, e) });
    }
  }

  return { message, callbackQuery };
}
