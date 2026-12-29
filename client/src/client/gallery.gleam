//// 本人が公開した画像の一覧。編集の画面に重ねて開く

import client/platform/api.{type Answer, Answered, Unreachable}
import client/platform/dialog
import client/platform/focus
import client/platform/image_origin
import client/platform/local_time
import client/platform/player
import client/text.{type Description, Description}
import core/image_id.{type ImageId}
import core/phrase.{type Phrase}
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/uri
import lustre/attribute
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/event

pub type Gallery {
  /// last_request は、最後に送った、一覧を読む要求の番号
  Closed(last_request: Int)
  /// images は、新しい順。last_request と違う番号の要求の応答は、捨てる
  Open(last_request: Int, images: List(PublishedImage), progress: Progress)
}

pub const closed = Closed(last_request: 0)

pub type Progress {
  /// after は、続きを読む位置。初めから読むときは None
  Loading(after: Option(String))
  /// 失敗した後に、もう一度読む
  Retrying(after: Option(String))
  /// 続きがなければ、next は None
  Loaded(next: Option(String))
  FailedToLoad(after: Option(String), error: LoadError)
}

pub type LoadError {
  NotLoggedIn
  /// つながらないか、期待した応答ではない
  RequestFailed
}

pub type Page {
  Page(images: List(PublishedImage), next: Option(String))
}

pub type PublishedImage {
  /// published_at は、手元の時刻で書いた日時
  PublishedImage(
    id: ImageId,
    phrase: Phrase,
    published_at: String,
    picture: Picture,
  )
}

pub type Picture {
  Shown(url: String)
  /// 動きを減らす設定の人には、押すまで動く画像を出さない
  Linked(url: String)
  /// 運営者が止めた画像。URL を開いても、画像は出ない
  Stopped
  /// 画像を読み込めなかったか、API の返した URL が、この画像の URL の形ではない
  Unavailable
}

pub type Message {
  UserClickedOpen
  UserClickedMore
  ApiLoadedPage(request: Int, page: Result(Page, LoadError))
  /// 画像がないか、つながらない
  BrowserFailedToLoadPicture(ImageId)
  UserClickedClose
  /// 閉じるボタンのほかに、Esc キーなどでも閉じる
  BrowserClosedDialog
}

const dialog_id = "gallery"

const list_id = "gallery-list"

pub fn is_open(gallery: Gallery) -> Bool {
  case gallery {
    Open(..) -> True
    Closed(..) -> False
  }
}

pub fn update(
  gallery: Gallery,
  message: Message,
) -> #(Gallery, Effect(Message)) {
  case message {
    UserClickedOpen -> {
      let request = gallery.last_request + 1
      #(
        Open(last_request: request, images: [], progress: Loading(after: None)),
        effect.batch([dialog.open(dialog_id), load(request, after: None)]),
      )
    }
    UserClickedMore ->
      case gallery {
        Open(last_request:, images:, progress: Loaded(next: Some(_) as after)) -> {
          let request = last_request + 1
          #(
            Open(last_request: request, images:, progress: Loading(after:)),
            load(request, after:),
          )
        }
        Open(last_request:, images:, progress: FailedToLoad(after:, error:)) -> {
          let request = last_request + 1
          let #(images, after) = case error {
            RequestFailed -> #(images, after)
            // 別のアカウントでログインし直すと、2 人の画像が混ざるので、初めから読む
            NotLoggedIn -> #([], None)
          }
          #(
            Open(last_request: request, images:, progress: Retrying(after:)),
            load(request, after:),
          )
        }
        // 続けて押した 2 回目
        Open(progress: Loading(after: _), ..)
        | Open(progress: Retrying(after: _), ..)
        | Open(progress: Loaded(next: None), ..)
        | Closed(..) -> #(gallery, effect.none())
      }
    ApiLoadedPage(request:, page:) ->
      case gallery {
        Open(last_request:, images:, progress: Loading(after:) as progress)
          | Open(last_request:, images:, progress: Retrying(after:) as progress)
          if request == last_request
        ->
          case page {
            Ok(Page(images: loaded, next:)) -> #(
              Open(
                last_request:,
                images: list.append(images, loaded),
                progress: Loaded(next:),
              ),
              move_focus(after: progress),
            )
            Error(error) -> #(
              Open(
                last_request:,
                images:,
                progress: FailedToLoad(after:, error:),
              ),
              effect.none(),
            )
          }
        // 閉じる前に頼んだ分
        Open(..) | Closed(..) -> #(gallery, effect.none())
      }
    BrowserFailedToLoadPicture(id) ->
      case gallery {
        Open(images:, ..) -> {
          let images = {
            use image <- list.map(images)
            case image.id == id {
              True -> PublishedImage(..image, picture: Unavailable)
              False -> image
            }
          }
          #(Open(..gallery, images:), effect.none())
        }
        Closed(..) -> #(gallery, effect.none())
      }
    UserClickedClose -> #(gallery, dialog.close(dialog_id))
    BrowserClosedDialog -> #(
      Closed(last_request: gallery.last_request),
      effect.none(),
    )
  }
}

