//// クリップボード

import lustre/effect.{type Effect}

/// ボタンを押した処理の中で使う。ブラウザが許さなければ、on_failed を送る。
/// 結果が届く前にもう一度使うと、最後の分の結果だけを送る
pub fn copy(
  text: String,
  on_copied on_copied: message,
  on_failed on_failed: message,
) -> Effect(message) {
  use dispatch <- effect.from
  do_copy(text, fn() { dispatch(on_copied) }, fn() { dispatch(on_failed) })
}

@external(javascript, "./clipboard.ts", "copy")
@internal
pub fn do_copy(
  text: String,
  on_copied: fn() -> Nil,
  on_failed: fn() -> Nil,
) -> Nil
