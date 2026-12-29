//// 公開した画像の URL の、ホスト名まで

/// 「https://」から始まり、「/」で終わらない
@external(javascript, "./image_origin.ts", "get")
pub fn get() -> String
