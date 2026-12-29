import core/login_failure
import gleam/list

pub fn from_name_test() {
  let failures = [
    #("cancelled", login_failure.Cancelled),
    #("not-started", login_failure.NotStarted),
    #("failed", login_failure.Failed),
    #("too-many-tries", login_failure.TooManyTries),
    #("not-invited", login_failure.NotInvited),
  ]
  use #(name, failure) <- list.each(failures)
  assert login_failure.from_name(name) == Ok(failure)
  assert login_failure.to_name(failure) == name
}

pub fn unknown_name_test() {
  use name <- list.each(["", "Failed", "failed ", "not_invited", "<b>"])
  assert login_failure.from_name(name) == Error(Nil)
}
