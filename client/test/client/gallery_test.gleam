import client/account.{
  Checking, JustLoggedOut, LoggedIn, LoggedOut, LoggingIn, LoggingOut,
  Rechecking, Unchecked,
}
import client/gallery.{
  type Deletion, type Gallery, type PublishedImage, Accepted, ApiAnsweredDelete,
  ApiLoadedPage, BrowserClosedDialog, BrowserCopied, BrowserFailedToCopy,
  BrowserFailedToLoadPicture, Closed, Confirming, Copied, Copying,
  DeleteLimitReached, Deleted, Deleting, FailedToCopy, FailedToDelete,
  FailedToLoad, Finished, Linked, LoadLimitReached, Loaded, Loading,
  LoginExpired, NotConfirmed, NotCopied, NotDeleting, NotFound, NotLoggedIn,
  Open, Page, PublishedImage, RequestFailed, Retrying, Shown, Stopped,
  Unavailable, Unloaded, UserCancelledDelete, UserClickedCopy, UserClickedDelete,
  UserClickedMore, UserClickedOpen, UserConfirmedDelete, closed,
}
import client/page
import core/image_id
import core/phrase
import gleam/json
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/string
import lustre
import lustre/dev/query
import lustre/dev/simulate
import lustre/effect
import lustre/element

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
    #(Rechecking, False),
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
    == Open(
      last_request: 1,
      images: [],
      progress: Loading(after: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert shows(gallery, "読み込んでいます")
  assert !shows(gallery, more)

  let images = [image("a"), image("b")]
  let first = Page(images:, next: Some("1.b"))
  let gallery = send(gallery, [ApiLoadedPage(request: 1, page: Ok(first))])
  assert gallery
    == Open(
      last_request: 1,
      images:,
      progress: Loaded(next: Some("1.b")),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert shows(gallery, more)
  assert !shows(gallery, "Ship it!")
  assert shows(gallery, "2026/12/29 9:05")

  let gallery = send(gallery, [UserClickedMore])
  assert gallery
    == Open(
      last_request: 2,
      images:,
      progress: Loading(after: Some("1.b")),
      deletion: NotDeleting,
      copy: NotCopied,
    )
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
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert !shows(gallery, more)
  let count = query.text("3\u{a0}枚を表示しています")
  assert has(gallery, query.and(query.class("detail"), count))
}

pub fn last_page_can_be_empty_test() {
  let images = [image("a")]
  let gallery =
    Open(
      last_request: 2,
      images:,
      progress: Loading(after: Some("1.a")),
      deletion: NotDeleting,
      copy: NotCopied,
    )
    |> send([ApiLoadedPage(request: 2, page: Ok(Page(images: [], next: None)))])
  assert gallery
    == Open(
      last_request: 2,
      images:,
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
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

const request_limit = "今日使える回数の上限に達しました。日本時間の 9\u{a0}時を過ぎると、また使えます。"

pub fn failure_keeps_images_and_can_be_retried_test() {
  use #(error, title, detail) <- list.each([
    #(RequestFailed, "公開した画像を読み込めませんでした", ""),
    #(LoadLimitReached, "公開した画像を読み込めませんでした", request_limit),
    #(NotLoggedIn, "ログインの有効期限が切れています", "別のタブでログインしてから、「もう一度読み込む」を押してください。"),
  ])
  use #(images, after) <- list.each([
    #([], None),
    #([image("a")], Some("1.a")),
  ])
  use progress <- list.each([Loading(after:), Retrying(after:)])
  let gallery =
    Open(
      last_request: 1,
      images:,
      progress:,
      deletion: NotDeleting,
      copy: NotCopied,
    )
    |> send([ApiLoadedPage(request: 1, page: Error(error))])
  assert gallery
    == Open(
      last_request: 1,
      images:,
      progress: FailedToLoad(after:, error:),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  let title = query.text(title)
  assert has(gallery, query.and(query.class("error"), title))
  assert has(gallery, query.class("detail")) == { detail != "" }
  assert detail == "" || shows(gallery, detail)
  assert shows(gallery, "もう一度読み込む")
  // 別のアカウントでログインし直しても、2 人の画像を混ぜない
  let #(images, after) = case error {
    RequestFailed | LoadLimitReached -> #(images, after)
    NotLoggedIn -> #([], None)
  }
  let retrying = send(gallery, [UserClickedMore])
  assert retrying
    == Open(
      last_request: 2,
      images:,
      progress: Retrying(after:),
      deletion: NotDeleting,
      copy: NotCopied,
    )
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
      deletion: NotDeleting,
      copy: NotCopied,
    )
}

