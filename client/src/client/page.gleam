//// 画面の全体

import client/account.{
  type Account, type AccountError, Checking, JustLoggedOut, LoggedIn, LoggedOut,
  LoggingIn, LoggingOut, RequestFailed, Unchecked,
}
import client/platform/location
import client/platform/open_error.{type OpenError}
import client/platform/player.{type PickedFile}
import client/platform/timer
import client/source.{type Animation}
import core/login_failure.{
  type LoginFailure, Cancelled, Failed, NotInvited, NotStarted, TooManyTries,
}
import gleam/int
import gleam/option.{type Option, None, Some}
import gleam/string
import lustre
import lustre/attribute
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
  Model(image: Option(Image), notice: Option(Notice), account: Account)
}

pub type Image {
  Still(name: String)
  Moving(name: String, animation: Animation, index: Int, is_playing: Bool)
}

/// 画像を開くか書き出す操作の途中と結果か、ログインとログアウトの失敗。前に開いた画像は、そのまま残る
pub type Notice {
  Opening(name: String)
  FailedToOpen(name: String, error: OpenError)
  FailedToPlay
  Exporting
  Exported(url: String, bytes: Int)
  FailedToExport
  /// GitHub から、ログインできずに戻った
  ReturnedWithoutLogin(failure: LoginFailure)
  FailedToCheckLogin
  FailedToStartLogin
  FailedToLogOut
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
  PlayerExportedGif(url: String, bytes: Int)
  PlayerFailedToExport
}

// ログアウトの後に、ログインのボタンを押せるようにするまでのミリ秒。続けて押す間隔より長くする
const logout_pause = 1000

// GitHub の URL を開いてから、移るのが取り消されたとみなすまでのミリ秒
const leaving_limit = 10_000

fn init(_: Nil) -> #(Model, Effect(Message)) {
  #(
    Model(image: None, notice: None, account: Checking),
    effect.batch([
      player.listen(UserPickedFile),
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
    ApiCheckedAccount(Error(RequestFailed)) -> {
      // GitHub から戻った理由のほうが役に立つので、残す
      let notice = option.or(model.notice, Some(FailedToCheckLogin))
      #(Model(..model, notice:, account: Unchecked), effect.none())
    }
    UserClickedLogin -> #(
      Model(..model, notice: None, account: LoggingIn),
      account.start_login(ApiStartedLogin),
    )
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
        False, Error(RequestFailed) -> #(
          notify(logged_out, FailedToStartLogin),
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
      Model(..model, account: Checking),
      account.check(ApiCheckedAccount),
    )
    BrowserRestoredPage -> #(model, effect.none())
    UserClickedLogout -> #(
      Model(..model, notice: None, account: LoggingOut),
      account.log_out(ApiEndedSession),
    )
    ApiEndedSession(Ok(Nil)) -> #(
      Model(..model, account: JustLoggedOut),
      timer.wait(logout_pause, LogoutPauseEnded),
    )
    ApiEndedSession(Error(RequestFailed)) -> #(
      notify(Model(..model, account: LoggedIn), FailedToLogOut),
      effect.none(),
    )
    LogoutPauseEnded -> #(
      replace_account(model, JustLoggedOut, with: LoggedOut),
      effect.none(),
    )
    // ログアウトの失敗を知らせられるように、答えを待つ間は開かない
    UserPickedFile(_) if model.account == LoggingOut -> #(model, effect.none())
    UserPickedFile(file) -> {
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
      player.cancel_opening(),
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
      case model.image {
        // 知らせは 1 つしか出せないので、開いている途中のほかの画像はやめる
        Some(image) -> #(
          Model(..model, notice: Some(Exporting)),
          effect.batch([
            player.cancel_opening(),
            player.export_gif(
              delays(image),
              on_exported: PlayerExportedGif,
              on_failed: PlayerFailedToExport,
            ),
          ]),
        )
        None -> #(model, effect.none())
      }
    UserCancelledExporting -> #(
      Model(..model, notice: None),
      player.cancel_exporting(),
    )
    PlayerExportedGif(url:, bytes:) -> #(
      Model(..model, notice: Some(Exported(url:, bytes:))),
      effect.none(),
    )
    PlayerFailedToExport -> #(
      Model(..model, notice: Some(FailedToExport)),
      effect.none(),
    )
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

