//// Workers のログ

/// detail には、合言葉や token を入れない
@external(javascript, "./log.ts", "error")
pub fn error(message: String, detail: String) -> Nil

/// 失敗ではない記録。detail は error と同じ
@external(javascript, "./log.ts", "info")
pub fn info(message: String, detail: String) -> Nil

/// 使う側の誤りなど、直さなくてよいもの。detail は error と同じ
@external(javascript, "./log.ts", "warn")
pub fn warn(message: String, detail: String) -> Nil

/// 外から来た文を、ログに書く前に切る。長さは UTF-16 の単位で数えるので、文字を重ねて長くすることはできない
@external(javascript, "./log.ts", "shorten")
pub fn shorten(text: String, to length: Int) -> String
