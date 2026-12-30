//// 本人が公開した画像の一覧。編集の画面に重ねて開く

import client/image_link
import client/platform/api.{type Answer, Answered, Unreachable}
import client/platform/clipboard
import client/platform/dialog
import client/platform/focus
import client/platform/local_time
import client/platform/player
import client/platform/scroll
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
import lustre/attribute.{type Attribute}
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/element/keyed
import lustre/event

pub type Gallery {
  /// last_request は、最後に送った、一覧を読む要求の番号
  Closed(last_request: Int)
  /// images は、新しい順。last_request と違う番号の要求の応答は、捨てる
  Open(
    last_request: Int,
    images: List(PublishedImage),
    progress: Progress,
    deletion: Deletion,
    copy: Copy,
  )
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

/// 1 枚ずつ削除する
pub type Deletion {
  NotDeleting
  Confirming(id: ImageId)
  Deleting(id: ImageId)
  FailedToDelete(id: ImageId, error: DeleteError)
  /// 画像は、もう一覧にない
  Finished(result: DeleteResult)
}

/// 最後に押した「コピー」の結果
pub type Copy {
  NotCopied
  /// 結果を待っている
  Copying(id: ImageId)
  Copied(id: ImageId)
  FailedToCopy(id: ImageId)
}

pub type DeleteResult {
  Deleted
  /// 残った画像は、サーバーが後で消す
  Accepted
}

pub type DeleteError {
  LoginExpired
  /// 別のアカウントでログインし直しているか、すでに削除されている。
  /// どちらかは分からないので、画像を一覧に残す
  NotFound
  /// つながらないか、期待した応答ではない。削除できていることもある
  NotConfirmed
  /// 1 日に使える回数を超えた。この要求は API に届いていない
  DeleteLimitReached
}

pub type LoadError {
  NotLoggedIn
  /// つながらないか、期待した応答ではない
  RequestFailed
  /// 1 日に使える回数を超えた
  LoadLimitReached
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
  /// 画像を読み込めなかった。通信の失敗だけのこともある
  Unloaded(url: String)
  /// API の返した URL が、この画像の URL の形ではない
  Unavailable
}

pub type Message {
  UserClickedOpen
  UserClickedMore
  ApiLoadedPage(request: Int, page: Result(Page, LoadError))
  /// 画像がないか、つながらない
  BrowserFailedToLoadPicture(ImageId)
  /// markdown は、コピーする文
  UserClickedCopy(id: ImageId, markdown: String)
  BrowserCopied(ImageId)
  BrowserFailedToCopy(ImageId)
  UserClickedDelete(ImageId)
  UserCancelledDelete
  UserConfirmedDelete
  ApiAnsweredDelete(id: ImageId, result: Result(DeleteResult, DeleteError))
  UserClickedClose
  /// 閉じるボタンのほかに、Esc キーなどでも閉じる
  BrowserClosedDialog
}

const dialog_id = "gallery"

const list_id = "gallery-list"

const question_id = "delete-question"

const cancel_id = "cancel-delete"

const result_id = "delete-result"

const confirmation_id = "delete-confirmation"

const uncopied_id = "uncopied"

fn delete_button_id(id: ImageId) -> String {
  "delete-" <> image_id.to_string(id)
}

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
        Open(
          last_request: request,
          images: [],
          progress: Loading(after: None),
          deletion: NotDeleting,
          copy: NotCopied,
        ),
        effect.batch([dialog.open(dialog_id), load(request, after: None)]),
      )
    }
    UserClickedMore ->
      case gallery {
        Open(progress: Loaded(next: Some(_) as after), ..) as gallery ->
          reload(Open(..gallery, progress: Loading(after:)), after:)
        Open(progress: FailedToLoad(after:, error: RequestFailed), ..) as gallery
        | Open(progress: FailedToLoad(after:, error: LoadLimitReached), ..) as gallery ->
          reload(Open(..gallery, progress: Retrying(after:)), after:)
        // 別のアカウントでログインし直すと、2 人の画像が混ざるので、初めから読む
        Open(progress: FailedToLoad(after: _, error: NotLoggedIn), ..) as gallery ->
          reload(
            Open(
              ..gallery,
              images: [],
              progress: Retrying(after: None),
              deletion: clear_deletion(gallery.deletion),
              copy: NotCopied,
            ),
            after: None,
          )
        // 続けて押した 2 回目
        Open(progress: Loading(after: _), ..)
        | Open(progress: Retrying(after: _), ..)
        | Open(progress: Loaded(next: None), ..)
        | Closed(..) -> #(gallery, effect.none())
      }
    ApiLoadedPage(request:, page:) ->
      case gallery {
        Open(last_request:, images:, progress: Loading(after:) as progress, ..) as gallery
          | Open(
            last_request:,
            images:,
            progress: Retrying(after:) as progress,
            ..,
          ) as gallery
          if request == last_request
        ->
          case page {
            Ok(Page(images: loaded, next:)) -> #(
              Open(
                ..gallery,
                images: list.append(images, loaded),
                progress: Loaded(next:),
              ),
              move_focus(after: progress),
            )
            Error(error) -> #(
              Open(..gallery, progress: FailedToLoad(after:, error:)),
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
              True ->
                PublishedImage(..image, picture: case image.picture {
                  Shown(url:) | Linked(url:) | Unloaded(url:) -> Unloaded(url:)
                  Stopped -> Stopped
                  Unavailable -> Unavailable
                })
              False -> image
            }
          }
          #(Open(..gallery, images:), effect.none())
        }
        Closed(..) -> #(gallery, effect.none())
      }
    UserClickedCopy(id:, markdown:) ->
      case gallery {
        Open(..) as gallery -> #(
          // 同じ画像をもう一度コピーしても読み上げるように、前の結果を消す
          Open(..gallery, copy: Copying(id:)),
          clipboard.copy(
            markdown,
            on_copied: BrowserCopied(id),
            on_failed: BrowserFailedToCopy(id),
          ),
        )
        Closed(..) -> #(gallery, effect.none())
      }
    BrowserCopied(id) -> finish_copy(gallery, id, Copied(id:), effect.none())
    BrowserFailedToCopy(id) ->
      // 一覧の下の端では、行の下に出す文が、画面の外になる
      finish_copy(gallery, id, FailedToCopy(id:), scroll.show(uncopied_id))
    UserClickedDelete(id) ->
      case gallery {
        Open(deletion: NotDeleting, ..) as gallery
        | Open(deletion: Confirming(id: _), ..) as gallery
        | Open(deletion: FailedToDelete(..), ..) as gallery
        | Open(deletion: Finished(result: _), ..) as gallery -> #(
          Open(..gallery, deletion: Confirming(id:)),
          // 続けて Enter を押しても削除しないように、「キャンセル」に移す
          focus.move(to: cancel_id),
        )
        // 応答を待つ間に替えると、結果を知らせられない
        Open(deletion: Deleting(id: _), ..) | Closed(..) -> #(
          gallery,
          effect.none(),
        )
      }
    UserCancelledDelete ->
      case gallery {
        Open(deletion: Confirming(id:), ..) as gallery
        | Open(deletion: FailedToDelete(id:, error: _), ..) as gallery -> #(
          Open(..gallery, deletion: NotDeleting),
          focus.move(to: delete_button_id(id)),
        )
        Open(deletion: NotDeleting, ..)
        | Open(deletion: Deleting(id: _), ..)
        | Open(deletion: Finished(result: _), ..)
        | Closed(..) -> #(gallery, effect.none())
      }
    UserConfirmedDelete ->
      case gallery {
        Open(deletion: Confirming(id:), ..) as gallery
        | Open(deletion: FailedToDelete(id:, error: _), ..) as gallery -> #(
          Open(..gallery, deletion: Deleting(id:)),
          delete(id),
        )
        // 続けて押した 2 回目
        Open(deletion: Deleting(id: _), ..)
        | Open(deletion: NotDeleting, ..)
        | Open(deletion: Finished(result: _), ..)
        | Closed(..) -> #(gallery, effect.none())
      }
    ApiAnsweredDelete(id:, result: Ok(result)) -> remove(gallery, id, result)
    ApiAnsweredDelete(id:, result: Error(error)) ->
      case gallery {
        Open(deletion: Deleting(id: target), ..) as gallery if target == id -> #(
          Open(..gallery, deletion: FailedToDelete(id:, error:)),
          // 一覧の下の端では、理由の分だけ下がったボタンが、画面の外になる
          scroll.show(confirmation_id),
        )
        // 一覧を閉じた後に届いた
        Open(..) | Closed(..) -> #(gallery, effect.none())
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

