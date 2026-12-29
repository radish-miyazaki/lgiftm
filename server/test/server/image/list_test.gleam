import core/image_id
import gleam/list
import gleam/result
import server/image/list as image_list

const id = "abcdefghijklmnopqrstuvwxyz"

pub fn cursor_test() {
  let assert Ok(cursor) = image_list.parse_cursor("1800000000." <> id)
  assert cursor.published_at == 1_800_000_000
  assert image_id.to_string(cursor.id) == id
  assert image_list.cursor_to_string(cursor) == "1800000000." <> id
}

pub fn invalid_cursor_test() {
  use text <- list.each([
    "",
    ".",
    id,
    "1800000000",
    "1800000000.",
    "." <> id,
    "1.5." <> id,
    "1e9." <> id,
    "x." <> id,
    "1800000000." <> id <> ".",
    "1800000000.' OR 1 = 1 --",
  ])
  assert image_list.parse_cursor(text) |> result.is_error
}
