import core/limits
import server/upload

pub fn declared_length_test() {
  assert upload.may_accept(limits.max_gif_bytes)
  assert !upload.may_accept(limits.max_gif_bytes + 1)
}
