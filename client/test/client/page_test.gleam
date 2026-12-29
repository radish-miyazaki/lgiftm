import client/account.{
  Checking, JustLoggedOut, LoggedIn, LoggedOut, LoggingIn, LoggingOut,
  RequestFailed, Unchecked,
}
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

const play = "再生"

const stop = "停止"

const export = "書き出す"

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

fn has_button(page: Page, label: String) -> Bool {
  case query.find(simulate.view(page), button(label)) {
    Ok(_) -> True
    Error(_) -> False
  }
}

fn is_disabled(page: Page) -> Bool {
  has_disabled(page, query.class("export"))
}

fn has_disabled(page: Page, selector: query.Selector) -> Bool {
  query.has(
    simulate.view(page),
    query.and(selector, query.attribute("disabled", "")),
  )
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

pub fn failure_keeps_previous_image_test() {
  let page =
    start()
    |> open([50, 100], False)
    |> simulate.message(page.PlayerFailedToOpen("b.svg", open_error.Unsupported))
  assert shows(page, "a.gif")
  assert has_button(page, stop)
  assert shows(
    page,
    "「b.svg」: " <> source.describe_error(open_error.Unsupported),
  )
}

pub fn opening_can_be_cancelled_test() {
  let model = page.Model(image: None, notice: None, account: LoggedOut)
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
    )
}

pub fn too_large_file_is_not_opened_test() {
  let model = page.Model(image: None, notice: None, account: LoggedOut)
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

  let page = simulate.click(page, on: button(play))
  assert { simulate.model(page) }.notice == None
}

pub fn opening_goes_on_when_frame_is_not_shown_test() {
  let assert Ok(animation) = source.new_animation([50, 100])
  let image = page.Moving(name: "a.gif", animation:, index: 0, is_playing: True)
  let opening = Some(page.Opening(name: "b.gif"))
  let #(model, _) =
    page.Model(image: Some(image), notice: opening, account: LoggedOut)
    |> page.update(page.PlayerFailedToShowFrame)
  assert model
    == page.Model(
      image: Some(page.Moving(..image, is_playing: False)),
      notice: opening,
      account: LoggedOut,
    )

  // 止めた画像は、開いている途中でも再生できる
  let #(model, _) = page.update(model, page.UserClickedPlay)
  assert model
    == page.Model(image: Some(image), notice: opening, account: LoggedOut)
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
  assert is_disabled(page)

  let exported =
    simulate.message(
      page,
      page.PlayerExportedGif(exported_gif(bytes: 4_990_001, frame_count: 1)),
    )
  assert shows(exported, "書き出しました（5.00 MB）。")
  assert query.has(
    simulate.view(exported),
    query.and(
      query.attribute("href", "blob:a"),
      query.attribute("download", "lgtm.gif"),
    ),
  )
  assert !is_disabled(exported)

  let failed = simulate.message(page, page.PlayerFailedToExport)
  assert { simulate.model(failed) }.notice == Some(page.FailedToExport)
  let cancelled = simulate.message(page, page.UserCancelledExporting)
  assert { simulate.model(cancelled) }.notice == None
}

pub fn export_notice_remains_when_frame_is_not_shown_test() {
  let assert Ok(animation) = source.new_animation([50, 100])
  let image = page.Moving(name: "a.gif", animation:, index: 0, is_playing: True)
  let check = fn(notice) {
    let #(model, _) =
      page.Model(image: Some(image), notice: Some(notice), account: LoggedOut)
      |> page.update(page.PlayerFailedToShowFrame)
    let #(model, _) = page.update(model, page.UserClickedPlay)
    assert model
      == page.Model(
        image: Some(image),
        notice: Some(notice),
        account: LoggedOut,
      )
  }
  check(page.Exporting)
  check(page.Exported(gif: exported_gif(bytes: 1, frame_count: 1)))
}

fn publish_button(page: Page) -> Result(Bool, Nil) {
  let selector = query.class("publish")
  case query.has(simulate.view(page), selector) {
    True -> Ok(!has_disabled(page, selector))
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
  use #(bytes, frame_count, text) <- list.each([
    #(limit.max_gif_bytes, limit.max_gif_frames, "書き出しました（5.00 MB）。"),
    #(limit.max_gif_bytes + 1, 1, "書き出しました（5.01 MB）。5 MB を超えたので、発行できません。"),
    #(1, limit.max_gif_frames + 1, "書き出しました（0.01 MB）。300 コマを超えたので、発行できません。"),
  ])
  let page = start_with_exported_gif(exported_gif(bytes:, frame_count:))
  assert shows(page, text)
  assert publish_button(page)
    == Ok(bytes <= limit.max_gif_bytes && frame_count <= limit.max_gif_frames)
  assert shows(page, "ダウンロード")
}

