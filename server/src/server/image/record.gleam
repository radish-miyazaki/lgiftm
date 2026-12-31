//// 画像の行を、D1 で読み書きする。日時はどれも、1970 年からの秒数（UTC）。
//// 後の migration で列が増えても動くように、表を 2 つ以上使う文では、列に表の名前を付ける

import core/image_id.{type ImageId}
import core/limit
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{type Option}
import gleam/result
import server/image/publication.{
  type CompletionError, type Reservation, type ReservationError, type RunError,
  CompletionFailed, Deleted, NotConfigured, ReservationFailed, RunFailed,
}
import server/image/state.{type State}
import server/platform/d1.{
  type BatchError, type Database, type Statement, type Value, Integer, Statement,
  Text, UnexpectedRows,
}
import server/platform/promise.{type Promise}

// 1 回の発行で、R2 に置く回数
const puts_per_run = 2

// 1 つの番号で、R2 に置くのを試せる回数
const max_puts = 6

// 画面が待つのをやめて接続が切れた後に、発行の要求が続く最大の秒数
const request_extra_seconds = 30

// 発行の要求が終わった後に、そこから呼ばれた実行がさらに続く最大の秒数
const callee_extra_seconds = 30

// 1 時間。削除と同時に進んでいた書き込みは、後から成立することがあるので、行はすぐには消さない
const delete_wait_seconds = 3600

// 1 時間。これより前から準備中の画像は、発行をやめたとみなす
const abandon_seconds = 3600

pub type Request {
  /// request_key は、二重の発行を防ぐ番号。bytes は 0 より大きい
  Request(account_id: Int, request_key: String, phrase: String, bytes: Int)
}

/// 画像の行を作り、枚数と容量を足す。同じ番号の行があれば、何も足さずに、その行を使う。
/// 行を作れたかを id で見分けるので、やり直すときも、id は呼ぶたびに新しく作る
pub fn reserve(
  database: Database,
  id: ImageId,
  request: Request,
  now now: Int,
) -> Promise(Result(Reservation, ReservationError)) {
  let Request(account_id:, request_key:, phrase:, bytes:) = request
  let statements = [
    Statement(
      "INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
       SELECT ?1, accounts.id, ?3, ?4, ?5, 'preparing', ?6
       FROM accounts, settings, usage_total
       WHERE accounts.id = ?2 AND accounts.is_allowed = 1
         AND settings.is_stopped = 0 AND settings.stopped_until <= ?6
         AND usage_total.bytes + ?5 <= settings.total_bytes_limit
         AND settings.daily_image_limit > "
        <> daily_count(account_id: "?2", now: "?6")
        <> " ON CONFLICT (account_id, request_key) DO NOTHING",
      [
        id_value(id),
        Integer(account_id),
        Text(request_key),
        Text(phrase),
        Integer(bytes),
        Integer(now),
      ],
    ),
    Statement("INSERT INTO usage_daily (account_id, day, image_count)
       SELECT account_id, " <> day("?2") <> ", 1 FROM images WHERE id = ?1
       ON CONFLICT DO UPDATE SET image_count = image_count + 1", [
      id_value(id),
      Integer(now),
    ]),
    Statement(
      "UPDATE usage_total SET image_count = image_count + 1, bytes = bytes + ?2
       WHERE EXISTS (SELECT 1 FROM images WHERE id = ?1)",
      [id_value(id), Integer(bytes)],
    ),
    Statement(
      "SELECT id, state, phrase, bytes FROM images WHERE account_id = ?1 AND request_key = ?2",
      [Integer(account_id), Text(request_key)],
    ),
    Statement(
      "SELECT settings.is_stopped = 1 OR settings.stopped_until > ?2 AS is_stopped,
         coalesce((SELECT accounts.is_allowed FROM accounts WHERE accounts.id = ?1), 0) AS is_allowed,
         settings.daily_image_limit <= "
        <> daily_count(account_id: "?1", now: "?2")
        <> " AS is_daily_limit
       FROM settings",
      [Integer(account_id), Integer(now)],
    ),
  ]
  let decoder = {
    use images <- decode.field(3, decode.list(reserved_decoder()))
    use statuses <- decode.field(4, decode.list(status_decoder()))
    decode.success(#(images, statuses))
  }
  use reserved <- promise.map(d1.batch(database, statements, decoder))
  use #(images, statuses) <- result.try(
    reserved |> result.map_error(ReservationFailed),
  )
  case statuses, images {
    [], _ -> Error(NotConfigured)
    [Status(is_allowed:, is_stopped:, is_daily_limit: _), ..], [image, ..] -> {
      use id <- result.try(
        image_id.parse(image.id)
        |> result.replace_error(ReservationFailed(UnexpectedRows)),
      )
      publication.resume(
        id:,
        state: image.state,
        is_same_image: image.phrase == phrase && image.bytes == bytes,
        is_allowed:,
        is_stopped:,
      )
    }
    [Status(is_allowed:, is_stopped:, is_daily_limit:), ..], [] ->
      Error(publication.refuse(is_allowed:, is_stopped:, is_daily_limit:))
  }
}

