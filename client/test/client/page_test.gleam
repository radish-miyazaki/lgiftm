import client/page
import client/platform/open_error
import client/source
import gleam/option.{None, Some}
import lustre/dev/query
import lustre/dev/simulate.{type Simulation}
import lustre/effect

type Page =
  Simulation(page.Model, page.Message)

const play = "再生"

const stop = "停止"

const export = "書き出す"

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
  query.has(
    simulate.view(page),
    query.and(query.class("export"), query.attribute("disabled", "")),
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
  let model = page.Model(image: None, notice: None)
  let #(model, _) =
    page.start_opening(model, name: "a.gif", bytes: 1, open: effect.none())
  assert model.notice == Some(page.Opening(name: "a.gif"))

  let page = start() |> open([], False)
  let page = simulate.message(page, page.UserCancelledOpening)
  assert simulate.model(page)
    == page.Model(image: Some(page.Still(name: "a.gif")), notice: None)
}

pub fn too_large_file_is_not_opened_test() {
  let model = page.Model(image: None, notice: None)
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
    page.Model(image: Some(image), notice: opening)
    |> page.update(page.PlayerFailedToShowFrame)
  assert model
    == page.Model(
      image: Some(page.Moving(..image, is_playing: False)),
      notice: opening,
    )

  // 止めた画像は、開いている途中でも再生できる
  let #(model, _) = page.update(model, page.UserClickedPlay)
  assert model == page.Model(image: Some(image), notice: opening)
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
      page.PlayerExportedGif(url: "blob:a", bytes: 4_990_001),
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
      page.Model(image: Some(image), notice: Some(notice))
      |> page.update(page.PlayerFailedToShowFrame)
    let #(model, _) = page.update(model, page.UserClickedPlay)
    assert model == page.Model(image: Some(image), notice: Some(notice))
  }
  check(page.Exporting)
  check(page.Exported(url: "blob:a", bytes: 1))
}
