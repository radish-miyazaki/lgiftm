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
import gleam/option
import gleam/result
import server/delivery
import server/image/publish.{type Draft}
import server/image/publish_steps.{type Steps}
import server/platform/d1.{type Database}
import server/platform/http.{type Reply, type Request, Reply}
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket}

pub type Destination {
  /// uploads は、検査前の bucket。image_origin は、画像の URL の、スキームとホスト名
  Destination(uploads: Bucket, steps: Steps, image_origin: String)
}

/// 画面からの要求で、account_id がログインしているアカウントだと確かめてから呼ぶ
pub fn publish(
  request: Request,
  account_id: Int,
  database: Database,
  destination: Destination,
) -> Promise(Reply) {
  let Destination(uploads:, steps:, image_origin:) = destination
  case read_draft(request, account_id) {
    Error(failure) -> promise.resolve(refuse(failure))
    Ok(draft) -> {
      let body = http.body(request)
      use published <- promise.map(publish_steps.publish(
        database,
        draft,
        body,
        uploads:,
        steps:,
      ))
      case published {
        Ok(id) -> reply_url(image_origin, id)
        Error(failure) -> refuse(failure)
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
  let url = json.string(delivery.url(image_origin, id))
  http.json_reply(json.object([#("url", url)]))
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