pub fn unloaded_picture_is_explained_test() {
  let gallery =
    Open(
      last_request: 1,
      images: [image("a"), image("b")],
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  let failed = send(gallery, [BrowserFailedToLoadPicture(image("a").id)])
  let picture = Unloaded(url:)
  assert failed
    == Open(
      last_request: 1,
      images: [PublishedImage(..image("a"), picture:), image("b")],
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert shows(failed, "表示できません")
  assert !shows(gallery, "表示できません")
  // 閉じた後に届く
  let failed = BrowserFailedToLoadPicture(image("a").id)
  assert gallery.update(closed, failed) == #(closed, effect.none())
  // URL の形が違うか、停止中なら、コピーできるようにしない
  use picture <- list.each([Stopped, Unavailable])
  let images = [PublishedImage(..image("a"), picture:)]
  let gallery = Open(..gallery, images:)
  assert gallery.update(gallery, failed) == #(gallery, effect.none())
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
    #(Unloaded(url:), False, False, False),
    #(Unavailable, False, False, False),
  ])
  let images = [PublishedImage(..image("a"), picture:)]
  let gallery =
    Open(
      last_request: 1,
      images:,
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert has(gallery, query.attribute("src", url)) == has_image
  assert has(gallery, query.attribute("href", url)) == has_link
  // 読み上げでは飛ばし、画面に入るまで読み込まない
  let image =
    query.tag("img")
    |> query.and(query.attribute("alt", ""))
    |> query.and(query.attribute("loading", "lazy"))
  assert has(gallery, image) == has_image
  assert has(gallery, query.tag("img")) == has_image
  assert shows(gallery, "表示できません")
    == { picture == Unavailable || picture == Unloaded(url:) }
  // 見えている文も名前に入れ、編集の画面が消えないように、別のタブで開く
  let link =
    query.tag("a")
    |> query.and(query.aria("label", "2026/12/29 9:05 の Ship it! の画像を表示"))
    |> query.and(query.attribute("target", "_blank"))
    |> query.and(query.text("画像を表示"))
  assert has(gallery, link) == has_link
  assert shows(gallery, "停止中") == is_stopped
  assert !shows(gallery, "Ship it!")
  assert shows(gallery, "2026/12/29 9:05")
}

pub fn status_is_read_aloud_test() {
  use #(progress, text) <- list.each([
    #(Loading(after: None), "読み込んでいます"),
    #(Retrying(after: None), "読み込んでいます"),
    #(Loaded(next: None), "1\u{a0}枚を表示しています"),
    #(FailedToLoad(after: None, error: RequestFailed), "公開した画像を読み込めませんでした"),
  ])
  let gallery =
    Open(
      last_request: 1,
      images: [image("a")],
      progress:,
      deletion: NotDeleting,
      copy: NotCopied,
    )
  // 行にも、コピーの結果を読み上げる所がある
  let status =
    query.element(query.class("more"))
    |> query.descendant(query.attribute("role", "status"))
  let assert Ok(status) = query.find(gallery.view(gallery), status)
  assert query.has(status, query.text(text))
}

