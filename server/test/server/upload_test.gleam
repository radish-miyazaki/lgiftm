import core/limit
import server/upload

pub fn accepts_declared_size_up_to_the_limit_test() {
  assert upload.check_declared_size(limit.max_gif_bytes) == Ok(Nil)
}

pub fn rejects_declared_size_with_the_reason_test() {
  let bytes = limit.max_gif_bytes + 1
  assert upload.check_declared_size(bytes) == Error(limit.TooLarge(bytes:))
  assert upload.check_declared_size(0) == Error(limit.Empty)
}
