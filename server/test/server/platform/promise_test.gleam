import server/platform/promise

pub fn map_test() {
  use value <- promise.map(promise.resolve(1) |> promise.map(fn(n) { n + 1 }))
  assert value == 2
}

pub fn chain_test() {
  let promise = {
    use n <- promise.chain(promise.resolve(1))
    promise.resolve(n + 1)
  }
  use value <- promise.map(promise)
  assert value == 2
}

pub fn map_error_test() {
  use ok <- promise.chain(
    promise.resolve(Ok(1)) |> promise.map_error(fn(n) { n + 1 }),
  )
  assert ok == Ok(1)
  use error <- promise.map(
    promise.resolve(Error(1)) |> promise.map_error(fn(n) { n + 1 }),
  )
  assert error == Error(2)
}

pub fn try_continues_after_ok_test() {
  let promise = {
    use n <- promise.try(promise.resolve(Ok(1)))
    promise.resolve(Error(n + 1))
  }
  use result <- promise.map(promise)
  assert result == Error(2)
}

pub fn try_stops_after_error_test() {
  let promise = {
    use _ <- promise.try(promise.resolve(Error("stop")))
    panic as "失敗の後に進んだ"
  }
  use result <- promise.map(promise)
  assert result == Error("stop")
}

pub fn attempt_test() {
  let run = fn() { promise.resolve(Ok(1)) }
  use result <- promise.map(promise.attempt(run, Error))
  assert result == Ok(1)
}