pub fn dialog_remains_after_closing_test() {
  let images = [image("a")]
  let gallery =
    Open(
      last_request: 1,
      images:,
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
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
      notice: Some(page.Exporting),
      account: LoggedIn,
      gallery: closed,
    )
  let #(opened, _) =
    page.update(model, page.GallerySentMessage(UserClickedOpen))
  let gallery =
    Open(
      last_request: 1,
      images: [],
      progress: Loading(after: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  assert opened == page.Model(..model, gallery:)
}

const question = "この画像を削除しますか？"

fn open_with(deletion: Deletion) -> Gallery {
  let images = [image("a"), image("b"), image("c")]
  Open(
    last_request: 1,
    images:,
    progress: Loaded(next: Some("1.c")),
    deletion:,
    copy: NotCopied,
  )
}

pub fn deletion_is_confirmed_first_test() {
  let #(b, c) = #(image("b").id, image("c").id)
  let gallery = send(open_with(NotDeleting), [UserClickedDelete(b)])
  assert gallery == open_with(Confirming(b))
  assert shows(gallery, question)
  use detail <- list.each(["削除すると元に戻せません。", "GitHub などに貼った画像も表示されなくなります。"])
  assert has(gallery, query.and(query.class("detail"), query.text(detail)))
  // ほかの画像を押すと、確認はその画像に移る
  assert send(gallery, [UserClickedDelete(c)]) == open_with(Confirming(c))

  let cancelled = send(gallery, [UserCancelledDelete])
  assert cancelled == open_with(NotDeleting)
  assert !shows(cancelled, question)
  // 確認していなければ、削除しない
  assert gallery.update(cancelled, UserConfirmedDelete)
    == #(cancelled, effect.none())
}

pub fn deletion_cannot_be_changed_while_waiting_test() {
  let id = image("b").id
  use deletion <- list.each([
    Confirming(id),
    FailedToDelete(id, LoginExpired),
    FailedToDelete(id, NotFound),
    FailedToDelete(id, NotConfirmed),
  ])
  let gallery = send(open_with(deletion), [UserConfirmedDelete])
  assert gallery == open_with(Deleting(id))
  assert shows(gallery, "削除しています")
  use message <- list.each([
    UserConfirmedDelete,
    UserCancelledDelete,
    UserClickedDelete(id),
    UserClickedDelete(image("c").id),
  ])
  assert gallery.update(gallery, message) == #(gallery, effect.none())
}

pub fn deleted_image_is_removed_test() {
  let id = image("b").id
  use #(result, title, detail) <- list.each([
    #(Deleted, "削除しました", "ブラウザや GitHub には、しばらく画像が残ることがあります。"),
    #(Accepted, "削除を受け付けました", "画像が消えるまで、しばらくかかることがあります。もう一度削除する必要はありません。"),
  ])
  let gallery =
    send(open_with(Deleting(id)), [ApiAnsweredDelete(id, Ok(result))])
  let images = [image("a"), image("c")]
  assert gallery
    == Open(
      last_request: 1,
      images:,
      progress: Loaded(next: Some("1.c")),
      deletion: Finished(result),
      copy: NotCopied,
    )
  assert shows(gallery, title)
  assert shows(gallery, detail)
  assert shows(gallery, "2\u{a0}枚を表示しています")
  // 次の画像を選ぶと、前の結果は消す
  let next = send(gallery, [UserClickedDelete(image("c").id)])
  assert !shows(next, title)
  assert shows(next, question)
}

pub fn failed_deletion_keeps_image_test() {
  let id = image("b").id
  let try_again = "もう一度「削除」を押してください。"
  use #(error, title, detail) <- list.each([
    #(NotConfirmed, "削除できたか確認できませんでした", try_again),
    #(DeleteLimitReached, "この画像を削除できませんでした", request_limit),
    #(LoginExpired, "ログインの有効期限が切れています", "別のタブでログインしてから、" <> try_again),
    // 削除されていないことがあるので、削除したと伝えない
    #(
      NotFound,
      "この画像を削除できませんでした",
      "別のアカウントでログインしているか、すでに削除されています。公開したアカウントでログインしているか、確かめてください。",
    ),
  ])
  let gallery =
    send(open_with(Deleting(id)), [ApiAnsweredDelete(id, Error(error))])
  assert gallery == open_with(FailedToDelete(id, error))
  assert has(gallery, query.and(query.class("error"), query.text(title)))
  assert shows(gallery, detail)
  assert shows(gallery, question)
  assert send(gallery, [UserCancelledDelete]) == open_with(NotDeleting)
}

