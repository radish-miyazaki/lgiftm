//// GitHub でのログインとログアウト

import gleam/int
import gleam/json
import gleam/option.{Some}
import gleam/result
import gleam/string
import server/account/github.{type AccountError, type OAuthApp, OAuthApp}
import server/account/session
import server/platform/d1.{type BatchError, type Database}
import server/platform/http.{type Fetch, type Reply, type Request}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/secret

// __Host- を付けると、ほかのホストからは書き換えられない
const cookie_name = "__Host-login"

const cookie_seconds = 600

// ログに書く、GitHub が断った理由の長さ。URL の引数と、応答の本文の両方に使う
const max_reason_length = 100

pub type App {
  /// origin は、画面の URL の、スキームとホスト名
  App(origin: String, client_id: String, client_secret: String)
}

pub type LoginError {
  /// GitHub の画面で、本人が取り消した
  Cancelled
  /// このブラウザで始めたログインではないか、時間が切れた
  NotStarted
  /// GitHub が、理由を付けて画面に戻した。reason は URL の引数なので、信用しない
  Refused(reason: String)
  /// GitHub か D1 が失敗した。詳しい理由は、ログに書く
  Failed
  /// 発行を許されておらず、発行した画像もない
  NotInvited
}

/// GitHub から戻ったときの URL の引数。ない引数は、空の文字列にする
pub type Callback {
  Callback(state: String, code: String, error: String)
}

/// 画面のスクリプトが送った要求かを確かめる。データを変える処理の前に、必ず呼ぶ
pub fn is_from_screen(
  request: Request,
  origin origin: String,
  content_type content_type: String,
) -> Bool {
  http.header(request, "origin") == Some(origin)
  && http.header(request, "content-type") == Some(content_type)
}

