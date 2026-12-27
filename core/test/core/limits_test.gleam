import core/limits

pub fn fits_up_to_the_limit_test() {
  assert limits.fits(1)
  assert limits.fits(limits.max_gif_bytes)
}

pub fn rejects_empty_and_too_large_test() {
  assert !limits.fits(0)
  assert !limits.fits(limits.max_gif_bytes + 1)
}
