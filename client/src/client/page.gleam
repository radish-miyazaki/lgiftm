//// 画面の全体

import client/account.{
  type Account, type AccountError, Checking, JustLoggedOut, LoggedIn, LoggedOut,
  LoggingIn, LoggingOut, Rechecking, RequestFailed, RequestLimitReached,
  Unchecked,
}
import client/gallery.{type Gallery}
import client/image_link
import client/platform/clipboard
import client/platform/focus
import client/platform/keyboard
import client/platform/location
import client/platform/open_error.{type OpenError}
import client/platform/player.{type PickedFile}
import client/platform/timer
import client/publish.{type ExportedGif, type PublishError}
import client/source.{type Animation}
import client/text.{Description}
import core/login_failure.{
  type LoginFailure, Cancelled, Failed, NotInvited, NotStarted, TooManyTries,
}
import gleam/int
import gleam/option.{type Option, None, Some}
import gleam/string
import lustre
import lustre/attribute.{type Attribute}
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/element/svg
import lustre/event

pub fn main() -> Nil {
  let assert Ok(_) = lustre.start(app(), "#app", Nil)
  Nil
}

pub fn app() -> lustre.App(Nil, Model, Message) {
  lustre.application(init, update, view)
}

pub type Model {
  Model(
    image: Option(Image),
    notice: Option(Notice),
    account: Account,
    gallery: Gallery,
  )
}

pub type Image {
  Still(name: String)
  Moving(name: String, animation: Animation, index: Int, is_playing: Bool)
}

/// 画像を開く、書き出す、発行する操作の途中と結果か、ログインとログアウトの失敗。前に開いた画像は、そのまま残る
pub type Notice {
  Opening(name: String)
  FailedToOpen(name: String, error: OpenError)
  FailedToPlay
  Exporting
  Exported(gif: ExportedGif)
  FailedToExport
  Publishing(gif: ExportedGif)
  FailedToPublish(gif: ExportedGif, error: PublishError)
  /// url は、発行した画像の URL
  Published(gif: ExportedGif, url: String, copy: Copy)
  /// GitHub から、ログインできずに戻った
  ReturnedWithoutLogin(failure: LoginFailure)
  FailedToCheckLogin(error: AccountError)
  FailedToStartLogin(error: AccountError)
  FailedToLogOut(error: AccountError)
}

/// 公開した画像の Markdown をコピーした結果
pub type Copy {
  NotCopied
  /// 結果を待っている
  Copying
  Copied
  FailedToCopy
}

pub type Message {
  /// 名前は、URL の引数。ログインから戻ったときでなければ、空の文字列
  UserOpenedPage(login_failure: String)
  ApiCheckedAccount(Result(Bool, AccountError))
  UserClickedLogin
  ApiStartedLogin(Result(String, AccountError))
  /// GitHub の URL を開いてから時間がたっても、画面が替わらない
  BrowserStayedOnPage
  /// GitHub の画面から「戻る」で戻り、離れる前の画面の続きが出た
  BrowserRestoredPage
  UserClickedLogout
  ApiEndedSession(Result(Nil, AccountError))
  LogoutPauseEnded
  UserPickedFile(PickedFile)
  PlayerOpenedImage(name: String, delays: List(Int), reduces_motion: Bool)
  PlayerFailedToOpen(name: String, error: OpenError)
  UserCancelledOpening
  UserClickedPlay
  PlayerShowedFrame(index: Int)
  PlayerFailedToShowFrame
  UserClickedExport
  UserCancelledExporting
  PlayerExportedGif(ExportedGif)
  PlayerFailedToExport
  UserClickedPublish
  ApiPublishedGif(gif: ExportedGif, url: String)
  UserClickedCopy(markdown: String)
  BrowserCopied
  BrowserFailedToCopy
  /// gif は、もう一度押したときに送るもの
  ApiFailedToPublish(gif: ExportedGif, error: PublishError)
  GallerySentMessage(gallery.Message)
}

// ログアウトの後に、ログインのボタンを押せるようにするまでのミリ秒。続けて押す間隔より長くする
const logout_pause = 1000

