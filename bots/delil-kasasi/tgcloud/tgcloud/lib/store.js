import { api, db } from 'sdk';
import { asc, eq, lt } from 'sdk/db';
import { actors, audit, evidence, grants, scope, transfers } from '../schema.js';
import { sha256Hex } from './sha256.js';
import { ID_RE, newId, rowHash } from './vault.js';

export const now = () => Math.floor(Date.now() / 1000);

export const loadScope = () => db.select().from(scope).orderBy(asc(scope.entry)).all();

export async function getEvidence(id) {
  if (!ID_RE.test(String(id ?? ''))) return null;
  const ev = await db.select().from(evidence).where(eq(evidence.id, id)).get();
  return ev && !ev.deletedAt ? ev : null;
}

export async function actorRef(userId) {
  const old = await db.select().from(actors).where(eq(actors.userId, userId)).get();
  if (old) return old.ref;
  const ref = `A${sha256Hex(`dk:actor:${userId}:${Math.random()}:${now()}`).slice(0, 8)}`;
  await db.insert(actors).values({ userId, ref }).run();
  return ref;
}

export const chainOf = (id) => db.select().from(audit).where(eq(audit.evidenceId, id)).orderBy(asc(audit.seq)).all();

/** Appends one row; the "<evidence>:<seq>" primary key makes two racing writers fail rather than fork. */
export async function appendAudit(ev, actor, action, detail = '') {
  const rows = await chainOf(ev.id);
  const last = rows.at(-1);
  const row = { seq: (last?.seq ?? 0) + 1, ts: now(), actor, action, detail: String(detail).slice(0, 200) };
  const prevHash = last?.rowHash ?? ev.sha256;
  await db.insert(audit).values({ id: `${ev.id}:${row.seq}`, evidenceId: ev.id, ...row, prevHash, rowHash: rowHash(prevHash, row) }).run();
}

/** Upsert used as an update: the fake and the real SDK both have it. */
export const setCustodian = (ev, userId) =>
  db.insert(evidence).values({ ...ev, custodian: userId }).onConflictDoUpdate({ target: evidence.id, set: { custodian: userId } }).run();

export const setTransfer = (t, status) =>
  db.insert(transfers).values({ ...t, status }).onConflictDoUpdate({ target: transfers.id, set: { status } }).run();

export async function addEvidence({ target, doc, sha256, userId }) {
  const ev = {
    id: newId('E'), target, name: doc.file_name ?? 'evidence.bin', fileId: doc.file_id, fileUniqueId: doc.file_unique_id ?? '',
    size: doc.file_size ?? 0, sha256, uploader: userId, custodian: userId, createdAt: now(), deletedAt: null,
  };
  await db.insert(evidence).values(ev).run();
  await appendAudit(ev, await actorRef(userId), 'intake', `via=telegram;name=${ev.name};size=${ev.size};target=${target}`);
  return ev;
}

export async function canView(ev, userId) {
  if (ev.custodian === userId) return true;
  const g = await db.select().from(grants).where(eq(grants.id, `${ev.id}:${userId}`)).get();
  return Boolean(g && g.expiresAt > now());
}

export const sendFile = (chatId, ev) =>
  api.sendDocument({ chat_id: chatId, document: ev.fileId, caption: `${ev.id} · sha256 ${ev.sha256}`, protect_content: true });

/** /forget: hides the user's uploads now (cleanup deletes them), drops grants, transfers and the pseudonym. */
export async function forgetUser(userId) {
  const mine = await db.select().from(evidence).where(eq(evidence.uploader, userId)).all();
  for (const ev of mine) {
    await db.insert(evidence).values(ev).onConflictDoUpdate({ target: evidence.id, set: { deletedAt: now() } }).run();
  }
  await db.delete(grants).where(eq(grants.userId, userId)).run();
  await db.delete(transfers).where(eq(transfers.toUser, userId)).run();
  await db.delete(transfers).where(eq(transfers.fromUser, userId)).run();
  await db.delete(actors).where(eq(actors.userId, userId)).run();
}

/** Nightly: items removed by /forget or older than the retention go with their log, grants and transfers. */
export async function purge(retentionSec) {
  const cutoff = now() - retentionSec;
  const gone = (await db.select().from(evidence).limit(1000).all()).filter((e) => e.deletedAt || e.createdAt < cutoff);
  for (const ev of gone.slice(0, 100)) {
    await db.delete(audit).where(eq(audit.evidenceId, ev.id)).run();
    await db.delete(grants).where(eq(grants.evidenceId, ev.id)).run();
    await db.delete(transfers).where(eq(transfers.evidenceId, ev.id)).run();
    await db.delete(evidence).where(eq(evidence.id, ev.id)).run();
  }
  await db.delete(grants).where(lt(grants.expiresAt, now())).run();
  return Math.min(gone.length, 100);
}
