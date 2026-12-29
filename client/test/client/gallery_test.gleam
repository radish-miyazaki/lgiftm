import client/account.{
  Checking, JustLoggedOut, LoggedIn, LoggedOut, LoggingIn, LoggingOut, Unchecked,
}
import client/gallery.{
  type Gallery, type PublishedImage, ApiLoadedPage, BrowserClosedDialog,
  BrowserFailedToLoadPicture, Closed, FailedToLoad, Linked, Loaded, Loading,
  NotLoggedIn, Open, Page, PublishedImage, RequestFailed, Retrying, Shown,
  Stopped, Unavailable, UserClickedMore, UserClickedOpen, closed,
}
import client/page
import core/image_id
import core/phrase
import gleam/list
import gleam/option.{None, Some}
import gleam/string
import lustre/dev/query
import lustre/effect

const url = "https://img.example/i/a.gif"

const more = "もっと見る"

fn image(letter: String) -> PublishedImage {
  let assert Ok(id) = image_id.parse(string.repeat(letter, 26))
  PublishedImage(
    id:,
    phrase: phrase.ShipIt,
    published_at: "2026/12/29 9:05",
    picture: Shown(url:),
  )
}

fn send(gallery: Gallery, messages: List(gallery.Message)) -> Gallery {
  use gallery, message <- list.fold(messages, gallery)
  gallery.update(gallery, message).0
}

fn shows(gallery: Gallery, text: String) -> Bool {
  query.has(gallery.view(gallery), query.text(text))
}

fn has(gallery: Gallery, selector: query.Selector) -> Bool {
  query.has(gallery.view(gallery), selector)
}

pub fn button_is_shown_only_when_logged_in_test() {
  use #(account, expected) <- list.each([
    #(LoggedIn, True),
    #(Checking, False),
    #(Unchecked, False),
    #(LoggedOut, False),
    #(LoggingIn, False),
    #(LoggingOut, False),
    #(JustLoggedOut, False),
  ])
  use image <- list.each([None, Some(page.Still(name: "a.png"))])
  let model = page.Model(image:, notice: None, account:, gallery: closed)
  let buttons =
    query.find(page.view(model), query.element(query.class("buttons")))
  let assert Ok(buttons) = buttons
  assert query.has(buttons, query.text("公開した画像")) == expected
}

pub fn pages_are_added_in_order_test() {
  let gallery = send(closed, [UserClickedOpen])
  assert gallery
    == Open(last_request: 1, images: [], progress: Loading(after: None))
  assert shows(gallery, "読み込んでいます")
  assert !shows(gallery, more)

  let images = [image("a"), image("b")]
  let first = Page(images:, next: Some("1.b"))
  let gallery = send(gallery, [ApiLoadedPage(request: 1, page: Ok(first))])
  assert gallery
    == Open(last_request: 1, images:, progress: Loaded(next: Some("1.b")))
  assert shows(gallery, more)
  assert shows(gallery, "Ship it!")
  assert shows(gallery, "2026/12/29 9:05")

  let gallery = send(gallery, [UserClickedMore])
  assert gallery
    == Open(last_request: 2, images:, progress: Loading(after: Some("1.b")))
  // 続けて押した 2 回目
  assert gallery.update(gallery, UserClickedMore) == #(gallery, effect.none())
  assert has(gallery, query.attribute("aria-disabled", "true"))

  let last = Page(images: [image("c")], next: None)
  let gallery = send(gallery, [ApiLoadedPage(request: 2, page: Ok(last))])
  assert gallery
    == Open(
      last_request: 2,
      images: [image("a"), image("b"), image("c")],
      progress: Loaded(next: None),
    )
  assert !shows(gallery, more)
  let count = query.text("3\u{a0}枚を表示しています")
  assert has(gallery, query.and(query.class("detail"), count))
}

pub fn last_page_can_be_empty_test() {
  let images = [image("a")]
  let gallery =
    Open(last_request: 2, images:, progress: Loading(after: Some("1.a")))
    |> send([ApiLoadedPage(request: 2, page: Ok(Page(images: [], next: None)))])
  assert gallery == Open(last_request: 2, images:, progress: Loaded(next: None))
  assert !shows(gallery, "公開した画像はまだありません")
}

pub fn empty_gallery_is_explained_test() {
  let gallery =
    send(closed, [
      UserClickedOpen,
      ApiLoadedPage(request: 1, page: Ok(Page(images: [], next: None))),
    ])
  assert shows(gallery, "公開した画像はまだありません")
  assert !shows(gallery, more)
}

