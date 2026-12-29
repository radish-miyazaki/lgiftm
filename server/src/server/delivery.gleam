//// 公開中の画像を、R2 から返す。画像の URL と、R2 のキーも決める

import core/image_id.{type ImageId}
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/string
import server/platform/http.{type Reply, type Request, type Response, Reply}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{
  type Object, type ReadOnlyBucket, NoObject, Opened, Unchanged,
}

// 保存した画像を確かめ直すブラウザは、その画像の ETag を 1 つ送る。R2 の ETag は、W/ を付けても 36 文字なので、
// 20 個以上を並べた値まで読める
const max_if_none_match_length = 1024

pub fn key(id: ImageId) -> String {
  "i/" <> image_id.to_string(id) <> ".gif"
}

/// origin は、画像の URL の、スキームとホスト名
pub fn url(origin: String, id: ImageId) -> String {
  origin <> "/" <> key(id)
}

@internal
pub type Action {
  Get(key: String)
  Head(key: String)
  NotFound
}

/// query は、先頭の ? を含む。ないときは空
@internal
pub fn route(method: String, path: String, query: String) -> Action {
  case method, parse_path(path), query {
    "GET", Ok(id), "" -> Get(key: key(id))
    "HEAD", Ok(id), "" -> Head(key: key(id))
    _, _, _ -> NotFound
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

/// 画像の本文は、R2 から読みながら送る
pub fn serve(request: Request, images: ReadOnlyBucket) -> Promise(Response) {
  case route(http.method(request), http.path(request), http.search(request)) {
    Get(key:) -> {
      let if_none_match = etags(http.header(request, "if-none-match"))
      use download <- promise.map(r2.download(images, key, if_none_match:))
      case download {
        Ok(Opened(object:, body:)) ->
          http.stream(image_reply(200, object), body)
        Ok(Unchanged(object:)) -> http.to_response(image_reply(304, object))
        Ok(NoObject) -> http.to_response(http.reply(404))
        Error(reason) -> fail(reason)
      }
    }
    Head(key:) -> {
      use found <- promise.map(r2.find_object(images, key))
      case found {
        Ok(Some(object)) ->
          image_reply(200, object)
          |> http.with_header("content-length", int.to_string(object.size))
          |> http.to_response
        Ok(None) -> http.to_response(http.reply(404))
        Error(reason) -> fail(reason)
      }
    }
    NotFound -> promise.resolve(http.to_response(http.reply(404)))
  }
}

fn image_reply(status: Int, object: Object) -> Reply {
  let headers = [
    #("cache-control", "public, max-age=86400"),
    #("content-security-policy", "default-src 'none'; sandbox"),
    #("content-type", "image/gif"),
    #("etag", object.http_etag),
    #("x-content-type-options", "nosniff"),
  ]
  Reply(status:, headers:, body: "")
}

fn fail(reason: String) -> Response {
  log.error("R2 から画像を読めない", reason)
  http.to_response(http.reply(503))
}

/// 形の崩れた If-None-Match を渡すと、R2 が例外を投げるので、ないものとして扱う。
/// 長い値も、形を調べる手間を省くために、ないものとして扱う
@internal
pub fn etags(header: Option(String)) -> Option(String) {
  use value <- option.then(header)
  let is_short = string.code_unit_size(value) <= max_if_none_match_length
  case is_short && is_etags(value) {
    True -> Some(value)
    False -> None
  }
}

// 「"…"」か「W/"…"」をカンマで並べたもの、または「*」か
fn is_etags(value: String) -> Bool {
  case value, string.split(value, on: "\"") {
    "*", _ -> True
    _, ["", ..rest] | _, ["W/", ..rest] -> are_quoted(rest)
    _, _ -> False
  }
}

// parts は、最初の引用符の後ろを、引用符で分けたもの。ETag の中身と、次の ETag までの間が、交互に並ぶ
fn are_quoted(parts: List(String)) -> Bool {
  case parts {
    [etag, ""] -> is_etag_text(etag)
    [etag, between, ..rest] ->
      case is_etag_text(etag) && is_separator(between) {
        True -> are_quoted(rest)
        False -> False
      }
    [] | [_] -> False
  }
}

fn is_etag_text(text: String) -> Bool {
  use codepoint <- list.all(string.to_utf_codepoints(text))
  let code = string.utf_codepoint_to_int(codepoint)
  0x21 <= code && code <= 0x7e
}

fn is_separator(text: String) -> Bool {
  case trim_blanks(text) {
    "," <> next ->
      case trim_blanks(next) {
        "" | "W/" -> True
        _ -> False
      }
    _ -> False
  }
}

fn trim_blanks(text: String) -> String {
  case text {
    " " <> rest | "\t" <> rest -> trim_blanks(rest)
    _ -> text
  }
}
