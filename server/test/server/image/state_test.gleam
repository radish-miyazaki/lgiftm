import gleam/dynamic
import gleam/dynamic/decode
import gleam/list
import gleam/result
import server/image/state.{
  Deleting, Preparing, Published, Resuming, Stopped, Stopping,
}

pub fn decoder_test() {
  let states = [
    #("preparing", Preparing),
    #("published", Published),
    #("stopping", Stopping),
    #("stopped", Stopped),
    #("resuming", Resuming),
    #("deleting", Deleting),
  ]
  use #(text, state) <- list.each(states)
  assert decode.run(dynamic.string(text), state.decoder()) == Ok(state)
}

pub fn unknown_state_test() {
  use value <- list.each([
    dynamic.string("unknown"),
    dynamic.string(""),
    dynamic.nil(),
  ])
  assert decode.run(value, state.decoder()) |> result.is_error
}
