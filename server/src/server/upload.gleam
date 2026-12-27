import core/limit

/// 本文を読む前に、申告された長さだけで拒否できるものを拒否する。
/// 申告は偽れるので、通っても、読んだ後の容量は別に確かめる
pub fn check_declared_size(
  content_length: Int,
) -> Result(Nil, limit.GifSizeError) {
  limit.check_gif_size(content_length)
}
