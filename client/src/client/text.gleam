//// 画面に出す文

import gleam/list
import gleam/option.{type Option}
import gleam/string
import lustre/attribute
import lustre/element.{type Element}
import lustre/element/html

pub type Description {
  Description(
    /// 何が起きたか。終わりに「。」を付けない
    title: String,
    /// 理由か、次にすること
    detail: Option(String),
  )
}

/// 1 日に使える回数を超えたときの、どの操作にも付ける補足
pub const request_limit = "今日使える回数の上限に達しました。日本時間の 9 時を過ぎると、また使えます。"

/// こちらで書いた文だけに使う。ファイル名などは、空白や改行を変えないように、別に出す。
///
/// 言葉の途中で折り返さないように、折り返してよい所に wbr を置く。
/// 「を」は助詞にしか使わないので、その後ろは言葉の切れ目になる。
/// 数と単位が離れず、助詞が行の初めに来ないように、その間の空白は、折り返さない空白にする
pub fn view(text: String) -> List(Element(message)) {
  let text = {
    use text, digit <- list.fold(string.to_graphemes("0123456789"), text)
    string.replace(text, digit <> " ", digit <> "\u{a0}")
  }
  let text = {
    use text, particle <- list.fold(["を", "は", "だけ"], text)
    string.replace(text, " " <> particle, "\u{a0}" <> particle)
  }
  ["、", "。", "を"]
  |> list.fold(text, fn(text, end) { string.replace(text, end, end <> "\n") })
  |> string.split("\n")
  |> list.filter(fn(part) { part != "" })
  |> list.map(view_part)
  |> list.intersperse([html.wbr([])])
  |> list.flatten
}

// ブラウザは「」」の後ろでも折り返すので、「を」が行の初めに来ないように、「」を」をまとめる
fn view_part(part: String) -> List(Element(message)) {
  case string.ends_with(part, "」を") {
    True -> [
      html.text(string.drop_end(part, 2)),
      html.span([attribute.class("joined")], [html.text("」を")]),
    ]
    False -> [html.text(part)]
  }
}

/// 補足を、小さい字で出す
pub fn view_detail(text: String) -> Element(message) {
  html.p([attribute.class("detail")], view(text))
}
