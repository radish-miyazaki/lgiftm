//// 発行を、始める、本文を流す、終える、の 3 つの実行に分ける。
//// 本文は別の実行に渡せないので、要求を受けた実行が流し、残りの 2 つを、自分を呼んで動かす

import core/image_id.{type ImageId}
import core/publish_failure.{
  type PublishFailure, DailyLimitReached, Failed, InvalidGif, KeyUsed,
  NotAllowed, Running, Stopped, TotalLimitReached,
}
import gleam/dynamic/decode.{type Decoder}
import gleam/json.{type Json}
import gleam/option.{type Option, None, Some}
import gleam/result
import server/image/publication.{
  type CompletionError, type Reservation, AlreadyPublished, Prepared,
}
import server/image/publish.{type Draft, type PublishError, type Run, Run}
import server/image/record
import server/image/step.{type Step}
import server/image/upload.{type Upload}
import server/platform/d1.{type BatchError, type Database}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Body, type Bucket}
import server/platform/secret

pub type Steps {
  Steps(
    /// 別の実行で、このモジュールの関数 start を呼ぶ
    start: Step,
    /// 別の実行で、このモジュールの関数 finish を呼ぶ
    finish: Step,
  )
}

type StepError {
  /// 理由は、断った側がログに書いている
  Refused(failure: PublishFailure)
  /// 別の実行の応答か、本文を置いた結果を受け取れなかった。reason は、どの処理かを初めに付けた、ログに書く文
  Lost(reason: String)
}

/// 要求を受けた実行で動かす。発行したことがあれば、body を読まずに、その ID を返す
pub fn publish(
  database: Database,
  draft: Draft,
  body: Body,
  uploads uploads: Bucket,
  steps steps: Steps,
) -> Promise(Result(ImageId, PublishFailure)) {
  let request = publish.request(draft)
  let run_id = secret.create()
  let run = fn() { run(request, run_id, body, uploads, steps) }
  use published <- promise.chain(
    promise.attempt(run, fn(reason) { Error(Lost(reason:)) }),
  )
  case published {
    Ok(id) -> promise.resolve(Ok(id))
    Error(Refused(failure:)) -> promise.resolve(Error(failure))
    // すでに始まっていれば、終えておくと、すぐに送り直せる
    Error(Lost(reason:)) -> {
      log.error(failure_title, reason)
      use Nil <- promise.map(publish.abort(database, request, run_id:))
      Error(Failed)
    }
  }
}

fn run(
  request: record.Request,
  run_id: String,
  body: Body,
  uploads: Bucket,
  steps: Steps,
) -> Promise(Result(ImageId, StepError)) {
  use reservation <- promise.try(call(
    steps.start,
    "始める",
    start_to_json(Start(request:, run_id:)),
    reservation_decoder(),
  ))
  case reservation {
    AlreadyPublished(id:) -> promise.resolve(Ok(id))
    Prepared(id:) -> {
      use upload <- promise.try(
        upload.put(uploads, id, body)
        |> promise.map_error(lose("本文を置く", _)),
      )
      let run = Run(id:, run_id:, request:)
      use finished <- promise.map(call(
        steps.finish,
        "終える",
        finish_to_json(Finish(run:, upload:)),
        decode.success(Nil),
      ))
      result.replace(finished, id)
    }
  }
}

/// 枠を取り、実行を始める。now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数
pub fn start(
  database: Database,
  input: String,
  now now: fn() -> Int,
) -> Promise(String) {
  use Start(request:, run_id:) <- step.answer(input, start_decoder())
  use started <- promise.map(publish.start(database, request, run_id:, now:))
  Ok(answer_to_json(started, reservation_to_json))
}

/// 置いた画像を確かめ、公開用に写し、公開中にしてから、検査前の画像を消す。
/// now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数
pub fn finish(
  database: Database,
  input: String,
  uploads uploads: Bucket,
  images images: Bucket,
  steps steps: upload.Steps,
  now now: fn() -> Int,
) -> Promise(String) {
  use Finish(run:, upload:) <- step.answer(input, finish_decoder())
  let store = upload.store(upload, uploads:, images:, steps:, now:)
  use finished <- promise.chain(publish.finish(database, run, store:, now:))
  use Nil <- promise.map(case finished {
    Ok(Nil) -> upload.delete(upload, from: uploads)
    // 断った画像は、消してよければ、store が先に消している
    Error(publish.NotStored(error: publish.InvalidGif))
    | Error(publish.NotStored(error: publish.SizeMismatch))
    | Error(publish.NotStored(error: publish.ImageExists)) ->
      promise.resolve(Nil)
    // 続きか、送り直しに使われるかもしれないので、残す
    Error(publish.NotStored(error: publish.Interrupted(error: _)))
    | Error(publish.NotStored(error: publish.StoreFailed(reason: _)))
    | Error(publish.NotCompleted(error: _)) -> promise.resolve(Nil)
    // 本文を置く前の失敗なので、ここには来ない
    Error(publish.NotReserved(error: _))
    | Error(publish.NotStarted(error: _)) -> promise.resolve(Nil)
  })
  Ok(answer_to_json(finished, fn(_: Nil) { json.null() }))
}

const failure_title = "発行できない"

