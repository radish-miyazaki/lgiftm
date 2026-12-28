//// 編集の元にする画像

import gleam/int
import gleam/list

pub const max_file_bytes = 30_000_000

pub const max_gif_pixels = 4_000_000

pub const max_gif_frames = 1000

pub const max_still_pixels = 50_000_000

/// 長辺が、短辺の何倍までか
pub const max_aspect_ratio = 10

pub type OpenError {
  Unsupported
  Broken
  TooManyBytes
  TooManyPixels
  TooManyFrames
  TooNarrow
  /// 決めた時間の内に終わらない
  TooSlow
  /// 画像を読む Web Worker を、読み込めないか、動かせない
  WorkerFailed
}

pub fn check_file_size(bytes: Int) -> Result(Nil, OpenError) {
  case bytes > max_file_bytes {
    True -> Error(TooManyBytes)
    False -> Ok(Nil)
  }
}

pub fn describe_error(error: OpenError) -> String {
  case error {
    Unsupported -> "この形式には対応していません。GIF、PNG、JPEG、WebP のどれかを選んでください。"
    Broken -> "ファイルが壊れているので、開けませんでした。"
    TooManyBytes ->
      "ファイルが大きすぎます。"
      <> int.to_string(max_file_bytes / 1_000_000)
      <> "MB までの画像を選んでください。"
    TooManyPixels ->
      "画像の縦と横が大きすぎます。GIF は "
      <> int.to_string(max_gif_pixels / 10_000)
      <> " 万画素、静止画は "
      <> int.to_string(max_still_pixels / 10_000)
      <> " 万画素まで開けます。"
    TooManyFrames ->
      "GIF のコマが多すぎます。" <> int.to_string(max_gif_frames) <> " コマまで開けます。"
    TooNarrow ->
      "画像が細長すぎます。長い辺が短い辺の "
      <> int.to_string(max_aspect_ratio)
      <> " 倍までの画像を選んでください。"
    TooSlow -> "時間がかかりすぎたので、読み込みをやめました。もっと小さい画像を選んでください。"
    WorkerFailed -> "画像を開く準備ができませんでした。このページを読み込み直してください。"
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
