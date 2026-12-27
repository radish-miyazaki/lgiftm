import core/limit
import gleam/bit_array

/// 書き出した GIF を発行できる容量かを、送る前に確かめる
pub fn check_size(gif: BitArray) -> Result(Nil, limit.GifSizeError) {
  gif |> bit_array.byte_size |> limit.check_gif_size
}
