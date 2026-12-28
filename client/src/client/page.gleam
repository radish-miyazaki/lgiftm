//// 画面の全体

import client/platform/open_error.{type OpenError}
import client/platform/player.{type PickedFile}
import client/source.{type Animation}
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
  Model(image: Option(Image), notice: Option(Notice))
}

pub type Image {
  Still(name: String)
  Moving(name: String, animation: Animation, index: Int, is_playing: Bool)
}

/// 画像を開くか書き出す操作の途中と、結果。前に開いた画像は、そのまま残る
pub type Notice {
  Opening(name: String)
  FailedToOpen(name: String, error: OpenError)
  FailedToPlay
  Exporting
  Exported(url: String, bytes: Int)
  FailedToExport
}

pub type Message {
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

fn init(_: Nil) -> #(Model, Effect(Message)) {
  #(Model(image: None, notice: None), player.listen(UserPickedFile))
}

@internal
pub fn update(model: Model, message: Message) -> #(Model, Effect(Message)) {
  case message {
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
          Model(image: Some(Still(name:)), notice: None),
          effect.none(),
        )
        Ok(animation) -> {
          let is_playing = !reduces_motion
          let image = Moving(name:, animation:, index: 0, is_playing:)
          let effect = case is_playing {
            True -> show_next_frame(animation, 0)
            False -> effect.none()
          }
          #(Model(image: Some(image), notice: None), effect)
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
          let notice = case model.notice {
            Some(FailedToPlay) -> None
            Some(Opening(..))
            | Some(FailedToOpen(..))
            | Some(Exporting)
            | Some(Exported(..))
            | Some(FailedToExport)
            | None -> model.notice
          }
          #(
            Model(image: Some(Moving(..image, is_playing: True)), notice:),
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
      let notice = case model.notice {
        // 中止とダウンロードのボタンを残す
        Some(Opening(..)) | Some(Exporting) | Some(Exported(..)) -> model.notice
        Some(FailedToOpen(..))
        | Some(FailedToPlay)
        | Some(FailedToExport)
        | None -> Some(FailedToPlay)
      }
      #(Model(image:, notice:), effect.none())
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

fn view(model: Model) -> Element(Message) {
  element.fragment([
    html.header([attribute.class("bar")], [
      html.h1([], [html.text("LGifTM")]),
      view_picker(),
      html.p([attribute.class("name")], [html.text(shown_name(model.image))]),
      case model.image {
        Some(_) -> view_export(model.notice == Some(Exporting))
        None -> element.none()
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
fn view_picker() -> Element(Message) {
  html.label([attribute.class("picker")], [
    icon("M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01"),
    html.text("画像を開く"),
    html.input([
      attribute.type_("file"),
      attribute.accept(["image/gif", "image/png", "image/jpeg", "image/webp"]),
    ]),
  ])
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
