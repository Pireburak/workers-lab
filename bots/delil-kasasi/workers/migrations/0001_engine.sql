-- workers-engine core schema: users, profiles, events, sessions, rate-limit counters, locks, web sign-in.
-- Tokens and codes are stored only as SHA-256 hashes: a leaked table opens no session.

CREATE TABLE users (
  id          INTEGER PRIMARY KEY,
  chat_id     INTEGER NOT NULL,
  username    TEXT,
  first_name  TEXT,
  language    TEXT,
  blocked     INTEGER NOT NULL DEFAULT 0,  -- 1 after Telegram says the bot was blocked
  created_at  INTEGER NOT NULL,            -- unix seconds, like every Bot API time
  seen_at     INTEGER NOT NULL,
  last_name   TEXT,
  locale      TEXT,                          -- chosen in /settings; NULL = Telegram's language
  tz_offset   INTEGER NOT NULL DEFAULT 0,    -- minutes east of UTC, set with /tz
  banned      INTEGER NOT NULL DEFAULT 0     -- 1 = ignored by the bot (unlike blocked, which is the user's choice)
);

CREATE TABLE profiles (
  user_id      INTEGER PRIMARY KEY,
  display_name TEXT,
  email        TEXT,
  settings     TEXT,            -- JSON
  updated_at   INTEGER NOT NULL
);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  data       TEXT,              -- JSON
  created_at INTEGER NOT NULL
);
CREATE INDEX events_user ON events (user_id, created_at);

-- Per chat+user state for multi-step conversations. D1, not KV: the next message must see the last write.
CREATE TABLE sessions (
  key        TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Fixed-window rate limit counters and one-shot locks, both atomic in one statement.
CREATE TABLE counters (
  key  TEXT NOT NULL,
  win  INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (key, win)
);

CREATE TABLE locks (
  key   TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);

CREATE TABLE web_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('telegram', 'pin')),
  email      TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX web_sessions_user ON web_sessions (user_id);
CREATE INDEX web_sessions_expiry ON web_sessions (expires_at);

-- An outside identity a Telegram user has linked to their account. provider 'access': subject is the email
-- Cloudflare Access proved with a one-time PIN.
CREATE TABLE web_identities (
  provider   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  user_id    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX web_identities_user ON web_identities (user_id);

-- A short code the bot gives a user in their private chat (/link); typing it after a PIN login links the email.
CREATE TABLE link_codes (
  code_hash  TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX link_codes_user ON link_codes (user_id);
