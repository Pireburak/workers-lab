-- Gökhan (WRK-08): honeytoken decoys, WAF telemetry and daily digests.

-- chats that get alerts and the daily digest (deleted by /forget and /unsubscribe)
CREATE TABLE IF NOT EXISTS gokhan_subscriptions (
  chat_id    INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- one row per logged decoy hit. The IP is never stored: ip_hash is sha256(day + ip), cut to 16 hex
-- characters, so the same visitor cannot be followed from one day to the next.
CREATE TABLE IF NOT EXISTS gokhan_hits (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,
  path    TEXT NOT NULL,
  rule    TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  country TEXT NOT NULL,
  ua      TEXT NOT NULL,
  label   TEXT
);
CREATE INDEX IF NOT EXISTS gokhan_hits_ts ON gokhan_hits (ts);

-- honeytokens: only the sha256 of a token is kept. used_at is set once, the first time it is presented.
CREATE TABLE IF NOT EXISTS gokhan_tokens (
  token_hash TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  issued_by  INTEGER,
  created_at INTEGER NOT NULL,
  used_at    INTEGER
);

-- hits per hour, for spike detection (one atomic upsert per hit, never KV)
CREATE TABLE IF NOT EXISTS gokhan_buckets (
  hour INTEGER PRIMARY KEY,
  hits INTEGER NOT NULL
);
