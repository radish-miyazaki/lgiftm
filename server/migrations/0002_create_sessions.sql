-- 日時は、1970 年からの秒数（UTC）

CREATE TABLE sessions (
  -- Cookie の値の SHA-256
  hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 期限の切れたセッションの片付け
CREATE INDEX sessions_by_expiration ON sessions (expires_at);
