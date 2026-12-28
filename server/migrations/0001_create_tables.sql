-- 日時はどれも、1970 年からの秒数（UTC）

CREATE TABLE accounts (
  -- GitHub の数値の ID
  id INTEGER PRIMARY KEY,
  is_allowed INTEGER NOT NULL DEFAULT 0 CHECK (is_allowed IN (0, 1))
) STRICT;

CREATE TABLE images (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  -- 二重の発行を防ぐ番号。書き出した GIF ごとに、ブラウザが作る
  request_key TEXT NOT NULL,
  -- 決められた文言の名前
  phrase TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  -- 次の 3 つは、GIF を確かめた後に入れる
  width INTEGER,
  height INTEGER,
  frame_count INTEGER,
  state TEXT NOT NULL CHECK (state IN ('preparing', 'published', 'stopping', 'stopped', 'resuming', 'deleting')),
  -- 今の状態に変わった日時
  state_changed_at INTEGER NOT NULL,
  published_at INTEGER,
  -- R2 に置くのを試した回数
  put_count INTEGER NOT NULL DEFAULT 0,
  -- 今、発行を進めている実行の番号と、始めた日時
  run TEXT,
  run_started_at INTEGER,
  UNIQUE (account_id, request_key)
) STRICT, WITHOUT ROWID;

-- 本人の一覧
CREATE INDEX images_by_account ON images (account_id, published_at DESC, id DESC);
-- 途中で止まった画像の片付け
CREATE INDEX images_by_state ON images (state, state_changed_at);

-- 画像を消しても減らさない
CREATE TABLE usage_daily (
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  -- 日本時間の日付（2026-01-31 の形）
  day TEXT NOT NULL,
  image_count INTEGER NOT NULL,
  PRIMARY KEY (account_id, day)
) STRICT, WITHOUT ROWID;

-- 1 行だけ
CREATE TABLE usage_total (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  image_count INTEGER NOT NULL CHECK (image_count >= 0),
  bytes INTEGER NOT NULL CHECK (bytes >= 0)
) STRICT;
INSERT INTO usage_total (id, image_count, bytes) VALUES (1, 0, 0);

-- 1 行だけ。行がない間は発行できない
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- 1 つのアカウントが 1 日に発行できる枚数
  daily_image_limit INTEGER NOT NULL,
  total_bytes_limit INTEGER NOT NULL,
  -- 運営者が発行を止めているか
  is_stopped INTEGER NOT NULL DEFAULT 0 CHECK (is_stopped IN (0, 1)),
  -- 使いすぎで自動で止めたときの、再開する日時
  stopped_until INTEGER NOT NULL DEFAULT 0
) STRICT;