fn finish_copy(
  gallery: Gallery,
  id: ImageId,
  copy: Copy,
  effect: Effect(Message),
) -> #(Gallery, Effect(Message)) {
  case gallery {
    Open(copy: Copying(id: target), ..) as gallery if target == id -> #(
      Open(..gallery, copy:),
      effect,
    )
    // 一覧を閉じたか、初めから読み直した後に届いた
    Open(..) | Closed(..) -> #(gallery, effect.none())
  }
}

// 新しい番号で読む。前に頼んだ分の応答は、捨てることになる
fn reload(
  gallery: Gallery,
  after after: Option(String),
) -> #(Gallery, Effect(Message)) {
  let request = gallery.last_request + 1
  let gallery = case gallery {
    Open(..) as gallery -> Open(..gallery, last_request: request)
    Closed(..) -> Closed(last_request: request)
  }
  #(gallery, load(request, after:))
}

/// 前の一覧で出した確認と結果を消す。頼んだ削除は、応答を待つ
fn clear_deletion(deletion: Deletion) -> Deletion {
  case deletion {
    Deleting(id: _) -> deletion
    NotDeleting
    | Confirming(id: _)
    | FailedToDelete(..)
    | Finished(result: _) -> NotDeleting
  }
}

fn remove(
  gallery: Gallery,
  id: ImageId,
  result: DeleteResult,
) -> #(Gallery, Effect(Message)) {
  case gallery {
    Closed(..) -> #(gallery, effect.none())
    Open(images:, progress:, deletion:, ..) as gallery -> {
      let images = list.filter(images, fn(image) { image.id != id })
      // 押したボタンは、画像と一緒に消える
      let #(deletion, focus) = case deletion {
        Confirming(id: target)
          | Deleting(id: target)
          | FailedToDelete(id: target, error: _)
          if target == id
        -> #(Finished(result:), focus.move(to: result_id))
        // 一覧を閉じて、開き直した後に届いた
        NotDeleting
        | Confirming(id: _)
        | Deleting(id: _)
        | FailedToDelete(..)
        | Finished(result: _) -> #(deletion, focus.restore(to: list_id))
      }
      let gallery = Open(..gallery, images:, deletion:)
      case progress {
        // 削除する前に読んだ画像が、後から届くことがある
        Loading(after:) | Retrying(after:) -> {
          let #(gallery, loading) = reload(gallery, after:)
          #(gallery, effect.batch([focus, loading]))
        }
        Loaded(next: _) | FailedToLoad(..) -> #(gallery, focus)
      }
    }
  }
}

