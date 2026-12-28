pub type Reply {
  /// 動いているバージョンを返す。デプロイの後の確認に使う
  Version
  NotFound
}

pub fn route(method: String, path: String) -> Reply {
  case method, path {
    "GET", "/api/version" -> Version
    _, _ -> NotFound
  }
}

/// 種類ごとの処理を呼ぶ。種類を足すと、TypeScript の側も型が合わなくなる
pub fn handle(
  reply: Reply,
  version version: fn() -> a,
  not_found not_found: fn() -> a,
) -> a {
  case reply {
    Version -> version()
    NotFound -> not_found()
  }
}
