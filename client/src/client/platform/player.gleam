//// 画像を開いてコマをプレビューに出し、文字を載せた GIF を作る

import client/platform/open_error.{type OpenError}
import lustre/effect.{type Effect}

@external(javascript, "./player_ffi.ts", "PickedFile")
pub type PickedFile

/// 選ばれるかドロップされたファイルを受け取る。画面を始めるときに 1 回だけ使う
pub fn listen(on_pick: fn(PickedFile) -> message) -> Effect(message) {
  use dispatch <- effect.from
  use file <- do_listen
  dispatch(on_pick(file))
}

/// 開いている途中のほかの画像は、取り消す
pub fn open(
  file: PickedFile,
  on_opened on_opened: fn(List(Int), Bool) -> message,
  on_failed on_failed: fn(OpenError) -> message,
) -> Effect(message) {
  use dispatch <- effect.from
  do_open(
    file,
    fn(delays) { dispatch(on_opened(delays, reduces_motion())) },
    fn(name) { dispatch(on_failed(open_error.from_name(name))) },
    fn(error) { dispatch(on_failed(error)) },
  )
}

pub fn cancel_opening() -> Effect(message) {
  use _ <- effect.from
  do_cancel_opening()
}

/// 前のコマが始まってから、after（1/100 秒）だけたったら、コマを出す
pub fn show_frame(
  index: Int,
  after after: Int,
  on_shown on_shown: message,
  on_failed on_failed: message,
) -> Effect(message) {
  use dispatch <- effect.from
  do_show_frame(index, after * 10, fn() { dispatch(on_shown) }, fn() {
    dispatch(on_failed)
  })
}

pub fn cancel_showing() -> Effect(message) {
  use _ <- effect.from
  do_cancel_showing()
}

/// 出している画像に文字を載せた GIF を作り、つなげると 1 つの GIF になる部分に分けて渡す。
/// delays は、コマの時間（1/100 秒）
pub fn export_gif(
  delays: List(Int),
  on_exported on_exported: fn(List(BitArray)) -> message,
  on_failed on_failed: message,
) -> Effect(message) {
  use dispatch <- effect.from
  do_export_gif(delays, fn(parts) { dispatch(on_exported(parts)) }, fn() {
    dispatch(on_failed)
  })
}

pub fn cancel_exporting() -> Effect(message) {
  use _ <- effect.from
  do_cancel_exporting()
}

@external(javascript, "./player_ffi.ts", "fileName")
pub fn file_name(file: PickedFile) -> String

@external(javascript, "./player_ffi.ts", "fileSize")
pub fn file_size(file: PickedFile) -> Int

@external(javascript, "./player_ffi.ts", "reducesMotion")
@internal
pub fn reduces_motion() -> Bool

@external(javascript, "./player_ffi.ts", "listen")
@internal
pub fn do_listen(on_pick: fn(PickedFile) -> Nil) -> Nil

@external(javascript, "./player_ffi.ts", "open")
@internal
pub fn do_open(
  file: PickedFile,
  on_opened: fn(List(Int)) -> Nil,
  on_refused: fn(String) -> Nil,
  on_failed: fn(OpenError) -> Nil,
) -> Nil

@external(javascript, "./player_ffi.ts", "cancelOpening")
@internal
pub fn do_cancel_opening() -> Nil

@external(javascript, "./player_ffi.ts", "showFrame")
@internal
pub fn do_show_frame(
  index: Int,
  wait: Int,
  on_shown: fn() -> Nil,
  on_failed: fn() -> Nil,
) -> Nil

@external(javascript, "./player_ffi.ts", "cancelShowing")
@internal
pub fn do_cancel_showing() -> Nil

@external(javascript, "./player_ffi.ts", "exportGif")
@internal
pub fn do_export_gif(
  delays: List(Int),
  on_exported: fn(List(BitArray)) -> Nil,
  on_failed: fn() -> Nil,
) -> Nil

@external(javascript, "./player_ffi.ts", "cancelExporting")
@internal
pub fn do_cancel_exporting() -> Nil
