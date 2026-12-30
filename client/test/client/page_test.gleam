import client/account.{
  Checking, JustLoggedOut, LoggedIn, LoggedOut, LoggingIn, LoggingOut,
  Rechecking, RequestFailed, RequestLimitReached, Unchecked,
}
import client/gallery
import client/page
import client/platform/gif_file
import client/platform/open_error
import client/publish.{ExportedGif, Refused}
import client/source
import core/limit
import core/login_failure
import core/publish_failure
import gleam/list
import gleam/option.{None, Some}
import gleam/string
import lustre
import lustre/dev/query
import lustre/dev/simulate.{type Simulation}
import lustre/effect
import lustre/element

type Page =
  Simulation(page.Model, page.Message)

const request_limit = "今日使える回数の上限に達しました。日本時間の 9\u{a0}時を過ぎると、また使えます。"

const play = "再生"

const stop = "停止"

const export = "GIF を作成"

fn exported_gif(
  bytes bytes: Int,
  frame_count frame_count: Int,
) -> publish.ExportedGif {
  ExportedGif(
    file: gif_file.create([<<"GIF":utf8>>]),
    url: "blob:a",
    bytes:,
    frame_count:,
    request_key: "a",
  )
}

fn start() -> Page {
  simulate.start(page.app(), Nil)
}

fn open(page: Page, delays: List(Int), reduces_motion: Bool) -> Page {
  simulate.message(
    page,
    page.PlayerOpenedImage(name: "a.gif", delays:, reduces_motion:),
  )
}

fn button(label: String) -> query.Query {
  query.element(query.and(query.tag("button"), query.aria("label", label)))
}

fn shows(page: Page, text: String) -> Bool {
  query.has(simulate.view(page), query.text(text))
}

fn shows_notice(page: Page, title: String, detail: String) -> Bool {
  has_lines(page, title, detail) && !has_error(page)
}

fn shows_error(page: Page, title: String, detail: String) -> Bool {
  has_lines(page, title, detail) && has_error(page)
}

/// 1 行目と補足が、この順に出ているか。detail が空の文字列なら、補足は出ていないか
fn has_lines(page: Page, title: String, detail: String) -> Bool {
  let lines =
    query.element(query.class("message"))
    |> query.descendant(query.tag("p"))
    |> query.find_all(in: simulate.view(page))
  let is_title = query.matches(_, query.text(title))
  // エラーの色のクラスが付いていれば、合わない
  let is_detail = query.matches(
    _,
    query.and(query.attribute("class", "detail"), query.text(detail)),
  )
  case lines {
    [first] -> is_title(first) && detail == ""
    [first, second] -> is_title(first) && is_detail(second)
    _ -> False
  }
}

fn has_button(page: Page, label: String) -> Bool {
  case query.find(simulate.view(page), button(label)) {
    Ok(_) -> True
    Error(_) -> False
  }
}

fn is_export_disabled(page: Page) -> Bool {
  is_button_disabled(page, query.class("export"))
}

fn is_button_disabled(page: Page, selector: query.Selector) -> Bool {
  query.has(
    simulate.view(page),
    query.and(selector, query.attribute("aria-disabled", "true")),
  )
}

fn is_picker_disabled(page: Page) -> Bool {
  query.has(
    simulate.view(page),
    query.and(query.tag("input"), query.attribute("disabled", "")),
  )
}

/// 押せないときに押しても、画面を変えず、何も頼まないか
fn ignores(page: Page, message: page.Message) -> Bool {
  let model = simulate.model(page)
  page.update(model, message) == #(model, effect.none())
}

pub fn hint_is_shown_until_image_is_opened_test() {
  let lines = fn(page) {
    query.element(query.class("hint"))
    |> query.descendant(query.tag("p"))
    |> query.find_all(in: simulate.view(page))
  }
  let assert [first, formats, sent] = lines(start())
  assert query.matches(first, query.text("画像を選択するか、ここにドロップ"))
  let is_detail = fn(line, text) {
    query.matches(line, query.and(query.class("detail"), query.text(text)))
  }
  assert is_detail(formats, "GIF、PNG、JPEG、WebP")
  assert is_detail(sent, "送信されるのは、公開する GIF\u{a0}だけです")
  assert lines(start() |> open([], False)) == []
}

