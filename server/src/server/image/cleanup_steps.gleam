//// 1 時間ごとの片付けを、前回の日時を比べる、削除中の画像、発行の途中で止まった画像、検査前の画像、の 4 つの実行に分ける。
//// Cron から呼ばれた実行は、自分を呼んで 4 つを順に動かし、結果をログに書く。
//// 削除中の画像を片付ける手順は、さらに自分を呼び、数枚ずつの組を 1 つの実行で消す

import core/image_id.{type ImageId}
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{None, Some}
import gleam/result
import gleam/string
import server/image/cleanup.{type Progress, Progress}
import server/image/delete.{type Buckets}
import server/image/last_run.{
  type Checked, type Comparison, FirstRun, NotRewound,
}
import server/image/step.{type Step}
import server/platform/d1.{type Database}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket}

/// 別の実行で、このモジュールの、同じ名前の関数を呼ぶ
pub type Steps {
  Steps(
    compare: Step,
    finish_deleting: Step,
    abandon: Step,
    clean_uploads: Step,
  )
}

/// 1 時間ごとに 1 回呼ぶ。D1 が過去に戻されていないと確かめてから片付け、結果をログに書く。
/// 片付けを止めたか、片付けられないものがあれば False を返す。
/// now は、呼ばれる予定だった時刻で、1970 年からの秒数（UTC）
pub fn run(steps: Steps, now now: Int) -> Promise(Bool) {
  use compared <- promise.chain(step.call(
    steps.compare,
    json.int(now),
    comparison_decoder(),
  ))
  case compared {
    Error(reason) -> {
      log.error("片付けを止めた", reason)
      promise.resolve(False)
    }
    Ok(FirstRun) -> {
      log.info("最初の日時を書いた", "片付けは、次の回から始める")
      promise.resolve(True)
    }
    Ok(NotRewound(checked:)) -> clean(steps, checked)
  }
}

// どれかが失敗しても、残りを続ける
fn clean(steps: Steps, checked: Checked) -> Promise(Bool) {
  let input = last_run.checked_to_json(checked)
  use finished <- promise.chain(call(
    steps.finish_deleting,
    "削除中の画像を片付けたか分からない",
    input,
  ))
  use abandoned <- promise.chain(call(
    steps.abandon,
    "途中で止まった画像を削除中にしたか分からない",
    input,
  ))
  use uploads <- promise.map(call(
    steps.clean_uploads,
    "検査前の画像を片付けたか分からない",
    input,
  ))
  log.info(
    "片付けた",
    [
      "消し終えた " <> int.to_string(finished.count),
      "途中で止まっていた " <> int.to_string(abandoned.count),
      "検査前 " <> int.to_string(uploads.count),
    ]
      |> string.join("、"),
  )
  let failures =
    list.flatten([finished.failures, abandoned.failures, uploads.failures])
  list.each(failures, log.error("片付けられない", _))
  failures == []
}

/// D1 と R2 の、前回の日時を比べる。records には、停止用の bucket を渡す
pub fn compare(
  database: Database,
  records: Bucket,
  input: String,
) -> Promise(String) {
  use now <- step.answer(input, decode.int)
  use compared <- promise.map(last_run.check(database, records, now:))
  compared
  |> result.map(comparison_to_json)
  |> result.map_error(last_run.describe)
}

/// 削除中のまま時間のたった画像を片付ける。finish_group は、別の実行で、同じ名前の関数を呼ぶ
pub fn finish_deleting(
  database: Database,
  input: String,
  finish_group finish_group: Step,
) -> Promise(String) {
  use checked <- answer(input, last_run.checked_decoder())
  use ids <- cleanup.finish_deleting(database, checked:)
  let failure = cleanup.join_ids(ids) <> ": 片付けたか分からない"
  call(finish_group, failure, group_to_json(Group(checked:, ids:)))
}

/// 組の画像を bucket から消し直してから、行を消す
pub fn finish_group(
  database: Database,
  input: String,
  from buckets: Buckets,
) -> Promise(String) {
  use Group(checked:, ids:) <- answer(input, group_decoder())
  cleanup.finish_group(database, ids, from: buckets, checked:)
}

/// 発行の途中で止まった画像を削除中にする
pub fn abandon(database: Database, input: String) -> Promise(String) {
  use checked <- answer(input, last_run.checked_decoder())
  cleanup.abandon(database, checked:)
}

/// 時間のたった検査前の画像を消す
pub fn clean_uploads(uploads: Bucket, input: String) -> Promise(String) {
  use checked <- answer(input, last_run.checked_decoder())
  use cleaned <- promise.map(cleanup.clean_uploads(uploads, checked:))
  case cleaned {
    Ok(count) -> Progress(count:, failures: [])
    Error(reason) -> Progress(count: 0, failures: [reason])
  }
}

// ここから下は、自分を呼ぶときに渡す文字列と、返る文字列の形

// ids の画像を、1 つの実行で片付ける
type Group {
  Group(checked: Checked, ids: List(ImageId))
}

// 結果を受け取れなければ、何枚片付けたかが分からないので、failure を失敗に入れる
fn call(step: Step, failure: String, input: Json) -> Promise(Progress) {
  use answer <- promise.map(step.call(step, input, progress_decoder()))
  case answer {
    Ok(progress) -> progress
    Error(reason) -> Progress(count: 0, failures: [failure <> ": " <> reason])
  }
}

fn answer(
  input: String,
  decoder: Decoder(a),
  run: fn(a) -> Promise(Progress),
) -> Promise(String) {
  use input <- step.answer(input, decoder)
  use progress <- promise.map(run(input))
  Ok(progress_to_json(progress))
}

// 最初の回には、片付けてよいと確かめた印がない
fn comparison_to_json(comparison: Comparison) -> Json {
  case comparison {
    NotRewound(checked:) -> last_run.checked_to_json(checked)
    FirstRun -> json.null()
  }
}

fn comparison_decoder() -> Decoder(Comparison) {
  use checked <- decode.map(decode.optional(last_run.checked_decoder()))
  case checked {
    Some(checked) -> NotRewound(checked:)
    None -> FirstRun
  }
}

fn group_to_json(group: Group) -> Json {
  json.object([
    #("checked", last_run.checked_to_json(group.checked)),
    #("ids", json.array(group.ids, step.id_to_json)),
  ])
}

fn group_decoder() -> Decoder(Group) {
  use checked <- decode.field("checked", last_run.checked_decoder())
  use ids <- decode.field("ids", decode.list(step.id_decoder()))
  decode.success(Group(checked:, ids:))
}

fn progress_to_json(progress: Progress) -> Json {
  json.object([
    #("count", json.int(progress.count)),
    #("failures", json.array(progress.failures, json.string)),
  ])
}

fn progress_decoder() -> Decoder(Progress) {
  use count <- decode.field("count", decode.int)
  use failures <- decode.field("failures", decode.list(decode.string))
  decode.success(Progress(count:, failures:))
}
