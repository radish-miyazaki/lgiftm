//// 公開した画像を貼り付けるための、URL と Markdown

import client/platform/image_origin
import client/text
import core/image_id.{type ImageId}
import core/phrase.{type Phrase}
import gleam/list
import gleam/string
import lustre/attribute
import lustre/element.{type Element}
import lustre/element/html

/// この環境の画像の URL
pub fn to_url(id: ImageId) -> String {
  image_origin.get() <> "/i/" <> image_id.to_string(id) <> ".gif"
}

/// API の返した URL が、この環境の画像の URL の形か
pub fn is_image_url(url: String) -> Bool {
  case string.split(url, on: "/") |> list.last {
    Ok(name) ->
      case image_id.parse(string.remove_suffix(name, ".gif")) {
        Ok(id) -> url == to_url(id)
        Error(Nil) -> False
      }
    Error(Nil) -> False
  }
}

/// コピーできなかったときに、手で選んでもらう文
pub fn view_uncopied(markdown: String) -> List(Element(message)) {
  [
    html.p([attribute.class("error")], text.view("コピーできませんでした")),
    text.view_detail("次の Markdown を選択してコピーしてください。"),
    html.p([attribute.class("detail")], [
      html.span([attribute.class("url")], [html.text(markdown)]),
    ]),
  ]
}

pub fn to_markdown(url: String, phrase: Phrase) -> String {
  "![" <> phrase.to_text(phrase) <> "](" <> url <> ")"
}