// GitHub の URL を開いてから、移るのが取り消されたとみなすまでのミリ秒
const leaving_limit = 10_000

const picker_id = "picker"

const export_id = "export"

fn init(_: Nil) -> #(Model, Effect(Message)) {
  #(
    Model(image: None, notice: None, account: Checking, gallery: gallery.closed),
    effect.batch([
      player.listen(UserPickedFile),
      keyboard.ignore_repeated_enter(),
      location.take_query("login", UserOpenedPage),
      location.listen_restored(BrowserRestoredPage),
      account.check(ApiCheckedAccount),
    ]),
  )
}

@internal
pub fn update(model: Model, message: Message) -> #(Model, Effect(Message)) {
  case message {
    UserOpenedPage(login_failure:) ->
      case login_failure.from_name(login_failure) {
        Ok(failure) -> {
          let model = notify(model, ReturnedWithoutLogin(failure:))
          #(clear_login_request(model), effect.none())
        }
        Error(Nil) -> #(model, effect.none())
      }
    ApiCheckedAccount(Ok(True)) -> #(
      clear_login_request(Model(..model, account: LoggedIn)),
      effect.none(),
    )
    ApiCheckedAccount(Ok(False)) -> #(
      Model(..model, account: LoggedOut),
      effect.none(),
    )
    ApiCheckedAccount(Error(error)) -> {
      // GitHub から戻った理由のほうが役に立つので、残す
      let notice = option.or(model.notice, Some(FailedToCheckLogin(error:)))
      #(Model(..model, notice:, account: Unchecked), effect.none())
    }
    UserClickedLogin ->
      case can_log_in(model) {
        True -> #(
          Model(..model, notice: None, account: LoggingIn),
          account.start_login(ApiStartedLogin),
        )
        False -> #(model, effect.none())
      }
    ApiStartedLogin(started) if model.account == LoggingIn -> {
      let logged_out = Model(..model, account: LoggedOut)
      case model.image != None || is_kept(model.notice), started {
        // 待つ間に画像を開いていたら、画面を離れると消えるので、ログインをやめる
        True, _ -> #(logged_out, effect.none())
        // 移るまでの間に、もう一度押せないように、LoggingIn のままにする
        False, Ok(url) -> #(
          model,
          effect.batch([
            location.open(url),
            timer.wait(leaving_limit, BrowserStayedOnPage),
          ]),
        )
        False, Error(error) -> #(
          notify(logged_out, FailedToStartLogin(error:)),
          effect.none(),
        )
      }
    }
    ApiStartedLogin(_) -> #(model, effect.none())
    BrowserStayedOnPage -> #(
      replace_account(model, LoggingIn, with: LoggedOut),
      effect.none(),
    )
    // GitHub でログインしてから戻ったかもしれないので、確かめ直す
    BrowserRestoredPage if model.account == LoggingIn -> #(
      Model(..model, account: Rechecking),
      account.check(ApiCheckedAccount),
    )
    BrowserRestoredPage -> #(model, effect.none())
    UserClickedLogout ->
      case can_log_out(model) {
        True -> #(
          Model(..model, notice: None, account: LoggingOut),
          account.log_out(ApiEndedSession),
        )
        False -> #(model, effect.none())
      }
    ApiEndedSession(Ok(Nil)) -> #(
      Model(..model, account: JustLoggedOut),
      timer.wait(logout_pause, LogoutPauseEnded),
    )
    ApiEndedSession(Error(error)) -> #(
      notify(Model(..model, account: LoggedIn), FailedToLogOut(error:)),
      effect.none(),
    )
    LogoutPauseEnded -> #(
      replace_account(model, JustLoggedOut, with: LoggedOut),
      effect.none(),
    )
    UserPickedFile(file) ->
      // 一覧の上にドロップすると、見えない後ろの画面で画像が替わるので、開かない
      case can_open(model) && !gallery.is_open(model.gallery) {
        False -> #(model, effect.none())
        True -> {
          let name = player.file_name(file)
          let open =
            player.open(
              file,
              on_opened: fn(delays, reduces_motion) {
                PlayerOpenedImage(name:, delays:, reduces_motion:)
              },
              on_failed: PlayerFailedToOpen(name, _),
            )
          start_opening(model, name:, bytes: player.file_size(file), open:)
        }
      }
    PlayerOpenedImage(name:, delays:, reduces_motion:) ->
      case source.new_animation(delays) {
        Error(Nil) -> #(
          Model(..model, image: Some(Still(name:)), notice: None),
          effect.none(),
        )
        Ok(animation) -> {
          let is_playing = !reduces_motion
          let image = Moving(name:, animation:, index: 0, is_playing:)
          let effect = case is_playing {
            True -> show_next_frame(animation, 0)
            False -> effect.none()
          }
          #(Model(..model, image: Some(image), notice: None), effect)
        }
      }
    PlayerFailedToOpen(name:, error:) -> #(
      Model(..model, notice: Some(FailedToOpen(name:, error:))),
      effect.none(),
    )
    UserCancelledOpening -> #(
      Model(..model, notice: None),
      effect.batch([player.cancel_opening(), focus.restore(to: picker_id)]),
    )
    UserClickedPlay ->
      case model.image {
        Some(Moving(animation:, index:, is_playing: False, ..) as image) -> {
          let notice = case model.notice == Some(FailedToPlay) {
            True -> None
            False -> model.notice
          }
          #(
            Model(
              ..model,
              image: Some(Moving(..image, is_playing: True)),
              notice:,
            ),
            show_next_frame(animation, index),
          )
        }
        Some(Moving(is_playing: True, ..) as image) -> #(
          Model(..model, image: Some(Moving(..image, is_playing: False))),
          player.cancel_showing(),
        )
        Some(Still(..)) | None -> #(model, effect.none())
      }
    PlayerShowedFrame(index:) ->
      case model.image {
        Some(Moving(animation:, ..) as image) -> #(
          Model(..model, image: Some(Moving(..image, index:))),
          show_next_frame(animation, index),
        )
        Some(Still(..)) | None -> #(model, effect.none())
      }
    PlayerFailedToShowFrame -> {
      let image = case model.image {
        Some(Moving(..) as image) -> Some(Moving(..image, is_playing: False))
        Some(Still(..)) | None -> model.image
      }
      #(notify(Model(..model, image:), FailedToPlay), effect.none())
    }
    UserClickedExport ->
      case model.image, can_export(model) {
        // 知らせは 1 つしか出せないので、開いている途中のほかの画像はやめる
        Some(image), True -> #(
          Model(..model, notice: Some(Exporting)),
          effect.batch([
            player.cancel_opening(),
            publish.export(
              delays(image),
              on_exported: PlayerExportedGif,
              on_failed: PlayerFailedToExport,
            ),
          ]),
        )
        Some(_), False | None, _ -> #(model, effect.none())
      }
    UserCancelledExporting -> #(
      Model(..model, notice: None),
      effect.batch([player.cancel_exporting(), focus.restore(to: export_id)]),
    )
    PlayerExportedGif(gif) -> #(
      Model(..model, notice: Some(Exported(gif:))),
      effect.none(),
    )
    PlayerFailedToExport -> #(
      Model(..model, notice: Some(FailedToExport)),
      effect.none(),
    )
    UserClickedPublish ->
      case option.then(model.notice, publishable_gif) {
        Some(gif) -> #(
          Model(..model, notice: Some(Publishing(gif:))),
          effect.batch([
            // 結果を見ずに離れると、公開できたかどうかが分からないままになる
            location.confirm_leaving(is_needed: True),
            publish.publish(
              gif,
              on_published: ApiPublishedGif(gif, _),
              on_failed: fn(error, gif) { ApiFailedToPublish(gif:, error:) },
            ),
          ]),
        )
        None -> #(model, effect.none())
      }
    ApiPublishedGif(gif:, url:) -> #(
      Model(..model, notice: Some(Published(gif:, url:, copy: NotCopied))),
      location.confirm_leaving(is_needed: False),
    )
    UserClickedCopy(markdown:) -> #(
      // もう一度コピーしても読み上げるように、前の結果を消す
      change_copy(model, fn(_) { Copying }),
      clipboard.copy(
        markdown,
        on_copied: BrowserCopied,
        on_failed: BrowserFailedToCopy,
      ),
    )
    BrowserCopied -> #(finish_copy(model, Copied), effect.none())
    BrowserFailedToCopy -> #(finish_copy(model, FailedToCopy), effect.none())
    ApiFailedToPublish(gif:, error:) -> #(
      Model(..model, notice: Some(FailedToPublish(gif:, error:))),
      location.confirm_leaving(is_needed: False),
    )
    // 発行などの途中で開いても、続きは後ろの画面で進む
    GallerySentMessage(message) -> {
      let #(gallery, effect) = gallery.update(model.gallery, message)
      #(Model(..model, gallery:), effect.map(effect, GallerySentMessage))
    }
  }
}

