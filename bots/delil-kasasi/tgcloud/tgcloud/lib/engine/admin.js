import { kv } from 'sdk';
import { UserError } from './validate.js';

/**
 * Serverless has no environment variables or secrets, so admin ids live in `kv`.
 * Only `tasks/setup.js` writes them, and only the owner of the CLI token can run it.
 */
export const ADMIN_KEY = 'admin:ids';

export function normalizeIds(list) {
  return Array.isArray(list) ? list.filter((n) => Number.isSafeInteger(n) && n > 0) : [];
}

/** No stored list = closed to everyone (fail closed). */
export async function isAdmin(userId) {
  return normalizeIds(await kv.get(ADMIN_KEY)).includes(userId);
}

export async function requireAdmin(userId) {
  if (!(await isAdmin(userId))) throw new UserError('Admins only.');
}