pub fn failure_keeps_images_and_can_be_retried_test() {
  use #(error, title, detail) <- list.each([
    #(RequestFailed, "公開した画像を読み込めませんでした", ""),
    #(NotLoggedIn, "ログインの有効期限が切れています", "別のタブでログインしてから、「もう一度読み込む」を押してください。"),
  ])
  use #(images, after) <- list.each([
    #([], None),
    #([image("a")], Some("1.a")),
  ])
  use progress <- list.each([Loading(after:), Retrying(after:)])
  let gallery =
    Open(last_request: 1, images:, progress:)
    |> send([ApiLoadedPage(request: 1, page: Error(error))])
  assert gallery
    == Open(last_request: 1, images:, progress: FailedToLoad(after:, error:))
  let title = query.text(title)
  assert has(gallery, query.and(query.class("error"), title))
  assert has(gallery, query.class("detail")) == { detail != "" }
  assert detail == "" || shows(gallery, detail)
  assert shows(gallery, "もう一度読み込む")
  // 別のアカウントでログインし直しても、2 人の画像を混ぜない
  let #(images, after) = case error {
    RequestFailed -> #(images, after)
    NotLoggedIn -> #([], None)
  }
  let retrying = send(gallery, [UserClickedMore])
  assert retrying == Open(last_request: 2, images:, progress: Retrying(after:))
  // 押したボタンを残したまま、続けて押せないようにする
  assert has(
    retrying,
    query.and(query.text("もう一度読み込む"), query.attribute("aria-disabled", "true")),
  )
  assert gallery.update(retrying, UserClickedMore) == #(retrying, effect.none())
  let page = Ok(Page(images: [image("b")], next: None))
  assert send(retrying, [ApiLoadedPage(request: 2, page:)])
    == Open(
      last_request: 2,
      images: list.append(images, [image("b")]),
      progress: Loaded(next: None),
    )
}

pub fn unloaded_picture_is_explained_test() {
  let gallery =
    Open(
      last_request: 1,
      images: [image("a"), image("b")],
      progress: Loaded(next: None),
    )
  let failed = send(gallery, [BrowserFailedToLoadPicture(image("a").id)])
  let picture = Unavailable
  assert failed
    == Open(
      last_request: 1,
      images: [PublishedImage(..image("a"), picture:), image("b")],
      progress: Loaded(next: None),
    )
  assert shows(failed, "表示できません")
  assert !shows(gallery, "表示できません")
  // 閉じた後に届く
  let failed = BrowserFailedToLoadPicture(image("a").id)
  assert gallery.update(closed, failed) == #(closed, effect.none())
}

pub fn answer_to_previous_request_is_ignored_test() {
  // 読み込みの途中で閉じて、すぐに開き直す
  let reopened =
    send(closed, [UserClickedOpen, BrowserClosedDialog, UserClickedOpen])
  let page = Ok(Page(images: [image("a")], next: None))
  use gallery <- list.each([
    reopened,
    send(reopened, [BrowserClosedDialog]),
    send(reopened, [ApiLoadedPage(request: 2, page:)]),
  ])
  use page <- list.each([page, Error(RequestFailed)])
  let late = ApiLoadedPage(request: 1, page:)
  assert gallery.update(gallery, late) == #(gallery, effect.none())
}

pub fn picture_is_requested_only_when_shown_test() {
  use #(picture, has_image, has_link, is_stopped) <- list.each([
    #(Shown(url:), True, False, False),
    #(Linked(url:), False, True, False),
    #(Stopped, False, False, True),
    #(Unavailable, False, False, False),
  ])
  let images = [PublishedImage(..image("a"), picture:)]
  let gallery = Open(last_request: 1, images:, progress: Loaded(next: None))
  assert has(gallery, query.attribute("src", url)) == has_image
  assert has(gallery, query.attribute("href", url)) == has_link
  // 読み上げでは飛ばし、画面に入るまで読み込まない
  let image =
    query.tag("img")
    |> query.and(query.attribute("alt", ""))
    |> query.and(query.attribute("loading", "lazy"))
  assert has(gallery, image) == has_image
  assert has(gallery, query.tag("img")) == has_image
  assert shows(gallery, "表示できません") == { picture == Unavailable }
  // 見えている文も名前に入れ、編集の画面が消えないように、別のタブで開く
  let link =
    query.tag("a")
    |> query.and(query.aria("label", "2026/12/29 9:05 の Ship it! の画像を表示"))
    |> query.and(query.attribute("target", "_blank"))
    |> query.and(query.text("画像を表示"))
  assert has(gallery, link) == has_link
  assert shows(gallery, "停止中") == is_stopped
  assert shows(gallery, "Ship it!")
  assert shows(gallery, "2026/12/29 9:05")
}

pub fn status_is_read_aloud_test() {
  use #(progress, text) <- list.each([
    #(Loading(after: None), "読み込んでいます"),
    #(Retrying(after: None), "読み込んでいます"),
    #(Loaded(next: None), "1\u{a0}枚を表示しています"),
    #(FailedToLoad(after: None, error: RequestFailed), "公開した画像を読み込めませんでした"),
  ])
  let gallery = Open(last_request: 1, images: [image("a")], progress:)
  let status = query.element(query.attribute("role", "status"))
  let assert Ok(status) = query.find(gallery.view(gallery), status)
  assert query.has(status, query.text(text))
}

pub fn dialog_remains_after_closing_test() {
  let images = [image("a")]
  let gallery =
    Open(last_request: 1, images:, progress: Loaded(next: None))
    |> send([BrowserClosedDialog])
  assert gallery == Closed(last_request: 1)
  let view = gallery.view(gallery)
  assert query.has(
    view,
    query.and(query.id("gallery"), query.aria("label", "公開した画像")),
  )
  assert !query.has(view, query.tag("li"))
}

pub fn other_operations_continue_behind_gallery_test() {
  let model =
    page.Model(
      image: Some(page.Still(name: "a.png")),
      notice: Some(page.Publishing),
      account: LoggedIn,
      gallery: closed,
    )
  let #(opened, _) =
    page.update(model, page.GallerySentMessage(UserClickedOpen))
  let gallery =
    Open(last_request: 1, images: [], progress: Loading(after: None))
  assert opened == page.Model(..model, gallery:)
}