@internal
pub fn start_opening(
  model: Model,
  name name: String,
  bytes bytes: Int,
  open open: Effect(Message),
) -> #(Model, Effect(Message)) {
  let #(notice, effect) = case source.check_file_size(bytes) {
    // 前に選んだ画像を開いている途中なら、それもやめる
    Error(error) -> #(FailedToOpen(name:, error:), player.cancel_opening())
    Ok(Nil) -> #(Opening(name:), open)
  }
  #(
    Model(..model, notice: Some(notice)),
    effect.batch([player.cancel_exporting(), effect]),
  )
}

fn notify(model: Model, notice: Notice) -> Model {
  case is_kept(model.notice) {
    True -> model
    False -> Model(..model, notice: Some(notice))
  }
}

// 答えを受け取る前に知らせが替わると、結果を知らせられないので、待つ間はほかの画像を開かない
fn can_open(model: Model) -> Bool {
  model.account != LoggingOut && !is_publishing(model)
}

// ログインとログアウトは、押すと知らせが消えるので、残しておく知らせがある間は、させない
fn can_log_in(model: Model) -> Bool {
  let is_ready = model.account == LoggedOut || model.account == Unchecked
  is_ready && !is_kept(model.notice)
}

fn can_log_out(model: Model) -> Bool {
  model.account == LoggedIn && !is_kept(model.notice)
}