// 知らせが出たときに読み上げられるように、出る前から置いてある
pub fn notice_is_read_aloud_test() {
  let status = query.element(query.attribute("role", "status"))
  let message = query.descendant(status, query.class("message"))
  let page = start()
  assert query.find(simulate.view(page), status) != Error(Nil)
  assert query.find(simulate.view(page), message) == Error(Nil)
  let page = simulate.message(page, page.UserOpenedPage("failed"))
  assert query.find(simulate.view(page), message) != Error(Nil)
}

pub fn moving_image_plays_test() {
  let page = start() |> open([50, 100], False)
  assert shows(page, "a.gif")
  assert shows(page, "0.00 / 1.50")
  assert has_button(page, stop)

  let page = simulate.message(page, page.PlayerShowedFrame(index: 1))
  assert shows(page, "0.50 / 1.50")

  let page = simulate.click(page, on: button(stop))
  assert has_button(page, play)
  let page = simulate.click(page, on: button(play))
  assert has_button(page, stop)
}

pub fn moving_image_waits_when_motion_is_reduced_test() {
  let page = start() |> open([50, 100], True)
  assert has_button(page, play)
}

pub fn still_image_has_no_controls_test() {
  let page = start() |> open([], False)
  assert shows(page, "a.gif")
  assert !has_button(page, play)
  assert !has_button(page, stop)
}

pub fn file_name_is_shown_as_it_is_test() {
  let name = "5 の山を、\n「夜」を 2026-12-29 10.30.png"
  use #(notice, text) <- list.each([
    #(page.Opening(name:), "」を読み込んでいます"),
    #(page.FailedToOpen(name:, error: open_error.Broken), "」を読み込めませんでした"),
  ])
  let model =
    page.Model(
      image: None,
      notice: Some(notice),
      account: LoggedOut,
      gallery: gallery.closed,
    )
  assert query.has(page.view(model), query.text("「" <> name <> text))
}

pub fn failure_keeps_previous_image_test() {
  let page =
    start()
    |> open([50, 100], False)
    |> simulate.message(page.PlayerFailedToOpen("b.svg", open_error.Unsupported))
  assert shows(page, "a.gif")
  assert has_button(page, stop)
  assert shows_error(
    page,
    "「b.svg」を読み込めませんでした",
    "対応していない形式です。GIF、PNG、JPEG、WebP\u{a0}を選択してください。",
  )
}

pub fn opening_can_be_cancelled_test() {
  let model =
    page.Model(
      image: None,
      notice: None,
      account: LoggedOut,
      gallery: gallery.closed,
    )
  let #(model, _) =
    page.start_opening(model, name: "a.gif", bytes: 1, open: effect.none())
  assert model.notice == Some(page.Opening(name: "a.gif"))

  let page = start() |> open([], False)
  let page = simulate.message(page, page.UserCancelledOpening)
  assert simulate.model(page)
    == page.Model(
      image: Some(page.Still(name: "a.gif")),
      notice: None,
      account: Checking,
      gallery: gallery.closed,
    )
}

pub fn too_large_file_is_not_opened_test() {
  let model =
    page.Model(
      image: None,
      notice: None,
      account: LoggedOut,
      gallery: gallery.closed,
    )
  let #(model, _) =
    page.start_opening(
      model,
      name: "a.gif",
      bytes: source.max_file_bytes + 1,
      open: effect.none(),
    )
  assert model.notice
    == Some(page.FailedToOpen("a.gif", open_error.TooManyBytes))
}

pub fn playing_stops_when_frame_is_not_shown_test() {
  let page =
    start()
    |> open([50, 100], False)
    |> simulate.message(page.PlayerFailedToShowFrame)
  assert has_button(page, play)
  assert { simulate.model(page) }.notice == Some(page.FailedToPlay)
  assert shows_error(page, "再生を停止しました", "次のフレームを表示できませんでした。")

  let page = simulate.click(page, on: button(play))
  assert { simulate.model(page) }.notice == None
}

