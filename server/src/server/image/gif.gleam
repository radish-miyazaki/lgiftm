//// アップロードされた GIF の幅、高さ、コマ、ブロックの並びを、先頭から範囲ごとに確かめる

import core/limit
import gleam/bit_array
import gleam/int
import gleam/list
import gleam/result

/// 確かめ終わった GIF。finish だけが作る
pub opaque type Gif {
  Gif(width: Int, height: Int, frame_count: Int)
}

pub type GifError {
  /// GIF89a のシグネチャがない
  NotGif
  /// トレーラーまで読めない
  Truncated
  /// トレーラーより後ろにバイトがある
  TrailingData
  /// エディタが書き出すブロックの並びと違う。offset は、違っていたバイトの位置
  UnexpectedByte(offset: Int)
  /// 論理画面に収まらないか、幅か高さが 0 のコマ。index は 0 から数える
  InvalidFrameArea(index: Int)
  InvalidDimensions(width: Int, height: Int)
  NoFrames
  TooManyFrames
}

/// 範囲をまたいで引き継ぐ、確かめ終わったところまでの値。
/// offset は、次に読む位置。is_in_image なら、そこは画像データのサブブロックの先頭
pub type Progress {
  Progress(
    offset: Int,
    width: Int,
    height: Int,
    frame_count: Int,
    is_in_image: Bool,
  )
}

/// 読む前の値
pub const start =
  Progress(offset: 0, width: 0, height: 0, frame_count: 0, is_in_image: False)

/// 範囲を読んだ結果。Result の中身は、TypeScript の実装と型が違っても見つからないので、専用の型にする
@internal
pub type Reading {
  /// 読んだだけの値。上限も、コマの位置も確かめていない
  Section(next: Progress, frames: List(Frame))
  Invalid(reason: GifError)
}

@internal
pub type Frame {
  Frame(x: Int, y: Int, width: Int, height: Int)
}

/// progress の位置から始まる範囲を確かめ、次の範囲に引き継ぐ値を返す。
/// 値の offset が file_size になれば、最後まで確かめ終わっている。
/// 最後でない範囲には、コマの先頭から、カラーテーブルと画像データの最初の 1 バイトまでが収まる長さが要る。
/// file_size は、ファイル全体の長さ。上限は確かめないので、呼ぶ前に limit.check_gif_size を通す
pub fn check_range(
  bytes: BitArray,
  progress: Progress,
  file_size: Int,
) -> Result(Progress, GifError) {
  case read(bytes, progress, file_size, limit.max_gif_frames) {
    Invalid(reason:) -> Error(reason)
    Section(next:, frames:) -> {
      use _ <- result.try(check_dimensions(next.width, next.height))
      use _ <- result.map(check_frame_areas(frames, progress.frame_count, next))
      next
    }
  }
}

/// 最後まで確かめ終わった値から、GIF を作る
pub fn finish(progress: Progress, file_size: Int) -> Result(Gif, GifError) {
  let Progress(offset:, width:, height:, frame_count:, ..) = progress
  case frame_count {
    _ if offset != file_size -> Error(Truncated)
    0 -> Error(NoFrames)
    _ -> Ok(Gif(width:, height:, frame_count:))
  }
}

/// ファイル全体を 1 つの範囲として確かめる
pub fn check(bytes: BitArray) -> Result(Gif, GifError) {
  let file_size = bit_array.byte_size(bytes)
  use progress <- result.try(check_range(bytes, start, file_size))
  finish(progress, file_size)
}

pub fn width(gif: Gif) -> Int {
  gif.width
}

pub fn height(gif: Gif) -> Int {
  gif.height
}

pub fn frame_count(gif: Gif) -> Int {
  gif.frame_count
}

/// ログに書く文
pub fn describe(error: GifError) -> String {
  case error {
    NotGif -> "GIF89a で始まらない"
    Truncated -> "途中で終わっている"
    TrailingData -> "終わりの後ろに、余分なデータがある"
    UnexpectedByte(offset:) ->
      "位置 " <> int.to_string(offset) <> " のバイトが、書き出す形と違う"
    InvalidFrameArea(index:) ->
      "0 から数えて " <> int.to_string(index) <> " 番目のコマが、画面に収まらない"
    InvalidDimensions(width:, height:) ->
      "大きさが範囲の外: " <> int.to_string(width) <> "×" <> int.to_string(height)
    NoFrames -> "コマがない"
    TooManyFrames -> "コマが多すぎる"
  }
}

fn check_dimensions(width: Int, height: Int) -> Result(Nil, GifError) {
  let is_allowed = fn(side) {
    side >= limit.min_gif_side && side <= limit.max_gif_side
  }
  case is_allowed(width) && is_allowed(height) {
    True -> Ok(Nil)
    False -> Error(InvalidDimensions(width:, height:))
  }
}

fn check_frame_areas(
  frames: List(Frame),
  first_index: Int,
  screen: Progress,
) -> Result(Nil, GifError) {
  frames
  |> list.index_map(fn(frame, index) { #(frame, first_index + index) })
  |> list.try_each(fn(indexed) {
    let #(frame, index) = indexed
    let is_inside =
      frame.width > 0
      && frame.height > 0
      && frame.x + frame.width <= screen.width
      && frame.y + frame.height <= screen.height
    case is_inside {
      True -> Ok(Nil)
      False -> Error(InvalidFrameArea(index:))
    }
  })
}

/// progress の続きから、ブロックの並びを読む。
/// 小さいコマを大量に並べたファイルで時間を使わないように、コマが max_frames を超えたら、残りは読まない。
/// 遅延時間、LZW の最小符号サイズ、フラグの予約ビットなど、並びに関わらない値は見ない
@external(javascript, "../gif_ffi.ts", "read")
@internal
pub fn read(
  bytes: BitArray,
  progress: Progress,
  file_size: Int,
  max_frames: Int,
) -> Reading
