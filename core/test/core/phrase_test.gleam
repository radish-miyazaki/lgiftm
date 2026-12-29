import core/phrase
import gleam/list

pub fn from_name_test() {
  let phrases = [
    #("lgtm", phrase.Lgtm, "LGTM"),
    #("approved", phrase.Approved, "Approved"),
    #("ship-it", phrase.ShipIt, "Ship it!"),
    #("nice-work", phrase.NiceWork, "Nice work"),
    #("looks-good", phrase.LooksGood, "Looks good"),
  ]
  use #(name, phrase, text) <- list.each(phrases)
  assert phrase.from_name(name) == Ok(phrase)
  assert phrase.to_name(phrase) == name
  assert phrase.to_text(phrase) == text
}

pub fn unknown_name_test() {
  use name <- list.each(["", "LGTM", "lgtm ", "ship it", "Ship it!", "<b>"])
  assert phrase.from_name(name) == Error(Nil)
}