pub fn opening_goes_on_when_frame_is_not_shown_test() {
  let assert Ok(animation) = source.new_animation([50, 100])
  let image = page.Moving(name: "a.gif", animation:, index: 0, is_playing: True)
  let opening = Some(page.Opening(name: "b.gif"))
  let #(model, _) =
    page.Model(
      image: Some(image),
      notice: opening,
      account: LoggedOut,
      gallery: gallery.closed,
    )
    |> page.update(page.PlayerFailedToShowFrame)
  assert model
    == page.Model(
      image: Some(page.Moving(..image, is_playing: False)),
      notice: opening,
      account: LoggedOut,
      gallery: gallery.closed,
    )

  // 止めた画像は、開いている途中でも再生できる
  let #(model, _) = page.update(model, page.UserClickedPlay)
  assert model
    == page.Model(
      image: Some(image),
      notice: opening,
      account: LoggedOut,
      gallery: gallery.closed,
    )
}

pub fn opened_image_clears_notice_test() {
  let page =
    start()
    |> simulate.message(page.PlayerFailedToOpen("b.svg", open_error.Unsupported))
    |> open([50, 100], False)
  assert { simulate.model(page) }.notice == None
}

pub fn image_is_exported_test() {
  assert !shows(start(), export)

  let page = start() |> open([], False)
  assert shows(page, export)
  let page = simulate.click(page, on: query.element(query.class("export")))
  assert { simulate.model(page) }.notice == Some(page.Exporting)
  assert is_export_disabled(page)
  assert ignores(page, page.UserClickedExport)
  assert shows_notice(page, "GIF\u{a0}を作成しています", "")

  let exported =
    simulate.message(
      page,
      page.PlayerExportedGif(exported_gif(bytes: 4_990_001, frame_count: 1)),
    )
  assert shows_notice(exported, "GIF\u{a0}を作成しました（5.00\u{a0}MB）", "")
  assert query.has(
    simulate.view(exported),
    query.and(
      query.attribute("href", "blob:a"),
      query.attribute("download", "lgtm.gif"),
    ),
  )
  assert !is_export_disabled(exported)

  let failed = simulate.message(page, page.PlayerFailedToExport)
  assert { simulate.model(failed) }.notice == Some(page.FailedToExport)
  assert shows_error(failed, "GIF\u{a0}を作成できませんでした", "画像を選択し直してから、もう一度お試しください。")
  let cancelled = simulate.message(page, page.UserCancelledExporting)
  assert { simulate.model(cancelled) }.notice == None
}

pub fn export_notice_remains_when_frame_is_not_shown_test() {
  let assert Ok(animation) = source.new_animation([50, 100])
  let image = page.Moving(name: "a.gif", animation:, index: 0, is_playing: True)
  let check = fn(notice) {
    let #(model, _) =
      page.Model(
        image: Some(image),
        notice: Some(notice),
        account: LoggedOut,
        gallery: gallery.closed,
      )
      |> page.update(page.PlayerFailedToShowFrame)
    let #(model, _) = page.update(model, page.UserClickedPlay)
    assert model
      == page.Model(
        image: Some(image),
        notice: Some(notice),
        account: LoggedOut,
        gallery: gallery.closed,
      )
  }
  check(page.Exporting)
  check(page.Exported(gif: exported_gif(bytes: 1, frame_count: 1)))
}

fn publish_button(page: Page) -> Result(Bool, Nil) {
  let selector = query.class("publish")
  case query.has(simulate.view(page), selector) {
    True -> Ok(!is_button_disabled(page, selector))
    False -> Error(Nil)
  }
}

fn click_publish(page: Page) -> Page {
  simulate.click(page, on: query.element(query.class("publish")))
}

fn start_with_exported_gif(gif: publish.ExportedGif) -> Page {
  start()
  |> simulate.message(page.ApiCheckedAccount(Ok(True)))
  |> open([50, 100], True)
  |> simulate.message(page.PlayerExportedGif(gif))
}

