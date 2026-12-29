import gleam/string
import server/platform/log

pub fn shorten_test() {
  assert log.shorten("abc", to: 3) == "abc"
  assert log.shorten("abcd", to: 3) == "abc"
  assert log.shorten("", to: 3) == ""
}

pub fn shorten_counts_utf16_units_test() {
  assert log.shorten("a🎉", to: 3) == "a🎉"
  assert log.shorten("a🎉", to: 2) != "a🎉"
}

pub fn shorten_counts_combining_marks_test() {
  let text = "e" <> string.repeat("\u{301}", 1000)
  assert string.length(text) == 1
  assert log.shorten(text, to: 3) == "e\u{301}\u{301}"
}
