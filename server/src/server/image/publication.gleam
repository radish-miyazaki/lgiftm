//// 画像の発行を進めてよいかを決める

import core/image_id.{type ImageId}
import server/image/state.{
  type State, Deleting, Preparing, Published, Resuming, Stopping,
}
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

/// 同じ番号の行があるときに、続きから進めてよいかを決める。is_same_image は、文言と長さが前と同じか
pub fn resume(
  id id: ImageId,
  state state: State,
  is_same_image is_same_image: Bool,
  is_allowed is_allowed: Bool,
  is_stopped is_stopped: Bool,
) -> Result(Reservation, ReservationError) {
  case is_same_image, state {
    False, _ | True, Deleting -> Error(KeyUsed)
    True, Preparing if !is_allowed -> Error(NotAllowed)
    True, Preparing if is_stopped -> Error(Stopped)
    True, Preparing -> Ok(Prepared(id:))
    // 運営者が表示を止めた画像も、発行は終わっている
    True, Published | True, Stopping | True, state.Stopped | True, Resuming ->
      Ok(AlreadyPublished(id:))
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

pub fn refuse_run(state state: State, is_running is_running: Bool) -> RunError {
  case state {
    Preparing if is_running -> Running
    Preparing -> TooManyTries
    Published | Stopping | state.Stopped | Resuming | Deleting -> NotPreparing
  }
}

/// 画像を置いた後で、公開中にできなかった理由
pub type CompletionError {
  PermissionLost
  /// 発行が止まったか、上限の設定がなくなった
  PublishingStopped
  /// 時間がたって、別の実行に引き継がれた
  TakenOver
  /// 削除か、片付けが始まった
  Deleted
  /// 公開中にできたかは、同じ番号で送り直すと分かる
  CompletionFailed(error: BatchError)
}

/// 実行を続けてよいかを決める。is_current は、行に残る番号が、この実行のものか
pub fn check_run(
  state state: State,
  is_current is_current: Bool,
) -> Result(Nil, CompletionError) {
  case state {
    Preparing if is_current -> Ok(Nil)
    Preparing | Published | Stopping | state.Stopped | Resuming ->
      Error(TakenOver)
    Deleting -> Error(Deleted)
  }
}

/// 公開中にする SQL を実行した後の行から、結果を決める
pub fn complete(
  state state: State,
  is_current is_current: Bool,
  is_allowed is_allowed: Bool,
) -> Result(Nil, CompletionError) {
  case state {
    // 引き継いだ実行が、先に同じ画像を公開中にしたときも、発行は終わっている
    Published | Stopping | state.Stopped | Resuming -> Ok(Nil)
    Deleting -> Error(Deleted)
    Preparing if !is_current -> Error(TakenOver)
    Preparing if !is_allowed -> Error(PermissionLost)
    Preparing -> Error(PublishingStopped)
  }
}
