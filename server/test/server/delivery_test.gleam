import core/image_id
import gleam/list
import gleam/option.{None, Some}
import gleam/result
import gleam/string
import server/delivery

const id = "abcdefghijklmnopqrstuvwx01"

const path = "/i/abcdefghijklmnopqrstuvwx01.gif"

const key = "i/abcdefghijklmnopqrstuvwx01.gif"

pub fn the_key_is_the_path_test() {
  assert image_id.parse(id) |> result.map(delivery.key) == Ok(key)
  assert "/" <> key == path
}

pub fn url_test() {
  assert image_id.parse(id)
    |> result.map(delivery.url("https://img.example", _))
    == Ok("https://img.example" <> path)
}

pub fn reads_only_with_get_and_head_test() {
  assert delivery.route("GET", path, "") == delivery.Get(key:)
  assert delivery.route("HEAD", path, "") == delivery.Head(key:)
  use method <- list.each(["POST", "PUT", "DELETE", "OPTIONS", "get", ""])
  assert delivery.route(method, path, "") == delivery.NotFound
}

pub fn rejects_other_urls_test() {
  assert delivery.route("GET", path, "?a=1") == delivery.NotFound
  use path <- list.each([
    "/",
    "/i/",
    "/i/.gif",
    "/i.gif",
    "/abcdefghijklmnopqrstuvwx01.gif",
    "/i/abcdefghijklmnopqrstuvwx01",
    "/i/abcdefghijklmnopqrstuvwx01.png",
    "/i/abcdefghijklmnopqrstuvwx01.gif/",
    "/i/abcdefghijklmnopqrstuvwx0.gif",
    "/i/ABCDEFGHIJKLMNOPQRSTUVWX01.gif",
    "/i/i/abcdefghijklmnopqrstuvwx01.gif",
    "/i/%61bcdefghijklmnopqrstuvwx01.gif",
  ])
  assert delivery.route("GET", path, "") == delivery.NotFound
}

pub fn if_none_match_is_read_test() {
  let accepted = [
    "*",
    "\"\"",
    "W/\"\"",
    "\"!#~\"",
    "\"a\",\"b\"",
    "\"a\" \t,\t W/\"b\"",
    // ちょうど上限の長さと、その近くで ETag が多いもの
    "\"" <> string.repeat("a", 1022) <> "\"",
    list.repeat("\"a\"", 256) |> string.join(","),
  ]
  let read = fn(value) { delivery.etags(Some(value)) }
  assert list.filter(accepted, fn(value) { read(value) != Some(value) }) == []
  let rejected = [
    "",
    "\"",
    "a",
    "**",
    "*, \"a\"",
    "w/\"a\"",
    "W/W/\"a\"",
    "\"a b\"",
    "\"a b\",\"c\"",
    "\"\u{7f}\"",
    "\"é\"",
    " \"a\"",
    "\"a\" ",
    "\"a\",",
    "\"a\"\"b\"",
    "\"a\",,\"b\"",
    "\"a\",W/ \"b\"",
    "\"a\"\u{b},\"b\"",
    // 形は正しいが、上限より 1 文字だけ長い
    "\"" <> string.repeat("a", 1023) <> "\"",
  ]
  assert list.filter(rejected, fn(value) { read(value) != None }) == []
  assert delivery.etags(None) == None
}
