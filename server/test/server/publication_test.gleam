import server/publication

fn resume(state: String) {
  publication.resume(
    id: "a",
    state:,
    is_same_size: True,
    is_allowed: True,
    is_stopped: False,
  )
}

pub fn resume_test() {
  assert resume("preparing") == Ok(publication.Prepared(id: "a"))
  assert resume("published") == Ok(publication.AlreadyPublished(id: "a"))
  assert resume("stopped") == Ok(publication.AlreadyPublished(id: "a"))
  assert resume("deleting") == Error(publication.KeyUsed)
}

pub fn resume_with_another_size_test() {
  assert publication.resume(
      id: "a",
      state: "published",
      is_same_size: False,
      is_allowed: True,
      is_stopped: False,
    )
    == Error(publication.KeyUsed)
}

// 発行が終わっていれば、その後で許可が外れるか、発行が止まっても、結果は変わらない
pub fn resume_when_not_allowed_or_stopped_test() {
  let resume = fn(state, is_allowed, is_stopped) {
    publication.resume(
      id: "a",
      state:,
      is_same_size: True,
      is_allowed:,
      is_stopped:,
    )
  }
  assert resume("preparing", False, True) == Error(publication.NotAllowed)
  assert resume("preparing", True, True) == Error(publication.Stopped)
  assert resume("published", False, True)
    == Ok(publication.AlreadyPublished(id: "a"))
}

pub fn refuse_test() {
  assert publication.refuse(False, True, True) == publication.NotAllowed
  assert publication.refuse(True, True, True) == publication.Stopped
  assert publication.refuse(True, False, True) == publication.DailyLimitReached
  assert publication.refuse(True, False, False) == publication.TotalLimitReached
}

pub fn refuse_run_test() {
  assert publication.refuse_run(is_preparing: False, is_running: True)
    == publication.NotPreparing
  assert publication.refuse_run(is_preparing: True, is_running: False)
    == publication.TooManyTries
  assert publication.refuse_run(is_preparing: True, is_running: True)
    == publication.Running
}