pub fn publish_button_is_shown_only_when_logged_in_test() {
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page = start_with_exported_gif(gif)
  assert publish_button(page) == Ok(True)
  assert shows(page, "ダウンロード")
  use result <- list.each([Ok(False), Error(RequestFailed)])
  let page = simulate.message(page, page.ApiCheckedAccount(result))
  assert publish_button(page) == Error(Nil)
  assert shows(page, "ダウンロード")
}

pub fn publish_button_is_disabled_when_gif_exceeds_limit_test() {
  use #(bytes, frame_count, size, reason) <- list.each([
    #(limit.max_gif_bytes, limit.max_gif_frames, "5.00", ""),
    #(limit.max_gif_bytes + 1, 1, "5.01", "5\u{a0}MB\u{a0}を超えているため、公開できません。"),
    #(1, limit.max_gif_frames + 1, "0.01", "フレーム数が 300\u{a0}を超えているため、公開できません。"),
    #(0, 1, "0.00", "この GIF\u{a0}は公開できません。"),
  ])
  let page = start_with_exported_gif(exported_gif(bytes:, frame_count:))
  let title = "GIF\u{a0}を作成しました（" <> size <> "\u{a0}MB）"
  assert shows_notice(page, title, reason)
  assert publish_button(page) == Ok(reason == "")
  assert ignores(page, page.UserClickedPublish) == { reason != "" }
  assert shows(page, "ダウンロード")
}

/// 中止した後に、フォーカスを移す先
pub fn elements_focused_after_cancelling_have_id_test() {
  let view = start() |> open([], False) |> simulate.view
  assert query.has(view, query.and(query.tag("input"), query.id("picker")))
  assert query.has(view, query.and(query.class("export"), query.id("export")))
}

pub fn other_operations_wait_for_publishing_test() {
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page = start_with_exported_gif(gif) |> click_publish
  assert { simulate.model(page) }.notice == Some(page.Publishing(gif:))
  assert shows_notice(page, "公開しています", "このページを閉じないでください。")
  assert publish_button(page) == Ok(False)
  assert shows(page, "ダウンロード")
  assert is_export_disabled(page)
  assert is_picker_disabled(page)
  assert ignores(page, page.UserClickedPublish)
  assert ignores(page, page.UserClickedExport)
  // 再生は、待つ間もできる
  let page = simulate.click(page, on: button(play))
  assert has_button(page, stop)
  let page = simulate.message(page, page.PlayerFailedToShowFrame)
  assert { simulate.model(page) }.notice == Some(page.Publishing(gif:))
}

pub fn published_image_is_linked_test() {
  let url = "https://img.example/i/a.gif"
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page =
    start_with_exported_gif(gif)
    |> click_publish
    |> simulate.message(page.ApiPublishedGif(gif:, url:))
  assert shows_notice(page, "公開しました: リンク", "")
  let link =
    query.tag("a")
    |> query.and(query.text("リンク"))
    |> query.and(query.attribute("href", url))
    |> query.and(query.attribute("target", "_blank"))
    |> query.and(query.attribute("aria-label", "公開した画像へのリンク"))
  assert query.has(simulate.view(page), link)
  // 長い URL は、画面にも読み上げにも出さない
  assert !shows(page, url)
  assert shows(page, "ダウンロード")
  assert publish_button(page) == Error(Nil)
  // 画面が替わる前に、続けて押したとき
  assert ignores(page, page.UserClickedPublish)
  assert !is_export_disabled(page)
  assert !is_picker_disabled(page)
  let page = simulate.message(page, page.PlayerFailedToShowFrame)
  assert query.has(simulate.view(page), link)
}

