//// R2 の bucket を読み書きする。失敗の理由は、ログに書く文

import gleam/option.{type Option, None, Some}
import server/platform/promise.{type Promise}

@external(javascript, "./r2.ts", "Bucket")
pub type Bucket

/// まだ読んでいない中身。1 回しか読めない
@external(javascript, "./r2.ts", "Body")
pub type Body

/// 置いたもの。etag は中身で決まり、version は置くたびに変わる
pub type Stored {
  Stored(etag: String, version: String, size: Int)
}

/// 置く。同じキーのものがあれば、置き換える
pub fn replace(
  bucket: Bucket,
  key: String,
  body: Body,
  content_type content_type: String,
) -> Promise(Result(Stored, String)) {
  start_replacing(bucket, key, body, content_type) |> promise.map(to_result)
}

/// 同じキーのものがなければ、付加情報を付けて置く。あれば、置かずに False を返す
pub fn create(
  bucket: Bucket,
  key: String,
  body: Body,
  content_type content_type: String,
  metadata metadata: List(#(String, String)),
) -> Promise(Result(Bool, String)) {
  start_creating(bucket, key, body, content_type, metadata)
  |> promise.map(to_result)
}

/// 置いたものを読む。置いた後に、なくなったか、置き直されていれば、失敗する
pub fn open(
  bucket: Bucket,
  key: String,
  stored: Stored,
) -> Promise(Result(Body, String)) {
  start_opening(bucket, key, stored) |> promise.map(to_result)
}

/// 置いたものの、offset から length バイトを読む。それより短いときも、失敗する
pub fn read_range(
  bucket: Bucket,
  key: String,
  stored: Stored,
  offset offset: Int,
  length length: Int,
) -> Promise(Result(BitArray, String)) {
  start_reading(bucket, key, stored, offset, length) |> promise.map(to_result)
}

/// 中身を読まずに、置いてあるものを調べる
pub fn head(
  bucket: Bucket,
  key: String,
) -> Promise(Result(Option(Stored), String)) {
  use outcome <- promise.map(find(bucket, key))
  case outcome {
    Done(Found(stored:)) -> Ok(Some(stored))
    Done(Missing) -> Ok(None)
    Failed(reason:) -> Error(reason)
  }
}

/// 短い文を読む。なければ None を返す
pub fn read_text(
  bucket: Bucket,
  key: String,
) -> Promise(Result(Option(String), String)) {
  use outcome <- promise.map(start_reading_text(bucket, key))
  case outcome {
    Done(Written(text:)) -> Ok(Some(text))
    Done(NotWritten) -> Ok(None)
    Failed(reason:) -> Error(reason)
  }
}

/// 短い文を置く。同じキーのものがあれば、置き換える
pub fn write_text(
  bucket: Bucket,
  key: String,
  text: String,
) -> Promise(Result(Nil, String)) {
  start_writing_text(bucket, key, text) |> promise.map(to_result)
}

pub type Listed {
  /// uploaded_at は、置いた日時。1970 年からの秒数（UTC）
  Listed(key: String, uploaded_at: Int)
}

/// prefix で始まるキーのものを、キーの順に、limit 個まで調べる
pub fn list(
  bucket: Bucket,
  prefix prefix: String,
  limit limit: Int,
) -> Promise(Result(List(Listed), String)) {
  start_listing(bucket, prefix, limit) |> promise.map(to_result)
}

/// keys のものを、まとめて消す。なくても成功とする。1 回に 1000 個まで
pub fn delete_many(
  bucket: Bucket,
  keys: List(String),
) -> Promise(Result(Nil, String)) {
  remove_many(bucket, keys) |> promise.map(to_result)
}

/// なくても成功とする
pub fn delete(bucket: Bucket, key: String) -> Promise(Result(Nil, String)) {
  remove(bucket, key) |> promise.map(to_result)
}

@internal
pub type Outcome(value) {
  Done(value: value)
  Failed(reason: String)
}

@internal
pub type Found {
  Found(stored: Stored)
  Missing
}

@internal
pub type Text {
  Written(text: String)
  NotWritten
}

fn to_result(outcome: Outcome(a)) -> Result(a, String) {
  case outcome {
    Done(value:) -> Ok(value)
    Failed(reason:) -> Error(reason)
  }
}

@external(javascript, "./r2.ts", "replace")
@internal
pub fn start_replacing(
  bucket: Bucket,
  key: String,
  body: Body,
  content_type: String,
) -> Promise(Outcome(Stored))

@external(javascript, "./r2.ts", "create")
@internal
pub fn start_creating(
  bucket: Bucket,
  key: String,
  body: Body,
  content_type: String,
  metadata: List(#(String, String)),
) -> Promise(Outcome(Bool))

@external(javascript, "./r2.ts", "open")
@internal
pub fn start_opening(
  bucket: Bucket,
  key: String,
  stored: Stored,
) -> Promise(Outcome(Body))

@external(javascript, "./r2.ts", "readRange")
@internal
pub fn start_reading(
  bucket: Bucket,
  key: String,
  stored: Stored,
  offset: Int,
  length: Int,
) -> Promise(Outcome(BitArray))

@external(javascript, "./r2.ts", "head")
@internal
pub fn find(bucket: Bucket, key: String) -> Promise(Outcome(Found))

@external(javascript, "./r2.ts", "readText")
@internal
pub fn start_reading_text(bucket: Bucket, key: String) -> Promise(Outcome(Text))

@external(javascript, "./r2.ts", "writeText")
@internal
pub fn start_writing_text(
  bucket: Bucket,
  key: String,
  text: String,
) -> Promise(Outcome(Nil))

@external(javascript, "./r2.ts", "list")
@internal
pub fn start_listing(
  bucket: Bucket,
  prefix: String,
  limit: Int,
) -> Promise(Outcome(List(Listed)))

@external(javascript, "./r2.ts", "removeMany")
@internal
pub fn remove_many(bucket: Bucket, keys: List(String)) -> Promise(Outcome(Nil))

@external(javascript, "./r2.ts", "remove")
@internal
pub fn remove(bucket: Bucket, key: String) -> Promise(Outcome(Nil))
