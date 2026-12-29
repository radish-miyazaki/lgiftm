//// 画像の発行を進めてよいかを決める

import core/image_id.{type ImageId}
import server/platform/d1.{type BatchError}

pub type Reservation {
  /// 枠を取れているので、画像を置くところから進める
  Prepared(id: ImageId)
  /// 前に発行が終わっている
  AlreadyPublished(id: ImageId)
}

pub type ReservationError {
  NotAllowed
  Stopped
  DailyLimitReached
  TotalLimitReached
  /// 片付けが始まったか、別の画像に使った番号
  KeyUsed
  /// 上限の設定がない
  NotConfigured
  ReservationFailed(error: BatchError)
}

/// 同じ番号の行があるときに、続きから進めてよいかを決める
pub fn resume(
  id id: ImageId,
  state state: String,
  is_same_size is_same_size: Bool,
  is_allowed is_allowed: Bool,
  is_stopped is_stopped: Bool,
) -> Result(Reservation, ReservationError) {
  case is_same_size, state {
    False, _ | _, "deleting" -> Error(KeyUsed)
    True, "preparing" if !is_allowed -> Error(NotAllowed)
    True, "preparing" if is_stopped -> Error(Stopped)
    True, "preparing" -> Ok(Prepared(id:))
    // 運営者が表示を止めた画像も、発行は終わっている
    True, _ -> Ok(AlreadyPublished(id:))
  }
}

/// 枠を取れなかった理由を選ぶ
pub fn refuse(
  is_allowed is_allowed: Bool,
  is_stopped is_stopped: Bool,
  is_daily_limit is_daily_limit: Bool,
) -> ReservationError {
  case is_allowed, is_stopped, is_daily_limit {
    False, _, _ -> NotAllowed
    _, True, _ -> Stopped
    _, _, True -> DailyLimitReached
    _, _, _ -> TotalLimitReached
  }
}

pub type RunError {
  /// 同じ番号の発行が、まだ動いている
  Running
  TooManyTries
  /// 発行が終わったか、片付けが始まった
  NotPreparing
  RunFailed(error: BatchError)
}

pub fn refuse_run(
  is_preparing is_preparing: Bool,
  is_running is_running: Bool,
) -> RunError {
  case is_preparing, is_running {
    False, _ -> NotPreparing
    _, True -> Running
    _, False -> TooManyTries
  }
}
