import core/publish_failure.{
  DailyLimitReached, Failed, InvalidGif, InvalidRequest, KeyUsed, NotAllowed,
  NotLoggedIn, Running, Stopped, TooLarge, TotalLimitReached,
}
import gleam/list
import server/image/publish_request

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