fn delete(id: ImageId) -> Effect(Message) {
  use dispatch <- effect.from
  use answer <- api.delete("/api/images/" <> image_id.to_string(id))
  dispatch(ApiAnsweredDelete(id:, result: read_delete(answer)))
}

fn read_delete(answer: Answer) -> Result(DeleteResult, DeleteError) {
  case answer {
    Answered(status: 204, body: _) -> Ok(Deleted)
    Answered(status: 202, body: _) -> Ok(Accepted)
    Answered(status: 401, body: _) -> Error(LoginExpired)
    Answered(status: 404, body: _) -> Error(NotFound)
    api.RequestLimitReached -> Error(DeleteLimitReached)
    Answered(..) | Unreachable -> Error(NotConfirmed)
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
    api.RequestLimitReached -> Error(LoadLimitReached)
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
  let picture = case is_stopped, url == image_link.to_url(id), reduces_motion {
    True, _, _ -> Stopped
    False, False, _ -> Unavailable
    False, True, True -> Linked(url:)
    False, True, False -> Shown(url:)
  }
  let published_at = local_time.format(seconds)
  decode.success(PublishedImage(id:, phrase:, published_at:, picture:))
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
        Open(deletion: Finished(result:), ..) -> view_result(result)
        Open(..) | Closed(..) -> element.none()
      },
      case gallery {
        Closed(..) -> element.none()
        Open(last_request: _, images:, progress:, deletion:, copy:) ->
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
              // 画像が消えても、ほかの行のフォーカスと画像を変えない
              keyed.ul([], {
                use image <- list.map(images)
                #(
                  image_id.to_string(image.id),
                  view_image(image, deletion, copy),
                )
              }),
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

/// 結果を読み上げるように、フォーカスを移す
fn view_result(result: DeleteResult) -> Element(Message) {
  let Description(title:, detail:) = describe_result(result)
  html.div(
    [
      attribute.id(result_id),
      attribute.class("result"),
      attribute.tabindex(-1),
    ],
    [html.p([], text.view(title)), view_detail(detail)],
  )
}

fn view_detail(detail: Option(String)) -> Element(Message) {
  case detail {
    Some(detail) -> text.view_detail(detail)
    None -> element.none()
  }
}

fn view_image(
  image: PublishedImage,
  deletion: Deletion,
  copy: Copy,
) -> Element(Message) {
  let PublishedImage(id:, phrase: _, published_at:, picture:) = image
  let confirmation = case deletion {
    Confirming(id: target) if target == id ->
      Some(view_confirmation(image, None))
    Deleting(id: target) if target == id ->
      Some(view_confirmation(image, Some(Waiting)))
    FailedToDelete(id: target, error:) if target == id ->
      Some(view_confirmation(image, Some(Failed(error:))))
    NotDeleting
    | Confirming(id: _)
    | Deleting(id: _)
    | FailedToDelete(..)
    | Finished(result: _) -> None
  }
  html.li([], [
    html.div([attribute.class("picture")], [
      case picture {
        // 隣に日時があり、文言はボタンの名前に入っているので、読み上げでは飛ばす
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
              attribute.aria_label(name_image(image) <> " の画像を表示"),
            ],
            [html.text("画像を表示")],
          )
        Stopped -> html.text("停止中")
        Unloaded(url: _) | Unavailable -> html.text("表示できません")
      },
    ]),
    html.div([attribute.class("about")], [
      // 文言は画像を見れば分かるので、出さない
      html.p([attribute.class("date")], [html.text(published_at)]),
      html.div([attribute.role("status")], case copy {
        Copied(id: target) if target == id -> [text.view_detail("コピーしました")]
        NotCopied | Copying(id: _) | Copied(id: _) | FailedToCopy(id: _) -> []
      }),
    ]),
    html.div([attribute.class("tools")], [
      view_copy_button(image),
      case confirmation {
        // 1 つの行に「削除」を 2 つ並べない
        Some(_) -> element.none()
        None -> view_delete_button(image, deletion)
      },
    ]),
    case copy, markdown(image) {
      FailedToCopy(id: target), Some(markdown) if target == id ->
        html.div(
          [
            attribute.id(uncopied_id),
            attribute.class("uncopied"),
            attribute.role("alert"),
          ],
          image_link.view_uncopied(markdown),
        )
      NotCopied, _
      | Copying(id: _), _
      | Copied(id: _), _
      | FailedToCopy(id: _), _
      -> element.none()
    },
    option.unwrap(confirmation, element.none()),
  ])
}

