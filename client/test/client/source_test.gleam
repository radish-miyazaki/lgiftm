import client/platform/open_error
import client/source

pub fn check_file_size_test() {
  let limit = source.max_file_bytes
  assert source.check_file_size(limit) == Ok(Nil)
  assert source.check_file_size(limit + 1) == Error(open_error.TooManyBytes)
}

pub fn describe_error_shows_limit_test() {
  assert source.describe_error(open_error.TooManyBytes)
    == "ファイルが大きすぎます。30 MB 以下の画像を選択してください。"
  assert source.describe_error(open_error.TooManyPixels)
    == "画像の縦横のサイズが大きすぎます。GIF は 400 万画素、静止画は 5000 万画素まで対応しています。"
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
