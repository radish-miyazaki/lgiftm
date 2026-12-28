//// 画面の全体

import lustre
import lustre/element.{type Element}
import lustre/element/html

pub fn main() -> Nil {
  let assert Ok(_) = lustre.start(lustre.element(view()), "#app", Nil)
  Nil
}

fn view() -> Element(message) {
  html.main([], [
    html.h1([], [html.text("LGifTM")]),
    html.p([], [html.text("GIF や画像に LGTM の文字を載せるツールです。いま作っています。")]),
  ])
}
