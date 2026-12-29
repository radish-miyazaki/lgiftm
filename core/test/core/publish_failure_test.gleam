import core/publish_failure.{
  DailyLimitReached, Failed, InvalidGif, InvalidRequest, KeyUsed, NotAllowed,
  NotLoggedIn, Running, Stopped, TooLarge, TotalLimitReached,
}
import gleam/list

pub fn from_name_test() {
  let failures = [
    #("invalid-request", InvalidRequest),
    #("not-logged-in", NotLoggedIn),
    #("not-allowed", NotAllowed),
    #("too-large", TooLarge),
    #("invalid-gif", InvalidGif),
    #("daily-limit-reached", DailyLimitReached),
    #("total-limit-reached", TotalLimitReached),
    #("stopped", Stopped),
    #("running", Running),
    #("key-used", KeyUsed),
    #("failed", Failed),
  ]
  use #(name, failure) <- list.each(failures)
  assert publish_failure.from_name(name) == Ok(failure)
  assert publish_failure.to_name(failure) == name
}

pub fn unknown_name_test() {
  use name <- list.each(["", "Failed", "failed ", "too_large"])
  assert publish_failure.from_name(name) == Error(Nil)
}
