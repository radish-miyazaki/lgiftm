//// 削除の要求に答える

import gleam/string
import server/image/delete.{type Buckets, NotConfirmed, NotErased, NotFound}
import server/platform/d1.{type Database}
import server/platform/http.{type Reply}
import server/platform/log
import server/platform/promise.{type Promise}

/// 画面からの要求で、account_id がログインしているアカウントだと確かめてから呼ぶ。
/// id は、URL から取り出したままの文字列でよい。now は、1970 年からの秒数（UTC）
pub fn delete(
  id: String,
  account_id: Int,
  database: Database,
  from buckets: Buckets,
  now now: Int,
) -> Promise(Reply) {
  use deleted <- promise.map(delete.delete(
    database,
    account_id,
    id:,
    from: buckets,
    now:,
  ))
  case deleted {
    Ok(Nil) -> http.reply(204)
    Error(NotFound) -> http.reply(404)
    // 削除は取り消せず、残った画像は cleanup.finish_group が消し直すので、受け付けたことを返す
    Error(NotErased(reasons:)) -> {
      log.error("画像が残った", id <> ": " <> string.join(reasons, "、"))
      http.reply(202)
    }
    Error(NotConfirmed(error:)) -> {
      log.error("削除を始めたか分からない", id <> ": " <> d1.describe(error))
      http.reply(500)
    }
  }
}
