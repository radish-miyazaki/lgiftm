//// 本人が発行した画像の一覧

import core/image_id.{type ImageId}
import core/phrase.{type Phrase}
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string
import server/platform/d1.{
  type BatchError, type Database, Integer, Statement, Text,
}
import server/platform/promise.{type Promise}

// 1 回に返す枚数
const page_size = 10

pub type Page {
  /// next は、続きを読む位置。続きがなければ None
  Page(images: List(Image), next: Option(Cursor))
}

pub type Image {
  /// is_stopped は、運営者が表示を止めているか。published_at は、1970 年からの秒数（UTC）
  Image(id: ImageId, phrase: Phrase, published_at: Int, is_stopped: Bool)
}

/// 前のページの、最後の画像。日時が同じ画像があるので、ID も使う
pub type Cursor {
  Cursor(published_at: Int, id: ImageId)
}

/// ブラウザに渡す形
pub fn cursor_to_string(cursor: Cursor) -> String {
  int.to_string(cursor.published_at) <> "." <> image_id.to_string(cursor.id)
}

/// cursor_to_string が作る形だけを読む
pub fn parse_cursor(text: String) -> Result(Cursor, Nil) {
  use #(published_at, id) <- result.try(string.split_once(text, on: "."))
  use published_at <- result.try(int.parse(published_at))
  use id <- result.try(image_id.parse(id))
  let cursor = Cursor(published_at:, id:)
  // int.parse は「+1」や「01」も読み、大きすぎる数は丸めるので、元の文字列に戻るかを見る
  case published_at >= 0 && cursor_to_string(cursor) == text {
    True -> Ok(cursor)
    False -> Error(Nil)
  }
}

pub type ListError {
  NotRead(error: BatchError)
  /// ID か文言の名前の形が違う。id は、D1 にある文字列のまま
  UnexpectedImage(id: String)
}

/// ログに書く文
pub fn describe(error: ListError) -> String {
  case error {
    NotRead(error:) -> d1.describe(error)
    UnexpectedImage(id:) -> id <> ": ID か文言の名前の形が違う"
  }
}

/// 新しい順に 1 ページを返す。発行の途中の画像と、削除を始めた画像は入れない
pub fn list(
  database: Database,
  account_id: Int,
  after cursor: Option(Cursor),
) -> Promise(Result(Page, ListError)) {
  let #(condition, values) = case cursor {
    None -> #("", [])
    Some(Cursor(published_at:, id:)) -> #(" AND (published_at, id) < (?2, ?3)", [
      Integer(published_at),
      Text(image_id.to_string(id)),
    ])
  }
  // 続きがあるかを知るために、1 枚多く読む。
  // 発行の途中の画像には、published_at がまだない
  let statement =
    Statement(
      "SELECT id, phrase, published_at, state <> 'published' AS is_stopped FROM images
       WHERE account_id = ?1 AND published_at IS NOT NULL AND state <> 'deleting'"
        <> condition
        <> " ORDER BY published_at DESC, id DESC LIMIT "
        <> int.to_string(page_size + 1),
      [Integer(account_id), ..values],
    )
  let decoder = decode.at([0], decode.list(row_decoder()))
  use rows <- promise.map(d1.batch(database, [statement], decoder))
  use rows <- result.try(rows |> result.map_error(NotRead))
  use images <- result.map(list.try_map(rows, to_image))
  to_page(images)
}

type Row {
  Row(id: String, phrase: String, published_at: Int, is_stopped: Bool)
}

fn row_decoder() -> Decoder(Row) {
  use id <- decode.field("id", decode.string)
  use phrase <- decode.field("phrase", decode.string)
  use published_at <- decode.field("published_at", decode.int)
  use is_stopped <- decode.field("is_stopped", d1.flag_decoder())
  decode.success(Row(id:, phrase:, published_at:, is_stopped:))
}

fn to_image(row: Row) -> Result(Image, ListError) {
  let image = {
    use id <- result.try(image_id.parse(row.id))
    use phrase <- result.map(phrase.from_name(row.phrase))
    Image(
      id:,
      phrase:,
      published_at: row.published_at,
      is_stopped: row.is_stopped,
    )
  }
  image |> result.replace_error(UnexpectedImage(id: row.id))
}

fn to_page(images: List(Image)) -> Page {
  let #(images, rest) = list.split(images, at: page_size)
  let next = case rest, list.last(images) {
    [_, ..], Ok(Image(id:, published_at:, ..)) ->
      Some(Cursor(published_at:, id:))
    _, _ -> None
  }
  Page(images:, next:)
}
