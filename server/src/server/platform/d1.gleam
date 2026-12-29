//// D1 で SQL を実行する

import gleam/dynamic/decode.{type Decoder}
import gleam/json
import gleam/result
import server/platform/promise.{type Promise}

@external(javascript, "./d1.ts", "Database")
pub type Database

pub type Statement {
  /// values は、sql の ?1 から順に入れる値
  Statement(sql: String, values: List(Value))
}

pub type Value {
  Text(String)
  Integer(Int)
}

pub type BatchError {
  BatchFailed(reason: String)
  /// 行の形が、decoder と違う
  UnexpectedRows
}

/// SQLite の真偽値は、0 か 1
pub fn flag_decoder() -> Decoder(Bool) {
  use value <- decode.map(decode.int)
  value == 1
}

/// ログに書く文
pub fn describe(error: BatchError) -> String {
  case error {
    BatchFailed(reason:) -> reason
    UnexpectedRows -> "D1 の行の形が違う"
  }
}

/// 全部の文を 1 つの取引として実行し、1 つでも失敗したら、全部を取り消す。
/// decoder には、文ごとの行の一覧を、文の順に並べたものを渡す。UnexpectedRows のときは、取り消さない。
/// 文が 1 つもないと、D1 は失敗する。テストの SQLite は成功するので、手元では見つからない
pub fn batch(
  database: Database,
  statements: List(Statement),
  decoder: Decoder(a),
) -> Promise(Result(a, BatchError)) {
  use batch <- promise.map(run(database, statements))
  case batch {
    Rows(json) ->
      json.parse(json, decoder) |> result.replace_error(UnexpectedRows)
    Failed(reason:) -> Error(BatchFailed(reason:))
  }
}

@internal
pub type Batch {
  /// 行を JSON で渡す
  Rows(json: String)
  Failed(reason: String)
}

@external(javascript, "./d1.ts", "run")
@internal
pub fn run(database: Database, statements: List(Statement)) -> Promise(Batch)
