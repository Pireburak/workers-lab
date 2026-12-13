import { db } from 'sdk';
import { lt } from 'sdk/db';
import { hits } from '../schema.js';
import { KEEP_SEC } from '../lib/honey.js';

export default async function () {
  await db.delete(hits).where(lt(hits.ts, Math.floor(Date.now() / 1000) - KEEP_SEC)).run();
}
