//// 時間がたってから知らせる

import lustre/effect.{type Effect}

pub fn wait(milliseconds: Int, message: message) -> Effect(message) {
  use dispatch <- effect.from
  use <- do_wait(milliseconds)
  dispatch(message)
}

@external(javascript, "./timer.ts", "wait")
@internal
pub fn do_wait(milliseconds: Int, on_passed: fn() -> Nil) -> Nil
