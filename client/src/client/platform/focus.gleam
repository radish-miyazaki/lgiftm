//// キーボードで操作する場所

import lustre/effect.{type Effect}

/// 画面を替えた後に、フォーカスのあった要素が消えていたら、id の要素へ移す
pub fn restore(to id: String) -> Effect(message) {
  use _, _ <- effect.before_paint
  do_restore(id)
}

@external(javascript, "./focus.ts", "restore")
@internal
pub fn do_restore(id: String) -> Nil

/// 画面を替えた後に、id の要素へフォーカスを移す。要素がなければ、何もしない
pub fn move(to id: String) -> Effect(message) {
  use _, _ <- effect.before_paint
  do_move(id)
}

@external(javascript, "./focus.ts", "move")
@internal
pub fn do_move(id: String) -> Nil
