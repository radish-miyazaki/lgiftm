import gleam/bit_array
import gleam/list
import gleam/string
import server/platform/promise
import server/platform/secret

pub fn create_test() {
  let value = secret.create()
  assert string.length(value) == 43
  let assert Ok(bytes) = bit_array.base64_url_decode(value)
  assert bit_array.byte_size(bytes) == 32
  assert secret.create() != value
}

// 5000 回くり返して、0 から 255 までが 1 回以上出ることを見る
pub fn create_byte_test() {
  let bytes =
    list.repeat(Nil, 5000)
    |> list.map(fn(_) { secret.create_byte() })
    |> list.unique
  assert list.length(bytes) == 256
  assert list.all(bytes, fn(byte) { byte >= 0 && byte <= 255 })
}

// RFC 7636 の付録 B の例
pub fn hash_test() {
  use hash <- promise.map(secret.hash(
    "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  ))
  assert hash == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
}