fn view_delete_button(
  image: PublishedImage,
  deletion: Deletion,
) -> Element(Message) {
  html.button(
    [
      attribute.type_("button"),
      attribute.id(delete_button_id(image.id)),
      attribute.class("link"),
      // 同じ「削除」が並ぶので、読み上げで、どの画像のボタンかが分かるようにする
      attribute.aria_label(name_image(image) <> " を削除"),
      attribute.aria_disabled(is_waiting(deletion)),
      on_first_click(UserClickedDelete(image.id)),
    ],
    [html.text("削除")],
  )
}

/// ダブルクリックの 2 回目では、何もしない。
/// 確認を開くと一覧が動くので、2 回目が、下に来た別のボタンに当たることがある。
/// 指で押したときと、間を空けて押したときは、2 回目も 1 と数えるブラウザがある
fn on_first_click(message: Message) -> Attribute(Message) {
  event.on("click", {
    // キーボードで押したときは 0
    use count <- decode.optional_field("detail", 0, decode.int)
    case count <= 1 {
      True -> decode.success(message)
      False -> decode.failure(message, "1 回目のクリック")
    }
  })
}

// 停止中の画像は、貼り付けても出ないので、コピーさせない。
// 読み込めなかった画像は、通信の失敗だけのこともあるので、コピーできるままにする
fn markdown(image: PublishedImage) -> Option(String) {
  case image.picture {
    Shown(url:) | Linked(url:) | Unloaded(url:) ->
      Some(image_link.to_markdown(url, image.phrase))
    Stopped | Unavailable -> None
  }
}

