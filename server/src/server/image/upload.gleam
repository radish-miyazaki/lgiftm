//// GIF を検査前の bucket に置き、範囲ごとに確かめてから、公開用の bucket に写す。
//// 1 回の実行で使える CPU 時間は短いので、Worker が自分を呼び、範囲ごとに別の実行で確かめる。
//// 範囲を順に呼ぶところも、発行を終える実行と分けて、1 つの実行が呼ぶ数を減らす

import core/image_id.{type ImageId}
import gleam/bool
import gleam/dict
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import server/delivery
import server/image/gif.{type Gif, type GifError, type Progress}
import server/image/publication.{
  type CompletionError, CompletionFailed, Deleted, PermissionLost,
  PublishingStopped, TakenOver,
}
import server/image/publish.{
  type Store, type StoreError, ImageExists, Interrupted, InvalidGif,
  SizeMismatch, StoreFailed,
}
import server/image/record
import server/image/step.{type Step}
import server/platform/d1
import server/platform/gif_blocks.{Progress}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Body, type Bucket, type Stored, Stored}

// 1 回の実行で確かめる長さ
const range_bytes = 1_048_576

const content_type = "image/gif"

/// この文字で始まるキーだけを、cleanup.clean_uploads が消す。公開用のキー（delivery.key）は、i/ で始まる
pub const key_prefix = "upload/"

pub fn key(id: ImageId) -> String {
  key_prefix <> image_id.to_string(id) <> ".gif"
}

pub type Steps {
  Steps(
    /// 別の実行で、このモジュールの関数 check を呼ぶ
    check: Step,
    /// 別の実行で、このモジュールの関数 copy を呼ぶ
    copy: Step,
  )
}

/// 検査前の bucket に置いた画像。put が作り、別の実行には文字列で渡して、upload_decoder で読む
pub opaque type Upload {
  Upload(key: String, stored: Stored)
}

/// 届いた body を、読まずに検査前の bucket に置く。同じ ID で送り直すと、置き換わる
pub fn put(
  uploads: Bucket,
  id: ImageId,
  body: Body,
) -> Promise(Result(Upload, String)) {
  let key = key(id)
  use stored <- promise.map(r2.replace(uploads, key, body, content_type:))
  use stored <- result.map(stored)
  Upload(key:, stored:)
}

/// 検査前の画像を確かめて、公開用に写す処理を作る。now は、呼んだ時点の、1970 年からの秒数（UTC）を返す関数。
/// 返す関数に渡す request の bytes には、確かめ済みの Content-Length の値を入れる。
/// 置けたら、検査前の画像は残るので、公開中にしてから delete で消す。
/// R2 か自分の呼び出しが失敗したときも残るが、同じ ID で送り直すと置き換わる
pub fn store(
  upload: Upload,
  uploads uploads: Bucket,
  images images: Bucket,
  steps steps: Steps,
  now now: fn() -> Int,
) -> Store {
  fn(id: ImageId, request: record.Request, check_run) {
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
      // 公開中にできなければ、送り直しに使われるかもしれないので、残す
      Ok(_) -> promise.resolve(result)
      // 途中の失敗か、別の実行が使っているかもしれないので、残す
      Error(StoreFailed(reason: _)) | Error(Interrupted(error: _)) ->
        promise.resolve(result)
      Error(InvalidGif) | Error(SizeMismatch) | Error(ImageExists) -> {
        use Nil <- promise.map(delete_refused(upload, uploads, check_run))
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
  let image_key = delivery.key(id)
  let size = upload.stored.size
  use <- bool.guard(
    when: size != request.bytes,
    return: promise.resolve(Error(SizeMismatch)),
  )
  use progress <- promise.try(call(
    steps.check,
    upload_to_json(upload),
    decode.optional(progress_decoder()),
  ))
  use gif <- promise.try(promise.resolve(finish_checking(progress, size)))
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

fn finish_checking(
  progress: Option(Progress),
  size: Int,
) -> Result(Gif, StoreError) {
  case progress {
    // 理由は、範囲を確かめた実行がログに書いている
    None -> Error(InvalidGif)
    Some(progress) ->
      case gif.finish(progress, size) {
        Ok(gif) -> Ok(gif)
        Error(error) -> {
          log_invalid(error)
          Error(InvalidGif)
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

/// 検査前の画像を消す。別の実行が使っていないと分かってから呼ぶ。公開中になった画像の分は、もう使われない。
/// 残っても公開されず、後で片付けられるので、消せなくてもログに書くだけにする
pub fn delete(upload: Upload, from uploads: Bucket) -> Promise(Nil) {
  use deleted <- promise.map(r2.delete(uploads, upload.key))
  case deleted {
    Ok(Nil) -> Nil
    Error(reason) -> log.error("検査前の画像を消せない", reason)
  }
}

fn delete_refused(
  upload: Upload,
  uploads: Bucket,
  check_run: CheckRun,
) -> Promise(Nil) {
  use checked <- promise.chain(check_run())
  case checked {
    Ok(Nil) -> delete(upload, from: uploads)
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

/// 先頭から範囲ごとに、最後まで確かめる。check_range は、別の実行で、同じ名前の関数を呼ぶ
pub fn check(input: String, check_range check_range: Step) -> Promise(String) {
  use upload <- step.answer(input, upload_decoder())
  use checked <- promise.map(check_rest(upload, gif.start, check_range))
  result.map(checked, json.nullable(_, progress_to_json))
}

// progress の続きを確かめる。形が違えば None を返す
fn check_rest(
  upload: Upload,
  progress: Progress,
  check_range: Step,
) -> Promise(Result(Option(Progress), String)) {
  case progress.offset < upload.stored.size {
    False -> promise.resolve(Ok(Some(progress)))
    True -> {
      use next <- promise.try(step.call(
        check_range,
        check_to_json(Check(upload:, progress:)),
        decode.optional(progress_decoder()),
      ))
      case next {
        Some(next) -> check_rest(upload, next, check_range)
        None -> promise.resolve(Ok(None))
      }
    }
  }
}

/// 続きを 1 つの範囲だけ確かめる
pub fn check_range(uploads: Bucket, input: String) -> Promise(String) {
  use Check(upload:, progress:) <- step.answer(input, check_decoder())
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

/// 公開用の bucket に写す。同じキーの画像があれば、置かない
pub fn copy(
  from uploads: Bucket,
  to images: Bucket,
  input input: String,
) -> Promise(String) {
  use Copy(upload:, image_key:, metadata:) <- step.answer(input, copy_decoder())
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

type Check {
  Check(upload: Upload, progress: Progress)
}

type Copy {
  Copy(upload: Upload, image_key: String, metadata: List(#(String, String)))
}

fn call(
  step: Step,
  input: Json,
  decoder: Decoder(a),
) -> Promise(Result(a, StoreError)) {
  step.call(step, input, decoder) |> promise.map_error(StoreFailed)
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

pub fn upload_to_json(upload: Upload) -> Json {
  let Upload(key:, stored: Stored(etag:, version:, size:)) = upload
  json.object([
    #("key", json.string(key)),
    #("etag", json.string(etag)),
    #("version", json.string(version)),
    #("size", json.int(size)),
  ])
}

pub fn upload_decoder() -> Decoder(Upload) {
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