fn can_export(model: Model) -> Bool {
  model.notice != Some(Exporting) && !is_publishing(model)
}

fn finish_copy(model: Model, result: Copy) -> Model {
  use copy <- change_copy(model)
  case copy {
    Copying -> result
    // 前に公開した画像の結果が、次の画像を公開した後に届いた
    NotCopied | Copied | FailedToCopy -> copy
  }
}

fn change_copy(model: Model, change: fn(Copy) -> Copy) -> Model {
  case model.notice {
    Some(Published(gif:, url:, copy:)) ->
      Model(..model, notice: Some(Published(gif:, url:, copy: change(copy))))
    // 結果が届く前に、ほかの知らせに替わった
    Some(Opening(..))
    | Some(FailedToOpen(..))
    | Some(FailedToPlay)
    | Some(Exporting)
    | Some(Exported(..))
    | Some(FailedToExport)
    | Some(Publishing(..))
    | Some(FailedToPublish(..))
    | Some(ReturnedWithoutLogin(..))
    | Some(FailedToCheckLogin(..))
    | Some(FailedToStartLogin(..))
    | Some(FailedToLogOut(..))
    | None -> model
  }
}

fn is_publishing(model: Model) -> Bool {
  case model.notice {
    Some(Publishing(..)) -> True
    Some(Opening(..))
    | Some(FailedToOpen(..))
    | Some(FailedToPlay)
    | Some(Exporting)
    | Some(Exported(..))
    | Some(FailedToExport)
    | Some(FailedToPublish(..))
    | Some(Published(..))
    | Some(ReturnedWithoutLogin(..))
    | Some(FailedToCheckLogin(..))
    | Some(FailedToStartLogin(..))
    | Some(FailedToLogOut(..))
    | None -> False
  }
}

