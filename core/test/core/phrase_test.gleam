import core/phrase
import gleam/list

pub fn from_name_test() {
  let phrases = [
    #("lgtm", phrase.Lgtm),
    #("approved", phrase.Approved),
    #("ship-it", phrase.ShipIt),
    #("nice-work", phrase.NiceWork),
    #("looks-good", phrase.LooksGood),
  ]
  use #(name, phrase) <- list.each(phrases)
  assert phrase.from_name(name) == Ok(phrase)
  assert phrase.to_name(phrase) == name
}

pub fn unknown_name_test() {
  use name <- list.each(["", "LGTM", "lgtm ", "ship it", "Ship it!", "<b>"])
  assert phrase.from_name(name) == Error(Nil)
}
