import core/image_id
import gleam/list
import gleam/result
import server/image

const id = "abcdefghijklmnopqrstuvwx01"

const path = "/i/abcdefghijklmnopqrstuvwx01.gif"

const key = "i/abcdefghijklmnopqrstuvwx01.gif"

pub fn the_key_is_the_path_test() {
  assert image_id.parse(id) |> result.map(image.key) == Ok(key)
  assert "/" <> key == path
}

pub fn url_test() {
  assert image_id.parse(id) |> result.map(image.url("https://img.example", _))
    == Ok("https://img.example" <> path)
}

pub fn reads_only_with_get_and_head_test() {
  assert image.route("GET", path, "") == image.Get(key:)
  assert image.route("HEAD", path, "") == image.Head(key:)
  use method <- list.each(["POST", "PUT", "DELETE", "OPTIONS", "get", ""])
  assert image.route(method, path, "") == image.NotFound
}

pub fn rejects_other_urls_test() {
  assert image.route("GET", path, "?a=1") == image.NotFound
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
  assert image.route("GET", path, "") == image.NotFound
}
