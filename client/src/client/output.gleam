import core/limit
import gleam/bit_array
import gleam/int

/// 書き出した GIF を発行できる容量かを、送る前に確かめる
pub fn check_size(gif: BitArray) -> Result(Nil, limit.GifSizeError) {
  gif |> bit_array.byte_size |> limit.check_gif_size
}

const min_long_side = 240

const preview_long_side = 480

/// プレビューの幅と高さ。元の画像より大きくはしないが、小さすぎる画像は広げる
pub fn fit_preview(width: Int, height: Int) -> #(Int, Int) {
  let long_side = int.max(width, height)
  let to = int.clamp(long_side, min: min_long_side, max: preview_long_side)
  let scale = fn(side) {
    int.max(1, { side * to * 2 + long_side } / { long_side * 2 })
  }
  #(scale(width), scale(height))
}
