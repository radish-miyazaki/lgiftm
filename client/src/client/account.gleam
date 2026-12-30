//// GitHub でのログインとログアウト

import client/platform/api.{type Answer, Answered, Unreachable}
import client/platform/storage.{Marked, NotMarked, Unavailable}
import client/text.{type Description, Description}
import core/login_failure.{
  type LoginFailure, Cancelled, Failed, NotInvited, NotStarted, TooManyTries,
}
import gleam/bool
import gleam/dynamic/decode.{type Decoder}
import gleam/json
import gleam/option.{None, Some}
import gleam/result
import gleam/string
import lustre/effect.{type Effect}

pub type Account {
  /// ログインしているかを、サーバーに確かめている
  Checking
  /// ログインの途中で GitHub から戻ったので、確かめ直している
  Rechecking
  /// 確かめられなかった
  Unchecked
  LoggedOut
  /// ログインを始めてから、GitHub の画面に移るまで
  LoggingIn
  LoggedIn
  LoggingOut
  /// ログアウトした直後。続けて押した 2 回目で、ログインを始めないようにする
  JustLoggedOut
}

pub type AccountError {
  /// つながらないか、期待した応答ではない
  RequestFailed
  /// 1 日に使える回数を超えた
  RequestLimitReached
}

// ログインを押したことがあるブラウザに付ける印
const mark = "login"

const authorize_url = "https://github.com/login/oauth/authorize?"

/// 画像を開くだけの人はサーバーを呼ばずに済むように、ログインを押したことがなければ、聞かずに、ログインしていないとみなす
pub fn check(
  on_checked: fn(Result(Bool, AccountError)) -> message,
) -> Effect(message) {
  use dispatch <- effect.from
  case storage.read(mark) {
    NotMarked -> dispatch(on_checked(Ok(False)))
    Marked | Unavailable -> {
      use answer <- api.get("/api/auth/session")
      dispatch(
        on_checked(read(answer, decode.at(["is_logged_in"], decode.bool))),
      )
    }
  }
}

/// 次に開く GitHub の URL を渡す
pub fn start_login(
  on_started: fn(Result(String, AccountError)) -> message,
) -> Effect(message) {
  use dispatch <- effect.from
  storage.write(mark)
  use answer <- api.post("/api/auth/login")
  let started = {
    use url <- result.try(read(answer, decode.at(["url"], decode.string)))
    use <- bool.guard(
      !string.starts_with(url, authorize_url),
      Error(RequestFailed),
    )
    Ok(url)
  }
  dispatch(on_started(started))
}

pub fn log_out(
  on_ended: fn(Result(Nil, AccountError)) -> message,
) -> Effect(message) {
  use dispatch <- effect.from
  use answer <- api.post("/api/auth/logout")
  case answer {
    Answered(status: 204, body: _) -> {
      storage.remove(mark)
      dispatch(on_ended(Ok(Nil)))
    }
    api.RequestLimitReached -> dispatch(on_ended(Error(RequestLimitReached)))
    Answered(..) | Unreachable -> dispatch(on_ended(Error(RequestFailed)))
  }
}

fn read(answer: Answer, decoder: Decoder(a)) -> Result(a, AccountError) {
  case answer {
    Answered(status: 200, body:) ->
      json.parse(body, decoder) |> result.replace_error(RequestFailed)
    api.RequestLimitReached -> Error(RequestLimitReached)
    Answered(..) | Unreachable -> Error(RequestFailed)
  }
}

pub fn describe_failure(failure: LoginFailure) -> Description {
  case failure {
    Cancelled -> Description("ログインをキャンセルしました", None)
    NotStarted -> Description("ログインを確認できませんでした", Some("もう一度ログインしてください。"))
    Failed -> Description("ログインできませんでした", Some("もう一度お試しください。"))
    TooManyTries ->
      Description("ログインの試行回数が多すぎます", Some("しばらくしてから、もう一度お試しください。"))
    NotInvited -> Description("画像を公開できるのは、招待された人だけです", None)
  }
}