pub fn late_deletion_answer_does_not_change_other_deletion_test() {
  let #(b, c) = #(image("b").id, image("c").id)
  use deletion <- list.each([
    NotDeleting,
    Confirming(c),
    Deleting(c),
    FailedToDelete(c, NotConfirmed),
    Finished(Accepted),
  ])
  let gallery = open_with(deletion)
  let failed = ApiAnsweredDelete(b, Error(NotFound))
  assert gallery.update(gallery, failed) == #(gallery, effect.none())
  let images = [image("a"), image("c")]
  assert send(gallery, [ApiAnsweredDelete(b, Ok(Deleted))])
    == Open(
      last_request: 1,
      images:,
      progress: Loaded(next: Some("1.c")),
      deletion:,
      copy: NotCopied,
    )
  use result <- list.each([Ok(Deleted), Error(NotConfirmed)])
  assert gallery.update(closed, ApiAnsweredDelete(b, result))
    == #(closed, effect.none())
}

pub fn list_requested_before_deletion_is_read_again_test() {
  let id = image("b").id
  use progress <- list.each([
    Loading(after: None),
    Loading(after: Some("1.c")),
    Retrying(after: Some("1.c")),
  ])
  let gallery =
    Open(
      last_request: 1,
      images: [image("a")],
      progress:,
      deletion: NotDeleting,
      copy: NotCopied,
    )
    |> send([ApiAnsweredDelete(id, Ok(Deleted))])
  assert gallery
    == Open(
      last_request: 2,
      images: [image("a")],
      progress:,
      deletion: NotDeleting,
      copy: NotCopied,
    )
  let page = Ok(Page(images: [image("b")], next: None))
  assert gallery.update(gallery, ApiLoadedPage(request: 1, page:))
    == #(gallery, effect.none())
}

pub fn delete_buttons_are_distinguished_when_read_aloud_test() {
  let id = image("b").id
  let label = fn(suffix, text) {
    query.tag("button")
    |> query.and(query.aria("label", "2026/12/29 9:05 の Ship it!" <> suffix))
    |> query.and(query.text(text))
  }
  let gallery = open_with(Confirming(id))
  assert has(gallery, label(" の削除を確定", "削除"))
  // 確認を開くと、フォーカスがここに移る。確認の文も読み上げる
  let cancel =
    label(" の削除をキャンセル", "キャンセル")
    |> query.and(query.aria("describedby", "delete-question"))
    |> query.and(query.id("cancel-delete"))
  assert has(gallery, cancel)
  let assert Ok(question_area) =
    query.find(
      gallery.view(gallery),
      query.element(query.id("delete-question")),
    )
  assert query.has(question_area, query.text(question))
  assert !has(gallery, query.attribute("aria-disabled", "true"))
  // 待つ間は、どちらも押せないことを伝える
  let waiting = open_with(Deleting(id))
  let disabled = query.attribute("aria-disabled", "true")
  assert has(waiting, query.and(label(" の削除を確定", "削除"), disabled))
  assert has(waiting, query.and(label(" の削除をキャンセル", "キャンセル"), disabled))
  // ほかの 2 枚の「削除」も、待つ間は押せない
  let others = query.and(label(" を削除", "削除"), disabled)
  assert list.length(query.find_all(
      gallery.view(waiting),
      query.element(others),
    ))
    == 2
}

pub fn cancel_is_after_delete_in_confirmation_test() {
  // 同じ所を 2 度押したときに当たる右端を、「キャンセル」にする
  let html =
    open_with(Confirming(image("b").id))
    |> gallery.view
    |> element.to_string
  let assert Ok(#(before, after)) = string.split_once(html, on: " の削除を確定")
  assert !string.contains(before, " の削除をキャンセル")
  assert string.contains(after, " の削除をキャンセル")
}

pub fn progress_and_failure_of_deletion_are_read_aloud_test() {
  let id = image("b").id
  use #(deletion, text) <- list.each([
    // 文を入れる前から置いておかないと、読み上げないブラウザがある
    #(Confirming(id), ""),
    #(Deleting(id), "削除しています"),
    #(FailedToDelete(id, NotConfirmed), "削除できたか確認できませんでした"),
  ])
  let selector =
    query.class("confirmation")
    |> query.element
    |> query.child(query.attribute("role", "status"))
  let assert Ok(status) =
    query.find(gallery.view(open_with(deletion)), selector)
  assert text == "" || query.has(status, query.text(text))
}

