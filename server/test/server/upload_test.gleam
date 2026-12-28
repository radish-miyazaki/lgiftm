import core/limit
import gleam/result
import server/gif
import server/upload

pub fn check_size_test() {
  let too_large = limit.max_gif_bytes + 1
  assert upload.check_size(limit.max_gif_bytes) == Ok(Nil)
  assert upload.check_size(too_large)
    == Error(upload.InvalidSize(limit.TooLarge(bytes: too_large)))
  assert upload.check_size(0) == Error(upload.InvalidSize(limit.Empty))
}

pub fn check_reports_the_size_before_the_format_test() {
  let too_large = limit.max_gif_bytes + 1
  assert upload.check(<<>>) == Error(upload.InvalidSize(limit.Empty))
  assert upload.check(<<0:size({ too_large * 8 })>>)
    == Error(upload.InvalidSize(limit.TooLarge(bytes: too_large)))
  assert upload.check(<<"text">>) == Error(upload.InvalidGif(gif.NotGif))
}

pub fn check_returns_the_gif_test() {
  let bytes = <<
    "GIF89a", 16:16-little, 16:16-little, 0, 0, 0, 0x21, 0xff, 11, "NETSCAPE2.0",
    3, 1, 0, 0, 0, 0x21, 0xf9, 4, 4, 5:16-little, 0, 0, 0x2c, 0:32, 16:16-little,
    16:16-little, 0, 2, 2, 0x4c, 1, 0, 0x3b,
  >>
  assert upload.check(bytes) |> result.map(gif.frame_count) == Ok(1)
}
