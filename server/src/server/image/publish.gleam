//// GIF を発行する

import core/image_id.{type ImageId}
import core/limit.{type GifSizeError}
import core/phrase
import gleam/list
import gleam/result
import gleam/string
import server/image/gif.{type Gif}
import server/image/publication.{
  type CompletionError, type Reservation, type ReservationError, type RunError,
  AlreadyPublished, NotPreparing, Prepared, RunFailed, Running, TooManyTries,
}
import server/image/record
import server/platform/d1.{type BatchError, type Database}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/secret

/// 発行の申し込み。draft だけが作る
pub opaque type Draft {
  Draft(request: record.Request)
}

pub type DraftError {
  /// crypto.randomUUID() の形ではない
  InvalidRequestKey
  UnknownPhrase
  InvalidSize(error: GifSizeError)
}

/// 画像を置けなかった理由
pub type StoreError {
  /// GIF の形が違う。同じ画像を送り直しても通らない
  InvalidGif
  /// 届いた長さが、申し込んだ長さと違う
  SizeMismatch
  /// 同じ ID の、別の画像がすでにある
  ImageExists
  /// 公開用に写す前に続けてよいかを確かめて、断られた
  Interrupted(error: CompletionError)
  /// reason はログに書く文で、画面には出さない
  StoreFailed(reason: String)
}

pub type PublishError {
  NotReserved(error: ReservationError)
  NotStarted(error: RunError)
  NotStored(error: StoreError)
  NotCompleted(error: CompletionError)
}

/// 発行の 1 回の実行。run_id は、実行ごとに変わる値
pub type Run {
  Run(id: ImageId, run_id: String, request: record.Request)
}

/// 画像を公開用に置く処理。検査前の bucket にある GIF を確かめてから公開用の bucket に置き、確かめた GIF を返す。
/// 公開用の bucket に写す前に check_run を呼び、断られたら、写さずに Interrupted を返す。
/// 検査前の画像は、置けたときと、Interrupted か StoreFailed を返すときは、残す。
/// InvalidGif、SizeMismatch、ImageExists を返すときは消す。その前にも check_run を呼び、断られたら残すが、返す理由は同じ
pub type Store =
  fn(ImageId, record.Request, fn() -> Promise(Result(Nil, CompletionError))) ->
    Promise(Result(Gif, StoreError))

/// ブラウザから届いた値を確かめる。request_key は二重の発行を防ぐ番号、phrase は文言の名前、bytes は GIF の長さ
pub fn draft(
  account_id: Int,
  request_key request_key: String,
  phrase phrase: String,
  bytes bytes: Int,
) -> Result(Draft, DraftError) {
  use _ <- result.try(case is_uuid(request_key) {
    True -> Ok(Nil)
    False -> Error(InvalidRequestKey)
  })
  use phrase <- result.try(
    phrase.from_name(phrase) |> result.replace_error(UnknownPhrase),
  )
  use _ <- result.map(
    limit.check_gif_size(bytes) |> result.map_error(InvalidSize),
  )
  Draft(record.Request(
    account_id:,
    request_key:,
    phrase: phrase.to_name(phrase),
    bytes:,
  ))
}

// ブラウザが作るのは小文字だけなので、大文字は断る
fn is_uuid(text: String) -> Bool {
  // 長い文字列を分けないように、先に長さを見る
  string.code_unit_size(text) == 36
  && {
    let parts = string.split(text, on: "-")
    list.map(parts, string.code_unit_size) == [8, 4, 4, 4, 12]
    && list.all(parts, is_hexadecimal)
  }
}

fn is_hexadecimal(text: String) -> Bool {
  string.to_graphemes(text) |> list.all(string.contains("0123456789abcdef", _))
}

pub fn request(draft: Draft) -> record.Request {
  draft.request
}

/// 枠を取り、実行を始める。Prepared なら、画像を検査前の bucket に置いて、finish を呼ぶ。
/// request には、draft で確かめた値を渡す。ここでは確かめ直さない。
/// now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数
pub fn start(
  database: Database,
  request: record.Request,
  run_id run_id: String,
  now now: fn() -> Int,
) -> Promise(Result(Reservation, PublishError)) {
  let new_id = image_id.create(secret.create_byte)
  use reservation <- promise.try(
    record.reserve(database, new_id, request, now: now())
    |> promise.map_error(NotReserved),
  )
  case reservation {
    AlreadyPublished(id: _) -> promise.resolve(Ok(reservation))
    Prepared(id:) -> {
      let started = record.start_run(database, id, run_id:, now: now())
      use started <- promise.chain(started)
      case started {
        Ok(Nil) -> promise.resolve(Ok(reservation))
        // 応答だけが失敗し、始まっていることがあるので、終えてから返す
        Error(RunFailed(error: _) as error) ->
          record.end_run(database, id, run_id:) |> fail(NotStarted(error))
        Error(Running as error)
        | Error(TooManyTries as error)
        | Error(NotPreparing as error) ->
          promise.resolve(Error(NotStarted(error)))
      }
    }
  }
}

/// 画像を公開用に置き、公開中にする。できなければ、実行を終える
pub fn finish(
  database: Database,
  run: Run,
  store store: Store,
  now now: fn() -> Int,
) -> Promise(Result(Nil, PublishError)) {
  let Run(id:, run_id:, request:) = run
  let check_run = fn() { record.check_run(database, id, run_id:) }
  // 予想していない例外でも、実行を終える
  use stored <- promise.chain(
    promise.attempt(fn() { store(id, request, check_run) }, fn(reason) {
      Error(StoreFailed(reason:))
    }),
  )
  case stored {
    Ok(gif) -> {
      use completed <- promise.chain(record.publish(
        database,
        id,
        run_id:,
        width: gif.width(gif),
        height: gif.height(gif),
        frame_count: gif.frame_count(gif),
        now: now(),
      ))
      case completed {
        Ok(Nil) -> promise.resolve(Ok(Nil))
        Error(error) ->
          record.end_run(database, id, run_id:) |> fail(NotCompleted(error))
      }
    }
    // 送り直しても通らないので、片付ける
    Error(InvalidGif) ->
      record.reject(database, id, run_id:, now: now())
      |> fail(NotStored(InvalidGif))
    // 同じ番号ですぐに送り直せるように、実行だけを終える
    Error(SizeMismatch as error)
    | Error(ImageExists as error)
    | Error(Interrupted(error: _) as error)
    | Error(StoreFailed(reason: _) as error) ->
      record.end_run(database, id, run_id:) |> fail(NotStored(error))
  }
}

/// どこまで進んだか分からない実行を終える。公開中になっていれば、何も変えない
pub fn abort(
  database: Database,
  request: record.Request,
  run_id run_id: String,
) -> Promise(Nil) {
  record.end_run_of(database, request, run_id:) |> promise.map(log_if_running)
}

fn fail(
  ended: Promise(Result(Nil, BatchError)),
  error: PublishError,
) -> Promise(Result(a, PublishError)) {
  use ended <- promise.map(ended)
  log_if_running(ended)
  Error(error)
}

// 実行を終えられなくても、時間がたてば引き継げるので、発行できなかった理由のほうを返す
fn log_if_running(ended: Result(Nil, BatchError)) -> Nil {
  case ended {
    Ok(Nil) -> Nil
    Error(reason) -> log.error("発行の実行を終えられない", d1.describe(reason))
  }
}
