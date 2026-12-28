//// GitHub でのログインを進めてよいかと、その後に開く画面を決める

pub type LoginError {
  /// GitHub の画面で、本人が取り消した
  Cancelled
  /// このブラウザで始めたログインではないか、時間が切れた
  NotStarted
  /// GitHub が、理由を付けて画面に戻した。reason は URL の引数なので、信用しない
  Refused(reason: String)
  /// GitHub か D1 が失敗した。詳しい理由は、呼ぶ側がログに書く
  Failed
  /// 発行を許されておらず、発行した画像もない
  NotInvited
}

/// GitHub から戻ったときの URL の引数。ない引数は、空の文字列にする
pub type Callback {
  Callback(state: String, code: String, error: String)
}

/// token と交換してよい code を返す。started_state は、ログインを始めたときに Cookie に入れた値
pub fn check_callback(
  callback: Callback,
  started_state started_state: String,
) -> Result(String, LoginError) {
  let is_started = started_state != "" && callback.state == started_state
  case is_started, callback.error, callback.code {
    False, _, _ -> Error(NotStarted)
    True, "access_denied", _ -> Error(Cancelled)
    True, "", code if code != "" -> Ok(code)
    True, reason, _ -> Error(Refused(reason:))
  }
}

/// ログインの後に開く画面の path
pub fn destination(result: Result(Nil, LoginError)) -> String {
  case result {
    Ok(Nil) -> "/"
    Error(Cancelled) -> "/?login=cancelled"
    Error(NotStarted) -> "/?login=not-started"
    Error(Refused(reason: _)) | Error(Failed) -> "/?login=failed"
    Error(NotInvited) -> "/?login=not-invited"
  }
}
