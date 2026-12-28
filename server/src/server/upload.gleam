//// アップロードされた GIF を断る理由

import core/limit
import gleam/result

pub type UploadError {
  InvalidSize(limit.GifSizeError)
  /// 届いた長さが、Content-Length と違う
  SizeMismatch
  /// 形が違う。詳しい理由は、確かめた側がログに書く
  InvalidGif
  /// 同じ ID の、別の画像がすでにある
  ImageExists
}

pub fn check_size(bytes: Int) -> Result(Nil, UploadError) {
  limit.check_gif_size(bytes) |> result.map_error(InvalidSize)
}
