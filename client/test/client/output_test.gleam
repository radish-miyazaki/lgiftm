import client/output
import core/limit

pub fn accepts_small_gif_test() {
  assert output.check_size(<<1>>) == Ok(Nil)
}

pub fn rejects_empty_gif_test() {
  assert output.check_size(<<>>) == Error(limit.Empty)
}

pub fn rejects_too_large_gif_test() {
  let bytes = limit.max_gif_bytes + 1
  assert output.check_size(<<0:size({ bytes * 8 })>>)
    == Error(limit.TooLarge(bytes:))
}
