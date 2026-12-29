//// ログインできずに画面に戻った理由。サーバーが URL の引数に名前を入れ、画面が読む

pub type LoginFailure {
  /// GitHub の画面で、本人が取り消した
  Cancelled
  /// このブラウザで始めたログインではないか、時間が切れた
  NotStarted
  /// GitHub か D1 が失敗した
  Failed
  /// 短い間に、同じネットワークから何度もログインしようとした
  TooManyTries
  /// 発行を許されておらず、発行した画像もない
  NotInvited
}

pub fn to_name(failure: LoginFailure) -> String {
  case failure {
    Cancelled -> "cancelled"
    NotStarted -> "not-started"
    Failed -> "failed"
    TooManyTries -> "too-many-tries"
    NotInvited -> "not-invited"
  }
}

pub fn from_name(name: String) -> Result(LoginFailure, Nil) {
  case name {
    "cancelled" -> Ok(Cancelled)
    "not-started" -> Ok(NotStarted)
    "failed" -> Ok(Failed)
    "too-many-tries" -> Ok(TooManyTries)
    "not-invited" -> Ok(NotInvited)
    _ -> Error(Nil)
  }
}