pub fn other_operations_wait_for_publishing_test() {
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page = start_with_exported_gif(gif) |> click_publish
  let model = simulate.model(page)
  assert model.notice == Some(page.Publishing)
  assert publish_button(page) == Error(Nil)
  assert is_disabled(page)
  assert has_disabled(page, query.tag("input"))
  // 画面が替わる前に、続けて押したとき
  assert page.update(model, page.UserClickedPublish) == #(model, effect.none())
  assert page.update(model, page.UserClickedExport) == #(model, effect.none())
  // 再生は、待つ間もできる
  let page = simulate.click(page, on: button(play))
  assert has_button(page, stop)
  let page = simulate.message(page, page.PlayerFailedToShowFrame)
  assert { simulate.model(page) }.notice == Some(page.Publishing)
}

pub fn published_url_is_shown_test() {
  let url = "https://img.example/i/a.gif"
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let page =
    start_with_exported_gif(gif)
    |> click_publish
    |> simulate.message(page.ApiPublishedGif(gif:, url:))
  assert shows(page, "発行しました。" <> url)
  assert shows(page, url)
  assert shows(page, "ダウンロード")
  assert publish_button(page) == Error(Nil)
  // 画面が替わる前に、続けて押したとき
  let model = simulate.model(page)
  assert page.update(model, page.UserClickedPublish) == #(model, effect.none())
  assert !is_disabled(page)
  assert !has_disabled(page, query.tag("input"))
  let page = simulate.message(page, page.PlayerFailedToShowFrame)
  assert shows(page, url)
}

pub fn publish_failure_is_shown_test() {
  let again = "もう一度「発行する」を押してください。"
  use #(error, text, can_retry) <- list.each([
    #(
      publish.RequestFailed,
      "発行できたかを確かめられませんでした。" <> again <> "もう発行できていれば、その URL を表示します。",
      True,
    ),
    #(Refused(publish_failure.InvalidRequest), "この GIF は発行できません。", False),
    #(Refused(publish_failure.InvalidGif), "この GIF は発行できません。", False),
    #(Refused(publish_failure.TooLarge), "5 MB を超えたので、発行できません。", False),
    #(
      Refused(publish_failure.NotLoggedIn),
      "ログインの期限が切れています。別のタブでこのページを開き、ログインしてから、" <> again,
      True,
    ),
    #(Refused(publish_failure.NotAllowed), "招待された人だけが発行できます。", True),
    #(
      Refused(publish_failure.DailyLimitReached),
      "今日の分は、もう発行できません。次に発行できるのは、日本時間の 0 時からです。",
      True,
    ),
    #(Refused(publish_failure.TotalLimitReached), "いまは、だれも発行できません。", True),
    #(Refused(publish_failure.Stopped), "いまは、だれも発行できません。", True),
    #(
      Refused(publish_failure.Running),
      "前に送った発行が続いています。しばらく待ってから、" <> again,
      True,
    ),
    #(Refused(publish_failure.KeyUsed), "発行できませんでした。" <> again, True),
    #(Refused(publish_failure.Failed), "発行できませんでした。" <> again, True),
  ])
  let gif = exported_gif(bytes: 1, frame_count: 1)
  let next = ExportedGif(..gif, request_key: "b")
  let page =
    start_with_exported_gif(gif)
    |> click_publish
    |> simulate.message(page.ApiFailedToPublish(gif: next, error:))
  assert shows(page, text)
  assert has_error(page)
  assert shows(page, "ダウンロード")
  assert publish_button(page) == Ok(can_retry)
  assert !is_disabled(page)
  // 次に送る GIF に替わっている
  assert { simulate.model(page) }.notice
    == Some(page.FailedToPublish(gif: next, error:))
  let #(model, _) = page.update(simulate.model(page), page.UserClickedPublish)
  assert model.notice == Some(page.Publishing)
}

// 「ダウンロード」の場所が変わらないように、左に足す
pub fn publish_button_is_left_of_download_test() {
  let page = start_with_exported_gif(exported_gif(bytes: 1, frame_count: 1))
  let assert [before, after] =
    simulate.view(page) |> element.to_string |> string.split("発行する")
  assert !string.contains(before, "ダウンロード")
  assert string.contains(after, "ダウンロード")
}

