//// 編集の元にする画像

import client/platform/open_error.{
  type OpenError, Broken, TooManyBytes, TooManyFrames, TooManyPixels, TooNarrow,
  TooSlow, Unsupported, WorkerFailed,
}
import gleam/int
import gleam/list

pub const max_file_bytes = 30_000_000

pub const max_gif_pixels = 4_000_000

pub const max_gif_frames = 1000

pub const max_still_pixels = 50_000_000

/// 長辺が、短辺の何倍までか
pub const max_aspect_ratio = 10

pub fn check_file_size(bytes: Int) -> Result(Nil, OpenError) {
  case bytes > max_file_bytes {
    True -> Error(TooManyBytes)
    False -> Ok(Nil)
  }
}

pub fn describe_error(error: OpenError) -> String {
  case error {
    Unsupported -> "この形式には対応していません。GIF、PNG、JPEG、WebP のいずれかを選択してください。"
    Broken -> "ファイルが壊れているため、読み込めませんでした。"
    TooManyBytes ->
      "ファイルが大きすぎます。"
      <> int.to_string(max_file_bytes / 1_000_000)
      <> " MB 以下の画像を選択してください。"
    TooManyPixels ->
      "画像の縦横のサイズが大きすぎます。GIF は "
      <> int.to_string(max_gif_pixels / 10_000)
      <> " 万画素、静止画は "
      <> int.to_string(max_still_pixels / 10_000)
      <> " 万画素まで対応しています。"
    TooManyFrames ->
      "GIF のフレーム数が多すぎます。" <> int.to_string(max_gif_frames) <> " フレームまで対応しています。"
    TooNarrow ->
      "画像が細長すぎます。長い辺が短い辺の "
      <> int.to_string(max_aspect_ratio)
      <> " 倍以下の画像を選択してください。"
    TooSlow -> "読み込みに時間がかかりすぎたため、中止しました。サイズの小さい画像を選択してください。"
    WorkerFailed -> "画像を読み込む準備ができませんでした。ページを再読み込みしてください。"
  }
}

/// 静止画から作る GIF の長さ（1/100 秒）
pub const still_length = 240

pub opaque type Animation {
  Animation(delays: List(Int))
}

/// コマが 1 つだけなら、動かないので Error を返す。delays は、ファイルに書かれたコマの時間（1/100 秒）
pub fn new_animation(delays: List(Int)) -> Result(Animation, Nil) {
  case delays {
    [] | [_] -> Error(Nil)
    _ -> Ok(Animation(list.map(delays, read_delay)))
  }
}

// ブラウザは、0 と 1 を 10 として再生する
fn read_delay(delay: Int) -> Int {
  case delay <= 1 {
    True -> 10
    False -> delay
  }
}

/// コマごとの時間（1/100 秒）
pub fn delays(animation: Animation) -> List(Int) {
  animation.delays
}

pub fn next_frame(animation: Animation, index: Int) -> Int {
  case index + 1 < list.length(animation.delays) {
    True -> index + 1
    False -> 0
  }
}

/// コマを表示する時間（1/100 秒）
pub fn frame_time(animation: Animation, index: Int) -> Int {
  animation.delays |> list.drop(index) |> list.take(1) |> int.sum
}

/// コマが始まる時刻（1/100 秒）
pub fn start_time(animation: Animation, index: Int) -> Int {
  animation.delays |> list.take(index) |> int.sum
}

/// 全体の長さ（1/100 秒）
pub fn length(animation: Animation) -> Int {
  int.sum(animation.delays)
}
