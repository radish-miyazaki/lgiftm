//// GitHub の OAuth App でのログイン。token は、アカウントの ID を読むためだけに使い、保存もログへの記録もしない

import gleam/dynamic/decode
import gleam/json
import gleam/result
import server/platform/http.{type Fetch}
import server/platform/promise.{type Promise}

pub type OAuthApp {
  OAuthApp(client_id: String, client_secret: String, redirect_uri: String)
}

/// 応答の本文には token があるので、どの理由にも入れない
pub type AccountError {
  Unreachable(reason: String)
  NoToken(status: Int, error: ResponseError)
  NoId(status: Int, error: ResponseError)
}

pub type ResponseError {
  /// GitHub が断った。reason は、GitHub が決めた名前
  Refused(reason: String)
  UnexpectedResponse
}

/// ログインのために開く URL。求める権限（scope）は付けない
pub fn authorize_url(
  app: OAuthApp,
  state state: String,
  challenge challenge: String,
) -> String {
  "https://github.com/login/oauth/authorize?"
  <> http.to_form([
    #("client_id", app.client_id),
    #("redirect_uri", app.redirect_uri),
    #("state", state),
    #("code_challenge", challenge),
    #("code_challenge_method", "S256"),
  ])
}

/// code を token に換え、アカウントの ID を読む
pub fn fetch_account_id(
  fetch: Fetch,
  app: OAuthApp,
  code code: String,
  verifier verifier: String,
) -> Promise(Result(Int, AccountError)) {
  use token <- promise.try(exchange(fetch, app, code, verifier))
  let headers = [
    #("accept", "application/vnd.github+json"),
    #("authorization", "Bearer " <> token),
    #("user-agent", "LGifTM"),
    #("x-github-api-version", "2026-03-10"),
  ]
  use answer <- promise.map(http.get(
    fetch,
    "https://api.github.com/user",
    headers,
  ))
  use answer <- result.try(answer |> result.map_error(to_error))
  parse_id(answer.body) |> result.map_error(NoId(answer.status, _))
}

fn exchange(
  fetch: Fetch,
  app: OAuthApp,
  code: String,
  verifier: String,
) -> Promise(Result(String, AccountError)) {
  let fields = [
    #("client_id", app.client_id),
    #("client_secret", app.client_secret),
    #("code", code),
    #("redirect_uri", app.redirect_uri),
    #("code_verifier", verifier),
  ]
  use answer <- promise.map(http.post_form(
    fetch,
    "https://github.com/login/oauth/access_token",
    [#("accept", "application/json")],
    fields,
  ))
  use answer <- result.try(answer |> result.map_error(to_error))
  parse_token(answer.body) |> result.map_error(NoToken(answer.status, _))
}

fn to_error(error: http.SendError) -> AccountError {
  Unreachable(reason: error.reason)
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