/// 次に開く GitHub の URL を返す。本人の知らないうちに、ほかのサイトがログインを始められないように、画面からの要求だけを受ける
pub fn start(request: Request, app: App) -> Promise(Reply) {
  case
    is_from_screen(
      request,
      origin: app.origin,
      content_type: "application/json",
    )
  {
    False -> promise.resolve(http.reply(403))
    True -> {
      let state = secret.create()
      let verifier = secret.create()
      use challenge <- promise.map(secret.hash(verifier))
      let url = github.authorize_url(to_oauth_app(app), state:, challenge:)
      http.json_reply(json.object([#("url", json.string(url))]))
      |> http.set_cookie(
        cookie_name,
        state <> "." <> verifier,
        seconds: cookie_seconds,
      )
    }
  }
}

/// GitHub から戻った要求を確かめ、セッションを作る。結果によらず、画面に移る。now は、1970 年からの秒数（UTC）
pub fn finish(
  request: Request,
  app: App,
  database: Database,
  fetch: Fetch,
  now now: Int,
) -> Promise(Reply) {
  use result <- promise.map(log_in(request, app, database, fetch, now))
  let path = destination(result)
  let reply =
    http.reply(302) |> http.with_header("location", app.origin <> path)
  case result {
    Ok(cookie_value) ->
      reply
      |> http.clear_cookie(cookie_name)
      |> session.set_cookie(cookie_value)
    // ほかで始めたログインから戻ったときは、このブラウザで進めているログインを残す
    Error(NotStarted) -> reply
    Error(Cancelled)
    | Error(Refused(reason: _))
    | Error(Failed)
    | Error(NotInvited) -> http.clear_cookie(reply, cookie_name)
  }
}

fn log_in(
  request: Request,
  app: App,
  database: Database,
  fetch: Fetch,
  now: Int,
) -> Promise(Result(String, LoginError)) {
  let #(started_state, verifier) =
    http.cookie(request, cookie_name) |> split_cookie
  case check_callback(read_callback(request), started_state:) {
    Error(error) -> {
      log_refusal(error)
      promise.resolve(Error(error))
    }
    Ok(code) -> {
      let logged_in = {
        use account_id <- promise.try(
          github.fetch_account_id(fetch, to_oauth_app(app), code:, verifier:)
          |> promise.map_error(fail_account),
        )
        session.start(database, request, account_id, now:)
        |> promise.map_error(fail_session)
      }
      // 予想していない例外でも、画面に戻す
      use reason <- promise.rescue(logged_in)
      log.error("ログインできない", reason)
      Error(Failed)
    }
  }
}

// Cookie は「state.verifier」の形。ない側は空の文字列にし、2 つ目の . から後ろは使わない
fn split_cookie(cookie: String) -> #(String, String) {
  case string.split(cookie, on: ".") {
    [state, verifier, ..] -> #(state, verifier)
    [state] -> #(state, "")
    [] -> #("", "")
  }
}

fn read_callback(request: Request) -> Callback {
  Callback(
    state: http.query(request, "state"),
    code: http.query(request, "code"),
    error: http.query(request, "error"),
  )
}

/// token と交換してよい code を返す。started_state は、ログインを始めたときに Cookie に入れた値
pub fn check_callback(
  callback: Callback,
  started_state started_state: String,
) -> Result(String, LoginError) {
  let is_started = started_state != "" && callback.state == started_state
  case is_started, callback.error, callback.code {
    False, _, _ -> Error(NotStarted)
    True, "access_denied", _ -> Error(Cancelled)
    True, "", code if code != "" -> Ok(code)
    True, reason, _ -> Error(Refused(reason:))
  }
}

/// ログインの後に開く画面の path
pub fn destination(result: Result(a, LoginError)) -> String {
  case result {
    Ok(_) -> "/"
    Error(Cancelled) -> "/?login=cancelled"
    Error(NotStarted) -> "/?login=not-started"
    Error(Refused(reason: _)) | Error(Failed) -> "/?login=failed"
    Error(NotInvited) -> "/?login=not-invited"
  }
}

fn log_refusal(error: LoginError) -> Nil {
  case error {
    Refused(reason:) ->
      log.error(
        "GitHub が、ログインを断って戻した",
        log.shorten(reason, to: max_reason_length),
      )
    Cancelled | NotStarted | Failed | NotInvited -> Nil
  }
}

fn fail_account(error: AccountError) -> LoginError {
  case error {
    github.Unreachable(reason:) -> log.error("ログインできない", reason)
    github.NoToken(status:, error:) ->
      log.error("GitHub の応答から token を読めない", describe_response(status, error))
    github.NoId(status:, error:) ->
      log.error("GitHub の応答からアカウントの ID を読めない", describe_response(status, error))
  }
  Failed
}

fn describe_response(status: Int, error: github.ResponseError) -> String {
  let reason = case error {
    // 応答の文字列なので、改行などを JSON の書き方に直す
    github.Refused(reason:) ->
      log.shorten(reason, to: max_reason_length)
      |> json.string
      |> json.to_string
    github.UnexpectedResponse -> "応答の形が違う"
  }
  int.to_string(status) <> " " <> reason
}

fn fail_session(error: session.StartError) -> LoginError {
  case error {
    session.NotInvited -> NotInvited
    session.StartFailed(error:) -> {
      log.error("ログインできない", d1.describe(error))
      Failed
    }
  }
}

pub fn log_out(
  request: Request,
  app: App,
  database: Database,
) -> Promise(Result(Reply, BatchError)) {
  case
    is_from_screen(
      request,
      origin: app.origin,
      content_type: "application/json",
    )
  {
    False -> promise.resolve(Ok(http.reply(403)))
    True -> {
      use ended <- promise.map(session.end(database, request))
      use _ <- result.map(ended)
      http.reply(204) |> session.clear_cookie
    }
  }
}

fn to_oauth_app(app: App) -> OAuthApp {
  OAuthApp(
    client_id: app.client_id,
    client_secret: app.client_secret,
    redirect_uri: app.origin <> "/api/auth/callback",
  )
}
