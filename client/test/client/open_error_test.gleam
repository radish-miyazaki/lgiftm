import client/platform/open_error.{
  Broken, TooManyBytes, TooManyFrames, TooManyPixels, TooNarrow, TooSlow,
  Unsupported, WorkerFailed,
}
import gleam/list

pub fn error_is_restored_from_its_name_test() {
  use error <- list.each([
    Unsupported,
    Broken,
    TooManyBytes,
    TooManyPixels,
    TooManyFrames,
    TooNarrow,
    TooSlow,
    WorkerFailed,
  ])
  assert open_error.from_name(open_error.to_name(error)) == error
}