pub fn delete_button_is_hidden_while_confirming_test() {
  let id = image("b").id
  let button = query.id("delete-" <> image_id.to_string(id))
  use #(deletion, is_shown) <- list.each([
    #(NotDeleting, True),
    #(Confirming(image("c").id), True),
    #(Finished(Deleted), True),
    // 1 つの行に「削除」を 2 つ並べない
    #(Confirming(id), False),
    #(Deleting(id), False),
    #(FailedToDelete(id, NotConfirmed), False),
  ])
  let gallery = open_with(deletion)
  assert has(gallery, button) == is_shown
  assert shows(gallery, question)
    == { deletion != NotDeleting && deletion != Finished(Deleted) }
}

pub fn reading_from_start_clears_previous_confirmation_test() {
  let id = image("b").id
  use #(deletion, expected) <- list.each([
    #(NotDeleting, NotDeleting),
    #(Confirming(id), NotDeleting),
    #(FailedToDelete(id, LoginExpired), NotDeleting),
    #(Finished(Deleted), NotDeleting),
    // 応答を待っている削除は、結果を知らせる
    #(Deleting(id), Deleting(id)),
  ])
  let failed = fn(error) {
    let progress = FailedToLoad(after: Some("1.c"), error:)
    Open(
      last_request: 1,
      images: [image("b")],
      progress:,
      deletion:,
      copy: Copied(id),
    )
  }
  let progress = Retrying(after: None)
  assert send(failed(NotLoggedIn), [UserClickedMore])
    == Open(
      last_request: 2,
      images: [],
      progress:,
      deletion: expected,
      copy: NotCopied,
    )
  // 続きを読み直すだけなら、画像と一緒に残す
  let progress = Retrying(after: Some("1.c"))
  let images = [image("b")]
  assert send(failed(RequestFailed), [UserClickedMore])
    == Open(last_request: 2, images:, progress:, deletion:, copy: Copied(id))
}

pub fn copy_result_is_shown_on_its_row_test() {
  let #(a, b) = #(image("a").id, image("b").id)
  let markdown = "![Ship it!](" <> url <> ")"
  let images = [image("a"), image("b")]
  let open = fn(copy) {
    Open(
      last_request: 1,
      images:,
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy:,
    )
  }
  let in_rows = fn(gallery, selector) {
    query.find_all(gallery.view(gallery), query.element(query.tag("li")))
    |> list.map(query.has(_, selector))
  }
  let label = query.aria("label", "2026/12/29 9:05 の Ship it! の Markdown をコピー")
  assert in_rows(open(NotCopied), label) == [True, True]
  // 結果を読み上げられるように、コピーする前から置いておく
  let status = query.attribute("role", "status")
  assert in_rows(open(NotCopied), status) == [True, True]

  let copying = send(open(NotCopied), [UserClickedCopy(id: b, markdown:)])
  assert copying == open(Copying(b))
  let copied = send(copying, [BrowserCopied(b)])
  assert copied == open(Copied(b))
  assert in_rows(copied, query.text("コピーしました")) == [False, True]
  // もう一度押すと、前の結果を消してからコピーする
  assert send(copied, [UserClickedCopy(id: b, markdown:)]) == copying
  assert in_rows(copying, query.text("コピーしました")) == [False, False]

  // コピーできなければ、選んでコピーできるように出す
  let failed = send(copying, [BrowserFailedToCopy(b)])
  assert failed == open(FailedToCopy(b))
  assert in_rows(failed, query.text("コピーできませんでした")) == [False, True]
  assert in_rows(failed, query.and(query.class("url"), query.text(markdown)))
    == [False, True]
  assert in_rows(failed, query.attribute("role", "alert")) == [False, True]
  assert !shows(failed, "コピーしました")

  assert gallery.update(closed, UserClickedCopy(id: a, markdown:))
    == #(closed, effect.none())
  // 待っていない結果は、捨てる
  use late <- list.each([BrowserCopied(a), BrowserFailedToCopy(a)])
  use gallery <- list.each([
    closed,
    open(NotCopied),
    copying,
    copied,
    failed,
    open(Copied(a)),
    open(FailedToCopy(a)),
  ])
  assert gallery.update(gallery, late) == #(gallery, effect.none())
}

