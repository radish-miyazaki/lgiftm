//// 発行の要求を読み、結果を応答にする。
//// 本文は GIF だけにし、二重の発行を防ぐ番号（key）と文言の名前（phrase）は、URL の引数で受け取る

import core/image_id.{type ImageId}
import core/limit
import core/publish_failure.{
  type PublishFailure, DailyLimitReached, Failed, InvalidGif, InvalidRequest,
  KeyUsed, NotAllowed, NotLoggedIn, Running, Stopped, TooLarge,
  TotalLimitReached,
}
import gleam/int
import gleam/json
import gleam/option.{type Option, None, Some}
import gleam/result
import server/image
import server/image/publication.{type CompletionError}
import server/image/publish.{type Draft, type PublishError}
import server/image/upload.{type Steps}
import server/platform/d1.{type BatchError, type Database}
import server/platform/http.{type Reply, type Request, Reply}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket}

pub type Destination {
  /// uploads は検査前、images は公開用の bucket。
  /// image_origin は、画像の URL の、スキームとホスト名
  Destination(
    uploads: Bucket,
    images: Bucket,
    steps: Steps,
    image_origin: String,
  )
}

/// 画面からの要求で、account_id がログインしているアカウントだと確かめてから呼ぶ。
/// now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数
pub fn publish(
  request: Request,
  account_id: Int,
  database: Database,
  destination: Destination,
  now now: fn() -> Int,
) -> Promise(Reply) {
  case read_draft(request, account_id) {
    Error(failure) -> promise.resolve(refuse(failure))
    Ok(draft) -> {
      let Destination(uploads:, images:, steps:, image_origin:) = destination
      let store =
        upload.store(http.body(request), uploads:, images:, steps:, now:)
      use published <- promise.map(publish.publish(
        database,
        draft,
        store:,
        now:,
      ))
      case published {
        Ok(id) -> reply_url(image_origin, id)
        Error(error) -> {
          let #(failure, reason) = to_failure(error)
          case reason {
            Some(reason) -> log.error("発行できない", reason)
            None -> Nil
          }
          refuse(failure)
        }
      }
    }
  }
}

// 長さが分からない本文は、読む前に断る
fn read_draft(
  request: Request,
  account_id: Int,
) -> Result(Draft, PublishFailure) {
  use bytes <- result.try(
    http.header(request, "content-length")
    |> option.to_result(Nil)
    |> result.try(int.parse)
    |> result.replace_error(InvalidRequest),
  )
  publish.draft(
    account_id,
    request_key: http.query(request, "key"),
    phrase: http.query(request, "phrase"),
    bytes:,
  )
  |> result.map_error(fn(error) {
    case error {
      publish.InvalidSize(error: limit.TooLarge(bytes: _)) -> TooLarge
      publish.InvalidSize(error: limit.Empty)
      | publish.InvalidRequestKey
      | publish.UnknownPhrase -> InvalidRequest
    }
  })
}

fn reply_url(image_origin: String, id: ImageId) -> Reply {
  let url = image_origin <> "/" <> image.key(id)
  http.json_reply(json.object([#("url", json.string(url))]))
}

pub fn refuse(failure: PublishFailure) -> Reply {
  let name = publish_failure.to_name(failure)
  let reply = http.json_reply(json.object([#("error", json.string(name))]))
  Reply(..reply, status: status(failure))
}

fn status(failure: PublishFailure) -> Int {
  case failure {
    InvalidRequest -> 400
    NotLoggedIn -> 401
    NotAllowed -> 403
    Running | KeyUsed -> 409
    TooLarge -> 413
    InvalidGif -> 422
    DailyLimitReached -> 429
    Failed -> 500
    TotalLimitReached | Stopped -> 503
  }
}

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
