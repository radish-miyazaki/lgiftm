import client/motion/frame_plan.{type Frame, Frame, Span}
import client/motion/motion.{
  type Entrance, type Loop, Blink, Bounce, Fade, NoEntrance, NoLoop, OneByOne,
  Slide, Sway, Zoom,
}
import core/limit
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/string

const entrances = [NoEntrance, Fade, Zoom, Slide, OneByOne]

const loops = [NoLoop, Sway, Blink, Bounce]

// 最後まで文字を出す
fn plan(delays: List(Int), entrance: Entrance, loop: Loop) -> List(Frame) {
  frame_plan.new(delays, from: 0, to: None, entrance:, loop:, text: "LGTM")
}

fn delays(frames: List(Frame)) -> List(Int) {
  list.map(frames, fn(frame) { frame.delay })
}

fn sources(frames: List(Frame)) -> List(Int) {
  list.map(frames, fn(frame) { frame.source })
}

// 見えるコマと見えないコマを、時間の長さだけにする。続くものは足す
fn visible_times(frames: List(Frame)) -> List(#(Bool, Int)) {
  let add = fn(times, frame: Frame) {
    let is_visible = option.is_some(frame.pose)
    case times {
      [#(last, time), ..rest] if last == is_visible -> [
        #(last, time + frame.delay),
        ..rest
      ]
      _ -> [#(is_visible, frame.delay), ..times]
    }
  }
  frames |> list.fold([], add) |> list.reverse
}

fn letters(frames: List(Frame)) -> List(Int) {
  use frame <- list.map(frames)
  case frame.pose {
    Some(pose) -> pose.letters
    None -> 0
  }
}

// コマの始まりの時刻を付ける
fn with_start(frames: List(Frame)) -> List(#(Int, Frame)) {
  let #(_, frames) =
    list.map_fold(frames, 0, fn(start, frame) {
      #(start + frame.delay, #(start, frame))
    })
  frames
}

pub fn no_motion_keeps_frames_test() {
  let settled = Some(motion.settled(4))
  assert plan([7, 2, 11], NoEntrance, NoLoop)
    == [
      Frame(source: 0, delay: 7, pose: settled),
      Frame(source: 1, delay: 2, pose: settled),
      Frame(source: 2, delay: 11, pose: settled),
    ]
  assert plan([240], NoEntrance, NoLoop)
    == [Frame(source: 0, delay: 240, pose: settled)]
  assert plan([], Fade, Sway) == []
}

pub fn text_is_visible_only_in_span_test() {
  let frames =
    frame_plan.new(
      [50, 50, 50],
      from: 20,
      to: Some(120),
      entrance: NoEntrance,
      loop: NoLoop,
      text: "LGTM",
    )
  let settled = Some(motion.settled(4))
  assert frames
    == [
      Frame(source: 0, delay: 20, pose: None),
      Frame(source: 0, delay: 30, pose: settled),
      Frame(source: 1, delay: 50, pose: settled),
      Frame(source: 2, delay: 20, pose: settled),
      Frame(source: 2, delay: 30, pose: None),
    ]
}

pub fn entrance_starts_visible_and_ends_settled_test() {
  use #(entrance, pose) <- list.each([
    #(Fade, motion.fade),
    #(Zoom, motion.zoom),
    #(Slide, motion.slide),
  ])
  let frames = plan([100], entrance, NoLoop)
  assert delays(frames) == [5, 5, 5, 5, 5, 5, 5, 5, 60]
  let poses = list.map(frames, fn(frame) { frame.pose })
  let moving =
    [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1.0]
    |> list.map(fn(progress) { Some(pose(4, progress)) })
  assert poses == list.append(moving, [Some(motion.settled(4))])
}

pub fn entrance_starts_at_span_start_test() {
  let frames =
    frame_plan.new(
      [200],
      from: 60,
      to: None,
      entrance: Fade,
      loop: NoLoop,
      text: "LGTM",
    )
  assert list.take(frames, 2)
    == [
      Frame(source: 0, delay: 60, pose: None),
      Frame(source: 0, delay: 5, pose: Some(motion.fade(4, 0.125))),
    ]
}

