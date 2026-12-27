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
