import core/publish_failure.{
  DailyLimitReached, Failed, InvalidGif, InvalidRequest, KeyUsed, NotAllowed,
  NotLoggedIn, Running, Stopped, TooLarge, TotalLimitReached,
}
import gleam/list
import gleam/option.{None, Some}
import server/image/publication
import server/image/publish.{NotCompleted, NotReserved, NotStarted, NotStored}
import server/image/publish_request
import server/platform/d1

pub fn status_test() {
  let statuses = [
    #(InvalidRequest, 400),
    #(NotLoggedIn, 401),
    #(NotAllowed, 403),
    #(Running, 409),
    #(KeyUsed, 409),
    #(TooLarge, 413),
    #(InvalidGif, 422),
    #(DailyLimitReached, 429),
    #(Failed, 500),
    #(TotalLimitReached, 503),
    #(Stopped, 503),
  ]
  use #(failure, status) <- list.each(statuses)
  assert publish_request.refuse(failure).status == status
}

pub fn silent_failure_test() {
  let failures = [
    #(NotReserved(publication.NotAllowed), NotAllowed),
    #(NotReserved(publication.Stopped), Stopped),
    #(NotReserved(publication.DailyLimitReached), DailyLimitReached),
    #(NotReserved(publication.TotalLimitReached), TotalLimitReached),
    #(NotReserved(publication.KeyUsed), KeyUsed),
    #(NotStarted(publication.Running), Running),
    #(NotStarted(publication.NotPreparing), Running),
    #(NotStarted(publication.TooManyTries), KeyUsed),
    #(NotStored(publish.InvalidGif), InvalidGif),
    #(NotStored(publish.ImageExists), KeyUsed),
    #(NotStored(publish.Interrupted(publication.TakenOver)), Running),
    #(NotStored(publish.Interrupted(publication.Deleted)), KeyUsed),
    #(NotCompleted(publication.PermissionLost), NotAllowed),
    #(NotCompleted(publication.PublishingStopped), Stopped),
    #(NotCompleted(publication.TakenOver), Running),
    #(NotCompleted(publication.Deleted), KeyUsed),
  ]
  use #(error, failure) <- list.each(failures)
  assert publish_request.to_failure(error) == #(failure, None)
}

pub fn logged_failure_test() {
  let error = d1.BatchFailed(reason: "D1 につながらない")
  let failures = [
    #(NotReserved(publication.ReservationFailed(error)), "D1 につながらない"),
    #(NotStarted(publication.RunFailed(error)), "D1 につながらない"),
    #(NotCompleted(publication.CompletionFailed(error)), "D1 につながらない"),
    #(NotStored(publish.StoreFailed("R2 につながらない")), "R2 につながらない"),
    #(
      NotStored(publish.Interrupted(publication.CompletionFailed(error))),
      "D1 につながらない",
    ),
    #(NotStored(publish.SizeMismatch), "届いた長さが、申し込んだ長さと違う"),
  ]
  use #(error, reason) <- list.each(failures)
  assert publish_request.to_failure(error) == #(Failed, Some(reason))
}

pub fn missing_limit_test() {
  assert publish_request.to_failure(NotReserved(publication.NotConfigured))
    == #(Stopped, Some("上限の設定がない"))
}