fn view_copy_button(image: PublishedImage) -> Element(Message) {
  case markdown(image) {
    Some(markdown) ->
      html.button(
        [
          attribute.type_("button"),
          attribute.class("link"),
          attribute.aria_label(name_image(image) <> " の Markdown をコピー"),
          on_first_click(UserClickedCopy(id: image.id, markdown:)),
        ],
        [
          html.span([], [
            // 狭い画面では、「コピー」だけにする
            html.span([attribute.class("long")], [html.text("Markdown を")]),
            html.text("コピー"),
          ]),
        ],
      )
    None -> element.none()
  }
}

fn name_image(image: PublishedImage) -> String {
  image.published_at <> " の " <> phrase.to_text(image.phrase)
}

fn is_waiting(deletion: Deletion) -> Bool {
  case deletion {
    Deleting(id: _) -> True
    NotDeleting
    | Confirming(id: _)
    | FailedToDelete(..)
    | Finished(result: _) -> False
  }
}

type Status {
  Waiting
  Failed(error: DeleteError)
}

fn view_confirmation(
  image: PublishedImage,
  status: Option(Status),
) -> Element(Message) {
  let button = fn(name, message, attributes, label) {
    html.button(
      [
        attribute.type_("button"),
        attribute.aria_label(name_image(image) <> name),
        // disabled にするとフォーカスが外れるので、押せないことだけを伝える
        attribute.aria_disabled(status == Some(Waiting)),
        on_first_click(message),
        ..attributes
      ],
      [html.text(label)],
    )
  }
  html.div([attribute.id(confirmation_id), attribute.class("confirmation")], [
    html.div([attribute.id(question_id)], [
      html.p([], text.view("この画像を削除しますか？")),
      text.view_detail("削除すると元に戻せません。"),
      text.view_detail("GitHub などに貼った画像も表示されなくなります。"),
    ]),
    html.div([attribute.role("status")], case status {
      None -> []
      Some(Waiting) -> [html.p([], text.view("削除しています"))]
      Some(Failed(error:)) -> {
        let Description(title:, detail:) = describe_delete_error(error)
        [
          html.p([attribute.class("error")], text.view(title)),
          view_detail(detail),
        ]
      }
    }),
    html.div([attribute.class("choices")], [
      // 同じ所を 2 度押すと、確認を開いて動いた行の、右端のボタンに当たることがある。
      // 確認を読まずに削除しないように、右端は「キャンセル」にする
      button(" の削除を確定", UserConfirmedDelete, [attribute.class("delete")], "削除"),
      button(
        " の削除をキャンセル",
        UserCancelledDelete,
        [
          attribute.id(cancel_id),
          attribute.class("link"),
          // 確認を開くとここにフォーカスが移るので、確認の文も読み上げる
          attribute.aria_describedby(question_id),
        ],
        "キャンセル",
      ),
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
        view_detail(detail),
      ]
    }
  }
}

fn view_more_button(progress: Progress) -> Element(Message) {
  let button = fn(label, is_loading) {
    html.button(
      [
        attribute.type_("button"),
        attribute.class("link"),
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

const not_loaded = "公開した画像を読み込めませんでした"

fn describe_error(error: LoadError) -> Description {
  case error {
    NotLoggedIn ->
      Description("ログインの有効期限が切れています", Some("別のタブでログインしてから、「もう一度読み込む」を押してください。"))
    RequestFailed -> Description(not_loaded, None)
    LoadLimitReached -> Description(not_loaded, Some(text.request_limit))
  }
}

fn describe_result(result: DeleteResult) -> Description {
  case result {
    Deleted -> Description("削除しました", Some("ブラウザや GitHub には、しばらく画像が残ることがあります。"))
    Accepted ->
      Description(
        "削除を受け付けました",
        Some("画像が消えるまで、しばらくかかることがあります。もう一度削除する必要はありません。"),
      )
  }
}

const not_deleted = "この画像を削除できませんでした"

fn describe_delete_error(error: DeleteError) -> Description {
  case error {
    LoginExpired ->
      Description("ログインの有効期限が切れています", Some("別のタブでログインしてから、もう一度「削除」を押してください。"))
    NotFound ->
      Description(
        not_deleted,
        Some("別のアカウントでログインしているか、すでに削除されています。公開したアカウントでログインしているか、確かめてください。"),
      )
    NotConfirmed -> Description("削除できたか確認できませんでした", Some("もう一度「削除」を押してください。"))
    DeleteLimitReached -> Description(not_deleted, Some(text.request_limit))
  }
}
