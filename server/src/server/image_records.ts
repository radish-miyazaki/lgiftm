// 画像の行を、D1 で読み書きする。日時はどれも、1970 年からの秒数（UTC）。
// 後の migration で列が増えても動くように、表を 2 つ以上使う文では、列に表の名前を付ける。
import { type Result, Result$Error, Result$Ok } from "../gleam.mjs";
import {
  refuse,
  refuse_run,
  type Reservation$,
  type ReservationError$,
  ReservationError$NotConfigured,
  resume,
  type RunError$,
} from "./publication.mjs";

type Value = string | number;
type Row = Record<string, unknown>;
type Statement = { bind(...values: Value[]): Statement };
// D1Database のうち、使うものだけ
export type Database = {
  prepare(sql: string): Statement;
  // 1 つの取引として実行し、失敗したら全部を取り消す
  batch(statements: Statement[]): Promise<{ results: Row[] }[]>;
};

// 1 回の発行で、R2 に置く回数
const PUTS_PER_RUN = 2;
// 1 つの番号で、R2 に置くのを試せる回数
const MAX_PUTS = 6;
// これより前に始まった実行は、途中で止まったとみなす
const RUN_SECONDS = 5 * 60;
// 削除と同時に進んでいた書き込みは、後から成立することがあるので、行はすぐには消さない
const DELETE_WAIT_SECONDS = 60 * 60;

// 日時を、日本時間の日付にする
const toDay = (parameter: string) => `date(${parameter}, 'unixepoch', '+9 hours')`;

async function run(database: Database, sql: string, ...values: Value[]): Promise<Row[]> {
  const [result] = await database.batch([database.prepare(sql).bind(...values)]);
  return result?.results ?? [];
}

export type Request = { id: string; accountId: number; requestKey: string; phrase: string; bytes: number; now: number };

// 画像の行を作り、枚数と容量を足す。同じ番号の行があれば、何も足さずに、その行を使う。
// 行を作れたかを id で見分けるので、やり直すときも、id は呼ぶたびに新しく作る
export async function reserve(
  database: Database,
  { id, accountId, requestKey, phrase, bytes, now }: Request,
): Promise<Result<Reservation$, ReservationError$>> {
  const [, , , images, statuses] = await database.batch([
    database
      .prepare(
        `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
         SELECT ?1, accounts.id, ?3, ?4, ?5, 'preparing', ?6
         FROM accounts, settings, usage_total
         WHERE accounts.id = ?2 AND accounts.is_allowed = 1
           AND settings.is_stopped = 0 AND settings.stopped_until <= ?6
           AND usage_total.bytes + ?5 <= settings.total_bytes_limit
           AND settings.daily_image_limit > coalesce(
             (SELECT usage_daily.image_count FROM usage_daily
              WHERE usage_daily.account_id = ?2 AND usage_daily.day = ${toDay("?6")}), 0)
         ON CONFLICT (account_id, request_key) DO NOTHING`,
      )
      .bind(id, accountId, requestKey, phrase, bytes, now),
    database
      .prepare(
        `INSERT INTO usage_daily (account_id, day, image_count)
         SELECT account_id, ${toDay("?2")}, 1 FROM images WHERE id = ?1
         ON CONFLICT DO UPDATE SET image_count = image_count + 1`,
      )
      .bind(id, now),
    database
      .prepare(
        `UPDATE usage_total SET image_count = image_count + 1, bytes = bytes + ?2
         WHERE EXISTS (SELECT 1 FROM images WHERE id = ?1)`,
      )
      .bind(id, bytes),
    database
      .prepare("SELECT id, state, bytes FROM images WHERE account_id = ?1 AND request_key = ?2")
      .bind(accountId, requestKey),
    database
      .prepare(
        `SELECT settings.is_stopped = 1 OR settings.stopped_until > ?2 AS is_stopped,
           coalesce((SELECT accounts.is_allowed FROM accounts WHERE accounts.id = ?1), 0) AS is_allowed,
           settings.daily_image_limit <= coalesce(
             (SELECT usage_daily.image_count FROM usage_daily
              WHERE usage_daily.account_id = ?1 AND usage_daily.day = ${toDay("?2")}), 0
           ) AS is_daily_limit
         FROM settings`,
      )
      .bind(accountId, now),
  ]);
  const status = statuses?.results[0];
  if (!status) return Result$Error(ReservationError$NotConfigured());
  const isAllowed = status["is_allowed"] === 1;
  const isStopped = status["is_stopped"] === 1;
  const image = images?.results[0];
  if (image) return resume(String(image["id"]), String(image["state"]), image["bytes"] === bytes, isAllowed, isStopped);
  return Result$Error(refuse(isAllowed, isStopped, status["is_daily_limit"] === 1));
}