// 出す時間の半分より長い登場は、半分に縮める
pub fn entrance_is_shortened_to_half_test() {
  let frames = plan([31], Fade, NoLoop)
  assert delays(frames) == [5, 5, 5, 16]
  assert list.map(frames, fn(frame) { frame.pose })
    |> list.drop(2)
    == [Some(motion.settled(4)), Some(motion.settled(4))]
}

// 30 の半分の 15 はコマの途中なので、手前の 14 で出そろう
pub fn entrance_ends_at_previous_cut_test() {
  let frames = plan(list.repeat(2, 15), Fade, NoLoop)
  let assert Ok(#(start, _)) =
    frames
    |> with_start
    |> list.find(fn(time) { { time.1 }.pose == Some(motion.settled(4)) })
  // 姿勢はコマの終わりの時刻で決まるので、12 から 14 までのコマで出そろう
  assert start == 12
}

pub fn letters_include_spaces_test() {
  let frames =
    frame_plan.new(
      [100],
      from: 0,
      to: None,
      entrance: Fade,
      loop: NoLoop,
      text: "Ship it!",
    )
  assert list.all(letters(frames), fn(count) { count == 8 })
}

pub fn letters_appear_one_by_one_test() {
  let frames = plan([100], OneByOne, NoLoop)
  assert letters(frames) == [1, 2, 3, 4, 4]
  assert delays(frames) == [8, 8, 8, 8, 68]

  let frames =
    frame_plan.new(
      [200],
      from: 10,
      to: None,
      entrance: OneByOne,
      loop: NoLoop,
      text: "Ship it!",
    )
  assert letters(frames) == [0, 1, 2, 3, 4, 6, 7, 8, 8]
  assert delays(frames) == [10, 8, 8, 8, 8, 8, 8, 8, 134]
}

// 2 より短い間で増える文字は、まとめて出す
pub fn letters_share_short_entrance_test() {
  let frames =
    frame_plan.new(
      [30],
      from: 0,
      to: None,
      entrance: OneByOne,
      loop: NoLoop,
      text: "Looks good",
    )
  assert int.sum(delays(frames)) == 30
  assert list.all(delays(frames), fn(delay) { delay >= 2 })
  assert list.last(letters(frames)) == Ok(10)
  assert list.unique(letters(frames))
    == list.sort(list.unique(letters(frames)), int.compare)
}

pub fn blink_hides_middle_of_each_cycle_test() {
  assert visible_times(plan([100], NoEntrance, Blink))
    == [#(True, 35), #(False, 30), #(True, 35)]
  // 1 周は 250 / 3 と 350 / 4
  assert visible_times(plan([250], NoEntrance, Blink))
    == [
      #(True, 29),
      #(False, 25),
      #(True, 58),
      #(False, 25),
      #(True, 58),
      #(False, 25),
      #(True, 30),
    ]
  assert visible_times(plan([350], NoEntrance, Blink))
    == [
      #(True, 30),
      #(False, 26),
      #(True, 62),
      #(False, 26),
      #(True, 61),
      #(False, 26),
      #(True, 62),
      #(False, 26),
      #(True, 31),
    ]
}

pub fn blink_count_matches_length_test() {
  let lengths = int.range(from: 50, to: 1001, with: [], run: list.prepend)
  use length <- list.each(lengths)
  let hidden =
    plan([length], NoEntrance, Blink)
    |> visible_times
    |> list.count(fn(time) { !time.0 })
  assert hidden == { length + 50 } / 100
}

// 1 周の途中で終わらないので、最後のコマの次に、初めの姿勢へ戻れる
pub fn loop_fits_whole_cycles_test() {
  use #(loop, pose, length, count) <- list.each([
    #(Sway, motion.sway, 240, 2),
    #(Sway, motion.sway, 179, 1),
    #(Sway, motion.sway, 180, 2),
    #(Bounce, motion.bounce, 240, 3),
    #(Bounce, motion.bounce, 119, 1),
    #(Bounce, motion.bounce, 120, 2),
  ])
  let frames = plan([length], NoEntrance, loop)
  assert list.length(frames) == { length + 2 } / 5
  use #(start, frame) <- list.each(with_start(frames))
  let turn = int.to_float(start * count % length) /. int.to_float(length)
  assert frame.pose == Some(pose(4, turn))
}