fn move_focus(after progress: Progress) -> Effect(Message) {
  case progress {
    // 押したボタンの上に 1 ページ分の画像が並び、ボタンが画面の外に出る
    Retrying(after: None) -> focus.move(to: list_id)
    // 最後まで読むと、押したボタンが消える
    Loading(after: _)
    | Retrying(after: Some(_))
    | Loaded(next: _)
    | FailedToLoad(..) -> focus.restore(to: list_id)
  }
}

fn load(request: Int, after after: Option(String)) -> Effect(Message) {
  use dispatch <- effect.from
  let query = case after {
    Some(cursor) -> "?" <> uri.query_to_string([#("after", cursor)])
    None -> ""
  }
  use answer <- api.get("/api/images" <> query)
  dispatch(ApiLoadedPage(request:, page: read(answer)))
}

fn read(answer: Answer) -> Result(Page, LoadError) {
  case answer {
    Answered(status: 200, body:) ->
      json.parse(body, page_decoder(player.reduces_motion()))
      |> result.replace_error(RequestFailed)
    Answered(status: 401, body: _) -> Error(NotLoggedIn)
    Answered(..) | Unreachable -> Error(RequestFailed)
  }
}

fn page_decoder(reduces_motion: Bool) -> Decoder(Page) {
  use images <- decode.field(
    "images",
    decode.list(image_decoder(reduces_motion)),
  )
  use next <- decode.field("next", decode.optional(decode.string))
  decode.success(Page(images:, next:))
}

fn image_decoder(reduces_motion: Bool) -> Decoder(PublishedImage) {
  use id <- decode.field("id", id_decoder())
  use url <- decode.field("url", decode.string)
  use phrase <- decode.field("phrase", phrase_decoder())
  use seconds <- decode.field("published_at", decode.int)
  use is_stopped <- decode.field("is_stopped", decode.bool)
  let picture = case is_stopped, url == image_url(id), reduces_motion {
    True, _, _ -> Stopped
    False, False, _ -> Unavailable
    False, True, True -> Linked(url:)
    False, True, False -> Shown(url:)
  }
  let published_at = local_time.format(seconds)
  decode.success(PublishedImage(id:, phrase:, published_at:, picture:))
}

fn image_url(id: ImageId) -> String {
  image_origin.get() <> "/i/" <> image_id.to_string(id) <> ".gif"
}

fn id_decoder() -> Decoder(ImageId) {
  use text <- decode.then(decode.string)
  case image_id.parse(text) {
    Ok(id) -> decode.success(id)
    Error(Nil) -> {
      // 失敗したときの値は、使われない
      let placeholder = image_id.create(fn() { 0 })
      decode.failure(placeholder, "画像の ID")
    }
  }
}

fn phrase_decoder() -> Decoder(Phrase) {
  use name <- decode.then(decode.string)
  case phrase.from_name(name) {
    Ok(phrase) -> decode.success(phrase)
    Error(Nil) -> decode.failure(phrase.Lgtm, "文言の名前")
  }
}

const title = "公開した画像"

pub fn view_open_button() -> Element(Message) {
  html.button([attribute.type_("button"), event.on_click(UserClickedOpen)], [
    html.text(title),
  ])
}

/// 閉じたときにフォーカスを元のボタンに戻せるように、開いていないときも置いておく
pub fn view(gallery: Gallery) -> Element(Message) {
  html.dialog(
    [
      attribute.id(dialog_id),
      attribute.aria_label(title),
      event.on("close", decode.success(BrowserClosedDialog)),
    ],
    [
      html.header([attribute.class("bar")], [
        html.h2([], [html.text(title)]),
        html.button(
          [attribute.type_("button"), event.on_click(UserClickedClose)],
          [html.text("閉じる")],
        ),
      ]),
      case gallery {
        Closed(..) -> element.none()
        Open(last_request: _, images:, progress:) ->
          // 中に押せるものがなくても、キーボードでスクロールできるようにする
          html.div(
            [
              attribute.id(list_id),
              attribute.class("scroll"),
              attribute.tabindex(0),
              // 「閉じる」に移ると、Enter キーを押し続けたときに、開け閉めを繰り返す
              attribute.autofocus(True),
            ],
            [
              html.ul([], list.map(images, view_image)),
              html.div([attribute.class("more")], [
                html.div(
                  [attribute.role("status")],
                  view_status(images, progress),
                ),
                view_more_button(progress),
              ]),
            ],
          )
      },
    ],
  )
}

fn view_image(image: PublishedImage) -> Element(Message) {
  let PublishedImage(id:, phrase:, published_at:, picture:) = image
  let phrase = phrase.to_text(phrase)
  html.li([], [
    html.div([attribute.class("picture")], [
      case picture {
        // 隣に文言があるので、読み上げでは飛ばす
        Shown(url:) ->
          html.img([
            attribute.src(url),
            attribute.alt(""),
            attribute.loading("lazy"),
            event.on("error", decode.success(BrowserFailedToLoadPicture(id))),
          ])
        Linked(url:) ->
          html.a(
            [
              attribute.href(url),
              attribute.target("_blank"),
              attribute.aria_label(published_at <> " の " <> phrase <> " の画像を表示"),
            ],
            [html.text("画像を表示")],
          )
        Stopped -> html.text("停止中")
        Unavailable -> html.text("表示できません")
      },
    ]),
    html.div([attribute.class("about")], [
      html.p([], [html.text(phrase)]),
      html.p([attribute.class("meta")], [html.text(published_at)]),
    ]),
  ])
}

fn view_status(
  images: List(PublishedImage),
  progress: Progress,
) -> List(Element(Message)) {
  case progress, images {
    Loading(after: _), _ | Retrying(after: _), _ -> [
      html.p([], text.view("読み込んでいます")),
    ]
    Loaded(next: None), [] -> [
      html.p([], text.view("公開した画像はまだありません")),
    ]
    Loaded(next: _), _ -> {
      let count = int.to_string(list.length(images))
      [text.view_detail(count <> " 枚を表示しています")]
    }
    FailedToLoad(after: _, error:), _ -> {
      let Description(title:, detail:) = describe_error(error)
      [
        html.p([attribute.class("error")], text.view(title)),
        case detail {
          Some(detail) -> text.view_detail(detail)
          None -> element.none()
        },
      ]
    }
  }
}

fn view_more_button(progress: Progress) -> Element(Message) {
  let button = fn(label, is_loading) {
    html.button(
      [
        attribute.type_("button"),
        // disabled にするとフォーカスが外れるので、押せないことだけを伝える
        attribute.aria_disabled(is_loading),
        event.on_click(UserClickedMore),
      ],
      [html.text(label)],
    )
  }
  case progress {
    Loading(after: Some(_)) -> button("もっと見る", True)
    Loaded(next: Some(_)) -> button("もっと見る", False)
    FailedToLoad(..) -> button("もう一度読み込む", False)
    Retrying(after: _) -> button("もう一度読み込む", True)
    Loading(after: None) | Loaded(next: None) -> element.none()
  }
}

fn describe_error(error: LoadError) -> Description {
  case error {
    NotLoggedIn ->
      Description("ログインの有効期限が切れています", Some("別のタブでログインしてから、「もう一度読み込む」を押してください。"))
    RequestFailed -> Description("公開した画像を読み込めませんでした", None)
  }
}
