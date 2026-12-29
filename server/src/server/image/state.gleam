//// 画像の状態

import gleam/dynamic/decode.{type Decoder}

pub type State {
  Preparing
  Published
  /// 運営者が、表示を止めているところ
  Stopping
  Stopped
  /// 運営者が、表示を元に戻しているところ
  Resuming
  Deleting
}

/// 知らない状態は、失敗にする
pub fn decoder() -> Decoder(State) {
  use text <- decode.then(decode.string)
  case text {
    "preparing" -> decode.success(Preparing)
    "published" -> decode.success(Published)
    "stopping" -> decode.success(Stopping)
    "stopped" -> decode.success(Stopped)
    "resuming" -> decode.success(Resuming)
    "deleting" -> decode.success(Deleting)
    _ -> decode.failure(Preparing, "State")
  }
}