pub fn stopped_image_cannot_be_copied_test() {
  use #(picture, expected) <- list.each([
    #(Shown(url:), True),
    #(Linked(url:), True),
    // 通信の失敗だけのこともある
    #(Unloaded(url:), True),
    #(Stopped, False),
    #(Unavailable, False),
  ])
  let gallery =
    Open(
      last_request: 1,
      images: [PublishedImage(..image("a"), picture:)],
      progress: Loaded(next: None),
      deletion: NotDeleting,
      copy: NotCopied,
    )
  let label = "2026/12/29 9:05 の Ship it! の Markdown をコピー"
  assert has(gallery, query.aria("label", label)) == expected
}

// その名前のボタンを押したときに送るメッセージ
fn click(gallery: Gallery, label: String) -> Option(gallery.Message) {
  lustre.application(
    init: fn(_) { #(None, effect.none()) },
    update: fn(_, message) { #(Some(message), effect.none()) },
    view: fn(_) { gallery.view(gallery) },
  )
  |> simulate.start(Nil)
  |> simulate.click(on: query.element(query.aria("label", label)))
  |> simulate.model
}

pub fn row_buttons_send_their_image_test() {
  let id = image("b").id
  let images = [
    PublishedImage(..image("a"), published_at: "2026/12/30 9:05"),
    image("b"),
  ]
  let markdown = "![Ship it!](" <> url <> ")"
  use #(deletion, label, message) <- list.each([
    #(NotDeleting, " の Markdown をコピー", UserClickedCopy(id:, markdown:)),
    #(Confirming(id), " の Markdown をコピー", UserClickedCopy(id:, markdown:)),
    #(NotDeleting, " を削除", UserClickedDelete(id)),
    #(Confirming(id), " の削除をキャンセル", UserCancelledDelete),
    #(Confirming(id), " の削除を確定", UserConfirmedDelete),
  ])
  let gallery =
    Open(
      last_request: 1,
      images:,
      progress: Loaded(next: None),
      deletion:,
      copy: NotCopied,
    )
  assert click(gallery, "2026/12/29 9:05 の Ship it!" <> label) == Some(message)
}

pub fn second_click_of_double_click_is_ignored_test() {
  let id = image("b").id
  let markdown = "![Ship it!](" <> url <> ")"
  use #(deletion, label, message) <- list.each([
    #(NotDeleting, " の Markdown をコピー", UserClickedCopy(id:, markdown:)),
    #(NotDeleting, " を削除", UserClickedDelete(id)),
    #(Confirming(id), " の削除をキャンセル", UserCancelledDelete),
    #(Confirming(id), " の削除を確定", UserConfirmedDelete),
  ])
  let images = [
    PublishedImage(..image("a"), published_at: "2026/12/30 9:05"),
    image("b"),
  ]
  let progress = Loaded(next: None)
  let gallery =
    Open(last_request: 1, images:, progress:, deletion:, copy: NotCopied)
  use #(count, expected) <- list.each([
    // キーボードで押したとき
    #(0, Some(message)),
    #(1, Some(message)),
    #(2, None),
    #(3, None),
  ])
  let button =
    query.element(query.aria("label", "2026/12/29 9:05 の Ship it!" <> label))
  let clicked =
    lustre.application(
      init: fn(_) { #(None, effect.none()) },
      update: fn(_, message) { #(Some(message), effect.none()) },
      view: fn(_) { gallery.view(gallery) },
    )
    |> simulate.start(Nil)
    |> simulate.event(on: button, name: "click", data: [
      #("detail", json.int(count)),
    ])
  assert simulate.model(clicked) == expected
}
