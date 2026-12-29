import server/platform/clock

pub fn now_does_not_go_back_test() {
  let before = clock.now()
  assert before > 1_700_000_000_000
  assert clock.now() >= before
}
