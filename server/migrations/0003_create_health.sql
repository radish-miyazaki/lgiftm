-- 日時は、1970 年からの秒数（UTC）

-- 1 行だけ
CREATE TABLE health (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- 片付けが最後に動いた日時。同じ日時を R2 にも置き、D1 を過去に戻したことに気づけるようにする
  last_run_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO health (id) VALUES (1);
