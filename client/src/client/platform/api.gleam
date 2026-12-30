//// 画面と同じホスト名の API に、要求を送る

import client/platform/gif_file.{type GifFile}

pub type Answer {
  Answered(status: Int, body: String)
  /// つながらないか、時間が切れたか、ほかの URL に移されたか、本文を最後まで読めない
  Unreachable
}

pub fn get(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("GET", path, on_answered)
}

pub fn post(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("POST", path, on_answered)
}

pub fn delete(path: String, on_answered: fn(Answer) -> Nil) -> Nil {
  send("DELETE", path, on_answered)
}

@external(javascript, "./api.ts", "send")
@internal
pub fn send(method: String, path: String, on_answered: fn(Answer) -> Nil) -> Nil

@external(javascript, "./api.ts", "postGif")
pub fn post_gif(
  path: String,
  gif: GifFile,
  timeout_seconds timeout_seconds: Int,
  on_answered on_answered: fn(Answer) -> Nil,
) -> Nil
