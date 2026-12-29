//// GIF を検査前の bucket に置き、範囲ごとに確かめてから、公開用の bucket に写す。
//// 1 回の実行で使える CPU 時間は短いので、Worker が自分を呼び、範囲ごとに別の実行で確かめる

import core/image_id.{type ImageId}
import gleam/bool
import gleam/dict
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{None, Some}
import gleam/result
import server/image
import server/image/gif.{type Gif, type GifError, type Progress, Progress}
import server/image/publication.{
  type CompletionError, CompletionFailed, Deleted, PermissionLost,
  PublishingStopped, TakenOver,
}
import server/image/publish.{
  type Store, type StoreError, ImageExists, Interrupted, InvalidGif,
  SizeMismatch, StoreFailed,
}
import server/image/record
import server/platform/d1
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Body, type Bucket, type Stored, Stored}

// 1 回の実行で確かめる長さ
const range_bytes = 524_288

const content_type = "image/gif"

/// この文字で始まるキーだけを、cleanup.clean_uploads が消す。公開用のキー（image.key）は、i/ で始まる
pub const key_prefix = "upload/"

pub fn key(id: ImageId) -> String {
  key_prefix <> image_id.to_string(id) <> ".gif"
}

/// 自分を呼ぶ入口。1 回呼ぶごとに、別の実行になる。
/// 別の実行には Gleam の値を渡せないので、文字列で渡し、文字列を受け取る
pub type Steps {
  Steps(
    /// 別の実行で、このモジュールの関数 check_range を呼び、その結果を返す
    check_range: fn(String) -> Promise(String),
    /// 別の実行で、このモジュールの関数 copy を呼び、その結果を返す
    copy: fn(String) -> Promise(String),
  )
}

/// 届いた body を置く処理を作る。now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数。
/// 返す関数に渡す request の bytes には、確かめ済みの Content-Length の値を入れる。
/// R2 か自分の呼び出しが失敗すると、検査前の画像は残るが、同じ ID で送り直すと置き換わる
pub fn store(
  body: Body,
  uploads uploads: Bucket,
  images images: Bucket,
  steps steps: Steps,
  now now: fn() -> Int,
) -> Store {
  fn(id: ImageId, request: record.Request, check_run) {
    let key = key(id)
    use stored <- promise.try(
      r2.replace(uploads, key, body, content_type:)
      |> promise.map_error(StoreFailed),
    )
    let upload = Upload(key:, stored:)
    use result <- promise.chain(check_and_copy(
      upload,
      id,
      request,
      images,
      steps,
      check_run,
      now,
    ))
    case result {
      // 途中の失敗か、別の実行が使っているかもしれないので、残す
      Error(StoreFailed(reason: _)) | Error(Interrupted(error: _)) ->
        promise.resolve(result)
      Ok(_) | Error(InvalidGif) | Error(SizeMismatch) | Error(ImageExists) -> {
        use Nil <- promise.map(delete_upload(uploads, key, check_run))
        result
      }
    }
  }
}

type CheckRun =
  fn() -> Promise(Result(Nil, CompletionError))

// 全部の範囲を確かめ終わるまで、公開用の bucket には置かない
fn check_and_copy(
  upload: Upload,
  id: ImageId,
  request: record.Request,
  images: Bucket,
  steps: Steps,
  check_run: CheckRun,
  now: fn() -> Int,
) -> Promise(Result(Gif, StoreError)) {
  let image_key = image.key(id)
  let size = upload.stored.size
  use <- bool.guard(
    when: size != request.bytes,
    return: promise.resolve(Error(SizeMismatch)),
  )
  use progress <- promise.try(check_all(upload, gif.start, steps))
  use gif <- promise.try(
    gif.finish(progress, size)
    |> result.map_error(fn(error) {
      log_invalid(error)
      InvalidGif
    })
    |> promise.resolve,
  )
  use Nil <- promise.try(check_run() |> promise.map_error(Interrupted))
  use is_copied <- promise.try(call(
    steps.copy,
    copy_to_json(Copy(upload:, image_key:, metadata: metadata(request, now()))),
    decode.bool,
  ))
  case is_copied {
    True -> promise.resolve(Ok(gif))
    False -> {
      use existing <- promise.map(r2.head(images, image_key))
      case existing {
        // 前に写し終えて、応答だけが届かなかったときは、同じ画像がある
        Ok(Some(Stored(etag:, version: _, size:)))
          if etag == upload.stored.etag && size == upload.stored.size
        -> Ok(gif)
        Ok(Some(_)) | Ok(None) -> Error(ImageExists)
        Error(reason) -> Error(StoreFailed(reason:))
      }
    }
  }
}

