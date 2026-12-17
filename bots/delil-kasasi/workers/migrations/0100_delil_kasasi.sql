-- Delil Kasası (WPT-08): scope-gated evidence vault with a hash-chained custody log.

-- authorised targets: domains and CIDRs (fail closed: an empty table refuses every intake)
CREATE TABLE IF NOT EXISTS dk_scope (
  entry      TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,       -- domain | cidr
  label      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- one row per evidence item. Bytes live in R2 (key ev/<id>) or, without a bucket, in `blob`.
-- deleted_at marks an item removed by /forget; the nightly cleanup deletes its bytes and rows.
CREATE TABLE IF NOT EXISTS dk_evidence (
  id         TEXT PRIMARY KEY,
  target     TEXT NOT NULL,
  name       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  storage    TEXT NOT NULL,       -- r2 | d1
  blob       BLOB,
  uploader   INTEGER,             -- Telegram user id, NULL for the signed lab ingest
  custodian  INTEGER,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS dk_evidence_target ON dk_evidence (target, created_at);

-- custody log: append only. Each row hashes the previous one; the first hangs on the evidence SHA-256.
-- actor is a pseudonym (dk_actors), so /forget can unlink a person without breaking the chain.
CREATE TABLE IF NOT EXISTS dk_audit (
  evidence_id TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  ts          INTEGER NOT NULL,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  detail      TEXT NOT NULL,
  prev_hash   TEXT NOT NULL,
  row_hash    TEXT NOT NULL,
  PRIMARY KEY (evidence_id, seq)
);
-- rows can be removed only together with their item (retention, /forget); they can never be changed
CREATE TRIGGER IF NOT EXISTS dk_audit_no_update BEFORE UPDATE ON dk_audit
BEGIN
  SELECT RAISE(ABORT, 'dk_audit is append-only');
END;

CREATE TABLE IF NOT EXISTS dk_actors (
  user_id INTEGER PRIMARY KEY,
  ref     TEXT NOT NULL UNIQUE
);

-- two-step custody transfers: requested by the custodian, accepted or rejected by the recipient
CREATE TABLE IF NOT EXISTS dk_transfers (
  id          TEXT PRIMARY KEY,
  evidence_id TEXT NOT NULL,
  from_user   INTEGER NOT NULL,
  to_user     INTEGER NOT NULL,
  status      TEXT NOT NULL,      -- pending | accepted | rejected | expired
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
