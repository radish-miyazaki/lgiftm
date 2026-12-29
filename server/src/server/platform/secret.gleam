//// 推測できない値と、そのハッシュ

import server/platform/promise.{type Promise}

/// 呼ぶたびに変わる、32 バイトの乱数。base64url で 43 文字
@external(javascript, "./secret.ts", "create")
pub fn create() -> String

/// 0 から 255 までの、呼ぶたびに変わる乱数
@external(javascript, "./secret.ts", "createByte")
pub fn create_byte() -> Int

/// SHA-256。base64url で 43 文字
@external(javascript, "./secret.ts", "hash")
pub fn hash(value: String) -> Promise(String)
