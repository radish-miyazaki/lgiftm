import core/limits

/// 本文を読む前に、申告された長さだけで断れるかを見る
pub fn may_accept(content_length: Int) -> Bool {
  limits.fits(content_length)
}
