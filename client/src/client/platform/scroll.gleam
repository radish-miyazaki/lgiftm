//// 画面に見えている範囲

import lustre/effect.{type Effect}

/// 画面を替えた後に、id の要素が見える所まで動かす。フォーカスは移さない
pub fn show(id: String) -> Effect(message) {
  use _, _ <- effect.before_paint
  do_show(id)
}

@external(javascript, "./scroll.ts", "show")
@internal
pub fn do_show(id: String) -> Nil
