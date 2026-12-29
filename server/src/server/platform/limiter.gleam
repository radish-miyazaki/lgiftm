//// 決まった時間に進める回数を、キーごとに制限する。回数と時間は、cloudflare.config.ts にある。
//// 数えるのは Cloudflare の場所ごとで、だいたいの数

import server/platform/promise.{type Promise}

@external(javascript, "./limiter.ts", "Limiter")
pub type Limiter

pub type Decision {
  Allowed
  Exceeded
  /// 数えられなかった。reason はログに書く文
  Unknown(reason: String)
}

/// 1 回と数え、進んでよいかを返す
@external(javascript, "./limiter.ts", "count")
pub fn count(limiter: Limiter, key: String) -> Promise(Decision)
