/// 発行できる GIF の容量（バイト）
pub const max_gif_bytes = 5_000_000

/// GIF を発行できない理由のうち、容量によるもの
pub type GifSizeError {
  Empty
  TooLarge(bytes: Int)
}

pub fn check_gif_size(bytes: Int) -> Result(Nil, GifSizeError) {
  case bytes {
    _ if bytes <= 0 -> Error(Empty)
    _ if bytes > max_gif_bytes -> Error(TooLarge(bytes:))
    _ -> Ok(Nil)
  }
}
