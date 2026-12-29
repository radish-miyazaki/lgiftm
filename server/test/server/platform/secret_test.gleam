import gleam/bit_array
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

// RFC 7636 の付録 B の例
pub fn hash_test() {
  use hash <- promise.map(secret.hash(
    "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  ))
  assert hash == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
}
