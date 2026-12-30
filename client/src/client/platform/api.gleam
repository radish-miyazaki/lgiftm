//// 画面と同じホスト名の API に、要求を送る

import client/platform/gif_file.{type GifFile}
import gleam/dynamic/decode
import gleam/json

pub type Answer {
  Answered(status: Int, body: String)
  /// 1 日に使える回数を超えたので、API に届く前に、Cloudflare が断った。日本時間の 9 時に戻る
  RequestLimitReached
  /// つながらないか、時間が切れたか、ほかの URL に移されたか、本文を最後まで読めない
  Unreachable
}

pub fn get(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("GET", path, find_limit(on_answered))
}

pub fn post(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("POST", path, find_limit(on_answered))
}

pub fn delete(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("DELETE", path, find_limit(on_answered))
}

pub fn post_gif(
  path: String,
  gif: GifFile,
  timeout_seconds timeout_seconds: Int,
  on_answered on_answered: fn(Answer) -> Nil,
) -> Nil {
  send_gif(path, gif, timeout_seconds, find_limit(on_answered))
}

// 429 は、ほかの理由で断られたときにも返るので、Cloudflare のエラーの番号で見分ける。
// 番号を読めなければ、上限とはみなさない
fn find_limit(on_answered: fn(Answer) -> Nil) -> fn(Answer) -> Nil {
  fn(answer) {
    on_answered(case answer {
      Answered(status: 429, body:) ->
        case json.parse(body, decode.at(["error_code"], decode.int)) {
          Ok(1027) -> RequestLimitReached
          Ok(_) | Error(_) -> answer
        }
      Answered(..) | RequestLimitReached | Unreachable -> answer
    })
  }
}

@external(javascript, "./api.ts", "send")
@internal
pub fn send(method: String, path: String, on_answered: fn(Answer) -> Nil) -> Nil

@external(javascript, "./api.ts", "sendGif")
@internal
pub fn send_gif(
  path: String,
  gif: GifFile,
  timeout_seconds: Int,
  on_answered: fn(Answer) -> Nil,
) -> Nil
