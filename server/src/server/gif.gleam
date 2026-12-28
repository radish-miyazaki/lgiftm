//// アップロードされた GIF の幅、高さ、コマ、ブロックの並びを確かめる

import core/limit
import gleam/list
import gleam/result

/// 確かめ終わった GIF。check だけが作る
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

/// ファイルから読んだだけの値。上限も、コマの位置も確かめていない
@internal
pub type Structure {
  Structure(width: Int, height: Int, frames: List(Frame))
}

@internal
pub type Frame {
  Frame(x: Int, y: Int, width: Int, height: Int)
}

/// ファイルの容量は確かめないので、呼ぶ前に limit.check_gif_size を通す
pub fn check(bytes: BitArray) -> Result(Gif, GifError) {
  use Structure(width:, height:, frames:) <- result.try(read(
    bytes,
    limit.max_gif_frames,
  ))
  use _ <- result.try(check_dimensions(width, height))
  use _ <- result.try(check_frame_areas(frames, width, height))
  case list.length(frames) {
    0 -> Error(NoFrames)
    frame_count -> Ok(Gif(width:, height:, frame_count:))
  }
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
  width: Int,
  height: Int,
) -> Result(Nil, GifError) {
  frames
  |> list.index_map(fn(frame, index) { #(frame, index) })
  |> list.try_each(fn(indexed) {
    let #(frame, index) = indexed
    let is_inside =
      frame.width > 0
      && frame.height > 0
      && frame.x + frame.width <= width
      && frame.y + frame.height <= height
    case is_inside {
      True -> Ok(Nil)
      False -> Error(InvalidFrameArea(index:))
    }
  })
}

/// ブロックの並びを読む。
/// 小さいコマを大量に並べたファイルで時間を使わないように、コマが max_frames を超えたら、残りは読まない。
/// 遅延時間、LZW の最小符号サイズ、フラグの予約ビットなど、並びに関わらない値は見ない
@external(javascript, "./gif_ffi.ts", "read")
@internal
pub fn read(bytes: BitArray, max_frames: Int) -> Result(Structure, GifError)
