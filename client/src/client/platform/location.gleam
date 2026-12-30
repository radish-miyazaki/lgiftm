//// ブラウザで開いている URL を読み、書き換え、別の URL へ移る

import lustre/effect.{type Effect}

/// 引数の値を渡し、開き直しても残らないように、URL の引数を全部消す。引数がなければ、空の文字列を渡す。
/// 値から作った知らせが読み上げられるように、最初の画面を出した後に渡す
pub fn take_query(
  name: String,
  on_taken: fn(String) -> message,
) -> Effect(message) {
  use dispatch, _ <- effect.after_paint
  dispatch(on_taken(do_take_query(name)))
}

/// 画面を離れて、別の URL を開く
pub fn open(url: String) -> Effect(message) {
  use _ <- effect.from
  do_open(url)
}

/// 「戻る」で、離れる前の画面の続きが出たときに渡す
pub fn listen_restored(message: message) -> Effect(message) {
  use dispatch <- effect.from
  do_listen_restored(fn() { dispatch(message) })
}

/// ページを離れる前（閉じる、読み込み直す、別の URL へ移る）に、ブラウザに確認を出させるか。文はブラウザが決める
pub fn confirm_leaving(is_needed is_needed: Bool) -> Effect(message) {
  use _ <- effect.from
  do_confirm_leaving(is_needed)
}

@external(javascript, "./location.ts", "takeQuery")
@internal
pub fn do_take_query(name: String) -> String

@external(javascript, "./location.ts", "open")
@internal
pub fn do_open(url: String) -> Nil

@external(javascript, "./location.ts", "listenRestored")
@internal
pub fn do_listen_restored(on_restored: fn() -> Nil) -> Nil

@external(javascript, "./location.ts", "confirmLeaving")
@internal
pub fn do_confirm_leaving(is_needed: Bool) -> Nil