// 「中止」と「ダウンロード」のボタンがあるので、ほかの知らせに替えないもの
fn is_kept(notice: Option(Notice)) -> Bool {
  case notice {
    Some(Opening(..)) | Some(Exporting) | Some(Exported(..)) -> True
    Some(FailedToOpen(..))
    | Some(FailedToPlay)
    | Some(FailedToExport)
    | Some(ReturnedWithoutLogin(..))
    | Some(FailedToCheckLogin)
    | Some(FailedToStartLogin)
    | Some(FailedToLogOut)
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
      view_picker(is_disabled: model.account == LoggingOut),
      html.p([attribute.class("name")], [html.text(shown_name(model.image))]),
      case model.image {
        Some(_) -> view_export(model.notice == Some(Exporting))
        // ログインすると画面を離れ、開いている画像が消えるので、開く前だけに出す
        None -> view_account(model.account, keeps_notice: is_kept(model.notice))
      },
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
            html.p([], [
              html.text("GIF、PNG、JPEG、WebP を開くか、ここにドロップしてください。"),
            ]),
            html.p([], [html.text("画像は、この端末の外に送りません。")]),
          ])
        Some(_) -> element.none()
      },
    ]),
    // 読み上げられるように、知らせがないときも置いておく
    html.div(
      [attribute.class("notice"), attribute.role("status")],
      case model.notice {
        None -> []
        Some(notice) -> view_notice(notice)
      },
    ),
    case model.image {
      Some(Moving(animation:, index:, is_playing:, ..)) ->
        view_controls(animation, index, is_playing)
      Some(Still(..)) | None -> element.none()
    },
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
    html.text("画像を開く"),
    html.input([
      attribute.type_("file"),
      attribute.disabled(is_disabled),
      attribute.accept(["image/gif", "image/png", "image/jpeg", "image/webp"]),
    ]),
  ])
}

// 押すと知らせが消えるので、残しておく知らせがある間は、押せないようにする
fn view_account(
  account: Account,
  keeps_notice keeps_notice: Bool,
) -> Element(Message) {
  let button = fn(content, is_disabled, message) {
    html.button(
      [
        attribute.type_("button"),
        attribute.class("account"),
        attribute.disabled(is_disabled || keeps_notice),
        event.on_click(message),
      ],
      content,
    )
  }
  let log_in = [github_logo(), html.text("GitHub でログイン")]
  let log_out = [html.text("ログアウト")]
  case account {
    Checking -> element.none()
    Unchecked | LoggedOut -> button(log_in, False, UserClickedLogin)
    LoggingIn | JustLoggedOut -> button(log_in, True, UserClickedLogin)
    LoggedIn -> button(log_out, False, UserClickedLogout)
    LoggingOut -> button(log_out, True, UserClickedLogout)
  }
}

fn view_export(is_exporting: Bool) -> Element(Message) {
  html.button(
    [
      attribute.type_("button"),
      attribute.class("export"),
      attribute.disabled(is_exporting),
      event.on_click(UserClickedExport),
    ],
    [html.text("書き出す")],
  )
}

fn view_notice(notice: Notice) -> List(Element(Message)) {
  case notice {
    Opening(name:) -> [
      html.p([], [html.text("「" <> name <> "」を開いています。")]),
      html.button(
        [attribute.type_("button"), event.on_click(UserCancelledOpening)],
        [html.text("中止")],
      ),
    ]
    FailedToOpen(name:, error:) -> [
      html.p([attribute.class("error")], [
        html.text("「" <> name <> "」: " <> source.describe_error(error)),
      ]),
    ]
    FailedToPlay -> [
      html.p([attribute.class("error")], [
        html.text("次のコマを表示できなかったので、再生を止めました。"),
      ]),
    ]
    Exporting -> [
      html.p([], [html.text("書き出しています。")]),
      html.button(
        [attribute.type_("button"), event.on_click(UserCancelledExporting)],
        [html.text("中止")],
      ),
    ]
    Exported(url:, bytes:) -> [
      html.p([], [
        html.text("書き出しました（" <> format_size(bytes) <> "）。"),
      ]),
      html.a([attribute.href(url), attribute.download("lgtm.gif")], [
        html.text("ダウンロード"),
      ]),
    ]
    FailedToExport -> [
      html.p([attribute.class("error")], [
        html.text("書き出せませんでした。画像を開き直してから、もう一度試してください。"),
      ]),
    ]
    ReturnedWithoutLogin(failure:) -> {
      let is_error = case failure {
        // 本人が選んだこと
        Cancelled -> False
        NotStarted | Failed | TooManyTries | NotInvited -> True
      }
      [
        html.p([attribute.classes([#("error", is_error)])], [
          html.text(account.describe_failure(failure)),
        ]),
      ]
    }
    FailedToCheckLogin -> [
      html.p([attribute.class("error")], [
        html.text("ログインしているかを確かめられませんでした。"),
      ]),
    ]
    FailedToStartLogin -> [
      html.p([attribute.class("error")], [
        html.text("ログインを始められませんでした。時間をおいて、もう一度試してください。"),
      ]),
    ]
    FailedToLogOut -> [
      html.p([attribute.class("error")], [
        html.text("ログアウトできませんでした。もう一度試してください。"),
      ]),
    ]
  }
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