type Reserved {
  Reserved(id: String, state: State, phrase: String, bytes: Int)
}

fn reserved_decoder() -> Decoder(Reserved) {
  use id <- decode.field("id", decode.string)
  use state <- decode.field("state", state.decoder())
  use phrase <- decode.field("phrase", decode.string)
  use bytes <- decode.field("bytes", decode.int)
  decode.success(Reserved(id:, state:, phrase:, bytes:))
}

type Status {
  Status(is_allowed: Bool, is_stopped: Bool, is_daily_limit: Bool)
}

fn status_decoder() -> Decoder(Status) {
  use is_allowed <- decode.field("is_allowed", d1.flag_decoder())
  use is_stopped <- decode.field("is_stopped", d1.flag_decoder())
  use is_daily_limit <- decode.field("is_daily_limit", d1.flag_decoder())
  decode.success(Status(is_allowed:, is_stopped:, is_daily_limit:))
}

/// 発行の 1 回の実行を始める。R2 に置く前に回数を足し、同じ番号の実行が 2 つ同時に進まないようにする。
/// run_id は、実行ごとに変わる値
pub fn start_run(
  database: Database,
  id: ImageId,
  run_id run_id: String,
  now now: Int,
) -> Promise(Result(Nil, RunError)) {
  let next_count = "put_count + " <> int.to_string(puts_per_run)
  let statements = [
    Statement(
      "UPDATE images SET run = ?2, run_started_at = ?3, put_count = "
        <> next_count
        <> " WHERE id = ?1 AND state = 'preparing' AND "
        <> next_count
        <> " <= "
        <> int.to_string(max_puts)
        <> " AND (run IS NULL OR "
        <> is_stalled(now: "?3")
        <> ") RETURNING id",
      [id_value(id), Text(run_id), Integer(now)],
    ),
    // 上で始められず、止まったとみなした実行が残っていれば、回数を使い切っている。
    // そう返した後で、遅れた実行が公開にしないようにする
    Statement(
      "UPDATE images SET run = NULL WHERE id = ?1 AND state = 'preparing' AND run IS NOT NULL AND "
        <> is_stalled(now: "?2"),
      [id_value(id), Integer(now)],
    ),
    Statement("SELECT state, run FROM images WHERE id = ?1", [id_value(id)]),
  ]
  let decoder = {
    use started <- decode.field(0, has_rows())
    use images <- decode.field(2, decode.list(running_decoder()))
    decode.success(#(started, images))
  }
  use run <- promise.map(d1.batch(database, statements, decoder))
  case run {
    Ok(#(True, _)) -> Ok(Nil)
    Ok(#(False, [Running(state:, run:), ..])) ->
      Error(publication.refuse_run(state:, is_running: option.is_some(run)))
    Ok(#(False, [])) -> Error(publication.NotPreparing)
    Error(error) -> Error(RunFailed(error:))
  }
}

type Running {
  Running(state: State, run: Option(String))
}

fn running_decoder() -> Decoder(Running) {
  use state <- decode.field("state", state.decoder())
  use run <- decode.field("run", decode.optional(decode.string))
  decode.success(Running(state:, run:))
}

/// 途中で失敗した実行を終え、同じ番号で送り直せるようにする
pub fn end_run(
  database: Database,
  id: ImageId,
  run_id run_id: String,
) -> Promise(Result(Nil, BatchError)) {
  let statement =
    Statement("UPDATE images SET run = NULL WHERE id = ?1 AND run = ?2", [
      id_value(id),
      Text(run_id),
    ])
  d1.batch(database, [statement], decode.success(Nil))
}

/// 画像の ID を受け取れなかった実行を終える。申し込みの番号で、画像を探す
pub fn end_run_of(
  database: Database,
  request: Request,
  run_id run_id: String,
) -> Promise(Result(Nil, BatchError)) {
  let statement =
    Statement(
      "UPDATE images SET run = NULL WHERE account_id = ?1 AND request_key = ?2 AND run = ?3",
      [Integer(request.account_id), Text(request.request_key), Text(run_id)],
    )
  d1.batch(database, [statement], decode.success(Nil))
}

/// 公開中にする。許可が外れたか、発行が止まったか、削除か別の実行が始まっていたら、公開にしない。
/// 別の実行が同じ画像を公開することがあるので、失敗しても、公開用の bucket の画像を消してはいけない
pub fn publish(
  database: Database,
  id: ImageId,
  run_id run_id: String,
  width width: Int,
  height height: Int,
  frame_count frame_count: Int,
  now now: Int,
) -> Promise(Result(Nil, CompletionError)) {
  let statements = [
    Statement(
      "UPDATE images
       SET state = 'published', state_changed_at = ?6, published_at = ?6,
         width = ?3, height = ?4, frame_count = ?5, run = NULL
       WHERE id = ?1 AND run = ?2 AND state = 'preparing'
         AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id = images.account_id AND accounts.is_allowed = 1)
         AND EXISTS (SELECT 1 FROM settings WHERE settings.is_stopped = 0 AND settings.stopped_until <= ?6)",
      [
        id_value(id),
        Text(run_id),
        Integer(width),
        Integer(height),
        Integer(frame_count),
        Integer(now),
      ],
    ),
    attempt_statement(id, run_id),
  ]
  let decoder = decode.at([1], decode.list(attempt_decoder()))
  use attempts <- promise.map(d1.batch(database, statements, decoder))
  case attempts {
    Ok([Attempt(state:, is_current:, is_allowed:), ..]) ->
      publication.complete(state:, is_current:, is_allowed:)
    Ok([]) -> Error(Deleted)
    Error(error) -> Error(CompletionFailed(error:))
  }
}

/// この実行を続けてよいかを確かめる。公開用の bucket に写す前と、断った画像を検査前の bucket から消す前に呼ぶ
pub fn check_run(
  database: Database,
  id: ImageId,
  run_id run_id: String,
) -> Promise(Result(Nil, CompletionError)) {
  let decoder = decode.at([0], decode.list(attempt_decoder()))
  use attempts <- promise.map(d1.batch(
    database,
    [attempt_statement(id, run_id)],
    decoder,
  ))
  case attempts {
    Ok([Attempt(state:, is_current:, is_allowed: _), ..]) ->
      publication.check_run(state:, is_current:)
    Ok([]) -> Error(Deleted)
    Error(error) -> Error(CompletionFailed(error:))
  }
}

type Attempt {
  Attempt(state: State, is_current: Bool, is_allowed: Bool)
}

fn attempt_statement(id: ImageId, run_id: String) -> Statement {
  Statement(
    "SELECT images.state, images.run IS ?2 AS is_current, accounts.is_allowed
       FROM images JOIN accounts ON accounts.id = images.account_id
       WHERE images.id = ?1",
    [id_value(id), Text(run_id)],
  )
}

fn attempt_decoder() -> Decoder(Attempt) {
  use state <- decode.field("state", state.decoder())
  use is_current <- decode.field("is_current", d1.flag_decoder())
  use is_allowed <- decode.field("is_allowed", d1.flag_decoder())
  decode.success(Attempt(state:, is_current:, is_allowed:))
}

/// 確かめて断った画像を、片付ける状態にする
pub fn reject(
  database: Database,
  id: ImageId,
  run_id run_id: String,
  now now: Int,
) -> Promise(Result(Nil, BatchError)) {
  let statement =
    Statement(
      "UPDATE images SET state = 'deleting', state_changed_at = ?3
       WHERE id = ?1 AND run = ?2 AND state = 'preparing'",
      [id_value(id), Text(run_id), Integer(now)],
    )
  d1.batch(database, [statement], decode.success(Nil))
}

/// 本人の画像を、削除する状態にする。本人の画像がなければ False を返す。
/// 応答が届かずに送り直されたときも、R2 から消し直せるように True を返すが、行は書き直さない
pub fn start_deleting(
  database: Database,
  id: ImageId,
  account_id: Int,
  now now: Int,
) -> Promise(Result(Bool, BatchError)) {
  let statements = [
    Statement(
      "UPDATE images SET state = 'deleting', state_changed_at = ?3
       WHERE id = ?1 AND account_id = ?2 AND state <> 'deleting'",
      [id_value(id), Integer(account_id), Integer(now)],
    ),
    Statement("SELECT id FROM images WHERE id = ?1 AND account_id = ?2", [
      id_value(id),
      Integer(account_id),
    ]),
  ]
  d1.batch(database, statements, decode.at([1], has_rows()))
}

/// 準備中のまま時間のたった画像を、古い順に limit 枚まで削除する状態にし、その ID を返す。
/// 形の違う ID は、Error に入れて返す。
/// D1 が過去に戻され、片付けの日時が last_run より古くなっていれば、何も変えない。
/// 準備中になった日時は送り直しても変わらないので、最後の実行を始めた日時も見る
pub fn abandon(
  database: Database,
  limit limit: Int,
  last_run last_run: Int,
  now now: Int,
) -> Promise(Result(List(Result(ImageId, String)), BatchError)) {
  let abandoned_before = "?1 - " <> int.to_string(abandon_seconds)
  let statement =
    Statement("UPDATE images SET state = 'deleting', state_changed_at = ?1
       WHERE " <> is_cleanable(last_run: "?3") <> " AND id IN (
         SELECT id FROM images
         WHERE state = 'preparing' AND state_changed_at <= " <> abandoned_before <> "
           AND (run_started_at IS NULL OR run_started_at <= " <> abandoned_before <> ")
         ORDER BY state_changed_at LIMIT ?2
       ) RETURNING id", [Integer(now), Integer(limit), Integer(last_run)])
  read_ids(database, statement)
}

/// 削除を始めてから時間のたった画像の ID を、古い順に limit 枚まで返す。形の違う ID は、Error に入れて返す
pub fn find_deleting(
  database: Database,
  limit limit: Int,
  now now: Int,
) -> Promise(Result(List(Result(ImageId, String)), BatchError)) {
  let statement =
    Statement("SELECT id FROM images WHERE " <> is_delete_due(now: "?1") <> "
       ORDER BY state_changed_at LIMIT ?2", [Integer(now), Integer(limit)])
  read_ids(database, statement)
}

/// ids のうち、行がまだ削除中で、削除を始めてから時間のたったものだけを、ids の順に返す。
/// 片付けの日時が last_run より古くなっていれば、1 つも返さない
pub fn confirm_deleting(
  database: Database,
  ids: List(ImageId),
  last_run last_run: Int,
  now now: Int,
) -> Promise(Result(List(ImageId), BatchError)) {
  let statement =
    Statement(
      "SELECT id "
        <> among_ids(now: "?2")
        <> " AND "
        <> is_cleanable(last_run: "?3"),
      [ids_value(ids), Integer(now), Integer(last_run)],
    )
  let decoder = decode.at([0], decode.list(decode.at(["id"], decode.string)))
  use found <- promise.map(d1.batch(database, [statement], decoder))
  use found <- result.map(found)
  use id <- list.filter(ids)
  list.contains(found, image_id.to_string(id))
}

/// ids の行のうち、削除を始めてから時間のたったものを消し、合計から引く。消した行の数を返す。
/// 全部の bucket から消し終えた画像だけを渡す
pub fn finish_deleting(
  database: Database,
  ids: List(ImageId),
  now now: Int,
) -> Promise(Result(Int, BatchError)) {
  let target = among_ids(now: "?2")
  let values = [ids_value(ids), Integer(now)]
  let statements = [
    // 合計がずれていても行を消せるように、0 より小さくしない
    Statement(
      "UPDATE usage_total SET image_count = max(image_count - (SELECT count(*) "
        <> target
        <> "), 0), bytes = max(bytes - (SELECT sum(bytes) "
        <> target
        <> "), 0) WHERE EXISTS (SELECT 1 "
        <> target
        <> ")",
      values,
    ),
    Statement("DELETE " <> target <> " RETURNING id", values),
  ]
  let count = decode.list(decode.success(Nil)) |> decode.map(list.length)
  d1.batch(database, statements, decode.at([1], count))
}

fn id_value(id: ImageId) -> Value {
  Text(image_id.to_string(id))
}

// 1 つの文に渡せる値の数には上限があるので、1 つの値にまとめる
fn ids_value(ids: List(ImageId)) -> Value {
  json.array(ids, fn(id) { json.string(image_id.to_string(id)) })
  |> json.to_string
  |> Text
}

fn read_ids(
  database: Database,
  statement: Statement,
) -> Promise(Result(List(Result(ImageId, String)), BatchError)) {
  let decoder = decode.at([0], decode.list(decode.at(["id"], decode.string)))
  use ids <- promise.map(d1.batch(database, [statement], decoder))
  use ids <- result.map(ids)
  // 1 つでも形が違うと全部を失敗にする読み方では、その行がある間、ほかの行も片付かない
  use id <- list.map(ids)
  image_id.parse(id) |> result.replace_error(id)
}

fn has_rows() -> Decoder(Bool) {
  use rows <- decode.map(decode.list(decode.success(Nil)))
  rows != []
}

// SQL の式。日時を、日本時間の日付にする
fn day(now: String) -> String {
  "date(" <> now <> ", 'unixepoch', '+9 hours')"
}

// SQL の一部。?1 に入れた ID の行のうち、消してよいもの
fn among_ids(now now: String) -> String {
  "FROM images WHERE id IN (SELECT value FROM json_each(?1)) AND "
  <> is_delete_due(now:)
}

// SQL の式。片付けを始めた後で、その日時が last_run より古く書き換えられていないか
fn is_cleanable(last_run last_run: String) -> String {
  "EXISTS (SELECT 1 FROM health WHERE health.last_run_at >= " <> last_run <> ")"
}

// SQL の式。削除を始めてから時間がたち、行を消してよいか
fn is_delete_due(now now: String) -> String {
  "state = 'deleting' AND state_changed_at <= "
  <> now
  <> " - "
  <> int.to_string(delete_wait_seconds)
}

// SQL の式。実行が、途中で止まったとみなせるか。
// 画面が待つのをやめた後も、まだ動いていることがあるので、続きうる秒数を全部足した時間がたつまでは待つ
fn is_stalled(now now: String) -> String {
  let run_seconds =
    limit.publish_timeout_seconds + request_extra_seconds + callee_extra_seconds
  "run_started_at <= " <> now <> " - " <> int.to_string(run_seconds)
}

// SQL の式。その日に発行した枚数
fn daily_count(account_id account_id: String, now now: String) -> String {
  "coalesce((SELECT usage_daily.image_count FROM usage_daily WHERE usage_daily.account_id = "
  <> account_id
  <> " AND usage_daily.day = "
  <> day(now)
  <> "), 0)"
}
