/// 1970 年からのミリ秒
@external(javascript, "./clock.ts", "now")
pub fn now() -> Int

/// 1970 年からの秒数（UTC）。D1 の日時と比べるときに使う
pub fn seconds() -> Int {
  now() / 1000
}
