//// あとで決まる値。D1、R2、HTTP の失敗は、TypeScript が値に直すので、Result で表す。ほかの例外は、rescue で受けるまで、呼ぶ側に伝わる

import gleam/result

/// 中身に Promise を入れない。JavaScript が、中の Promise を取り出してしまう
@external(javascript, "./promise.ts", "Promise")
pub type Promise(value)

@external(javascript, "./promise.ts", "resolve")
pub fn resolve(value: a) -> Promise(a)

@external(javascript, "./promise.ts", "chain")
pub fn chain(promise: Promise(a), next: fn(a) -> Promise(b)) -> Promise(b)

pub fn map(promise: Promise(a), with convert: fn(a) -> b) -> Promise(b) {
  use value <- chain(promise)
  resolve(convert(value))
}

pub fn map_error(
  promise: Promise(Result(a, e)),
  with convert: fn(e) -> f,
) -> Promise(Result(a, f)) {
  map(promise, result.map_error(_, convert))
}

/// 途中の例外を、値に直す
@external(javascript, "./promise.ts", "rescue")
pub fn rescue(promise: Promise(a), with convert: fn(String) -> a) -> Promise(a)

/// run を呼び、すぐに出た例外も、途中の例外も、値に直す
pub fn attempt(
  run: fn() -> Promise(a),
  with convert: fn(String) -> a,
) -> Promise(a) {
  let promise = {
    use Nil <- chain(resolve(Nil))
    run()
  }
  rescue(promise, convert)
}

/// 成功したら next に進み、失敗したらそこで終える
pub fn try(
  promise: Promise(Result(a, e)),
  next: fn(a) -> Promise(Result(b, e)),
) -> Promise(Result(b, e)) {
  use result <- chain(promise)
  case result {
    Ok(value) -> next(value)
    Error(error) -> resolve(Error(error))
  }
}
