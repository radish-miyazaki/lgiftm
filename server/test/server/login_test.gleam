import server/login.{Callback, Cancelled, Failed, NotInvited, NotStarted}

pub fn started_login_test() {
  let callback = Callback(state: "state", code: "code", error: "")
  assert login.check_callback(callback, started_state: "state") == Ok("code")
}

pub fn not_started_login_test() {
  let callback = Callback(state: "state", code: "code", error: "")
  assert login.check_callback(callback, started_state: "other")
    == Error(NotStarted)
  assert login.check_callback(callback, started_state: "") == Error(NotStarted)
  assert login.check_callback(
      Callback(..callback, state: ""),
      started_state: "",
    )
    == Error(NotStarted)
}

pub fn github_error_test() {
  let callback = Callback(state: "state", code: "", error: "access_denied")
  assert login.check_callback(callback, started_state: "state")
    == Error(Cancelled)
  assert login.check_callback(callback, started_state: "other")
    == Error(NotStarted)
  assert login.check_callback(
      Callback(state: "state", code: "code", error: "redirect_uri_mismatch"),
      started_state: "state",
    )
    == Error(Failed)
  assert login.check_callback(
      Callback(..callback, error: ""),
      started_state: "state",
    )
    == Error(Failed)
}

pub fn destination_test() {
  assert login.destination(Ok(Nil)) == "/"
  assert login.destination(Error(Cancelled)) == "/?login=cancelled"
  assert login.destination(Error(NotStarted)) == "/?login=not-started"
  assert login.destination(Error(Failed)) == "/?login=failed"
  assert login.destination(Error(NotInvited)) == "/?login=not-invited"
}