pub fn markdown_can_be_copied_after_publishing_test() {
  let url = "https://img.example/i/a.gif"
  let markdown = "![LGTM](" <> url <> ")"
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page =
    start_with_exported_gif(gif)
    |> click_publish
    |> simulate.message(page.ApiPublishedGif(gif:, url:))
  let button = query.and(query.tag("button"), query.text("Markdown\u{a0}をコピー"))
  assert query.has(simulate.view(page), button)
  // 「公開しました」から読み上げ直さないように、結果は、知らせの外に出す。結果がないときも置いておく
  let find = fn(page, class) {
    let place = query.and(query.class(class), query.attribute("role", "status"))
    let assert Ok(place) = query.find(simulate.view(page), query.element(place))
    place
  }
  let copied_text = query.text("Markdown\u{a0}をコピーしました")
  assert !query.has(find(page, "copy"), copied_text)

  let copying = simulate.message(page, page.UserClickedCopy(markdown:))
  assert !query.has(find(copying, "copy"), copied_text)
  let copied = simulate.message(copying, page.BrowserCopied)
  assert query.has(find(copied, "copy"), copied_text)
  assert element.to_string(find(copied, "notice"))
    == element.to_string(find(page, "notice"))
  // もう一度押すと、前の結果を消してからコピーする
  let clicked =
    lustre.application(
      init: fn(_) { #(None, effect.none()) },
      update: fn(_, message) { #(Some(message), effect.none()) },
      view: fn(_) { simulate.view(copied) },
    )
    |> simulate.start(Nil)
    |> simulate.click(on: query.element(button))
  assert simulate.model(clicked) == Some(page.UserClickedCopy(markdown:))
  let again = simulate.message(copied, page.UserClickedCopy(markdown:))
  assert simulate.model(again) == simulate.model(copying)

  // コピーできなければ、選んでコピーできるように出す
  let failed = simulate.message(copying, page.BrowserFailedToCopy)
  let result = find(failed, "copy")
  assert query.has(result, query.text("コピーできませんでした"))
  assert query.has(result, query.and(query.class("url"), query.text(markdown)))
  assert element.to_string(find(failed, "notice"))
    == element.to_string(find(page, "notice"))

  // 結果が届く前に、ほかの画像を公開したか、ほかの知らせに替わっている
  let published = simulate.message(copying, page.ApiPublishedGif(gif:, url:))
  use page <- list.each([
    published,
    copied,
    failed,
    start_with_exported_gif(gif),
  ])
  use late <- list.each([page.BrowserCopied, page.BrowserFailedToCopy])
  assert simulate.model(simulate.message(page, late)) == simulate.model(page)
}

pub fn publish_failure_is_shown_test() {
  let again = "もう一度「公開する」を押してください。"
  let failed = "公開できませんでした"
  let unpublishable = "この GIF\u{a0}は公開できません。"
  let stopped = "現在、新しい画像は公開できません"
  use #(error, title, detail, can_retry) <- list.each([
    #(publish.RequestFailed, "公開できたか確認できませんでした", again <> "二重には公開されません。", True),
    #(publish.RequestLimitReached, failed, request_limit, True),
    #(Refused(publish_failure.InvalidRequest), failed, unpublishable, False),
    #(Refused(publish_failure.InvalidGif), failed, unpublishable, False),
    #(
      Refused(publish_failure.TooLarge),
      failed,
      "5\u{a0}MB\u{a0}を超えているため、公開できません。",
      False,
    ),
    #(
      Refused(publish_failure.NotLoggedIn),
      "ログインの有効期限が切れています",
      "別のタブでログインしてから、" <> again,
      True,
    ),
    #(Refused(publish_failure.NotAllowed), "画像を公開できるのは、招待された人だけです", "", True),
    #(
      Refused(publish_failure.DailyLimitReached),
      "今日はこれ以上公開できません",
      "日本時間の 0\u{a0}時を過ぎると、また公開できます。",
      True,
    ),
    #(Refused(publish_failure.TotalLimitReached), stopped, "", True),
    #(Refused(publish_failure.Stopped), stopped, "", True),
    #(
      Refused(publish_failure.Running),
      "前の公開処理が続いています",
      "しばらく待ってから、" <> again,
      True,
    ),
    #(Refused(publish_failure.KeyUsed), failed, again, True),
    #(Refused(publish_failure.Failed), failed, again, True),
  ])
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let next = ExportedGif(..gif, request_key: "b")
  let page =
    start_with_exported_gif(gif)
    |> click_publish
    |> simulate.message(page.ApiFailedToPublish(gif: next, error:))
  assert shows_error(page, title, detail)
  assert shows(page, "ダウンロード")
  assert publish_button(page) == Ok(can_retry)
  assert !is_export_disabled(page)
  // 次に送る GIF に替わっている
  assert { simulate.model(page) }.notice
    == Some(page.FailedToPublish(gif: next, error:))
  assert ignores(page, page.UserClickedPublish) == !can_retry
  let next_notice = case can_retry {
    True -> page.Publishing(gif: next)
    False -> page.FailedToPublish(gif: next, error:)
  }
  assert { simulate.model(click_publish(page)) }.notice == Some(next_notice)
}

