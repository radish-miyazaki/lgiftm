//// ログインしているブラウザを見分けるセッション。Cookie の値はブラウザだけが持ち、D1 にはそのハッシュを置く。
//// now はどれも、1970 年からの秒数（UTC）

import gleam/dynamic/decode
import gleam/list
import gleam/option.{type Option, None}
import gleam/result
import server/platform/d1.{
  type BatchError, type Database, Integer, Statement, Text,
}
import server/platform/http.{type Reply, type Request}
import server/platform/promise.{type Promise}
import server/platform/secret

// __Host- を付けると、ほかのホストからは書き換えられない
const cookie_name = "__Host-session"

// 14 日
const lifetime_seconds = 1_209_600

pub type StartError {
  /// 発行を許されておらず、発行した画像もない
  NotInvited
  StartFailed(error: BatchError)
}

/// このブラウザの前のセッションと、全員の期限の切れたセッションを消し、新しいセッションの Cookie の値を返す
pub fn start(
  database: Database,
  request: Request,
  account_id: Int,
  now now: Int,
) -> Promise(Result(String, StartError)) {
  let session = secret.create()
  use hash <- promise.chain(secret.hash(session))
  use previous_hash <- promise.chain(
    secret.hash(http.cookie(request, cookie_name)),
  )
  let statements = [
    Statement("DELETE FROM sessions WHERE hash = ?1 OR expires_at <= ?2", [
      Text(previous_hash),
      Integer(now),
    ]),
    Statement(
      "INSERT INTO sessions (hash, account_id, expires_at)
       SELECT ?1, accounts.id, ?3 FROM accounts
       WHERE accounts.id = ?2
         AND (accounts.is_allowed = 1 OR EXISTS (
           SELECT 1 FROM images
           WHERE images.account_id = accounts.id AND images.published_at IS NOT NULL AND images.state <> 'deleting'
         ))
       RETURNING account_id",
      [Text(hash), Integer(account_id), Integer(now + lifetime_seconds)],
    ),
  ]
  use created <- promise.map(d1.batch(database, statements, account_ids(at: 1)))
  case created {
    Ok([]) -> Error(NotInvited)
    Ok(_) -> Ok(session)
    Error(error) -> Error(StartFailed(error:))
  }
}

/// ログインしているアカウントの ID を返す
pub fn find(
  database: Database,
  request: Request,
  now now: Int,
) -> Promise(Result(Option(Int), BatchError)) {
  case http.cookie(request, cookie_name) {
    "" -> promise.resolve(Ok(None))
    session -> {
      use hash <- promise.chain(secret.hash(session))
      let statement =
        Statement(
          "SELECT account_id FROM sessions WHERE hash = ?1 AND expires_at > ?2",
          [Text(hash), Integer(now)],
        )
      use found <- promise.map(d1.batch(
        database,
        [statement],
        account_ids(at: 0),
      ))
      use ids <- result.map(found)
      list.first(ids) |> option.from_result
    }
  }
}

pub fn end(
  database: Database,
  request: Request,
) -> Promise(Result(Nil, BatchError)) {
  case http.cookie(request, cookie_name) {
    "" -> promise.resolve(Ok(Nil))
    session -> {
      use hash <- promise.chain(secret.hash(session))
      let statement =
        Statement("DELETE FROM sessions WHERE hash = ?1", [Text(hash)])
      d1.batch(database, [statement], decode.success(Nil))
    }
  }
}

pub fn set_cookie(reply: Reply, session: String) -> Reply {
  http.set_cookie(reply, cookie_name, session, seconds: lifetime_seconds)
}

pub fn clear_cookie(reply: Reply) -> Reply {
  http.clear_cookie(reply, cookie_name)
}

// index 番目の文の行から読む
fn account_ids(at index: Int) -> decode.Decoder(List(Int)) {
  decode.at([index], decode.list(decode.at(["account_id"], decode.int)))
}
