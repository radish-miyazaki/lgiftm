//// ブラウザに残す、値のない印

pub type Mark {
  Marked
  NotMarked
  /// 利用者の設定などで、使えない
  Unavailable
}

@external(javascript, "./storage.ts", "read")
pub fn read(name: String) -> Mark

/// 使えないブラウザでは、何もしない
@external(javascript, "./storage.ts", "write")
pub fn write(name: String) -> Nil

/// 使えないブラウザでは、何もしない
@external(javascript, "./storage.ts", "remove")
pub fn remove(name: String) -> Nil
