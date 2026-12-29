//// 画面から呼ぶ API の経路

import gleam/json
import gleam/option
import gleam/result
import server/account/login
import server/account/session
import server/platform/clock
import server/platform/d1.{type BatchError, type Database}
import server/platform/http.{type Fetch, type Reply, type Request}
import server/platform/limiter.{type Limiter}
import server/platform/log
import server/platform/promise.{type Promise}

/// 環境ごとに変わるもの
pub type Environment {
  Environment(
    version_id: String,
    commit: String,
    app: login.App,
    database: Database,
    login_limiter: Limiter,
    fetch: Fetch,
  )
}

@internal
pub type Route {
  /// 動いているバージョンを返す。デプロイの後の確認に使う
  ShowVersion
  StartLogin
  /// GitHub から戻る
  FinishLogin
  LogOut
  /// ログインしているかを返す
  ShowSession
  NotFound
}

/// 受け取ってよい要求
@internal
pub type Sender {
  Anyone
  /// 画面のスクリプトが送った、本文の種類が content_type の要求だけ
  Screen(content_type: String)
}

@internal
pub fn route(method: String, path: String) -> Route {
  case method, path {
    "GET", "/api/version" -> ShowVersion
    "POST", "/api/auth/login" -> StartLogin
    "GET", "/api/auth/callback" -> FinishLogin
    "POST", "/api/auth/logout" -> LogOut
    "GET", "/api/auth/session" -> ShowSession
    _, _ -> NotFound
  }
}

/// データを変える経路は、ほかのサイトから使えないように、Screen にする
@internal
pub fn sender(route: Route) -> Sender {
  case route {
    StartLogin | LogOut -> Screen(content_type: "application/json")
    // GitHub から移ってくるので、画面の要求にはならない。代わりに login.finish が state を確かめる
    FinishLogin -> Anyone
    ShowVersion | ShowSession | NotFound -> Anyone
  }
}

/// 予想していない例外でも、理由をログだけに書いて、本文のない 500 を返す
pub fn handle(request: Request, environment: Environment) -> Promise(Reply) {
  use reason <- promise.attempt(fn() { run(request, environment) })
  fail(reason)
}

fn run(request: Request, environment: Environment) -> Promise(Reply) {
  let route = route(http.method(request), http.path(request))
  let is_accepted = case sender(route) {
    Anyone -> True
    Screen(content_type:) ->
      login.is_from_screen(
        request,
        origin: environment.app.origin,
        content_type:,
      )
  }
  case is_accepted {
    False -> promise.resolve(http.reply(403))
    True -> answer(route, request, environment)
  }
}

fn answer(
  route: Route,
  request: Request,
  environment: Environment,
) -> Promise(Reply) {
  let Environment(version_id:, commit:, app:, database:, login_limiter:, fetch:) =
    environment
  case route {
    ShowVersion ->
      json.object([
        #("id", json.string(version_id)),
        #("commit", json.string(commit)),
      ])
      |> http.json_reply
      |> promise.resolve
    StartLogin -> login.start(app)
    FinishLogin ->
      login.finish(
        request,
        app,
        database,
        login_limiter,
        fetch,
        now: clock.seconds(),
      )
    LogOut -> login.log_out(request, database) |> promise.map(or_fail)
    ShowSession -> {
      use found <- promise.map(session.find(
        database,
        request,
        now: clock.seconds(),
      ))
      or_fail({
        use account_id <- result.map(found)
        json.object([#("is_logged_in", json.bool(option.is_some(account_id)))])
        |> http.json_reply
      })
    }
    NotFound -> promise.resolve(http.reply(404))
  }
}

fn or_fail(result: Result(Reply, BatchError)) -> Reply {
  case result {
    Ok(reply) -> reply
    Error(error) -> fail(d1.describe(error))
  }
}

fn fail(reason: String) -> Reply {
  log.error("API が失敗した", reason)
  http.reply(500)
}
