import { purge } from '../lib/store.js';
import { RETENTION_SEC } from '../lib/vault.js';

// Nightly: evidence removed by /forget or older than 90 days goes, with its log, grants and transfers.
export default async function () {
  await purge(RETENTION_SEC);
}