/// 画面に返す理由と、運営者が直すか調べるときだけ、ログに書く文
@internal
pub fn to_failure(error: PublishError) -> #(PublishFailure, Option(String)) {
  case error {
    publish.NotReserved(error:) ->
      case error {
        publication.NotAllowed -> #(NotAllowed, None)
        publication.Stopped -> #(Stopped, None)
        publication.NotConfigured -> #(Stopped, Some("上限の設定がない"))
        publication.DailyLimitReached -> #(DailyLimitReached, None)
        publication.TotalLimitReached -> #(TotalLimitReached, None)
        publication.KeyUsed -> #(KeyUsed, None)
        publication.ReservationFailed(error:) -> batch_failure(error)
      }
    publish.NotStarted(error:) ->
      case error {
        publication.Running -> #(Running, None)
        // 枠を取った後に、ほかの実行が発行を終えたか、片付けが始まった。
        // 同じ番号で送り直すと、終えていれば URL が、片付けなら KeyUsed が返る
        publication.NotPreparing -> #(Running, None)
        publication.TooManyTries -> #(KeyUsed, None)
        publication.RunFailed(error:) -> batch_failure(error)
      }
    publish.NotStored(error:) ->
      case error {
        publish.InvalidGif -> #(InvalidGif, None)
        publish.ImageExists -> #(KeyUsed, None)
        publish.SizeMismatch -> #(Failed, Some("届いた長さが、申し込んだ長さと違う"))
        publish.Interrupted(error:) -> completion_failure(error)
        publish.StoreFailed(reason:) -> #(Failed, Some(reason))
      }
    publish.NotCompleted(error:) -> completion_failure(error)
  }
}

fn completion_failure(
  error: CompletionError,
) -> #(PublishFailure, Option(String)) {
  case error {
    publication.PermissionLost -> #(NotAllowed, None)
    publication.PublishingStopped -> #(Stopped, None)
    publication.TakenOver -> #(Running, None)
    publication.Deleted -> #(KeyUsed, None)
    publication.CompletionFailed(error:) -> batch_failure(error)
  }
}

fn batch_failure(error: BatchError) -> #(PublishFailure, Option(String)) {
  #(Failed, Some(d1.describe(error)))
}

// ここから下は、自分を呼ぶときに渡す文字列と、返る文字列の形

type Start {
  Start(request: record.Request, run_id: String)
}

type Finish {
  Finish(run: Run, upload: Upload)
}

fn call(
  step: Step,
  name: String,
  input: Json,
  decoder: Decoder(a),
) -> Promise(Result(a, StepError)) {
  use answer <- promise.map(step.call(step, input, answer_decoder(decoder)))
  case answer {
    Ok(Ok(value)) -> Ok(value)
    Ok(Error(failure)) -> Error(Refused(failure:))
    Error(reason) -> Error(lose(name, reason))
  }
}

fn lose(name: String, reason: String) -> StepError {
  Lost(reason: name <> ": " <> reason)
}

fn answer_to_json(
  result: Result(a, PublishError),
  value_to_json: fn(a) -> Json,
) -> Json {
  let field = case result {
    Ok(value) -> #("accepted", value_to_json(value))
    Error(error) -> {
      let #(failure, reason) = to_failure(error)
      case reason {
        Some(reason) -> log.error(failure_title, reason)
        None -> Nil
      }
      #("refused", json.string(publish_failure.to_name(failure)))
    }
  }
  json.object([field])
}

fn answer_decoder(decoder: Decoder(a)) -> Decoder(Result(a, PublishFailure)) {
  decode.one_of(decode.at(["accepted"], decoder) |> decode.map(Ok), or: [
    decode.at(["refused"], failure_decoder()) |> decode.map(Error),
  ])
}

fn failure_decoder() -> Decoder(PublishFailure) {
  use name <- decode.then(decode.string)
  case publish_failure.from_name(name) {
    Ok(failure) -> decode.success(failure)
    Error(Nil) -> decode.failure(Failed, "発行できなかった理由の名前")
  }
}

fn reservation_to_json(reservation: Reservation) -> Json {
  let field = case reservation {
    Prepared(id:) -> #("prepared", step.id_to_json(id))
    AlreadyPublished(id:) -> #("published", step.id_to_json(id))
  }
  json.object([field])
}

fn reservation_decoder() -> Decoder(Reservation) {
  decode.one_of(
    decode.at(["prepared"], step.id_decoder()) |> decode.map(Prepared),
    or: [
      decode.at(["published"], step.id_decoder())
      |> decode.map(AlreadyPublished),
    ],
  )
}

fn start_to_json(start: Start) -> Json {
  json.object([
    #("request", request_to_json(start.request)),
    #("run_id", json.string(start.run_id)),
  ])
}

fn start_decoder() -> Decoder(Start) {
  use request <- decode.field("request", request_decoder())
  use run_id <- decode.field("run_id", decode.string)
  decode.success(Start(request:, run_id:))
}

fn finish_to_json(finish: Finish) -> Json {
  let Finish(run: Run(id:, run_id:, request:), upload:) = finish
  json.object([
    #("id", step.id_to_json(id)),
    #("run_id", json.string(run_id)),
    #("request", request_to_json(request)),
    #("upload", upload.upload_to_json(upload)),
  ])
}

fn finish_decoder() -> Decoder(Finish) {
  use id <- decode.field("id", step.id_decoder())
  use run_id <- decode.field("run_id", decode.string)
  use request <- decode.field("request", request_decoder())
  use upload <- decode.field("upload", upload.upload_decoder())
  decode.success(Finish(run: Run(id:, run_id:, request:), upload:))
}

fn request_to_json(request: record.Request) -> Json {
  let record.Request(account_id:, request_key:, phrase:, bytes:) = request
  json.object([
    #("account_id", json.int(account_id)),
    #("request_key", json.string(request_key)),
    #("phrase", json.string(phrase)),
    #("bytes", json.int(bytes)),
  ])
}

fn request_decoder() -> Decoder(record.Request) {
  use account_id <- decode.field("account_id", decode.int)
  use request_key <- decode.field("request_key", decode.string)
  use phrase <- decode.field("phrase", decode.string)
  use bytes <- decode.field("bytes", decode.int)
  decode.success(record.Request(account_id:, request_key:, phrase:, bytes:))
}