fn check_all(
  upload: Upload,
  progress: Progress,
  steps: Steps,
) -> Promise(Result(Progress, StoreError)) {
  case progress.offset < upload.stored.size {
    False -> promise.resolve(Ok(progress))
    True -> {
      let input = check_to_json(Check(upload:, progress:))
      use next <- promise.try(call(
        steps.check_range,
        input,
        decode.optional(progress_decoder()),
      ))
      case next {
        Some(next) -> check_all(upload, next, steps)
        None -> promise.resolve(Error(InvalidGif))
      }
    }
  }
}

// D1 の行を失っても作り直せるように、画像にも付けておく情報
fn metadata(request: record.Request, now: Int) -> List(#(String, String)) {
  [
    #("account_id", int.to_string(request.account_id)),
    #("phrase", request.phrase),
    #("copied_at", int.to_string(now)),
  ]
}

// 残っても公開されず、後で片付けられるので、消せなくても結果は変えない
fn delete_upload(
  uploads: Bucket,
  key: String,
  check_run: CheckRun,
) -> Promise(Nil) {
  use checked <- promise.chain(check_run())
  case checked {
    Ok(Nil) -> {
      use deleted <- promise.map(r2.delete(uploads, key))
      case deleted {
        Ok(Nil) -> Nil
        Error(reason) -> log.error("検査前の画像を消せない", reason)
      }
    }
    Error(CompletionFailed(error:)) -> {
      log.error("検査前の画像を消してよいか分からない", d1.describe(error))
      promise.resolve(Nil)
    }
    Error(TakenOver)
    | Error(Deleted)
    | Error(PermissionLost)
    | Error(PublishingStopped) -> promise.resolve(Nil)
  }
}

/// 続きを 1 つの範囲だけ確かめる。Worker が自分を呼ぶときだけ使い、外から届いた値を input に渡さない
pub fn check_range(uploads: Bucket, input: String) -> Promise(String) {
  use Check(upload:, progress:) <- answer(input, check_decoder())
  let Upload(key:, stored:) = upload
  let offset = progress.offset
  let length = int.min(range_bytes, stored.size - offset)
  use bytes <- promise.map(r2.read_range(uploads, key, stored, offset:, length:))
  use bytes <- result.map(bytes)
  case gif.check_range(bytes, progress, stored.size) {
    Ok(next) -> progress_to_json(next)
    Error(error) -> {
      log_invalid(error)
      json.null()
    }
  }
}

/// 公開用の bucket に写す。同じキーの画像があれば、置かない。
/// Worker が自分を呼ぶときだけ使い、外から届いた値を input に渡さない
pub fn copy(
  from uploads: Bucket,
  to images: Bucket,
  input input: String,
) -> Promise(String) {
  use Copy(upload:, image_key:, metadata:) <- answer(input, copy_decoder())
  let Upload(key:, stored:) = upload
  use body <- promise.try(r2.open(uploads, key, stored))
  use is_copied <- promise.map(r2.create(
    images,
    image_key,
    body,
    content_type:,
    metadata:,
  ))
  result.map(is_copied, json.bool)
}

fn log_invalid(error: GifError) -> Nil {
  log.warn("GIF の形が違う", gif.describe(error))
}

// ここから下は、自分を呼ぶときに渡す文字列と、返る文字列の形

