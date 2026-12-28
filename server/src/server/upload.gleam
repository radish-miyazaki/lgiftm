//// アップロードされた GIF を、保存してよいかを決める

import core/limit
import gleam/bit_array
import gleam/result
import server/gif.{type Gif}

pub type UploadError {
  InvalidSize(limit.GifSizeError)
  InvalidGif(gif.GifError)
}

/// Content-Length の値と、読んでいる途中の長さに使う。
/// Content-Length は実際の長さと違うことがあるので、読んだ長さも必ず確かめる
pub fn check_size(bytes: Int) -> Result(Nil, UploadError) {
  limit.check_gif_size(bytes) |> result.map_error(InvalidSize)
}

pub fn check(bytes: BitArray) -> Result(Gif, UploadError) {
  use _ <- result.try(check_size(bit_array.byte_size(bytes)))
  gif.check(bytes) |> result.map_error(InvalidGif)
}
