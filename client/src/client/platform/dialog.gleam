//// 画面に重ねて開く dialog 要素

import lustre/effect.{type Effect}

/// 開いている間は、後ろの画面を操作できない。閉じると、フォーカスは開く前の所に戻る
pub fn open(id: String) -> Effect(message) {
  use _, _ <- effect.before_paint
  do_open(id)
}

/// 閉じると、dialog 要素に close のイベントが届く
pub fn close(id: String) -> Effect(message) {
  use _ <- effect.from
  do_close(id)
}

@external(javascript, "./dialog.ts", "open")
@internal
pub fn do_open(id: String) -> Nil

@external(javascript, "./dialog.ts", "close")
@internal
pub fn do_close(id: String) -> Nil
