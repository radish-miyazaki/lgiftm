//// キーボードの操作

import lustre/effect.{type Effect}

/// Enter を押し続けても、1 回だけ押したことにする。画面を始めるときに 1 回だけ使う。
/// ボタンは、押せるようになった瞬間に、キーの自動の繰り返しでも押されてしまう
pub fn ignore_repeated_enter() -> Effect(message) {
  use _ <- effect.from
  do_ignore_repeated_enter()
}

@external(javascript, "./keyboard.ts", "ignoreRepeatedEnter")
@internal
pub fn do_ignore_repeated_enter() -> Nil