// 「ダウンロード」の場所が変わらないように、左に足す
pub fn publish_button_is_left_of_download_test() {
  let page = start_with_exported_gif(exported_gif(bytes: 1, frame_count: 1))
  let assert [before, after] =
    simulate.view(page) |> element.to_string |> string.split("公開する")
  assert !string.contains(before, "ダウンロード")
  assert string.contains(after, "ダウンロード")
}

fn account_button(page: Page) -> Result(#(String, Bool), Nil) {
  use label <- list.find_map(["GitHub でログイン", "ログアウト"])
  let button =
    query.and(query.class("account"), query.text(label)) |> query.element
  case query.find(simulate.view(page), button) {
    Ok(_) -> Ok(#(label, is_button_disabled(page, query.class("account"))))
    Error(_) -> Error(Nil)
  }
}

fn click_account(page: Page) -> Page {
  simulate.click(page, on: query.element(query.class("account")))
}

fn has_error(page: Page) -> Bool {
  query.has(simulate.view(page), query.class("error"))
}

pub fn account_button_follows_session_test() {
  let page = start()
  assert account_button(page) == Error(Nil)

  let check = fn(result) {
    simulate.message(page, page.ApiCheckedAccount(result))
  }
  assert account_button(check(Ok(False))) == Ok(#("GitHub でログイン", False))
  assert { simulate.model(check(Ok(False))) }.notice == None
  assert account_button(check(Ok(True))) == Ok(#("ログアウト", False))
  // 確かめられないときも、ログインはできる
  let unchecked = check(Error(RequestFailed))
  assert account_button(unchecked) == Ok(#("GitHub でログイン", False))
  assert { simulate.model(unchecked) }.account == Unchecked
  assert shows_error(unchecked, "ログインの状態を確認できませんでした", "")
}

// 画面を離れると消えるので、画像を開いている間は出さない
pub fn account_button_is_hidden_while_editing_test() {
  let page =
    start()
    |> simulate.message(page.ApiCheckedAccount(Ok(True)))
    |> open([], False)
  assert account_button(page) == Error(Nil)
  assert { simulate.model(page) }.account == LoggedIn
}

pub fn account_button_is_disabled_while_opening_test() {
  use #(account, label) <- list.each([
    #(LoggedOut, "GitHub でログイン"),
    #(Unchecked, "GitHub でログイン"),
    #(LoggedIn, "ログアウト"),
  ])
  let app =
    lustre.application(
      fn(_) {
        let notice = Some(page.Opening(name: "a.gif"))
        #(
          page.Model(image: None, notice:, account:, gallery: gallery.closed),
          effect.none(),
        )
      },
      page.update,
      page.view,
    )
  let page = simulate.start(app, Nil)
  assert account_button(page) == Ok(#(label, True))
  assert ignores(page, page.UserClickedLogin)
  assert ignores(page, page.UserClickedLogout)
}

pub fn login_starts_once_test() {
  let page =
    start()
    |> simulate.message(page.UserOpenedPage("failed"))
    |> simulate.message(page.ApiCheckedAccount(Ok(False)))
    |> click_account
  assert account_button(page) == Ok(#("GitHub でログイン", True))
  assert ignores(page, page.UserClickedLogin)
  assert simulate.model(page)
    == page.Model(
      image: None,
      notice: None,
      account: LoggingIn,
      gallery: gallery.closed,
    )

  // GitHub の画面に移るまでは押せず、移らないままなら押せる
  let opened =
    simulate.message(page, page.ApiStartedLogin(Ok("https://a.example")))
  assert account_button(opened) == Ok(#("GitHub でログイン", True))
  let stayed = simulate.message(opened, page.BrowserStayedOnPage)
  assert account_button(stayed) == Ok(#("GitHub でログイン", False))
  // 「戻る」で戻ると、押せないボタンを残したまま、確かめ直す
  let restored = simulate.message(opened, page.BrowserRestoredPage)
  assert { simulate.model(restored) }.account == Rechecking
  assert account_button(restored) == Ok(#("GitHub でログイン", True))
  assert ignores(restored, page.UserClickedLogin)
  let checked = simulate.message(restored, page.ApiCheckedAccount(Ok(True)))
  assert account_button(checked) == Ok(#("ログアウト", False))

  let failed =
    simulate.message(page, page.ApiStartedLogin(Error(RequestFailed)))
  assert account_button(failed) == Ok(#("GitHub でログイン", False))
  assert shows_error(failed, "ログインを開始できませんでした", "時間をおいて、もう一度お試しください。")
}

pub fn late_message_keeps_account_test() {
  use account <- list.each([
    Checking,
    Rechecking,
    Unchecked,
    LoggedOut,
    LoggedIn,
    LoggingOut,
    JustLoggedOut,
  ])
  use message <- list.each([
    page.BrowserRestoredPage,
    page.BrowserStayedOnPage,
    page.ApiStartedLogin(Ok("https://a.example")),
    page.ApiStartedLogin(Error(RequestFailed)),
  ])
  let model =
    page.Model(image: None, notice: None, account:, gallery: gallery.closed)
  assert page.update(model, message) == #(model, effect.none())
}

pub fn login_stops_when_image_is_opened_test() {
  let still = Some(page.Still(name: "a.gif"))
  use #(image, notice) <- list.each([
    #(still, None),
    #(still, Some(page.Exporting)),
    #(None, Some(page.Opening(name: "a.gif"))),
  ])
  use result <- list.each([Ok("https://a.example"), Error(RequestFailed)])
  let model =
    page.Model(image:, notice:, account: LoggingIn, gallery: gallery.closed)
  assert page.update(model, page.ApiStartedLogin(result))
    == #(
      page.Model(image:, notice:, account: LoggedOut, gallery: gallery.closed),
      effect.none(),
    )
}

pub fn picker_is_disabled_while_logging_out_test() {
  let page = start() |> simulate.message(page.ApiCheckedAccount(Ok(True)))
  assert !is_picker_disabled(page)
  let ending = click_account(page)
  assert is_picker_disabled(ending)
  use result <- list.each([Ok(Nil), Error(RequestFailed)])
  let ended = simulate.message(ending, page.ApiEndedSession(result))
  assert !is_picker_disabled(ended)
}

pub fn logout_test() {
  let page =
    start()
    |> simulate.message(page.ApiCheckedAccount(Ok(True)))
    |> simulate.message(page.PlayerFailedToOpen("b.svg", open_error.Unsupported))
    |> click_account
  assert account_button(page) == Ok(#("ログアウト", True))
  assert ignores(page, page.UserClickedLogout)
  assert simulate.model(page)
    == page.Model(
      image: None,
      notice: None,
      account: LoggingOut,
      gallery: gallery.closed,
    )

  // 続けて押しても、ログインを始めない
  let ended = simulate.message(page, page.ApiEndedSession(Ok(Nil)))
  assert account_button(ended) == Ok(#("GitHub でログイン", True))
  assert ignores(ended, page.UserClickedLogin)
  let ready = simulate.message(ended, page.LogoutPauseEnded)
  assert account_button(ready) == Ok(#("GitHub でログイン", False))

  let failed =
    simulate.message(page, page.ApiEndedSession(Error(RequestFailed)))
  assert account_button(failed) == Ok(#("ログアウト", False))
  assert shows_error(failed, "ログアウトできませんでした", "もう一度お試しください。")
}

pub fn request_limit_is_explained_for_account_test() {
  use #(account, message, title) <- list.each([
    #(
      Checking,
      page.ApiCheckedAccount(Error(RequestLimitReached)),
      "ログインの状態を確認できませんでした",
    ),
    #(
      LoggingIn,
      page.ApiStartedLogin(Error(RequestLimitReached)),
      "ログインを開始できませんでした",
    ),
    #(
      LoggingOut,
      page.ApiEndedSession(Error(RequestLimitReached)),
      "ログアウトできませんでした",
    ),
  ])
  let app =
    lustre.application(
      fn(_) {
        #(
          page.Model(
            image: None,
            notice: None,
            account:,
            gallery: gallery.closed,
          ),
          effect.none(),
        )
      },
      page.update,
      page.view,
    )
  let page = simulate.start(app, Nil) |> simulate.message(message)
  assert shows_error(page, title, request_limit)
}

pub fn logout_pause_keeps_other_account_test() {
  let model =
    page.Model(
      image: None,
      notice: None,
      account: LoggingIn,
      gallery: gallery.closed,
    )
  assert page.update(model, page.LogoutPauseEnded).0 == model
}

pub fn account_failure_keeps_other_operation_test() {
  use notice <- list.each([
    page.Opening(name: "a.gif"),
    page.Exporting,
    page.Exported(gif: exported_gif(bytes: 1, frame_count: 1)),
    page.Publishing(gif: exported_gif(bytes: 1, frame_count: 1)),
    page.FailedToPublish(
      gif: exported_gif(bytes: 1, frame_count: 1),
      error: publish.RequestFailed,
    ),
    page.Published(
      gif: exported_gif(bytes: 1, frame_count: 1),
      url: "https://img.example/i/a.gif",
      copy: page.NotCopied,
    ),
  ])
  use message <- list.each([
    page.UserOpenedPage("failed"),
    page.ApiCheckedAccount(Error(RequestFailed)),
    page.ApiStartedLogin(Error(RequestFailed)),
    page.ApiEndedSession(Error(RequestFailed)),
  ])
  let #(model, _) =
    page.Model(
      image: None,
      notice: Some(notice),
      account: LoggingIn,
      gallery: gallery.closed,
    )
    |> page.update(message)
  assert model.notice == Some(notice)
}

pub fn login_failure_is_shown_test() {
  use #(name, title, detail, is_error) <- list.each([
    // 本人が選んだことなので、エラーの色を付けない
    #("cancelled", "ログインをキャンセルしました", "", False),
    #("not-started", "ログインを確認できませんでした", "もう一度ログインしてください。", True),
    #("failed", "ログインできませんでした", "もう一度お試しください。", True),
    #("too-many-tries", "ログインの試行回数が多すぎます", "しばらくしてから、もう一度お試しください。", True),
    #("not-invited", "画像を公開できるのは、招待された人だけです", "", True),
  ])
  let page = start() |> simulate.message(page.UserOpenedPage(name))
  case is_error {
    True -> {
      assert shows_error(page, title, detail)
    }
    False -> {
      assert shows_notice(page, title, detail)
    }
  }
}

pub fn login_failure_remains_after_check_test() {
  use #(name, is_kept) <- list.each([
    #("cancelled", True),
    // ログインしているので、もう一度ログインしなくてよい
    #("not-started", False),
    #("failed", True),
    #("too-many-tries", True),
    #("not-invited", True),
  ])
  let opened = page.UserOpenedPage(name)
  let checked = page.ApiCheckedAccount(Ok(True))
  let shows_failure = fn(first, second) {
    let page = start() |> simulate.message(first) |> simulate.message(second)
    { simulate.model(page) }.notice != None
  }
  assert shows_failure(opened, checked) == is_kept
  assert shows_failure(checked, opened) == is_kept
  assert shows_failure(opened, page.ApiCheckedAccount(Ok(False)))

  let assert Ok(failure) = login_failure.from_name(name)
  let page =
    start()
    |> simulate.message(opened)
    |> simulate.message(page.ApiCheckedAccount(Error(RequestFailed)))
  assert { simulate.model(page) }.notice
    == Some(page.ReturnedWithoutLogin(failure:))
}

// URL の引数は、だれでも変えられる
pub fn unknown_login_failure_is_ignored_test() {
  use name <- list.each(["", "Failed", "<b>a</b>"])
  let page = start() |> simulate.message(page.UserOpenedPage(name))
  assert { simulate.model(page) }.notice == None
}
