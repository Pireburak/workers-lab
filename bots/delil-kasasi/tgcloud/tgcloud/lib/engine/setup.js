import { api, kv } from 'sdk';
import { ADMIN_KEY, normalizeIds } from './admin.js';

/**
 * One-time bot setup, run by the owner from `tasks/setup.js`:
 * `npx tgcloud run tasks/setup '{ adminIds: [123], appUrl: "https://app123.tgcloud.ai/" }'`
 */
export async function runSetup(input, commands) {
  const list = Object.entries(commands).map(([command, c]) => ({ command, description: c.description }));
  await api.setMyCommands({
    commands: [...list, { command: 'privacy', description: 'Stored data' }, { command: 'forget', description: 'Delete your data' }],
  });

  const admins = normalizeIds(input.adminIds);
  if (input.adminIds !== undefined) await kv.set(ADMIN_KEY, admins);

  const appUrl = String(input.appUrl ?? '');
  if (appUrl.startsWith('https://')) {
    await api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Open', web_app: { url: appUrl } } });
  }
  console.log('setup done', { commands: list.length, admins: admins.length, menuButton: appUrl.startsWith('https://') });
}