// 発行のボタンを押すと送る GIF。押せないときは None
fn publishable_gif(notice: Notice) -> Option(ExportedGif) {
  case notice {
    Exported(gif:) ->
      case publish.check(gif) {
        Ok(Nil) -> Some(gif)
        Error(_) -> None
      }
    FailedToPublish(gif:, error:) ->
      case publish.can_retry(error) {
        True -> Some(gif)
        False -> None
      }
    Opening(..)
    | FailedToOpen(..)
    | FailedToPlay
    | Exporting
    | FailedToExport
    | Publishing(..)
    | Published(..)
    | ReturnedWithoutLogin(..)
    | FailedToCheckLogin(..)
    | FailedToStartLogin(..)
    | FailedToLogOut(..) -> None
  }
}

// ボタンかリンクがあるか、答えを待っているので、ほかの知らせに替えないもの
fn is_kept(notice: Option(Notice)) -> Bool {
  case notice {
    Some(Opening(..))
    | Some(Exporting)
    | Some(Exported(..))
    | Some(Publishing(..))
    | Some(FailedToPublish(..))
    | Some(Published(..)) -> True
    Some(FailedToOpen(..))
    | Some(FailedToPlay)
    | Some(FailedToExport)
    | Some(ReturnedWithoutLogin(..))
    | Some(FailedToCheckLogin(..))
    | Some(FailedToStartLogin(..))
    | Some(FailedToLogOut(..))
    | None -> False
  }
}

// ログインしていれば、もう一度ログインするように頼む知らせを消す
fn clear_login_request(model: Model) -> Model {
  let request = Some(ReturnedWithoutLogin(failure: NotStarted))
  case model.account == LoggedIn && model.notice == request {
    True -> Model(..model, notice: None)
    False -> model
  }
}

fn replace_account(model: Model, old: Account, with new: Account) -> Model {
  case model.account == old {
    True -> Model(..model, account: new)
    False -> model
  }
}

fn delays(image: Image) -> List(Int) {
  case image {
    Still(..) -> [source.still_length]
    Moving(animation:, ..) -> source.delays(animation)
  }
}

fn show_next_frame(animation: Animation, index: Int) -> Effect(Message) {
  let next = source.next_frame(animation, index)
  player.show_frame(
    next,
    after: source.frame_time(animation, index),
    on_shown: PlayerShowedFrame(index: next),
    on_failed: PlayerFailedToShowFrame,
  )
}

