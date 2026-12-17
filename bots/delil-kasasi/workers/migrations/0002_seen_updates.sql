-- Telegram update ids already handled. Kept in D1, not KV: the free plan allows 100,000 D1 rows
-- written a day against 1,000 KV writes. Swept nightly.
CREATE TABLE IF NOT EXISTS seen_updates (
  update_id INTEGER PRIMARY KEY,
  seen_at   INTEGER NOT NULL
);