pub fn loop_shorter_than_half_cycle_does_not_move_test() {
  let still = fn(length) { plan([length], NoEntrance, NoLoop) }
  assert plan([59], NoEntrance, Sway) == still(59)
  assert plan([60], NoEntrance, Sway) != still(60)
  assert plan([39], NoEntrance, Bounce) == still(39)
  assert plan([40], NoEntrance, Bounce) != still(40)
  assert plan([49], NoEntrance, Blink) == still(49)
  assert plan([50], NoEntrance, Blink) != still(50)
}

pub fn loop_starts_after_entrance_test() {
  let frames = plan([160], Fade, Sway)
  let assert Ok(#(start, frame)) =
    frames |> with_start |> list.drop(8) |> list.first
  assert start == 40
  assert frame.pose == Some(motion.settled(4))
  assert list.length(frames) == 32
}

pub fn fit_keeps_span_inside_test() {
  let fit = fn(delays, from, to) { frame_plan.fit(delays, from:, to:) }
  assert fit([100], 0, None) == Span(0, 100)
  assert fit([100], -5, Some(200)) == Span(0, 100)
  // 30 より短くしない
  assert fit([100], 40, Some(50)) == Span(40, 70)
  assert fit([100], 90, Some(95)) == Span(70, 100)
  assert fit([100], 60, Some(20)) == Span(60, 90)
  assert fit([100], 300, None) == Span(70, 100)
  assert fit([20], 10, Some(15)) == Span(0, 20)
  assert fit([], 10, None) == Span(0, 0)
}

// 元のコマの境目から 1 だけ離れた時刻は、外側へずらす
pub fn fit_avoids_short_frames_test() {
  let fit = fn(from, to) {
    frame_plan.fit([10, 50, 50, 10], from:, to: Some(to))
  }
  assert fit(10, 60) == Span(10, 60)
  assert fit(11, 61) == Span(10, 62)
  assert fit(12, 62) == Span(12, 62)
  assert fit(9, 59) == Span(8, 60)
  assert fit(8, 58) == Span(8, 58)
  assert frame_plan.fit([3, 50, 3], from: 2, to: Some(54)) == Span(0, 56)
}

pub fn frames_are_merged_over_limit_test() {
  let frames = plan(list.repeat(2, 300), NoEntrance, NoLoop)
  assert list.length(frames) == 300
  let frames = plan(list.repeat(2, 301), NoEntrance, NoLoop)
  assert list.take(frames, 2)
    == [
      Frame(source: 0, delay: 4, pose: Some(motion.settled(4))),
      Frame(source: 2, delay: 4, pose: Some(motion.settled(4))),
    ]
  assert int.sum(delays(frames)) == 602
  // 最短と同じ長さのコマは、まとめない
  assert list.length(plan(list.repeat(2, 500), NoEntrance, NoLoop)) == 250
  let frames = plan(list.repeat(3, 333), NoEntrance, NoLoop)
  assert list.length(frames) == 166
}

// 文字が出る前と消えた後に、まとめられない短いコマが残っても、300 を超えない
pub fn short_frames_outside_span_are_counted_test() {
  let frames =
    frame_plan.new(
      list.repeat(2, 600),
      from: 2,
      to: Some(1198),
      entrance: NoEntrance,
      loop: NoLoop,
      text: "LGTM",
    )
  assert list.length(frames) <= 300
  assert list.first(frames) == Ok(Frame(source: 0, delay: 2, pose: None))
  assert list.last(frames) == Ok(Frame(source: 599, delay: 2, pose: None))
}

// 元の GIF のコマの数だけ回る処理が、大きい入力でも終わる
pub fn many_frames_test() {
  let frames = plan(list.repeat(2, 10_000), Fade, Blink)
  assert list.length(frames) <= limit.max_gif_frames
  assert int.sum(delays(frames)) == 20_000
}

type Case {
  Case(delays: List(Int), from: Int, to: Option(Int))
}

fn next(seed: Int) -> Int {
  seed * 48_271 % 2_147_483_647
}

// 同じ種からは、同じ画像と区間ができる
fn random_case(seed: Int) -> Case {
  let a = next(seed * 7919 + 1)
  let b = next(a)
  let c = next(b)
  let d = next(c)
  let length = 150 + a % 851
  let longest = case b % 4 {
    0 -> 1
    1 -> 4
    2 -> 20
    _ -> 300
  }
  let from = case d % 3 {
    0 -> 0
    _ -> d / 3 % length
  }
  let to = case d % 5 {
    0 -> None
    _ -> Some(from + d / 7 % length)
  }
  Case(delays: random_delays(length, longest, c, []), from:, to:)
}

fn random_delays(
  rest: Int,
  longest: Int,
  seed: Int,
  delays: List(Int),
) -> List(Int) {
  let delay = 2 + seed % longest
  case rest - delay < 2 {
    True -> [rest, ..delays]
    False -> random_delays(rest - delay, longest, next(seed), [delay, ..delays])
  }
}

// 画像をくり返したときに、文字が消える時刻。区間の終わりで消える分も入る
fn hidden_times(frames: List(Frame)) -> List(Int) {
  let length = int.sum(delays(frames))
  let once =
    frames
    |> visible_times
    |> list.map_fold(0, fn(start, time) { #(start + time.1, #(time.0, start)) })
  let times =
    list.filter_map(once.1, fn(time) {
      case time {
        #(False, start) -> Ok(start)
        #(True, _) -> Error(Nil)
      }
    })
  // 終わりも初めも見えないときは、続けて消えている
  let times = case list.last(once.1), times {
    Ok(#(False, _)), [0, ..rest] -> rest
    _, _ -> times
  }
  let repeats = int.range(from: 5, to: -1, with: [], run: list.prepend)
  use index <- list.flat_map(repeats)
  list.map(times, fn(time) { time + index * length })
}

pub fn every_motion_keeps_timing_test() {
  let seeds = int.range(from: 0, to: 300, with: [], run: list.prepend)
  use seed <- list.each(seeds)
  let Case(delays: source_delays, from:, to:) = random_case(seed)
  let length = int.sum(source_delays)
  let span = frame_plan.fit(source_delays, from:, to:)
  let starts = [0, ..list.scan(source_delays, 0, int.add)]
  use entrance <- list.each(entrances)
  use loop <- list.each(loops)
  let text = "Nice work"
  let frames =
    frame_plan.new(source_delays, from:, to:, entrance:, loop:, text:)
  let times = with_start(frames)
  let cuts = list.map(times, fn(time) { time.0 })

  assert int.sum(delays(frames)) == length
  assert list.length(frames) <= limit.max_gif_frames
  assert list.all(delays(frames), fn(delay) { delay >= 2 })
  assert span.from == length || list.contains(cuts, span.from)
  assert span.to == length || list.contains(cuts, span.to)

  // 文字は、区間の外では見えず、中では点滅のほかに消えない
  assert list.all(times, fn(time) {
    let #(start, frame) = time
    let is_inside = start >= span.from && start < span.to
    case frame.pose, loop {
      Some(_), _ -> is_inside
      None, Blink -> True
      None, NoLoop | None, Sway | None, Bounce -> !is_inside
    }
  })

  // 出そろったコマが、必ずある
  let settled = Some(motion.settled(string.length(text)))
  assert list.any(frames, fn(frame) { frame.pose == settled })

  // コマの始まりの時刻に出ている、元のコマを描く
  let expected =
    list.map(cuts, fn(cut) {
      list.count(starts, fn(start) { start <= cut }) - 1
    })
  assert sources(frames) == expected

  // 文字が消えるのは、どの 1 秒でも 3 回まで
  let hidden = hidden_times(frames)
  assert list.all(list.window(hidden, by: 4), fn(times) {
    case times {
      [first, _, _, fourth] -> fourth - first >= 100
      _ -> True
    }
  })
}
