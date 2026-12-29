//// 推測できない値と、そのハッシュ。どちらも base64url の 43 文字

import server/platform/promise.{type Promise}

/// 呼ぶたびに変わる、32 バイトの乱数
@external(javascript, "./secret.ts", "create")
pub fn create() -> String

/// SHA-256
@external(javascript, "./secret.ts", "hash")
pub fn hash(value: String) -> Promise(String)
