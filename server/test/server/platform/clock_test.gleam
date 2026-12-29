import server/platform/clock

pub fn now_does_not_go_back_test() {
  let before = clock.now()
  assert before > 1_700_000_000_000
  assert clock.now() >= before
}

pub fn seconds_test() {
  let before = clock.now() / 1000
  let seconds = clock.seconds()
  assert before <= seconds && seconds <= clock.now() / 1000
}
