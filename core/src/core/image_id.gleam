//// 画像の ID。小文字の英字と数字で 26 文字

import gleam/int
import gleam/list
import gleam/string

pub opaque type ImageId {
  ImageId(text: String)
}

const length = 26

const letters = "abcdefghijklmnopqrstuvwxyz0123456789"

/// random_byte は、0 から 255 までの、推測できない乱数を返す関数。1 文字に 5 ビットを使うので、全部で 130 ビットになる
pub fn create(random_byte: fn() -> Int) -> ImageId {
  let text =
    list.repeat(Nil, length)
    |> list.map(fn(_) {
      string.slice(letters, int.bitwise_and(random_byte(), 31), 1)
    })
    |> string.concat
  ImageId(text:)
}

pub fn parse(text: String) -> Result(ImageId, Nil) {
  // 長い文字列を 1 文字ずつに分けないように、先に長さを見る
  let is_valid =
    string.code_unit_size(text) == length
    && list.all(string.to_graphemes(text), string.contains(letters, _))
  case is_valid {
    True -> Ok(ImageId(text:))
    False -> Error(Nil)
  }
}

pub fn to_string(id: ImageId) -> String {
  id.text
}
