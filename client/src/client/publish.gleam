//// 画像から GIF を書き出し、発行する

import client/platform/api.{type Answer, Answered, Unreachable}
import client/platform/gif_file.{type GifFile}
import client/platform/player
import client/platform/random
import core/limit.{type GifSizeError}
import core/phrase
import core/publish_failure.{
  type PublishFailure, DailyLimitReached, Failed, InvalidGif, InvalidRequest,
  KeyUsed, NotAllowed, NotLoggedIn, Running, Stopped, TooLarge,
  TotalLimitReached,
}
import gleam/dynamic/decode
import gleam/int
import gleam/json
import gleam/list
import gleam/result
import gleam/uri
import lustre/effect.{type Effect}

pub type ExportedGif {
  ExportedGif(
    file: GifFile,
    /// ダウンロードに使う URL。次の GIF を書き出すまで使える
    url: String,
    bytes: Int,
    frame_count: Int,
    /// 二重の発行を防ぐ番号。1 つの GIF は、発行できるまで同じ番号で送る
    request_key: String,
  )
}

/// 送っても断られるので、送る前に止める理由
pub type GifError {
  InvalidSize(error: GifSizeError)
  TooManyFrames
}

pub type PublishError {
  Refused(failure: PublishFailure)
  /// つながらないか、期待した応答ではない。発行できていることもある
  RequestFailed
}

/// delays は、コマの時間（1/100 秒）
pub fn export(
  delays: List(Int),
  on_exported on_exported: fn(ExportedGif) -> message,
  on_failed on_failed: message,
) -> Effect(message) {
  player.export_gif(
    delays,
    on_exported: fn(parts) {
      let file = gif_file.create(parts)
      on_exported(ExportedGif(
        file:,
        url: gif_file.create_url(file),
        bytes: gif_file.byte_size(file),
        frame_count: list.length(delays),
        request_key: random.uuid(),
      ))
    },
    on_failed:,
  )
}

pub fn check(gif: ExportedGif) -> Result(Nil, GifError) {
  use _ <- result.try(
    limit.check_gif_size(gif.bytes) |> result.map_error(InvalidSize),
  )
  case gif.frame_count > limit.max_gif_frames {
    True -> Error(TooManyFrames)
    False -> Ok(Nil)
  }
}

/// 発行できたら、画像の URL を渡す。失敗したら、理由と、次に送る GIF を渡す
pub fn publish(
  gif: ExportedGif,
  on_published on_published: fn(String) -> message,
  on_failed on_failed: fn(PublishError, ExportedGif) -> message,
) -> Effect(message) {
  use dispatch <- effect.from
  let query =
    uri.query_to_string([
      #("key", gif.request_key),
      #("phrase", phrase.to_name(phrase.Lgtm)),
    ])
  use answer <- api.post_gif("/api/images?" <> query, gif.file)
  dispatch(case read(answer) {
    Ok(url) -> on_published(url)
    Error(Refused(failure: KeyUsed) as error) ->
      on_failed(error, ExportedGif(..gif, request_key: random.uuid()))
    Error(error) -> on_failed(error, gif)
  })
}

fn read(answer: Answer) -> Result(String, PublishError) {
  let parse = fn(body, name, decoder) {
    json.parse(body, decode.at([name], decoder))
    |> result.replace_error(RequestFailed)
  }
  case answer {
    Answered(status: 200, body:) -> parse(body, "url", decode.string)
    Answered(status: _, body:) -> {
      use name <- result.try(parse(body, "error", decode.string))
      case publish_failure.from_name(name) {
        Ok(failure) -> Error(Refused(failure:))
        Error(Nil) -> Error(RequestFailed)
      }
    }
    Unreachable -> Error(RequestFailed)
  }
}

/// 同じ GIF を、もう一度送る意味があるか
pub fn can_retry(error: PublishError) -> Bool {
  case error {
    RequestFailed -> True
    Refused(failure:) ->
      case failure {
        InvalidRequest | TooLarge | InvalidGif -> False
        NotLoggedIn
        | NotAllowed
        | DailyLimitReached
        | TotalLimitReached
        | Stopped
        | Running
        | KeyUsed
        | Failed -> True
      }
  }
}

const unpublishable = "この GIF は公開できません。"

fn describe_too_large() -> String {
  int.to_string(limit.max_gif_bytes / 1_000_000) <> " MB を超えているため、公開できません。"
}

pub fn describe_gif_error(error: GifError) -> String {
  case error {
    InvalidSize(error: limit.TooLarge(bytes: _)) -> describe_too_large()
    InvalidSize(error: limit.Empty) -> unpublishable
    TooManyFrames ->
      "フレーム数が " <> int.to_string(limit.max_gif_frames) <> " を超えているため、公開できません。"
  }
}

// 「GIF を作成」を押すと番号が変わるので、どのボタンかを書く
const try_again = "もう一度「公開する」を押してください。"

pub fn describe_error(error: PublishError) -> String {
  case error {
    RequestFailed ->
      "公開できたか確認できませんでした。" <> try_again <> "すでに公開されている場合は、その URL を表示します。"
    Refused(failure:) ->
      case failure {
        InvalidRequest | InvalidGif -> unpublishable
        TooLarge -> describe_too_large()
        NotLoggedIn -> "ログインの有効期限が切れています。別のタブでこのページを開いてログインしてから、" <> try_again
        NotAllowed -> "画像を公開できるのは、招待された人だけです。"
        DailyLimitReached -> "今日はこれ以上公開できません。日本時間の 0 時を過ぎると、また公開できます。"
        TotalLimitReached | Stopped -> "現在、画像の公開を停止しています。"
        Running -> "前の公開処理が続いています。しばらく待ってから、" <> try_again
        KeyUsed | Failed -> "公開できませんでした。" <> try_again
      }
  }
}
