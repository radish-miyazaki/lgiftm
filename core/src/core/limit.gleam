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

/// GIF の幅と高さの下限（px）
pub const min_gif_side = 16

/// GIF の幅と高さの上限（px）
pub const max_gif_side = 640

pub const max_gif_frames = 300