@internal
pub fn view(model: Model) -> Element(Message) {
  element.fragment([
    html.header([attribute.class("bar")], [
      html.h1([], [html.text("LGifTM")]),
      view_picker(is_disabled: !can_open(model)),
      html.p([attribute.class("name")], [html.text(shown_name(model.image))]),
      html.div([attribute.class("buttons")], [
        case model.account {
          LoggedIn ->
            element.map(gallery.view_open_button(), GallerySentMessage)
          Checking
          | Rechecking
          | Unchecked
          | LoggedOut
          | LoggingIn
          | LoggingOut
          | JustLoggedOut -> element.none()
        },
        case model.image {
          Some(_) -> view_export(can_press: can_export(model))
          // ログインすると画面を離れ、開いている画像が消えるので、開く前だけに出す
          None -> view_account(model)
        },
      ]),
    ]),
    html.main([attribute.class("stage")], [
      html.canvas([
        attribute.id("preview"),
        attribute.role("img"),
        attribute.aria_label(shown_name(model.image)),
        attribute.classes([#("empty", model.image == None)]),
      ]),
      case model.image {
        None ->
          html.div([attribute.class("hint")], [
            html.p([], text.view("画像を選択するか、ここにドロップ")),
            text.view_detail("GIF、PNG、JPEG、WebP"),
            text.view_detail("送信されるのは、公開する GIF だけです"),
          ])
        Some(_) -> element.none()
      },
    ]),
    // 読み上げられるように、知らせがないときも置いておく
    html.div(
      [attribute.class("notice"), attribute.role("status")],
      case model.notice {
        None -> []
        Some(notice) -> view_notice(notice, model.account)
      },
    ),
    // 知らせと同じ所に入れると、コピーするたびに、「公開しました」から読み上げる
    html.div(
      [attribute.class("copy"), attribute.role("status")],
      view_copy(model.notice),
    ),
    case model.image {
      Some(Moving(animation:, index:, is_playing:, ..)) ->
        view_controls(animation, index, is_playing)
      Some(Still(..)) | None -> element.none()
    },
    element.map(gallery.view(model.gallery), GallerySentMessage),
  ])
}

fn shown_name(image: Option(Image)) -> String {
  case image {
    Some(Still(name:)) | Some(Moving(name:, ..)) -> name
    None -> ""
  }
}

// ファイルは player.listen が受け取る
fn view_picker(is_disabled is_disabled: Bool) -> Element(Message) {
  html.label([attribute.class("picker")], [
    icon("M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01"),
    html.text("画像を選択"),
    html.input([
      attribute.type_("file"),
      attribute.id(picker_id),
      attribute.disabled(is_disabled),
      attribute.accept(["image/gif", "image/png", "image/jpeg", "image/webp"]),
    ]),
  ])
}

// disabled にするとフォーカスが外れるので、押せないことだけを伝える。押しても、update が何もしない
fn disabled_unless(can_press: Bool) -> Attribute(message) {
  attribute.aria_disabled(!can_press)
}

fn view_account(model: Model) -> Element(Message) {
  let button = fn(content, can_press, message) {
    html.button(
      [
        attribute.type_("button"),
        attribute.class("account"),
        disabled_unless(can_press),
        event.on_click(message),
      ],
      content,
    )
  }
  case model.account {
    Checking -> element.none()
    // 確かめ直す間も、フォーカスが外れないように、押せないボタンを残す
    Unchecked | LoggedOut | LoggingIn | Rechecking | JustLoggedOut ->
      button(
        [github_logo(), html.text("GitHub でログイン")],
        can_log_in(model),
        UserClickedLogin,
      )
    LoggedIn | LoggingOut ->
      button([html.text("ログアウト")], can_log_out(model), UserClickedLogout)
  }
}

fn view_export(can_press can_press: Bool) -> Element(Message) {
  html.button(
    [
      attribute.type_("button"),
      attribute.id(export_id),
      attribute.class("export"),
      disabled_unless(can_press),
      event.on_click(UserClickedExport),
    ],
    [html.text("GIF を作成")],
  )
}

fn view_copy(notice: Option(Notice)) -> List(Element(Message)) {
  case notice {
    Some(Published(copy: Copied, ..)) -> [
      text.view_detail("Markdown をコピーしました"),
    ]
    Some(Published(copy: FailedToCopy, url:, ..)) ->
      image_link.view_uncopied(image_link.to_markdown(url, publish.phrase))
    Some(Published(copy: NotCopied, ..))
    | Some(Published(copy: Copying, ..))
    | Some(Opening(..))
    | Some(FailedToOpen(..))
    | Some(FailedToPlay)
    | Some(Exporting)
    | Some(Exported(..))
    | Some(FailedToExport)
    | Some(Publishing(..))
    | Some(FailedToPublish(..))
    | Some(ReturnedWithoutLogin(..))
    | Some(FailedToCheckLogin(..))
    | Some(FailedToStartLogin(..))
    | Some(FailedToLogOut(..))
    | None -> []
  }
}

fn view_notice(notice: Notice, account: Account) -> List(Element(Message)) {
  case notice {
    Opening(name:) -> [
      view_message(view_name(name, "」を読み込んでいます"), None),
      html.button(
        [attribute.type_("button"), event.on_click(UserCancelledOpening)],
        [html.text("中止")],
      ),
    ]
    FailedToOpen(name:, error:) -> [
      view_error(
        view_name(name, "」を読み込めませんでした"),
        Some(source.describe_error(error)),
      ),
    ]
    FailedToPlay -> [
      view_error(text.view("再生を停止しました"), Some("次のフレームを表示できませんでした。")),
    ]
    Exporting -> [
      view_message(text.view("GIF を作成しています"), None),
      html.button(
        [attribute.type_("button"), event.on_click(UserCancelledExporting)],
        [html.text("中止")],
      ),
    ]
    Exported(gif:) -> {
      let title = text.view("GIF を作成しました（" <> format_size(gif.bytes) <> "）")
      case account {
        LoggedIn -> {
          let reason = case publish.check(gif) {
            Ok(Nil) -> None
            Error(error) -> Some(publish.describe_gif_error(error))
          }
          [
            view_message(title, reason),
            view_actions(gif, view_publish(notice)),
          ]
        }
        Checking
        | Unchecked
        | LoggedOut
        | LoggingIn
        | LoggingOut
        | Rechecking
        | JustLoggedOut -> [
          view_message(title, None),
          view_actions(gif, element.none()),
        ]
      }
    }
    Publishing(gif:) -> [
      view_message(text.view("公開しています"), Some("このページを閉じないでください。")),
      // 押したボタンを消すと、フォーカスが外れる
      view_actions(gif, view_publish(notice)),
    ]
    FailedToPublish(gif:, error:) -> {
      let Description(title:, detail:) = publish.describe_error(error)
      [
        view_error(text.view(title), detail),
        view_actions(gif, view_publish(notice)),
      ]
    }
    Published(gif:, url:, copy: _) -> {
      let markdown = image_link.to_markdown(url, publish.phrase)
      [
        view_message(
          [
            html.text("公開しました: "),
            html.a(
              [
                attribute.href(url),
                attribute.target("_blank"),
                attribute.aria_label("公開した画像へのリンク"),
              ],
              [html.text("リンク")],
            ),
          ],
          None,
        ),
        view_actions(
          gif,
          html.button(
            [
              attribute.type_("button"),
              event.on_click(UserClickedCopy(markdown:)),
            ],
            [html.span([], text.view("Markdown をコピー"))],
          ),
        ),
      ]
    }
    FailedToExport -> [
      view_error(text.view("GIF を作成できませんでした"), Some("画像を選択し直してから、もう一度お試しください。")),
    ]
    ReturnedWithoutLogin(failure:) -> {
      let Description(title:, detail:) = account.describe_failure(failure)
      let view_failure = case failure {
        // 本人が選んだこと
        Cancelled -> view_message
        NotStarted | Failed | TooManyTries | NotInvited -> view_error
      }
      [view_failure(text.view(title), detail)]
    }
    FailedToCheckLogin(error:) -> [
      view_account_error("ログインの状態を確認できませんでした", error, None),
    ]
    FailedToStartLogin(error:) -> [
      view_account_error("ログインを開始できませんでした", error, Some("時間をおいて、もう一度お試しください。")),
    ]
    FailedToLogOut(error:) -> [
      view_account_error("ログアウトできませんでした", error, Some("もう一度お試しください。")),
    ]
  }
}

fn view_name(name: String, rest: String) -> List(Element(Message)) {
  [html.text("「"), html.text(name), ..text.view(rest)]
}

fn view_message(
  title: List(Element(Message)),
  detail: Option(String),
) -> Element(Message) {
  view_lines([], title, detail)
}

fn view_error(
  title: List(Element(Message)),
  detail: Option(String),
) -> Element(Message) {
  view_lines([attribute.class("error")], title, detail)
}

// advice は、1 日に使える回数を超えていないときの補足
fn view_account_error(
  title: String,
  error: AccountError,
  advice: Option(String),
) -> Element(Message) {
  view_error(text.view(title), case error {
    RequestFailed -> advice
    RequestLimitReached -> Some(text.request_limit)
  })
}

fn view_lines(
  attributes: List(Attribute(Message)),
  title: List(Element(Message)),
  detail: Option(String),
) -> Element(Message) {
  html.div([attribute.class("message")], [
    html.p(attributes, title),
    case detail {
      Some(detail) -> text.view_detail(detail)
      None -> element.none()
    },
  ])
}

// 発行は取り消せない。「中止」や「ダウンロード」を押すつもりの人が押さないように、
// 「ダウンロード」の場所を変えず、その左に publish を出す
fn view_actions(
  gif: ExportedGif,
  publish: Element(Message),
) -> Element(Message) {
  html.div([attribute.class("actions")], [
    publish,
    html.a([attribute.href(gif.url), attribute.download("lgtm.gif")], [
      html.text("ダウンロード"),
    ]),
  ])
}

fn view_publish(notice: Notice) -> Element(Message) {
  html.button(
    [
      attribute.type_("button"),
      attribute.class("publish"),
      disabled_unless(publishable_gif(notice) != None),
      event.on_click(UserClickedPublish),
    ],
    [html.text("公開する")],
  )
}

fn view_controls(
  animation: Animation,
  index: Int,
  is_playing: Bool,
) -> Element(Message) {
  let #(label, path) = case is_playing {
    True -> #("停止", "M7 5h3v14H7zM14 5h3v14h-3z")
    False -> #("再生", "M8 5l11 7-11 7z")
  }
  html.footer([attribute.class("bar")], [
    html.p([attribute.class("time")], [
      html.text(
        format_hundredths(source.start_time(animation, index))
        <> " / "
        <> format_hundredths(source.length(animation)),
      ),
    ]),
    html.button(
      [
        attribute.type_("button"),
        attribute.class("play"),
        attribute.aria_label(label),
        event.on_click(UserClickedPlay),
      ],
      [icon(path)],
    ),
  ])
}

fn icon(path: String) -> Element(message) {
  html.svg(
    [attribute.attribute("viewBox", "0 0 24 24"), attribute.aria_hidden(True)],
    [
      svg.path([attribute.attribute("d", path)]),
    ],
  )
}

// GitHub の商標。形と色を変えない。配布元は https://brand.github.com/GitHub_Logos.zip
fn github_logo() -> Element(message) {
  html.svg(
    [attribute.attribute("viewBox", "0 0 98 96"), attribute.aria_hidden(True)],
    [
      svg.path([
        attribute.attribute("fill", "white"),
        attribute.attribute("stroke", "none"),
        attribute.attribute(
          "d",
          "M41.4395 69.3848C28.8066 67.8535 19.9062 58.7617 19.9062 46.9902C19.9062 42.2051 21.6289 37.0371 24.5 33.5918C23.2559 30.4336 23.4473 23.7344 24.8828 20.959C28.7109 20.4805 33.8789 22.4902 36.9414 25.2656C40.5781 24.1172 44.4062 23.543 49.0957 23.543C53.7852 23.543 57.6133 24.1172 61.0586 25.1699C64.0254 22.4902 69.2891 20.4805 73.1172 20.959C74.457 23.543 74.6484 30.2422 73.4043 33.4961C76.4668 37.1328 78.0937 42.0137 78.0937 46.9902C78.0937 58.7617 69.1934 67.6621 56.3691 69.2891C59.623 71.3945 61.8242 75.9883 61.8242 81.252L61.8242 91.2051C61.8242 94.0762 64.2168 95.7031 67.0879 94.5547C84.4102 87.9512 98 70.6289 98 49.1914C98 22.1074 75.9883 6.69539e-07 48.9043 4.309e-07C21.8203 1.92261e-07 -1.9479e-07 22.1074 -4.3343e-07 49.1914C-6.20631e-07 70.4375 13.4941 88.0469 31.6777 94.6504C34.2617 95.6074 36.75 93.8848 36.75 91.3008L36.75 83.6445C35.4102 84.2188 33.6875 84.6016 32.1562 84.6016C25.8398 84.6016 22.1074 81.1563 19.4277 74.7441C18.375 72.1602 17.2266 70.6289 15.0254 70.3418C13.877 70.2461 13.4941 69.7676 13.4941 69.1934C13.4941 68.0449 15.4082 67.1836 17.3223 67.1836C20.0977 67.1836 22.4902 68.9063 24.9785 72.4473C26.8926 75.2227 28.9023 76.4668 31.2949 76.4668C33.6875 76.4668 35.2187 75.6055 37.4199 73.4043C39.0469 71.7773 40.291 70.3418 41.4395 69.3848Z",
        ),
      ]),
    ],
  )
}

// 上限を超えた容量が、上限と同じに見えないように、切り上げる
fn format_size(bytes: Int) -> String {
  format_hundredths({ bytes + 9999 } / 10_000) <> " MB"
}

// 1/100 を単位にした数を、小数で表す
fn format_hundredths(value: Int) -> String {
  int.to_string(value / 100)
  <> "."
  <> string.pad_start(int.to_string(value % 100), to: 2, with: "0")
}
