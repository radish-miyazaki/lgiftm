//// ブラウザの時間帯で書く日時

/// seconds は、1970 年からの秒数（UTC）。「2026/12/29 9:05」の形にする
@external(javascript, "./local_time.ts", "format")
pub fn format(seconds: Int) -> String
