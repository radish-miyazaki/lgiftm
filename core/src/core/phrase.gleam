//// 画像に入れる文言。自由に入力する欄はない

pub type Phrase {
  Lgtm
  Approved
  ShipIt
  NiceWork
  LooksGood
}

/// ブラウザがサーバーに送り、データベースにも残す名前。前に発行した画像の行に残るので、変えない、消さない
pub fn to_name(phrase: Phrase) -> String {
  case phrase {
    Lgtm -> "lgtm"
    Approved -> "approved"
    ShipIt -> "ship-it"
    NiceWork -> "nice-work"
    LooksGood -> "looks-good"
  }
}

pub fn from_name(name: String) -> Result(Phrase, Nil) {
  case name {
    "lgtm" -> Ok(Lgtm)
    "approved" -> Ok(Approved)
    "ship-it" -> Ok(ShipIt)
    "nice-work" -> Ok(NiceWork)
    "looks-good" -> Ok(LooksGood)
    _ -> Error(Nil)
  }
}
