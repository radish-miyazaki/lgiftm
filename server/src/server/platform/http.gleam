//// 届いた要求と、返す応答と、外に送る要求

import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string
import server/platform/promise.{type Promise}
import server/platform/r2.{type Body}

@external(javascript, "./http.ts", "Request")
pub type Request

@external(javascript, "./http.ts", "method")
pub fn method(request: Request) -> String

/// URL の、ホスト名の後ろから「?」の前まで
@external(javascript, "./http.ts", "path")
pub fn path(request: Request) -> String

/// URL の「?」から後ろ。「?」だけのときは空
@external(javascript, "./http.ts", "search")
pub fn search(request: Request) -> String

/// ない引数は、空の文字列にする
@external(javascript, "./http.ts", "query")
pub fn query(request: Request, name: String) -> String

/// 値が空の引数も、あるとみなす
@external(javascript, "./http.ts", "hasQuery")
pub fn has_query(request: Request, name: String) -> Bool

/// まだ読んでいない本文
@external(javascript, "./http.ts", "body")
pub fn body(request: Request) -> Body

/// ないヘッダーと、値が空のヘッダーは、None にする
pub fn header(request: Request, name: String) -> Option(String) {
  case read_header(request, name) {
    "" -> None
    value -> Some(value)
  }
}

@external(javascript, "./http.ts", "readHeader")
@internal
pub fn read_header(request: Request, name: String) -> String

/// ない Cookie は、空の文字列にする
pub fn cookie(request: Request, name: String) -> String {
  read_header(request, "cookie")
  |> string.split(on: "; ")
  |> list.filter_map(string.split_once(_, on: "="))
  |> list.key_find(name)
  |> result.unwrap("")
}

/// 要求を送った相手のネットワーク。IPv4 は 1 つのアドレス、IPv6 は 1 人が自由に使えることの多い /64。
/// ヘッダーは Cloudflare が付けるので、送った人は変えられない。ヘッダーがなければ None
pub fn network(request: Request) -> Option(String) {
  header(request, "cf-connecting-ip") |> option.map(to_network)
}

@internal
pub fn to_network(address: String) -> String {
  case string.contains(address, ":") {
    False -> address
    True -> split_address(address) |> list.take(4) |> string.join(":")
  }
}

// IPv6 のアドレスを 8 つに分け、「::」は、省いた分の 0 に戻す
fn split_address(address: String) -> List(String) {
  case string.split_once(address, on: "::") {
    Error(Nil) -> string.split(address, on: ":")
    Ok(#(start, end)) -> {
      let #(start, end) = #(split_groups(start), split_groups(end))
      let zeros = list.repeat("0", 8 - list.length(start) - list.length(end))
      list.flatten([start, zeros, end])
    }
  }
}

fn split_groups(text: String) -> List(String) {
  case text {
    "" -> []
    _ -> string.split(text, on: ":")
  }
}

pub type Reply {
  /// body が空なら、本文を付けない
  Reply(status: Int, headers: List(#(String, String)), body: String)
}

/// どこにも保存させない応答
pub fn reply(status: Int) -> Reply {
  let headers = [
    #("cache-control", "no-store"),
    #("x-content-type-options", "nosniff"),
  ]
  Reply(status:, headers:, body: "")
}

pub fn json_reply(body: Json) -> Reply {
  Reply(..reply(200), body: json.to_string(body))
  |> with_header("content-type", "application/json")
}

/// 同じ名前のヘッダーがあっても、置き換えずに足す
pub fn with_header(reply: Reply, name: String, value: String) -> Reply {
  Reply(..reply, headers: list.append(reply.headers, [#(name, value)]))
}

/// 送り返せる形にした応答
@external(javascript, "./http.ts", "Response")
pub type Response

@external(javascript, "./http.ts", "toResponse")
pub fn to_response(reply: Reply) -> Response

/// reply の本文の代わりに、body を、読みながら送る
@external(javascript, "./http.ts", "stream")
pub fn stream(reply: Reply, body: Body) -> Response

/// ブラウザだけが送り返し、画面のスクリプトからは読めない Cookie にする
pub fn set_cookie(
  reply: Reply,
  name: String,
  value: String,
  seconds seconds: Int,
) -> Reply {
  let attributes =
    "; Path=/; Max-Age="
    <> int.to_string(seconds)
    <> "; Secure; HttpOnly; SameSite=Lax"
  with_header(reply, "set-cookie", name <> "=" <> value <> attributes)
}

pub fn clear_cookie(reply: Reply, name: String) -> Reply {
  set_cookie(reply, name, "", seconds: 0)
}

/// 外に要求を送る関数。テストで差し替える
@external(javascript, "./http.ts", "Fetch")
pub type Fetch

pub type Answer {
  Answer(status: Int, body: String)
}

pub type SendError {
  /// つながらないか、時間が切れたか、本文を最後まで読めない
  Unreachable(reason: String)
}

pub fn get(
  fetch: Fetch,
  url: String,
  headers: List(#(String, String)),
) -> Promise(Result(Answer, SendError)) {
  exchange(fetch, "GET", url, headers, "") |> read
}

pub fn post_form(
  fetch: Fetch,
  url: String,
  headers: List(#(String, String)),
  fields: List(#(String, String)),
) -> Promise(Result(Answer, SendError)) {
  let form = #(
    "content-type",
    "application/x-www-form-urlencoded;charset=UTF-8",
  )
  exchange(fetch, "POST", url, [form, ..headers], to_form(fields)) |> read
}

/// URL の「?」の後ろか、フォームの本文にする
@external(javascript, "./http.ts", "toForm")
pub fn to_form(fields: List(#(String, String))) -> String

fn read(exchange: Promise(Exchange)) -> Promise(Result(Answer, SendError)) {
  use exchange <- promise.map(exchange)
  case exchange {
    Received(status:, body:) -> Ok(Answer(status:, body:))
    Failed(reason:) -> Error(Unreachable(reason:))
  }
}

@internal
pub type Exchange {
  Received(status: Int, body: String)
  Failed(reason: String)
}

/// ほかの URL に移る応答は、移らずにそのまま返す
@external(javascript, "./http.ts", "exchange")
@internal
pub fn exchange(
  fetch: Fetch,
  method: String,
  url: String,
  headers: List(#(String, String)),
  body: String,
) -> Promise(Exchange)
