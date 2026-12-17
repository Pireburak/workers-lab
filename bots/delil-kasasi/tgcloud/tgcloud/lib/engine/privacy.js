import { escapeHtml } from './format.js';

export function privacyText(lines = []) {
  return [
    '<b>Privacy</b>',
    ...(lines.length ? lines : ['This bot stores no personal data.']).map((l) => `• ${escapeHtml(l)}`),
    '• A request counter per user id, kept for one minute.',
    '',
    'Send /forget to delete your stored data.',
  ].join('\n');
}

/** Each hook deletes one module's rows for this user. */
export async function forgetUserData(userId, hooks = []) {
  for (const hook of hooks) await hook(userId);
}