fn account_button(page: Page) -> Result(#(String, Bool), Nil) {
  use label <- list.find_map(["GitHub でログイン", "ログアウト"])
  let button =
    query.and(query.class("account"), query.text(label)) |> query.element
  case query.find(simulate.view(page), button) {
    Ok(_) -> {
      let disabled =
        query.and(query.class("account"), query.attribute("disabled", ""))
      Ok(#(label, query.has(simulate.view(page), disabled)))
    }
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
  assert shows(unchecked, "ログインしているかを確かめられませんでした。")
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
        #(page.Model(image: None, notice:, account:), effect.none())
      },
      page.update,
      page.view,
    )
  assert account_button(simulate.start(app, Nil)) == Ok(#(label, True))
}

pub fn login_starts_once_test() {
  let page =
    start()
    |> simulate.message(page.UserOpenedPage("failed"))
    |> simulate.message(page.ApiCheckedAccount(Ok(False)))
    |> click_account
  assert account_button(page) == Ok(#("GitHub でログイン", True))
  assert simulate.model(page)
    == page.Model(image: None, notice: None, account: LoggingIn)

  // GitHub の画面に移るまでは押せず、移らないままなら押せる
  let opened =
    simulate.message(page, page.ApiStartedLogin(Ok("https://a.example")))
  assert account_button(opened) == Ok(#("GitHub でログイン", True))
  let stayed = simulate.message(opened, page.BrowserStayedOnPage)
  assert account_button(stayed) == Ok(#("GitHub でログイン", False))
  // 「戻る」で戻ると、確かめ直す
  let restored = simulate.message(opened, page.BrowserRestoredPage)
  assert { simulate.model(restored) }.account == Checking

  let failed =
    simulate.message(page, page.ApiStartedLogin(Error(RequestFailed)))
  assert account_button(failed) == Ok(#("GitHub でログイン", False))
  assert shows(failed, "ログインを始められませんでした。時間をおいて、もう一度試してください。")
}

pub fn late_message_keeps_account_test() {
  use account <- list.each([
    Checking,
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
  let model = page.Model(image: None, notice: None, account:)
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
  let model = page.Model(image:, notice:, account: LoggingIn)
  assert page.update(model, page.ApiStartedLogin(result))
    == #(page.Model(image:, notice:, account: LoggedOut), effect.none())
}

pub fn picker_is_disabled_while_logging_out_test() {
  let is_picker_disabled = has_disabled(_, query.tag("input"))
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
  assert simulate.model(page)
    == page.Model(image: None, notice: None, account: LoggingOut)

  // 続けて押しても、ログインを始めない
  let ended = simulate.message(page, page.ApiEndedSession(Ok(Nil)))
  assert account_button(ended) == Ok(#("GitHub でログイン", True))
  let ready = simulate.message(ended, page.LogoutPauseEnded)
  assert account_button(ready) == Ok(#("GitHub でログイン", False))

  let failed =
    simulate.message(page, page.ApiEndedSession(Error(RequestFailed)))
  assert account_button(failed) == Ok(#("ログアウト", False))
  assert shows(failed, "ログアウトできませんでした。もう一度試してください。")
}

pub fn logout_pause_keeps_other_account_test() {
  let model = page.Model(image: None, notice: None, account: LoggingIn)
  assert page.update(model, page.LogoutPauseEnded).0 == model
}

pub fn account_failure_keeps_other_operation_test() {
  use notice <- list.each([
    page.Opening(name: "a.gif"),
    page.Exporting,
    page.Exported(gif: exported_gif(bytes: 1, frame_count: 1)),
    page.Publishing,
    page.FailedToPublish(
      gif: exported_gif(bytes: 1, frame_count: 1),
      error: publish.RequestFailed,
    ),
    page.Published(
      gif: exported_gif(bytes: 1, frame_count: 1),
      url: "https://img.example/i/a.gif",
    ),
  ])
  use message <- list.each([
    page.UserOpenedPage("failed"),
    page.ApiCheckedAccount(Error(RequestFailed)),
    page.ApiStartedLogin(Error(RequestFailed)),
    page.ApiEndedSession(Error(RequestFailed)),
  ])
  let #(model, _) =
    page.Model(image: None, notice: Some(notice), account: LoggingIn)
    |> page.update(message)
  assert model.notice == Some(notice)
}

pub fn login_failure_is_shown_test() {
  use #(name, text, is_error) <- list.each([
    // 本人が選んだことなので、エラーの色を付けない
    #("cancelled", "ログインを取り消しました。", False),
    #("not-started", "ログインを確かめられませんでした。もう一度ログインしてください。", True),
    #("failed", "ログインできませんでした。もう一度試してください。", True),
    #("too-many-tries", "ログインの回数が多すぎます。しばらく待ってから、もう一度試してください。", True),
    #("not-invited", "招待された人だけが発行できます。", True),
  ])
  let page = start() |> simulate.message(page.UserOpenedPage(name))
  assert shows(page, text)
  assert has_error(page) == is_error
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
