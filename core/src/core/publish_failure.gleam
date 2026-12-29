//// 発行できなかった理由。サーバーが応答に名前を入れ、画面が読む

pub type PublishFailure {
  /// 番号、文言、長さのどれかの形が違う
  InvalidRequest
  NotLoggedIn
  NotAllowed
  TooLarge
  /// GIF の形が違う。同じ画像を送り直しても通らない
  InvalidGif
  DailyLimitReached
  TotalLimitReached
  Stopped
  /// 同じ番号の発行が、まだ動いている。待って、同じ番号で送り直す
  Running
  /// この番号では、もう発行できない。新しい番号を作る
  KeyUsed
  /// 途中で失敗した。同じ番号で送り直せる
  Failed
}

pub fn to_name(failure: PublishFailure) -> String {
  case failure {
    InvalidRequest -> "invalid-request"
    NotLoggedIn -> "not-logged-in"
    NotAllowed -> "not-allowed"
    TooLarge -> "too-large"
    InvalidGif -> "invalid-gif"
    DailyLimitReached -> "daily-limit-reached"
    TotalLimitReached -> "total-limit-reached"
    Stopped -> "stopped"
    Running -> "running"
    KeyUsed -> "key-used"
    Failed -> "failed"
  }
}

pub fn from_name(name: String) -> Result(PublishFailure, Nil) {
  case name {
    "invalid-request" -> Ok(InvalidRequest)
    "not-logged-in" -> Ok(NotLoggedIn)
    "not-allowed" -> Ok(NotAllowed)
    "too-large" -> Ok(TooLarge)
    "invalid-gif" -> Ok(InvalidGif)
    "daily-limit-reached" -> Ok(DailyLimitReached)
    "total-limit-reached" -> Ok(TotalLimitReached)
    "stopped" -> Ok(Stopped)
    "running" -> Ok(Running)
    "key-used" -> Ok(KeyUsed)
    "failed" -> Ok(Failed)
    _ -> Error(Nil)
  }
}
