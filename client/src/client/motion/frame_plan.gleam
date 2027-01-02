//// プレビューと書き出しの両方で描く、コマの順番と時間と文字の姿勢。時間はどれも 1/100 秒

import client/motion/motion.{
  type Entrance, type Loop, type Pose, Blink, Bounce, Fade, NoEntrance, NoLoop,
  OneByOne, Slide, Sway, Zoom,
}
import core/limit
import gleam/bool
import gleam/float
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/string

// 文字を出す時間の、いちばん短い長さ
const min_span = 30

// ブラウザは、これより短いコマを、ずっと長く出す
const min_delay = 2

// 動いている間の、1 コマの長さの目安
const step = 5

pub type Frame {
  Frame(
    /// 渡した時間の列の、何番目のコマか（0 から）
    source: Int,
    delay: Int,
    /// 文字が見えないときは None
    pose: Option(Pose),
  )
}

/// 文字を出す区間
pub type Span {
  Span(from: Int, to: Int)
}

// 文字の見え方
type Motion {
  Still(pose: Option(Pose))
  // コマの始まりと終わりの時刻から、姿勢を決める
  Moving(pose: fn(Int, Int) -> Pose)
}

// at の時刻から、次の変わり目まで続く
type Change {
  Change(at: Int, motion: Motion)
}

/// コマの列を作る。delays は元のコマの時間で、どれも 2 以上。to が None なら、最後まで出す。
/// 合計が 150 以上なら、画像をくり返しても、文字が消えるのは 1 秒に 3 回まで
pub fn new(
  delays: List(Int),
  from from: Int,
  to to: Option(Int),
  entrance entrance: Entrance,
  loop loop: Loop,
  text text: String,
) -> List(Frame) {
  let sources = boundaries(delays)
  let length = int.sum(delays)
  let Span(from:, to:) = fit(delays, from:, to:)
  // コマを区切る時刻。0 から画像の終わりまで早い順に並べ、同じ時刻は 2 つ入れない
  let cuts = sources |> add(from) |> add(to)
  let entrance_length =
    int.min(motion.entrance_length(entrance, text), { to - from } / 2)
  let settled_at = round_down(from + entrance_length, cuts)
  let #(cuts, changes) =
    list.append(
      entrance_changes(entrance, text, from:, settled_at:),
      loop_changes(loop, string.length(text), settled_at:, to:),
    )
    |> list.map_fold(add(cuts, settled_at), fn(cuts, change) {
      let at = round_down(change.at, cuts)
      #(add(cuts, at), Change(..change, at:))
    })
  // 後の変わり目から並べる
  let changes = [Change(at: to, motion: Still(None)), ..list.reverse(changes)]
  let cuts =
    cuts
    |> split(changes)
    |> merge(keep: list.unique([0, from, settled_at, to, length]), length:)
  use #(start, end) <- list.map(list.window_by_2(cuts))
  let pose = case motion_at(changes, start) {
    Still(pose:) -> pose
    Moving(pose:) -> Some(pose(start, end))
  }
  Frame(source: source_at(sources, start), delay: end - start, pose:)
}

/// 区間の両端を、画像の長さの中に収める。区間が 0.3 秒より短いときは、0.3 秒に延ばす。
/// 短すぎるコマができるときは、両端を外側へずらす。delays は new と同じ
pub fn fit(delays: List(Int), from from: Int, to to: Option(Int)) -> Span {
  let cuts = boundaries(delays)
  let length = int.sum(delays)
  let from = int.max(from, 0)
  let to = int.min(option.unwrap(to, length), length)
  let #(from, to) = case to - from < min_span {
    True -> {
      let from = int.max(0, int.min(from, length - min_span))
      #(from, int.min(length, from + min_span))
    }
    False -> #(from, to)
  }
  Span(from: round_down(from, cuts), to: round_up(to, cuts))
}

fn entrance_changes(
  entrance: Entrance,
  text: String,
  from from: Int,
  settled_at settled_at: Int,
) -> List(Change) {
  // 始まりの時刻で決めると、初めのコマで文字が見えないので、終わりの時刻で決める
  let move = fn(pose: fn(Int, Float) -> Pose) {
    let pose = fn(_, end) {
      pose(string.length(text), ratio(end - from, settled_at - from))
    }
    [Change(at: from, motion: Moving(pose:))]
  }
  case entrance {
    NoEntrance -> []
    Fade -> move(motion.fade)
    Zoom -> move(motion.zoom)
    Slide -> move(motion.slide)
    OneByOne -> {
      let counts = motion.letter_counts(text)
      use letters, index <- list.index_map(counts)
      let at = from + { settled_at - from } * index / list.length(counts)
      Change(at:, motion: Still(Some(motion.settled(letters))))
    }
  }
}

