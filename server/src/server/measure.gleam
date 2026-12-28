//// GIF の保存と配信にかかる CPU 時間を測る入口。測り終えたら消す

import core/image_id.{type ImageId}
import gleam/result
import gleam/string
import server/image

pub type Action {
  Store(id: ImageId)
  /// 保存の処理の一部か、別の書き方だけを動かす
  Try(name: String, id: ImageId)
  Delete(key: String)
  Serve
  NotFound
}

/// path は、測る入口の後ろの部分。GET と HEAD のほかは、測定用の ID だけで使える
pub fn route(method: String, path: String) -> Action {
  case method, parse_slot(path) {
    "GET", _ | "HEAD", _ -> Serve
    "PUT", Ok(id) -> Store(id:)
    "DELETE", Ok(id) -> Delete(key: image.key(id))
    "POST", _ -> parse_trial(path) |> result.unwrap(NotFound)
    _, _ -> NotFound
  }
}

pub fn handle(
  action: Action,
  store store: fn(ImageId) -> a,
  try try: fn(String, ImageId) -> a,
  delete delete: fn(String) -> a,
  serve serve: fn() -> a,
  not_found not_found: fn() -> a,
) -> a {
  case action {
    Store(id:) -> store(id)
    Try(name:, id:) -> try(name, id)
    Delete(key:) -> delete(key)
    Serve -> serve()
    NotFound -> not_found()
  }
}

/// /try/<種類>/i/<ID>.gif
fn parse_trial(path: String) -> Result(Action, Nil) {
  case string.split(path, on: "/") {
    ["", "try", name, ..rest] -> {
      use id <- result.map(parse_slot("/" <> string.join(rest, with: "/")))
      Try(name:, id:)
    }
    _ -> Error(Nil)
  }
}

/// 最後の 1 文字が 0〜9 の、10 個の ID だけを受け取る
fn parse_slot(path: String) -> Result(ImageId, Nil) {
  use id <- result.try(image.parse_path(path))
  case image_id.to_string(id) {
    "measure000000000000000000" <> last ->
      case string.contains("0123456789", last) {
        True -> Ok(id)
        False -> Error(Nil)
      }
    _ -> Error(Nil)
  }
}