// 発行の 1 回の実行を始める。R2 に置く前に回数を足し、同じ番号の実行が 2 つ同時に進まないようにする
export async function startRun(
  database: Database,
  { id, runId, now }: { id: string; runId: string; now: number },
): Promise<Result<undefined, RunError$>> {
  const [started, , images] = await database.batch([
    database
      .prepare(
        `UPDATE images SET run = ?2, run_started_at = ?3, put_count = put_count + ${PUTS_PER_RUN}
         WHERE id = ?1 AND state = 'preparing' AND put_count + ${PUTS_PER_RUN} <= ${MAX_PUTS}
           AND (run IS NULL OR run_started_at <= ?3 - ${RUN_SECONDS})
         RETURNING id`,
      )
      .bind(id, runId, now),
    // 上で始められず、止まったとみなした実行が残っていれば、回数を使い切っている。
    // そう返した後で、遅れた実行が公開にしないようにする
    database
      .prepare(
        `UPDATE images SET run = NULL
         WHERE id = ?1 AND state = 'preparing' AND run_started_at <= ?2 - ${RUN_SECONDS}`,
      )
      .bind(id, now),
    database.prepare("SELECT state, run FROM images WHERE id = ?1").bind(id),
  ]);
  if (started?.results.length) return Result$Ok(undefined);
  const image = images?.results[0];
  return Result$Error(refuse_run(image?.["state"] === "preparing", image?.["run"] !== null));
}

// 途中で失敗した実行を終え、同じ番号で送り直せるようにする
export async function endRun(database: Database, { id, runId }: { id: string; runId: string }): Promise<void> {
  await run(database, "UPDATE images SET run = NULL WHERE id = ?1 AND run = ?2", id, runId);
}

type Published = { id: string; runId: string; width: number; height: number; frameCount: number; now: number };

// 公開中にできたか、すでに公開中なら true を返す。
// 許可が外れたか、発行が止まったか、削除か別の実行が始まっていたら、公開にしない。
// 別の実行が同じ画像を公開することがあるので、false でも、公開用の bucket の画像を消してはいけない
export async function publish(
  database: Database,
  { id, runId, width, height, frameCount, now }: Published,
): Promise<boolean> {
  const [, published] = await database.batch([
    database
      .prepare(
        `UPDATE images
         SET state = 'published', state_changed_at = ?6, published_at = ?6,
           width = ?3, height = ?4, frame_count = ?5, run = NULL
         WHERE id = ?1 AND run = ?2 AND state = 'preparing'
           AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id = images.account_id AND accounts.is_allowed = 1)
           AND EXISTS (SELECT 1 FROM settings WHERE settings.is_stopped = 0 AND settings.stopped_until <= ?6)`,
      )
      .bind(id, runId, width, height, frameCount, now),
    database.prepare("SELECT id FROM images WHERE id = ?1 AND state = 'published'").bind(id),
  ]);
  return (published?.results.length ?? 0) > 0;
}

// 確かめて断った画像を、片付ける状態にする
export async function reject(
  database: Database,
  { id, runId, now }: { id: string; runId: string; now: number },
): Promise<void> {
  await run(
    database,
    `UPDATE images SET state = 'deleting', state_changed_at = ?3
     WHERE id = ?1 AND run = ?2 AND state = 'preparing'`,
    id,
    runId,
    now,
  );
}

// 本人の画像を、削除する状態にする。本人の画像がなければ false を返す。
// 応答が届かずに送り直されたときも、R2 から消し直せるように true を返す
export async function startDeleting(
  database: Database,
  { id, accountId, now }: { id: string; accountId: number; now: number },
): Promise<boolean> {
  const rows = await run(
    database,
    `UPDATE images
     SET state_changed_at = CASE state WHEN 'deleting' THEN state_changed_at ELSE ?3 END, state = 'deleting'
     WHERE id = ?1 AND account_id = ?2
     RETURNING id`,
    id,
    accountId,
    now,
  );
  return rows.length > 0;
}

// 削除を始めてから時間のたった行を消し、合計から引く。消せたら true を返す。R2 から消した後に呼ぶ
export async function finishDeleting(database: Database, { id, now }: { id: string; now: number }): Promise<boolean> {
  const target = `FROM images WHERE id = ?1 AND state = 'deleting' AND state_changed_at <= ?2 - ${DELETE_WAIT_SECONDS}`;
  const [, deleted] = await database.batch([
    // 合計がずれていても行を消せるように、0 より小さくしない
    database
      .prepare(
        `UPDATE usage_total
         SET image_count = max(image_count - 1, 0), bytes = max(bytes - (SELECT bytes ${target}), 0)
         WHERE EXISTS (SELECT 1 ${target})`,
      )
      .bind(id, now),
    database.prepare(`DELETE ${target} RETURNING id`).bind(id, now),
  ]);
  return (deleted?.results.length ?? 0) > 0;
}
