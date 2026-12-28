//// GitHub の応答から、token とアカウントの ID を読む

import gleam/dynamic/decode
import gleam/json
import gleam/result

pub type ResponseError {
  /// GitHub が断った。reason は、GitHub が決めた名前
  Refused(reason: String)
  UnexpectedResponse
}

/// code と交換した token を読む。GitHub は、断るときも 200 を返すので、状態コードでは見分けられない
pub fn parse_token(body: String) -> Result(String, ResponseError) {
  let token = decode.at(["access_token"], decode.string) |> decode.map(Ok)
  let error =
    decode.at(["error"], decode.string)
    |> decode.map(fn(reason) { Error(Refused(reason:)) })
  json.parse(body, decode.one_of(error, or: [token]))
  |> result.unwrap(Error(UnexpectedResponse))
}

pub fn parse_id(body: String) -> Result(Int, ResponseError) {
  json.parse(body, decode.at(["id"], decode.int))
  |> result.replace_error(UnexpectedResponse)
}
