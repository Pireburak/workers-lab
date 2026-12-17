import { table, integer, text } from 'sdk/db';

// Authorised targets (domains and CIDRs). Empty = every intake is refused.
export const scope = table('dk_scope', {
  entry: text('entry').primaryKey(),
  kind: text('kind').notNull(),
  createdAt: integer('created_at').notNull(),
});

// Evidence lives in Telegram's own storage (file_id). The SHA-256 is the uploader's, computed locally
// before upload, and every reviewer can re-check it with /verify. deletedAt marks an item removed by /forget.
export const evidence = table('dk_evidence', {
  id: text('id').primaryKey(),
  target: text('target').notNull(),
  name: text('name').notNull(),
  fileId: text('file_id').notNull(),
  fileUniqueId: text('file_unique_id').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256').notNull(),
  uploader: integer('uploader').notNull(),
  custodian: integer('custodian').notNull(),
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
});

// Custody log: append only, each row hashes the one before. id = "<evidence>:<seq>".
export const audit = table('dk_audit', {
  id: text('id').primaryKey(),
  evidenceId: text('evidence_id').notNull(),
  seq: integer('seq').notNull(),
  ts: integer('ts').notNull(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  detail: text('detail').notNull(),
  prevHash: text('prev_hash').notNull(),
  rowHash: text('row_hash').notNull(),
});

// Pseudonyms: the log keeps `ref`, /forget deletes the mapping.
export const actors = table('dk_actors', {
  userId: integer('user_id').primaryKey(),
  ref: text('ref').notNull(),
});

export const transfers = table('dk_transfers', {
  id: text('id').primaryKey(),
  evidenceId: text('evidence_id').notNull(),
  fromUser: integer('from_user').notNull(),
  toUser: integer('to_user').notNull(),
  status: text('status').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

// Time-limited reviewer rights: who may /view which item until when. id = "<evidence>:<user>".
export const grants = table('dk_grants', {
  id: text('id').primaryKey(),
  evidenceId: text('evidence_id').notNull(),
  userId: integer('user_id').notNull(),
  expiresAt: integer('expires_at').notNull(),
});
