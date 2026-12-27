/// 発行できる GIF の容量（バイト）
pub const max_gif_bytes = 5_000_000

pub fn fits(bytes: Int) -> Bool {
  bytes > 0 && bytes <= max_gif_bytes
}
