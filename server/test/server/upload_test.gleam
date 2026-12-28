import core/limit
import server/upload

pub fn check_size_test() {
  let too_large = limit.max_gif_bytes + 1
  assert upload.check_size(limit.max_gif_bytes) == Ok(Nil)
  assert upload.check_size(too_large)
    == Error(upload.InvalidSize(limit.TooLarge(bytes: too_large)))
  assert upload.check_size(0) == Error(upload.InvalidSize(limit.Empty))
}
