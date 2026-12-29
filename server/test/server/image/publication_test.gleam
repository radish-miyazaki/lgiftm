import core/image_id.{type ImageId}
import gleam/list
import server/image/publication.{
  Deleted, PermissionLost, PublishingStopped, TakenOver,
}
import server/image/state.{
  type State, Deleting, Preparing, Published, Resuming, Stopped, Stopping,
}

// 発行が終わった後の状態
const completed_states = [Published, Stopping, Stopped, Resuming]

fn id() -> ImageId {
  let assert Ok(id) = image_id.parse("abcdefghijklmnopqrstuvwxyz")
  id
}

fn resume(state: State) {
  publication.resume(
    id: id(),
    state:,
    is_same_image: True,
    is_allowed: True,
    is_stopped: False,
  )
}

pub fn resume_test() {
  assert resume(Preparing) == Ok(publication.Prepared(id: id()))
  assert resume(Deleting) == Error(publication.KeyUsed)
  use state <- list.each(completed_states)
  assert resume(state) == Ok(publication.AlreadyPublished(id: id()))
}

pub fn resume_with_another_image_test() {
  assert publication.resume(
      id: id(),
      state: Published,
      is_same_image: False,
      is_allowed: True,
      is_stopped: False,
    )
    == Error(publication.KeyUsed)
}

// 発行が終わっていれば、その後で許可が外れるか、発行が止まっても、結果は変わらない
pub fn resume_when_not_allowed_or_stopped_test() {
  let resume = fn(state, is_allowed, is_stopped) {
    publication.resume(
      id: id(),
      state:,
      is_same_image: True,
      is_allowed:,
      is_stopped:,
    )
  }
  assert resume(Preparing, False, True) == Error(publication.NotAllowed)
  assert resume(Preparing, True, True) == Error(publication.Stopped)
  assert resume(Published, False, True)
    == Ok(publication.AlreadyPublished(id: id()))
}

pub fn refuse_test() {
  assert publication.refuse(False, True, True) == publication.NotAllowed
  assert publication.refuse(True, True, True) == publication.Stopped
  assert publication.refuse(True, False, True) == publication.DailyLimitReached
  assert publication.refuse(True, False, False) == publication.TotalLimitReached
}

pub fn refuse_run_test() {
  assert publication.refuse_run(Preparing, is_running: False)
    == publication.TooManyTries
  assert publication.refuse_run(Preparing, is_running: True)
    == publication.Running
  use state <- list.each([Deleting, ..completed_states])
  assert publication.refuse_run(state, is_running: True)
    == publication.NotPreparing
}

pub fn check_run_test() {
  assert publication.check_run(Preparing, is_current: True) == Ok(Nil)
  assert publication.check_run(Preparing, is_current: False) == Error(TakenOver)
  assert publication.check_run(Deleting, is_current: True) == Error(Deleted)
  use state <- list.each(completed_states)
  assert publication.check_run(state, is_current: True) == Error(TakenOver)
}

pub fn complete_test() {
  let complete = publication.complete
  assert complete(Preparing, False, False) == Error(TakenOver)
  assert complete(Preparing, True, False) == Error(PermissionLost)
  assert complete(Preparing, True, True) == Error(PublishingStopped)
  assert complete(Deleting, True, True) == Error(Deleted)
  use state <- list.each(completed_states)
  assert complete(state, False, False) == Ok(Nil)
}
