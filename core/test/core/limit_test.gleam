import core/limit

pub fn accepts_up_to_the_limit_test() {
  assert limit.check_gif_size(1) == Ok(Nil)
  assert limit.check_gif_size(limit.max_gif_bytes) == Ok(Nil)
}

pub fn rejects_empty_test() {
  assert limit.check_gif_size(0) == Error(limit.Empty)
}

pub fn rejects_too_large_with_its_size_test() {
  let bytes = limit.max_gif_bytes + 1
  assert limit.check_gif_size(bytes) == Error(limit.TooLarge(bytes:))
}
