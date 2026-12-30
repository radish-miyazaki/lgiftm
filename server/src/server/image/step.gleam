//// 自分を呼んで、処理の一部を別の実行で動かす。
//// 別の実行には Gleam の値を渡せないので、JSON の文字列で渡し、JSON の文字列を受け取る

import core/image_id.{type ImageId}
import gleam/dynamic/decode.{type Decoder}
import gleam/json.{type Json}
import server/platform/promise.{type Promise}

/// 渡された文字列を answer で読む関数を、別の実行で呼び、その結果を返す
pub type Step =
  fn(String) -> Promise(String)

/// 呼ぶ側。Error の中身は、ログに書く文。Error でも、呼ばれた側は最後まで動いていることがある
pub fn call(
  step: Step,
  input: Json,
  decoder: Decoder(a),
) -> Promise(Result(a, String)) {
  let run = fn() {
    use output <- promise.map(step(json.to_string(input)))
    case json.parse(output, answer_decoder(decoder)) {
      Ok(answer) -> answer
      Error(_) -> Error("自分を呼んだ結果の形が違う")
    }
  }
  promise.attempt(run, Error)
}

/// 呼ばれる側。外から届いた値を input に渡さない
pub fn answer(
  input: String,
  decoder: Decoder(a),
  run: fn(a) -> Promise(Result(Json, String)),
) -> Promise(String) {
  use answer <- promise.map(case json.parse(input, decoder) {
    Ok(input) -> run(input)
    Error(_) -> promise.resolve(Error("自分を呼んだ値の形が違う"))
  })
  let field = case answer {
    Ok(value) -> #("done", value)
    Error(reason) -> #("failed", json.string(reason))
  }
  json.to_string(json.object([field]))
}

/// 画像の ID を渡す形
pub fn id_to_json(id: ImageId) -> Json {
  json.string(image_id.to_string(id))
}

pub fn id_decoder() -> Decoder(ImageId) {
  use text <- decode.then(decode.string)
  case image_id.parse(text) {
    Ok(id) -> decode.success(id)
    Error(Nil) -> {
      // 失敗したときの値は、使われない
      let placeholder = image_id.create(fn() { 0 })
      decode.failure(placeholder, "画像の ID")
    }
  }
}

fn answer_decoder(decoder: Decoder(a)) -> Decoder(Result(a, String)) {
  decode.one_of(decode.at(["done"], decoder) |> decode.map(Ok), or: [
    decode.at(["failed"], decode.string) |> decode.map(Error),
  ])
}
