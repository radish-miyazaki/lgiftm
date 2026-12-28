import core/image_id
import gleam/list
import gleam/string
import server/measure

const slot = "/i/measure0000000000000000009.gif"

const key = "i/measure0000000000000000009.gif"

const other = "/i/abcdefghijklmnopqrstuvwx01.gif"

pub fn stores_and_deletes_only_slots_test() {
  let assert Ok(id) = image_id.parse("measure0000000000000000009")
  assert measure.route("PUT", slot) == measure.Store(id:)
  assert measure.route("DELETE", slot) == measure.Delete(key:)
  use path <- list.each([other, "/i/measure000000000000000000a.gif", "/", ""])
  assert measure.route("PUT", path) == measure.NotFound
  assert measure.route("DELETE", path) == measure.NotFound
}

pub fn serves_any_path_test() {
  use path <- list.each([slot, other, "/i/short.gif", ""])
  assert measure.route("GET", path) == measure.Serve
  assert measure.route("HEAD", path) == measure.Serve
  assert measure.route("POST", path) == measure.NotFound
}

pub fn has_ten_slots_test() {
  use last <- list.each(string.to_graphemes(
    "0123456789abcdefghijklmnopqrstuvwxyz",
  ))
  let key = "i/measure000000000000000000" <> last <> ".gif"
  let expected = case string.contains("0123456789", last) {
    True -> measure.Delete(key:)
    False -> measure.NotFound
  }
  assert measure.route("DELETE", "/" <> key) == expected
}

pub fn tries_only_with_slots_test() {
  let assert Ok(id) = image_id.parse("measure0000000000000000009")
  assert measure.route("POST", "/try/receive" <> slot)
    == measure.Try(name: "receive", id:)
  use path <- list.each([
    slot,
    "/try/receive" <> other,
    "/try/receive",
    "/try" <> slot,
    "/try/a/b" <> slot,
    "/other/receive" <> slot,
  ])
  assert measure.route("POST", path) == measure.NotFound
}