type Upload {
  Upload(key: String, stored: Stored)
}

type Check {
  Check(upload: Upload, progress: Progress)
}

type Copy {
  Copy(upload: Upload, image_key: String, metadata: List(#(String, String)))
}

fn call(
  step: fn(String) -> Promise(String),
  input: Json,
  decoder: Decoder(a),
) -> Promise(Result(a, StoreError)) {
  let run = fn() {
    use output <- promise.map(step(json.to_string(input)))
    case json.parse(output, answer_decoder(decoder)) {
      Ok(answer) -> answer
      Error(_) -> Error("自分を呼んだ結果の形が違う")
    }
  }
  promise.attempt(run, Error) |> promise.map_error(StoreFailed)
}

fn answer(
  input: String,
  decoder: Decoder(a),
  run: fn(a) -> Promise(Result(Json, String)),
) -> Promise(String) {
  use answer <- promise.map(case json.parse(input, decoder) {
    Ok(input) -> run(input)
    Error(_) -> promise.resolve(Error("自分を呼んだ値の形が違う"))
  })
  let field = case answer {
    Ok(value) -> #("done", value)
    Error(reason) -> #("failed", json.string(reason))
  }
  json.to_string(json.object([field]))
}

fn answer_decoder(decoder: Decoder(a)) -> Decoder(Result(a, String)) {
  decode.one_of(decode.at(["done"], decoder) |> decode.map(Ok), or: [
    decode.at(["failed"], decode.string) |> decode.map(Error),
  ])
}

fn check_to_json(check: Check) -> Json {
  json.object([
    #("upload", upload_to_json(check.upload)),
    #("progress", progress_to_json(check.progress)),
  ])
}

fn check_decoder() -> Decoder(Check) {
  use upload <- decode.field("upload", upload_decoder())
  use progress <- decode.field("progress", progress_decoder())
  decode.success(Check(upload:, progress:))
}

fn copy_to_json(copy: Copy) -> Json {
  let metadata = {
    use #(name, value) <- list.map(copy.metadata)
    #(name, json.string(value))
  }
  json.object([
    #("upload", upload_to_json(copy.upload)),
    #("image_key", json.string(copy.image_key)),
    #("metadata", json.object(metadata)),
  ])
}

fn copy_decoder() -> Decoder(Copy) {
  use upload <- decode.field("upload", upload_decoder())
  use image_key <- decode.field("image_key", decode.string)
  use metadata <- decode.field(
    "metadata",
    decode.dict(decode.string, decode.string),
  )
  decode.success(Copy(upload:, image_key:, metadata: dict.to_list(metadata)))
}

fn upload_to_json(upload: Upload) -> Json {
  let Upload(key:, stored: Stored(etag:, version:, size:)) = upload
  json.object([
    #("key", json.string(key)),
    #("etag", json.string(etag)),
    #("version", json.string(version)),
    #("size", json.int(size)),
  ])
}

fn upload_decoder() -> Decoder(Upload) {
  use key <- decode.field("key", decode.string)
  use etag <- decode.field("etag", decode.string)
  use version <- decode.field("version", decode.string)
  use size <- decode.field("size", decode.int)
  decode.success(Upload(key:, stored: Stored(etag:, version:, size:)))
}

fn progress_to_json(progress: Progress) -> Json {
  let Progress(offset:, width:, height:, frame_count:, is_in_image:) = progress
  json.object([
    #("offset", json.int(offset)),
    #("width", json.int(width)),
    #("height", json.int(height)),
    #("frame_count", json.int(frame_count)),
    #("is_in_image", json.bool(is_in_image)),
  ])
}

fn progress_decoder() -> Decoder(Progress) {
  use offset <- decode.field("offset", decode.int)
  use width <- decode.field("width", decode.int)
  use height <- decode.field("height", decode.int)
  use frame_count <- decode.field("frame_count", decode.int)
  use is_in_image <- decode.field("is_in_image", decode.bool)
  decode.success(Progress(offset:, width:, height:, frame_count:, is_in_image:))
}
