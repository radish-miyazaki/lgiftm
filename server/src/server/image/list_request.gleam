//// 一覧の要求に答える

import core/image_id
import core/phrase
import gleam/json.{type Json}
import gleam/option.{type Option, None, Some}
import gleam/result
import server/delivery
import server/image/list.{type Cursor, type Image, type Page, Image, Page}
import server/platform/d1.{type Database}
import server/platform/http.{type Reply, type Request}
import server/platform/log
import server/platform/promise.{type Promise}

/// account_id がログインしているアカウントだと確かめてから呼ぶ。
/// 続きを読む位置（after）は、URL の引数で受け取る。image_origin は、画像の URL の、スキームとホスト名
pub fn list(
  request: Request,
  account_id: Int,
  database: Database,
  image_origin: String,
) -> Promise(Reply) {
  case read_cursor(request) {
    Error(Nil) -> promise.resolve(http.reply(400))
    Ok(cursor) -> {
      use page <- promise.map(list.list(database, account_id, after: cursor))
      case page {
        Ok(page) -> http.json_reply(page_to_json(page, image_origin))
        Error(error) -> {
          log.error("一覧を読めない", list.describe(error))
          http.reply(500)
        }
      }
    }
  }
}

fn read_cursor(request: Request) -> Result(Option(Cursor), Nil) {
  case http.has_query(request, "after") {
    False -> Ok(None)
    True ->
      http.query(request, "after") |> list.parse_cursor |> result.map(Some)
  }
}

fn page_to_json(page: Page, image_origin: String) -> Json {
  let Page(images:, next:) = page
  let cursor_to_json = fn(cursor) { json.string(list.cursor_to_string(cursor)) }
  json.object([
    #("images", json.array(images, image_to_json(_, image_origin))),
    #("next", json.nullable(next, cursor_to_json)),
  ])
}

fn image_to_json(listed: Image, image_origin: String) -> Json {
  let Image(id:, phrase:, published_at:, is_stopped:) = listed
  json.object([
    #("id", json.string(image_id.to_string(id))),
    #("url", json.string(delivery.url(image_origin, id))),
    #("phrase", json.string(phrase.to_name(phrase))),
    #("published_at", json.int(published_at)),
    #("is_stopped", json.bool(is_stopped)),
  ])
}
