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

pub fn fit_preview_test() {
  assert output.fit_preview(4000, 3000) == #(480, 360)
  assert output.fit_preview(3000, 4000) == #(360, 480)
  assert output.fit_preview(480, 100) == #(480, 100)
  assert output.fit_preview(300, 200) == #(300, 200)
  // 小さい画像は広げる
  assert output.fit_preview(120, 60) == #(240, 120)
  // 割り切れなければ、近いほうに丸める
  assert output.fit_preview(1000, 333) == #(480, 160)
}
