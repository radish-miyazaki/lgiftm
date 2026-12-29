//// 片付けの前に、D1 が過去に戻されていないかを確かめる。
//// 最後に動いた日時を D1 と R2 の両方に残すので、D1 のほうが古ければ、戻されたと分かる

import gleam/dynamic/decode
import gleam/int
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string
import server/platform/d1.{
  type BatchError, type Database, Integer, Statement, UnexpectedRows,
}
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket}

// 画像のキーは i/ で始まるので、重ならない
const key = "last-run.txt"

// 1 日。時計のずれを許す幅
const max_ahead_seconds = 86_400

/// 戻されていないことを確かめた印。check だけが作る
pub opaque type Checked {
  Checked(now: Int, last_run: Int)
}

pub type LastRunError {
  /// D1 が過去に戻された。発行は止めてある。運営者が 2 つの日時をそろえるまで、毎回こうなる
  Rewound
  /// R2 に日時が置かれていない
  NoRecord
  /// R2 に置かれたものが、日時として読めない
  InvalidRecord
  NotRead(reason: String)
  /// D1 が失敗し、比べられたかが分からない
  NotCompared(error: BatchError)
  /// D1 には書けたが、R2 に書けない
  NotRecorded(reason: String)
}

/// 前回の日時を比べ、戻されていなければ、今の日時を D1、R2 の順に書く。
/// 失敗したら、何も片付けない。records には、停止用の bucket を渡す。now は、1970 年からの秒数（UTC）
pub fn check(
  database: Database,
  records: Bucket,
  now now: Int,
) -> Promise(Result(Checked, LastRunError)) {
  use text <- promise.try(
    r2.read_text(records, key) |> promise.map_error(NotRead),
  )
  use recorded <- promise.try(promise.resolve(parse(text, now)))
  use last_run <- promise.try(advance(database, recorded, now))
  // 逆の順に書くと、D1 に書けなかっただけで戻されたように見えるので、D1 に書けたことを確かめてから書く
  use written <- promise.map(
    r2.write_text(records, key, int.to_string(last_run))
    |> promise.map_error(NotRecorded),
  )
  use Nil <- result.map(written)
  Checked(now:, last_run:)
}

pub fn now(checked: Checked) -> Int {
  checked.now
}

/// D1 に書いた日時。D1 の日時がこれより古ければ、確かめた後で過去に戻されている
pub fn last_run(checked: Checked) -> Int {
  checked.last_run
}

/// ログに書く文
pub fn describe(error: LastRunError) -> String {
  case error {
    Rewound -> "D1 が過去に戻されたので、発行を止めた"
    NoRecord -> "R2 に、前回の日時がない"
    InvalidRecord -> "R2 に置かれた、前回の日時の形が違う"
    NotRead(reason:) -> "R2 から、前回の日時を読めない: " <> reason
    NotCompared(error:) -> "D1 の日時と比べられない: " <> d1.describe(error)
    NotRecorded(reason:) -> "R2 に、今回の日時を書けない: " <> reason
  }
}

fn parse(text: Option(String), now: Int) -> Result(Int, LastRunError) {
  case text {
    None -> Error(NoRecord)
    Some(text) ->
      // 運営者が手で置いたときの、末尾の改行を許す
      case int.parse(string.trim(text)) {
        // 0 以下だと、D1 のほうが古くなることがない。
        // 遠い未来だと、日時が進まなくなり、次に戻されたことに気づけない
        Ok(recorded) if recorded > 0 && recorded <= now + max_ahead_seconds ->
          Ok(recorded)
        Ok(_) | Error(Nil) -> Error(InvalidRecord)
      }
  }
}

// D1 の日時が recorded より古ければ発行を止め、そうでなければ進める。D1 に書いた日時を返す
fn advance(
  database: Database,
  recorded: Int,
  now: Int,
) -> Promise(Result(Int, LastRunError)) {
  let statements = [
    Statement(
      "UPDATE settings SET is_stopped = 1
       WHERE NOT EXISTS (SELECT 1 FROM health WHERE health.last_run_at >= ?1)",
      [Integer(recorded)],
    ),
    // 2 つの回が重なっても、D1 の日時を R2 より古くしない
    Statement(
      "UPDATE health SET last_run_at = max(last_run_at, ?2) WHERE last_run_at >= ?1 RETURNING last_run_at",
      [Integer(recorded), Integer(now)],
    ),
  ]
  let decoder =
    decode.at([1], decode.list(decode.at(["last_run_at"], decode.int)))
  use rows <- promise.map(d1.batch(database, statements, decoder))
  case rows {
    Ok([last_run]) -> Ok(last_run)
    Ok([]) -> Error(Rewound)
    Ok([_, _, ..]) -> Error(NotCompared(UnexpectedRows))
    Error(error) -> Error(NotCompared(error:))
  }
}
