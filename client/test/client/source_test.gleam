import client/platform/open_error
import client/source
import gleam/list

pub fn check_file_size_test() {
  let limit = source.max_file_bytes
  assert source.check_file_size(limit) == Ok(Nil)
  assert source.check_file_size(limit + 1) == Error(open_error.TooManyBytes)
}

pub fn describe_error_test() {
  use #(error, detail) <- list.each([
    #(open_error.Unsupported, "対応していない形式です。GIF、PNG、JPEG、WebP を選択してください。"),
    #(open_error.Broken, "ファイルが壊れています。"),
    #(open_error.TooManyBytes, "30 MB 以下の画像を選択してください。"),
    #(open_error.TooManyPixels, "GIF は 400 万画素、静止画は 5000 万画素まで対応しています。"),
    #(open_error.TooManyFrames, "GIF は 1000 フレームまで対応しています。"),
    #(open_error.TooNarrow, "長い辺が短い辺の 10 倍以下の画像を選択してください。"),
    #(open_error.TooSlow, "時間がかかりすぎたため、中止しました。サイズの小さい画像を選択してください。"),
    #(open_error.WorkerFailed, "ページを再読み込みしてください。"),
  ])
  assert source.describe_error(error) == detail
}

pub fn still_image_is_not_animation_test() {
  assert source.new_animation([]) == Error(Nil)
  assert source.new_animation([10]) == Error(Nil)
}

pub fn animation_test() {
  let assert Ok(animation) = source.new_animation([0, 1, 2, 150])
  // 0 と 1 は、10 として再生する
  assert source.length(animation) == 172
  assert source.frame_time(animation, 0) == 10
  assert source.frame_time(animation, 2) == 2
  assert source.start_time(animation, 0) == 0
  assert source.start_time(animation, 3) == 22
  assert source.next_frame(animation, 2) == 3
  assert source.next_frame(animation, 3) == 0
}