fn loop_changes(
  loop: Loop,
  letters: Int,
  settled_at settled_at: Int,
  to to: Int,
) -> List(Change) {
  let still =
    Change(at: settled_at, motion: Still(Some(motion.settled(letters))))
  let length = to - settled_at
  // 始まりの時刻で決めるので、出そろった次のコマは、止まっている姿勢になる
  let move = fn(cycle, pose: fn(Int, Float) -> Pose) {
    case count_cycles(length, cycle) {
      0 -> [still]
      count -> {
        let pose = fn(start, _) {
          pose(letters, ratio({ start - settled_at } * count % length, length))
        }
        [Change(at: settled_at, motion: Moving(pose:))]
      }
    }
  }
  case loop {
    NoLoop -> [still]
    Sway -> move(motion.sway_length, motion.sway)
    Bounce -> move(motion.bounce_length, motion.bounce)
    Blink -> [
      still,
      ..blink(still, length, count_cycles(length, motion.blink_length))
    ]
  }
}

// 1 周のうち、真ん中の 3 割だけ消す。文字の消える時刻が早まらないように、終わりには置かない
fn blink(still: Change, length: Int, count: Int) -> List(Change) {
  use index <- list.flat_map(indexes(count))
  let at = fn(twentieths) {
    still.at + length * { index * 20 + twentieths } / { count * 20 }
  }
  [Change(at: at(7), motion: Still(None)), Change(..still, at: at(13))]
}

// 1 周の途中で終わらないように、くり返す回数を、いちばん近い整数にする
fn count_cycles(length: Int, cycle: Int) -> Int {
  float.round(ratio(length, cycle))
}

fn motion_at(changes: List(Change), time: Int) -> Motion {
  case changes {
    [Change(at:, motion:), ..] if at <= time -> motion
    [_, ..rest] -> motion_at(rest, time)
    [] -> Still(None)
  }
}

fn split(cuts: List(Int), changes: List(Change)) -> List(Int) {
  let inner = {
    use #(start, end) <- list.flat_map(list.window_by_2(cuts))
    case motion_at(changes, start) {
      Still(..) -> [start]
      Moving(..) -> {
        let length = end - start
        let count = int.max(1, float.round(ratio(length, step)))
        use index <- list.map(indexes(count))
        start + length * index / count
      }
    }
  }
  list.append(inner, list.take(list.reverse(cuts), 1))
}

// コマが多すぎるときだけ、短いコマを前のコマとまとめる。keep の時刻は、区切りのまま残す
fn merge(
  cuts: List(Int),
  keep keep: List(Int),
  length length: Int,
) -> List(Int) {
  use <- bool.guard(list.length(cuts) - 1 <= limit.max_gif_frames, return: cuts)
  // keep で分けた部分ごとに、最短より短いコマが 1 つ残りうるので、その分を引いて割る。切り捨てると、上限を超える
  let parts = list.length(keep) - 1
  let most = limit.max_gif_frames - parts
  let shortest = { length + most - 1 } / most
  let kept = {
    use #(kept, last, keep), cut <- list.fold(cuts, #([], 0, keep))
    case keep {
      [next, ..rest] if cut == next -> #([cut, ..kept], cut, rest)
      [next, ..] if cut - last >= shortest && next - cut >= shortest -> #(
        [cut, ..kept],
        cut,
        keep,
      )
      _ -> #(kept, last, keep)
    }
  }
  list.reverse(kept.0)
}

fn source_at(sources: List(Int), time: Int) -> Int {
  list.count(sources, fn(start) { start <= time }) - 1
}

// コマの始まりの時刻と、最後のコマの終わりの時刻
fn boundaries(delays: List(Int)) -> List(Int) {
  [0, ..list.scan(delays, 0, int.add)]
}

fn add(cuts: List(Int), time: Int) -> List(Int) {
  let #(before, after) = list.split_while(cuts, fn(cut) { cut < time })
  case after {
    [next, ..] if next == time -> cuts
    _ -> list.append(before, [time, ..after])
  }
}

// 短すぎるコマができないように、time から手前へ、使える時刻を探す
fn round_down(time: Int, cuts: List(Int)) -> Int {
  let #(before, after) = list.split_while(cuts, fn(cut) { cut <= time })
  case list.last(before), after {
    Ok(last), [next, ..] if time != last -> {
      let time = int.min(time, next - min_delay)
      case time - last < min_delay {
        True -> last
        False -> time
      }
    }
    _, _ -> time
  }
}

// round_down と同じ条件で、time から後ろへ探す
fn round_up(time: Int, cuts: List(Int)) -> Int {
  let #(before, after) = list.split_while(cuts, fn(cut) { cut <= time })
  case list.last(before), after {
    Ok(last), [next, ..] if time != last -> {
      let time = int.max(time, last + min_delay)
      case next - time < min_delay {
        True -> next
        False -> time
      }
    }
    _, _ -> time
  }
}

fn indexes(count: Int) -> List(Int) {
  int.range(from: count - 1, to: -1, with: [], run: list.prepend)
}

fn ratio(part: Int, whole: Int) -> Float {
  int.to_float(part) /. int.to_float(whole)
}
