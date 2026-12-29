import core/image_id
import gleam/list
import gleam/result

pub fn keeps_a_valid_id_test() {
  let text = "abcdefghijklmnopqrstuvwxyz"
  assert image_id.parse(text) |> result.map(image_id.to_string) == Ok(text)
  let digits = "01234567890123456789012345"
  assert image_id.parse(digits) |> result.map(image_id.to_string) == Ok(digits)
}

pub fn rejects_other_texts_test() {
  use text <- list.each([
    "",
    // 25 文字と 27 文字
    "abcdefghijklmnopqrstuvwxy",
    "abcdefghijklmnopqrstuvwxyz0",
    "Abcdefghijklmnopqrstuvwxyz",
    "abcdefghijklm/opqrstuvwxyz",
    "abcdefghijklm.opqrstuvwxyz",
    "abcdefghijklmnopqrstuvwxy\n",
    "あbcdefghijklmnopqrstuvwxyz",
  ])
  assert image_id.parse(text) == Error(Nil)
}

pub fn create_test() {
  let create = fn(byte) { image_id.create(fn() { byte }) |> image_id.to_string }
  assert create(0) == "aaaaaaaaaaaaaaaaaaaaaaaaaa"
  assert create(25) == "zzzzzzzzzzzzzzzzzzzzzzzzzz"
  assert create(31) == "55555555555555555555555555"
  assert create(32) == create(0)
  assert create(255) == create(31)
  assert image_id.parse(create(255)) |> result.map(image_id.to_string)
    == Ok(create(255))
}
