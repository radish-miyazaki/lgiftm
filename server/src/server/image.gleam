//// 画像の URL と、R2 のキー

import core/image_id.{type ImageId}
import gleam/string

pub type Action {
  Get(key: String)
  Head(key: String)
  NotFound
}

pub fn key(id: ImageId) -> String {
  "i/" <> image_id.to_string(id) <> ".gif"
}

/// origin は、画像の URL の、スキームとホスト名
pub fn url(origin: String, id: ImageId) -> String {
  origin <> "/" <> key(id)
}

/// query は、先頭の ? を含む。ないときは空
pub fn route(method: String, path: String, query: String) -> Action {
  case method, parse_path(path), query {
    "GET", Ok(id), "" -> Get(key: key(id))
    "HEAD", Ok(id), "" -> Head(key: key(id))
    _, _, _ -> NotFound
  }
}

/// 種類ごとの処理を呼ぶ。種類を足すと、TypeScript の側も型が合わなくなる
pub fn handle(
  action: Action,
  get get: fn(String) -> a,
  head head: fn(String) -> a,
  not_found not_found: fn() -> a,
) -> a {
  case action {
    Get(key:) -> get(key)
    Head(key:) -> head(key)
    NotFound -> not_found()
  }
}

fn parse_path(path: String) -> Result(ImageId, Nil) {
  case path {
    "/i/" <> name ->
      case string.split_once(name, on: ".") {
        Ok(#(id, "gif")) -> image_id.parse(id)
        _ -> Error(Nil)
      }
    _ -> Error(Nil)
  }
}
